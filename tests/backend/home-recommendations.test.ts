// 합성 청약홈 색인과 합성 JWT로 홈 카드와 접수 계약을 검증한다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler } from '../../src/server/handler.js';
import { createBackend } from '../../src/server/supabase.js';
import { evaluateHomeRecommendations, readRecommendationConditions } from '../../src/server/home-recommendations.js';
import { serveChatHome } from '../../src/server/notice-lookup.js';

const asOf = '2026-11-30';
const profile = { conditions: { region_codes: ['1120010100'], sale_price_budget_max_won: '750000000',
  exclusive_area_class_min: 59, exclusive_area_class_max: 84 } };
const conditions = readRecommendationConditions(profile)!;
const model = (modelNo: string, houseType: string, apiTopPriceWon?: string) => ({
  modelNo, houseType, apiTopPriceWon, supplyAreaM2: null, areaEvidence: [], rooms: [],
});
const notice = (n: number, fields = {}) => {
  const noticeNo = String(9900000000 + n);
  return {
    houseManageNo: noticeNo, noticeNo, edition: '2026-11-25', title: `합성 공고 ${n}`, kind: 'new_sale',
    regionCode: '11200', localityCode: '1120010100', application: { start: '2026-11-27', end: '2026-11-30' },
    moveIn: null, inventoryComplete: false, sourceIds: ['applyhome_apt', 'applyhome_apt_model'], reasonCodes: [],
    models: [model('01', '084.9314B', '750000000')],
    ...fields,
  };
};
const index = (notices: unknown[], observedAt = '2026-11-30T00:00:00+09:00') => ({
  contractVersion: 'notice-search-index/v1', dataOrigin: 'collected', observedAt,
  publicationWindow: { start: '2026-09-02', end: '2026-11-30' },
  regionCodes: ['11200', '11215', '41880', '41883'], regionNames: { '11200': '서울특별시 성동구' },
  coverage: { status: 'complete', sources: [{ source: 'applyhome_apt', status: 'complete' },
    { source: 'applyhome_remainder', status: 'empty' }] },
  notices: JSON.parse(JSON.stringify(notices)),
});

test('a saved conversation evaluates the requested provinces, schedule and price without a confirmation or profile write', async () => {
  const chatId = '05000000-0000-4000-8000-000000000001';
  const request = new Request('https://app.invalid/api/v1/chats/' + chatId);
  const filter = { regionCodes: ['11', '41'], salePriceBudgetMaxWon: '750000000',
    exclusiveArea: null, applicationStatuses: ['upcoming'] };
  const reply = { status: 'answered', intent: 'recommendations', recommendationConditions: filter };
  const old = { agentReply: { status: 'answered', intent: 'help' } };
  let details = 0;
  let directoryReads = 0;
  const deps = { asOf, chatHome: async () => {
    details++;
    return { messages: [{ agentReply: reply }, { agentReply: reply }, old] };
  }, getNoticeSearchIndex: async (_: AbortSignal, purpose: string) => {
    directoryReads++;
    assert.equal(purpose, 'directory');
    return index([notice(1), notice(2, { regionCode: '41880', localityCode: undefined,
      application: { start: '2026-12-01', end: '2026-12-02' } }),
      notice(3, { application: { start: '2026-12-01', end: '2026-12-03' },
        models: [model('01', '084.0000B', '750010000')] })]);
  } };
  const response = await serveChatHome(request, new Headers(), { chatId }, deps);
  const { messages } = await response.json();
  assert.equal(details, 1);
  assert.equal(directoryReads, 1);
  assert.deepEqual(messages[0].agentReply.recommendations.notices.map((n: { title: string }) => n.title), ['합성 공고 2']);
  assert.deepEqual(messages[0].agentReply.recommendations, messages[1].agentReply.recommendations);
  assert.deepEqual(messages[2], old);
  const incomplete = await serveChatHome(request, new Headers(), { chatId }, {
    ...deps, getNoticeSearchIndex: async () => { throw Error('directory unavailable'); },
  });
  const unavailable = (await incomplete.json()).messages;
  assert.equal(unavailable[0].agentReply.recommendations.status, 'unavailable');
  assert.deepEqual(unavailable[2], old);
});

test('all three conditions must match one model and both budget and area bounds are inclusive', () => {
  const data = index([
    notice(1, { models: [model('01', '084.9314B', '750000000'), model('02', '059.9999A', '740000000'),
      model('03', '060.0000A', '750010000')] }),
    notice(2, { models: [model('01', '085.0000A', '730000000'), model('02', '084.0000A', '800000000')] }),
    notice(3, { localityCode: '1120010200' }),
    notice(4, { localityCode: undefined }),
    notice(5, { models: [model('01', '084.0000A')] }),
    notice(6, { application: { start: '2026-11-27', end: '2026-11-29' } }),
  ]);
  const result = evaluateHomeRecommendations(data, conditions, asOf);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.notices.map(item => [item.noticeNo, item.models.map(row => row.modelNo)]),
    [['9900000001', ['01', '02']]]);
  assert.deepEqual(result.notices[0].models[0], { modelNo: '01', houseType: '084.9314B', areaClass: 84,
    apiTopPriceWon: '750000000' });
  assert.equal(result.notices[0].applicationStatus, 'open');
  assert.equal(result.notices[0].noticeSource, 'applyhome_apt');
  assert.equal(result.notices[0].regionName, '서울특별시 성동구');
  assert.doesNotMatch(JSON.stringify(result), /requiredOptions|subtotalWon|sha256|areaEvidence/);
});

