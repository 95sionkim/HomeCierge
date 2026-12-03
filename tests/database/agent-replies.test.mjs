// 합성 수집본·근거와 PGlite로 에이전트 응답 대기열, 임대 만료, 출처 llm_permission 필터,
// LLM 제안 서버 검증·승인 경계, 타 계정 404, 턴·계정 삭제 cascade, 기능 꺼짐 동작을 검증한다.
// 실제 인증·Storage·외부 API는 호출하지 않으며 모든 자료는 합성이다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBe03Db } from './helpers/be03-db.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixturePath = 'tests/fixtures/ingestion-v0.json';
const { request: fixtureRequest } = JSON.parse(readFileSync(new URL('../fixtures/ingestion-v0.json', import.meta.url), 'utf8'));
const fixtureEvidence = JSON.parse(readFileSync(new URL('../fixtures/comparison-evidence-v1.json', import.meta.url), 'utf8'));
const collectedEvidence = { ...fixtureEvidence, dataOrigin: 'collected' };
const syntheticInput = { kind: 'synthetic', fixture: 'ingestion-v0' };
const defaultConditions = { comparison: { modelNo: '01' } };
const supplementalSources = [
  'synthetic-area-register', 'synthetic-complex-register',
  'synthetic-coordinate-register', 'synthetic-region-register',
];
const collectedCaptureSources = [
  'applyhome_apt', 'applyhome_apt_model', 'apt_trade', 'apt_rights', 'applyhome_notice_pdf',
];
const evidenceSourceIds = ['applyhome_apt', 'apt_trade', 'apt_rights', ...supplementalSources];

const forbidden = { code: '42501' };
const runNotFound = { code: 'PT404', message: 'analysis_run_not_found' };
const replyNotFound = { code: 'PT404', message: 'agent_reply_not_found' };
const staleLease = { code: 'PT409', message: 'agent_reply_stale_lease' };
const invalidCompletion = { code: '22023', message: 'invalid_agent_completion' };

let db;
let syntheticIngestion;
let collectedIngestion;

async function one(sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}

async function as(role, userId = '', claims = { is_anonymous: false }) {
  await db.exec('reset role');
  const jwt = { ...(userId ? { sub: userId } : {}), ...claims };
  await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)",
    [userId, JSON.stringify(jwt)]);
  await db.exec(`set role ${role}`);
}

async function rpc(name, ...params) {
  const args = params.map((_, index) => `$${index + 1}`).join(', ');
  return (await one(`select public.${name}(${args}) as reply`, params)).reply;
}

const json = value => (value === null ? null : JSON.stringify(value));

function runCompare(ingestion, selection = { modelNo: '01' }, evidence = null, conditions = null) {
  const python = `
import json, sys
sys.path.insert(0, 'scripts')
from compare_trades import compare_snapshot
ingestion, selection, evidence, conditions = json.load(sys.stdin)
print(json.dumps(compare_snapshot(ingestion, selection, evidence, comparison_conditions=conditions), ensure_ascii=False))
`;
  return JSON.parse(execFileSync('python3', ['-c', python], {
    cwd: root, encoding: 'utf8', input: JSON.stringify([ingestion, selection, evidence, conditions]),
  }));
}

async function createOwner(conditions = defaultConditions) {
  await db.exec('reset role');
  const userId = randomUUID();
  await db.query('insert into auth.users(id, confirmed_at) values ($1, now())', [userId]);
  await db.query('insert into public.user_profiles(user_id, search_conditions, revision) values ($1, $2, 1)',
    [userId, JSON.stringify({ region_codes: ['11215'], budget_max_won: '900000000' })]);
  const chat = await one("insert into public.chats(user_id, title) values ($1, '합성 대화') returning id", [userId]);
  const analysis = await one(
    'insert into public.analyses(user_id, chat_id, conditions_snapshot) values ($1, $2, $3) returning id',
    [userId, chat.id, JSON.stringify(conditions)],
  );
  return { userId, chatId: chat.id, analysisId: analysis.id };
}

async function finishSyntheticRun(owner) {
  await as('authenticated', owner.userId);
  const run = await rpc('enqueue_analysis_run', owner.analysisId, randomUUID(), json(syntheticInput));
  await as('service_role');
  const job = await rpc('claim_analysis_run', 300, run.runId);
  const comparison = runCompare(syntheticIngestion, { modelNo: '01' }, fixtureEvidence);
  const finished = await rpc('finish_analysis_comparison', job.runId, job.generation, job.leaseToken,
    json(fixtureRequest), json(syntheticIngestion), json(comparison));
  return { runId: finished.runId, snapshotId: finished.snapshotId, comparison };
}

async function finishCollectedRun(owner, llmAllowedSources = []) {
  await db.exec('reset role');
  const allSources = [...collectedCaptureSources, ...supplementalSources, 'naver_news'];
  await db.query(`insert into public.source_registry(id, display_name, storage_permission, reuse_permission, display_permission, llm_permission)
    select id, '합성 출처', 'allowed', 'allowed', 'allowed',
      case when id = 'naver_news' then 'denied' when id = any($2::text[]) then 'allowed' else 'unknown' end
    from unnest($1::text[]) as source(id)
    on conflict (id) do update set
      storage_permission = 'allowed', reuse_permission = 'allowed', display_permission = 'allowed',
      llm_permission = excluded.llm_permission, retention_days = null`,
  [allSources, llmAllowedSources]);

  await as('service_role');
  const snapshotId = await rpc('save_ingestion_snapshot', owner.userId, owner.analysisId, randomUUID(),
    json(fixtureRequest), json(collectedIngestion));
  await rpc('register_comparison_evidence', snapshotId, json(collectedEvidence), evidenceSourceIds);

  await as('authenticated', owner.userId);
  const run = await rpc('enqueue_analysis_run', owner.analysisId, randomUUID(), json({ kind: 'snapshot', snapshotId }));
  await as('service_role');
  const job = await rpc('claim_analysis_run', 300, run.runId);
  const work = await rpc('read_comparison_work', job.runId, job.generation, job.leaseToken);
  const comparison = runCompare(work.ingestion, { modelNo: '01' }, work.evidence, work.comparisonConditions);
  const finished = await rpc('finish_analysis_comparison', job.runId, job.generation, job.leaseToken,
    null, null, json(comparison));
  return { runId: finished.runId, snapshotId, comparison };
}

async function allowLawSource() {
  await db.exec('reset role');
  await db.exec(`insert into public.source_registry(id, display_name, storage_permission, reuse_permission, display_permission)
    values ('law_eflaw', '합성 법령', 'allowed', 'allowed', 'allowed')
    on conflict (id) do update set storage_permission = 'allowed', reuse_permission = 'allowed',
      display_permission = 'allowed', retention_days = null`);
}

function syntheticLawRecord(asOf, overrides = {}) {
  return {
    contractVersion: 'law-reference/v1',
    dataOrigin: 'collected',
    asOf,
    title: '주택공급에 관한 규칙',
    mst: '999001',
    lawId: '99900',
    promulgatedOn: '2026-06-01',
    effectiveOn: '2026-06-05',
    observedAt: `${asOf}T15:00:00Z`,
    articles: [{ number: '2', branch: null, heading: '합성 정의' }],
    ...overrides,
  };
}

function expectedLawVersion(law) {
  return {
    title: law.title,
    asOf: law.asOf,
    mst: law.mst,
    lawId: law.lawId,
    promulgatedOn: law.promulgatedOn,
    effectiveOn: law.effectiveOn,
  };
}

async function publishSyntheticLaw(asOf, overrides = {}) {
  const law = syntheticLawRecord(asOf, overrides);
  await as('service_role');
  await rpc('publish_law_reference', json(law));
  return law;
}

async function readContextForMessage(owner, runId, message) {
  await as('authenticated', owner.userId);
  const conv = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), message, 'help');
  const turnId = conv.turns.at(-1).id;
  await db.exec('reset role');
  const { id: replyId } = await one('select id from private.analysis_agent_replies where turn_id = $1', [turnId]);
  await as('service_role');
  const claimed = await rpc('claim_agent_reply', 60, replyId);
  const context = await rpc('read_agent_reply_context', claimed.replyId, claimed.generation, claimed.leaseToken);
  return { claimed, context };
}

before(async () => {
  db = await createBe03Db();
  await db.exec(`
    alter table auth.users add column confirmed_at timestamptz,
      add column is_anonymous boolean not null default false,
      add column banned_until timestamptz, add column deleted_at timestamptz;
    create table if not exists auth.sessions (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade
    );
  `);
  syntheticIngestion = JSON.parse(execFileSync('python3', ['scripts/replay_ingestion.py', fixturePath], {
    cwd: root, encoding: 'utf8',
  }));
  collectedIngestion = { ...structuredClone(syntheticIngestion), dataOrigin: 'collected' };
});

beforeEach(async () => {
  await db.exec('reset role');
  await db.exec(`truncate
    private.retired_deletion_keys, private.data_deletion_objects, private.account_deletion_fences,
    private.data_deletion_requests, private.analysis_agent_replies, private.analysis_chat_turns,
    private.saved_report_funding_refs, private.saved_analysis_reports, private.deleted_report_requests,
    private.analysis_report_versions, private.comparison_results, private.comparison_evidence,
    private.analysis_funding_schedule_snapshots, private.analysis_runs, private.law_references,
    public.analysis_input_snapshots, public.reports, public.funding_entries, public.analyses,
    public.chat_messages, public.chats, public.profile_change_requests, public.user_profiles,
    public.source_registry, auth.users cascade;
    update private.agent_settings set enabled = false, model = 'gpt-6.2-sol';`);
});

after(async () => {
  await db?.close();
});

