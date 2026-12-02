// 공유 프로필(#profile) 화면과 O-3 변경안 카드의 데스크톱·모바일, 승인 경계, 한쪽 저장값·긴 예산, 800코드포인트 사유, 재시도·충돌·커서·지역 장애·대화 O-3 연계를 검증한다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_KEYS = [
  'region_codes',
  'sale_price_budget_max_won',
  'exclusive_area_class_min',
  'exclusive_area_class_max',
  'supply_area_min_m2',
  'supply_area_max_m2',
];

// 공식 코드 형식을 따르는 브라우저용 합성 목록이다.
const OFFICIAL_REGIONS = [
  { code: '11', name: '서울특별시' },
  { code: '41', name: '경기도' },
  { code: '1120010100', name: '서울특별시 성동구 상왕십리동' },
  { code: '11215', name: '서울특별시 광진구' },
  { code: '11200', name: '서울특별시 성동구' },
  { code: '11680', name: '서울특별시 강남구' },
  { code: '36', name: '세종특별자치시' },
  { code: '36110', name: '세종특별자치시' },
  { code: '3611010100', name: '세종특별자치시 반곡동' },
  { code: '41135', name: '경기도 성남시 분당구' },
];

let server, browser, origin, comparisonFixture;

before(async () => {
  comparisonFixture = JSON.parse(
    await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'),
  );
  const config = { supabaseUrl: 'https://synthetic.invalid', publishableKey: 'sb_publishable_TEST_ONLY' };
  const api = async (request) =>
    new URL(request.url).pathname === '/api/v1/client-config'
      ? Response.json(config)
      : Response.json({ error: 'authentication_required' }, { status: 401 });
  server = createDevServer((request) => serveWorkspace(request, api));
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  origin = 'http://127.0.0.1:' + server.address().port;
  const executablePath =
    process.env.CHROME_BIN ||
    (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');
  browser = await chromium.launch({ executablePath, headless: true });
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
});

/**
 * Supabase SDK의 .rpc(name, args).setHeader(...).abortSignal(signal) thenable 빌더를 모의한다.
 */
async function installMockBackend(context, initialState) {
  await context.addInitScript((init) => {
    let currentUser = init.user;
    let listeners = [];
    let analyses = init.analyses ?? [];
    const profiles = new Map();
    const calls = [];
    let nextFailure = null;
    let proposalClock = Date.parse('2026-11-22T01:00:00Z');

    for (const [uid, prof] of Object.entries(init.profiles ?? {})) {
      profiles.set(uid, structuredClone(prof));
    }

    function ensureProfile(uid) {
      if (!profiles.has(uid)) {
        profiles.set(uid, {
          revision: 0,
          updatedAt: null,
          conditions: {},
          destination: null,
          proposals: [],
        });
      }
      return profiles.get(uid);
    }

    function cloneConditions(c) {
      const out = {};
      for (const k of [
        'region_codes',
        'budget_max_won',
        'sale_price_budget_max_won',
        'exclusive_area_class_min',
        'exclusive_area_class_max',
        'supply_area_min_m2',
        'supply_area_max_m2',
        'move_in_start_month',
        'move_in_end_month',
      ]) {
        if (c[k] !== undefined && c[k] !== null) out[k] = structuredClone(c[k]);
      }
      return out;
    }

    function formatPayload(prof, beforeId = null, pageSize = init.pageSize ?? 30) {
      const list = prof.proposals;
      let start = 0;
      if (beforeId) {
        const idx = list.findIndex((p) => p.id === beforeId);
        if (idx < 0) {
          return { data: null, error: { code: 'PT404', message: 'cursor_not_found' } };
        }
        start = idx + 1;
      }
      const slice = list.slice(start, start + pageSize);
      const nextCursor = start + pageSize < list.length ? slice.at(-1).id : null;
      return {
        data: {
          contractVersion: 'shared-profile/v1',
          revision: prof.revision,
          updatedAt: prof.updatedAt,
          conditions: cloneConditions(prof.conditions),
          destination: prof.destination,
          proposals: structuredClone(slice),
          nextCursor,
          ...(prof.profiles ? { profiles: structuredClone(prof.profiles), selectedProfile: prof.selectedProfile,
            namedHistory: structuredClone(prof.namedHistory ?? []) } : {}),
        },
        error: null,
      };
    }

    function sameValue(a, b) {
      return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    }

    function handleRpc(name, args, headers) {
      // 최근 분석 목록 RPC(Q-54)는 프로필 RPC 기록과 분리해 합성 분석 행을 최근 분석 계약으로 돌려준다.
      if (name === 'list_recent_analyses') {
        return {
          data: currentUser
            ? analyses.map((row) => ({ analysisId: row.id, runId: row.latest_run_id, title: row.title, status: row.status,
              updatedAt: row.updated_at, modelNo: null, houseType: null, areaClass: null }))
            : null,
          error: currentUser ? null : { code: '42501', message: 'authentication_required' },
        };
      }
      const authHeader = headers.Authorization || headers.authorization || '';
      calls.push({ name, args: structuredClone(args), authHeader });
      if (!currentUser || authHeader !== 'Bearer TOKEN_' + currentUser.id) {
        return { data: null, error: { code: '42501', message: 'authentication_required' } };
      }
      if (nextFailure && (!nextFailure.name || nextFailure.name === name)) {
        const fail = nextFailure;
        nextFailure = null;
        return { data: null, error: fail.error };
      }

      const prof = ensureProfile(currentUser.id);

      if (name === 'list_profile_regions') {
        return init.regionsMode === 'fail'
          ? { data: null, error: { code: 'PT403', message: 'profile_regions_unavailable' } }
          : { data: { contractVersion: 'profile-regions/v1', regions: init.regions }, error: null };
      }

      if (name === 'confirm_commute_destination') {
        if (args.p_user_id !== currentUser.id) return { data: null, error: { code: '42501' } };
        if (args.p_base_revision !== prof.revision) return { data: null, error: { code: '40001' } };
        prof.destination = args.p_destination;
        prof.revision += 1;
        prof.updatedAt = new Date(proposalClock += 60_000).toISOString();
        return { data: null, error: null };
      }

      if (name === 'read_search_profile') {
        return formatPayload(prof, args?.p_before ?? null);
      }

      if (name === 'manage_search_profile' && prof.profiles) {
        const { p_action: action, p_profile_id: id, p_base_revision: revision, p_changes: changes } = args;
        if (revision !== prof.revision) return { data: null, error: { code: 'PT409' } };
        const source = prof.profiles.find(item => item.id === id);
        const newProfile = action === 'create' || action === 'copy';
        const selected = newProfile ? {
          id: crypto.randomUUID(), name: changes.name, conditions: structuredClone(source?.conditions ?? {}),
          destination: source?.destination ?? null,
        } : source;
        const previousName = newProfile ? null : selected.name;
        const previousDestination = selected.destination;
        if (changes.name) selected.name = changes.name;
        if (Object.hasOwn(changes, 'destination')) selected.destination = changes.destination;
        for (const [key, value] of Object.entries(changes.conditions ?? {})) {
          if (value === null) delete selected.conditions[key];
          else selected.conditions[key] = value;
        }
        if (prof.selectedProfile?.id !== selected.id) {
          const previous = prof.profiles.find(item => item.id === prof.selectedProfile?.id);
          if (previous) {
            previous.proposals = prof.proposals;
            previous.history = prof.namedHistory;
          }
          prof.proposals = selected.proposals ?? [];
          prof.namedHistory = selected.history ?? [];
        }
        if (newProfile) prof.profiles.push(selected);
        prof.selectedProfile = { id: selected.id, name: selected.name };
        prof.conditions = selected.conditions;
        prof.destination = selected.destination;
        prof.revision += 1;
        prof.updatedAt = new Date(proposalClock += 60_000).toISOString();
        if (action !== 'select') {
          const diff = {};
          if (changes.name) diff.name = [previousName, selected.name];
          if (Object.hasOwn(changes, 'destination')) diff.destination = [previousDestination, selected.destination];
          (prof.namedHistory ??= []).unshift({ action, changes: diff, createdAt: prof.updatedAt });
        }
        return formatPayload(prof);
      }

      if (name === 'propose_search_profile_change') {
        const reqId = args?.p_request_id;
        const baseRev = args?.p_base_revision;
        const patch = args?.p_patch;
        const reason = args?.p_reason;
        const analysisId = args?.p_analysis_id ?? null;
        const runId = args?.p_run_id ?? null;

        const existing = prof.proposals.find((p) => p.id === reqId);
        if (existing) return formatPayload(prof, null);

        if (baseRev !== prof.revision) {
          return { data: null, error: { code: '40001', message: 'profile_changed' } };
        }
        if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) {
          return { data: null, error: { code: '22023', message: 'invalid_profile_input' } };
        }
        if (typeof reason !== 'string' || Array.from(reason).length > 800) {
          return { data: null, error: { code: '22023', message: 'invalid_reason_length' } };
        }

        const previous = {};
        const effectivePatch = {};
        for (const [key, val] of Object.entries(patch)) {
          const prevVal = prof.conditions[key] ?? null;
          if (!sameValue(prevVal, val)) {
            previous[key] = prevVal;
            effectivePatch[key] = val;
          }
        }
        // 서버(Q-53)와 같이 새 전용 평형을 정하면 이전 기준 공급면적 저장값을 함께 비운다.
        if (patch.exclusive_area_class_min != null) {
          for (const key of ['supply_area_min_m2', 'supply_area_max_m2']) {
            if (Object.hasOwn(prof.conditions, key)) {
              previous[key] = prof.conditions[key];
              effectivePatch[key] = null;
            }
          }
        }
        if (!Object.keys(effectivePatch).length) {
          return { data: null, error: { code: '22023', message: 'no_change' } };
        }

        proposalClock += 60_000;
        const created = {
          id: reqId,
          baseRevision: baseRev,
          previous,
          patch: effectivePatch,
          reason,
          status: 'pending',
          createdAt: new Date(proposalClock).toISOString(),
          decidedAt: null,
          analysisId,
          runId,
        };
        prof.proposals.unshift(created);
        return formatPayload(prof, null);
      }

      if (name === 'decide_search_profile_change') {
        const changeId = args?.p_change_id;
        const decision = args?.p_decision;
        const item = prof.proposals.find((p) => p.id === changeId);
        if (!item) {
          return { data: null, error: { code: 'PT404', message: 'profile_proposal_not_found' } };
        }
        const targetStatus = { approve: 'approved', reject: 'rejected', cancel: 'cancelled' }[decision];
        if (!targetStatus) {
          return { data: null, error: { code: '22023', message: 'invalid_decision' } };
        }
        if (item.status !== 'pending') {
          if (item.status === targetStatus) return formatPayload(prof, null);
          return { data: null, error: { code: 'PT409', message: 'already_decided' } };
        }
        if (decision === 'approve') {
          if (item.baseRevision !== prof.revision) {
            return { data: null, error: { code: '40001', message: 'stale_revision' } };
          }
          for (const [k, v] of Object.entries(item.patch)) {
            if (v === null) delete prof.conditions[k];
            else prof.conditions[k] = structuredClone(v);
          }
          prof.revision += 1;
          proposalClock += 60_000;
          prof.updatedAt = new Date(proposalClock).toISOString();
        } else {
          proposalClock += 60_000;
        }
        item.status = targetStatus;
        item.decidedAt = new Date(proposalClock).toISOString();
        return formatPayload(prof, null);
      }

      return { data: null, error: { code: 'PT404', message: 'unknown_rpc' } };
    }

    function makeRpcBuilder(name, args) {
      const headers = {};
      let signal = null;
      const builder = {
        setHeader(k, v) {
          headers[k] = v;
          return builder;
        },
        abortSignal(sig) {
          signal = sig;
          return builder;
        },
        then(resolve, reject) {
          return Promise.resolve()
            .then(() => {
              if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
              return handleRpc(name, args, headers);
            })
            .then(resolve, reject);
        },
        catch(reject) {
          return builder.then(undefined, reject);
        },
      };
      return builder;
    }

    window.__mockControl = {
      getCalls() {
        return calls.slice();
      },
      clearCalls() {
        calls.length = 0;
      },
      failNext(name, error) {
        nextFailure = { name, error };
      },
      advanceRemoteRevision(uid, conditionsPatch) {
        const prof = ensureProfile(uid);
        for (const [k, v] of Object.entries(conditionsPatch)) {
          if (v === null) delete prof.conditions[k];
          else prof.conditions[k] = v;
        }
        prof.revision += 1;
        prof.updatedAt = '2026-11-23T00:30:00Z';
      },
      switchUser(nextUser) {
        currentUser = nextUser;
        for (const cb of listeners) {
          cb(
            nextUser ? 'SIGNED_IN' : 'SIGNED_OUT',
            nextUser ? { user: nextUser, access_token: 'TOKEN_' + nextUser.id } : null,
          );
        }
      },
      getProfile(uid) {
        return structuredClone(ensureProfile(uid));
      },
    };

    const auth = {
      getSession: async () => ({
        data: {
          session: currentUser
            ? { user: currentUser, access_token: 'TOKEN_' + currentUser.id }
            : null,
        },
        error: null,
      }),
      signInWithPassword: async ({ email }) => {
        const matched = Object.values(init.usersByEmail ?? {}).find((u) => u.email === email);
        currentUser = matched ?? { id: 'b2000000-0000-4000-8000-000000000099', email };
        return {
          data: { session: { user: currentUser, access_token: 'TOKEN_' + currentUser.id } },
          error: null,
        };
      },
      signOut: async () => {
        currentUser = null;
        return { error: null };
      },
      onAuthStateChange: (cb) => {
        listeners.push(cb);
        return {
          data: {
            subscription: {
              unsubscribe() {
                listeners = listeners.filter((x) => x !== cb);
              },
            },
          },
        };
      },
    };

    const tableQuery = {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      not() {
        return this;
      },
      order() {
        return this;
      },
      limit: async () => ({ data: analyses, error: null }),
    };

    globalThis.supabase = {
      createClient: () => ({
        auth,
        from: () => tableQuery,
        rpc: (name, args) => makeRpcBuilder(name, args),
      }),
    };
  }, { ...initialState, regions: OFFICIAL_REGIONS });
}

