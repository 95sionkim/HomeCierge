// 합성 공고 색인과 PGlite로 채팅 홈 에이전트 응답 대기열, 임대 만료, Q-42 출처 llm_permission 필터,
// 확인 카드 결정(확인 실행·거절·취소 미실행), O-3 공유 프로필 변경안(pending), 타 계정 404,
// 메시지·채팅·계정 삭제 cascade, 기능 꺼짐 동작을 검증한다.
// 실제 인증·Storage·외부 API는 호출하지 않으며 모든 자료는 합성이다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { createBe03Db } from './helpers/be03-db.mjs';

const koreanDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
const allSources = [
  'applyhome_apt',
  'applyhome_remainder',
  'applyhome_apt_model',
  'applyhome_remainder_model',
  'mois_legal_region_codes',
  'naver_news',
];
const forbidden = { code: '42501' };
const notFound = { code: 'PT404' };
const conflict = { code: 'PT409' };
const invalid = { code: '22023' };
const recommendationConditions = {
  regionCodes: ['11', '11200', '1121510100'],
  salePriceBudgetMaxWon: '750000000',
  exclusiveArea: { basis: 'exclusive_area_class', min: 59, max: 84 },
  applicationStatuses: ['open', 'upcoming'],
};

let db;

async function one(sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}

async function as(role, userId = '', anonymous = false) {
  await db.exec('reset role');
  await db.query(
    "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)",
    [userId, JSON.stringify({ ...(userId ? { sub: userId } : {}), is_anonymous: anonymous })],
  );
  await db.exec(`set role ${role}`);
}

async function rpc(name, ...params) {
  const args = params.map((_, index) => `$${index + 1}`).join(', ');
  return (await one(`select public.${name}(${args}) as reply`, params)).reply;
}

const json = (value) => (value === null ? null : JSON.stringify(value));

async function createOwner() {
  await db.exec('reset role');
  const userId = randomUUID();
  await db.query('insert into auth.users(id, confirmed_at) values ($1, now())', [userId]);
  await db.query(
    'insert into public.user_profiles(user_id, search_conditions, revision) values ($1, $2, 1)',
    [userId, JSON.stringify({ region_codes: ['11215'], budget_max_won: '900000000' })],
  );
  return userId;
}

async function configureSources(llmAllowedSources = [
  'applyhome_apt',
  'applyhome_remainder',
  'applyhome_apt_model',
  'applyhome_remainder_model',
  'mois_legal_region_codes',
]) {
  await db.exec('reset role');
  await db.query(
    `insert into public.source_registry(id, display_name, storage_permission, reuse_permission, display_permission, llm_permission)
     select id, '합성 출처', 'allowed', 'allowed', 'allowed',
       case when id = 'naver_news' then 'denied' when id = any($2::text[]) then 'allowed' else 'unknown' end
     from unnest($1::text[]) as source(id)
     on conflict (id) do update set
       storage_permission = 'allowed', reuse_permission = 'allowed', display_permission = 'allowed',
       llm_permission = excluded.llm_permission, retention_days = null`,
    [allSources, llmAllowedSources],
  );
}

function makeSyntheticDirectory(observed = new Date()) {
  const day = koreanDate.format(observed);
  const start = koreanDate.format(new Date(observed.getTime() - 90 * 24 * 3600 * 1000));
  return {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt: observed.toISOString(),
    publicationWindow: { start, end: day },
    regionCodes: ['11200', '11215'],
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'complete' },
      ],
    },
    notices: [
      {
        houseManageNo: '9900000101',
        noticeNo: '9900000101',
        edition: day,
        title: '합성 가람 아파트',
        kind: 'new_sale',
        regionCode: '11200',
        moveIn: { start: '2027-06', end: '2027-06' },
        application: { start: day, end: day },
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.0000A', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_apt', 'applyhome_apt_model'],
        reasonCodes: [],
      },
      {
        houseManageNo: '9900000040',
        noticeNo: '9900000040',
        edition: day,
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        moveIn: null,
        application: { start: day, end: day },
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.9811C', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_remainder', 'applyhome_remainder_model'],
        reasonCodes: [],
      },
    ],
  };
}

async function publishSyntheticDirectory() {
  const idx = makeSyntheticDirectory();
  await as('service_role');
  await rpc(
    'publish_notice_directory',
    json(idx),
    json({ '11200': '서울특별시 성동구', '11215': '서울특별시 광진구' }),
  );
  return idx;
}

function makeSummary(index, appliedConditions, { matchedCount = 1, needsReviewCount = 1, zeroStatus = 'not_zero' } = {}) {
  const day = index.publicationWindow.end;
  return {
    contractVersion: 'chat-search-summary/v1',
    asOf: day,
    observedAt: index.observedAt,
    publicationWindow: index.publicationWindow,
    coverage: index.coverage,
    zeroStatus,
    scopeIssues: [],
    counts: { matched: matchedCount, needsReview: needsReviewCount, excluded: 0 },
    truncation: { truncated: false, matchedOmitted: 0, needsReviewOmitted: 0 },
    appliedConditions,
    regionLabels: { '11200': '서울특별시 성동구', '11215': '서울특별시 광진구' },
    matched: matchedCount
      ? [
          {
            houseManageNo: '9900000101',
            noticeNo: '9900000101',
            edition: day,
            title: '합성 가람 아파트',
            kind: 'new_sale',
            regionCode: '11200',
            regionName: '서울특별시 성동구',
            applicationStatus: 'open',
            modelsCount: 1,
            matchedRoomsCount: 2,
            needsReviewRoomsCount: 0,
            minSubtotalWon: '650000000',
            maxSubtotalWon: '680000000',
            reasonCodes: [],
          },
        ]
      : [],
    needsReview: needsReviewCount
      ? [
          {
            houseManageNo: '9900000040',
            noticeNo: '9900000040',
            edition: day,
            title: '합성 센트럴 아이파크',
            kind: 'resupply',
            regionCode: null,
            regionName: null,
            // 지역 코드 미확인 공고의 주소 기준 표시값(Q-54)
            addressRegion: '서울특별시 광진구',
            applicationStatus: 'open',
            modelsCount: 1,
            matchedRoomsCount: 0,
            needsReviewRoomsCount: 1,
            minSubtotalWon: null,
            maxSubtotalWon: null,
            reasonCodes: ['price_unverified'],
          },
        ]
      : [],
  };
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
});