test('private agent tables enable RLS with zero grants, store no raw prompt/result, and worker RPCs are service_role only', async () => {
  await db.exec('reset role');
  for (const tbl of ['private.agent_settings', 'private.analysis_agent_replies']) {
    const info = await one(`select relrowsecurity as rls,
      has_table_privilege('public', $1, 'SELECT') as pub_sel,
      has_table_privilege('anon', $1, 'SELECT') as anon_sel,
      has_table_privilege('authenticated', $1, 'SELECT') as auth_sel,
      has_table_privilege('service_role', $1, 'SELECT') as svc_sel
      from pg_class where oid = $1::regclass`, [tbl]);
    assert.deepEqual(info, { rls: true, pub_sel: false, anon_sel: false, auth_sel: false, svc_sel: false }, tbl);
  }
  const cols = (await db.query(`select column_name from information_schema.columns
    where table_schema = 'private' and table_name = 'analysis_agent_replies'`)).rows.map(r => r.column_name);
  assert.ok(!cols.includes('prompt'));
  assert.ok(!cols.includes('prompt_text'));
  assert.ok(!cols.includes('raw_result'));
  assert.ok(!cols.includes('comparison_result'));
  for (const fn of [
    'private.valid_agent_external_url(text)',
    'private.read_bound_analysis_legal_evidence(uuid,uuid,uuid)',
    'private.read_base_analysis_agent_reply_context(uuid,integer,uuid)',
    'private.read_legal_analysis_agent_reply_context(uuid,integer,uuid)',
    'private.analysis_notice_document(uuid,jsonb)',
  ]) {
    for (const role of ['public', 'anon', 'authenticated', 'service_role']) {
      const priv = await one('select has_function_privilege($1, $2, \'EXECUTE\') as allowed', [role, fn]);
      assert.equal(priv.allowed, false, `${fn} -> ${role}`);
    }
  }
  const legalMovedMeta = await one(`select p.provolatile, p.prosecdef, p.proconfig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'read_legal_analysis_agent_reply_context'`);
  assert.equal(legalMovedMeta.provolatile, 'v');
  assert.equal(legalMovedMeta.prosecdef, true);
  assert.ok(legalMovedMeta.proconfig?.includes('search_path=""'));
  const noticeDocMeta = await one(`select p.provolatile, p.prosecdef, p.proconfig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'analysis_notice_document'`);
  assert.equal(noticeDocMeta.provolatile, 's');
  assert.equal(noticeDocMeta.prosecdef, false);
  assert.ok(noticeDocMeta.proconfig?.includes('search_path=""'));
  const ctxMeta = await one(`select p.provolatile, p.prosecdef, p.proconfig,
    has_function_privilege('public', p.oid, 'EXECUTE') as pub,
    has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
    has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'read_agent_reply_context'`);
  assert.equal(ctxMeta.provolatile, 'v');
  assert.equal(ctxMeta.prosecdef, true);
  assert.ok(ctxMeta.proconfig?.includes('search_path=""'));
  assert.deepEqual({ pub: ctxMeta.pub, anon: ctxMeta.anon, auth: ctxMeta.auth, svc: ctxMeta.svc },
    { pub: false, anon: false, auth: false, svc: true });
  const boundMeta = await one(`select p.provolatile, p.prosecdef, p.proconfig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'read_bound_analysis_legal_evidence'`);
  assert.equal(boundMeta.provolatile, 's');
  assert.equal(boundMeta.prosecdef, false);
  assert.ok(boundMeta.proconfig?.includes('search_path=""'));

  const owner = await createOwner();
  for (const role of ['anon', 'authenticated']) {
    await as(role, role === 'authenticated' ? owner.userId : '');
    await assert.rejects(rpc('configure_agent_settings', true, 'gpt-6.2-sol'), forbidden);
    await assert.rejects(rpc('claim_agent_reply', 60), forbidden);
    await assert.rejects(rpc('expire_stale_agent_replies'), forbidden);
    await assert.rejects(rpc('read_agent_reply_context', randomUUID(), 1, randomUUID()), forbidden);
    await assert.rejects(rpc('complete_agent_reply', randomUUID(), 1, randomUUID(), 'rejected'), forbidden);
    await assert.rejects(rpc('fail_agent_reply', randomUUID(), 1, randomUUID(), 'llm_timeout'), forbidden);
  }
});

test('an official-law request uses the leased owner capture and stores only validated dated citations', async () => {
  const owner = await createOwner({
    ...defaultConditions, ingestion_target: { noticeSource: fixtureRequest.noticeSource, ...fixtureRequest.target },
  });
  const { runId } = await finishCollectedRun(owner, ['applyhome_apt']);
  const noticeDate = '2026-10-05';
  const law = { contractVersion: 'law-reference/v1', dataOrigin: 'collected', asOf: noticeDate,
    title: '주택공급에 관한 규칙', mst: '999001', lawId: '99900', promulgatedOn: '2026-09-01',
    observedAt: '2026-10-06T01:00:00Z', effectiveOn: '2026-09-05',
    articles: [{ number: '2', branch: null, heading: '합성 정의' }],
  };
  await db.exec('reset role');
  await db.exec(`insert into public.source_registry(id,display_name,storage_permission,reuse_permission,display_permission)
    values ('law_eflaw','합성 법령','allowed','allowed','allowed')
    on conflict (id) do update set storage_permission='allowed',reuse_permission='allowed',
      display_permission='allowed',retention_days=null`);
  await as('service_role');
  await rpc('publish_law_reference', json(law));
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner.userId);
  const message = '이 공고가 나온 날짜에 시행되던 「주택공급에 관한 규칙」 제2조의 무주택세대구성원 정의를 국가법령정보센터 원문에서 찾아 조문 링크를 붙여 주세요.';
  await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), message, 'help');
  await as('service_role');
  const claimed = await rpc('claim_agent_reply', 60);
  const lease = [claimed.replyId, claimed.generation, claimed.leaseToken];
  await assert.rejects(rpc('read_agent_reply_context', claimed.replyId, claimed.generation + 1, claimed.leaseToken), staleLease);
  const context = await rpc('read_agent_reply_context', ...lease);
  assert.equal(context.lawBasis.noticeDate, noticeDate);
  assert.deepEqual(Object.keys(context.lawBasis.versions[noticeDate]).sort(),
    ['asOf', 'effectiveOn', 'lawId', 'mst', 'promulgatedOn', 'title']);
  assert.deepEqual(context.lawBasis.versions[noticeDate], expectedLawVersion(law));
  assert.equal(JSON.stringify(context.lawBasis).includes('합성 정의'), false);

  await db.exec('reset role');
  await db.exec("update public.source_registry set llm_permission='denied' where id='applyhome_apt'");
  await as('service_role');
  const restrictedNotice = await rpc('read_agent_reply_context', ...lease);
  assert.equal(restrictedNotice.lawBasis.noticeDate, null);
  assert.equal(restrictedNotice.lawBasis.versions[noticeDate], undefined);
  await db.exec('reset role');
  await db.exec("update public.source_registry set llm_permission='allowed' where id='applyhome_apt';"
    + "update public.source_registry set display_permission='denied' where id='law_eflaw'");
  await as('service_role');
  const restrictedLaw = await rpc('read_agent_reply_context', ...lease);
  assert.deepEqual(restrictedLaw.lawBasis.versions, {});
  await db.exec('reset role');
  await db.exec("update public.source_registry set display_permission='allowed' where id='law_eflaw'");
  await as('service_role');

  const python = `
import json, sys
sys.path.insert(0, 'scripts')
from agent_llm import StubProvider
from agent_orchestrator import run_turn
context = json.load(sys.stdin)
provider = StubProvider(scripted=[{
    'intent': 'help', 'proposal': None, 'answer': '확인 없이 작성한 법령 답변입니다.', 'citations': [], 'externalQuery': None,
}], web_scripted=[{'passages': [{
    'text': '합성 제2조의 예시는 무주택세대구성원의 정의를 다룹니다.',
    'citations': [{'reference': 'https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=999001&efYd=20260905'}],
}]}])
result = run_turn(context['message'], context, provider)
assert len(provider.web_calls) == 1
print(json.dumps(result, ensure_ascii=False))
`;
  const result = JSON.parse(execFileSync('python3', ['-B', '-c', python], {
    cwd: root, input: JSON.stringify(context), encoding: 'utf8',
  }));
  assert.equal(result.citations.length, 1);
  assert.match(result.answer, /2026-10-05/u);
  await rpc('complete_agent_reply', ...lease, result.status, result.intent, result.answer, json(result.citations),
    json(result.proposal), json(result.usage), json(result.validation), result.promptVersion);
  await as('authenticated', owner.userId);
  const conversation = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.deepEqual(conversation.turns[0].agentReply.citations, result.citations);
  assert.equal(conversation.turns[0].agentReply.answer, result.answer);
});