async function routeApi(context, { regionsMode = 'ok', aid = null, rid = null, snap = null } = {}) {
  let regionRequests = 0;
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;

    if (p === '/api/v1/notices') {
      return route.fulfill({
        json: {
          contractVersion: 'notice-directory/v1',
          dataOrigin: 'collected',
          asOf: '2026-11-22',
          observedAt: '2026-11-22T01:00:00Z',
          publicationWindow: { start: '2026-10-22', end: '2026-11-22' },
          counts: { open: 0, upcoming: 0, closed: 0, unknown: 0 },
          zeroStatus: { open: 'confirmed_zero', upcoming: 'confirmed_zero', closed: 'confirmed_zero', unknown: 'confirmed_zero' },
          coverage: { sources: [{ source: 'applyhome_apt', status: 'empty' }] },
          notices: [],
          page: { offset: 0, limit: 50, nextCursor: null },
        },
      });
    }

    if (p === '/api/v1/notices/regions') {
      regionRequests += 1;
      if (regionsMode === 'fail') {
        return route.fulfill({ status: 503, json: { error: 'search_index_not_ready' } });
      }
      return route.fulfill({
        json: {
          contractVersion: 'notice-regions/v1',
          dataOrigin: 'collected',
          asOf: '2026-11-22',
          regions: OFFICIAL_REGIONS,
        },
      });
    }

    if (aid && rid && snap) {
      if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
        return route.fulfill({
          json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
        return route.fulfill({
          json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            contractVersion: 'analysis-conversation/v1',
            analysisId: aid,
            runId: rid,
            hasEarlier: false,
            turns: [],
          },
        });
      }
    }

    return route.continue();
  });
  return { getRegionRequests: () => regionRequests };
}