beforeEach(async () => {
  await db.exec('reset role');
  await db.exec(`truncate
    private.retired_deletion_keys, private.data_deletion_objects, private.account_deletion_fences,
    private.data_deletion_requests, private.chat_agent_replies, private.analysis_agent_replies,
    private.analysis_chat_turns, private.search_profile_proposals, private.notice_directory_publication,
    private.notice_search_index, public.chat_messages, public.chats, public.profile_change_requests,
    public.user_profiles, public.source_registry, auth.users cascade;
    update private.agent_settings set enabled = false, model = 'gpt-6.2-sol';`);
  await configureSources();
});

after(async () => {
  await db?.close();
});

test('chat_agent_replies enables RLS with zero grants, stores no raw prompt/index, and enforces strict RPC grants', async () => {
  await db.exec('reset role');
  const tbl = await one(`select relrowsecurity as rls,
    has_table_privilege('public', 'private.chat_agent_replies', 'SELECT') as pub_sel,
    has_table_privilege('anon', 'private.chat_agent_replies', 'SELECT') as anon_sel,
    has_table_privilege('authenticated', 'private.chat_agent_replies', 'SELECT') as auth_sel,
    has_table_privilege('service_role', 'private.chat_agent_replies', 'SELECT') as svc_sel
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'private' and c.relname = 'chat_agent_replies'`);
  assert.equal(tbl.rls, true);
  assert.equal(tbl.pub_sel, false);
  assert.equal(tbl.anon_sel, false);
  assert.equal(tbl.auth_sel, false);
  assert.equal(tbl.svc_sel, false);

  const cols = (
    await db.query(
      `select column_name from information_schema.columns
       where table_schema = 'private' and table_name = 'chat_agent_replies'`,
    )
  ).rows.map((r) => r.column_name);
  for (const forbiddenCol of ['prompt_text', 'raw_prompt', 'raw_response', 'directory_index', 'raw_context']) {
    assert.ok(!cols.includes(forbiddenCol), forbiddenCol);
  }

  // service_role 전용 작업자 RPC를 authenticated/anon이 호출하면 42501로 차단된다.
  const owner = await createOwner();
  for (const role of ['anon', 'authenticated']) {
    await as(role, role === 'authenticated' ? owner : '');
    await assert.rejects(() => rpc('claim_chat_agent_reply', 60, null), forbidden);
    await assert.rejects(() => rpc('expire_stale_chat_agent_replies'), forbidden);
    await assert.rejects(() => rpc('read_chat_agent_reply_context', randomUUID(), 1, randomUUID()), forbidden);
    await assert.rejects(() => rpc('complete_chat_recommendation_reply', randomUUID(), 1, randomUUID(),
      '합성 조건', json(recommendationConditions)), forbidden);
    await assert.rejects(() => rpc('fail_chat_agent_reply', randomUUID(), 1, randomUUID(), 'err', '{}'), forbidden);
  }

  // 소유자 확인 RPC는 anon 차단
  await as('anon');
  await assert.rejects(() => rpc('prepare_chat_search_confirmation', randomUUID(), randomUUID()), forbidden);
  await assert.rejects(() => rpc('decide_chat_search_proposal', randomUUID(), randomUUID(), 'reject', null, null), forbidden);
});

test('feature disabled creates no chat agent queue rows and returns null agentReply', async () => {
  const owner = await createOwner();
  await as('authenticated', owner);
  const created = await rpc('create_chat', randomUUID(), '비활성 채팅');
  const posted = await rpc('post_chat_message', created.chat.chatId, randomUUID(), '광진구 7억 이하 찾아줘', 'help', null, null);
  assert.equal(posted.agentReply, null);
  assert.equal(posted.userMessage.agentReply, null);

  await db.exec('reset role');
  const count = await one('select count(*)::int as n from private.chat_agent_replies');
  assert.equal(count.n, 0);

  await as('authenticated', owner);
  const detail = await rpc('read_chat_detail', created.chat.chatId);
  assert.equal(detail.messages[0].agentReply, null);
});

test('queue, Q-42 llm_permission context filtering, lease expiry, fail, and cross-account 404 work accurately', async () => {
  const ownerA = await createOwner();
  const ownerB = await createOwner();
  await publishSyntheticDirectory();

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', ownerA);
  const chat = (await rpc('create_chat', randomUUID(), '탐색 채팅')).chat;
  const posted = await rpc(
    'post_chat_message',
    chat.chatId,
    randomUUID(),
    '광진구랑 성동구에서 7억 이하, 84㎡ 정도로 찾아줘',
    'help',
    null,
    null,
  );
  assert.equal(posted.agentReply.status, 'queued');
  assert.equal(posted.agentReply.model, 'gpt-6.2-sol');
  const replyId = posted.agentReply.id;

  // 타 계정(ownerB)은 read_chat_detail, prepare, decide 모두 PT404
  await as('authenticated', ownerB);
  await assert.rejects(() => rpc('read_chat_detail', chat.chatId), notFound);
  await assert.rejects(() => rpc('prepare_chat_search_confirmation', chat.chatId, replyId), notFound);
  await assert.rejects(() => rpc('decide_chat_search_proposal', chat.chatId, replyId, 'reject', null, null), notFound);

  // Q-42: applyhome_remainder를 미허용(unknown)으로 제한하면 context에서 제외된다.
  await configureSources(['mois_legal_region_codes', 'applyhome_apt', 'applyhome_apt_model']);
  await as('service_role');
  const job = await rpc('claim_chat_agent_reply', 60, replyId);
  assert.equal(job.replyId, replyId);
  assert.equal(job.generation, 1);
  assert.equal(job.model, 'gpt-6.2-sol');

  const ctx = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
  assert.equal(ctx.llmSourcePolicy.newsExcluded, true);
  assert.equal(ctx.llmSourcePolicy.hasRestrictedSources, true);
  assert.ok(ctx.llmSourcePolicy.restrictedSources.includes('applyhome_remainder'));
  assert.equal(ctx.regions.length, 2);
  assert.equal(ctx.directoryIndex.notices.length, 1);
  assert.equal(ctx.directoryIndex.notices[0].noticeNo, '9900000101');

  // 임대 만료 시 소유자 조회는 즉시 expired를 반환하고(작성 중 미표시), stale worker는 PT409로 차단된다.
  await db.exec('reset role');
  await db.query(
    "update private.chat_agent_replies set lease_expires_at = clock_timestamp() - interval '5 seconds' where id = $1",
    [replyId],
  );
  await as('authenticated', ownerA);
  const expiredDetail = await rpc('read_chat_detail', chat.chatId);
  assert.equal(expiredDetail.messages[0].agentReply.status, 'expired');

  await as('service_role');
  await assert.rejects(
    () => rpc('fail_chat_agent_reply', job.replyId, job.generation, job.leaseToken, 'llm_timeout', '{}'),
    conflict,
  );
  const expiredCount = await rpc('expire_stale_chat_agent_replies');
  assert.equal(expiredCount, 1);

  // 새 메시지의 실패 기록 확인
  await as('authenticated', ownerA);
  const posted2 = await rpc('post_chat_message', chat.chatId, randomUUID(), '두 번째 질문', 'help', null, null);
  await as('service_role');
  const job2 = await rpc('claim_chat_agent_reply', 60, posted2.agentReply.id);
  const failed = await rpc('fail_chat_agent_reply', job2.replyId, job2.generation, job2.leaseToken, 'llm_rate_limited', json({ latencyMs: 120 }));
  assert.equal(failed.status, 'failed');
  await as('authenticated', ownerA);
  const detail2 = await rpc('read_chat_detail', chat.chatId);
  const found2 = detail2.messages.find((m) => m.id === posted2.userMessage.id);
  assert.equal(found2.agentReply.status, 'failed');
  assert.equal(found2.agentReply.answer, null);
});