test('lawBasis loads noticeDate and currentDate (KST), handles unregistered noticeDate, and scopes regex triggers cleanly', async () => {
  const owner = await createOwner({
    ...defaultConditions, ingestion_target: { noticeSource: fixtureRequest.noticeSource, ...fixtureRequest.target },
  });
  const peer = await createOwner();
  const { runId } = await finishCollectedRun(owner, ['applyhome_apt']);
  const noticeDate = '2026-10-05';

  await allowLawSource();
  const { today: currentDate, now_utc: nowUtc } = await one(`select
    to_char((statement_timestamp() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as today,
    to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as now_utc`);
  assert.notEqual(currentDate, noticeDate);

  const currentLaw = await publishSyntheticLaw(currentDate, {
    mst: '999002', lawId: '99900', promulgatedOn: '2026-10-10', effectiveOn: '2026-10-15',
    observedAt: nowUtc, articles: [{ number: '2', branch: null, heading: '합성 현행 정의' }],
  });
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  // 1) noticeDate 판본이 미등록이면 noticeDate는 확인되지만 versions[noticeDate]는 없고 currentDate만 로드된다.
  const { context: unregisteredCtx } = await readContextForMessage(
    owner, runId, '공고일 당시 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.equal(unregisteredCtx.lawBasis.noticeDate, noticeDate);
  assert.equal(unregisteredCtx.lawBasis.currentDate, currentDate);
  assert.equal(unregisteredCtx.lawBasis.versions[noticeDate], undefined);
  assert.deepEqual(Object.keys(unregisteredCtx.lawBasis.versions[currentDate]).sort(),
    ['asOf', 'effectiveOn', 'lawId', 'mst', 'promulgatedOn', 'title']);
  assert.deepEqual(unregisteredCtx.lawBasis.versions[currentDate], expectedLawVersion(currentLaw));
  assert.equal(JSON.stringify(unregisteredCtx.lawBasis).includes('합성 현행 정의'), false);

  // 2) noticeDate와 currentDate 판본이 모두 있으면 두 키 모두 로드된다.
  const noticeLaw = await publishSyntheticLaw(noticeDate, {
    mst: '999001', lawId: '99900', promulgatedOn: '2026-09-01', effectiveOn: '2026-09-05',
    observedAt: '2026-10-06T01:00:00Z', articles: [{ number: '2', branch: null, heading: '합성 공고일 정의' }],
  });
  const { context: bothCtx } = await readContextForMessage(
    owner, runId, '이 공고가 나온 날짜에 시행되던 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.equal(bothCtx.lawBasis.noticeDate, noticeDate);
  assert.equal(bothCtx.lawBasis.currentDate, currentDate);
  assert.deepEqual(Object.keys(bothCtx.lawBasis.versions).sort(), [noticeDate, currentDate].sort());
  assert.deepEqual(bothCtx.lawBasis.versions[noticeDate], expectedLawVersion(noticeLaw));
  assert.deepEqual(bothCtx.lawBasis.versions[currentDate], expectedLawVersion(currentLaw));
  assert.equal(JSON.stringify(bothCtx.lawBasis).includes('합성 공고일 정의'), false);
  assert.equal(JSON.stringify(bothCtx.lawBasis).includes('합성 현행 정의'), false);

  // 3) 줄임말·무주택세대구성원·청약 규정·국가법령정보센터·타 법령 요청에서도 lawBasis가 붙는다.
  for (const legalMessage of [
    '주택공급규칙 제2조 정의 알려줘',
    '공고일 기준 무주택세대구성원 정의를 원문에서 찾아줘',
    '이 공고에 적용되는 청약 규정은 어디에서 확인해?',
    '국가법령정보센터에서 청약 기준을 확인하고 싶어요',
    '주택법 시행령 제58조 원문 링크 찾아줘',
    '관련 법령 출처 어디에서 확인해?',
    '적용 시행규칙 조문 찾아줘',
    '적용 법률 원문 링크 알려줘',
    '공고일 기준 무주택세대구성원 규정 알려줘',
    '공고일 기준 건축법 원문 링크 알려줘',
    '주택공급규칙 무주택세대구성원',
  ]) {
    const { context } = await readContextForMessage(owner, runId, legalMessage);
    assert.equal(Object.hasOwn(context, 'lawBasis'), true, legalMessage);
    assert.equal(context.lawBasis.noticeDate, noticeDate, legalMessage);
    assert.deepEqual(context.lawBasis.versions[noticeDate], expectedLawVersion(noticeLaw), legalMessage);
  }

  // 4) 일반 분석 질문에는 lawBasis 키를 아예 추가하지 않는다.
  for (const generalMessage of [
    '왜 이 거래만 포함됐어?',
    '보류 사유 알려줘',
    '분양가와 비교 거래 알려줘',
    '수집 출처 알려줘',
    '매매 거래만 따로 볼 수 있을까?',
    '외부 자료를 알려줘',
    '나는 무주택세대구성원인데 이 단지 분양가 알려줘',
    '이 단지 시행사가 어디야?',
  ]) {
    const { context } = await readContextForMessage(owner, runId, generalMessage);
    assert.equal(Object.hasOwn(context, 'lawBasis'), false, generalMessage);
  }

  // 타 계정은 소유자 분석에 법령 질문을 제출하거나 대화를 읽을 수 없다.
  await as('authenticated', peer.userId);
  await assert.rejects(
    rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '주택공급규칙 제2조 원문', 'help'),
    runNotFound,
  );
});

test('lawBasis normalizes YYYY-MM-DD, YYYY.MM.DD, and Korean dates and safely ignores invalid calendar dates', async () => {
  const owner = await createOwner({
    ...defaultConditions, ingestion_target: { noticeSource: fixtureRequest.noticeSource, ...fixtureRequest.target },
  });
  const { runId } = await finishCollectedRun(owner, ['applyhome_apt']);
  await allowLawSource();

  const lawIso = await publishSyntheticLaw('2026-06-15', {
    mst: '998001', lawId: '99900', promulgatedOn: '2026-06-01', effectiveOn: '2026-06-15',
  });
  const lawDot = await publishSyntheticLaw('2026-07-05', {
    mst: '998002', lawId: '99900', promulgatedOn: '2026-06-20', effectiveOn: '2026-07-01',
  });
  const lawKor = await publishSyntheticLaw('2026-08-03', {
    mst: '998003', lawId: '99900', promulgatedOn: '2026-07-20', effectiveOn: '2026-08-01',
  });
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  const { context: isoCtx } = await readContextForMessage(
    owner, runId, '2026-06-15 기준 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.deepEqual(isoCtx.lawBasis.versions['2026-06-15'], expectedLawVersion(lawIso));
  assert.equal(isoCtx.lawBasis.versions['2026-07-05'], undefined);

  const { context: dotCtx } = await readContextForMessage(
    owner, runId, '2026.07.05 기준 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.deepEqual(dotCtx.lawBasis.versions['2026-07-05'], expectedLawVersion(lawDot));

  const { context: spacedDotCtx } = await readContextForMessage(
    owner, runId, '2026. 7. 5. 기준 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.deepEqual(spacedDotCtx.lawBasis.versions['2026-07-05'], expectedLawVersion(lawDot));

  const { context: korCtx } = await readContextForMessage(
    owner, runId, '2026년 8월 3일 시행 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.deepEqual(korCtx.lawBasis.versions['2026-08-03'], expectedLawVersion(lawKor));

  // 잘못된 달력 날짜가 섞여 있어도 예외 없이 유효한 날짜의 판본만 안전하게 로드한다.
  const { context: mixedInvalidCtx } = await readContextForMessage(
    owner, runId,
    '2026-02-30 기준과 2026.02.29 시행, 2026년 2월 30일, 2026년 6월 15일 시행 주택공급규칙 제2조 원문 알려줘',
  );
  assert.deepEqual(mixedInvalidCtx.lawBasis.versions['2026-06-15'], expectedLawVersion(lawIso));
  assert.equal(mixedInvalidCtx.lawBasis.versions['2026-02-30'], undefined);
  assert.equal(mixedInvalidCtx.lawBasis.versions['2026-02-29'], undefined);

  // 잘못된 날짜만 있거나 혼합 구분자(2026.06-15)는 오류 없이 무시된다.
  const { context: onlyInvalidCtx } = await readContextForMessage(
    owner, runId, '2026-02-30 기준 및 2026.06-15 기준 주택공급규칙 제2조 원문 알려줘',
  );
  assert.deepEqual(onlyInvalidCtx.lawBasis.versions, {});
});

test('synthetic run omits lawBasis.noticeDate and only loads currentDate or explicit versions when law_eflaw is allowed', async () => {
  const owner = await createOwner({
    ...defaultConditions, ingestion_target: { noticeSource: fixtureRequest.noticeSource, ...fixtureRequest.target },
  });
  const { runId } = await finishSyntheticRun(owner);
  const noticeDate = '2026-10-05';
  const explicitDate = '2026-06-15';

  await allowLawSource();
  const { today: currentDate, now_utc: nowUtc } = await one(`select
    to_char((statement_timestamp() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as today,
    to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as now_utc`);
  await publishSyntheticLaw(noticeDate, {
    mst: '997001', lawId: '99900', promulgatedOn: '2026-09-01', effectiveOn: '2026-09-05',
  });
  const explicitLaw = await publishSyntheticLaw(explicitDate, {
    mst: '997002', lawId: '99900', promulgatedOn: '2026-06-01', effectiveOn: '2026-06-15',
  });
  const currentLaw = await publishSyntheticLaw(currentDate, {
    mst: '997003', lawId: '99900', promulgatedOn: '2026-10-10', effectiveOn: '2026-10-15', observedAt: nowUtc,
  });
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  const { context: noticeQuestionCtx } = await readContextForMessage(
    owner, runId, '이 공고가 나온 날짜에 시행되던 주택공급에 관한 규칙 제2조 원문 링크 알려줘',
  );
  assert.equal(noticeQuestionCtx.lawBasis.noticeDate, null);
  assert.equal(noticeQuestionCtx.lawBasis.currentDate, currentDate);
  assert.equal(noticeQuestionCtx.lawBasis.versions[noticeDate], undefined);
  assert.deepEqual(noticeQuestionCtx.lawBasis.versions[currentDate], expectedLawVersion(currentLaw));

  const { claimed: explicitClaimed, context: explicitQuestionCtx } = await readContextForMessage(
    owner, runId, '2026년 6월 15일 시행 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.equal(explicitQuestionCtx.lawBasis.noticeDate, null);
  assert.deepEqual(explicitQuestionCtx.lawBasis.versions[explicitDate], expectedLawVersion(explicitLaw));
  assert.deepEqual(explicitQuestionCtx.lawBasis.versions[currentDate], expectedLawVersion(currentLaw));

  // law_eflaw 권한이 제한되면 합성 수집본에서도 판본을 돌려주지 않는다.
  await db.exec('reset role');
  await db.exec("update public.source_registry set retention_days = 7 where id = 'law_eflaw'");
  await as('service_role');
  const restrictedCtx = await rpc(
    'read_agent_reply_context', explicitClaimed.replyId, explicitClaimed.generation, explicitClaimed.leaseToken,
  );
  assert.equal(restrictedCtx.lawBasis.noticeDate, null);
  assert.deepEqual(restrictedCtx.lawBasis.versions, {});
});

test('applyhome_remainder collected run with YYYYMMDD RCRIT_PBLANC_DE resolves lawBasis.noticeDate and version', async () => {
  const remainderFixture = JSON.parse(readFileSync(new URL('../fixtures/ingestion-v0.json', import.meta.url), 'utf8'));
  remainderFixture.request.noticeSource = 'applyhome_remainder';
  for (const page of remainderFixture.pages) {
    if (page.source === 'applyhome_apt') page.source = 'applyhome_remainder';
    if (page.source === 'applyhome_apt_model') page.source = 'applyhome_remainder_model';
  }
  const replayCmd = [
    'import json, sys',
    'sys.path.insert(0, "scripts")',
    'from replay_ingestion import loads_source_json, replay',
    'print(json.dumps(replay(loads_source_json(sys.stdin.read())), ensure_ascii=False))',
  ].join('\n');
  const remainderIngestion = {
    ...JSON.parse(execFileSync('python3', ['-B', '-c', replayCmd], {
      cwd: root, input: JSON.stringify(remainderFixture), encoding: 'utf8',
    })),
    dataOrigin: 'collected',
  };
  remainderIngestion.catalog.notice.fields.RCRIT_PBLANC_DE.value = '20261005';
  const remainderEvidence = structuredClone(collectedEvidence);
  remainderEvidence.target.notice.source = 'applyhome_remainder';

  const owner = await createOwner({
    ...defaultConditions,
    ingestion_target: { noticeSource: 'applyhome_remainder', ...remainderFixture.request.target },
  });
  await db.exec('reset role');
  const remainderSources = [
    'applyhome_remainder', 'applyhome_remainder_model', 'apt_trade', 'apt_rights', 'applyhome_notice_pdf',
    ...supplementalSources,
  ];
  await db.query(`insert into public.source_registry(id, display_name, storage_permission, reuse_permission, display_permission, llm_permission)
    select id, '합성 무순위 출처', 'allowed', 'allowed', 'allowed',
      case when id = 'applyhome_remainder' then 'allowed' else 'unknown' end
    from unnest($1::text[]) as source(id)
    on conflict (id) do update set
      storage_permission = 'allowed', reuse_permission = 'allowed', display_permission = 'allowed',
      llm_permission = excluded.llm_permission, retention_days = null`, [remainderSources]);
  await allowLawSource();

  await as('service_role');
  const snapshotId = await rpc('save_ingestion_snapshot', owner.userId, owner.analysisId, randomUUID(),
    json(remainderFixture.request), json(remainderIngestion));
  await rpc('register_comparison_evidence', snapshotId, json(remainderEvidence),
    ['applyhome_remainder', 'apt_trade', 'apt_rights', ...supplementalSources]);
  await as('authenticated', owner.userId);
  const run = await rpc('enqueue_analysis_run', owner.analysisId, randomUUID(), json({ kind: 'snapshot', snapshotId }));
  await as('service_role');
  const job = await rpc('claim_analysis_run', 300, run.runId);
  const work = await rpc('read_comparison_work', job.runId, job.generation, job.leaseToken);
  const comparison = runCompare(work.ingestion, { modelNo: '01' }, work.evidence, work.comparisonConditions);
  await rpc('finish_analysis_comparison', job.runId, job.generation, job.leaseToken, null, null, json(comparison));

  const noticeDate = '2026-10-05';
  const law = await publishSyntheticLaw(noticeDate, {
    mst: '996001', lawId: '99900', promulgatedOn: '2026-09-01', effectiveOn: '2026-09-05',
  });
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  const { context } = await readContextForMessage(
    owner, job.runId, '이 무순위 공고일 기준 주택공급규칙 제2조 원문 링크 알려줘',
  );
  assert.equal(context.lawBasis.noticeDate, noticeDate);
  assert.deepEqual(context.lawBasis.versions[noticeDate], expectedLawVersion(law));
});

test('feature disabled by default creates no agent queue rows and preserves rule-based conversation behavior', async () => {
  const owner = await createOwner();
  const { runId } = await finishSyntheticRun(owner);

  await as('authenticated', owner.userId);
  const conv = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '왜 이 거래만 포함됐어?', 'inclusion');
  assert.equal(conv.turns.length, 1);
  assert.equal(conv.turns[0].agentReply, null);

  await as('service_role');
  assert.equal(await rpc('claim_agent_reply', 60), null);
  await db.exec('reset role');
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies')).n, 0);
});

test('Q-43 baseline model is gpt-6.2-sol: settings reject gpt-6.1-sol while stored replies keep the old name', async () => {
  await db.exec('reset role');
  const settings = await one('select model, enabled from private.agent_settings');
  assert.equal(settings.model, 'gpt-6.2-sol');
  assert.equal(settings.enabled, false);
  const column = await one(`select column_default from information_schema.columns
    where table_schema = 'private' and table_name = 'agent_settings' and column_name = 'model'`);
  assert.match(column.column_default, /gpt-6\.2-sol/);

  await as('service_role');
  await assert.rejects(rpc('configure_agent_settings', true, 'gpt-6.1-sol'), { code: '22023', message: 'invalid_agent_settings' });
  for (const model of ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.2-sol']) {
    assert.equal((await rpc('configure_agent_settings', false, model)).model, model);
  }
  assert.equal((await one(`select public.configure_agent_settings(false) as reply`)).reply.model, 'gpt-6.2-sol');

  await db.exec('reset role');
  await assert.rejects(db.query("update private.agent_settings set model = 'gpt-6.1-sol'"), { code: '23514' });
  const replyCheck = await one(`select pg_get_constraintdef(oid) as def from pg_constraint
    where conname = 'analysis_agent_replies_model_check'`);
  assert.match(replyCheck.def, /gpt-6\.1-sol/);
  assert.match(replyCheck.def, /gpt-6\.2-sol/);
});

test('queue, lease, answer/reject/fail, lease expiration, and cross-account 404 work accurately', async () => {
  const owner = await createOwner();
  const peer = await createOwner();
  const { runId } = await finishSyntheticRun(owner);

  await as('service_role');
  const settings = await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  assert.equal(settings.enabled, true);
  assert.equal(settings.model, 'gpt-6.2-sol');

  // 1) 질문 제출 시 queued 대기열 생성 -> 작업자 임대 -> 완료
  await as('authenticated', owner.userId);
  const t1 = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '왜 이 거래만 포함됐어?', 'inclusion');
  assert.equal(t1.turns[0].agentReply.status, 'queued');
  assert.equal(t1.turns[0].agentReply.model, 'gpt-6.2-sol');
  assert.equal(t1.turns[0].agentReply.answer, null);

  // 다른 계정의 조회는 404다.
  await as('authenticated', peer.userId);
  await assert.rejects(rpc('read_analysis_conversation', owner.analysisId, runId), runNotFound);

  await as('service_role');
  const claimed1 = await rpc('claim_agent_reply', 60);
  assert.equal(claimed1.turnId, t1.turns[0].id);
  assert.equal(claimed1.generation, 1);
  assert.equal(await rpc('claim_agent_reply', 60), null);

  const ctx1 = await rpc('read_agent_reply_context', claimed1.replyId, claimed1.generation, claimed1.leaseToken);
  assert.equal(ctx1.message, '왜 이 거래만 포함됐어?');
  assert.equal(ctx1.comparison.contractVersion, 'comparison/v1');
  assert.equal(Object.hasOwn(ctx1, 'lawBasis'), false);

  const done1 = await rpc(
    'complete_agent_reply',
    claimed1.replyId, claimed1.generation, claimed1.leaseToken,
    'answered', 'inclusion', '비교표에 포함된 주변 단지는 2곳입니다.',
    json([{ kind: 'comparison', reference: 'comparison/v1', label: '비교 결과 요약' }]),
    null,
    json({ inputTokens: 320, outputTokens: 120, reasoningTokens: 40, latencyMs: 510, estimatedCostUsd: '0.00184000', pricingAsOf: '2026-11-12' }),
    json({ status: 'passed', reasons: [] }),
    'agent-core-v1',
  );
  assert.equal(done1.status, 'answered');

  await as('authenticated', owner.userId);
  const afterDone = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.equal(afterDone.turns[0].agentReply.status, 'answered');
  assert.equal(afterDone.turns[0].agentReply.model, 'gpt-6.2-sol');
  assert.equal(afterDone.turns[0].agentReply.answer, '비교표에 포함된 주변 단지는 2곳입니다.');
  assert.equal(afterDone.turns[0].agentReply.citations.length, 1);

  // 2) 임대 만료: 만료 시각을 지난 leased 행은 즉시 expired로 조회되고 오래된 작업자 쓰기가 거부된다(A-58).
  const t2 = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '보류 사유 알려줘', 'holds');
  const turn2Id = t2.turns[1].id;
  await as('service_role');
  const claimed2 = await rpc('claim_agent_reply', 60);
  assert.equal(claimed2.turnId, turn2Id);
  await db.exec('reset role');
  await db.query("update private.analysis_agent_replies set lease_expires_at = clock_timestamp() - interval '5 seconds' where id = $1",
    [claimed2.replyId]);

  // 정리 RPC 실행 전에도 소유자 조회는 'leased'가 아닌 'expired'를 반환한다.
  await as('authenticated', owner.userId);
  const expiredView = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.equal(expiredView.turns[1].agentReply.status, 'expired');
  assert.equal(expiredView.turns[1].agentReply.answer, null);

  // 만료된 임대로 읽기·완료·실패 시 PT409 stale lease
  await as('service_role');
  await assert.rejects(rpc('read_agent_reply_context', claimed2.replyId, claimed2.generation, claimed2.leaseToken), staleLease);
  await assert.rejects(rpc('complete_agent_reply', claimed2.replyId, claimed2.generation, claimed2.leaseToken, 'rejected'), staleLease);
  await assert.rejects(rpc('complete_agent_reply', claimed2.replyId, claimed2.generation, claimed2.leaseToken,
    'answered', 'help', '만료 뒤 도착한 합성 답변',
    json([{ kind: 'external_web', reference: 'https://example.org/notice', label: '합성 출처' }])), staleLease);
  await assert.rejects(rpc('fail_agent_reply', claimed2.replyId, claimed2.generation, claimed2.leaseToken, 'llm_timeout'), staleLease);
  assert.equal(await rpc('expire_stale_agent_replies'), 1);

  await db.exec('reset role');
  const expiredRow = await one('select status, lease_token, failure_code from private.analysis_agent_replies where id = $1', [claimed2.replyId]);
  assert.deepEqual(expiredRow, { status: 'expired', lease_token: null, failure_code: 'lease_expired' });
});

test('Q-66 web diagnostics: installed worker calls still save, new usage key stores only codes and integers privately', async () => {
  const owner = await createOwner();
  const { runId } = await finishSyntheticRun(owner);
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  // 운영 작업자(e2e1cab)가 PostgREST로 보내는 이름 붙은 인자 그대로 호출한다(합성 자료).
  const completeNamed = (lease, usage, status = 'answered') => one(`select public.complete_agent_reply(
      p_reply_id => $1, p_generation => $2, p_lease_token => $3, p_status => $4, p_intent => $5,
      p_answer => $6, p_citations => $7, p_proposal => null, p_usage => $8, p_validation => $9,
      p_prompt_version => 'agent-core-v5') as reply`,
  [lease.replyId, lease.generation, lease.leaseToken, status, status === 'answered' ? 'help' : null,
    status === 'answered' ? '합성 외부 검색 답변입니다.' : null, json([]), json(usage), json({ status: 'passed', reasons: [] })]);
  const submitAndClaim = async message => {
    await as('authenticated', owner.userId);
    await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), message, 'help');
    await as('service_role');
    return rpc('claim_agent_reply', 60);
  };
  const storedDiagnostics = async replyId => {
    await db.exec('reset role');
    const row = await one('select web_diagnostics, latency_ms from private.analysis_agent_replies where id = $1', [replyId]);
    await as('service_role');
    return row;
  };
  const baseUsage = { inputTokens: 300, outputTokens: 90, latencyMs: 700, estimatedCostUsd: '0.00100000', pricingAsOf: '2026-11-12' };

  // 1) 옛 형태: webDiagnostics 키가 없는 usage도 그대로 저장되고 진단 열은 null이다.
  const legacy = await submitAndClaim('합성 질문 1');
  assert.equal((await completeNamed(legacy, baseUsage)).reply.status, 'answered');
  assert.deepEqual(await storedDiagnostics(legacy.replyId), { web_diagnostics: null, latency_ms: 700 });

  // 2) 새 형태: 허용 키의 코드·정수만 남고 질문·URL 등 다른 키와 범위 밖 숫자는 버린다.
  const fresh = await submitAndClaim('합성 질문 2');
  const sent = {
    code: 'partial_incomplete_subcalls', elapsedMs: 1250, completedSubcalls: 1, incompleteSubcalls: 1,
    citedPassages: 2, httpStatus: 200, query: '합성 검색어', url: 'https://example.org/합성', citedPassagesExtra: 3,
  };
  assert.equal((await completeNamed(fresh, { ...baseUsage, webDiagnostics: sent })).reply.status, 'answered');
  assert.deepEqual((await storedDiagnostics(fresh.replyId)).web_diagnostics, {
    code: 'partial_incomplete_subcalls', elapsedMs: 1250, completedSubcalls: 1, incompleteSubcalls: 1,
    citedPassages: 2, httpStatus: 200,
  });

  // 3) 거절 응답에도 남기고, 코드 형식이 틀리거나 숫자가 아니면 답변 저장은 막지 않고 진단만 버린다.
  const rejected = await submitAndClaim('합성 질문 3');
  await completeNamed(rejected, { ...baseUsage, webDiagnostics: { code: 'timeout', elapsedMs: 45000.5, httpStatus: 1000 } }, 'rejected');
  assert.deepEqual((await storedDiagnostics(rejected.replyId)).web_diagnostics, { code: 'timeout' });
  for (const [index, bad] of [{ code: 'https://example.org' }, { code: '합성 질문' }, { code: 'X' }, { elapsedMs: 5 }, 'ok', [1]].entries()) {
    const job = await submitAndClaim(`합성 형식 오류 ${index}`);
    assert.equal((await completeNamed(job, { ...baseUsage, webDiagnostics: bad })).reply.status, 'answered');
    assert.equal((await storedDiagnostics(job.replyId)).web_diagnostics, null, JSON.stringify(bad));
  }

  // 4) 사용자 화면 응답에는 진단이 실리지 않고, 표와 정규화 함수는 사용자 역할에 열려 있지 않다.
  await as('authenticated', owner.userId);
  const history = JSON.stringify(await rpc('read_analysis_conversation', owner.analysisId, runId));
  for (const leaked of ['webDiagnostics', 'web_diagnostics', 'partial_incomplete_subcalls', 'elapsedMs']) {
    assert.equal(history.includes(leaked), false, leaked);
  }
  await db.exec('reset role');
  for (const role of ['public', 'anon', 'authenticated', 'service_role']) {
    const priv = await one("select has_function_privilege($1, 'private.agent_web_diagnostics(jsonb)', 'EXECUTE') as allowed", [role]);
    assert.equal(priv.allowed, false, role);
    const col = await one("select has_column_privilege($1, 'private.analysis_agent_replies', 'web_diagnostics', 'SELECT') as allowed", [role]);
    assert.equal(col.allowed, false, role);
  }
});

test('external citations keep the legacy shape, accept public HTTPS references, and fail closed on bad data', async () => {
  const owner = await createOwner();
  const peer = await createOwner();
  const { runId } = await finishSyntheticRun(owner);
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  await as('authenticated', owner.userId);
  const turn = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '외부 자료를 알려줘', 'help');
  await as('service_role');
  await assert.rejects(rpc('claim_agent_reply', 301), { code: '22023', message: 'invalid_agent_lease' });
  const claimed = await rpc('claim_agent_reply', 300);
  assert.equal(claimed.turnId, turn.turns[0].id);
  const expiry = await one("select extract(epoch from $1::timestamptz - clock_timestamp())::float as seconds", [claimed.leaseExpiresAt]);
  assert.ok(expiry.seconds > 295 && expiry.seconds <= 300);
  const complete = citations => rpc(
    'complete_agent_reply',
    claimed.replyId, claimed.generation, claimed.leaseToken,
    'answered', 'help', '공식 안내의 관련 설명입니다.', json(citations),
  );
  const cite = (reference, label = '합성 출처 제목') => ({ kind: 'external_web', reference, label });
  const valid = 'HTTPS://media.example.org:443/청약/%ED%91%9C?document=부록%20A%26B#신청';
  const root = 'https://example.org/';
  const urls = [
    'http://example.org/표', 'javascript:alert(1)', 'https:example.org', 'https:///example.org',
    'https://user:pass@example.org/', 'https://example.org:444/', 'https://example.org:/',
    'https://localhost/', 'https://the-app.internal/', 'https://data.invalid/',
    'https://home.arpa/', 'https://127.0.0.1/', 'https://8.8.8.8/', 'https://[::1]/', 'https://127.0x000001/',
    'https://intranet.test/', 'https://news.naver.com/article', 'https://naver.me/',
    'https://example.a/', 'https://example.ab-1/', 'https://example.org/<문서>', 'https://example.org/a"b',
    'https://example.org/a\\b', 'https://example.org/a b', 'https://example.org/a\u200Bb', 'https://example.org/a\nb',
    'https://example.org/a%00', 'https://example.org/a%0D%0A', 'https://example.org/a%5Cb',
    'https://example.org/a%E2%80%AEb', 'https://example.org/a%E2%80%A8b',
    'https://example.org/a%6', 'https://example.org/a%EF', 'https://example.org/a%ED%A0%80',
    root + 'x'.repeat(2049 - root.length),
  ];
  for (const url of urls) await assert.rejects(complete([cite(url)]), invalidCompletion, url);
  for (const bad of [
    { record: cite(valid) }, [null], [cite(valid, '제목'.repeat(61))], [cite(valid, '😀'.repeat(61))],
    [cite(valid, ' https://example.org/ ')], [{ kind: 'external_web', reference: valid, other: '합성 제목' }],
    [{ ...cite(valid), rawBody: '합성 원문' }], [{ ...cite(valid), reference: { payload: '합성 원문' } }],
    Array.from({ length: 21 }, () => cite(valid)),
  ]) await assert.rejects(complete(bad), invalidCompletion);
  const stored = [
    cite(valid),
    cite('https://blog.naver.com/synthetic-public-office/100', '합성 기관 안내'),
    cite(root + 'x'.repeat(2048 - root.length)),
    cite('https://example.xn--3e0b707e/법령'),
    { kind: 'comparison', reference: 'comparison/v1', label: '기존 내부 근거' },
  ];
  assert.equal((await complete(stored)).status, 'answered');

  await as('authenticated', owner.userId);
  const history = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.equal(history.turns[0].agentReply.status, 'answered');
  assert.deepEqual(history.turns[0].agentReply.citations, stored);
  await as('authenticated', peer.userId);
  await assert.rejects(rpc('read_analysis_conversation', owner.analysisId, runId), runNotFound);
  await as('authenticated', owner.userId);
  await rpc('delete_personal_data', 'turn', randomUUID(), claimed.turnId);
  await db.exec('reset role');
  assert.equal(await one('select citations from private.analysis_agent_replies where id = $1', [claimed.replyId]), undefined);
  await as('service_role');
  await assert.rejects(complete(stored), replyNotFound);
});