test('guest #profile requires login, leaks no private data/draft, and isolates accounts on switch', async () => {
  const userA = { id: 'a1000000-0000-4000-8000-000000000001', email: 'alice@example.invalid' };
  const userB = { id: 'b2000000-0000-4000-8000-000000000002', email: 'bob@example.invalid' };

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installMockBackend(ctx, {
    user: null,
    profiles: {
      [userA.id]: {
        revision: 2,
        updatedAt: '2026-11-20T03:00:00Z',
        conditions: { region_codes: ['11215'], sale_price_budget_max_won: '700000000' },
        destination: '서울특별시 광진구 아차산로 400',
        proposals: [],
      },
      [userB.id]: {
        revision: 1,
        updatedAt: '2026-11-21T03:00:00Z',
        conditions: { region_codes: ['11680'], sale_price_budget_max_won: '1200000000' },
        destination: null,
        proposals: [],
      },
    },
  });
  const apiTracker = await routeApi(ctx);

  const page = await ctx.newPage();
  await page.goto(`${origin}/#profile`);

  await page.getByRole('heading', { name: '로그인 후 청약 프로필을 관리할 수 있습니다' }).waitFor();
  assert.equal(await page.locator('#profile-edit-form').count(), 0);
  assert.equal(await page.locator('#profile-draft-form').count(), 0);
  assert.equal(await page.getByRole('button', { name: '로그인하기' }).isVisible(), true);

  const guestCalls = await page.evaluate(() => window.__mockControl.getCalls());
  assert.equal(guestCalls.length, 0);
  assert.equal(apiTracker.getRegionRequests(), 0);

  // 사용자 A로 로그인 전환 -> 사용자 A 프로필 표시
  await page.evaluate((u) => window.__mockControl.switchUser(u), userA);
  await page.locator('.profile-version-pill').getByText('v2').waitFor();
  // 프로필과 지역 사전은 별도로 도착한다. 표시할 지역명까지 확인한 뒤 계정을 전환한다.
  await page.locator('.profile-saved-card').getByText('서울특별시 광진구').waitFor();
  assert.ok((await page.locator('.profile-destination-card').innerText()).includes('아차산로 400'));

  // 사용자 A가 직접 수정 폼을 열고 작성 중 -> 사용자 B 전환 시 A의 초안/데이터 완전 초기화
  await page.locator('[data-profile="toggle-edit"]').click();
  await page.locator('#profile-budget').fill('999000000');
  await page.evaluate((u) => window.__mockControl.switchUser(u), userB);
  await page.locator('.profile-version-pill').getByText('v1').waitFor();
  await page.locator('.profile-saved-card').getByText('서울특별시 강남구').waitFor();
  const savedTextB = await page.locator('.profile-saved-card').innerText();
  assert.ok(!savedTextB.includes('광진구'));
  // 전환 후 수정 패널은 닫힌 초기 상태로 복원되고 B의 저장값으로 채워짐
  assert.equal(await page.locator('#profile-edit-panel').count(), 0);
  await page.locator('[data-profile="toggle-edit"]').click();
  assert.equal(await page.locator('#profile-budget').inputValue(), '1200000000');

  // 로그아웃 -> 다시 게스트 안내 화면, 개인 정보 비노출
  await page.evaluate(() => window.__mockControl.switchUser(null));
  await page.getByRole('heading', { name: '로그인 후 청약 프로필을 관리할 수 있습니다' }).waitFor();
  assert.equal(await page.locator('.profile-saved-card').count(), 0);

  await ctx.close();
});