test('chat recommendation completion persists verified filters without search approval, analyses or profile changes', async () => {
  const owner = await createOwner();
  const peer = await createOwner();
  await configureSources();
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner);
  const chat = (await rpc('create_chat', randomUUID(), '합성 조건 대화')).chat;
  const message = await rpc('post_chat_message', chat.chatId, randomUUID(),
    '서울과 성동구, 중곡동에서 7억 5천 이하, 59~84㎡의 접수 중 또는 예정 공고 찾아줘', 'help', null, null);
  assert.equal(message.agentReply.status, 'queued');
  assert.equal(message.agentReply.recommendationConditions, undefined);
  const profileBefore = await rpc('read_search_profile');
  // 사용자가 첫 카드의 결과를 받기 전에 이미 보낸 발화.
  const early = await rpc('post_chat_message', chat.chatId, randomUUID(), '서울만 다시 보여줘', 'help', null, null);

  await as('service_role');
  const job = await rpc('claim_chat_agent_reply', 180, message.agentReply.id);
  const ctx = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
  assert.equal(ctx.directoryIndex, null);
  assert.ok(ctx.recommendationRegions.length > 4000);
  assert.ok(Buffer.byteLength(JSON.stringify(ctx.recommendationRegions), 'utf8') < 512 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(ctx), 'utf8') < 4 * 1024 * 1024);
  for (const [code, name] of [
    ['11', '서울특별시'], ['11200', '서울특별시 성동구'], ['1121510100', '서울특별시 광진구 중곡동'],
  ]) {
    assert.deepEqual(ctx.recommendationRegions.find(region => region.code === code), { code, name });
  }

  const complete = (conditions, citations = []) => rpc(
    'complete_chat_recommendation_reply', job.replyId, job.generation, job.leaseToken,
    '요청한 조건으로 공고를 확인합니다.', json(conditions), json(citations),
    json({ inputTokens: 100 }), json({ reasons: [] }), 'chat-agent-v2',
  );
  for (const changes of [
    { regionCodes: ['00'] }, { regionCodes: ['11200', '11200'] }, { regionCodes: [11200] },
    { regionCodes: ['1121599999'] }, { regionCodes: [] }, { regionCodes: { code: '11200' } },
    { exclusiveArea: undefined }, { exclusiveArea: [] },
    { exclusiveArea: { basis: 'exclusive_area_class', min: 59.5, max: 84 } },
    { exclusiveArea: { basis: 'exclusive_area_class', min: 85, max: 84 } },
    { exclusiveArea: { basis: 'exclusive_area_class', min: 59, max: 1000 } },
    { exclusiveArea: { basis: 'supply_area_m2', min: 59, max: 84 } },
    { salePriceBudgetMaxWon: '0750000000' }, { salePriceBudgetMaxWon: '-1' }, { salePriceBudgetMaxWon: 750000000 },
    { applicationStatuses: [] }, { applicationStatuses: ['closed'] }, { applicationStatuses: ['open', 'open'] },
    { searchProposal: recommendationConditions }, { rawBody: '합성 원문' },
  ]) await assert.rejects(complete({ ...recommendationConditions, ...changes }), invalid, JSON.stringify(changes));
  await assert.rejects(complete(recommendationConditions,
    [{ kind: 'external_web', reference: 'https://example.org/', label: '합성 출처' }]), invalid);
  await assert.rejects(complete(recommendationConditions, ['합성 근거']), invalid);
  await assert.rejects(complete(recommendationConditions,
    [{ kind: 'region', reference: '11200', extra: '합성 근거 제목 누락' }]), invalid);
  await assert.rejects(rpc('complete_chat_agent_reply', job.replyId, job.generation, job.leaseToken,
    'answered', 'recommendations', '잘못된 완료 경로'), invalid);

  await configureSources(['applyhome_apt', 'applyhome_apt_model']);
  await as('service_role');
  const restricted = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
  assert.deepEqual(restricted.recommendationRegions, []);
  await assert.rejects(complete(recommendationConditions), { code: 'PT403', message: 'profile_regions_unavailable' });

  await configureSources();
  await as('service_role');
  const done = await complete(recommendationConditions);
  assert.equal(done.status, 'answered');
  assert.equal(done.searchProposalAttached, false);
  assert.equal(done.profileChangeRequestId, null);
  await assert.rejects(complete(recommendationConditions), conflict);

  await as('authenticated', owner);
  const detail = await rpc('read_chat_detail', chat.chatId);
  const reply = detail.messages.find(row => row.id === message.userMessage.id).agentReply;
  assert.equal(reply.intent, 'recommendations');
  assert.deepEqual(reply.recommendationConditions, recommendationConditions);
  assert.equal(reply.lookupQuery, null);
  assert.equal(reply.searchProposal, null);
  assert.equal(reply.profileProposal, null);
  assert.deepEqual(detail.analyses, []);
  assert.deepEqual(await rpc('read_search_profile'), profileBefore);
  await assert.rejects(rpc('prepare_chat_search_confirmation', chat.chatId, job.replyId),
    { code: 'PT409', message: 'chat_search_proposal_missing' });
  await as('authenticated', peer);
  await assert.rejects(rpc('read_chat_detail', chat.chatId), notFound);

  await as('authenticated', owner);
  const follow = await rpc('post_chat_message', chat.chatId, randomUUID(), '서울만 다시 보여줘', 'help', null, null);
  const otherChat = (await rpc('create_chat', randomUUID(), '합성 별도 대화')).chat;
  const other = await rpc('post_chat_message', otherChat.chatId, randomUUID(), '서울만 다시 보여줘', 'help', null, null);
  await as('service_role');
  async function getEarlierCards(posted) {
    const task = await rpc('claim_chat_agent_reply', 180, posted.agentReply.id);
    const context = await rpc('read_chat_agent_reply_context', task.replyId, task.generation, task.leaseToken);
    return context.recentMessages.filter(row => row.recommendationConditions)
      .map(row => [row.role, row.content, row.recommendationConditions]);
  }
  assert.deepEqual(await getEarlierCards(early), []);
  assert.deepEqual(await getEarlierCards(other), []);
  assert.deepEqual(await getEarlierCards(follow), [['user', message.userMessage.content, recommendationConditions]]);

  await as('authenticated', owner);
  await rpc('delete_personal_data', 'message', randomUUID(), message.userMessage.id);
  await as('service_role');
  await assert.rejects(complete(recommendationConditions), notFound);
});

