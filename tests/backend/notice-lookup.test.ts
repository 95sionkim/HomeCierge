// 네트워크·실제 계정 없이 공고 찾기(S-02), 규칙 기반 채팅 분류, 채팅 API 라우트를 합성 자료로 검사한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createHandler } from '../../src/server/handler.js';
import type { Backend, Environment } from '../../src/server/handler.js';
import { ApiError } from '../../src/server/http-input.js';
import { createBackend } from '../../src/server/supabase.js';
import {
  classifyChatInput,
  evaluateNoticeLookup,
  lookupKeywordTokens,
  parseNoticeLookupQuery,
} from '../../src/server/notice-lookup.js';
import type { ChatHomeOperation } from '../../src/server/notice-lookup.js';

const env: Environment = {
  SUPABASE_URL: 'https://synthetic.invalid',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_SYNTHETIC_NOT_A_REAL_KEY',
  APP_ENV: 'preview',
  ALLOWED_ORIGINS: 'https://frontend.invalid',
};
const auth = { Authorization: 'Bearer SYNTHETIC_USER_TOKEN' };
const jsonHeaders = { ...auth, 'Content-Type': 'application/json' };
const asOf = '2026-11-22';
const observedAt = '2026-11-22T00:17:00+09:00';
const publicationWindow = { start: '2026-08-25', end: '2026-11-22' };
const chatId = 'c1000000-0000-4000-8000-000000000001';
const requestId = 'c1000000-0000-4000-8000-000000000002';
const analysisId = 'c1000000-0000-4000-8000-000000000003';
const runId = 'c1000000-0000-4000-8000-000000000004';

function syntheticIndex(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt,
    publicationWindow,
    regionCodes: ['11200', '11215'],
    regionNames: { '11215': '서울특별시 광진구', '11200': '서울특별시 성동구' },
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'complete' },
      ],
    },
    notices: [
      {
        houseManageNo: '9900000019',
        noticeNo: '9900000019',
        edition: '2026-09-01',
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        application: { start: '2026-09-05', end: '2026-09-06' },
        moveIn: null,
        inventoryComplete: false,
        models: [],
        sourceIds: ['applyhome_remainder'],
        reasonCodes: ['model_unverified'],
      },
      {
        houseManageNo: '9900000040',
        noticeNo: '9900000040',
        edition: '2026-10-23',
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        application: { start: '2026-10-28', end: '2026-10-29' },
        moveIn: null,
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.9811C', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_remainder', 'applyhome_remainder_model'],
        reasonCodes: [],
      },
      {
        houseManageNo: '9900000101',
        noticeNo: '9900000102',
        edition: '2026-11-10',
        title: '합성 가람 아파트',
        kind: 'new_sale',
        regionCode: '11200',
        application: { start: '2026-11-20', end: '2026-11-24' },
        moveIn: null,
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.0000A', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_apt', 'applyhome_apt_model'],
        reasonCodes: [],
      },
      {
        houseManageNo: '9900000999',
        noticeNo: '9900000999',
        edition: '2026-11-11',
        title: '합성 제외 오피스텔',
        kind: 'unsupported',
        regionCode: '11215',
        application: { start: '2026-11-20', end: '2026-11-22' },
        moveIn: null,
        inventoryComplete: false,
        models: [],
        sourceIds: ['applyhome_apt'],
        reasonCodes: ['notice_kind_unsupported'],
      },
    ],
    ...overrides,
  };
}

function makeBackend(overrides: Partial<Backend> = {}): Backend {
  return {
    getUser: async () => ({ id: 'u1000000-0000-4000-8000-000000000001', isAnonymous: false }),
    getProfile: async () => null,
    getUploadContent: async () => null,
    runAnalysis: async () => { throw new Error('unexpected'); },
    getNoticeSearchIndex: async () => syntheticIndex(),
    getFundingInputs: async () => { throw new Error('unexpected'); },
    getLegalEvidence: async () => { throw new Error('unexpected'); },
    prepareCommute: async () => { throw new Error('unexpected'); },
    prepareRegionalNews: async () => { throw new Error('unexpected'); },
    getComparison: async () => { throw new Error('unexpected'); },
    getComparisonEvidence: async () => { throw new Error('unexpected'); },
    analysisConversation: async () => { throw new Error('unexpected'); },
    savedReport: async () => { throw new Error('unexpected'); },
    dataDeletion: async () => { throw new Error('unexpected'); },
    chatHome: async () => { throw new Error('unexpected_chat_home'); },
    ...overrides,
  };
}

const req = (path: string, init: RequestInit = {}) => new Request(`https://api.invalid${path}`, init);