for (const width of [1440, 390]) {
  test(`S-08 expandable edit form, accurate scope copy, propose/approve/reject/cancel, pair clearing & responsive layout at ${width}px`, async () => {
    const owner = { id: 'a1000000-0000-4000-8000-000000000010', email: 'buyer@example.invalid' };
    const histId = '11111111-1111-4111-8111-111111111111';

    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await installMockBackend(ctx, {
      user: owner,
      profiles: {
        [owner.id]: {
          revision: 3,
          updatedAt: '2026-11-21T02:00:00Z',
          conditions: {
            region_codes: ['11215'],
            sale_price_budget_max_won: '700000000',
            exclusive_area_class_min: 59,
            exclusive_area_class_max: 84,
            move_in_start_month: '2027-01',
            move_in_end_month: '2027-06',
          },
          destination: '서울특별시 중구 세종대로 110',
          proposals: [
            {
              id: histId,
              baseRevision: 2,
              previous: { exclusive_area_class_max: 74 },
              patch: { exclusive_area_class_max: 84 },
              reason: '최대 면적만 상향',
              status: 'approved',
              createdAt: '2026-11-21T01:50:00Z',
              decidedAt: '2026-11-21T02:00:00Z',
              analysisId: null,
              runId: null,
            },
          ],
        },
      },
    });
    await routeApi(ctx);

    const page = await ctx.newPage();
    await page.goto(`${origin}/#profile`);
    await page.locator('.profile-version-pill').getByText('v3').waitFor();

    // 초기 화면에서 직접 수정 폼은 접혀 있어 저장 조건·출퇴근 목적지·변경 이력이 바로 보임
    assert.equal(await page.locator('#profile-edit-panel').count(), 0);
    assert.equal(await page.locator('.profile-saved-card').isVisible(), true);
    assert.equal(await page.locator('.profile-destination-card').isVisible(), true);
    assert.equal(await page.locator('.profile-history-table').isVisible(), true);

    // 한쪽만 변경된 이력은 실제 변경된 최대 평형만 정확히 표시
    assert.ok((await page.locator('.profile-history-table').innerText()).includes('희망 평형 최대(전용): 74㎡형 → 84㎡형'));
    // Q-53: 저장 조건의 희망 면적은 전용 평형(㎡형) 기준으로 표시하고 평 환산을 쓰지 않는다.
    const savedCard = await page.locator('.profile-saved-card').innerText();
    assert.match(savedCard, /희망 평형\(전용\)\s*59㎡형 – 84㎡형/);
    assert.ok(!savedCard.includes('평 ·') && !/약 [0-9.]+평/.test(savedCard));

    // '모든 채팅' 과장 문구 없음 & 채워진 항목 옆 중복 '설정됨' 배지 없음
    const fullText = await page.locator('#profile-page-slot').innerText();
    assert.ok(!fullText.includes('모든 채팅'));
    assert.ok(fullText.includes('청약 공고 추천'));
    assert.equal(await page.locator('.profile-saved-card .badge.verified').count(), 0);

    // 가로 스크롤 없음 확인
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(overflow.scrollWidth <= overflow.innerWidth, `horizontal overflow at ${width}px: ${JSON.stringify(overflow)}`);

    // 선택 출퇴근 목적지는 직접 입력하며 분석의 경로 조회에 제공하는 주소 형식을 안내한다.
    const destCard = page.locator('.profile-destination-card');
    assert.equal(await destCard.locator('input').inputValue(), '서울특별시 중구 세종대로 110');
    assert.match(await destCard.innerText(), /출퇴근 목적지 \(선택\)/);
    assert.match(await destCard.innerText(), /도로명과 건물번호 또는 지번/);

    // 직접 수정 열기 -> 값 입력 후 닫았다가 다시 열어도 작성 중인 초안 보존
    await page.locator('[data-profile="toggle-edit"]').click();
    await page.locator('#profile-edit-panel').waitFor();
    await page.locator('#profile-budget').fill('850,000,000');
    await page.locator('.profile-saved-card [data-profile="toggle-edit"]').click();
    assert.equal(await page.locator('#profile-edit-panel').count(), 0);
    assert.ok((await page.locator('.profile-saved-card [data-profile="toggle-edit"]').innerText()).includes('수정 이어하기'));
    await page.locator('.profile-saved-card [data-profile="toggle-edit"]').click();
    assert.equal(await page.locator('#profile-budget').inputValue(), '850,000,000');

    // 반쪽 공급면적 검증 차단
    await page.locator('#profile-area-max').fill('');
    await page.locator('[data-profile="submit-form"]').click();
    assert.ok((await page.locator('#profile-edit-form [role="alert"]').innerText()).includes('함께 입력'));

    // 소수 평형 검증 차단(평형은 전용면적 정수부의 정수 ㎡형)
    await page.locator('#profile-area-max').fill('84.5');
    await page.locator('[data-profile="submit-form"]').click();
    assert.ok((await page.locator('#profile-edit-form [role="alert"]').innerText()).includes('1~999 사이의 정수 ㎡형'));

    await page.locator('#profile-area-max').fill('84');
    assert.equal(await page.locator('input[type="month"]').count(), 0);

    // 801 코드포인트 사유 차단, 800 코드포인트(이모지 포함, UTF-16 > 800) 허용 검증
    await page.locator('#profile-reason').fill('🏠'.repeat(401) + '가'.repeat(400));
    await page.locator('[data-profile="submit-form"]').click();
    assert.ok((await page.locator('#profile-edit-form [role="alert"]').innerText()).includes('800자'));

    const reason800 = '🏠'.repeat(400) + '가'.repeat(400);
    await page.locator('[data-profile="toggle-region"][data-code="41"]').click();
    await page.locator('[data-profile="browse-region"][data-code="11"]').click();
    await page.locator('[data-profile="toggle-region"][data-code="11200"]').click();
    await page.locator('[data-profile="browse-region"][data-code="11200"]').click();
    await page.locator('[data-profile="toggle-region"][data-code="1120010100"]').click();
    assert.equal(await page.locator('[data-profile="toggle-region"][data-code="1120010100"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#profile-area-min').fill('74');
    await page.locator('#profile-area-max').fill('102');
    await page.locator('#profile-reason').fill(reason800);

    await page.locator('[data-profile="submit-form"]').click();
    const pendingCard = page.locator('.profile-change-card.is-pending').first();
    await pendingCard.waitFor();

    // 등록 후 폼은 접히고 저장 프로필 v3은 유지, 대기 카드에 다음 청약 추천 범위 표시
    assert.equal(await page.locator('#profile-edit-panel').count(), 0);
    assert.ok((await page.locator('.profile-version-pill').innerText()).includes('v3'));
    assert.ok((await page.locator('.profile-saved-card').innerText()).includes('7억 원'));
    const diffText = await pendingCard.innerText();
    assert.ok(diffText.includes('다음 청약 추천에 적용'));
    assert.ok(!diffText.includes('모든 채팅'));
    for (const region of ['경기도', '서울특별시 성동구', '서울특별시 성동구 상왕십리동', '서울특별시 광진구']) {
      assert.ok(diffText.includes(region));
    }
    assert.ok(diffText.includes('8억 5,000만 원'));
    assert.ok(diffText.includes('74㎡형 – 102㎡형'));
    assert.ok(!diffText.includes('입주'));

    // 명시적 승인 -> v4 반영
    await pendingCard.locator('[data-decision="approve"]').click();
    await page.locator('.profile-version-pill').getByText('v4').waitFor();
    assert.equal(await page.locator('.profile-change-card.is-pending').count(), 0);
    const savedV4 = await page.locator('.profile-saved-card').innerText();
    assert.ok(savedV4.includes('8억 5,000만 원'));
    assert.ok(savedV4.includes('74㎡형 – 102㎡형'));

    // 예산 해제 제안 후 거절 -> v4 유지
    await page.locator('[data-profile="toggle-edit"]').click();
    await page.locator('[data-profile="clear-budget"]').click();
    await page.locator('#profile-reason').fill('예산 상한 제거 테스트');
    await page.locator('[data-profile="submit-form"]').click();
    await page.locator('.profile-change-card.is-pending [data-decision="reject"]').click();
    await page.locator('#profile-banner').getByText('변경안을 거절했습니다.').waitFor();
    assert.ok((await page.locator('.profile-version-pill').innerText()).includes('v4'));

    // 희망 평형 해제 제안 후 취소 -> v4 유지
    await page.locator('[data-profile="toggle-edit"]').click();
    await page.locator('[data-profile="clear-area"]').click();
    await page.locator('[data-profile="submit-form"]').click();
    await page.locator('.profile-change-card.is-pending [data-decision="cancel"]').click();
    await page.locator('#profile-banner').getByText('변경안을 취소했습니다.').waitFor();
    assert.ok((await page.locator('.profile-version-pill').innerText()).includes('v4'));

    // 평형과 지역 해제 제안 후 승인 -> 미설정 배지 표시
    await page.locator('[data-profile="toggle-edit"]').click();
    await page.locator('[data-profile="clear-area"]').click();
    await page.locator('[data-profile="clear-regions"]').click();
    await page.locator('[data-profile="submit-form"]').click();
    await page.locator('.profile-change-card.is-pending [data-decision="approve"]').click();
    await page.locator('.profile-version-pill').getByText('v5').waitFor();

    const finalProfile = await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id);
    assert.equal(finalProfile.revision, 5);
    assert.equal(finalProfile.conditions.region_codes, undefined);
    assert.equal(finalProfile.conditions.exclusive_area_class_min, undefined);
    assert.equal(finalProfile.conditions.exclusive_area_class_max, undefined);
    assert.equal(finalProfile.conditions.move_in_start_month, '2027-01');
    assert.equal(finalProfile.conditions.move_in_end_month, '2027-06');
    assert.equal(finalProfile.conditions.sale_price_budget_max_won, '850000000');

    // 모든 RPC 호출 검증
    const rpcCalls = await page.evaluate(() => window.__mockControl.getCalls());
    assert.ok(rpcCalls.length >= 6);
    for (const c of rpcCalls) {
      assert.equal(c.authHeader, 'Bearer TOKEN_' + owner.id);
      if (c.name === 'propose_search_profile_change') {
        assert.match(c.args.p_request_id, UUID_RE);
        for (const k of Object.keys(c.args.p_patch)) {
          assert.ok(PUBLIC_KEYS.includes(k), `unexpected patch key: ${k}`);
        }
      }
    }

    const overflowEnd = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(overflowEnd.scrollWidth <= overflowEnd.innerWidth, `end overflow at ${width}px`);

    await ctx.close();
  });
}