test('a zero budget, no size and one application status can persist, with an expired lease still fenced', async () => {
  const owner = await createOwner();
  await configureSources();
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  await as('authenticated', owner);
  const chat = (await rpc('create_chat', randomUUID(), '합성 조건 대화')).chat;
  const add = key => rpc('post_chat_message', chat.chatId, key, '성동구 접수 중 공고를 확인해 줘', 'help', null, null);
  const message = await add(randomUUID());
  const staleMessage = await add(randomUUID());
  await as('service_role');
  const job = await rpc('claim_chat_agent_reply', 180, message.agentReply.id);
  const oldJob = await rpc('claim_chat_agent_reply', 180, staleMessage.agentReply.id);
  await db.exec('reset role');
  await db.query("update private.chat_agent_replies set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1",
    [oldJob.replyId]);
  const filters = { regionCodes: ['11200'], salePriceBudgetMaxWon: '0', exclusiveArea: null, applicationStatuses: ['open'] };
  const complete = task => rpc('complete_chat_recommendation_reply', task.replyId, task.generation, task.leaseToken,
    '확정된 조건으로 살펴봅니다.', json(filters));
  await as('service_role');
  await assert.rejects(complete(oldJob), conflict);
  assert.equal((await complete(job)).status, 'answered');
  await as('authenticated', owner);
  const details = await rpc('read_chat_detail', chat.chatId);
  assert.deepEqual(details.messages.find(row => row.id === message.userMessage.id).agentReply.recommendationConditions, filters);
  const expired = details.messages.find(row => row.id === staleMessage.userMessage.id).agentReply;
  assert.equal(expired.status, 'expired');
  assert.equal(expired.recommendationConditions, undefined);
});