test('parseNoticeLookupQuery strictly validates query keys, modes, digits and lengths', () => {
  assert.deepEqual(parseNoticeLookupQuery(new URLSearchParams('q=합성 가람')), {
    raw: '합성 가람', normalized: '합성 가람', mode: 'name',
  });
  assert.deepEqual(parseNoticeLookupQuery(new URLSearchParams('q=9900000040')), {
    raw: '9900000040', normalized: '9900000040', mode: 'number',
  });
  assert.deepEqual(parseNoticeLookupQuery(new URLSearchParams('q=9900-000040&mode=number')), {
    raw: '9900-000040', normalized: '9900000040', mode: 'number',
  });
  assert.deepEqual(parseNoticeLookupQuery(new URLSearchParams('q=9900000040&mode=name')), {
    raw: '9900000040', normalized: '9900000040', mode: 'name',
  });
  for (const bad of [
    '',
    'q=',
    'q=%20%20',
    'q=abc&mode=number',
    'q=12345678901&mode=number',
    'q=합성&mode=other',
    'q=합성&q=중복',
    'q=합성&extra=1',
    `q=${'가'.repeat(121)}`,
  ]) {
    assert.equal(parseNoticeLookupQuery(new URLSearchParams(bad)), null, bad);
  }
});

test('classifyChatInput deterministically separates notice number, notice name, PDF guidance and free questions', () => {
  assert.deepEqual(classifyChatInput('9900000040'), {
    message: '9900000040', action: 'lookup', query: '9900000040', mode: 'number',
  });
  assert.deepEqual(classifyChatInput('공고번호 9900000040 찾아줘'), {
    message: '공고번호 9900000040 찾아줘', action: 'lookup', query: '9900000040', mode: 'number',
  });
  assert.deepEqual(classifyChatInput('합성 센트럴 아이파크 찾아주세요'), {
    message: '합성 센트럴 아이파크 찾아주세요', action: 'lookup', query: '합성 센트럴 아이파크', mode: 'name',
  });
  assert.deepEqual(classifyChatInput('공고 PDF 올리기'), {
    message: '공고 PDF 올리기', action: 'pdf_guide', query: null, mode: null,
  });
  for (const freeQuestion of [
    '여기 청약 자격 되나요?',
    '집값 오를까요?',
    '안녕하세요',
    '대출 얼마나 나오나요',
    '합성 센트럴 아이파크 사도 될까요?',
    '공고 찾아줘',
  ]) {
    assert.equal(classifyChatInput(freeQuestion)?.action, 'help', freeQuestion);
  }
  assert.equal(classifyChatInput('   '), null);
  assert.equal(classifyChatInput('가'.repeat(801)), null);
  assert.equal(classifyChatInput('abc', 'number'), null);
});

test('evaluateNoticeLookup never merges same-name editions, distinguishes metadata, and exposes out-of-scope limits', () => {
  const byName = evaluateNoticeLookup(
    syntheticIndex(),
    { raw: '합성센트럴아이파크', normalized: '합성센트럴아이파크', mode: 'name' },
    asOf,
  );
  assert.equal(byName.contractVersion, 'notice-lookup/v1');
  assert.equal(byName.counts.matched, 2);
  assert.equal(byName.counts.returned, 2);
  assert.equal(byName.counts.sameTitleGroups, 1);
  assert.equal(byName.counts.excludedUnsupported, 1);
  assert.deepEqual(byName.publicationWindow, publicationWindow);
  assert.equal(byName.observedAt, observedAt);
  assert.match(byName.outOfScopeNotice, /조회 범위 밖/);

  // 최신 공고일이 먼저 오며 이름만 같은 두 회차가 합쳐지지 않는다.
  assert.deepEqual(
    byName.notices.map((n) => [n.noticeNo, n.houseManageNo, n.edition, n.kind, n.applicationStatus, n.sameTitleCount]),
    [
      ['9900000040', '9900000040', '2026-10-23', 'resupply', 'closed', 2],
      ['9900000019', '9900000019', '2026-09-01', 'resupply', 'closed', 2],
    ],
  );
  assert.ok(byName.notices[0]!.models[0]!.analysisInput);
  assert.equal(byName.notices[1]!.models.length, 0);
  assert.equal(byName.notices[1]!.checks.models, 'unavailable');

  // 공고번호와 주택관리번호가 다른 공고도 두 식별자로 찾을 수 있다.
  const byManageNo = evaluateNoticeLookup(
    syntheticIndex(),
    { raw: '9900000101', normalized: '9900000101', mode: 'number' },
    asOf,
  );
  assert.equal(byManageNo.counts.matched, 1);
  assert.equal(byManageNo.notices[0]!.noticeNo, '9900000102');
  assert.equal(byManageNo.notices[0]!.houseManageNo, '9900000101');
  assert.equal(byManageNo.notices[0]!.applicationStatus, 'open');

  // 조회 범위 밖 번호 검색 시 0건과 범위 안내 반환
  const none = evaluateNoticeLookup(
    syntheticIndex(),
    { raw: '2020000001', normalized: '2020000001', mode: 'number' },
    asOf,
  );
  assert.equal(none.counts.matched, 0);
  assert.deepEqual(none.notices, []);
  assert.match(none.outOfScopeNotice, /조회 범위 밖/);
});