test('legacy supply area, move-in and long purchase budget are preserved while new setup uses only active fields', async () => {
  const owner = { id: 'a1000000-0000-4000-8000-000000000018', email: 'legacy@example.invalid' };
  const longBudget = '1234567890123456789012'; // 22-digit valid legacy won string

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installMockBackend(ctx, {
    user: owner,
    profiles: {
      [owner.id]: {
        revision: 1,
        updatedAt: '2026-11-18T02:00:00Z',
        conditions: {
          budget_max_won: longBudget,
          supply_area_min_m2: '84.5',
          move_in_end_month: '2027-06',
        },
        destination: null,
        proposals: [],
      },
    },
  });
  await routeApi(ctx);

  const page = await ctx.newPage();
  await page.goto(`${origin}/#profile`);
  await page.locator('.profile-version-pill').getByText('v1').waitFor();

  // 공급면적과 이전 구매 예산은 안내하고 입주월은 새 설정에 표시하지 않는다.
  const savedText = await page.locator('.profile-saved-card').innerText();
  assert.match(savedText, /이전 기준\(공급면적\)으로 저장된 희망 면적 84\.5㎡ 이상 — 다시 입력해 주세요\. 이 값은 맞춤 검색에 적용하지 않습니다/);
  assert.ok(savedText.includes('이전 기준 · 다시 입력'));
  assert.ok(!savedText.includes('입주'));
  assert.ok(savedText.includes('이전 구매 예산'));
  assert.equal(await page.locator('#profile-budget').inputValue(), '');
  assert.equal(await page.locator('[data-profile="use-previous-budget"]').count(), 0);

  // 프로필 설정이 아직 없어 편집 폼이 열리고, 이전 공급면적을 평형 입력으로 옮기지 않는다.
  assert.equal(await page.locator('#profile-area-min').inputValue(), '');
  assert.match(await page.locator('#profile-edit-form').innerText(), /새 평형을 저장하면 함께 지워집니다/);
  await page.locator('[data-profile="browse-region"][data-code="11"]').click();
  await page.locator('[data-profile="toggle-region"][data-code="11215"]').click();
  await page.locator('[data-profile="submit-form"]').click();
  await page.locator('.profile-change-card.is-pending [data-decision="approve"]').click();
  await page.locator('.profile-version-pill').getByText('v2').waitFor();

  const afterRegion = await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id);
  assert.deepEqual(afterRegion.conditions.region_codes, ['11215']);
  assert.equal(afterRegion.conditions.budget_max_won, longBudget);
  assert.equal(afterRegion.conditions.supply_area_min_m2, '84.5');
  assert.equal(afterRegion.conditions.move_in_end_month, '2027-06');

  // 새 전용 평형을 저장하면 이전 공급면적은 해제한다.
  await page.locator('[data-profile="toggle-edit"]').click();
  await page.locator('#profile-area-min').fill('59');
  await page.locator('#profile-area-max').fill('84');
  await page.locator('[data-profile="submit-form"]').click();
  const pending = page.locator('.profile-change-card.is-pending').first();
  await pending.waitFor();
  // 새 평형과 이전 공급면적 해제만 표시
  const pendingText = await pending.innerText();
  assert.ok(pendingText.includes('희망 평형(전용면적)'));
  assert.ok(pendingText.includes('59㎡형 – 84㎡형'));
  assert.ok(pendingText.includes('이전 기준 최소 공급면적'));
  assert.ok(!pendingText.includes('입주'));
  assert.ok(pendingText.includes('설정 해제'));

  await pending.locator('[data-decision="approve"]').click();
  await page.locator('.profile-version-pill').getByText('v3').waitFor();

  const afterComplete = await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id);
  assert.equal(afterComplete.conditions.supply_area_min_m2, undefined);
  assert.equal(afterComplete.conditions.exclusive_area_class_min, 59);
  assert.equal(afterComplete.conditions.exclusive_area_class_max, 84);
  assert.equal(afterComplete.conditions.move_in_start_month, undefined);
  assert.equal(afterComplete.conditions.move_in_end_month, '2027-06');
  assert.equal(afterComplete.conditions.sale_price_budget_max_won, undefined);
  assert.equal(afterComplete.conditions.budget_max_won, longBudget);

  await ctx.close();
});