test('matched notices include all read pages and respect parent, province, and split schedules', () => {
  const data = index([
    notice(1, { regionCode: '41883', parentRegionCode: '41880', localityCode: '4188310100' }),
    notice(2, { regionCode: '11215', localityCode: '1121510100',
      application: { start: '2026-11-29', end: '2026-12-02' },
      applicationSegments: [{ start: '2026-11-29', end: '2026-11-29' }, { start: '2026-12-02', end: '2026-12-02' }],
      reasonCodes: ['application_split'] }),
    ...Array.from({ length: 55 }, (_, i) => notice(i + 3)),
  ]);
  const selected = readRecommendationConditions({ conditions: { ...profile.conditions, region_codes: ['11', '41880'] } })!;
  const result = evaluateHomeRecommendations(data, selected, asOf);
  assert.equal(result.status, 'ready');
  assert.equal(result.notices.length, 57);
  assert.equal(result.notices[0].noticeNo, '9900000001');
  assert.equal(result.notices.at(-1)?.applicationStatus, 'upcoming');
  assert.deepEqual(result.notices.at(-1)?.application, { start: '2026-12-02', end: '2026-12-02' });
  assert.equal(evaluateHomeRecommendations({ ...data, observedAt: '2026-11-29T12:20:00+09:00' }, selected, asOf).status, 'partial');
});

test('an omitted area range permits verified sizes, a one-sided range is held, and zero is a valid budget', () => {
  const conditionsWithoutArea = { region_codes: ['11200'], sale_price_budget_max_won: '750000000' };
  const data = index([notice(1, { models: [model('01', '114.0000C', '750000000')] })]);
  const withoutArea = readRecommendationConditions({ conditions: conditionsWithoutArea })!;
  assert.equal(evaluateHomeRecommendations(data, withoutArea, asOf).notices[0].models[0].areaClass, 114);
  assert.equal(readRecommendationConditions({ conditions: { ...conditionsWithoutArea, exclusive_area_class_min: 84 } }), null);
  assert.equal(readRecommendationConditions({
    conditions: { ...conditionsWithoutArea, exclusive_area_class_min: 84, exclusive_area_class_max: 59 },
  }), null);
  const zeroBudget = readRecommendationConditions({ conditions: { ...conditionsWithoutArea, sale_price_budget_max_won: '0' } })!;
  const noMatches = evaluateHomeRecommendations(data, zeroBudget, asOf);
  assert.equal(noMatches.status, 'ready');
  assert.deepEqual(noMatches.notices, []);
});

test('recommendations use the caller profile and never invoke analysis, PDF or a catalogue read for an incomplete profile', async t => {
  const url = 'https://app.invalid/api/v1/notices/recommendations';
  const token = 'Bearer SYNTHETIC_RECOMMENDATIONS_JWT';
  const env = { APP_ENV: 'preview', SUPABASE_URL: 'https://synthetic.invalid',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_SYNTHETIC_RECOMMENDATIONS' };
  let data: unknown = profile;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.headers.get('authorization'), token);
    assert.equal(request.headers.get('apikey'), env.SUPABASE_PUBLISHABLE_KEY);
    const pathname = new URL(request.url).pathname;
    calls.push(pathname);
    if (pathname === '/auth/v1/user') return Response.json({ id: 'synthetic', is_anonymous: false });
    assert.deepEqual(await request.json(), {});
    if (pathname === '/rest/v1/rpc/read_search_profile') return Response.json(data);
    assert.equal(pathname, '/rest/v1/rpc/read_notice_directory_index');
    return Response.json(index([notice(1)]));
  });
  const handle = createHandler({ env, createBackend, now: () => new Date('2026-11-29T15:01:00Z') });
  const headers = { Authorization: token };
  assert.equal((await handle(new Request(url))).status, 401);
  const ready = await handle(new Request(url, { headers }));
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('cache-control'), 'private, no-store');
  assert.equal((await ready.json()).notices.length, 1);
  assert.deepEqual(calls.splice(0), [
    '/auth/v1/user', '/rest/v1/rpc/read_search_profile', '/rest/v1/rpc/read_notice_directory_index',
  ]);
  // 옵션을 합산하는 이전 예산이 설정된 경우에는 추천용 예산 입력이 필요하다.
  data = { conditions: { ...profile.conditions, sale_price_budget_max_won: undefined, budget_max_won: '750000000' } };
  const incomplete = await handle(new Request(url, { headers }));
  assert.equal((await incomplete.json()).status, 'profile_incomplete');
  assert.deepEqual(calls, ['/auth/v1/user', '/rest/v1/rpc/read_search_profile']);
});