test('confirm executes and records summary idempotently, reject/cancel execute nothing, and O-3 profile proposal stays pending', async () => {
  const owner = await createOwner();
  const idx = await publishSyntheticDirectory();

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', owner);
  const chat = (await rpc('create_chat', randomUUID(), '확인 카드 채팅')).chat;
  const p1 = await rpc('post_chat_message', chat.chatId, randomUUID(), '광진구랑 성동구 7억 이하 84㎡ 다음에도 써줘', 'help', null, null);
  const p2 = await rpc('post_chat_message', chat.chatId, randomUUID(), '광진구 6억 이하 찾아줘', 'help', null, null);
  const p3 = await rpc('post_chat_message', chat.chatId, randomUUID(), '성동구 5억 이하 찾아줘', 'help', null, null);
  const p4 = await rpc('post_chat_message', chat.chatId, randomUUID(), '광진구 7억 이하 공급 84㎡', 'help', null, null);

  // Q-53: 이전 공급면적 범위(supplyArea)는 새 확인 카드로 받지 않는다(서버 검증 거부, 카드 미첨부).
  await as('service_role');
  const job4 = await rpc('claim_chat_agent_reply', 60, p4.agentReply.id);
  const comp4 = await rpc(
    'complete_chat_agent_reply', job4.replyId, job4.generation, job4.leaseToken, 'answered', 'search_confirm',
    '공급면적 84㎡로 확인 카드를 준비했습니다.', '[]',
    json({ regionCodes: ['11215'], budgetMaxWon: '700000000', supplyArea: { min: '84', max: '84', unit: 'm2' }, includeClosed: false }),
    null, null,
    json({ inputTokens: 1, outputTokens: 1, latencyMs: 1, estimatedCostUsd: '0.00000100', pricingAsOf: '2026-11-26' }),
    json({ status: 'passed', reasons: [] }), 'chat-agent-v1',
  );
  assert.equal(comp4.status, 'rejected');
  assert.equal(comp4.searchProposalAttached, false);

  // 1) p1 완료: searchProposal + profileProposal(O-3 pending) 동시 첨부
  await as('service_role');
  const job1 = await rpc('claim_chat_agent_reply', 60, p1.agentReply.id);
  const searchConditions = {
    regionCodes: ['11200', '11215'],
    budgetMaxWon: '700000000',
    exclusiveArea: { basis: 'exclusive_area_class', min: 84, max: 84 },
    includeClosed: false,
  };

  const comp1 = await rpc(
    'complete_chat_agent_reply',
    job1.replyId,
    job1.generation,
    job1.leaseToken,
    'answered',
    'search_confirm',
    '희망 지역과 예산 700,000,000원, 전용 84㎡형으로 확인 카드를 준비했습니다. 공유 프로필 변경안은 O-3에서 승인해 주세요.',
    json([{ kind: 'region', reference: '11200,11215', label: '공식 지역 코드' }]),
    json(searchConditions),
    json({
      patch: { region_codes: ['11200', '11215'], sale_price_budget_max_won: '700000000', exclusive_area_class_min: 84, exclusive_area_class_max: 84 },
      reason: '채팅 탐색 조건 재사용',
    }),
    null,
    json({ inputTokens: 400, outputTokens: 120, latencyMs: 300, estimatedCostUsd: '0.00200000', pricingAsOf: '2026-11-26' }),
    json({ status: 'passed', reasons: [] }),
    'chat-agent-v1',
  );
  assert.equal(comp1.status, 'answered');
  assert.equal(comp1.searchProposalAttached, true);
  assert.ok(comp1.profileChangeRequestId);

  // 공유 프로필은 절대 자동 승인되지 않으며 revision은 여전히 1이다.
  await as('authenticated', owner);
  const profBefore = await rpc('read_search_profile', null);
  assert.equal(profBefore.revision, 1);
  assert.equal(profBefore.conditions.budget_max_won, '900000000');
  const pendingProp = profBefore.proposals.find((p) => p.id === comp1.profileChangeRequestId);
  assert.equal(pendingProp.status, 'pending');
  assert.equal(pendingProp.analysisId, null);
  assert.equal(pendingProp.runId, null);

  // 확인 전 준비 RPC -> pending
  const prep = await rpc('prepare_chat_search_confirmation', chat.chatId, p1.agentReply.id);
  assert.equal(prep.status, 'pending');
  assert.deepEqual(prep.searchProposal.regionCodes, ['11200', '11215']);

  // appliedConditions 불일치 요약은 22023 거부
  const wrongSummary = makeSummary(idx, { ...searchConditions, budgetMaxWon: '800000000' });
  await assert.rejects(
    () => rpc('decide_chat_search_proposal', chat.chatId, p1.agentReply.id, 'confirm', json(searchConditions), json(wrongSummary)),
    invalid,
  );

  // 확인 실행 -> 결과 요약 저장 + chat_messages에 assistant 요약 메시지 기록
  const summary = makeSummary(idx, searchConditions);
  const confirmed = await rpc(
    'decide_chat_search_proposal',
    chat.chatId,
    p1.agentReply.id,
    'confirm',
    json(searchConditions),
    json(summary),
  );
  assert.equal(confirmed.agentReply.searchProposal.status, 'confirmed');
  assert.equal(confirmed.agentReply.searchProposal.resultSummary.counts.matched, 1);
  assert.equal(confirmed.agentReply.searchProposal.resultSummary.counts.needsReview, 1);
  assert.ok(confirmed.resultMessage.id);
  assert.match(confirmed.resultMessage.content, /조건 충족 1건, 확인 필요 1건/);
  assert.match(confirmed.resultMessage.content, /전용 평형 84㎡형/);
  assert.doesNotMatch(confirmed.resultMessage.content, /공급면적/);
  assert.equal(confirmed.agentReply.searchProposal.resultSummary.needsReview[0].addressRegion, '서울특별시 광진구');

  // 같은 조건으로 멱등 재확인 -> 중복 메시지 생성 없이 같은 resultMessage 반환
  const replayed = await rpc(
    'decide_chat_search_proposal',
    chat.chatId,
    p1.agentReply.id,
    'confirm',
    json(searchConditions),
    json(summary),
  );
  assert.equal(replayed.resultMessage.id, confirmed.resultMessage.id);

  // 다른 조건으로 재확인 -> PT409
  await assert.rejects(
    () => rpc('decide_chat_search_proposal', chat.chatId, p1.agentReply.id, 'confirm', json({ ...searchConditions, budgetMaxWon: '800000000' }), json(wrongSummary)),
    conflict,
  );

  // O-3에서 사용자가 직접 승인 -> user_profiles 갱신 + read_chat_detail에 approved 반영
  const profAfter = await rpc('decide_search_profile_change', comp1.profileChangeRequestId, 'approve');
  assert.equal(profAfter.revision, 2);
  assert.equal(profAfter.conditions.sale_price_budget_max_won, '700000000');
  assert.equal(profAfter.conditions.budget_max_won, '900000000');
  assert.equal(profAfter.conditions.exclusive_area_class_min, 84);
  assert.equal(profAfter.conditions.exclusive_area_class_max, 84);
  const detailAfterO3 = await rpc('read_chat_detail', chat.chatId);
  const m1 = detailAfterO3.messages.find((m) => m.id === p1.userMessage.id);
  assert.equal(m1.agentReply.profileProposal.status, 'approved');

  // 2) p2 거절 -> 검색 결과 메시지 미생성, 이후 확인 시 PT409
  await as('service_role');
  const job2 = await rpc('claim_chat_agent_reply', 60, p2.agentReply.id);
  await rpc(
    'complete_chat_agent_reply',
    job2.replyId, job2.generation, job2.leaseToken,
    'answered', 'search_confirm', '광진구 600,000,000원으로 확인 카드를 준비했습니다.',
    '[]', json({ regionCodes: ['11215'], budgetMaxWon: '600000000', includeClosed: false }),
    null, null, '{}', json({ status: 'passed', reasons: [] }), 'chat-agent-v1',
  );
  await as('authenticated', owner);
  const msgCountBeforeReject = (await rpc('read_chat_detail', chat.chatId)).messages.length;
  const rejected = await rpc('decide_chat_search_proposal', chat.chatId, p2.agentReply.id, 'reject', null, null);
  assert.equal(rejected.agentReply.searchProposal.status, 'rejected');
  assert.equal(rejected.resultMessage, null);
  assert.equal((await rpc('read_chat_detail', chat.chatId)).messages.length, msgCountBeforeReject);
  await assert.rejects(
    () => rpc('decide_chat_search_proposal', chat.chatId, p2.agentReply.id, 'confirm', json({ regionCodes: ['11215'], budgetMaxWon: '600000000', includeClosed: false }), json(makeSummary(idx, { regionCodes: ['11215'], budgetMaxWon: '600000000', includeClosed: false }))),
    conflict,
  );

  // 3) p3 취소 -> 미실행 + 잘못된 서버 제안(미확인 지역 코드 99999)은 rejected 처리되고 고아 프로필 행이 남지 않는다.
  await as('service_role');
  const job3 = await rpc('claim_chat_agent_reply', 60, p3.agentReply.id);
  const badComp = await rpc(
    'complete_chat_agent_reply',
    job3.replyId, job3.generation, job3.leaseToken,
    'answered', 'search_confirm', '확인 카드입니다.',
    '[]', json({ regionCodes: ['99999'], budgetMaxWon: '500000000', includeClosed: false }),
    json({ patch: { sale_price_budget_max_won: '500000000' }, reason: '고아 방지 확인' }),
    null, '{}', json({ status: 'passed', reasons: [] }), 'chat-agent-v1',
  );
  assert.equal(badComp.status, 'rejected');
  assert.equal(badComp.profileChangeRequestId, null);
  await db.exec('reset role');
  const orphanProps = await one("select count(*)::int as n from public.profile_change_requests where reason = '고아 방지 확인'");
  assert.equal(orphanProps.n, 0);
});