test('optional destination confirms, persists and clears independently of explicit sale-budget setup', async () => {
  const owner = { id: 'a1000000-0000-4000-8000-000000000019', email: 'destination@example.invalid' };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await installMockBackend(ctx, {
    user: owner,
    profiles: {
      [owner.id]: {
        revision: 1,
        updatedAt: '2026-11-18T02:00:00Z',
        conditions: { region_codes: ['11215'], budget_max_won: '700000000' },
        destination: null,
        proposals: [],
      },
    },
  });
  await routeApi(ctx);
  const page = await ctx.newPage();
  await page.goto(`${origin}/#profile`);
  await page.locator('.profile-version-pill').getByText('v1').waitFor();

  const destination = page.locator('#profile-commute-destination');
  const confirm = page.locator('[data-profile="confirm-destination"]');
  const address = '서울특별시 종로구 세종대로 175';
  await destination.fill(address);
  await page.getByRole('button', { name: '목적지 변경 확인' }).click();
  await page.getByText('변경 후', { exact: true }).waitFor();
  assert.equal((await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id)).destination, null);
  await page.locator('[data-profile="cancel-destination"]').click();
  assert.equal(await destination.inputValue(), address);
  await page.getByRole('button', { name: '목적지 변경 확인' }).click();
  await confirm.click();
  await page.locator('.profile-version-pill').getByText('v2').waitFor();
  assert.equal((await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id)).destination, address);

  assert.equal(await page.locator('#profile-budget').inputValue(), '');
  await page.locator('[data-profile="use-previous-budget"]').click();
  assert.equal(await page.locator('#profile-budget').inputValue(), '700000000');
  await page.locator('[data-profile="submit-form"]').click();
  const pending = page.locator('.profile-change-card.is-pending');
  await pending.getByText('분양가 예산 (옵션 제외)', { exact: true }).waitFor();
  assert.equal((await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id)).conditions.sale_price_budget_max_won, undefined);
  await pending.locator('[data-decision="approve"]').click();
  await page.locator('.profile-version-pill').getByText('v3').waitFor();

  await page.locator('[data-profile="clear-destination"]').click();
  await confirm.click();
  await page.locator('.profile-version-pill').getByText('v4').waitFor();
  const saved = await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id);
  assert.equal(saved.destination, null);
  assert.equal(saved.conditions.budget_max_won, '700000000');
  assert.equal(saved.conditions.sale_price_budget_max_won, '700000000');
  assert.equal(await destination.inputValue(), '');
  await ctx.close();
});

test('same-requestId retry, stale revision handling, unavailable regions tolerance, and cursor pagination', async () => {
  const owner = { id: 'a1000000-0000-4000-8000-000000000020', email: 'retry@example.invalid' };
  const olderProposals = [
    {
      id: '22222222-2222-4222-8222-222222222201',
      baseRevision: 1,
      previous: { budget_max_won: '500000000' },
      patch: { budget_max_won: '600000000' },
      reason: '1페이지 최신 이력',
      status: 'approved',
      createdAt: '2026-11-20T01:00:00Z',
      decidedAt: '2026-11-20T01:05:00Z',
      analysisId: null,
      runId: null,
    },
    {
      id: '22222222-2222-4222-8222-222222222202',
      baseRevision: 0,
      previous: { budget_max_won: null },
      patch: { budget_max_won: '500000000' },
      reason: '2페이지 이전 이력',
      status: 'approved',
      createdAt: '2026-11-19T01:00:00Z',
      decidedAt: '2026-11-19T01:05:00Z',
      analysisId: null,
      runId: null,
    },
  ];

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installMockBackend(ctx, {
    user: owner,
    pageSize: 1,
    regionsMode: 'fail',
    profiles: {
      [owner.id]: {
        revision: 2,
        updatedAt: '2026-11-20T01:05:00Z',
        conditions: { region_codes: ['11215'], sale_price_budget_max_won: '600000000' },
        destination: null,
        proposals: olderProposals,
      },
    },
  });
  await routeApi(ctx, { regionsMode: 'fail' });

  const page = await ctx.newPage();
  await page.goto(`${origin}/#profile`);
  await page.locator('.profile-version-pill').getByText('v2').waitFor();

  // 커서 기반 이전 이력 로드
  assert.ok((await page.locator('.profile-saved-card').innerText()).includes('코드 11215'));
  assert.ok((await page.locator('.profile-history-table').innerText()).includes('1페이지 최신 이력'));
  assert.ok(!(await page.locator('.profile-history-table').innerText()).includes('2페이지 이전 이력'));
  await page.locator('[data-profile="load-more"]').click();
  await page.getByText('2페이지 이전 이력').waitFor();
  assert.equal(await page.locator('[data-profile="load-more"]').count(), 0);

  // 지역 목록 실패 환경에서도 분양가 예산 변경안 제안 가능 + 일시 실패 후 동일 requestId 재시도
  await page.locator('[data-profile="toggle-edit"]').click();
  await page.locator('.profile-region-warn').waitFor();
  assert.equal(await page.locator('[data-profile="toggle-region"]').count(), 0);

  await page.locator('#profile-budget').fill('750000000');
  await page.evaluate(() =>
    window.__mockControl.failNext('propose_search_profile_change', { code: '57014', message: 'timeout' }),
  );
  await page.locator('[data-profile="submit-form"]').click();
  await page.locator('[data-profile="retry-form"]').waitFor();
  await page.locator('[data-profile="retry-form"]').click();
  await page.locator('.profile-change-card.is-pending').waitFor();

  const proposeCalls = await page.evaluate(() =>
    window.__mockControl.getCalls().filter((c) => c.name === 'propose_search_profile_change'),
  );
  assert.equal(proposeCalls.length, 2);
  assert.equal(proposeCalls[0].args.p_request_id, proposeCalls[1].args.p_request_id);

  // 다른 화면에서 프로필이 v3으로 먼저 변경됨 -> 대기 카드 승인 시 40001 충돌 + 구버전을 현재 버전으로 오표시하지 않음
  await page.evaluate(
    (uid) => window.__mockControl.advanceRemoteRevision(uid, { sale_price_budget_max_won: '720000000' }),
    owner.id,
  );
  await page.locator('.profile-change-card.is-pending [data-decision="approve"]').click();
  await page.locator('.profile-version-pill').getByText('v3').waitFor();
  const staleCard = page.locator('.profile-change-card.is-pending').first();
  await staleCard.locator('.profile-stale-note').waitFor();
  const staleText = await staleCard.innerText();
  assert.ok(staleText.includes('현재 저장값은 v3'));
  assert.ok(!staleText.includes('v2 프로필을 씁니다'));

  await staleCard.locator('[data-decision="cancel"]').click();
  await page.locator('#profile-banner').getByText('변경안을 취소했습니다.').waitFor();

  await ctx.close();
});