test('evaluateNoticeLookup matches 매물명 keywords word by word against title and region names', () => {
  assert.deepEqual(lookupKeywordTokens('가람 아파트 청약 공고를 찾아줘'), ['가람']);
  assert.deepEqual(lookupKeywordTokens('성동구 가람'), ['성동구', '가람']);
  assert.deepEqual(lookupKeywordTokens('센트럴을 A 보여줘'), ['센트럴']);
  assert.deepEqual(lookupKeywordTokens('송도 청약 공고 정리해줘'), ['송도']);

  // 요청 표현이 붙은 문장(classifyChatInput 결과)도 공고명 단어로 찾는다.
  const routed = classifyChatInput('합성 가람 청약 찾아줘');
  assert.deepEqual(routed && [routed.action, routed.mode], ['lookup', 'name']);
  const sentence = evaluateNoticeLookup(
    syntheticIndex(), { raw: routed!.query!, normalized: routed!.query!, mode: 'name' }, asOf,
  );
  assert.deepEqual(sentence.notices.map(n => n.houseManageNo), ['9900000101']);

  // 모든 단어가 공고명 또는 공식 지역명에 있어야 한다. 지역명만 맞는 다른 공고는 섞이지 않는다.
  const withRegion = evaluateNoticeLookup(
    syntheticIndex(), { raw: '광진구 센트럴', normalized: '광진구 센트럴', mode: 'name' }, asOf,
  );
  assert.deepEqual(withRegion.notices.map(n => n.edition), ['2026-10-23', '2026-09-01']);
  const wrongRegion = evaluateNoticeLookup(
    syntheticIndex(), { raw: '성동구 센트럴', normalized: '성동구 센트럴', mode: 'name' }, asOf,
  );
  assert.equal(wrongRegion.counts.matched, 0);

  // 지원하지 않는 공고 종류는 키워드가 맞아도 제외 건수로만 센다.
  const unsupported = evaluateNoticeLookup(
    syntheticIndex(), { raw: '제외 오피스텔', normalized: '제외 오피스텔', mode: 'name' }, asOf,
  );
  assert.equal(unsupported.counts.matched, 0);
  assert.equal(unsupported.counts.excludedUnsupported, 1);
});

test('lookupKeywordTokens matches the shared synthetic token table and avoids over-matching short or region-only words', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../fixtures/lookup-keyword-tokens.json', import.meta.url), 'utf8'),
  ) as {
    dataOrigin: string;
    cases: { id: string; input: string; expected: string[] }[];
    matchRegions: Record<string, string>;
    matchNotices: { id: string; title: string; regionCode: string | null; regionName: string | null; addressRegion: string | null }[];
    matchCases: { id: string; query: string; expectedIds: string[] }[];
  };
  assert.equal(fixture.dataOrigin, 'synthetic');
  assert.ok(fixture.cases.length >= 30);
  for (const entry of fixture.cases) {
    assert.deepEqual(lookupKeywordTokens(entry.input), entry.expected, entry.id);
  }

  // 공통 합성 공고 표로 evaluateNoticeLookup의 이름 모드 일치(붙여 쓴 질의·지역+공고명·과다 일치 방지)를 검증한다.
  const sharedIndex = syntheticIndex({
    regionCodes: Object.keys(fixture.matchRegions).sort(),
    regionNames: fixture.matchRegions,
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'empty' },
      ],
    },
    notices: fixture.matchNotices.map((item, idx) => ({
      houseManageNo: item.id,
      noticeNo: item.id,
      edition: idx === 2 ? '2026-09-01' : '2026-10-23',
      title: item.title,
      kind: 'new_sale',
      regionCode: item.regionCode,
      ...(item.addressRegion ? { addressRegion: item.addressRegion } : {}),
      application: { start: '2026-11-20', end: '2026-11-24' },
      moveIn: null,
      inventoryComplete: false,
      models: [],
      sourceIds: ['applyhome_apt'],
      reasonCodes: item.regionCode === null ? ['region_unverified'] : [],
    })),
  });
  for (const entry of fixture.matchCases) {
    const res = evaluateNoticeLookup(sharedIndex, { raw: entry.query, normalized: entry.query, mode: 'name' }, asOf);
    assert.deepEqual(res.notices.map(n => n.houseManageNo).sort(), [...entry.expectedIds].sort(), entry.id);
  }

  // 합성 자료: 지역명·주소 지역에 중·동·특별·성동구 등이 들어 있어도 공고명 없이 과다 일치하지 않아야 한다.
  const base = syntheticIndex();
  const extended = syntheticIndex({
    regionCodes: ['11140', '11200', '11215', '26110'],
    regionNames: {
      '11140': '서울특별시 중구',
      '11200': '서울특별시 성동구',
      '11215': '서울특별시 광진구',
      '26110': '부산광역시 중구',
    },
    notices: [
      ...base.notices,
      {
        houseManageNo: '9900000303',
        noticeNo: '9900000303',
        edition: '2026-11-12',
        title: '합성 리버뷰',
        kind: 'new_sale',
        regionCode: null,
        addressRegion: '서울특별시 광진구 중곡동',
        application: { start: '2026-11-20', end: '2026-11-24' },
        moveIn: null,
        inventoryComplete: false,
        models: [],
        sourceIds: ['applyhome_apt'],
        reasonCodes: ['region_unverified'],
      },
      {
        houseManageNo: '9900000404',
        noticeNo: '9900000404',
        edition: '2026-11-12',
        title: '합성 오션 시티',
        kind: 'new_sale',
        regionCode: '26110',
        application: { start: '2026-11-20', end: '2026-11-24' },
        moveIn: null,
        inventoryComplete: false,
        models: [],
        sourceIds: ['applyhome_apt'],
        reasonCodes: [],
      },
    ],
  });

  // 불용어 전용, 한 글자, 공고명 없이 지역명·주소에만 걸리는 질의, 지역 단어 어중 일치('동구'→'성동구')는 0건이어야 한다.
  for (const query of [
    '청약 공고 알려줘',
    '아파트',
    '중',
    '동',
    '시',
    '구',
    '특별',
    '광역',
    '중구',
    '광진구',
    '동구 가람',
    '특별 가람',
  ]) {
    const res = evaluateNoticeLookup(extended, { raw: query, normalized: query, mode: 'name' }, asOf);
    assert.equal(res.counts.matched, 0, query);
  }

  // 공고명에 '시티'가 들어 있는 공고만 일치하며 지역명·주소로 과다 일치하지 않는다.
  const city = evaluateNoticeLookup(extended, { raw: '시티', normalized: '시티', mode: 'name' }, asOf);
  assert.deepEqual(city.notices.map(n => n.houseManageNo), ['9900000404']);
  // 주소 지역(addressRegion)의 단어 어두 + 공고명 조합은 일치한다.
  const withAddress = evaluateNoticeLookup(extended, { raw: '중곡동 리버뷰', normalized: '중곡동 리버뷰', mode: 'name' }, asOf);
  assert.deepEqual(withAddress.notices.map(n => n.houseManageNo), ['9900000303']);
});