test('read_agent_reply_context enforces source_registry.llm_permission = allowed and excludes restricted sources', async () => {
  const owner = await createOwner();
  // 기본 상태: 모든 출처의 llm_permission = 'unknown' (naver_news = 'denied')
  const { runId: restrictedRunId } = await finishCollectedRun(owner, []);

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner.userId);
  await rpc('submit_analysis_chat_turn', owner.analysisId, restrictedRunId, randomUUID(), '분양가와 비교 거래 알려줘', 'price');

  await as('service_role');
  const job1 = await rpc('claim_agent_reply', 60);
  const ctx1 = await rpc('read_agent_reply_context', job1.replyId, job1.generation, job1.leaseToken);
  assert.equal(ctx1.llmSourcePolicy.hasRestrictedSources, true);
  assert.equal(ctx1.llmSourcePolicy.newsExcluded, true);
  assert.equal(ctx1.llmSourcePolicy.allowedSources.length, 0);
  assert.ok(ctx1.llmSourcePolicy.restrictedSources.includes('applyhome_apt'));
  assert.ok(ctx1.llmSourcePolicy.restrictedSources.includes('apt_trade'));
  assert.ok(ctx1.llmSourcePolicy.restrictedSources.includes('applyhome_notice_pdf'));
  // 미허용 출처 값은 문맥에서 제거된다.
  assert.equal(ctx1.comparison.noticePrice.status, 'restricted_for_llm');
  assert.equal(ctx1.comparison.target.name, null);
  assert.deepEqual(ctx1.comparison.comparables, []);
  assert.deepEqual(ctx1.comparison.collections, []);
  await rpc('complete_agent_reply', job1.replyId, job1.generation, job1.leaseToken, 'rejected',
    null, null, json([]), null, json({}), json({ status: 'rejected', reasons: ['source_restricted'] }), 'agent-core-v1');

  // 일부 출처만 llm_permission = 'allowed'인 경우 허용 출처의 값만 포함된다.
  const owner2 = await createOwner();
  const { runId: partialRunId } = await finishCollectedRun(owner2, ['applyhome_apt', 'apt_trade']);
  await as('authenticated', owner2.userId);
  await rpc('submit_analysis_chat_turn', owner2.analysisId, partialRunId, randomUUID(), '수집 출처 알려줘', 'inclusion');
  await as('service_role');
  const job2 = await rpc('claim_agent_reply', 60);
  const ctx2 = await rpc('read_agent_reply_context', job2.replyId, job2.generation, job2.leaseToken);
  assert.equal(ctx2.llmSourcePolicy.hasRestrictedSources, true);
  assert.deepEqual(ctx2.llmSourcePolicy.allowedSources, ['applyhome_apt', 'apt_trade']);
  assert.equal(ctx2.comparison.target.name, '합성 가람 아파트');
  assert.equal(ctx2.comparison.noticePrice.status, 'restricted_for_llm');
  assert.equal(ctx2.comparison.collections.length, 1);
  assert.equal(ctx2.comparison.collections[0].source, 'apt_trade');
});