test('direct O-3 modal on original comparison run and region-needed handoff to #profile with roundtrip review', async () => {
  const owner = { id: 'a1000000-0000-4000-8000-000000000030', email: 'draft@example.invalid' };
  const aid = 'c3000000-0000-4000-8000-000000000031';
  const rid = 'c3000000-0000-4000-8000-000000000032';
  const snap = 'c3000000-0000-4000-8000-000000000033';

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installMockBackend(ctx, {
    user: owner,
    analyses: [
      { id: aid, latest_run_id: rid, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-22T01:00:00Z' },
    ],
    profiles: {
      [owner.id]: {
        revision: 1,
        updatedAt: '2026-11-20T01:00:00Z',
        conditions: { region_codes: ['11215'], sale_price_budget_max_won: '700000000' },
        destination: '안전한 목적지 <img src=x onerror="window.__xss=1">',
        proposals: [],
      },
    },
  });
  await routeApi(ctx, { aid, rid, snap });

  const page = await ctx.newPage();
  await page.goto(`${origin}/#run/${aid}/${rid}`);
  await page.locator('#conversation-input').waitFor();

  // 1) 지역 목록 없이 바로 해석되는 요청 -> 원래 비교 화면(#run/...)에서 O-3 모달이 직접 열림
  await page.locator('#conversation-input').fill('공유 프로필 예산을 8억으로 바꿔줘');
  await page.locator('#conversation-send-btn').click();

  const directDialog = page.locator('#workspace-dialog[open] [data-profile-review-dialog]');
  await directDialog.waitFor();
  assert.equal(await page.evaluate(() => location.hash), `#run/${aid}/${rid}`);
  const directText = await directDialog.innerText();
  assert.ok(directText.includes('7억 원'));
  assert.ok(directText.includes('8억 원'));
  assert.ok(directText.includes('다음 청약 추천에 적용'));
  assert.ok(!directText.includes('모든 채팅'));
  // showActions:false로 렌더된 카드에는 내부 결정 버튼이 중복되지 않고 모달 actions만 표시됨
  assert.equal(await directDialog.locator('[data-profile="decide"]').count(), 0);
  await directDialog.locator('[data-review="approve"]').click();
  await directDialog.getByText('다음 청약 추천에 적용했습니다.').waitFor();
  await page.locator('#workspace-dialog [data-action="close"]').click();

  // 원래 비교 결과는 바뀌지 않고 유지됨
  assert.equal(await page.evaluate(() => location.hash), `#run/${aid}/${rid}`);
  assert.equal((await page.evaluate((uid) => window.__mockControl.getProfile(uid), owner.id)).revision, 2);

  // 2) 지역명이 포함된 요청 -> #profile 초안으로 이동해 공식 지역 목록으로 해석
  await page
    .locator('#conversation-input')
    .fill('공유 프로필 희망 지역 서울특별시 성동구, 예산 8억 5천만으로 바꿔줘');
  await page.locator('#conversation-send-btn').click();

  await page.waitForFunction(() => location.hash === '#profile');
  await page.locator('[data-draft-preview]').waitFor();
  assert.equal(await page.locator(`a.profile-return-link[href="#run/${aid}/${rid}"]`).count(), 1);
  assert.equal(await page.locator('#profile-commute-destination').count(), 1);

  const previewText = await page.locator('[data-draft-preview]').innerText();
  assert.ok(previewText.includes('서울특별시 성동구'));
  assert.ok(previewText.includes('8억 5,000만 원'));
  assert.ok((await page.locator('.profile-version-pill').innerText()).includes('v2'));
  assert.equal(await page.evaluate(() => window.__xss ?? null), null);

  // 변경안 등록 -> S-08 대기 카드 생성 -> '대화에서 검토하기'로 O-3 모달 복귀 후 승인
  await page.locator('[data-profile="submit-draft"]').click();
  const pending = page.locator('.profile-change-card.is-pending').first();
  await pending.waitFor();
  assert.ok((await page.locator('.profile-version-pill').innerText()).includes('v2'));

  await pending.locator('[data-profile-review]').click();
  await page.waitForFunction((expected) => location.hash === expected, `#run/${aid}/${rid}`);
  const reviewDialog = page.locator('#workspace-dialog[open] [data-profile-review-dialog]');
  await reviewDialog.waitFor();
  assert.ok((await reviewDialog.innerText()).includes('8억 5,000만 원'));
  await reviewDialog.locator('[data-review="approve"]').click();
  await reviewDialog.getByText('다음 청약 추천에 적용했습니다.').waitFor();

  // 공유 프로필로 돌아와 v3 반영 및 지원하지 않는 요청(보유 현금) 차단 + XSS 방지 확인
  await reviewDialog.locator('[data-action="open-profile"]').click();
  await page.waitForFunction(() => location.hash === '#profile');
  await page.locator('.profile-version-pill').getByText('v3').waitFor();
  await page.locator('.profile-saved-card').getByText('서울특별시 성동구').waitFor();
  assert.ok((await page.locator('.profile-saved-card').innerText()).includes('8억 5,000만 원'));

  await page.locator('[data-profile="toggle-draft"]').click();
  await page.locator('#profile-draft-message').fill('공유 프로필 보유 현금을 4억으로 바꿔줘 <script>window.__xss=2</script>');
  await page.locator('[data-profile="parse-draft"]').click();
  await page.locator('.profile-draft-card [role="alert"]').waitFor();
  assert.equal(await page.locator('[data-draft-preview]').count(), 0);
  assert.equal(await page.evaluate(() => window.__xss ?? null), null);

  await ctx.close();
});

// 명명 프로필 RPC 계약의 합성 응답으로 실제 워크스페이스 경로를 실행한다.
for (const width of [1280, 390]) {
  test(`청약 프로필에서 지역·평형을 확인한 뒤 선택해 저장하고 복사·선택한다 (${width}px)`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const user = { id: 'ce45cd58-1111-4333-8aaa-bb1230000001', email: 'named-profile@example.invalid' };
      await installMockBackend(context, { user, profiles: {
        [user.id]: { conditions: {}, destination: null, revision: 0, updatedAt: null, proposals: [],
          profiles: [], selectedProfile: null, namedHistory: [] },
      } });
      await routeApi(context);
      const page = await context.newPage();
      const errors = [];
      const chatPosts = [];
      const chatId = 'ce45cd58-1111-4333-8aaa-bb1230000002';
      const chat = { chatId, title: '합성 청약 탐색', createdAt: '2026-12-01T12:00:00Z', updatedAt: '2026-12-01T12:00:00Z' };
      await context.route(origin + '/api/v1/chats', route => route.fulfill({ json: { contractVersion: 'chat-home/v1', chat } }));
      await context.route(origin + '/api/v1/chats/' + chatId, route => route.fulfill({
        json: { contractVersion: 'chat-detail/v1', chat, messages: [], analyses: [] },
      }));
      await context.route(origin + '/api/v1/chats/' + chatId + '/messages', route => {
        chatPosts.push(route.request().postDataJSON());
        return route.fulfill({ json: { contractVersion: 'chat-message/v1', chatId } });
      });
      page.on('pageerror', error => errors.push(error.message));
      const mutations = () => page.evaluate(() => window.__mockControl.getCalls()
        .filter(call => call.name === 'manage_search_profile').map(call => call.args));
      await page.goto(`${origin}/#profile`);
      await page.getByRole('button', { name: '첫 청약 프로필 만들기' }).click();
      const editor = page.getByRole('dialog', { name: '새 청약 프로필' });
      const editorBounds = await editor.boundingBox();
      assert.equal(editorBounds.width, Math.min(width, 610));
      assert.equal(editorBounds.x + editorBounds.width, width);
      await editor.getByLabel('프로필 이름').fill('첫 집');
      const search = editor.getByRole('searchbox', { name: '지역 검색' });
      await search.fill('상왕십리');
      await editor.getByRole('button', { name: '서울특별시 성동구 상왕십리동' }).click();
      await search.fill('전지역');
      await editor.getByRole('button', { name: '전국 · 지역 제한 없음' }).click();
      assert.equal(await editor.locator('.profile-region-chips').innerText(), '전국 · 지역 제한 없음');
      await editor.getByLabel('시·도').selectOption('36');
      assert.equal(await editor.getByLabel('시·군·구').count(), 0);
      await editor.getByLabel('읍·면·동').selectOption('3611010100');
      await editor.getByRole('button', { name: '지역 추가' }).click();
      await search.fill('서울시 전체');
      await editor.getByRole('button', { name: '서울특별시 전체', exact: true }).click();
      await search.fill('상왕십리');
      await editor.getByRole('button', { name: '서울특별시 성동구 상왕십리동' }).click();
      await editor.getByRole('alert').getByText('이미 선택한 범위에 포함된 지역이에요.').waitFor();
      await editor.getByLabel('분양가 예산', { exact: true }).fill('7.00000001');
      await editor.getByRole('button', { name: '59–84㎡', exact: true }).click();
      await editor.getByLabel('출퇴근 목적지 · 선택').fill('합성 목적지 45');
      await editor.getByRole('button', { name: '변경 내용 확인' }).click();
      const review = page.getByRole('dialog', { name: '변경 내용 확인' });
      await review.getByRole('checkbox', { name: /출퇴근 목적지/ }).uncheck();
      assert.equal((await mutations()).length, 0);
      await review.getByRole('button', { name: '저장하기' }).click();
      await page.getByRole('heading', { name: '첫 집', exact: true }).waitFor();
      const request = (await mutations())[0];
      assert.equal(request.p_action, 'create');
      assert.deepEqual(request.p_changes, { name: '첫 집', conditions: { region_codes: ['11', '3611010100'],
        sale_price_budget_max_won: '700000001', exclusive_area_class_min: 59, exclusive_area_class_max: 84 } });
      assert.equal(await page.locator('.profile-destination strong').innerText(), '아직 저장한 목적지가 없어요.');
      assert.equal(await page.getByRole('button', { name: '이 프로필로 탐색 시작' }).isEnabled(), true);

      await page.getByRole('button', { name: '프로필 복사' }).click();
      await page.getByRole('dialog').getByLabel('프로필 이름').fill('둘째 집');
      await page.getByRole('button', { name: '변경 내용 확인' }).click();
      await review.getByRole('button', { name: '저장하기' }).click();
      await page.getByRole('heading', { name: '둘째 집', exact: true }).waitFor();
      await page.getByRole('button', { name: /^첫 집/ }).click();
      await page.getByRole('heading', { name: '첫 집', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /^첫 집/ }).getAttribute('aria-pressed'), 'true');
      assert.deepEqual((await mutations()).slice(1).map(call => call.p_action), ['copy', 'select']);

      await page.getByRole('button', { name: '이름 바꾸기' }).click();
      await page.getByRole('dialog').getByLabel('프로필 이름').fill('나의 첫 집');
      await page.getByRole('button', { name: '변경 내용 확인' }).click();
      await page.evaluate(owner => window.__mockControl.advanceRemoteRevision(owner, {}), user.id);
      await review.getByRole('button', { name: '저장하기' }).click();
      await page.locator('.profile-live').getByText('최신 프로필을 불러왔어요. 조건을 다시 확인해 주세요.').waitFor();
      assert.equal(await review.count(), 0);
      assert.equal(await page.getByRole('heading', { name: '첫 집', exact: true }).count(), 1);

      await page.getByRole('button', { name: '조건 수정' }).click();
      await page.getByRole('button', { name: '청약이에게 요청' }).click();
      await page.getByRole('button', { name: '예산을 8억으로 바꿔줘', exact: true }).click();
      await page.getByRole('button', { name: '변경 내용 확인' }).click();
      await page.locator('[data-draft-preview]').getByText('변경안 초안 미리보기').waitFor();
      assert.equal(await page.locator('#profile-draft-message').inputValue(), '예산을 8억으로 바꿔줘');
      assert.equal((await mutations()).length, 4);
      await page.getByRole('button', { name: '변경안으로 등록' }).click();
      await page.locator('.profile-proposal-disclosure > summary').click();
      await page.getByRole('button', { name: '프로필에 반영' }).click();
      await page.locator('.profile-facts').getByText('8억 원 이하').waitFor();
      await page.locator('.profile-history > summary').click();
      await page.locator('.profile-history').getByText(/청약|분양가 예산.*8억/).first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      const latest = await page.evaluate(owner => window.__mockControl.getProfile(owner), user.id);
      assert.equal(chatPosts.length, 0);
      await page.getByRole('button', { name: '이 프로필로 탐색 시작' }).click();
      await page.waitForURL('**/#chat/' + chatId);
      assert.equal(chatPosts.length, 1);
      assert.equal(chatPosts[0].profileId, latest.selectedProfile.id);
      assert.equal(chatPosts[0].profileRevision, latest.revision);
      assert.match(chatPosts[0].message, /첫 집/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
