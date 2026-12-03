// 내 자금 탭의 데스크톱(1440×900)·모바일(390×844) 합성 회귀 검사.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';
import { calculateFundingPlan } from '../../src/server/funding-plan.ts';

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

async function loadComparisonFixture() {
  return JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'));
}

function syntheticSchedules(room, modelNo = '01', houseType = '084.0000A') {
  const firstRoom = room === '101동 101호';
  const evidence = (page) => [{ document: 'synthetic-notice-pdf', version: 'synthetic-v1', page }];
  const exact = (date, page) => ({ date, trigger: 'calendar_date', dateStatus: 'exact', evidence: evidence(page) });
  const saleTotal = firstRoom ? '700000000' : '720000000';
  const saleDeposit = (BigInt(saleTotal) / 10n).toString();
  const saleBalance = (BigInt(saleTotal) - BigInt(saleDeposit)).toString();
  const schedules = [
    {
      room,
      modelNo,
      houseType,
      item: 'sale_price',
      status: 'confirmed',
      totalWon: saleTotal,
      reasons: [],
      evidence: evidence(7),
      installments: [
        { stage: 'deposit', won: saleDeposit, timing: exact('2026-10-20', 7) },
        {
          stage: 'balance',
          won: saleBalance,
          timing: firstRoom
            ? exact('2026-11-30', 7)
            : { date: null, trigger: 'move_in', dateStatus: 'relative', evidence: [] },
        },
      ],
    },
  ];
  if (firstRoom) {
    schedules.push({
      room,
      modelNo,
      houseType,
      item: 'required_options',
      status: 'confirmed',
      totalWon: '10000000',
      reasons: [],
      evidence: evidence(8),
      installments: [
        { stage: 'deposit', won: '1000000', timing: exact('2026-10-20', 8) },
        { stage: 'balance', won: '9000000', timing: exact('2026-11-30', 8) },
      ],
    });
  }
  return schedules;
}

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

