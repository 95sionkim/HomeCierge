// 출퇴근 경로·지역 뉴스 탭 개편의 데스크톱(1440×900)·모바일(390×844) 합성 자료 회귀 검사.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

let server, browser, origin;

// 화면 증거: UI_SHOT_DIR이 있으면 합성 자료 화면을 남긴다(기본 검사에서는 실행하지 않음).
async function shot(page, name) {
  if (!process.env.UI_SHOT_DIR) return;
  await page.screenshot({ path: `${process.env.UI_SHOT_DIR}/${name}.png`, fullPage: true });
}

before(async () => {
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

const ids = {
  analysisId: 'd1000000-0000-4000-8000-000000000001',
  runId: 'd1000000-0000-4000-8000-000000000002',
  snapshotId: 'd1000000-0000-4000-8000-000000000003',
  ownerId: 'd1000000-0000-4000-8000-000000000004',
};

const syntheticOrigin = {
  noticeAddress: '합성시 성동구 가람로 100 (가람동, 합성가람아파트)',
  address: '합성시 성동구 가람로 100',
  basis: 'notice_address',
  reason: null,
  suggestion: null,
};

async function installSignedInAdapter(context, initialDestination = '합성시 중구 세종대로 110') {
  await context.addInitScript(({ ownerId, initialDestination }) => {
    window.__testProfile = { revision: 0, commute_destination: initialDestination };
    window.__confirmations = [];
    const auth = {
      getSession: async () => ({
        data: { session: { user: { id: ownerId, email: 'synthetic@example.invalid' }, access_token: 'SYNTHETIC_USER' } },
      }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    };
    const query = {
      select() { return this; },
      eq() { return this; },
      not() { return this; },
      order() { return this; },
      abortSignal() { return this; },
      limit: async () => ({ data: [] }),
      maybeSingle: async () => ({ data: window.__testProfile }),
    };
    globalThis.supabase = {
      createClient: () => ({
        auth,
        from: () => query,
        rpc(name, args) {
          if (name === 'list_recent_analyses') return Promise.resolve({ data: [], error: null });
          if (name !== 'confirm_commute_destination') {
            return {
              setHeader() { return this; },
              abortSignal: async () => ({ data: null, error: { code: '42883' } }),
            };
          }
          return {
            async setHeader() {
              window.__confirmations.push({ name, args });
              window.__testProfile = {
                revision: window.__testProfile.revision + 1,
                commute_destination: args.p_destination,
              };
              return { error: null };
            },
          };
        },
      }),
    };
  }, { ownerId: ids.ownerId, initialDestination });
}

for (const { label, width, height, expectedHeadingPx, expectedToolbarPx } of [
  { label: 'desktop', width: 1440, height: 900, expectedHeadingPx: '20px', expectedToolbarPx: '11px' },
  { label: 'mobile', width: 390, height: 844, expectedHeadingPx: '18px', expectedToolbarPx: '10px' },
]) {
  test(`출퇴근 경로 탭 개편 UI·동적 조건 문구·출처 표기·레이아웃 회귀 검사 (${label} ${width}×${height}, 합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    await installSignedInAdapter(context, null);

    let routeScenario = 'available_same_time';
    let releasePendingOdsay = null;
    const emptyRoute = {
      queriedAt: null,
      durationSeconds: null,
      distanceMeters: null,
      walkMinutes: null,
      walkMeters: null,
      kind: null,
    };

    await context.route('**/api/v1/analyses/**', async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/runs/' + ids.runId)) {
        return route.fulfill({
          json: {
            analysisId: ids.analysisId,
            runId: ids.runId,
            snapshotId: ids.snapshotId,
            status: 'finished',
            input: { kind: 'notice', noticeNo: '9900000101' },
            selection: { title: '합성가람아파트', modelNo: '01', houseType: '084.9912A', regionName: '합성시 성동구' },
          },
        });
      }
      if (path.endsWith('/commute') && req.method() === 'GET') {
        return route.fulfill({
          json: {
            contractVersion: 'commute/v1',
            analysisId: ids.analysisId,
            snapshotId: ids.snapshotId,
            status: 'ready',
            origin: syntheticOrigin,
          },
        });
      }
      if (path.endsWith('/commute') && req.method() === 'POST') {
        const sameTime = '2026-10-27T08:00:00Z';
        const laterTime = '2026-10-27T08:05:00Z';
        const scenarios = {
          available_same_time: {
            transit: {
              ...emptyRoute,
              source: 'odsay_route',
              status: 'available',
              queriedAt: sameTime,
              kind: 'mixed',
              durationSeconds: 1860,
              walkMinutes: null,
              walkMeters: 320,
            },
            transitQuery: null,
            driving: {
              ...emptyRoute,
              source: 'kakao_directions',
              status: 'available',
              queriedAt: sameTime,
              kind: 'car',
              durationSeconds: 780,
              distanceMeters: 4200,
            },
          },
          client_query_then_intercity: {
            transit: { ...emptyRoute, source: 'odsay_route', status: 'client_query' },
            transitQuery: {
              provider: 'odsay_route',
              origin: { x: '127.04', y: '37.54' },
              destination: { x: '126.97', y: '37.56' },
              apiKey: 'synthetic-key',
            },
            driving: {
              ...emptyRoute,
              source: 'kakao_directions',
              status: 'available',
              queriedAt: sameTime,
              kind: 'car',
              durationSeconds: 780,
              distanceMeters: 4200,
            },
          },
          not_configured_both: {
            transit: { ...emptyRoute, source: 'odsay_route', status: 'not_configured' },
            transitQuery: null,
            driving: { ...emptyRoute, source: 'kakao_directions', status: 'not_configured' },
          },
          no_route_and_different_times: {
            transit: { ...emptyRoute, source: 'odsay_route', status: 'no_route', queriedAt: laterTime },
            transitQuery: null,
            driving: { ...emptyRoute, source: 'kakao_directions', status: 'no_route', queriedAt: sameTime },
          },
        };
        const chosen = scenarios[routeScenario];
        return route.fulfill({
          json: {
            contractVersion: 'commute/v1',
            analysisId: ids.analysisId,
            snapshotId: ids.snapshotId,
            status: 'ready',
            originAddress: syntheticOrigin.address,
            origin: syntheticOrigin,
            ...chosen,
          },
        });
      }
      return route.fulfill({ status: 403, json: { error: 'comparison_source_restricted' } });
    });

    await context.route('https://api.odsay.com/v1/api/searchPubTransPathT**', async (route) => {
      await new Promise((resolve) => { releasePendingOdsay = resolve; });
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body: JSON.stringify({ result: { searchType: 1 } }),
      });
    });

    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(7000);

      await page.goto(`${origin}/#run/${ids.analysisId}/${ids.runId}/commute`);
      const h1 = page.locator('.keypage-commute-heading h1');
      await h1.getByText('출퇴근 경로', { exact: true }).waitFor();
      await page.locator('.keypage-commute-heading p').getByText('목적지까지 걸리는 시간을 비교해 보세요.', { exact: true }).waitFor();

      // 1) 제목과 보조 문구 폰트 크기 검증
      const headingStyle = await page.evaluate(() => {
        const heading = document.querySelector('.keypage-commute-heading h1');
        const sub = document.querySelector('.keypage-commute-heading p');
        return {
          h1Size: getComputedStyle(heading).fontSize,
          pSize: getComputedStyle(sub).fontSize,
        };
      });
      assert.deepEqual(headingStyle, { h1Size: expectedHeadingPx, pSize: '12px' });

      // 2) 간결 입력 검증: 자동 출발지(#commute-origin 없음), 인라인 점, 목적지, 청약 프로필에 저장, 평문 ODsay 출처
      assert.equal(await page.locator('#commute-origin').count(), 0);
      await page.locator('.route-origin-value strong').getByText(syntheticOrigin.address, { exact: true }).waitFor();
      assert.match(await page.locator('.commute-point').first().innerText(), /출발지\s*\(공고 기준\)/);
      assert.equal(await page.locator('.route-field-dot').count(), 2);
      assert.equal(await page.locator('.commute-form-credit a').count(), 0);
      assert.match(await page.locator('.commute-form-credit').innerText(), /powered by www\.ODsay\.com/);

      const destinationInput = page.getByLabel('목적지', { exact: true });
      await destinationInput.fill('합성시 중구 세종대로 110');
      await page.getByRole('button', { name: '청약 프로필에 저장', exact: true }).click();
      await page.getByRole('heading', { name: '청약 프로필 목적지 변경 확인', exact: true }).waitFor();
      await page.getByRole('button', { name: '확인하고 반영', exact: true }).click();
      await page.getByText('청약 프로필에 목적지를 저장했습니다.', { exact: true }).waitFor();
      await page.getByRole('button', { name: '청약 프로필 목적지 해제', exact: true }).waitFor();
      await shot(page, `commute-input-${label}`);

      // 3) 정상 결과(available): 한 줄 요약, 캐릭터 48×48, 소요시간, 카드 내 외부 링크 0개, 하단 조건 문구, 메타
      const submit = page.getByRole('button', { name: '경로 조회', exact: true });
      await submit.click();
      const wrap = page.getByRole('region', { name: '수단별 경로 결과' });
      await wrap.waitFor();
      assert.equal(await wrap.locator('[data-result-origin]').innerText(), syntheticOrigin.address);
      assert.equal(await wrap.locator('[data-result-destination]').innerText(), '합성시 중구 세종대로 110');
      assert.equal(await wrap.locator('.commute-mode a').count(), 0);
      assert.equal(await wrap.locator('.commute-time b').nth(0).innerText(), '31');
      assert.equal(await wrap.locator('.commute-time b').nth(1).innerText(), '13');

      const artSizes = await wrap.locator('.keypage-route-art').evaluateAll((els) =>
        els.map((el) => ({ w: getComputedStyle(el).width, h: getComputedStyle(el).height })),
      );
      assert.deepEqual(artSizes, [
        { w: '48px', h: '48px' },
        { w: '48px', h: '48px' },
      ]);

      assert.equal(
        await wrap.locator('.commute-mode').nth(0).locator('.route-result-condition').innerText(),
        '도시 내 추천 경로입니다. 출발 시각은 미지정되었습니다.',
      );
      assert.equal(
        await wrap.locator('.commute-mode').nth(1).locator('.route-result-condition').innerText(),
        '승용차 기준으로, 조회 시점의 교통 상황을 반영합니다.',
      );
      const sameTimeMeta = await wrap.locator('.route-result-meta').innerText();
      assert.match(sameTimeMeta, /청약홈 공고 공급위치 기준/);
      assert.match(sameTimeMeta, /powered by www\.ODsay\.com/);
      assert.equal((sameTimeMeta.match(/KST/g) || []).length, 1);
      await shot(page, `commute-result-${label}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      // 4) client_query 조회 중 → connections_unverified(도시 간 경로): 동적 조건 문구·ODsay 출처 유지·자동차 결과 유지
      routeScenario = 'client_query_then_intercity';
      await submit.click();
      await wrap.locator('.commute-mode').nth(0).getByText('대중교통 경로를 조회 중입니다.').waitFor();
      assert.equal(
        await wrap.locator('.commute-mode').nth(0).locator('.route-result-condition').innerText(),
        '추천 경로를 조회하고 있습니다. 출발 시각은 미지정되었습니다.',
      );
      assert.match(await wrap.locator('.route-result-meta').innerText(), /powered by www\.ODsay\.com/);
      assert.equal(await wrap.locator('.commute-mode').nth(1).locator('.commute-time b').innerText(), '13');

      releasePendingOdsay();
      await wrap.locator('.commute-mode').nth(0).getByText('도시간 경로의 터미널 연결 구간이 확인되지 않아 전체 소요시간을 표시할 수 없습니다.').waitFor();
      assert.equal(
        await wrap.locator('.commute-mode').nth(0).locator('.route-result-condition').innerText(),
        '도시 간 경로로 확인되었습니다. 출발 시각은 미지정되었습니다.',
      );
      assert.equal(await wrap.locator('.commute-mode').nth(1).locator('.commute-time b').innerText(), '13');

      // 5) not_configured(미조회): 외부 조회 미실행 안내 문구 + ODsay 출처 유지
      routeScenario = 'not_configured_both';
      await submit.click();
      await wrap.locator('.commute-mode').nth(0).getByText('제공자 연결을 준비 중입니다.').waitFor();
      assert.equal(
        await wrap.locator('.commute-mode').nth(0).locator('.route-result-condition').innerText(),
        '외부 대중교통 경로 조회를 실행하지 않았습니다.',
      );
      assert.equal(
        await wrap.locator('.commute-mode').nth(1).locator('.route-result-condition').innerText(),
        '외부 자동차 경로 조회를 실행하지 않았습니다.',
      );
      assert.match(await wrap.locator('.route-result-meta').innerText(), /powered by www\.ODsay\.com/);

      // 6) no_route(조회 시도 후 경로 없음) + 두 수단 조회 시각이 다르면 수단별 KST 표기
      routeScenario = 'no_route_and_different_times';
      await submit.click();
      await wrap.locator('.commute-mode').nth(0).getByText('제공자가 이 조건에서 찾은 경로가 없습니다.').waitFor();
      assert.equal(
        await wrap.locator('.commute-mode').nth(0).locator('.route-result-condition').innerText(),
        '추천 경로 기준으로 조회를 시도했습니다. 출발 시각은 미지정되었습니다.',
      );
      assert.equal(
        await wrap.locator('.commute-mode').nth(1).locator('.route-result-condition').innerText(),
        '승용차 현재 출발 추천 경로 기준으로 조회를 시도했습니다.',
      );
      const diffTimeMeta = await wrap.locator('.route-result-meta').innerText();
      assert.match(diffTimeMeta, /대중교통 조회 .*KST/);
      assert.match(diffTimeMeta, /자동차 조회 .*KST/);
      assert.match(diffTimeMeta, /powered by www\.ODsay\.com/);
      await shot(page, `commute-failure-${label}`);
      assert.equal(await wrap.locator('.commute-mode a').count(), 0);

      // 7) 주소 수정 시 이전 결과 즉시 무효화
      await destinationInput.fill('합성시 강남구 테헤란로 1');
      assert.equal(await page.locator('.commute-results-wrap').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      releasePendingOdsay?.();
      await context.close();
    }
  });

  test(`지역 뉴스 탭 개편 UI·상태 처리·지역 관련성 안내·저장소 미사용 회귀 검사 (${label} ${width}×${height}, 합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    await installSignedInAdapter(context, null);

    let newsMode = 'available';
    let newsCalls = 0;

    const baseSearch = {
      queriedAt: '2026-11-28T01:00:00Z',
      conditions: {
        region: '합성시 성동구',
        query: '합성시 성동구 분양',
        sort: 'date',
        display: 10,
        start: 1,
        format: 'json',
      },
      page: { number: 1, size: 10, total: 2, lastPage: 1, hasPrevious: false, hasNext: false },
      source: {
        provider: 'naver_api_hub',
        name: '네이버 검색결과',
        url: 'https://www.ncloud.com/product/applicationService/NAVERAPIHUB',
      },
      textFormat: 'plain_text',
      geographicRelevance: 'unverified',
      factVerification: 'unverified',
      items: [
        {
          title: '합성 성동구 보행로 정비 소식',
          snippet: '합성 기사 발췌 본문 1입니다.',
          originalUrl: 'https://example.org/news/1',
          originalHost: 'example.org',
          publishedAt: '2026-11-28T00:00:00Z',
        },
        {
          title: '합성 성동구 생활편의시설 안내',
          snippet: '합성 기사 발췌 본문 2입니다.',
          originalUrl: 'https://example.com/news/2',
          originalHost: 'example.com',
          publishedAt: '2026-11-27T00:00:00Z',
        },
      ],
      omittedCount: 0,
    };

    await context.route('**/api/v1/analyses/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/runs/' + ids.runId)) {
        return route.fulfill({
          json: {
            analysisId: ids.analysisId,
            runId: ids.runId,
            snapshotId: ids.snapshotId,
            status: 'finished',
            input: { kind: 'notice', noticeNo: '9900000101' },
            selection: { title: '합성가람아파트', modelNo: '01', houseType: '084.9912A', regionName: '합성시 성동구' },
          },
        });
      }
      if (path.endsWith('/regional-news')) {
        newsCalls++;
        if (newsMode === 'http500') {
          return route.fulfill({ status: 500, json: { error: 'backend_unavailable' } });
        }
        if (newsMode === 'available') {
          return route.fulfill({
            json: {
              contractVersion: 'regional-news/v1',
              analysisId: ids.analysisId,
              snapshotId: ids.snapshotId,
              status: 'available',
              search: baseSearch,
            },
          });
        }
        if (newsMode === 'empty') {
          return route.fulfill({
            json: {
              contractVersion: 'regional-news/v1',
              analysisId: ids.analysisId,
              snapshotId: ids.snapshotId,
              status: 'empty',
              search: {
                ...baseSearch,
                page: { number: 1, size: 10, total: 0, lastPage: 0, hasPrevious: false, hasNext: false },
                items: [],
              },
            },
          });
        }
        if (newsMode === 'partial') {
          return route.fulfill({
            json: {
              contractVersion: 'regional-news/v1',
              analysisId: ids.analysisId,
              snapshotId: ids.snapshotId,
              status: 'partial',
              search: { ...baseSearch, items: [], omittedCount: 2 },
            },
          });
        }
        return route.fulfill({
          json: {
            contractVersion: 'regional-news/v1',
            analysisId: ids.analysisId,
            snapshotId: ids.snapshotId,
            status: 'provider_unavailable',
            search: { ...baseSearch, page: null, items: [], omittedCount: 0 },
          },
        });
      }
      return route.fulfill({ status: 403, json: { error: 'comparison_source_restricted' } });
    });

    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(7000);

      await page.goto(`${origin}/#run/${ids.analysisId}/${ids.runId}/news`);
      await page.getByRole('link', { name: '합성 성동구 보행로 정비 소식', exact: true }).waitFor();

      // 1) 매물명·검색 설명·검색 조건 박스(.ref-query, .ref-intro) 없음
      assert.equal(await page.locator('.ref-query').count(), 0);
      assert.equal(await page.locator('.ref-intro').count(), 0);
      assert.equal(await page.locator('.keypage-ref-heading p').count(), 0);

      // 2) 제목 크기·작은 네이버 검색결과 링크 & 새로고침 버튼 스타일 검증
      const styles = await page.evaluate(() => {
        const h1 = document.querySelector('.keypage-ref-heading h1');
        const link = document.querySelector('.news-search-link');
        const btn = document.querySelector('#ref-query-action.news-refresh');
        return {
          h1Size: getComputedStyle(h1).fontSize,
          linkSize: getComputedStyle(link).fontSize,
          linkDecoration: getComputedStyle(link).textDecorationLine,
          btnSize: getComputedStyle(btn).fontSize,
        };
      });
      assert.equal(styles.h1Size, expectedHeadingPx);
      assert.equal(styles.linkSize, expectedToolbarPx);
      assert.equal(styles.linkDecoration, 'none');
      assert.equal(styles.btnSize, expectedToolbarPx);
      await shot(page, `news-available-${label}`);

      // 3) 기사 원문 링크·원문 도메인·제공 시각·지역 관련성 안내·출처 표시
      assert.equal(
        await page.getByRole('link', { name: '합성 성동구 보행로 정비 소식', exact: true }).getAttribute('href'),
        'https://example.org/news/1',
      );
      assert.match(await page.locator('.ref-item-meta').first().innerText(), /example\.org[\s\S]*제공 시각.*KST/);
      await page.locator('.ref-note').getByText('기사의 지역 관련성과 사실 여부는 원문에서 확인하세요.').waitFor();
      assert.match(await page.locator('.ref-credit').nth(0).innerText(), /뉴스 조회.*KST/);
      assert.match(await page.locator('.ref-credit').nth(1).innerText(), /네이버™는 NAVER®의 등록상표입니다\./);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      // 4) 0건(empty), 부분 누락(partial), 조회 실패(provider_unavailable), HTTP 500 모두 패널 일관성·새로고침 검증
      for (const [mode, headingText] of [
        ['empty', '검색 결과 0건'],
        ['partial', '검색 결과 일부 누락'],
        ['provider_unavailable', '뉴스 조회 실패'],
        ['http500', '뉴스 조회 실패'],
      ]) {
        newsMode = mode;
        await page.locator('#ref-query-action.news-refresh').click();
        await page.locator('.panel.ref-news.keypage-ref-news').getByText(headingText, { exact: true }).waitFor();
        assert.equal(await page.locator('.ref-news-list').count(), 0);
        assert.equal(await page.locator('.ref-note').count(), 0);
        await shot(page, `news-${mode}-${label}`);
      }
      assert.equal(newsCalls, 5);

      // 5) 새로고침 복구 및 브라우저 저장소 미사용·가로 스크롤 없음
      newsMode = 'available';
      await page.locator('#ref-query-action.news-refresh').click();
      await page.getByRole('link', { name: '합성 성동구 보행로 정비 소식', exact: true }).waitFor();
      await page.locator('.ref-note').getByText('기사의 지역 관련성과 사실 여부는 원문에서 확인하세요.').waitFor();

      const stored = await page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      }));
      assert.deepEqual(stored, { local: 0, session: 0 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