test('noticeDocument carries only official accepted notice PDF data when applyhome_notice_pdf is LLM-allowed', async () => {
  // 합성 자료: 공식 첨부 1건(accepted)과 업로드 보완 1건이 섞인 공고문 구조화 결과
  const officialId = 'applyhome:9900000001:9900000001:1:1';
  const officialVersion = 'sha256:' + 'a'.repeat(64);
  const uploadId = 'upload:synthetic-1';
  const catalog = {
    target: { houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05' },
    notice: { link: { kind: 'notice_page', status: 'reported',
      value: 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancDetail.do?houseManageNo=9900000001' } },
    complexInfo: {
      status: 'confirmed',
      evidence: { document: officialId, version: officialVersion, page: 2 },
      fields: [{ key: 'resale_restriction', label: '전매제한', value: '합성 3년' }],
      schedule: [{ key: 'contract', label: '계약체결', value: '2026. 11. 10.', date: '2026-11-10' }],
      inquiry: { label: '분양문의', value: '000-0000-0000' },
    },
    documents: [
      { id: officialId, version: officialVersion, source: 'official', status: 'accepted', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05', reasons: [] },
      { id: uploadId, version: 'sha256:' + 'b'.repeat(64), source: 'upload', status: 'accepted', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05', reasons: [] },
    ],
    rooms: [
      { room: '합성 101호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { won: '700000000', components: { items: [{ key: 'land', won: '300000000' }, { key: 'building', won: '400000000' }] },
          evidence: [{ document: officialId, version: officialVersion, page: 5 }] },
        requiredOptions: { won: '10000000',
          evidence: [{ document: officialId, version: officialVersion, page: 6 }],
          components: { items: [{ key: 'balcony_extension', label: '발코니확장비', won: '10000000' }] } },
        subtotal: { won: '710000000' } },
      { room: '합성 102호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { won: '720000000', evidence: [{ document: uploadId, version: 'sha256:' + 'b'.repeat(64), page: 1 }] },
        subtotal: { won: '730000000' } },
    ],
  };
  const schedule = (room, totalWon, deposit) => ({
    room, modelNo: '01', houseType: '084.0000A', item: 'sale_price', status: 'confirmed', totalWon, reasons: [],
    evidence: [{ document: officialId, version: officialVersion, page: 7 }],
    installments: [
      { stage: 'deposit', won: deposit, timing: { date: null, dateStatus: 'relative', trigger: 'contract_signing', evidence: [] } },
      { stage: 'balance', won: String(Number(totalWon) - Number(deposit)),
        timing: { date: '2029-01-31', dateStatus: 'exact', trigger: 'calendar_date', evidence: [] } },
    ],
  });

  async function contextFor(allowed) {
    const owner = await createOwner();
    const { runId, snapshotId } = await finishCollectedRun(owner, allowed);
    await db.exec('reset role');
    await db.query(`insert into private.comparison_evidence_projections(run_id, snapshot_id, format_version, source_ids, projection)
      values ($1, $2, 1, array['applyhome_notice_pdf'], jsonb_build_object('catalog', $3::jsonb, 'tradeBatches', '[]'::jsonb))
      on conflict (run_id) do update set projection = excluded.projection`, [runId, snapshotId, json(catalog)]);
    await db.query(`insert into private.analysis_funding_schedule_snapshots(snapshot_id, schedules) values ($1, $2::jsonb)
      on conflict (snapshot_id) do update set schedules = excluded.schedules`,
    [snapshotId, json([schedule('합성 101호', '700000000', '70000000'), schedule('합성 103호', '690000000', '69000000'),
      schedule('합성 104호', '750000000', '75000000'), { ...schedule('합성 105호', '800000000', '80000000'), modelNo: '02' }])]);
    await as('service_role');
    await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
    await as('authenticated', owner.userId);
    await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '중도금 일정 알려줘', 'price');
    await as('service_role');
    const job = await rpc('claim_agent_reply', 60);
    const context = await rpc('read_agent_reply_context', job.replyId, job.generation, job.leaseToken);
    await rpc('complete_agent_reply', job.replyId, job.generation, job.leaseToken, 'rejected',
      null, null, json([]), null, json({}), json({ status: 'rejected', reasons: ['synthetic'] }), 'agent-core-v4');
    return context;
  }

  const withoutPdf = await contextFor(['applyhome_apt', 'apt_trade']);
  assert.equal(Object.hasOwn(withoutPdf, 'noticeDocument'), false);

  const allowed = await contextFor([...collectedCaptureSources, ...supplementalSources]);
  const doc = allowed.noticeDocument;
  assert.deepEqual(doc.complexInfo, {
    status: 'confirmed', page: 2,
    fields: [{ label: '전매제한', value: '합성 3년' }],
    schedule: [{ label: '계약체결', value: '2026. 11. 10.', date: '2026-11-10' }],
    inquiry: { label: '분양문의', value: '000-0000-0000' },
  });
  // 업로드 근거 호실은 빠지고 공식 근거 호실만 가격 구성과 함께 들어간다.
  assert.deepEqual(doc.rooms.map(room => [room.room, room.salePriceWon, room.subtotalWon, room.page]),
    [['합성 101호', '700000000', '710000000', 5]]);
  assert.deepEqual(doc.rooms[0].salePriceItems, [{ key: 'land', won: '300000000' }, { key: 'building', won: '400000000' }]);
  assert.deepEqual(doc.rooms[0].requiredOptionItems, [{ key: 'balcony_extension', label: '발코니확장비', won: '10000000' }]);
  // 선택 주택형(01)의 합계 최소·최대 호실 일정만 넣는다.
  assert.equal(doc.paymentScheduleScope, 'min_and_max_total_rooms');
  assert.deepEqual(doc.paymentSchedules.map(item => [item.room, item.totalWon]),
    [['합성 103호', '690000000'], ['합성 104호', '750000000']]);
  assert.deepEqual(doc.paymentSchedules[0].installments[1], {
    stage: 'balance', won: '621000000', date: '2029-01-31', trigger: 'calendar_date', dateStatus: 'exact',
  });
  // 원문 재확인에는 공식 판본만 쓴다.
  assert.deepEqual(doc.pdf, {
    target: catalog.target, url: catalog.notice.link.value,
    documents: [{ id: officialId, version: officialVersion }],
  });
});

test('noticeDocument rejects upload requiredOptions, null/empty/stale evidence, unpermitted display, bad pdf URL, and oversized complexInfo', async () => {
  // 합성 자료: 공식 문서와 업로드·미수락 판본·누락 근거가 섞인 적대적 공고문 구조화 결과
  const officialId = 'applyhome:9900000001:9900000001:1:1';
  const officialVersion = 'sha256:' + 'a'.repeat(64);
  const staleVersion = 'sha256:' + 'c'.repeat(64);
  const uploadId = 'upload:synthetic-2';
  const uploadVersion = 'sha256:' + 'b'.repeat(64);

  const adversarialCatalog = {
    target: { houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05' },
    notice: { link: { kind: 'notice_page', status: 'reported',
      value: 'https://www.applyhome.co.kr/other/path?x=1' } },
    complexInfo: {
      status: 'confirmed',
      evidence: { document: officialId, version: staleVersion, page: 2 },
      fields: [{ key: 'resale_restriction', label: '전매제한', value: '구판본 5년' }],
      schedule: [],
      inquiry: null,
    },
    documents: [
      { id: officialId, version: officialVersion, source: 'official', status: 'accepted', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05', reasons: [] },
      { id: officialId, version: staleVersion, source: 'official', status: 'rejected', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05', reasons: ['superseded'] },
      { id: uploadId, version: uploadVersion, source: 'upload', status: 'accepted', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000001', edition: '2026-10-05', reasons: [] },
    ],
    rooms: [
      // 1) 분양가는 공식, 필수옵션은 업로드 근거 -> 제외돼야 한다.
      { room: '혼합 101호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { won: '700000000', evidence: [{ document: officialId, version: officialVersion, page: 5 }] },
        requiredOptions: { won: '20000000', evidence: [{ document: uploadId, version: uploadVersion, page: 1 }] },
        subtotal: { won: '720000000' } },
      // 2) 근거 객체에 document가 null/누락 -> SQL NULL 우회가 막혀야 한다.
      { room: '누락 102호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { won: '700000000', evidence: [{ page: 5 }] },
        requiredOptions: { won: '10000000', evidence: [{ document: officialId, version: officialVersion, page: 6 }] },
        subtotal: { won: '710000000' } },
      // 3) 같은 공식 ID이지만 rejected 구판본 -> 제외돼야 한다.
      { room: '구판 103호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { won: '700000000', evidence: [{ document: officialId, version: staleVersion, page: 5 }] },
        requiredOptions: { won: '10000000', evidence: [{ document: officialId, version: officialVersion, page: 6 }] },
        subtotal: { won: '710000000' } },
    ],
  };
  const badSchedules = [
    // 빈 evidence 배열 -> 제외돼야 한다.
    { room: '빈근거 201호', modelNo: '01', houseType: '084.0000A', item: 'sale_price', status: 'confirmed',
      totalWon: '700000000', reasons: [], evidence: [],
      installments: [{ stage: 'deposit', won: '70000000', timing: { date: null, dateStatus: 'relative', trigger: 'contract_signing', evidence: [] } }] },
    // document 누락 evidence -> 제외돼야 한다.
    { room: '널근거 202호', modelNo: '01', houseType: '084.0000A', item: 'sale_price', status: 'confirmed',
      totalWon: '710000000', reasons: [], evidence: [{ page: 7 }],
      installments: [{ stage: 'deposit', won: '71000000', timing: { date: null, dateStatus: 'relative', trigger: 'contract_signing', evidence: [] } }] },
    // 구판본 evidence -> 제외돼야 한다.
    { room: '구판일정 203호', modelNo: '01', houseType: '084.0000A', item: 'sale_price', status: 'confirmed',
      totalWon: '720000000', reasons: [], evidence: [{ document: officialId, version: staleVersion, page: 7 }],
      installments: [{ stage: 'deposit', won: '72000000', timing: { date: null, dateStatus: 'relative', trigger: 'contract_signing', evidence: [] } }] },
  ];

  async function readNoticeDoc(cat, scheds, afterInsert = null) {
    const owner = await createOwner();
    const { runId, snapshotId } = await finishCollectedRun(owner, [...collectedCaptureSources, ...supplementalSources]);
    await db.exec('reset role');
    await db.query(`insert into private.comparison_evidence_projections(run_id, snapshot_id, format_version, source_ids, projection)
      values ($1, $2, 1, array['applyhome_notice_pdf'], jsonb_build_object('catalog', $3::jsonb, 'tradeBatches', '[]'::jsonb))
      on conflict (run_id) do update set projection = excluded.projection`, [runId, snapshotId, json(cat)]);
    await db.query(`insert into private.analysis_funding_schedule_snapshots(snapshot_id, schedules) values ($1, $2::jsonb)
      on conflict (snapshot_id) do update set schedules = excluded.schedules`, [snapshotId, json(scheds)]);
    await as('service_role');
    await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
    await as('authenticated', owner.userId);
    await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '공고문 알려줘', 'price');
    await as('service_role');
    const job = await rpc('claim_agent_reply', 60);
    if (afterInsert) await afterInsert();
    const ctx = await rpc('read_agent_reply_context', job.replyId, job.generation, job.leaseToken);
    await rpc('complete_agent_reply', job.replyId, job.generation, job.leaseToken, 'rejected',
      null, null, json([]), null, json({}), json({ status: 'rejected', reasons: ['synthetic'] }), 'agent-core-v4');
    return ctx;
  }

  // 모든 항목이 무효·업로드·구판본·비허용 URL이면 noticeDocument 자체가 붙지 않는다.
  const rejectedCtx = await readNoticeDoc(adversarialCatalog, badSchedules);
  assert.equal(Object.hasOwn(rejectedCtx, 'noticeDocument'), false);

  // complexInfo가 120,000바이트를 넘으면 120,000바이트 이하로 잘라 내고 없던 rooms/paymentSchedules 표지는 만들지 않는다.
  const hugeCatalog = {
    ...adversarialCatalog,
    notice: { link: { kind: 'notice_page', status: 'reported',
      value: 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancDetail.do?houseManageNo=9900000001&pblancNo=9900000001' } },
    complexInfo: {
      status: 'confirmed',
      evidence: { document: officialId, version: officialVersion, page: 2 },
      fields: Array.from({ length: 300 }, (_, i) => ({
        key: 'other', label: `합성항목${i}`, value: '가'.repeat(180),
      })),
      schedule: [], inquiry: null,
    },
    rooms: [],
  };
  const boundedCtx = await readNoticeDoc(hugeCatalog, []);
  assert.ok(boundedCtx.noticeDocument);
  assert.ok(Buffer.byteLength(JSON.stringify(boundedCtx.noticeDocument), 'utf8') <= 120000);
  assert.equal(boundedCtx.noticeDocument.complexInfo, undefined);
  assert.equal(boundedCtx.noticeDocument.complexInfoScope, 'omitted_size_limit');
  assert.equal(boundedCtx.noticeDocument.paymentScheduleScope, undefined);
  assert.equal(boundedCtx.noticeDocument.roomsScope, undefined);

  // applyhome_notice_pdf의 display_permission이 거부되면 noticeDocument를 내보내지 않는다.
  const deniedDisplayCtx = await readNoticeDoc(hugeCatalog, [], async () => {
    await db.exec('reset role');
    await db.exec("update public.source_registry set display_permission = 'denied' where id = 'applyhome_notice_pdf'");
    await as('service_role');
  });
  assert.equal(Object.hasOwn(deniedDisplayCtx, 'noticeDocument'), false);
});

test('LLM condition proposal uses shared server validation, attaches strictly as pending, and invalid proposals are rejected', async () => {
  const owner = await createOwner();
  const { runId } = await finishSyntheticRun(owner);

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  // 1) 규칙 기반이 help로 분류한 자연어 턴에 LLM이 유효한 조건 변경 제안(거래 종류: 매매만)을 첨부한다.
  await as('authenticated', owner.userId);
  const reqId = randomUUID();
  const submitted = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, reqId, '매매 거래만 따로 볼 수 있을까?', 'help');
  const turnId = submitted.turns[0].id;
  assert.equal(submitted.turns[0].proposal, null);

  await as('service_role');
  const job = await rpc('claim_agent_reply', 60);
  const completed = await rpc(
    'complete_agent_reply',
    job.replyId, job.generation, job.leaseToken,
    'answered', 'change_conditions',
    '거래 종류를 아파트 매매만으로 좁히는 제안을 준비했습니다. 승인하시면 같은 수집본으로 다시 계산합니다.',
    json([{ kind: 'condition', reference: 'tradeKinds', label: '매매만 비교' }]),
    json({ kind: 'conditions', conditions: { tradeKinds: ['sale'] } }),
    json({ inputTokens: 400, outputTokens: 150, latencyMs: 600, estimatedCostUsd: '0.00230000', pricingAsOf: '2026-11-12' }),
    json({ status: 'passed', reasons: [] }),
    'agent-core-v1',
  );
  assert.equal(completed.status, 'answered');
  assert.equal(completed.proposalAttached, true);

  // LLM은 승인하지 않으며 proposal_status = 'pending'으로만 생성된다.
  await as('authenticated', owner.userId);
  const afterAttach = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.equal(afterAttach.turns[0].intent, 'change_conditions');
  assert.equal(afterAttach.turns[0].proposal.status, 'pending');
  assert.equal(afterAttach.turns[0].proposal.resultRunId, null);
  assert.deepEqual(afterAttach.turns[0].proposal.proposed, { tradeKinds: ['sale'] });
  assert.deepEqual(afterAttach.turns[0].proposal.previous, { tradeKinds: ['sale', 'presale_right', 'occupancy_right'] });

  // 원래 요청의 멱등 재전송도 충돌 없이 같은 대화 내역을 반환한다.
  const replayed = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, reqId, '매매 거래만 따로 볼 수 있을까?', 'help');
  assert.equal(replayed.turns.length, 1);
  assert.equal(replayed.turns[0].proposal.status, 'pending');

  // 2) Q-52: 공급면적 허용 범위(areaTolerancePercent)를 포함한 LLM 제안은 서버 검증이 거부하고 답변을 폐기한다.
  const badTurn = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '면적 범위를 3퍼센트로', 'help');
  await as('service_role');
  const badJob = await rpc('claim_agent_reply', 60);
  const badDone = await rpc(
    'complete_agent_reply',
    badJob.replyId, badJob.generation, badJob.leaseToken,
    'answered', 'change_conditions', '공급면적 허용 범위를 ±3%로 제안합니다.',
    json([]),
    json({ kind: 'conditions', conditions: { areaTolerancePercent: '3' } }),
    json({}),
    json({ status: 'passed', reasons: [] }),
    'agent-core-v1',
  );
  assert.equal(badDone.status, 'rejected');
  assert.equal(badDone.proposalAttached, false);
  assert.ok(badDone.validationReasons.includes('server_proposal_validation_failed'));

  await as('authenticated', owner.userId);
  const afterBad = await rpc('read_analysis_conversation', owner.analysisId, runId);
  assert.equal(afterBad.turns[1].id, badTurn.turns[1].id);
  assert.equal(afterBad.turns[1].proposal, null);
  assert.equal(afterBad.turns[1].agentReply.status, 'rejected');
  assert.equal(afterBad.turns[1].agentReply.answer, null);

  // 사용자가 승인한 경우에만 새 실행이 접수되고 공유 프로필은 유지된다.
  const approved = await rpc('decide_analysis_chat_turn', owner.analysisId, runId, turnId, 'approve');
  assert.equal(approved.turns[0].proposal.status, 'approved');
  assert.ok(approved.turns[0].proposal.resultRunId);
  await db.exec('reset role');
  const prof = await one('select revision from public.user_profiles where user_id = $1', [owner.userId]);
  assert.equal(prof.revision, 1);

  // 거절·취소한 LLM 제안은 새 실행을 만들지 않고 기존 조건을 유지한다.
  const { runId: freshRunId } = await finishSyntheticRun(owner);
  for (const decision of ['reject', 'cancel']) {
    await as('authenticated', owner.userId);
    const turnRes = await rpc('submit_analysis_chat_turn', owner.analysisId, freshRunId, randomUUID(), `매매만(${decision})`, 'help');
    const tid = turnRes.turns.at(-1).id;
    await db.exec('reset role');
    const { id: targetReplyId } = await one('select id from private.analysis_agent_replies where turn_id = $1', [tid]);
    await as('service_role');
    const j = await rpc('claim_agent_reply', 60, targetReplyId);
    assert.equal(j.turnId, tid);
    await rpc(
      'complete_agent_reply',
      j.replyId, j.generation, j.leaseToken,
      'answered', 'change_conditions', '거래 종류를 아파트 매매만으로 제안합니다.',
      json([]), json({ kind: 'conditions', conditions: { tradeKinds: ['sale'] } }),
      json({}), json({ status: 'passed', reasons: [] }), 'agent-core-v1',
    );
    await as('authenticated', owner.userId);
    const decided = await rpc('decide_analysis_chat_turn', owner.analysisId, freshRunId, tid, decision);
    const updatedTurn = decided.turns.find(t => t.id === tid);
    assert.equal(updatedTurn.proposal.status, decision === 'reject' ? 'rejected' : 'cancelled');
    assert.equal(updatedTurn.proposal.resultRunId, null);
  }
});

test('turn deletion cascade via resolve_turn_deletion_scope and account deletion remove agent replies and block stale workers', async () => {
  const owner = await createOwner();
  const peer = await createOwner();
  const { runId } = await finishSyntheticRun(owner);
  const { runId: peerRunId } = await finishSyntheticRun(peer);

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner.userId);
  const t1 = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '삭제할 턴 질문', 'scope');
  const turnId = t1.turns[0].id;
  await as('authenticated', peer.userId);
  await rpc('submit_analysis_chat_turn', peer.analysisId, peerRunId, randomUUID(), '타 계정 턴 질문', 'scope');

  // 소유자 턴을 작업자가 임대 중인 상태에서 소유자가 턴을 개별 삭제한다.
  await as('service_role');
  const leased = await rpc('claim_agent_reply', 60);
  assert.equal(leased.turnId, turnId);

  await as('authenticated', owner.userId);
  const impact = await rpc('read_deletion_impact', 'turn', turnId);
  assert.equal(impact.scope, 'turn');
  await rpc('delete_personal_data', 'turn', randomUUID(), turnId);

  // 턴 삭제 시 analysis_agent_replies도 FK cascade로 즉시 삭제되고, 임대 보유 작업자의 쓰기는 PT404로 차단된다.
  await db.exec('reset role');
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [owner.userId])).n, 0);
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [peer.userId])).n, 1);

  await as('service_role');
  await assert.rejects(rpc('read_agent_reply_context', leased.replyId, leased.generation, leased.leaseToken), replyNotFound);
  await assert.rejects(rpc('complete_agent_reply', leased.replyId, leased.generation, leased.leaseToken, 'rejected'), replyNotFound);

  // 계정 전체 삭제 시에도 해당 계정의 에이전트 응답이 전부 삭제되고 타 계정은 보존된다.
  await as('authenticated', owner.userId);
  const preDelete = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), '계정 삭제 전 질문', 'help');
  await db.exec('reset role');
  const preDeleteReply = await one('select id from private.analysis_agent_replies where turn_id = $1', [preDelete.turns[0].id]);
  await as('service_role');
  const claim = await rpc('claim_agent_reply', 180, preDeleteReply.id);
  await rpc('complete_agent_reply', claim.replyId, claim.generation, claim.leaseToken,
    'answered', 'help', '계정 삭제로 정리될 합성 답변',
    json([{ kind: 'external_web', reference: 'https://example.org/notice', label: '합성 출처' }]));
  await as('authenticated', owner.userId);
  await rpc('request_account_deletion', randomUUID());
  await db.exec('reset role');
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [owner.userId])).n, 0);
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [peer.userId])).n, 1);

  // 승인된 제안으로 파생된 후속 실행의 턴·에이전트 응답도 부모 턴 삭제 시 함께 정리된다.
  const chainOwner = await createOwner();
  const { runId: baseRunId } = await finishSyntheticRun(chainOwner);
  await as('authenticated', chainOwner.userId);
  const parentTurn = await rpc('submit_analysis_chat_turn', chainOwner.analysisId, baseRunId, randomUUID(), '매매만 따로 볼 수 있을까?', 'help');
  const parentTurnId = parentTurn.turns[0].id;
  await db.exec('reset role');
  const { id: parentReplyId } = await one('select id from private.analysis_agent_replies where turn_id = $1', [parentTurnId]);
  await as('service_role');
  const pj = await rpc('claim_agent_reply', 60, parentReplyId);
  assert.equal(pj.turnId, parentTurnId);
  await rpc('complete_agent_reply', pj.replyId, pj.generation, pj.leaseToken,
    'answered', 'change_conditions', '거래 종류를 매매만으로 제안합니다.',
    json([]), json({ kind: 'conditions', conditions: { tradeKinds: ['sale'] } }),
    json({}), json({ status: 'passed', reasons: [] }), 'agent-core-v1');
  await as('authenticated', chainOwner.userId);
  const approvedParent = await rpc('decide_analysis_chat_turn', chainOwner.analysisId, baseRunId, parentTurnId, 'approve');
  const childRunId = approvedParent.turns[0].proposal.resultRunId;
  await as('service_role');
  const childJob = await rpc('claim_analysis_run', 300, childRunId);
  const childWork = await rpc('read_comparison_work', childJob.runId, childJob.generation, childJob.leaseToken);
  const childComp = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, 'scripts')