for (const vp of viewports) {
  test(`내 자금 기본 단일 카드, 선택박스 스타일, 상단 자금 관리 재계산 (${vp.name} ${vp.width}×${vp.height}, 합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    try {
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', (error) => errors.push(error.message));

      await page.goto(origin + '/#sample/saved');
      await page.getByRole('link', { name: '내 자금', exact: true }).click();
      await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();

      // 제목·보조 문구 크기와 내용 검증
      const heading = page.locator('.keypage-funding-heading h1');
      assert.equal(await heading.innerText(), '호실별 자금표');
      assert.equal(
        await heading.evaluate((el) => getComputedStyle(el).fontSize),
        vp.width <= 760 ? '18px' : '20px',
      );
      const help = page.locator('.keypage-funding-heading p');
      assert.equal(await help.innerText(), '호실을 선택해 납부 금액과 일정을 확인하세요. · 합성 자료');
      assert.equal(await help.evaluate((el) => getComputedStyle(el).fontSize), '12px');

      // 기본은 넓은 단일 자금표 1개이며 우측 고정 자금 카드 없음
      assert.equal(await page.locator('.keypage-funding-card').count(), 1);
      assert.equal(await page.locator('#fund-management').count(), 0);
      assert.equal(await page.locator('.funding-card-head h2').innerText(), '호실 자금표');
      assert.equal(await page.locator('.funding-slot-badge').count(), 0);
      await page.getByLabel('납부 일정을 볼 호실', { exact: true }).waitFor();
      await shot(page, `funding-single-${vp.name}`);

      // 여백·테두리가 있는 풀폭 선택박스 검증
      const selectMetrics = await page.evaluate(() => {
        const wrap = document.querySelector('.funding-select-wrap');
        const select = wrap?.querySelector('select');
        const total = document.querySelector('.fund-total');
        const wrapStyle = wrap ? getComputedStyle(wrap) : null;
        const selectStyle = select ? getComputedStyle(select) : null;
        const totalStyle = total ? getComputedStyle(total) : null;
        return {
          wrapBorderWidth: wrapStyle?.borderTopWidth,
          wrapRadius: wrapStyle?.borderTopLeftRadius,
          wrapWidth: wrap?.getBoundingClientRect().width ?? 0,
          selectWidth: select?.getBoundingClientRect().width ?? 0,
          selectHeight: select?.getBoundingClientRect().height ?? 0,
          selectPaddingLeft: selectStyle?.paddingLeft,
          totalBg: totalStyle?.backgroundImage,
          totalBorder: totalStyle?.borderTopWidth,
          hasLegacyRoomControl: Boolean(document.querySelector('.room-control')),
        };
      });
      assert.equal(selectMetrics.hasLegacyRoomControl, false);
      assert.equal(selectMetrics.wrapBorderWidth, '1px');
      assert.equal(selectMetrics.wrapRadius, '11px');
      assert.ok(selectMetrics.selectWidth >= selectMetrics.wrapWidth - 4);
      assert.ok(selectMetrics.selectHeight >= 46);
      assert.equal(selectMetrics.selectPaddingLeft, '13px');
      assert.match(selectMetrics.totalBg, /linear-gradient/);
      assert.equal(selectMetrics.totalBorder, '1px');

      // 실제 문구 보존 및 시안 가짜 문구 부재 확인
      const cardText = await page.locator('.keypage-funding-card').innerText();
      assert.match(cardText, /분양대금 \+ 필수 옵션/);
      assert.match(cardText, /세금·금융비용 제외/);
      assert.doesNotMatch(cardText, /계약금 10% 가정|총취득비용/);

      // 상단 자금 관리 패널 열기 -> 자금 추가 및 기존 보유 잔액 수정 -> 재계산 검증
      await page.getByRole('button', { name: '자금 관리', exact: true }).click();
      await page.locator('#fund-management').waitFor();
      assert.equal(
        await page.locator('#fund-management').evaluate((el) => getComputedStyle(el).position),
        'static',
      );
      const day = page.locator('.fund-day').filter({ has: page.locator('time[datetime="2026-10-20"]') });
      assert.deepEqual(await day.locator('.checkpoint strong').allInnerTexts(), ['2,100만 원', '2,100만 원']);

      await page.getByRole('button', { name: '자금 입력' }).click();
      await page.locator('#fund-amount').fill('1000000');
      await page.locator('#fund-date').fill('2026-10-20');
      await page.getByRole('button', { name: '예시에 적용' }).click();
      await day.locator('.checkpoint strong').nth(1).getByText('2,000만 원').waitFor();

      const balanceEntry = page.locator('.fund-entry').filter({ hasText: '보유 잔액' });
      await balanceEntry.getByRole('button').click();
      await page.locator('#fund-amount').fill('55000000');
      await page.getByRole('button', { name: '예시에 적용' }).click();
      await day.locator('.checkpoint strong').first().getByText('1,600만 원').waitFor();
      await day.locator('.checkpoint strong').nth(1).getByText('1,500만 원').waitFor();

      await page.getByRole('button', { name: '자금 관리 닫기' }).click();
      assert.equal(await page.locator('#fund-management').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  test(`게스트 비교 모드 레이아웃, 독립 선택, 동일 대상 안내, 탭 왕복 상태 유지 (${vp.name} ${vp.width}×${vp.height}, 합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    try {
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', (error) => errors.push(error.message));

      await page.goto(origin + '/#sample/saved/funding');
      await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();

      const compareBtn = page.getByRole('button', { name: '비교하기', exact: true });
      await compareBtn.click();
      const closeCompareBtn = page.getByRole('button', { name: '비교 닫기', exact: true });
      assert.equal(await closeCompareBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(
        await page.locator('.keypage-funding-heading p').innerText(),
        '두 호실을 각각 선택해 납부 금액을 비교하세요. · 합성 자료',
      );

      const cards = page.locator('.keypage-funding-card');
      assert.equal(await cards.count(), 2);
      await cards.nth(1).locator('.fund-total h2').getByText('합계 확인 필요').waitFor();

      // 카드 A·B 배지와 라벨 검증
      assert.deepEqual(await page.locator('.funding-slot-badge').allInnerTexts(), ['A', 'B']);
      await page.getByLabel('자금표 A · 호실 선택', { exact: true }).waitFor();
      await page.getByLabel('자금표 B · 호실 선택', { exact: true }).waitFor();

      // 데스크톱 2열 나란히, 모바일 1열 스택 검증
      const layout = await page.evaluate(() => {
        const [a, b] = [...document.querySelectorAll('.keypage-funding-card')].map((el) => el.getBoundingClientRect());
        return { a, b, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(layout.overflow, false);
      if (vp.width >= 1440) {
        assert.ok(layout.b.left >= layout.a.right - 1, '1440px에서는 A·B가 나란히 2열이어야 합니다.');
        assert.ok(Math.abs(layout.a.top - layout.b.top) <= 4);
      } else {
        assert.ok(layout.b.top >= layout.a.bottom - 1, '390px에서는 A·B가 1열로 쌓여야 합니다.');
      }

      await shot(page, `funding-compare-${vp.name}`);
      // 기본 선택은 서로 다르므로 동일 대상 안내가 없다.
      assert.equal(await page.locator('.funding-same-note').count(), 0);

      // 같은 호실 선택 시 안내 표시 + 시나리오 독립 선택 검증
      await page.locator('#fund-room-b').selectOption('101동 101호');
      await cards.nth(1).locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
      assert.equal(
        await page.locator('.funding-same-note').innerText(),
        '두 자금표에 같은 호실을 선택했습니다. 다른 호실을 고르면 금액을 비교할 수 있습니다.',
      );

      await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).click();
      const dayA = cards.nth(0).locator('.fund-day').filter({ has: page.locator('time[datetime="2026-10-20"]') });
      const dayB = cards.nth(1).locator('.fund-day').filter({ has: page.locator('time[datetime="2026-10-20"]') });
      assert.deepEqual(await dayA.locator('.checkpoint strong').allInnerTexts(), ['2,100만 원', '2,100만 원']);
      assert.deepEqual(await dayB.locator('.checkpoint strong').allInnerTexts(), ['2,100만 원', '1,700만 원']);

      // A를 101동 102호로 바꾸면 동일 대상 안내가 사라진다.
      await page.locator('#fund-room').selectOption('101동 102호');
      await cards.nth(0).locator('.fund-total h2').getByText('합계 확인 필요').waitFor();
      assert.equal(await page.locator('.funding-same-note').count(), 0);

      // 비교 열린 채로 다른 탭(가격 비교·출퇴근) 왕복 후에도 A/B 선택과 시나리오 유지
      for (const tabName of ['가격 비교', '출퇴근']) {
        await page.getByRole('link', { name: tabName, exact: true }).click();
        await page.locator('#fund-room').waitFor({ state: 'detached' });
        await page.getByRole('link', { name: '내 자금', exact: true }).click();
        await page.locator('#fund-room-b').waitFor();
        assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
        assert.equal(await page.locator('#fund-room-b').inputValue(), '101동 101호');
        assert.equal(
          await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).getAttribute('aria-pressed'),
          'true',
        );
      }

      await shot(page, `funding-compare-after-tabs-${vp.name}`);
      // 비교 닫기 + 탭 왕복 후 다시 비교하기를 열어도 A/B 선택과 시나리오 유지
      await page.getByRole('button', { name: '비교 닫기', exact: true }).click();
      assert.equal(await cards.count(), 1);
      await page.getByRole('link', { name: '가격 비교', exact: true }).click();
      await page.getByRole('link', { name: '내 자금', exact: true }).click();
      await page.getByRole('button', { name: '비교하기', exact: true }).click();
      assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
      assert.equal(await page.locator('#fund-room-b').inputValue(), '101동 101호');
      assert.equal(
        await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).getAttribute('aria-pressed'),
        'true',
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  test(`가격 구간 공고 문구 및 데스크톱·모바일 가로 스크롤 없음 (${vp.name} ${vp.width}×${vp.height}, 합성 자료)`, async () => {
    const comparison = await loadComparisonFixture();
    const baseRoom = comparison.noticePrice.confirmedRooms[0];
    const bandA = '101동·102동 3호 라인 11~15층';
    const bandB = '101동·102동 3호 라인 16~20층';
    comparison.noticePrice.unit = { kind: 'band' };
    comparison.noticePrice.confirmedRooms = [
      {
        ...baseRoom,
        room: bandA,
        unit: { kind: 'band', buildings: ['101동', '102동'], lines: ['3호'], floors: { from: 11, to: 15 }, households: 5 },
      },
      {
        ...baseRoom,
        room: bandB,
        salePriceWon: '720000000',
        subtotalWon: '730000000',
        unit: { kind: 'band', buildings: ['101동', '102동'], lines: ['3호'], floors: { from: 16, to: 20 }, households: 5 },
      },
    ];
    comparison.noticePrice.heldRooms = [];

    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: comparison });
      return route.continue();
    });
    try {
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', (error) => errors.push(error.message));

      await page.goto(origin + '/#sample/saved/funding');
      await page.getByRole('heading', { name: '가격 구간별 자금표', exact: true }).waitFor();
      assert.equal(
        await page.locator('.keypage-funding-heading p').innerText(),
        '가격 구간을 선택해 납부 금액과 일정을 확인하세요. · 합성 자료',
      );
      assert.equal(await page.locator('.funding-card-head h2').innerText(), '가격 구간 자금표');
      await page.getByLabel('납부 일정을 볼 가격 구간', { exact: true }).waitFor();
      assert.equal(await page.locator('#fund-room').inputValue(), bandA);

      await page.getByRole('button', { name: '비교하기', exact: true }).click();
      assert.equal(
        await page.locator('.keypage-funding-heading p').innerText(),
        '두 가격 구간을 각각 선택해 납부 금액을 비교하세요. · 합성 자료',
      );
      await page.getByLabel('자금표 A · 가격 구간 선택', { exact: true }).waitFor();
      await page.getByLabel('자금표 B · 가격 구간 선택', { exact: true }).waitFor();
      // 카드 제목에 배지와 '가격 구간 자금표'가 함께 표시된다.
      const cardTitles = await page.locator('.funding-card-head h2').evaluateAll((nodes) =>
        nodes.map((node) => node.textContent.replace(/\s+/g, ' ').trim()),
      );
      assert.deepEqual(cardTitles, ['A가격 구간 자금표', 'B가격 구간 자금표']);

      await page.locator('#fund-room-b').selectOption(bandA);
      assert.equal(
        await page.locator('.funding-same-note').innerText(),
        '두 자금표에 같은 가격 구간을 선택했습니다. 다른 가격 구간을 고르면 금액을 비교할 수 있습니다.',
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('선택 가능한 대상이 1개뿐이면 비교하기 버튼을 보이지 않는다 (합성 자료)', async () => {
  const comparison = await loadComparisonFixture();
  comparison.noticePrice.heldRooms = [];
  assert.equal(comparison.noticePrice.confirmedRooms.length, 1);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: comparison });
    return route.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/#sample/saved/funding');
    await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
    assert.equal(await page.locator('[data-fund-compare]').count(), 0);
    await page.getByRole('button', { name: '자금 관리', exact: true }).waitFor();
  } finally {
    await context.close();
  }
});

test('가격 미확인 대상, 일정 미확인(unavailable), 대상 0개 상태 안내를 보존한다 (합성 자료)', async () => {
  // 1) 가격 미확인 호실(101동 102호): 합계 확인 필요 · 확인한 항목 · 판정 보류 · 날짜 미확정 납부
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/#sample/saved/funding');
    await page.locator('#fund-room').selectOption('101동 102호');
    await page.locator('.fund-total h2').getByText('합계 확인 필요').waitFor();
    await page.locator('.fund-total').getByText('확인한 항목 7억 2,000만 원').waitFor();
    await page.locator('.component').nth(1).getByText('미확인').waitFor();
    await page.locator('.component .field-help').waitFor();
    await page.locator('.checkpoint strong').getByText('판정 보류').first().waitFor();
    await page.locator('.checkpoint p').first().waitFor();
    await page.getByRole('heading', { name: '날짜 미확정 납부' }).waitFor();
  } finally {
    await context.close();
  }

  // 2) 대상 0개: 호실 확인이 필요합니다 + 선택박스·비교하기 없음
  const emptyComparison = await loadComparisonFixture();
  emptyComparison.noticePrice.confirmedRooms = [];
  emptyComparison.noticePrice.heldRooms = [];
  const emptyContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await emptyContext.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: emptyComparison });
    return route.continue();
  });
  try {
    const page = await emptyContext.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/#sample/saved/funding');
    await page.getByRole('heading', { name: '호실 확인이 필요합니다' }).waitFor();
    assert.equal(await page.locator('#fund-room').count(), 0);
    assert.equal(await page.locator('[data-fund-compare]').count(), 0);
  } finally {
    await emptyContext.close();
  }

  // 3) scheduleStatus: 'unavailable' (예시에 없는 호실 이름일 때)
  const unavailComparison = await loadComparisonFixture();
  unavailComparison.noticePrice.confirmedRooms = [
    { ...unavailComparison.noticePrice.confirmedRooms[0], room: '201동 999호' },
  ];
  unavailComparison.noticePrice.heldRooms = [];
  const unavailContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await unavailContext.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: unavailComparison });
    return route.continue();
  });
  try {
    const page = await unavailContext.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/#sample/saved/funding');
    await page.getByRole('heading', { name: '납부 일정 확인 필요' }).waitFor();
    await page.getByText('이 수집본에 확인된 납부 일정이 없습니다.', { exact: true }).waitFor();
  } finally {
    await unavailContext.close();
  }
});