test('lookup and chat HTTP routes enforce authentication, origin, methods, validation, and 404/409/503 semantics', async () => {
  const calls: unknown[] = [];
  let indexBehavior: 'ready' | 'missing' | 'restricted' = 'ready';
  const handler = createHandler({
    env,
    now: () => new Date('2026-11-22T02:00:00Z'),
    createBackend: () =>
      makeBackend({
        getNoticeSearchIndex: async () => {
          if (indexBehavior === 'missing') return null;
          if (indexBehavior === 'restricted') {
            const { ApiError } = await import('../../src/server/http-input.js');
            throw new ApiError('search_source_restricted');
          }
          return syntheticIndex();
        },
        chatHome: async (op) => {
          calls.push(op);
          if (op.action === 'list') return { contractVersion: 'chat-home/v1', chats: [], nextCursor: null };
          if (op.action === 'create') {
            return { contractVersion: 'chat-home/v1', chat: { chatId, title: op.title ?? '새 채팅' } };
          }
          if (op.action === 'detail') {
            return { contractVersion: 'chat-detail/v1', chat: { chatId, title: '합성' }, messages: [], analyses: [] };
          }
          if (op.action === 'rename') {
            return { contractVersion: 'chat-home/v1', chat: { chatId, title: op.title } };
          }
          if (op.action === 'message') {
            return {
              contractVersion: 'chat-message/v1',
              chatId,
              action: op.replyAction,
              userMessage: { id: 'm1', role: 'user', content: op.message, createdAt: observedAt },
              assistantMessage: { id: 'm2', role: 'assistant', content: '합성 응답', createdAt: observedAt },
            };
          }
          if (op.action === 'startAnalysis') {
            return {
              chatId,
              analysisId,
              runId,
              status: 'queued',
              attempt: 0,
              submittedAt: observedAt,
              finishedAt: null,
              snapshotId: null,
              errorCode: null,
              input: op.input,
            };
          }
          throw new Error('unexpected_action');
        },
      }),
  });

  // 비로그인(A-51) 및 미허용 Origin 차단
  for (const path of ['/api/v1/notices/lookup?q=합성', '/api/v1/chats', `/api/v1/chats/${chatId}`]) {
    assert.equal((await handler(req(path))).status, 401, path);
    assert.equal((await handler(req(path, { headers: { ...auth, Origin: 'https://evil.invalid' } }))).status, 403);
  }

  // 허용 메서드 검사
  assert.equal((await handler(req('/api/v1/notices/lookup?q=합성', { method: 'POST', headers: auth }))).status, 405);
  assert.equal((await handler(req(`/api/v1/chats/${chatId}`, { method: 'DELETE', headers: auth }))).status, 405);
  assert.equal((await handler(req(`/api/v1/chats/${chatId}/messages`, { method: 'GET', headers: auth }))).status, 405);

  // S-02 공고 찾기 정상 + 준비 중(503) + 출처 제한(403)
  const okLookup = await handler(req('/api/v1/notices/lookup?q=합성 센트럴 아이파크', {
    headers: { ...auth, Origin: 'https://frontend.invalid' },
  }));
  assert.equal(okLookup.status, 200);
  assert.equal(okLookup.headers.get('cache-control'), 'private, no-store');
  assert.equal((await okLookup.json()).counts.matched, 2);

  assert.equal((await handler(req('/api/v1/notices/lookup?q=abc&mode=number', { headers: auth }))).status, 400);

  indexBehavior = 'missing';
  const missingLookup = await handler(req('/api/v1/notices/lookup?q=합성', { headers: auth }));
  assert.equal(missingLookup.status, 503);
  assert.equal((await missingLookup.json()).error, 'search_index_not_ready');

  indexBehavior = 'restricted';
  const restrictedLookup = await handler(req('/api/v1/notices/lookup?q=합성', { headers: auth }));
  assert.equal(restrictedLookup.status, 403);
  assert.equal((await restrictedLookup.json()).error, 'search_source_restricted');

  // 채팅 생성(201 + Location), 이름 변경(200), 메시지 전송(색인 제한 시에도 메시지 저장 + lookupError 전달)
  const created = await handler(req('/api/v1/chats', {
    method: 'POST',
    headers: { ...jsonHeaders, Origin: 'https://frontend.invalid' },
    body: JSON.stringify({ requestId, title: '새 분석 채팅' }),
  }));
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('location'), `/api/v1/chats/${chatId}`);
  assert.equal(created.headers.get('access-control-expose-headers'), 'Location');

  const renamed = await handler(req(`/api/v1/chats/${chatId}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ title: '변경된 제목' }),
  }));
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).chat.title, '변경된 제목');

  const msgRestricted = await handler(req(`/api/v1/chats/${chatId}/messages`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ requestId, message: '합성 센트럴 아이파크' }),
  }));
  assert.equal(msgRestricted.status, 200);
  const msgBody = await msgRestricted.json();
  assert.equal(msgBody.lookup, null);
  assert.equal(msgBody.lookupError, 'search_source_restricted');

  // 정상 색인일 때 메시지 전송 시 lookup 결과를 함께 반환
  indexBehavior = 'ready';
  const msgOk = await handler(req(`/api/v1/chats/${chatId}/messages`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ requestId, message: '합성 센트럴 아이파크' }),
  }));
  assert.equal(msgOk.status, 200);
  assert.equal((await msgOk.json()).lookup.counts.matched, 2);

  // 채팅에 분석 연결(202 + Location)
  const started = await handler(req(`/api/v1/chats/${chatId}/analyses`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      requestId,
      input: {
        kind: 'notice',
        noticeSource: 'applyhome_remainder',
        houseManageNo: '9900000040',
        noticeNo: '9900000040',
        edition: '2026-10-23',
        modelNo: '01',
      },
    }),
  }));
  assert.equal(started.status, 202);
  assert.equal(started.headers.get('location'), `/api/v1/analyses/${analysisId}/runs/${runId}`);

  // 잘못된 입력(400), 잘못된 Content-Type(415), 본문 초과(413)
  assert.equal((await handler(req('/api/v1/chats/not-a-uuid', { headers: auth }))).status, 400);
  assert.equal((await handler(req('/api/v1/chats', { method: 'POST', headers: auth, body: '{}' }))).status, 415);
  assert.equal((await handler(req('/api/v1/chats', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ requestId, title: '가'.repeat(5000) }),
  }))).status, 413);
  assert.ok(calls.length >= 4);
});

test('createBackend maps PostgREST chat RPC errors to public HTTP codes including 404, 409, and 429', async (t) => {
  let rpcResponse: () => Response = () => Response.json({ contractVersion: 'chat-home/v1', chats: [], nextCursor: null });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, env.SUPABASE_URL);
    assert.equal(request.headers.get('apikey'), env.SUPABASE_PUBLISHABLE_KEY);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: 'u1000000-0000-4000-8000-000000000001', is_anonymous: false });
    }
    return rpcResponse();
  });

  const handler = createHandler({ env, createBackend });

  // 타인 채팅 조회 PT404 -> HTTP 404 chat_not_found
  rpcResponse = () => Response.json({ code: 'PT404', message: 'chat_not_found' }, { status: 404 });
  const foreign = await handler(req(`/api/v1/chats/${chatId}`, { headers: auth }));
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).error, 'chat_not_found');

  // 멱등 키 충돌 PT409 -> HTTP 409 chat_conflict
  rpcResponse = () => Response.json({ code: 'PT409', message: 'chat_request_conflict' }, { status: 409 });
  const dupConflict = await handler(req('/api/v1/chats', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ requestId, title: '충돌 제목' }),
  }));
  assert.equal(dupConflict.status, 409);
  assert.equal((await dupConflict.json()).error, 'chat_conflict');

  // 실행 속도 제한 PT429 -> HTTP 429 + Retry-After: 60
  rpcResponse = () => Response.json({ code: 'PT429', message: 'analysis_run_rate_limited' }, { status: 429 });
  const limited = await handler(req(`/api/v1/chats/${chatId}/analyses`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      requestId,
      input: {
        kind: 'notice',
        noticeSource: 'applyhome_apt',
        houseManageNo: '9900000101',
        noticeNo: '9900000102',
        edition: '2026-11-10',
        modelNo: '01',
      },
    }),
  }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal((await limited.json()).error, 'run_rate_limited');
});

test('classifyChatInput routes natural-language search and shared profile messages to help while keeping explicit lookups', () => {
  assert.deepEqual(
    classifyChatInput('광진구랑 성동구에서 7억 이하, 84㎡ 정도로 찾아줘'),
    { message: '광진구랑 성동구에서 7억 이하, 84㎡ 정도로 찾아줘', action: 'help', query: null, mode: null },
  );
  assert.deepEqual(
    classifyChatInput('광진구에서 찾아줘'),
    { message: '광진구에서 찾아줘', action: 'help', query: null, mode: null },
  );
  assert.deepEqual(
    classifyChatInput('7억 이하로 찾아줘'),
    { message: '7억 이하로 찾아줘', action: 'help', query: null, mode: null },
  );
  assert.deepEqual(
    classifyChatInput('다음에도 이 조건으로 써줘'),
    { message: '다음에도 이 조건으로 써줘', action: 'help', query: null, mode: null },
  );
  assert.deepEqual(
    classifyChatInput('합성 센트럴 아이파크 찾아주세요', 'name'),
    { message: '합성 센트럴 아이파크 찾아주세요', action: 'lookup', query: '합성 센트럴 아이파크', mode: 'name' },
  );
});

test('질문형 공고명 키워드는 help와 후보 단어를 넘기고 DB가 lookup으로 기록할 때만 같은 건수의 결과 카드를 붙인다', async () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../fixtures/lookup-keyword-tokens.json', import.meta.url), 'utf8'),
  ) as {
    dataOrigin: string;
    matchRegions: Record<string, string>;
    matchNotices: { id: string; title: string; regionCode: string | null; addressRegion: string | null }[];
    routingCases: { id: string; message: string; candidateQuery: string | null; expectedAction: string; expectedIds: string[] }[];
  };
  assert.equal(fixture.dataOrigin, 'synthetic');
  const index = syntheticIndex({
    regionCodes: Object.keys(fixture.matchRegions).sort(),
    regionNames: fixture.matchRegions,
    coverage: {
      status: 'complete',
      sources: [{ source: 'applyhome_apt', status: 'complete' }, { source: 'applyhome_remainder', status: 'empty' }],
    },
    notices: fixture.matchNotices.map(item => ({
      houseManageNo: item.id, noticeNo: item.id, edition: '2026-10-23', title: item.title, kind: 'new_sale',
      regionCode: item.regionCode, ...(item.addressRegion ? { addressRegion: item.addressRegion } : {}),
      application: { start: '2026-11-20', end: '2026-11-24' }, moveIn: null, inventoryComplete: false,
      models: [], sourceIds: ['applyhome_apt'], reasonCodes: item.regionCode === null ? ['region_unverified'] : [],
    })),
  });
  assert.ok(fixture.routingCases.length >= 10);
  for (const entry of fixture.routingCases) {
    const classified = classifyChatInput(entry.message);
    assert.deepEqual(classified, {
      message: entry.message, action: 'help', query: entry.candidateQuery, mode: entry.candidateQuery ? 'name' : null,
    }, entry.id);
    if (entry.expectedAction === 'lookup') {
      const query = entry.candidateQuery!;
      const found = evaluateNoticeLookup(index, { raw: query, normalized: query, mode: 'name' }, asOf);
      assert.deepEqual(found.notices.map(n => n.houseManageNo).sort(), [...entry.expectedIds].sort(), entry.id);
    }
  }

  const ops: ChatHomeOperation[] = [];
  let recordedAction = 'lookup';
  const handler = createHandler({
    env,
    now: () => new Date('2026-11-22T02:00:00Z'),
    createBackend: () => makeBackend({
      getNoticeSearchIndex: async () => index,
      chatHome: async (op: ChatHomeOperation) => {
        ops.push(op);
        if (op.action !== 'message') throw new Error('unexpected_action');
        return {
          contractVersion: 'chat-message/v1', chatId, action: recordedAction,
          userMessage: { id: 'm1', role: 'user', content: op.message, createdAt: observedAt },
          assistantMessage: { id: 'm2', role: 'assistant', content: '합성 응답', createdAt: observedAt },
        };
      },
    }),
  });
  const post = (message: string) => handler(req(`/api/v1/chats/${chatId}/messages`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ requestId, message }),
  }));

  const routed = await post('래미안 원펜타스 분양 일정 알려줘');
  assert.equal(routed.status, 200);
  const routedBody = await routed.json();
  assert.equal(routedBody.action, 'lookup');
  assert.equal(routedBody.lookup.counts.matched, 1);
  assert.deepEqual(routedBody.lookup.notices.map((n: { houseManageNo: string }) => n.houseManageNo), ['9900000202']);
  assert.deepEqual(
    ops.map(op => op.action === 'message' && [op.replyAction, op.query, op.mode]),
    [['help', '래미안 원펜타스', 'name']],
  );

  recordedAction = 'help';
  const kept = await (await post('서울 청약 있어?')).json();
  assert.equal(kept.action, 'help');
  assert.equal(kept.lookup, null);

  // 후보가 없는 help 메시지를 DB가 lookup으로 바꾸거나 다른 동작으로 응답하면 계약 위반으로 막는다.
  recordedAction = 'lookup';
  assert.equal((await post('광진구 7억 이하 찾아줘')).status, 503);
  recordedAction = 'pdf_guide';
  assert.equal((await post('래미안 원펜타스 분양 일정 알려줘')).status, 503);
});

test('POST /api/v1/chats/:chatId/replies/:replyId/decision confirms via notice-search and never runs search on reject/cancel', async () => {
  const chatId = 'c1000000-0000-4000-8000-000000000010';
  const replyId = 'd1000000-0000-4000-8000-000000000010';
  const auth = { Authorization: 'Bearer SYNTHETIC_TOKEN' };
  const jsonHeaders = { ...auth, 'Content-Type': 'application/json' };
  const docRef = {
    document: 'applyhome:9900000101:9900000101:1:1',
    version: 'sha256:' + 'a'.repeat(64),
    page: 2,
  };
  const syntheticSearchIndex = {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt,
    publicationWindow: { start: '2026-08-25', end: '2026-11-22' },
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
        edition: '2026-11-10',
        title: '합성 가람 아파트',
        kind: 'new_sale',
        regionCode: '11200',
        application: { start: '2026-11-20', end: '2026-11-24' },
        moveIn: { start: '2027-06', end: '2027-06' },
        inventoryComplete: true,
        models: [
          {
            modelNo: '01',
            houseType: '084.0000A',
            supplyAreaM2: '84',
            areaEvidence: [docRef],
            rooms: [{ room: '101동 501호', subtotalWon: '680000000', priceEvidence: [docRef] }],
          },
        ],
        sourceIds: ['applyhome_apt', 'applyhome_apt_model', 'applyhome_notice_pdf'],
        reasonCodes: [],
      },
      {
        houseManageNo: '9900000040',
        noticeNo: '9900000040',
        edition: '2026-10-23',
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        application: { start: '2026-11-20', end: '2026-11-25' },
        moveIn: null,
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.9811C', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_remainder', 'applyhome_remainder_model'],
        reasonCodes: ['inventory_incomplete'],
      },
    ],
  };

  let searchCalls = 0;
  let searchMode: 'ok' | 'missing' | 'restricted' = 'ok';
  let proposalStatus: 'pending' | 'confirmed' | 'rejected' = 'pending';
  let confirmedConditions: Record<string, unknown> | null = null;
  const currentProposal: Record<string, unknown> = {
    regionCodes: ['11200', '11215'],
    budgetMaxWon: '700000000',
    exclusiveArea: { basis: 'exclusive_area_class', min: 84, max: 84 },
    includeClosed: false,
  };
  let proposalConditions: Record<string, unknown> = currentProposal;
  const decideOps: Extract<ChatHomeOperation, { action: 'decideSearch' }>[] = [];

  const handler = createHandler({
    env,
    now: () => new Date('2026-11-22T03:00:00Z'),
    createBackend: () =>
      makeBackend({
        getNoticeSearchIndex: async (_signal, purpose) => {
          if (purpose === 'search') {
            searchCalls += 1;
            if (searchMode === 'missing') return null;
            if (searchMode === 'restricted') throw new ApiError('search_source_restricted');
            return syntheticSearchIndex;
          }
          return syntheticIndex();
        },
        chatHome: async (op) => {
          if (op.action === 'prepareSearch') {
            return {
              chatId,
              replyId,
              status: proposalStatus,
              searchProposal: proposalConditions,
              confirmedConditions,
              agentReply: {
                id: replyId,
                status: 'answered',
                model: 'gpt-6.2-sol',
                searchProposal: { status: proposalStatus, conditions: confirmedConditions },
              },
              resultMessage: { id: 'm-res', role: 'assistant', content: '요약', createdAt: observedAt },
            };
          }
          if (op.action === 'decideSearch') {
            decideOps.push(op);
            proposalStatus = op.decision === 'confirm' ? 'confirmed' : 'rejected';
            confirmedConditions = op.conditions as unknown as Record<string, unknown> | null;
            return {
              contractVersion: 'chat-search-decision/v1',
              chatId,
              replyId,
              agentReply: {
                id: replyId,
                status: 'answered',
                model: 'gpt-6.2-sol',
                searchProposal: {
                  status: proposalStatus,
                  conditions: op.conditions,
                  resultSummary: op.resultSummary,
                },
              },
              resultMessage: op.decision === 'confirm'
                ? { id: 'm-res', role: 'assistant', content: '검색 결과 요약', createdAt: observedAt }
                : null,
            };
          }
          throw new Error('unexpected_action');
        },
      }),
  });

  const path = `/api/v1/chats/${chatId}/replies/${replyId}/decision`;
  assert.equal((await handler(req(path, { method: 'POST', body: '{}' }))).status, 401);
  assert.equal((await handler(req(path, { method: 'GET', headers: auth }))).status, 405);
  assert.equal((await handler(req(`/api/v1/chats/${chatId}/replies/not-a-uuid/decision`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'reject' }),
  }))).status, 400);

  // reject에 conditions를 보내면 400
  assert.equal((await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'reject', conditions: { regionCodes: ['11215'], budgetMaxWon: '700000000' } }),
  }))).status, 400);

  // reject 정상 -> 검색 색인 호출 0회
  const rejected = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'reject' }),
  }));
  assert.equal(rejected.status, 200);
  assert.equal(searchCalls, 0);
  assert.equal(decideOps.at(-1)?.decision, 'reject');

  // 이미 거절된 카드에 confirm -> 409
  const afterReject = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'confirm' }),
  }));
  assert.equal(afterReject.status, 409);
  assert.equal(searchCalls, 0);

  // pending 상태로 되돌려 confirm 검증 (잘못된 수정 조건은 400)
  proposalStatus = 'pending';
  const badCond = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'confirm', conditions: { regionCodes: ['bad'], budgetMaxWon: '700000000' } }),
  }));
  assert.equal(badCond.status, 400);
  assert.equal((await badCond.json()).error, 'invalid_search_input');

  // 색인 미준비(503) · 출처 제한(403)
  searchMode = 'missing';
  assert.equal((await handler(req(path, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'confirm' }),
  }))).status, 503);
  searchMode = 'restricted';
  assert.equal((await handler(req(path, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'confirm' }),
  }))).status, 403);

  // 정상 confirm -> evaluateNoticeSearch 실행 + chat-search-summary/v1 저장 + regionLabels 포함
  searchMode = 'ok';
  const confirmed = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'confirm' }),
  }));
  assert.equal(confirmed.status, 200);
  const confirmedBody = await confirmed.json();
  assert.equal(confirmedBody.searchResult.counts.matched, 1);
  assert.equal(confirmedBody.searchResult.counts.needsReview, 1);
  const lastDecide = decideOps.at(-1);
  assert.equal(lastDecide?.decision, 'confirm');
  assert.equal(lastDecide?.resultSummary?.contractVersion, 'chat-search-summary/v1');
  assert.equal(lastDecide?.resultSummary?.counts.matched, 1);
  assert.equal(lastDecide?.resultSummary?.counts.needsReview, 1);
  assert.equal(lastDecide?.resultSummary?.regionLabels['11215'], '서울특별시 광진구');
  assert.equal(lastDecide?.resultSummary?.matched[0]?.minSubtotalWon, '680000000');

  // 같은 조건으로 멱등 재확인 -> 추가 검색 호출 없이 200
  const callsBeforeReplay = searchCalls;
  const replayed = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'confirm' }),
  }));
  assert.equal(replayed.status, 200);
  assert.equal(searchCalls, callsBeforeReplay);
  assert.deepEqual(lastDecide?.conditions?.exclusiveArea, { basis: 'exclusive_area_class', min: 84, max: 84 });

  // Q-53: 이전 공급면적 기준의 대기 카드는 그대로 실행하지 않고, 평형 조건으로 다시 입력하면 실행한다.
  proposalStatus = 'pending';
  confirmedConditions = null;
  proposalConditions = { regionCodes: ['11215'], budgetMaxWon: '700000000', supplyArea: { min: '84', max: '84', unit: 'm2' } };
  const legacy = await handler(req(path, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'confirm' }) }));
  assert.equal(legacy.status, 400);
  assert.equal((await legacy.json()).error, 'invalid_search_input');
  const rewritten = await handler(req(path, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ decision: 'confirm', conditions: { ...currentProposal, regionCodes: ['11215'] } }),
  }));
  assert.equal(rewritten.status, 200);
  assert.equal(decideOps.at(-1)?.resultSummary?.appliedConditions.exclusiveArea?.min, 84);
  for (const item of [...decideOps.at(-1)!.resultSummary!.matched, ...decideOps.at(-1)!.resultSummary!.needsReview]) {
    assert.ok(Object.hasOwn(item, 'addressRegion'));
  }
});
