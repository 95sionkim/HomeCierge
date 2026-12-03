// S-04 비교 매물 탐색(정상 결과·확대·보류·정상 0건), O-4 단지 상세 우측 팝업, O-5 원문 근거 시트의
// 게스트 합성 예시·합성 변형 응답·로그인 API·데스크톱/모바일 반응형을 검증한다. 모든 자료는 합성 예시다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

let server, browser, origin, comparisonFixture, evidenceFixture;

before(async () => {
  comparisonFixture = JSON.parse(
    await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'),
  );
  evidenceFixture = JSON.parse(
    await readFile(new URL('../../public/app/assets/comparison-evidence-example.json', import.meta.url), 'utf8'),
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

async function installMockAuth(context, user, analyses = []) {
  await context.addInitScript(
    ({ initialUser, rows }) => {
      let current = initialUser;
      const auth = {
        getSession: async () => ({
          data: { session: current ? { user: current, access_token: 'SYNTHETIC_TOKEN_' + current.id } : null },
          error: null,
        }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      };
      const query = {
        select() { return this; },
        eq() { return this; },
        not() { return this; },
        order() { return this; },
        limit: async () => ({ data: rows, error: null }),
      };
      globalThis.supabase = { createClient: () => ({ auth, from: () => query }) };
    },
    { initialUser: user, rows: analyses },
  );
}

const viewports = [
  { width: 1440, height: 900, hasTouch: false },
  { width: 390, height: 844, hasTouch: true },
];

async function noHorizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

async function newGuestContext(viewport, { comparison = null, evidence = null } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.hasTouch,
  });
  const privateRequests = [];
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/v1/analyses/')) privateRequests.push(url.pathname);
    // 합성 변형 응답: 화면 규칙 경계를 확인하려고 합성 예시 자료를 바꿔 내려준다(실제 API 응답 아님).
    if (comparison && url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: comparison });
    if (evidence && url.pathname === '/app/assets/comparison-evidence-example.json') return route.fulfill({ json: evidence });
    return route.continue();
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.setDefaultTimeout(7000);
  page.on('pageerror', (err) => pageErrors.push(err.message));
  return { ctx, page, privateRequests, pageErrors };
}

async function rectOf(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });
}

async function assertTooltipInViewport(page, tip) {
  const box = await rectOf(tip);
  const vw = await page.evaluate(() => window.innerWidth);
  assert.ok(box.width > 0, '툴팁이 표시되어야 한다');
  assert.ok(box.left >= 15.5, `툴팁 왼쪽 여백 부족: ${box.left}`);
  assert.ok(box.right <= vw - 15.5, `툴팁 오른쪽 넘침: ${box.right} > ${vw - 16}`);
  assert.equal(await noHorizontalOverflow(page), true);
}