test('로그인 실행에서도 비교 선택 유지, 자금 저장 후 두 자금표 재계산, 다른 분석 전환 시 초기화가 동작한다 (합성 자료)', async () => {
  const owner = { id: 'b4000000-0000-4000-8000-000000000001', email: 'funding-ui@example.invalid' };
  const runA = {
    analysisId: 'b4000000-0000-4000-8000-000000000010',
    runId: 'b4000000-0000-4000-8000-000000000011',
    snapshotId: 'b4000000-0000-4000-8000-000000000012',
  };
  const runB = {
    analysisId: 'b4000000-0000-4000-8000-000000000020',
    runId: 'b4000000-0000-4000-8000-000000000021',
    snapshotId: 'b4000000-0000-4000-8000-000000000022',
  };

  const baseComparison = await loadComparisonFixture();
  baseComparison.dataOrigin = 'collected';
  const fundsByAnalysis = {
    [runA.analysisId]: [
      {
        id: 'b4000000-0000-4000-8000-000000000101',
        kind: 'current',
        amountWon: '50000000',
        availableOn: '2026-10-01',
        certainty: 'confirmed',
        updatedAt: '2026-11-10T00:00:00Z',
      },
      {
        id: 'b4000000-0000-4000-8000-000000000102',
        kind: 'additional',
        amountWon: '4000000',
        availableOn: '2026-10-20',
        certainty: 'expected',
        updatedAt: '2026-11-10T00:00:00Z',
      },
    ],
    [runB.analysisId]: [],
  };

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(({ owner, initialFunds }) => {
    const store = structuredClone(initialFunds);
    const session = { user: owner, access_token: owner.id };
    const auth = {
      getSession: async () => ({ data: { session } }),
      signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    };
    const makeTable = (tableName) => ({
      select() {
        const filters = {};
        const builder = {
          eq(col, val) { filters[col] = val; return builder; },
          not() { return builder; },
          gt() { return builder; },
          order() { return builder; },
          limit: async () => ({
            data: tableName === 'funding_entries' ? structuredClone(store[filters.analysis_id] ?? []) : [],
            error: null,
          }),
          maybeSingle: async () => {
            const list = store[filters.analysis_id] ?? [];
            const row = list.find((item) => item.id === filters.id) ?? null;
            return { data: row ? structuredClone(row) : null, error: null };
          },
        };
        return builder;
      },
      insert: async (row) => {
        if (tableName === 'funding_entries') {
          const list = (store[row.analysis_id] ??= []);
          list.push({
            id: 'b4000000-0000-4000-8000-' + String(list.length + 200).padStart(12, '0'),
            kind: row.kind,
            amountWon: String(row.amount_won),
            availableOn: row.available_on,
            certainty: row.certainty,
            updatedAt: '2026-11-11T00:00:00Z',
          });
        }
        return { data: null, error: null };
      },
      update(values) {
        const filters = {};
        const builder = {
          eq(col, val) { filters[col] = val; return builder; },
          select() {
            return {
              maybeSingle: async () => {
                const list = store[filters.analysis_id] ?? [];
                const target = list.find((item) => item.id === filters.id);
                if (!target) return { data: null, error: null };
                target.kind = values.kind;
                target.certainty = values.certainty;
                target.amountWon = String(values.amount_won);
                target.availableOn = values.available_on;
                target.updatedAt = '2026-11-12T00:00:00Z';
                return { data: { id: target.id }, error: null };
              },
            };
          },
        };
        return builder;
      },
    });
    window.__pushFundingToServer = () => structuredClone(store);
    globalThis.supabase = {
      createClient: () => ({
        auth,
        from: (name) => makeTable(name),
        rpc: async (name) => ({ data: name === 'list_recent_analyses' ? [] : null }),
      }),
    };
  }, { owner, initialFunds: fundsByAnalysis });

  const planRequests = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();

    for (const run of [runA, runB]) {
      const base = `/api/v1/analyses/${run.analysisId}/runs/${run.runId}`;
      if (url.pathname === base) {
        return route.fulfill({
          json: { ...run, status: 'finished', input: { kind: 'snapshot' }, submittedAt: '2026-11-30T02:11:00Z' },
        });
      }
      if (url.pathname === `${base}/result`) {
        return route.fulfill({ json: { ...run, result: baseComparison } });
      }
      if (url.pathname === `/api/v1/analyses/${run.analysisId}/funding-plan` && req.method() === 'POST') {
        const body = req.postDataJSON();
        planRequests.push({ analysisId: run.analysisId, room: body.room });
        const plan = calculateFundingPlan({
          analysisId: run.analysisId,
          snapshotId: body.snapshotId,
          modelNo: body.modelNo,
          room: body.room,
          dataOrigin: 'collected',
          scheduleStatus: 'available',
          schedules: syntheticSchedules(body.room),
          funds: fundsByAnalysis[run.analysisId],
        });
        return route.fulfill({ json: plan });
      }
      if (url.pathname === `/api/v1/analyses/${run.analysisId}/commute`) {
        return route.fulfill({
          json: { contractVersion: 'commute/v1', dataOrigin: 'collected', origin: { status: 'unverified' }, routes: [] },
        });
      }
    }
    return route.continue();
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);

    await page.goto(`${origin}/#run/${runA.analysisId}/${runA.runId}/funding`);
    await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
    // 수집 자료 실행에서는 '합성 자료' 꼬리표가 붙지 않는다.
    assert.equal(
      await page.locator('.keypage-funding-heading p').innerText(),
      '호실을 선택해 납부 금액과 일정을 확인하세요.',
    );

    // 비교 열기 -> A/B 호실과 시나리오 독립 선택
    await page.getByRole('button', { name: '비교하기', exact: true }).click();
    const cards = page.locator('.keypage-funding-card');
    await cards.nth(1).locator('.fund-total h2').getByText('합계 확인 필요').waitFor();
    await page.locator('#fund-room').selectOption('101동 102호');
    await page.locator('#fund-room-b').selectOption('101동 101호');
    await cards.nth(1).locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
    await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).click();

    // 자금 관리로 자금 저장 -> 열린 두 자금표 모두 재조회 및 금액 반영
    const beforeSaveCount = planRequests.length;
    await page.getByRole('button', { name: '자금 관리', exact: true }).click();
    await page.getByRole('button', { name: '자금 입력' }).click();
    await page.locator('#fund-amount').fill('2000000');
    await page.locator('#fund-date').fill('2026-10-20');
    // 서버 목에도 동일 자금을 반영해 /funding-plan 재계산과 일치시킨다.
    fundsByAnalysis[runA.analysisId].push({
      id: 'b4000000-0000-4000-8000-000000000202',
      kind: 'additional',
      amountWon: '2000000',
      availableOn: '2026-10-20',
      certainty: 'confirmed',
    });
    await page.getByRole('button', { name: '이 분석에 저장' }).click();
    const dayB = cards.nth(1).locator('.fund-day').filter({ has: page.locator('time[datetime="2026-10-20"]') });
    await dayB.locator('.checkpoint strong').nth(1).getByText('1,500만 원').waitFor();
    const afterSaveRooms = planRequests.slice(beforeSaveCount).map((r) => r.room).sort();
    assert.deepEqual(afterSaveRooms, ['101동 101호', '101동 102호']);

    // 같은 실행 내 다른 탭(가격 비교·출퇴근) 왕복 뒤에도 A/B 선택과 비교 상태 유지
    for (const tabName of ['가격 비교', '출퇴근']) {
      await page.getByRole('link', { name: tabName, exact: true }).click();
      await page.locator('#fund-room').waitFor({ state: 'detached' });
      await page.getByRole('link', { name: '내 자금', exact: true }).click();
      await page.locator('#fund-room-b').waitFor();
      assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
      assert.equal(await page.locator('#fund-room-b').inputValue(), '101동 101호');
      assert.equal(
        await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).getAttribute('aria-pressed'),
        'true',
      );
    }

    // 비교 닫기 + 탭 왕복 후 다시 비교하기를 열어도 A/B 선택과 시나리오 유지
    await page.getByRole('button', { name: '비교 닫기', exact: true }).click();
    assert.equal(await cards.count(), 1);
    await page.getByRole('link', { name: '가격 비교', exact: true }).click();
    await page.getByRole('link', { name: '내 자금', exact: true }).click();
    await page.getByRole('button', { name: '비교하기', exact: true }).click();
    assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
    assert.equal(await page.locator('#fund-room-b').inputValue(), '101동 101호');
    assert.equal(
      await cards.nth(1).getByRole('button', { name: '예상 자금 포함', exact: true }).getAttribute('aria-pressed'),
      'true',
    );

    // 다른 분석으로 이동하면 비교 상태와 선택이 초기화된다.
    await page.goto(`${origin}/#run/${runB.analysisId}/${runB.runId}/funding`);
    await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
    assert.equal(await cards.count(), 1);
    assert.equal(await page.locator('#fund-room').inputValue(), '101동 101호');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await context.close();
  }
});