from run_analysis_worker import prepare_comparison
selection, work = json.load(sys.stdin)
_, _, comp = prepare_comparison(selection, work)
print(json.dumps(comp, ensure_ascii=False))
`], { cwd: root, encoding: 'utf8', input: JSON.stringify([{ kind: 'snapshot', snapshotId: childJob.input.snapshotId }, childWork]) }));
  await rpc('finish_analysis_comparison', childJob.runId, childJob.generation, childJob.leaseToken, null, null, json(childComp));
  await as('authenticated', chainOwner.userId);
  await rpc('submit_analysis_chat_turn', chainOwner.analysisId, childRunId, randomUUID(), '후속 실행 질문', 'scope');
  await db.exec('reset role');
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [chainOwner.userId])).n, 2);

  await as('authenticated', chainOwner.userId);
  await rpc('delete_personal_data', 'turn', randomUUID(), parentTurnId);
  await db.exec('reset role');
  assert.equal((await one('select count(*)::int as n from private.analysis_agent_replies where user_id = $1', [chainOwner.userId])).n, 0);
});

// Q-68: 화면은 agentReply가 있으면 AI 답변(작성 중·상태 안내 포함)만, null이면 규칙 기반 답변만 보인다.
// 그래서 소유자 조회가 턴마다 대기열 상태 하나(또는 꺼짐일 때 null)만 내려주고, 꺼진 동안 만든 턴은 다시 켜도 대기열이 생기지 않아야 한다.
test('Q-68 owner conversation returns one agentReply per turn for each status and null only for agent-off turns', async () => {
  const owner = await createOwner();
  const { runId } = await finishSyntheticRun(owner);
  await db.exec('reset role');
  await db.query("delete from private.analysis_agent_replies where status in ('queued', 'leased')");
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  const ids = {};
  const submit = async (key, message, intent) => {
    await as('authenticated', owner.userId);
    const conv = await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), message, intent);
    ids[key] = conv.turns.at(-1).id;
  };
  const claim = async (key) => {
    await as('service_role');
    const claimed = await rpc('claim_agent_reply', 60);
    assert.equal(claimed.turnId, ids[key]);
    return claimed;
  };

  await submit('answered', '왜 이 거래만 포함됐어?', 'inclusion');
  const a = await claim('answered');
  assert.equal((await rpc('complete_agent_reply', a.replyId, a.generation, a.leaseToken,
    'answered', 'inclusion', '비교표에 포함된 주변 단지는 2곳입니다.',
    json([{ kind: 'comparison', reference: 'comparison/v1', label: '비교 결과 요약' }]))).status, 'answered');

  await submit('rejected', '보류 사유 알려줘', 'holds');
  const r = await claim('rejected');
  assert.equal((await rpc('complete_agent_reply', r.replyId, r.generation, r.leaseToken, 'rejected')).status, 'rejected');

  await submit('failed', '비교 지역 알려줘', 'scope');
  const f = await claim('failed');
  await rpc('fail_agent_reply', f.replyId, f.generation, f.leaseToken, 'llm_timeout');

  await submit('expired', '호실 가격 알려줘', 'price');
  const e = await claim('expired');
  await db.exec('reset role');
  await db.query("update private.analysis_agent_replies set lease_expires_at = clock_timestamp() - interval '5 seconds' where id = $1", [e.replyId]);

  await submit('leased', '계약 기간 알려줘', 'period');
  await claim('leased');

  await submit('queued', '무엇을 물어볼 수 있어?', 'help');

  await as('service_role');
  await rpc('configure_agent_settings', false, 'gpt-6.2-sol');
  await submit('off', '에이전트 꺼짐 질문', 'help');
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner.userId);
  const view = await rpc('read_analysis_conversation', owner.analysisId, runId);
  const byId = new Map(view.turns.map((t) => [t.id, t]));
  assert.equal(view.turns.length, 7);
  for (const status of ['queued', 'leased', 'answered', 'rejected', 'failed', 'expired']) {
    const reply = byId.get(ids[status]).agentReply;
    assert.equal(reply.status, status, status);
    assert.equal(reply.answer === null, status !== 'answered', status);
    assert.equal(reply.completedAt === null, status === 'queued' || status === 'leased', status);
  }
  assert.equal(byId.get(ids.off).agentReply, null);

  await db.exec('reset role');
  const rows = await db.query(
    'select turn_id, count(*)::int as n from private.analysis_agent_replies where user_id = $1 group by turn_id',
    [owner.userId],
  );
  assert.equal(rows.rows.length, 6);
  assert.ok(rows.rows.every((row) => row.n === 1 && row.turn_id !== ids.off));
  await as('service_role');
  await rpc('configure_agent_settings', false, 'gpt-6.2-sol');
  await db.exec('reset role');
});

// Q-67: 분석 대화 자료 검색 RPC. 합성 수집본에 합성 공식 공고문 자료를 넣고 권한·임대·하위 호환을 검사한다.
test('read_agent_reply_search_data returns leased analysis data filtered by LLM permission and keeps the context RPC unchanged', async () => {
  const officialId = 'applyhome:9900000001:9900000042:1:1';
  const officialVersion = 'sha256:' + 'd'.repeat(64);
  const uploadId = 'upload:synthetic-search';
  const uploadVersion = 'sha256:' + 'e'.repeat(64);
  const evidence = page => [{ document: officialId, version: officialVersion, page }];
  const room = (name, modelNo, sale, opt, page, extra = {}) => ({
    room: name, modelNo, houseType: modelNo === '01' ? '084.0000A' : '059.0000B', status: 'confirmed',
    salePrice: { status: 'confirmed', won: sale, evidence: evidence(page),
      components: { items: [{ key: 'land', label: '대지비', won: '300000000' }] } },
    requiredOptions: { status: 'confirmed', won: opt, evidence: evidence(page + 1) },
    subtotal: { status: 'confirmed', won: String(Number(sale) + Number(opt)) },
    unit: { buildings: [name.split(' ')[0]] }, ...extra,
  });
  const pdfCatalogPatch = {
    documents: [
      { id: officialId, version: officialVersion, source: 'official', status: 'accepted', originCheck: 'confirmed',
        houseManageNo: '9900000001', noticeNo: '9900000042', edition: 'synthetic-edition-1', reasons: [] },
      // 업로드 문서 목록 항목은 바인딩이 없으면 수집본 전체를 막으므로(아래 restricted 검사) 근거에서만 섞는다.
    ],
    complexInfo: {
      status: 'confirmed', evidence: { document: officialId, version: officialVersion, page: 2 },
      fields: [{ key: 'resale_restriction', label: '전매제한', value: '합성 3년 ' + '가'.repeat(320) + ' 끝' }],
      schedule: [{ key: 'move_in', label: '입주예정', value: '2028년 12월' }],
      inquiry: { label: '분양문의', value: '000-0000-0000' },
    },
    rooms: [
      room('101동 101호', '01', '700000000', '10000000', 5),
      room('205동 1203호', '02', '520000000', '8000000', 6),
      // 업로드 근거만 있는 호실은 빠져야 한다.
      { room: '업로드 301호', modelNo: '01', houseType: '084.0000A', status: 'confirmed',
        salePrice: { status: 'confirmed', won: '999000000', evidence: [{ document: uploadId, version: uploadVersion, page: 1 }] },
        requiredOptions: { status: 'confirmed', won: '1000000', evidence: [{ document: uploadId, version: uploadVersion, page: 1 }] },
        subtotal: { status: 'confirmed', won: '1000000000' } },
      // 분양가는 공식, 옵션은 업로드: 호실은 남되 금액 없이 보류로 표시한다.
      room('102동 102호', '01', '711000000', '12000000', 5, {
        requiredOptions: { status: 'confirmed', won: '12000000', evidence: [{ document: uploadId, version: uploadVersion, page: 1 }] } }),
    ],
  };
  const schedule = (roomName, modelNo, total) => ({
    room: roomName, modelNo, houseType: '084.0000A', item: 'sale_price', status: 'confirmed', totalWon: total, reasons: [],
    evidence: evidence(9),
    installments: [{ stage: 'interim', won: String(Number(total) / 10), timing: { date: '2027-06-15', dateStatus: 'exact', trigger: 'calendar_date', evidence: [] } }],
  });

  async function searchDataFor(allowed, { patch = true, mutate = null, message = '205동 분양가와 거래 알려줘' } = {}) {
    const owner = await createOwner();
    const { runId, snapshotId } = await finishCollectedRun(owner, allowed);
    await db.exec('reset role');
    if (patch) {
      await db.query(`update public.analysis_input_snapshots
        set result_snapshot = jsonb_set(result_snapshot, '{catalog}', (result_snapshot->'catalog') || $2::jsonb)
        where id = $1`, [snapshotId, json(pdfCatalogPatch)]);
      await db.query(`insert into private.analysis_funding_schedule_snapshots(snapshot_id, schedules) values ($1, $2::jsonb)
        on conflict (snapshot_id) do update set schedules = excluded.schedules`,
      [snapshotId, json([schedule('205동 1203호', '02', '520000000'), { ...schedule('101동 101호', '01', '700000000'),
        evidence: [{ document: uploadId, version: uploadVersion, page: 1 }] }])]);
    }
    await as('service_role');
    await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
    await as('authenticated', owner.userId);
    await rpc('submit_analysis_chat_turn', owner.analysisId, runId, randomUUID(), message, 'price');
    await as('service_role');
    const job = await rpc('claim_agent_reply', 60);
    if (mutate) await mutate(owner, job);
    const context = await rpc('read_agent_reply_context', job.replyId, job.generation, job.leaseToken);
    const data = await rpc('read_agent_reply_search_data', job.replyId, job.generation, job.leaseToken);
    await rpc('complete_agent_reply', job.replyId, job.generation, job.leaseToken, 'rejected',
      null, null, json([]), null, json({}), json({ status: 'rejected', reasons: ['synthetic'] }), 'agent-core-v6');
    return { context, data, owner, job, runId };
  }

  const all = [...collectedCaptureSources, ...supplementalSources];
  const { context, data } = await searchDataFor(all);
  assert.equal(data.status, 'ok');
  // 공고 API 필드와 주택형(공급면적)은 공고 출처가 허용될 때 들어간다.
  assert.equal(data.notice.source, 'applyhome_apt');
  assert.equal(data.notice.fields.MVN_PREARNGE_YM, '202812');
  assert.equal(data.housingTypes.source, 'applyhome_apt_model');
  assert.deepEqual(data.housingTypes.items.map(item => [item.modelNo, item.supplyAreaM2, item.topAmountWon]),
    [['01', '112.40', '750000000']]);
  // 문맥 noticeDocument와 달리 다른 주택형 호실·전체 길이 값·모든 납부 일정을 찾을 수 있다.
  const doc = data.noticeDocument;
  assert.equal(doc.source, 'applyhome_notice_pdf');
  assert.ok(doc.complexInfo.fields[0].value.endsWith(' 끝'));
  assert.deepEqual(doc.rooms.map(item => [item.room, item.status, item.salePriceWon ?? null, item.page]),
    [['101동 101호', 'confirmed', '700000000', 5], ['205동 1203호', 'confirmed', '520000000', 6],
      ['102동 102호', 'held', null, 5]]);
  assert.equal(doc.rooms[2].requiredOptionsWon, undefined);
  assert.ok(!JSON.stringify(doc).includes('업로드 301호'));
  assert.ok(!JSON.stringify(doc).includes('999000000'));
  assert.deepEqual(doc.paymentSchedules.map(item => [item.room, item.totalWon, item.page]), [['205동 1203호', '520000000', 9]]);
  assert.equal(doc.roomsTruncated, false);
  // 수집 실거래 행 전체(비교 단지 밖 거래 포함)와 수집 묶음 상태
  assert.ok(data.trades.rows.length >= 3);
  assert.equal(data.trades.totalRows, data.trades.rows.length);
  assert.ok(data.trades.rows.some(row => row.won === '515000000' && row.contractDate === '2026-10-20' && row.floor === '7'));
  assert.ok(data.trades.collections.every(col => ['apt_trade', 'apt_rights'].includes(col.source)));
  assert.ok(!JSON.stringify(data).includes('naver_news'));
  assert.ok(!JSON.stringify(data).includes(uploadId));
  // 기존 문맥 함수는 그대로다(운영 작업자 하위 호환): 새 키를 붙이지 않는다.
  assert.equal(Object.hasOwn(context, 'trades'), false);
  assert.equal(Object.hasOwn(context, 'searchData'), false);
  assert.ok(context.comparison && context.llmSourcePolicy);

  // 공고문 출처가 LLM 미허용이면 공고문 자료가 빠지고, 실거래 출처 미허용이면 거래 행이 빠진다.
  const noPdf = (await searchDataFor(all.filter(source => source !== 'applyhome_notice_pdf'))).data;
  assert.equal(noPdf.status, 'ok');
  assert.equal(Object.hasOwn(noPdf, 'noticeDocument'), false);
  const noTrades = (await searchDataFor(['applyhome_apt', 'applyhome_apt_model'])).data;
  assert.equal(Object.hasOwn(noTrades, 'trades'), false);
  assert.equal(Object.hasOwn(noTrades, 'noticeDocument'), false);
  assert.ok(noTrades.notice);

  // 표시 권한이 철회된 출처가 있는 수집본은 아무 자료도 돌려주지 않는다.
  const restricted = (await searchDataFor(all, { mutate: async () => {
    await db.exec('reset role');
    await db.exec("update public.source_registry set display_permission = 'denied' where id = 'apt_trade'");
    await as('service_role');
  } })).data;
  assert.deepEqual(restricted, { status: 'restricted' });
  // 활성 바인딩이 없는 업로드 문서가 수집본 문서 목록에 있으면 아무 자료도 돌려주지 않는다.
  const unboundUpload = (await searchDataFor(all, { mutate: async (owner) => {
    await db.exec('reset role');
    await db.query(`update public.analysis_input_snapshots set result_snapshot = jsonb_insert(result_snapshot,
      '{catalog,documents,0}', $2::jsonb) where analysis_id = $1`, [owner.analysisId, json({
      id: uploadId, version: uploadVersion, source: 'upload', status: 'accepted', originCheck: 'confirmed',
      houseManageNo: '9900000001', noticeNo: '9900000042', edition: 'synthetic-edition-1', reasons: [] })]);
    await db.query('delete from private.snapshot_document_sources where snapshot_id in (select id from public.analysis_input_snapshots where analysis_id = $1)', [owner.analysisId]);
    await as('service_role');
  } })).data;
  assert.deepEqual(unboundUpload, { status: 'restricted' });

  // 임대 토큰이 다르거나 만료되면 읽을 수 없고, 사용자·익명 역할은 실행 권한이 없다.
  const stale = await searchDataFor(all, { patch: false, mutate: async (_owner, job) => {
    await assert.rejects(rpc('read_agent_reply_search_data', job.replyId, job.generation, randomUUID()), staleLease);
    await assert.rejects(rpc('read_agent_reply_search_data', randomUUID(), job.generation, job.leaseToken), replyNotFound);
  } });
  assert.equal(stale.data.status, 'ok');
  for (const role of ['anon', 'authenticated']) {
    await as(role, role === 'authenticated' ? stale.owner.userId : '');
    await assert.rejects(rpc('read_agent_reply_search_data', stale.job.replyId, stale.job.generation, stale.job.leaseToken), forbidden);
  }
  await db.exec('reset role');
  const meta = await one(`select p.provolatile, p.prosecdef, p.proconfig,
    has_function_privilege('public', p.oid, 'EXECUTE') as pub,
    has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'read_agent_reply_search_data'`);
  assert.equal(meta.provolatile, 'v');
  assert.equal(meta.prosecdef, true);
  assert.ok(meta.proconfig?.includes('search_path=""'));
  assert.deepEqual({ pub: meta.pub, svc: meta.svc }, { pub: false, svc: true });

  // 합성 분석 실행은 수집 자료가 없으므로 unavailable이다(문맥만 검색).
  const synthOwner = await createOwner();
  const synth = await finishSyntheticRun(synthOwner);
  await as('authenticated', synthOwner.userId);
  await rpc('submit_analysis_chat_turn', synthOwner.analysisId, synth.runId, randomUUID(), '거래 알려줘', 'help');
  await as('service_role');
  const synthJob = await rpc('claim_agent_reply', 60);
  assert.deepEqual(await rpc('read_agent_reply_search_data', synthJob.replyId, synthJob.generation, synthJob.leaseToken),
    { status: 'unavailable' });
  await rpc('configure_agent_settings', false, 'gpt-6.2-sol');
  await db.exec('reset role');
});