test('message, chat, and account deletion cascade chat_agent_replies and block in-flight workers with PT404', async () => {
  const ownerA = await createOwner();
  const ownerB = await createOwner();
  await publishSyntheticDirectory();

  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  await as('authenticated', ownerA);
  const chat1 = (await rpc('create_chat', randomUUID(), '삭제 테스트 1')).chat;
  const chat2 = (await rpc('create_chat', randomUUID(), '삭제 테스트 2')).chat;
  const msg1 = await rpc('post_chat_message', chat1.chatId, randomUUID(), '메시지 삭제 대상', 'help', null, null);
  const msg2 = await rpc('post_chat_message', chat1.chatId, randomUUID(), '채팅 삭제 대상', 'help', null, null);
  const msg3 = await rpc('post_chat_message', chat2.chatId, randomUUID(), '계정 삭제 대상', 'help', null, null);

  await as('authenticated', ownerB);
  const chatB = (await rpc('create_chat', randomUUID(), '타인 채팅')).chat;
  const msgB = await rpc('post_chat_message', chatB.chatId, randomUUID(), '타인 메시지', 'help', null, null);

  // 모든 작업을 임대해 둔 상태에서 각각 삭제해 cascade 및 작업자 PT404 차단을 검증한다.
  await as('service_role');
  const job1 = await rpc('claim_chat_agent_reply', 60, msg1.agentReply.id);
  const job2 = await rpc('claim_chat_agent_reply', 60, msg2.agentReply.id);
  const job3 = await rpc('claim_chat_agent_reply', 60, msg3.agentReply.id);

  // 1) 개별 메시지 삭제
  await as('authenticated', ownerA);
  await rpc('delete_personal_data', 'message', randomUUID(), msg1.userMessage.id);
  await as('service_role');
  await assert.rejects(
    () => rpc('complete_chat_agent_reply', job1.replyId, job1.generation, job1.leaseToken, 'answered', 'help', '답변', '[]', null, null, null, '{}', '{}', 'chat-agent-v1'),
    notFound,
  );

  // 2) 채팅 삭제
  await as('authenticated', ownerA);
  await rpc('delete_personal_data', 'chat', randomUUID(), chat1.chatId);
  await as('service_role');
  await assert.rejects(
    () => rpc('complete_chat_agent_reply', job2.replyId, job2.generation, job2.leaseToken, 'answered', 'help', '답변', '[]', null, null, null, '{}', '{}', 'chat-agent-v1'),
    notFound,
  );

  // 3) 계정 삭제 -> ownerA 잔여 응답 삭제·차단, ownerB 응답은 그대로 유지
  await as('authenticated', ownerA);
  await rpc('request_account_deletion', randomUUID());
  await as('service_role');
  await assert.rejects(
    () => rpc('complete_chat_agent_reply', job3.replyId, job3.generation, job3.leaseToken, 'answered', 'help', '답변', '[]', null, null, null, '{}', '{}', 'chat-agent-v1'),
    notFound,
  );

  await db.exec('reset role');
  const leftA = await one('select count(*)::int as n from private.chat_agent_replies where user_id = $1', [ownerA]);
  const leftB = await one('select count(*)::int as n from private.chat_agent_replies where user_id = $1 and id = $2', [ownerB, msgB.agentReply.id]);
  assert.equal(leftA.n, 0);
  assert.equal(leftB.n, 1);
});

test('a large historical directory remains complete in the owner API and partial within the worker context budget', async () => {
  const owner = await createOwner();
  await configureSources();
  const idx = makeSyntheticDirectory();
  const current = { ...idx.notices[0], models: [], sourceIds: ['applyhome_apt'] };
  const closedTitle = '합성 오래된 모집 공고 '.repeat(12).trim();
  idx.publicationScope = 'all_available';
  idx.publicationWindow.start = '2020-01-01';
  idx.coverage.sources[1].status = 'empty';
  idx.notices = [
    ...Array.from({ length: 3500 }, (_, index) => ({
      ...current, title: closedTitle, noticeNo: String(9_900_100_000 + index), edition: '2020-01-01',
      application: { start: '2020-01-02', end: '2020-01-03' },
    })),
    current,
  ];
  await as('service_role');
  await rpc('publish_notice_directory', json(idx),
    json({ '11200': '서울특별시 성동구', '11215': '서울특별시 광진구' }));
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  await as('authenticated', owner);
  const published = await rpc('read_notice_directory_index');
  assert.equal(published.notices.length, idx.notices.length);
  assert.equal(published.coverage.status, 'complete');
  assert.equal(published.publicationScope, 'all_available');
  const chat = (await rpc('create_chat', randomUUID(), '합성 전체 목록 대화')).chat;
  const sent = await rpc('post_chat_message', chat.chatId, randomUUID(), '공고를 찾아줘', 'help', null, null);
  await as('service_role');
  const job = await rpc('claim_chat_agent_reply', 180, sent.agentReply.id);
  const context = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
  assert.ok(context.recommendationRegions.length > 4000);
  assert.ok(Buffer.byteLength(JSON.stringify(context), 'utf8') < 4 * 1024 * 1024);
  assert.equal(context.directoryIndex.coverage.status, 'partial');
  assert.ok(context.directoryIndex.notices.length < idx.notices.length);
  assert.ok(context.directoryIndex.notices.some(notice => notice.noticeNo === current.noticeNo));
});