// 지역 확대 기준 정보 아이콘: 마우스 호버, 키보드 포커스+Esc, 클릭/터치+외부 클릭
async function checkScopeHelp(page, scopePanel, viewport) {
  const help = scopePanel.locator('.scope-help').first();
  const trigger = help.locator('.scope-help-trigger');
  const tip = help.locator('.scope-help-tooltip');
  assert.equal(await trigger.getAttribute('aria-label'), '비교 지역 확대 기준 안내');
  assert.equal(await trigger.getAttribute('aria-describedby'), 'scope-region-tooltip');
  assert.equal(await tip.getAttribute('role'), 'tooltip');
  assert.equal(await tip.isHidden(), true);

  // 마우스 호버
  await trigger.hover();
  await tip.waitFor({ state: 'visible' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  await assertTooltipInViewport(page, tip);
  await page.mouse.move(1, 1);
  await tip.waitFor({ state: 'hidden' });

  // 키보드 포커스 + Esc
  await trigger.focus();
  await tip.waitFor({ state: 'visible' });
  await assertTooltipInViewport(page, tip);
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.evaluate((el) => el.blur());

  // 클릭(또는 터치) 토글 + 외부 클릭 닫기
  const outside = scopePanel.locator('.panel-title h2');
  if (viewport.hasTouch) {
    await trigger.tap();
    await tip.waitFor({ state: 'visible' });
    await assertTooltipInViewport(page, tip);
    await outside.tap();
    await tip.waitFor({ state: 'hidden' });
  }
  await trigger.click();
  await tip.waitFor({ state: 'visible' });
  await assertTooltipInViewport(page, tip);
  await page.mouse.move(1, 1);
  // 클릭으로 연 툴팁은 포인터가 벗어나도 유지되고 외부 클릭으로 닫힌다.
  assert.equal(await tip.isVisible(), true);
  await outside.click();
  await tip.waitFor({ state: 'hidden' });
  await trigger.evaluate((el) => el.blur());
}

function rowTexts(locator) {
  return locator.evaluateAll((rows) => rows.map((row) => row.textContent.replace(/\s+/g, ' ').trim()));
}

for (const viewport of viewports) {
  const { width } = viewport;
  test(`guest synthetic samples render 비교 매물 탐색, 단지 상세 팝업, 상태 안내, and O-5 evidence at ${width}px`, async () => {
    const { ctx, page, privateRequests, pageErrors } = await newGuestContext(viewport);
    try {
      // 1) #sample/saved 정상 결과: 상태 판정 근거는 숨기고 동 이름·비교 기준만 보여준다.
      await page.goto(`${origin}/#sample/saved`);
      const scopePanel = page.locator('.scope-panel');
      await scopePanel.waitFor();
      assert.equal(await scopePanel.getAttribute('data-scope-level'), 'priority');
      assert.equal(await scopePanel.getAttribute('aria-label'), '비교 매물 탐색');
      await scopePanel.getByRole('heading', { level: 2, name: '비교 매물 탐색' }).waitFor();
      const dongBadge = scopePanel.locator('.hc-scope-dong');
      assert.equal((await dongBadge.textContent()).trim(), '가람동');
      assert.equal(
        (await scopePanel.locator('[data-comparison-criterion]').textContent()).trim(),
        '비교 기준: 84㎡형',
      );
      const savedScopeText = await scopePanel.textContent();
      for (const hidden of ['같은 동', '비교 가능', '(전용면적 정수부)', '가람동 기준', '참고 공급 없음', '직선거리', '비교 대상 판정 근거']) {
        assert.equal(savedScopeText.includes(hidden), false, `정상 결과에 "${hidden}" 문구가 남아 있다`);
      }
      assert.doesNotMatch(savedScopeText, /확인 \d+단지/);
      for (const selector of ['.keypage-scope-method', '.scope-breakdown', '.scope-counts', '.scope-rule-note', '.scope-expansion-notice', '.scope-hold-notice']) {
        assert.equal(await scopePanel.locator(selector).count(), 0, `정상 결과에 ${selector}가 남아 있다`);
      }
      // 복수 거래 유형이면 단지 수만 제목에 쓴다(거래 건수와 구분).
      assert.equal(
        (await scopePanel.locator('.scope-candidates-wrap .scope-heading-copy h3').textContent()).trim(),
        '비교 단지 · 2개 단지',
      );
      assert.equal(await scopePanel.locator('.scope-heading-copy .scope-help').count(), 1);
      // 카드: 비교 평형·거리 값만 표시
      const cardA = scopePanel.locator('.scope-candidate-grid > article').filter({
        has: page.locator('button[data-open-complex="comparison-a"]'),
      });
      const cardText = (await cardA.textContent()).replace(/\s+/g, ' ');
      assert.match(cardText, /1순위/);
      assert.match(cardText, /84㎡형/);
      assert.match(cardText, /222m/);
      assert.equal(await noHorizontalOverflow(page), true);

      await checkScopeHelp(page, scopePanel, viewport);

      // 단지 상세 · 거래 목록 버튼: 아이콘+문구는 붙이고 꺾쇠는 오른쪽 끝
      const cardTrigger = scopePanel.locator('button[data-open-complex="comparison-a"]');
      const icons = cardTrigger.locator('svg');
      const iconRect = await rectOf(icons.first());
      const labelRect = await rectOf(cardTrigger.locator('.scope-detail-label'));
      const chevronRect = await rectOf(cardTrigger.locator('.scope-detail-chevron'));
      const buttonRect = await rectOf(cardTrigger);
      assert.equal((await cardTrigger.locator('.scope-detail-label').textContent()).trim(), '단지 상세 · 거래 목록');
      assert.ok(labelRect.left - iconRect.right <= 8.5, `아이콘과 문구 간격이 넓다: ${labelRect.left - iconRect.right}`);
      assert.ok(labelRect.left - iconRect.right >= 0, '문구가 아이콘과 겹친다');
      assert.ok(chevronRect.left > labelRect.right + 16, '꺾쇠가 문구 바로 옆에 붙어 있다');
      assert.ok(buttonRect.right - chevronRect.right <= 8.5, `꺾쇠가 버튼 오른쪽 끝에 있지 않다: ${buttonRect.right - chevronRect.right}`);

      // 거래 통계 표: 단지명 옆 상세 버튼 없이 행마다 실거래 근거 펼침
      const stats = page.getByRole('region', { name: '아파트 매매 단지별 통계' });
      assert.equal(await stats.locator('.notice-price-row').count(), 0);
      assert.equal(await stats.locator('button[data-open-complex]').count(), 0);
      const evidenceToggle = stats.locator('button.trade-evidence-toggle').first();
      await evidenceToggle.click();
      assert.equal(await evidenceToggle.getAttribute('aria-expanded'), 'true');
      const visibleTrades = stats.locator('.trade-evidence-row:not([hidden]) .trade-transactions-table');
      assert.deepEqual(await visibleTrades.locator('thead th').allTextContents(), ['계약일', '층', '금액']);
      await visibleTrades.getByText('2026.10.20', { exact: true }).waitFor();
      await evidenceToggle.click();
      assert.equal(await evidenceToggle.getAttribute('aria-expanded'), 'false');

      // O-4: 비교 단지 카드에서 단지 상세 우측 팝업 열기
      await cardTrigger.click();
      const sheet = page.locator('#evidence-sheet');
      await sheet.locator('#sheet-title').getByText('합성 비교 A', { exact: true }).waitFor();
      assert.equal(await sheet.getAttribute('data-sheet'), 'complex');
      assert.deepEqual(
        (await sheet.locator('.complex-drawer-tags > *').allTextContents()).map((t) => t.trim()),
        ['1순위', '합성 자료'],
      );
      assert.equal((await sheet.locator('.hc-sheet-sub').textContent()).trim(), '가람동 · 84㎡형 · 매매');
      await sheet.getByRole('heading', { level: 3, name: '실거래 가격 비교' }).waitFor();
      assert.deepEqual(
        await sheet.locator('.complex-price-metrics dt').allTextContents(),
        ['최저', '중위', '최고'],
      );
      assert.equal(await sheet.locator('.complex-price-axis[role="img"]').count(), 1);
      // 비교 정보: 값만 3열
      assert.deepEqual(await sheet.locator('.complex-criteria dt').allTextContents(), ['비교 평형', '거리', '참고 공급면적']);
      assert.deepEqual(
        (await sheet.locator('.complex-criteria dd').allTextContents()).map((t) => t.trim()),
        ['84㎡형', '222m', '112.50㎡'],
      );
      // 비교 정보가 실거래 가격 비교 바로 다음에 온다.
      assert.equal(
        await sheet.evaluate((el) => el.querySelector('.complex-price-section')?.nextElementSibling?.classList.contains('complex-criteria-section')),
        true,
      );
      // 단지 특성: 정확히 5행
      assert.deepEqual(
        await sheet.locator('.complex-properties > div > dt').allTextContents(),
        ['실거래 단지 번호', '법정동', '지번', '도로명', '사용승인일'],
      );
      assert.deepEqual(
        (await sheet.locator('.complex-properties > div > dd').allTextContents()).map((t) => t.trim()),
        ['99999-100', '가람동', '100', '—', '—'],
      );
      const sheetText = await sheet.textContent();
      for (const removed of ['선정 근거', 'K-apt 코드', '단지 연결', '세대수', 'umdCd', 'sggCd', '미제공', '통계 포함', '포함 · 제외 사유', '확인 좌표 간 직선거리', '부가 정보', '참고 공급 없음', '화면 구성 예시']) {
        assert.equal(sheetText.includes(removed), false, `단지 상세에 "${removed}"가 남아 있다`);
      }
      assert.equal(await sheet.locator('.sheet-footnote, .sheet-sources').count(), 0);
      // 거래 내역: 4열, 전체·제외 필터 없음, 다른 평형 0건이면 탭 없음
      await sheet.getByRole('heading', { level: 3, name: '거래 내역' }).waitFor();
      assert.equal(await sheet.locator('[data-trade-filter="all"], [data-trade-filter="excluded"], [data-trade-filter="cancelled"]').count(), 0);
      assert.equal(await sheet.locator('[data-trade-filter="other-area"]').count(), 0);
      assert.equal(await sheet.locator('[data-trade-filter="included"]').getAttribute('aria-selected'), 'true');
      const includedPanel = sheet.locator('#complex-included-panel');
      const includedTable = includedPanel.locator('.complex-record-table').first();
      assert.deepEqual(await includedTable.locator('thead th').allTextContents(), ['계약일', '전용면적', '층', '금액']);
      assert.deepEqual(await rowTexts(includedTable.locator('tbody tr')), ['2026.10.20 84.00㎡ 7층 51,500']);
      assert.equal(await includedTable.locator('tbody tr td').count(), 4);
      // 해제 거래는 다른 평형이 아니라 접힘 영역에서 취소선 + 짧은 해제 표기
      const cancelled = includedPanel.locator('details.complex-cancelled-trades');
      await cancelled.locator('summary').getByText('해제 거래 1건 보기').waitFor();
      await cancelled.locator('summary').click();
      await cancelled.locator('s.cancelled-amount').getByText('51,500', { exact: true }).waitFor();
      await cancelled.getByText('해제 26.10.29', { exact: true }).waitFor();
      assert.deepEqual(await cancelled.locator('thead th').allTextContents(), ['계약일', '전용면적', '층', '금액']);
      assert.equal(await noHorizontalOverflow(page), true);
      const sheetBox = await rectOf(sheet);
      if (width > 760) {
        assert.ok(Math.abs(sheetBox.width - 780) <= 1, `데스크톱 드로어 폭 ${sheetBox.width}`);
        assert.ok(Math.abs(sheetBox.right - width) <= 1, '드로어가 오른쪽에 붙어야 한다');
      } else {
        assert.ok(Math.abs(sheetBox.width - width) <= 1, `모바일 드로어 폭 ${sheetBox.width}`);
      }

      // Esc로 시트 닫기 + 카드 트리거 포커스 복원
      await page.keyboard.press('Escape');
      assert.equal(await sheet.evaluate((el) => el.open), false);
      assert.equal(await cardTrigger.evaluate((el) => el === document.activeElement), true);

      // 공고 가격의 단일 원문 버튼으로 O-5 시트를 열고 시트 안에서 분양가·필수 옵션·공급면적 근거를 전환한다.
      assert.equal(await page.locator('.result-evidence').count(), 0);
      await page.locator('[data-price-expand]').first().click();
      assert.equal(await page.locator('.price-panel .notice-price-detail button[data-open-evidence], .price-panel .notice-price-detail .evidence-disclosure').count(), 0);
      await page.locator('.price-panel .price-source-button').click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 공고 가격').waitFor();
      assert.equal(await sheet.getAttribute('data-sheet'), 'evidence');
      await sheet.locator('[data-evidence-item="room:0:salePrice"]').click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 101동 101호 분양가').waitFor();
      await sheet.getByText('synthetic-notice-pdf', { exact: true }).waitFor();
      await sheet.getByText('synthetic-v1', { exact: true }).waitFor();
      await sheet.getByText('7쪽', { exact: true }).waitFor();
      await sheet.locator('.ev-doc-card').getByText('자동 점검 통과 · 같은 회차', { exact: true }).waitFor();
      await sheet.getByText('합성 예시 문서', { exact: true }).waitFor();
      assert.equal(await sheet.locator('a[target="_blank"]').count(), 0);
      await sheet.locator('[data-evidence-item="room:0:requiredOptions"]').click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 101동 101호 필수 옵션').waitFor();
      await sheet.getByText('8쪽', { exact: true }).waitFor();
      await sheet.locator('[data-evidence-item="target:supplyArea"]').click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 대상 주택형 공급면적').waitFor();
      await sheet.getByText('4쪽', { exact: true }).waitFor();
      assert.equal(await noHorizontalOverflow(page), true);
      await page.keyboard.press('Escape');
      assert.equal(await sheet.evaluate((el) => el.open), false);

      // O-5 in 호실 자금표 (#sample/saved/funding) 납부 일정 출처 칩
      await page.getByRole('link', { name: '내 자금', exact: true }).click();
      await page.locator('.fund-total').waitFor();
      await page.locator('.payment-parts summary').first().click();
      await page.locator('button[data-open-evidence^="funding:timing:"]').first().click();
      await sheet.locator('#sheet-title').waitFor();
      assert.equal(await sheet.getAttribute('data-sheet'), 'evidence');
      await sheet.getByText('synthetic-notice-pdf', { exact: true }).waitFor();
      await page.keyboard.press('Escape');

      // 2) #sample/expanded: 동 정상 0개 -> 구 자동 확대(확인 질문 없음) + 자체 거래 별도 참고
      await page.goto(`${origin}/#sample/expanded`);
      await scopePanel.waitFor();
      assert.equal(await scopePanel.getAttribute('data-scope-level'), 'expansion');
      await scopePanel.locator('.hc-scope').getByText('가람동 정상 0개 · 같은 구로 확대').waitFor();
      const expNotice = scopePanel.locator('.scope-expansion-notice');
      assert.equal(await expNotice.getAttribute('role'), 'status');
      await expNotice.getByText('가람동 내 비교 가능한 단지가 없어 가람구(으)로 확대했습니다.').waitFor();
      await expNotice.getByText('정상 0건', { exact: true }).waitFor();
      // 자동 확대 알림에는 승인/확인 버튼이 없어야 한다(A-05).
      assert.equal(await expNotice.locator('button').count(), 0);
      // 확대 결과는 판정 근거 펼침을 유지한다.
      assert.equal(await scopePanel.locator('.keypage-scope-method').count(), 1);
      assert.equal(await noHorizontalOverflow(page), true);

      // 비교 단지 D: 사용승인일·도로명 + 다른 평형 1건
      const triggerD = scopePanel.locator('button[data-open-complex="exp-d"]');
      await triggerD.click();
      await sheet.locator('#sheet-title').getByText('합성 확대 단지 D', { exact: true }).waitFor();
      const propsD = (await sheet.locator('.complex-properties > div > dd').allTextContents()).map((t) => t.trim());
      assert.equal(propsD.length, 5);
      assert.equal(propsD[3], '합성누리로 120');
      assert.equal(propsD[4], '2008.05.15');
      assert.equal((await sheet.textContent()).includes('세대'), false);
      const otherTab = sheet.locator('[data-trade-filter="other-area"]');
      assert.equal((await otherTab.textContent()).replace(/\s+/g, ' ').trim(), '다른 평형 보기 1');
      // 키보드 탭 이동(ArrowRight/Home)
      await sheet.locator('[data-trade-filter="included"]').focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await otherTab.getAttribute('aria-selected'), 'true');
      const otherPanel = sheet.locator('#complex-other-area-panel');
      assert.equal(await otherPanel.isVisible(), true);
      assert.equal(await otherPanel.locator('tbody tr').count(), 1);
      await otherPanel.getByText('104.20㎡', { exact: true }).waitFor();
      assert.equal(await otherPanel.locator('s.cancelled-amount').count(), 0);
      await page.keyboard.press('Home');
      assert.equal(await sheet.locator('[data-trade-filter="included"]').getAttribute('aria-selected'), 'true');
      await page.keyboard.press('Escape');
      assert.equal(await sheet.evaluate((el) => el.open), false);

      // 비교 단지 E: 거리 미확인 — · 참고 공급면적 범위
      await scopePanel.locator('button[data-open-complex="exp-e"]').click();
      await sheet.locator('#sheet-title').getByText('합성 확대 단지 E', { exact: true }).waitFor();
      const criteriaE = (await sheet.locator('.complex-criteria dd').allTextContents()).map((t) => t.trim());
      assert.equal(criteriaE[1], '—');
      assert.equal(await sheet.locator('.complex-criteria [aria-label="거리 미확인"]').count(), 1);
      assert.equal(criteriaE[2], '107.20–109.80㎡');
      assert.equal(
        (await sheet.locator('.complex-properties > div > dd').allTextContents()).map((t) => t.trim())[4],
        '—',
      );
      await page.keyboard.press('Escape');

      // 대상 단지 자체 거래(별도 참고) 열기
      await scopePanel.locator('button[data-open-complex="target-nuri"][data-complex-role="target"]').click();
      await sheet.locator('#sheet-title').getByText('합성 누리 센트럴 아파트', { exact: true }).waitFor();
      await sheet.getByText('자체 거래 · 별도 참고', { exact: true }).waitFor();
      await sheet.getByText('주변 비교표와 최대 5단지 집계에서 제외한 별도 참고 자료입니다').waitFor();
      await page.keyboard.press('Escape');

      // 3) #sample/held: 보류 잔존 -> 정상 0개 아님 · 확대 보류 + 거래 종류별 보류/정상 0건/조회 실패 구분(A-24·A-25)
      await page.goto(`${origin}/#sample/held`);
      await scopePanel.waitFor();
      assert.equal(await scopePanel.getAttribute('data-scope-level'), 'held');
      await scopePanel.locator('.scope-hold-notice').getByText('정상 0개 아님 · 확대 보류', { exact: true }).waitFor();
      assert.equal(await scopePanel.locator('.scope-expansion-notice').count(), 0);
      // 카드가 0개이면 정보 아이콘은 상단 줄에 둔다.
      assert.equal(await scopePanel.locator('.scope-head-main .scope-help').count(), 1);
      await scopePanel.locator('.keypage-scope-method > summary').click();
      await scopePanel.locator('.scope-kinds-wrap [data-kind-verdict="sale"]').getByText('확인 보류', { exact: true }).waitFor();
      await scopePanel.locator('.scope-kinds-wrap [data-kind-verdict="presale_right"]').getByText('정상 0건', { exact: true }).waitFor();
      await scopePanel.locator('.scope-kinds-wrap [data-kind-verdict="occupancy_right"]').getByText('조회 실패', { exact: true }).waitFor();
      await scopePanel.getByText('거래의 전용면적과 주택형의 대응을 확인해야 합니다.', { exact: true }).waitFor();
      await scopePanel
        .locator('.scope-hold-notice')
        .getByText('확인된 후보가 0개인 것과 비교 대상이 없는 것(정상 0개)은 다릅니다.', { exact: false })
        .waitFor();
      assert.equal(await noHorizontalOverflow(page), true);
      await checkScopeHelp(page, scopePanel, viewport);

      // 비로그인 합성 예시에서는 비공개 분석 API를 절대 호출하지 않는다.
      assert.deepEqual(privateRequests, []);
      assert.deepEqual(pageErrors, []);
    } finally {
      await ctx.close();
    }
  });

  test(`synthetic variants keep 매매 단지 수 제목, 사용승인일 without buildYear, 보류 거래, and 정상 0건 notices at ${width}px`, async () => {
    // (a) 매매만 비교 + 관측 buildYear 2015 + approvalDate 없음
    const saleOnly = structuredClone(comparisonFixture);
    saleOnly.conditions.tradeKinds = ['sale'];
    saleOnly.tradeKinds = { sale: saleOnly.tradeKinds.sale };
    saleOnly.regionDecision.priority.tradeKinds = { sale: saleOnly.regionDecision.priority.tradeKinds.sale };
    saleOnly.comparables = saleOnly.comparables.filter((c) => c.tradeStats?.sale);
    saleOnly.comparables[0].characteristics = [];
    const evidenceWithBuildYear = structuredClone(evidenceFixture);
    for (const obs of evidenceWithBuildYear.savedEvidence.tradeObservations) {
      if (obs.identifiers?.aptSeq === '99999-100') obs.buildYear = '2015';
    }
    {
      const viewportCtx = await newGuestContext(viewport, { comparison: saleOnly, evidence: evidenceWithBuildYear });
      const { ctx, page, pageErrors } = viewportCtx;
      try {
        await page.goto(`${origin}/#sample/saved`);
        const scopePanel = page.locator('.scope-panel');
        await scopePanel.waitFor();
        const heading = (await scopePanel.locator('.scope-heading-copy h3').textContent()).trim();
        assert.equal(heading, '아파트 매매 · 1개 단지');
        assert.doesNotMatch(heading, /건/);
        // 카드의 유효 거래는 건수로 따로 표시한다.
        await scopePanel.locator('.scope-candidate-grid').getByText(/매매 1건/).first().waitFor();
        assert.equal(await scopePanel.locator('.keypage-scope-method').count(), 0);
        await scopePanel.locator('button[data-open-complex="comparison-a"]').click();
        const sheet = page.locator('#evidence-sheet');
        await sheet.locator('#sheet-title').getByText('합성 비교 A', { exact: true }).waitFor();
        const props = (await sheet.locator('.complex-properties > div > dd').allTextContents()).map((t) => t.trim());
        assert.equal(props[4], '—');
        assert.equal((await sheet.locator('.complex-properties').textContent()).includes('2015'), false);
        await page.keyboard.press('Escape');
        assert.deepEqual(pageErrors, []);
      } finally {
        await ctx.close();
      }
    }

    // (b) 보류 거래 + 다른 평형 거래가 함께 있는 단지: 보류는 다른 평형으로 분류하지 않는다.
    const heldTrade = structuredClone(comparisonFixture);
    heldTrade.exclusions = heldTrade.exclusions.filter((ex) => ex.reasonCode !== 'outside_contract_period');
    heldTrade.exclusions.push({
      reasonCode: 'outside_area_class',
      scope: 'priority',
      subject: 'trade',
      tradeKind: 'sale',
      reference: { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 3, position: 1 },
      complexId: null,
      localityCode: '9999900100',
    });
    heldTrade.holds = [
      {
        reasonCode: 'trade_exclusive_area_binding_unverified',
        scope: 'priority',
        subject: 'trade',
        tradeKind: 'sale',
        complexId: 'comparison-a',
        reference: { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 2, position: 1 },
      },
    ];
    const heldEvidence = structuredClone(evidenceFixture);
    const baseObs = heldEvidence.savedEvidence.tradeObservations.find((o) => o.identifiers?.aptSeq === '99999-100');
    heldEvidence.savedEvidence.tradeObservations.push({
      ...structuredClone(baseObs),
      page: 3,
      position: 1,
      contractDate: '2026-10-15',
      amountWon: '402000000',
      exclusiveAreaM2: '59.80',
      floor: '3',
    });
    {
      const { ctx, page, pageErrors } = await newGuestContext(viewport, { comparison: heldTrade, evidence: heldEvidence });
      try {
        await page.goto(`${origin}/#sample/saved`);
        const scopePanel = page.locator('.scope-panel');
        await scopePanel.waitFor();
        // 보류가 남으면 정상 결과가 아니므로 판정 근거와 사유 내역을 유지한다.
        assert.equal(await scopePanel.locator('.keypage-scope-method').count(), 1);
        await scopePanel.locator('button[data-open-complex="comparison-a"]').click();
        const sheet = page.locator('#evidence-sheet');
        await sheet.locator('#sheet-title').getByText('합성 비교 A', { exact: true }).waitFor();
        const held = sheet.locator('#complex-included-panel details.complex-held-trades');
        await held.locator('summary').getByText('보류 거래 1건').waitFor();
        assert.equal(await held.evaluate((el) => el.open), true);
        assert.deepEqual(await held.locator('thead th').allTextContents(), ['계약일', '전용면적', '층', '금액']);
        await held.locator('.complex-record-note-held').getByText(/^보류 · /).waitFor();
        await held.getByText('2026.10.09', { exact: true }).waitFor();
        const otherTab = sheet.locator('[data-trade-filter="other-area"]');
        assert.equal((await otherTab.textContent()).replace(/\s+/g, ' ').trim(), '다른 평형 보기 1');
        await otherTab.click();
        const otherPanel = sheet.locator('#complex-other-area-panel');
        assert.deepEqual(await rowTexts(otherPanel.locator('tbody tr')), ['2026.10.15 59.80㎡ 3층 40,200']);
        assert.equal((await otherPanel.textContent()).includes('보류'), false);
        assert.equal((await otherPanel.textContent()).includes('해제'), false);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.keyboard.press('Escape');
        assert.deepEqual(pageErrors, []);
      } finally {
        await ctx.close();
      }
    }

    // (c) 우선 지역 정상 0건(확대 지역 없음): 빈 화면 대신 정상 0건 안내를 남긴다.
    const priorityZero = structuredClone(comparisonFixture);
    priorityZero.comparables = [];
    priorityZero.exclusions = [];
    const zeroKinds = Object.fromEntries(
      Object.keys(priorityZero.tradeKinds).map((kind) => [
        kind,
        { ...priorityZero.tradeKinds[kind], conclusion: 'normal_zero', confirmedCandidateCount: 0, displayedCandidateCount: 0 },
      ]),
    );
    priorityZero.tradeKinds = zeroKinds;
    Object.assign(priorityZero.regionDecision.priority, {
      conclusion: 'normal_zero',
      confirmedCandidateCount: 0,
      tradeKinds: structuredClone(zeroKinds),
    });
    priorityZero.regionDecision.reasonCode = 'priority_normal_zero';
    // (d) 확대 지역도 정상 0건: 확대 알림 안에 정상 0건 안내를 유지한다.
    const expansionZeroEvidence = structuredClone(evidenceFixture);
    const expZero = expansionZeroEvidence.scenarios.expanded.comparison;
    expZero.comparables = [];
    expZero.holds = [];
    for (const kind of Object.keys(expZero.regionDecision.expansion.tradeKinds)) {
      Object.assign(expZero.regionDecision.expansion.tradeKinds[kind], {
        conclusion: 'normal_zero',
        confirmedCandidateCount: 0,
        displayedCandidateCount: 0,
      });
    }
    Object.assign(expZero.regionDecision.expansion, { conclusion: 'normal_zero', confirmedCandidateCount: 0 });
    {
      const { ctx, page, pageErrors } = await newGuestContext(viewport, { comparison: priorityZero, evidence: expansionZeroEvidence });
      try {
        await page.goto(`${origin}/#sample/saved`);
        const scopePanel = page.locator('.scope-panel');
        await scopePanel.waitFor();
        const zeroNotice = scopePanel.locator('.scope-zero-notice[role="status"]');
        await zeroNotice.getByText('정상 0건', { exact: true }).waitFor();
        await zeroNotice.getByText('가람동에서 현재 조건에 맞는 비교 단지가 없습니다.').waitFor();
        assert.equal(await scopePanel.locator('.scope-candidates-wrap').count(), 0);

        await page.goto(`${origin}/#sample/expanded`);
        await scopePanel.locator('[data-scope-level="expansion"], .scope-expansion-notice').first().waitFor();
        const expNotice = scopePanel.locator('.scope-expansion-notice[role="status"]');
        await expNotice.getByText('가람구의 비교 자료를 찾지 못했습니다', { exact: false }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        assert.deepEqual(pageErrors, []);
      } finally {
        await ctx.close();
      }
    }
  });
}

test('authenticated run loads /evidence for official links, authenticated own upload /content download, deleted upload, and surfaces 403 source restriction', async () => {
  const aid = 'e1000000-0000-4000-8000-000000000010';
  const ridOk = 'e1000000-0000-4000-8000-000000000011';
  const ridRestricted = 'e1000000-0000-4000-8000-000000000012';
  const snapId = 'e1000000-0000-4000-8000-000000000013';
  const uploadReg = 'e1000000-0000-4000-8000-000000000021';
  const uploadDel = 'e1000000-0000-4000-8000-000000000022';
  const owner = { id: 'e1000000-0000-4000-8000-000000000099', email: 'evidence@example.invalid' };
  const fullSha = 'sha256:97987f527a961051724f6561aca34451e3131a23ae9e11a0c65ee53ddee1d98e';

  const collectedResult = structuredClone(comparisonFixture);
  collectedResult.dataOrigin = 'collected';
  collectedResult.target.houseManageNo = '2026000123';
  collectedResult.target.noticeNo = '2026000456';
  collectedResult.target.edition = '2026-10-15';
  collectedResult.target.supplyArea.evidence = [
    { document: 'applyhome:2026000123:2026000456:1001:1', version: fullSha, page: 4 },
  ];
  collectedResult.noticePrice.confirmedRooms[0].evidence = {
    salePrice: [{ document: `upload:${uploadReg}`, version: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789', page: 7 }],
    requiredOptions: [{ document: `upload:${uploadDel}`, version: 'upload-del-v1', page: 8 }],
  };

  const evidencePayload = {
    contractVersion: 'comparison-evidence-detail/v1',
    analysisId: aid,
    runId: ridOk,
    snapshotId: snapId,
    dataOrigin: 'collected',
    noticeLink: 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancDetail.do?houseManageNo=2026000123&pblancNo=2026000456',
    documents: [
      {
        id: 'applyhome:2026000123:2026000456:1001:1',
        version: fullSha,
        versionShort: 'sha256:97987f527a96…',
        source: 'official',
        originCheck: 'confirmed',
        status: 'accepted',
        reasons: [],
        houseManageNo: '2026000123',
        noticeNo: '2026000456',
        edition: '2026-10-15',
        officialUrl: 'https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?houseManageNo=2026000123&pblancNo=2026000456&atchmnflSeqNo=1001&atchmnflSn=1',
        uploadId: null,
        uploadContentPath: null,
        uploadStatus: null,
      },
      {
        id: `upload:${uploadReg}`,
        version: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        versionShort: 'sha256:abcdef012345…',
        source: 'upload',
        originCheck: 'confirmed',
        status: 'accepted',
        reasons: [],
        houseManageNo: '2026000123',
        noticeNo: '2026000456',
        edition: '2026-10-15',
        officialUrl: null,
        uploadId: uploadReg,
        uploadContentPath: `/api/v1/analyses/${aid}/uploads/${uploadReg}/content`,
        uploadStatus: 'registered',
      },
      {
        id: `upload:${uploadDel}`,
        version: 'upload-del-v1',
        versionShort: 'upload-del-v1',
        source: 'upload',
        originCheck: 'confirmed',
        status: 'accepted',
        reasons: [],
        houseManageNo: '2026000123',
        noticeNo: '2026000456',
        edition: '2026-10-15',
        officialUrl: null,
        uploadId: null,
        uploadContentPath: null,
        uploadStatus: 'deleted',
      },
      {
        id: 'upload:e1000000-0000-4000-8000-000000000099',
        version: 'rejected-v1',
        versionShort: 'rejected-v1',
        source: 'upload',
        originCheck: 'conflict',
        status: 'rejected',
        reasons: ['different_notice_round'],
        houseManageNo: '2026000123',
        noticeNo: '2026000999',
        edition: '2025-01-01',
        officialUrl: null,
        uploadId: null,
        uploadContentPath: null,
        uploadStatus: 'unavailable',
      },
    ],
    tradeObservations: [],
  };

  let evidenceFetches = 0;
  let uploadDownloadAuth = null;

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installMockAuth(ctx, owner, [
    { id: aid, latest_run_id: ridOk, title: '합성 수집 공고', status: 'completed', updated_at: '2026-11-26T00:00:00Z' },
  ]);
  await ctx.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/v1/notices') {
      return route.fulfill({
        json: {
          contractVersion: 'notice-directory/v1',
          dataOrigin: 'collected',
          asOf: '2026-11-26',
          observedAt: '2026-11-26T00:00:00Z',
          counts: { total: 0, open: 0, upcoming: 0, closed: 0, unknown: 0 },
          page: { offset: 0, limit: 50, nextCursor: null },
          notices: [],
        },
      });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${ridOk}` || url.pathname === `/api/v1/analyses/${aid}/runs/${ridRestricted}`) {
      const rid = url.pathname.endsWith(ridOk) ? ridOk : ridRestricted;
      return route.fulfill({
        json: {
          runId: rid,
          analysisId: aid,
          status: 'finished',
          attempt: 1,
          submittedAt: '2026-11-26T00:00:00Z',
          finishedAt: '2026-11-26T00:01:00Z',
          input: { kind: 'snapshot', snapshotId: snapId },
          snapshotId: snapId,
          errorCode: null,
        },
      });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${ridOk}/result` || url.pathname === `/api/v1/analyses/${aid}/runs/${ridRestricted}/result`) {
      const rid = url.pathname.includes(ridOk) ? ridOk : ridRestricted;
      return route.fulfill({
        json: { analysisId: aid, runId: rid, snapshotId: snapId, rulesVersion: 'comparison-rules/v1', result: collectedResult },
      });
    }
    if (url.pathname.endsWith('/conversation')) {
      return route.fulfill({
        json: {
          contractVersion: 'analysis-conversation/v1',
          analysisId: aid,
          runId: ridOk,
          previousRunId: null,
          hasEarlier: false,
          turns: [],
        },
      });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${ridOk}/evidence`) {
      evidenceFetches += 1;
      assert.equal(req.headers()['authorization'], 'Bearer SYNTHETIC_TOKEN_' + owner.id);
      return route.fulfill({ json: evidencePayload });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${ridRestricted}/evidence`) {
      return route.fulfill({ status: 403, json: { error: 'comparison_source_restricted' } });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/uploads/${uploadReg}/content`) {
      uploadDownloadAuth = req.headers()['authorization'];
      return route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        body: Buffer.from('%PDF-1.4\n%synthetic\n%%EOF\n'),
      });
    }
    return route.continue();
  });

  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(`${origin}/#run/${aid}/${ridOk}`);
    await page.locator('.scope-panel').waitFor();

    // 1) 공고 가격의 단일 원문 버튼으로 O-5 시트를 열고 공급면적 항목에서 공식 PDF 링크·단축/전체 해시·반려 문서를 확인한다.
    assert.equal(await page.locator('.result-evidence').count(), 0);
    await page.locator('.price-panel .price-source-button').click();
    const sheet = page.locator('#evidence-sheet');
    await sheet.locator('[data-evidence-item="target:supplyArea"]').click();
    await sheet.getByText('sha256:97987f527a96…', { exact: true }).waitFor();
    const officialLink = sheet.locator('a', { hasText: '공식 출처에서 PDF 열기' });
    assert.equal(
      await officialLink.getAttribute('href'),
      'https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?houseManageNo=2026000123&pblancNo=2026000456&atchmnflSeqNo=1001&atchmnflSn=1',
    );
    await sheet.locator('.ev-full-hash summary').click();
    await sheet.locator('.ev-full-hash').getByText(fullSha, { exact: true }).waitFor();
    await sheet.getByText('채택되지 않은 문서 기록', { exact: true }).waitFor();
    await sheet.getByText('선택 공고와 다른 회차 문서', { exact: true }).waitFor();

    // 2) 등록된 본인 업로드 문서 -> 인증 헤더로 /content 호출
    await sheet.locator('[data-evidence-item="room:0:salePrice"]').click();
    await sheet.getByRole('button', { name: '본인 업로드 PDF 열기' }).click();
    await page.waitForFunction(() => document.querySelector('#announcement')?.textContent?.includes('내려받았습니다'));
    assert.equal(uploadDownloadAuth, 'Bearer SYNTHETIC_TOKEN_' + owner.id);

    // 3) 삭제된 업로드 문서 -> 열기 버튼 없이 삭제 상태 표시
    await sheet.locator('[data-evidence-item="room:0:requiredOptions"]').click();
    await sheet.getByText('삭제된 업로드 문서', { exact: true }).waitFor();
    assert.equal(await sheet.locator('[data-download-upload]').count(), 0);
    // 같은 실행 내 항목 전환 시 /evidence를 중복 호출하지 않는다.
    assert.equal(evidenceFetches, 1);

    await page.keyboard.press('Escape');

    // 4) 출처 제한(403 comparison_source_restricted) -> 에러 배너로 분명히 표시
    await page.goto(`${origin}/#run/${aid}/${ridRestricted}`);
    await page.locator('.scope-panel').waitFor();
    await page.locator('.price-panel .price-source-button').click();
    await sheet.locator('.sheet-error-banner').getByText('출처의 표시 권한을 확인 중입니다').waitFor();
  } finally {
    await ctx.close();
  }
});