test('worker context keeps 공고명 keyword matches first when trimming and adds moveIn and model price fields', async () => {
  const owner = await createOwner();
  await configureSources();
  const idx = makeSyntheticDirectory();
  const current = { ...idx.notices[0], models: [], sourceIds: ['applyhome_apt'] };
  const closedTitle = '합성 오래된 모집 공고 '.repeat(12).trim();
  // 합성 자료: 바이트 상한으로 대부분 잘리는 오래된 공고 사이에 키워드가 맞는 과거 공고 한 건을 둔다.
  const keyword = {
    ...idx.notices[0], title: '합성 원펜타스 리버뷰', noticeNo: '9900099999', houseManageNo: '9900099999',
    edition: '2020-01-01', application: { start: '2020-01-02', end: '2020-01-03' },
    moveIn: { start: '2023-08', end: '2023-08' },
    models: [{ modelNo: '01', houseType: '059.9314B', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '815000000' }],
  };
  idx.publicationScope = 'all_available';
  idx.publicationWindow.start = '2020-01-01';
  idx.coverage.sources[1].status = 'empty';
  idx.notices = [
    ...Array.from({ length: 3500 }, (_, index) => ({
      ...current, title: closedTitle, noticeNo: String(9_900_100_000 + index), edition: '2020-01-01',
      application: { start: '2020-01-02', end: '2020-01-03' },
    })),
    keyword,
    current,
  ];
  await as('service_role');
  await rpc('publish_notice_directory', json(idx),
    json({ '11200': '서울특별시 성동구', '11215': '서울특별시 광진구' }));
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  await as('authenticated', owner);
  const chat = (await rpc('create_chat', randomUUID(), '합성 키워드 대화')).chat;
  const sent = await rpc('post_chat_message', chat.chatId, randomUUID(), '원펜타스를 청약 공고에서 찾아줘', 'help', null, null);
  await as('service_role');
  const job = await rpc('claim_chat_agent_reply', 180, sent.agentReply.id);
  const context = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
  assert.equal(context.directoryIndex.coverage.status, 'partial');
  const kept = context.directoryIndex.notices.find(notice => notice.noticeNo === keyword.noticeNo);
  assert.ok(kept, '키워드가 맞는 과거 공고가 문맥에 남아야 한다');
  assert.deepEqual(kept.moveIn, { start: '2023-08', end: '2023-08' });
  assert.deepEqual(kept.models, [{ modelNo: '01', houseType: '059.9314B', apiTopPriceWon: '815000000' }]);
  assert.ok(context.directoryIndex.notices.some(notice => notice.noticeNo === current.noticeNo));

  await db.exec('reset role');
  assert.deepEqual((await one(`select private.chat_lookup_keywords($1) as words`, ['래미안 원펜타스를 청약 공고에서 찾아줘'])).words,
    ['래미안', '원펜타스']);
});

test('chat_lookup_keywords matches the shared synthetic token table and enforces strict function grants and search_path', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../fixtures/lookup-keyword-tokens.json', import.meta.url), 'utf8'));
  assert.equal(fixture.dataOrigin, 'synthetic');
  assert.ok(fixture.cases.length >= 30);

  await db.exec('reset role');
  for (const entry of fixture.cases) {
    const row = await one('select private.chat_lookup_keywords($1) as words', [entry.input]);
    assert.deepEqual(row.words, entry.expected, entry.id);
  }

  // private 함수 권한 전면 회수, search_path='', public RPC는 service_role 전용 확인
  const fns = (await db.query(`
    select n.nspname, p.proname, p.proconfig,
           has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
           has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
           has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('chat_lookup_keywords', 'read_chat_agent_reply_context'))
       or (n.nspname = 'public' and p.proname = 'read_chat_agent_reply_context')
    order by 1, 2
  `)).rows;
  assert.equal(fns.length, 3);
  for (const fn of fns) {
    assert.ok(Array.isArray(fn.proconfig) && fn.proconfig.includes('search_path=""'), `${fn.nspname}.${fn.proname}`);
    assert.equal(fn.pub_exec, false);
    assert.equal(fn.anon_exec, false);
    assert.equal(fn.auth_exec, false);
    assert.equal(fn.svc_exec, fn.nspname === 'public');
  }
});

test('worker context enforces applyhome_notice_pdf llm_permission on supplyAreaM2 and keeps multi-keyword, NFD, and number hits in 3.2MB+ directory', async () => {
  const owner = await createOwner();
  await db.exec('reset role');
  await db.query(
    `insert into public.source_registry(id, display_name, storage_permission, reuse_permission, display_permission, llm_permission)
     values ('applyhome_notice_pdf', '합성 공고 PDF', 'allowed', 'allowed', 'allowed', 'denied')
     on conflict (id) do update set storage_permission = 'allowed', reuse_permission = 'allowed',
       display_permission = 'allowed', llm_permission = 'denied'`,
  );
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');

  // 1) notice_directory_publication 없이 notice_search_index로 폴백할 때 applyhome_notice_pdf 미허용이면 supplyAreaM2를 제외한다.
  const observed = new Date();
  const day = koreanDate.format(observed);
  const start = koreanDate.format(new Date(observed.getTime() - 90 * 24 * 3600 * 1000));
  const docRef = { document: 'applyhome:9900000101:9900000101:1:1', version: 'sha256:' + 'a'.repeat(64), page: 2 };
  const searchIdx = {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt: observed.toISOString(),
    publicationWindow: { start, end: day },
    regionCodes: ['11200'],
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'empty' },
      ],
    },
    notices: [{
      houseManageNo: '9900000101', noticeNo: '9900000101', edition: day,
      title: '합성 가람 아파트', kind: 'new_sale', regionCode: '11200',
      moveIn: { start: '2028-05', end: '2028-05' },
      application: { start: day, end: day },
      inventoryComplete: true,
      models: [{
        modelNo: '01', houseType: '084.0000A', supplyAreaM2: '112.40',
        areaEvidence: [docRef],
        rooms: [{ room: '101동 101호', subtotalWon: '815000000', priceEvidence: [docRef] }],
        apiTopPriceWon: '815000000',
      }],
      sourceIds: ['applyhome_apt', 'applyhome_apt_model', 'applyhome_notice_pdf'],
      reasonCodes: [],
    }],
  };
  await db.exec('reset role');
  await db.query('insert into private.notice_search_index(index_value) values ($1::jsonb)', [json(searchIdx)]);
  await as('authenticated', owner);
  const permChat = (await rpc('create_chat', randomUUID(), '합성 PDF 권한 대화')).chat;
  const permMsg = await rpc('post_chat_message', permChat.chatId, randomUUID(), '가람 아파트 알려줘', 'help', null, null);
  await as('service_role');
  const permJob = await rpc('claim_chat_agent_reply', 180, permMsg.agentReply.id);
  const deniedCtx = await rpc('read_chat_agent_reply_context', permJob.replyId, permJob.generation, permJob.leaseToken);
  assert.equal(deniedCtx.directoryIndex.notices[0].models[0].supplyAreaM2, undefined);
  assert.equal(deniedCtx.directoryIndex.notices[0].models[0].apiTopPriceWon, '815000000');

  await db.exec('reset role');
  await db.query("update public.source_registry set llm_permission = 'allowed' where id = 'applyhome_notice_pdf'");
  await as('service_role');
  const allowedCtx = await rpc('read_chat_agent_reply_context', permJob.replyId, permJob.generation, permJob.leaseToken);
  assert.equal(allowedCtx.directoryIndex.notices[0].models[0].supplyAreaM2, '112.40');

  // 2) 3.2MB 이상 합성 색인(5,502건): 다중 키워드('래미안 원펜타스')가 단일 키워드('래미안') 3,200건에 밀리지 않고 보존되며,
  // NFD 한글·10자리 공고번호도 보존되고 결과 크기가 1.5MB 이하이며 coverage는 partial이다.
  const bigNotices = Array.from({ length: 5500 }, (_, i) => ({
    houseManageNo: String(9_900_100_000 + i),
    noticeNo: String(9_900_100_000 + i),
    edition: i < 3200 ? '2025-06-01' : '2021-01-01',
    title: i < 3200 ? `합성 래미안 일반 단지 ${String(i).padStart(4, '0')} 모집공고` : `합성 오래된 단지 ${String(i).padStart(4, '0')} 모집공고`,
    kind: 'new_sale',
    regionCode: i % 2 === 0 ? '11200' : '11215',
    moveIn: { start: '2027-06', end: '2027-06' },
    application: { start: '2025-06-02', end: '2025-06-03' },
    inventoryComplete: false,
    models: [
      { modelNo: '01', houseType: '059.9314A', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '650000000' },
      { modelNo: '02', houseType: '084.9811B', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '890000000' },
    ],
    sourceIds: ['applyhome_apt', 'applyhome_apt_model'],
    reasonCodes: [],
  }));
  const target = {
    houseManageNo: '9900099999', noticeNo: '9900099999', edition: '2020-01-01',
    title: '합성 래미안 원펜타스', kind: 'new_sale', regionCode: '11215',
    moveIn: { start: '2024-08', end: '2024-08' },
    application: { start: '2020-01-02', end: '2020-01-03' },
    inventoryComplete: false,
    models: [{ modelNo: '01', houseType: '084.0000A', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '1520000000' }],
    sourceIds: ['applyhome_apt', 'applyhome_apt_model'],
    reasonCodes: [],
  };
  bigNotices.push(target);
  const bigDir = {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt: observed.toISOString(),
    publicationWindow: { start: '2020-01-01', end: day },
    publicationScope: 'all_available',
    regionCodes: ['11200', '11215'],
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'empty' },
      ],
    },
    notices: bigNotices,
  };
  const bigJson = json(bigDir);
  assert.ok(Buffer.byteLength(bigJson, 'utf8') > 3_200_000, '합성 색인은 3.2MB 이상이어야 한다');
  await as('service_role');
  await rpc('publish_notice_directory', bigJson, json({ '11200': '서울특별시 성동구', '11215': '서울특별시 광진구' }));

  for (const [label, message] of [
    ['multi_keyword', '래미안 원펜타스 청약 공고 알려줘'],
    ['attached_cheongyak', '래미안원펜타스청약'],
    ['attached_multi_suffix', '원펜타스분양일정알려줘'],
    ['nfd_keyword', '원펜타스 청약 공고 알려줘'.normalize('NFD')],
    ['notice_number', '9900099999 알려줘'],
  ]) {
    await as('authenticated', owner);
    const chat = (await rpc('create_chat', randomUUID(), `합성_${label}`)).chat;
    const sent = await rpc('post_chat_message', chat.chatId, randomUUID(), message, 'help', null, null);
    await as('service_role');
    const job = await rpc('claim_chat_agent_reply', 180, sent.agentReply.id);
    const ctx = await rpc('read_chat_agent_reply_context', job.replyId, job.generation, job.leaseToken);
    assert.equal(ctx.directoryIndex.coverage.status, 'partial', label);
    assert.ok(Buffer.byteLength(JSON.stringify(ctx.directoryIndex.notices), 'utf8') <= 1_500_000, label);
    assert.ok(ctx.directoryIndex.notices.some(n => n.noticeNo === target.noticeNo), `${label}: 대상 공고 보존 필요`);
  }
});

test('소유자만 대기·실행 중 탐색을 중지하며 같은 요청의 재시도와 늦은 답변이 안전하다', async () => {
  const owner = await createOwner(), other = await createOwner();
  await as('service_role');
  await rpc('configure_agent_settings', true, 'gpt-6.2-sol');
  await as('authenticated', owner);
  const { chat } = await rpc('create_chat', randomUUID(), '합성 중지 검수');
  const post = () => rpc('post_chat_message', chat.chatId, randomUUID(), '서울에서 찾아줘', 'help', null, null);
  const queued = (await post()).agentReply.id;
  const leased = (await post()).agentReply.id;
  await as('authenticated', other);
  await assert.rejects(rpc('cancel_chat_agent_reply', chat.chatId, queued), notFound);
  await as('authenticated', owner);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await rpc('cancel_chat_agent_reply', chat.chatId, queued)).agentReply.status, 'cancelled');
  }
  await as('service_role');
  assert.equal(await rpc('claim_chat_agent_reply', 60, queued), null);
  const job = await rpc('claim_chat_agent_reply', 60, leased);
  assert.equal(await rpc('chat_agent_lease_active', leased, job.generation, job.leaseToken), true);
  await as('authenticated', owner);
  assert.equal((await rpc('cancel_chat_agent_reply', chat.chatId, leased)).agentReply.status, 'cancelled');
  assert.equal((await rpc('read_chat_detail', chat.chatId)).messages.filter(m => m.agentReply?.status === 'cancelled').length, 2);
  await as('service_role');
  assert.equal(await rpc('chat_agent_lease_active', leased, job.generation, job.leaseToken), false);
  await assert.rejects(rpc('fail_chat_agent_reply', leased, job.generation, job.leaseToken, 'llm_timeout'), conflict);
});
