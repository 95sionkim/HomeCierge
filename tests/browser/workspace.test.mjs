// 실제 네트워크와 계정 없이 데스크톱·모바일에서 같은 합성 공고를 조작한다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

// 동 필터 칩 중 눌린 값('' = 전체). 칩이 하나뿐이어야 한다.
async function pressedBuilding(prices) {
  const pressed = prices.locator('[data-price-filter][aria-pressed="true"]');
  assert.equal(await pressed.count(), 1);
  return pressed.getAttribute('data-price-filter');
}

let server, browser, origin;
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

test('login becomes available after initial session restoration and keeps the email field open', async () => {
  const context = await browser.newContext();
  let releaseConfig;
  const delayed = new Promise(resolve => { releaseConfig = resolve; });
  await context.route('**/api/v1/client-config', async route => { await delayed; await route.continue(); });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#notices');
    const button = page.locator('.topbar [data-action="auth"]');
    await page.getByText('세션 확인 중', { exact: true }).waitFor();
    assert.ok(await button.isDisabled());
    releaseConfig();
    await button.click();
    await page.locator('#auth-email').fill('synthetic@example.invalid');
    assert.equal(await page.locator('dialog[open] #auth-email').inputValue(), 'synthetic@example.invalid');
  } finally {
    releaseConfig();
    await context.close();
  }
});

for (const width of [1440, 390]) {
  test('custom search and room funding at ' + width + 'px use the exact conditions and payment evidence', async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    try {
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(6500);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/#search');
      const matched = page.getByRole('region', { name: '조건 충족', exact: true });
      await matched.getByText('101동 101호', { exact: true }).waitFor();
      assert.equal(await matched.locator('.money').first().innerText(), '7억 1,000만 원');
      await matched.getByText('공고문 7·8쪽').click();
      await matched.locator('details[open] .evidence-content').getByText('sha256:' + 'a'.repeat(64)).waitFor();
      await matched.getByRole('button', {name:'주택형 선택'}).click();
      assert.equal(await page.getByRole('dialog').getByRole('radio').isChecked(), true);
      await page.keyboard.press('Escape');
      await page.locator('#criteria-budget').fill('709,999,999');
      await page.getByRole('button', {name:'이 조건으로 검색'}).click();
      await matched.getByText('현재 자료로 조건을 충족한다고 확정한 공고가 없습니다.').waitFor();
      await page.getByRole('button', {name:'합성시 가람구 제외'}).click();
      await page.locator('#criteria-region').fill('99998');
      await page.getByRole('button', {name:'이 조건으로 검색'}).click();
      await page.getByText('수집 범위에서 조건을 충족한 공고는 0건입니다.').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.goto(origin + '/#sample/saved');
      await page.getByRole('link', {name:'내 자금', exact:true}).click();
      await page.locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
      await page.getByRole('button', {name:'예상 자금 포함'}).click();
      const day = page.locator('.fund-day').filter({has:page.locator('time[datetime="2026-10-20"]')});
      assert.deepEqual(await day.locator('.checkpoint strong').allInnerTexts(), ['2,100만 원','1,700만 원']);
      await page.getByRole('button', {name:'자금 관리', exact:true}).click();
      await page.getByRole('button', {name:'자금 입력'}).click();
      await page.locator('#fund-amount').fill('1000000');
      await page.locator('#fund-date').fill('2026-10-20');
      await page.getByRole('button', {name:'예시에 적용'}).click();
      await day.locator('.checkpoint strong').getByText('1,600만 원').waitFor();
      await page.locator('#fund-room').selectOption('101동 102호');
      await page.getByRole('heading', {name:'날짜 미확정 납부'}).waitFor();
      assert.equal(await page.locator('.fund-total h2').innerText(), '합계 확인 필요');
      await page.getByLabel('분양대금 근거 · 공고문 7쪽', {exact:true}).click();
      await page.locator('.component details[open] .evidence-content').getByText('synthetic-v1').waitFor();
      const balance = page.locator('.fund-entry').filter({hasText:'보유 잔액'});
      await balance.getByRole('button').click();
      await page.getByLabel('자금 확실성').selectOption('expected');
      await page.getByRole('button', {name:'예시에 적용'}).click();
      await balance.getByText('예상 보유 잔액').waitFor();
      await balance.getByRole('button').click();
      assert.equal(await page.getByLabel('자금 확실성').inputValue(), 'expected');
      await page.getByRole('button', {name:'자금 관리 닫기'}).click();
      await page.getByRole('button', {name:'비교하기', exact:true}).click();
      await page.locator('#fund-room-b').selectOption('101동 101호');
      await page.locator('.keypage-funding-card').last().locator('.fund-total h2').getByText('7억 1,000만 원').waitFor();
      assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
      await page.getByRole('button', {name:'비교 닫기', exact:true}).click();
      await page.getByRole('link', {name:'가격 비교', exact:true}).click();
      await page.getByRole('link', {name:'내 자금', exact:true}).click();
      await page.getByRole('button', {name:'비교하기', exact:true}).click();
      assert.equal(await page.locator('#fund-room-b').inputValue(), '101동 101호');
      assert.equal(await page.locator('#fund-room').inputValue(), '101동 102호');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

for (const [width, pageSize] of [[1920, 5], [390, 3]]) {
  test(`notice prices filter and page real catalog rows at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const sample = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url)));
    const room = sample.noticePrice.confirmedRooms[0];
    sample.noticePrice.confirmedRooms = Array.from({ length: 8 }, (_, index) => {
      const buildings = index === 0 ? ['101', '102'] : [index < 4 ? '101' : '102'];
      const sale = BigInt(room.salePriceWon) + 1000n * BigInt(index);
      return {
        ...room,
        room: `${buildings.join('동·')}동 ${index + 1}호 라인 11~15층`,
        salePriceWon: String(sale),
        subtotalWon: String(sale + BigInt(room.requiredOptionsWon)),
        unit: { kind: 'band', buildings, lines: [String(index + 1)], floors: { from: 11, to: 15 }, households: 5 },
      };
    });
    sample.noticePrice.unit = { kind: 'band' };
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      return url.pathname.endsWith('/comparison-example.json') ? route.fulfill({ json: sample }) : route.continue();
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(origin + '/#sample/saved');
      const panel = page.getByRole('region', { name: '공고 가격 구간 가격' });
      await panel.locator('[data-price-page-status]').getByText(`1–${pageSize} / 8개`, { exact: true }).waitFor();
      assert.equal(await panel.locator('[data-price-row]:visible').count(), pageSize);
      await panel.locator('[data-price-expand]:visible').first().click();
      await panel.locator('[data-price-expand]:visible').nth(1).click();
      assert.equal(await panel.locator('.notice-price-detail:visible').count(), 1);
      await panel.getByRole('button', { name: '다음', exact: true }).click();
      await panel.locator('[data-price-page-status]').getByText(`${pageSize + 1}–${Math.min(8, pageSize * 2)} / 8개`, { exact: true }).waitFor();
      assert.equal(await panel.locator('.notice-price-detail:visible').count(), 0);
      await panel.locator('[data-price-filter="102"]').click();
      await panel.locator('[data-price-summary]').getByText(/가격이 확인된 대상 5개/).waitFor();
      assert.match(await panel.locator('[data-price-row]:visible').first().innerText(), /101동·102동/);
      await panel.locator('[data-price-sort]').click();
      assert.match(await panel.locator('[data-price-row]:visible').first().innerText(), /102동 8호/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 390]) {
  test('the ' + width + 'px screen keeps split dates, selection and guest results consistent', async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.name));
      await page.goto(origin + '/#notices');
      const first = page.locator('button.notice-card').filter({ hasText: '합성 가람 아파트' });
      await first.waitFor();
      assert.equal(await page.locator('button.notice-card').count(), 3);
      assert.ok((await first.locator('.card-identity').innerText()).includes('공고일 2026.10.30'));
      assert.ok((await first.locator('.card-identity').innerText()).includes('9900000101'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole('button', { name: '달력 보기' }).click();
      await page.locator('.big-calendar [data-date="2026-11-22"]').click();
      await first.waitFor();
      // 20일과 24일에만 접수하는 공고는 22일 공고에 들지 않는다.
      assert.equal(await page.locator('button.notice-card').count(), 1);
      await first.click();
      const dialog = page.getByRole('dialog');
      const start = dialog.locator('[data-action="start"]');
      assert.equal(await start.isDisabled(), true);
      await dialog.getByRole('radio').first().check();
      await start.click();
      await page.locator('[data-result-status]').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.goto(origin + '/#notices');
      await page.locator('[data-action="auth"]:visible').first().click();
      assert.equal(await page.locator('#auth-password').getAttribute('type'), 'password');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('more cards remain searchable and provisional prices stay distinct from confirmed empty scopes', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const fixture = async (name) =>
    JSON.parse(
      await readFile(new URL('../../public/app/assets/' + name + '-example.json', import.meta.url), 'utf8'),
    );
  const directory = await fixture('directory'),
    comparison = await fixture('comparison');
  directory.notices = Array.from({ length: 15 }, (_, index) => ({
    ...directory.notices[0],
    noticeNo: String(9900000042 + index),
    title: '합성 공고 ' + (index + 1),
  }));
  directory.counts = { ...directory.counts, listed: 15, open: 15, upcoming: 0, unknown: 0 };
  directory.page.returned = directory.notices.length;
  comparison.comparables = [comparison.comparables[0]];
  comparison.completeness = 'partial';
  comparison.comparables[0].tradeStats.sale.status = 'provisional';
  comparison.tradeKinds.occupancy_right = {
    conclusion: 'normal_zero',
    collectionStatus: 'complete',
    unresolvedRows: 0,
  };
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/directory-example.json') return route.fulfill({ json: directory });
    if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: comparison });
    return route.continue();
  });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#notices');
    await page.locator('[data-action="more-notices"]').click();
    assert.equal(await page.locator('.notice-card').count(), 15);
    await page.locator('#notice-search').fill('합성 공고 15');
    assert.equal(await page.locator('.notice-card').count(), 1);
    await page.goto(origin + '/#sample/saved');
    const table = page.getByRole('region', { name: '아파트 매매 단지별 통계' });
    const sale = table.getByRole('row').filter({ hasText: '합성 비교 A' });
    await sale.getByText('잠정', { exact: true }).waitFor();
    assert.equal(await sale.getByRole('cell', { name: '51,500', exact: true }).count(), 3);
    await page.getByRole('button', { name: '입주권', exact: true }).click();
    const rights = page.getByRole('region', { name: '입주권 단지별 통계' });
    await rights.getByRole('row').filter({ hasText: '합성 비교 A' }).getByText('미확인', { exact: true }).waitFor();
    assert.equal(await page.locator('.market-chart').count(), 0);
    await page.getByText('입주권 · 해당 범위 0건', { exact: true }).waitFor();
  } finally {
    await context.close();
  }
});

const retryRun = {
  analysisId: 'b3000000-0000-4000-8000-000000000001',
  runId: 'b3000000-0000-4000-8000-000000000002',
  snapshotId: 'b3000000-0000-4000-8000-000000000003',
};
const retryOwner = { id: 'b3000000-0000-4000-8000-000000000004', email: 'run-read@example.invalid' };
const retryOtherOwner = { id: 'b3000000-0000-4000-8000-000000000005', email: 'other-read@example.invalid' };
const retryRunHash = `#run/${retryRun.analysisId}/${retryRun.runId}`;
const retryRunPath = `/api/v1/analyses/${retryRun.analysisId}/runs/${retryRun.runId}`;
const temporaryReadError = { status: 503, json: { error: 'backend_unavailable' } };

function retryRunState(status) {
  return { json: { ...retryRun, status, snapshotId: status === 'finished' ? retryRun.snapshotId : null,
    input: { kind: 'snapshot' }, submittedAt: '2026-11-30T02:11:00Z' } };
}

async function installRunReadFixture(context, onRead, recent = []) {
  await context.addInitScript(({ owner, recent }) => {
    let session = { user: owner, access_token: owner.id };
    let listener;
    window.__switchRunReader = user => {
      session = user ? { user, access_token: user.id } : null;
      listener(user ? 'SIGNED_IN' : 'SIGNED_OUT', session);
    };
    const auth = {
      getSession: async () => ({ data: { session } }),
      signOut: async () => {
        session = null;
        listener?.('SIGNED_OUT', null);
        return { error: null };
      },
      onAuthStateChange: cb => {
        listener = cb;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    };
    const history = {
      select() { return this; }, eq() { return this; }, not() { return this; }, order() { return this; },
      limit: async () => ({ data: [] }),
    };
    window.__setFixtureRunHistory = next => { recent = next; };
    globalThis.supabase = { createClient: () => ({
      auth, from: () => history,
      rpc: async name => ({ data: name === 'list_recent_analyses' ? recent : null }),
    }) };
  }, { owner: retryOwner, recent });
  const requests = [], mutations = [];
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/v1/') && req.method() !== 'GET')
      mutations.push([url.pathname, req.method()]);
    const part = url.pathname === retryRunPath ? 'status' : url.pathname === retryRunPath + '/result' ? 'result' : null;
    if (!part) return route.continue();
    const owner = req.headers().authorization?.replace('Bearer ', '');
    const entries = requests.filter(item => item.part === part && item.owner === owner);
    const entry = { method: req.method(), part, owner, attempt: entries.length + 1 };
    requests.push(entry);
    const response = await onRead(entry);
    await route.fulfill(response).catch(() => {});
  });
  return { requests, mutations };
}

async function retryComparison() {
  const result = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url)));
  return { json: { ...retryRun, result } };
}

async function comparisonWithPriceRows(specs = null) {
  const response = await retryComparison();
  const price = response.json.result.noticePrice;
  const base = price.confirmedRooms[0];
  const entries = specs ?? Array.from({ length: 9 }, (_, index) => ({
    building: index === 8 ? '102' : '101',
    room: `${index === 8 ? '102' : '101'}동 ${201 + index}호`,
    extra: BigInt(index) * 1000000n,
  }));
  price.confirmedRooms = entries.map((entry, index) => {
    const extra = entry.extra ?? BigInt(index) * 1000000n;
    const buildings = entry.buildings ?? (entry.building ? [entry.building] : undefined);
    return {
      ...base,
      room: entry.room,
      salePriceWon: String(BigInt(base.salePriceWon) + extra),
      subtotalWon: String(BigInt(base.subtotalWon) + extra),
      ...(buildings ? { unit: { kind: 'room', buildings } } : {}),
    };
  });
  const totals = price.confirmedRooms.map(room => BigInt(room.subtotalWon));
  price.minWon = String(totals.reduce((min, value) => (value < min ? value : min), totals[0]));
  price.maxWon = String(totals.reduce((max, value) => (value > max ? value : max), totals[0]));
  return response;
}

// 같은 화면의 재렌더 경로를 그대로 재현해 새 공고 가격표(합성 자료)가 이전 조작 상태를 받아 보정하는지 확인한다.
async function remountNoticePrices(page, comparisonResult, previousViewMode = 'current') {
  return page.evaluate(async ({ comparisonResult, previousViewMode }) => {
    const { comparisonView } = await import('/app/result-view.js');
    const current = document.querySelector('hc-notice-prices');
    const captured = current?.getViewState?.() ?? null;
    const viewMap = {
      current: captured,
      undefinedBuilding: { ...captured, building: undefined },
      negativePage: { ...captured, page: -2, building: '' },
      nanPage: { ...captured, page: Number.NaN, building: '' },
      floatPage: { ...captured, page: 1.5, building: '' },
      infinityPage: { ...captured, page: Number.POSITIVE_INFINITY, building: '' },
      desktopPageTwo: { page: 1, descending: false, size: 5, building: '', expandedRoom: null },
      mobilePageThree: { page: 2, descending: false, size: 3, building: '', expandedRoom: null },
    };
    const nextView = typeof previousViewMode === 'string' ? viewMap[previousViewMode] : previousViewMode;
    const template = document.createElement('template');
    template.innerHTML = comparisonView(comparisonResult, null, 'sale', null, '', null);
    const nextPrices = template.content.querySelector('hc-notice-prices');
    if (nextPrices && nextView !== null) nextPrices.initialView = nextView;
    current.replaceWith(nextPrices);
    return nextPrices.getViewState();
  }, { comparisonResult, previousViewMode });
}

for (const [width, size] of [[1920, 5], [390, 3]]) {
  test(`a run keeps the chosen price rows when delayed evidence and other reads arrive at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const comparison = await comparisonWithPriceRows();
    const rooms = comparison.json.result.noticePrice.confirmedRooms;
    const evidence = Promise.withResolvers(), supplement = Promise.withResolvers(), conversation = Promise.withResolvers();
    try {
      await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : comparison);
      await context.route('**' + retryRunPath + '/evidence', async route => {
        await evidence.promise;
        await route.fulfill({ json: { ...retryRun, contractVersion: 'comparison-evidence-detail/v1',
          priceBreakdowns: rooms.map(room => ({ room: room.room, salePrice: { won: room.salePriceWon, items: [] } })) } });
      });
      await context.route('**' + retryRunPath + '/conversation', async route => {
        await conversation.promise;
        await route.fulfill({ json: { ...retryRun, contractVersion: 'analysis-conversation/v1',
          turns: [], previousRunId: null, hasEarlier: false } });
      });
      await context.route('**' + retryRunPath + '/upload-supplement', async route => {
        await supplement.promise;
        await route.fulfill(temporaryReadError);
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      await page.goto(origin + '/' + retryRunHash);
      const prices = page.locator('hc-notice-prices');
      const sort = prices.getByRole('button', { name: '합계 정렬' });
      await prices.locator('[data-price-page-status]').getByText(`1–${size} / 9개`).waitFor();
      await prices.locator('[data-price-filter="101"]').click();
      await sort.click();
      await prices.getByRole('button', { name: '다음' }).click();
      const row = prices.locator('[data-price-row]:visible').first();
      await row.getByRole('button', { name: '구성' }).click();
      const expectedRoom = rooms[7 - size].room;
      const assertChoices = async () => {
        assert.equal(await sort.innerText(), '합계 높은 순');
        assert.equal(await pressedBuilding(prices), '101');
        assert.equal(await prices.locator('[data-price-page-status]').innerText(), `${size + 1}–${Math.min(8, size * 2)} / 8개`);
        assert.equal(await row.getByRole('rowheader').innerText(), expectedRoom);
        assert.equal(await row.getByRole('button').getAttribute('aria-expanded'), 'true');
        assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);
      };
      await assertChoices();
      await prices.getByText('세부 구성 자료를 확인하지 못했습니다.').filter({ visible: true }).waitFor();
      conversation.resolve();
      supplement.resolve();
      await page.getByRole('heading', { name: '공고 PDF 보완 상태를 불러오지 못했습니다' }).waitFor();
      await page.locator('#conversation-thread .conv-example').first().waitFor({ state: 'attached' });
      await assertChoices();
      evidence.resolve();
      await prices.locator('.notice-price-components').first().waitFor({ state: 'attached' });
      await assertChoices();
      await prices.locator('.notice-price-detail:visible').getByRole('heading', { name: '분양가 구성' }).waitFor();
      // 같은 탭의 재렌더(실거래 종류 전환)에서도 선택이 유지된다.
      await page.getByRole('button', { name: '분양권', exact: true }).click();
      await assertChoices();
      await page.getByRole('button', { name: '아파트 매매', exact: true }).click();
      await assertChoices();
      if (width === 1920) {
        await page.locator('[data-action="toggle-rail"]').click();
        await assertChoices();
      }
    } finally {
      evidence.resolve(); conversation.resolve(); supplement.resolve();
      await context.close();
    }
  });
}

test('price choices reset when leaving the comparison tab, run, analysis or account and obey read restrictions', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const comparison = await comparisonWithPriceRows();
  const denied = { status: 403, json: { error: 'comparison_source_restricted' } };
  const unavailable = { status: 409, json: { error: 'comparison_not_available' } };
  let readOverride = null;
  try {
    await installRunReadFixture(context, ({ part, owner }) => {
      if (part === 'status') return retryRunState('finished');
      if (owner !== retryOwner.id) return denied;
      return readOverride ?? comparison;
    });
    const otherRun = { ...retryRun, runId: 'b3000000-0000-4000-8000-000000000010' };
    const otherAnalysis = { ...otherRun, analysisId: 'b3000000-0000-4000-8000-000000000011',
      runId: 'b3000000-0000-4000-8000-000000000012' };
    for (const target of [otherRun, otherAnalysis]) {
      const path = '/api/v1/analyses/' + target.analysisId + '/runs/' + target.runId;
      await context.route('**' + path, route => route.fulfill({ json: { ...retryRunState('finished').json, ...target } }));
      await context.route('**' + path + '/result', route => route.fulfill({ json: { ...comparison.json, ...target } }));
    }
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    const sort = prices.getByRole('button', { name: '합계 정렬' });
    const choose = async () => {
      await prices.locator('[data-price-filter="101"]').click();
      await sort.click();
      await prices.getByRole('button', { name: '다음' }).click();
      await prices.locator('[data-price-expand]:visible').first().click();
    };
    const expectDefaults = async () => {
      await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
      assert.equal(await sort.innerText(), '합계 낮은 순');
      assert.equal(await pressedBuilding(prices), '');
      assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
    };
    // 다른 검토 탭(내 자금·출퇴근·보고서)을 다녀오면 가격표 선택이 초기화된다.
    for (const tabName of ['내 자금', '출퇴근', '보고서']) {
      await choose();
      await page.getByRole('link', { name: tabName, exact: true }).click();
      await prices.waitFor({ state: 'detached' });
      await page.getByRole('link', { name: '가격 비교', exact: true }).click();
      await expectDefaults();
    }
    // 다른 실행·다른 분석·같은 실행 재진입 시에도 이전 표 상태가 남지 않는다.
    for (const target of [otherRun, otherAnalysis, retryRun]) {
      await choose();
      await page.goto(origin + '/#run/' + target.analysisId + '/' + target.runId);
      await expectDefaults();
    }
    // 권한 제한(403 comparison_source_restricted) 후 다시 조회로 복구 시 초기화된다.
    await choose();
    readOverride = denied;
    await page.goto(origin + '/#analyses');
    await page.goto(origin + '/' + retryRunHash);
    await page.getByText('이 결과에 사용된 출처의 표시 권한을 확인 중입니다.', { exact: true }).waitFor();
    assert.equal(await prices.count(), 0);
    readOverride = null;
    await page.getByRole('button', { name: '다시 조회', exact: true }).click();
    await expectDefaults();
    // 결과 조회 오류 후 다시 조회로 복구할 때도 초기화된다.
    await choose();
    readOverride = unavailable;
    await page.goto(origin + '/#analyses');
    await page.goto(origin + '/' + retryRunHash);
    await page.getByRole('heading', { name: '분석을 불러오지 못했습니다.' }).waitFor();
    assert.equal(await prices.count(), 0);
    readOverride = null;
    await page.getByRole('button', { name: '다시 조회', exact: true }).click();
    await expectDefaults();
    // 계정 전환(epoch 변경) 시 권한 제한을 따르고 재진입 시 초기화된다.
    await choose();
    await page.evaluate(user => window.__switchRunReader(user), retryOtherOwner);
    await page.waitForURL(url => url.hash === '#home');
    await page.goto(origin + '/' + retryRunHash);
    await page.getByText('이 결과에 사용된 출처의 표시 권한을 확인 중입니다.', { exact: true }).waitFor();
    assert.equal(await prices.count(), 0);
    await page.evaluate(user => window.__switchRunReader(user), retryOwner);
    await page.waitForURL(url => url.hash === '#home');
    await page.goto(origin + '/' + retryRunHash);
    await expectDefaults();
    // 로그아웃 후 다시 로그인하여 같은 실행에 들어가도 초기화된다.
    await choose();
    await page.locator('.topbar [data-action="account"]').click();
    await page.getByRole('dialog').getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.waitForURL(url => url.hash === '#home');
    await page.evaluate(user => window.__switchRunReader(user), retryOwner);
    await page.goto(origin + '/' + retryRunHash);
    await expectDefaults();
    // 화면 숨김(세션 중단) 후 복구될 때도 이전 표 상태가 남지 않는다.
    await choose();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('heading', { name: '세션을 확인하고 있습니다.' }).waitFor();
    assert.equal(await prices.count(), 0);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expectDefaults();
  } finally {
    await context.close();
  }
});

test('게스트 예시 화면에서도 같은 화면 재렌더는 표 선택을 유지하고 탭·예시 전환 시 초기화한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const sample = (await comparisonWithPriceRows()).json.result;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return url.pathname === '/app/assets/comparison-example.json' ? route.fulfill({ json: sample }) : route.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/#sample/saved');
    const prices = page.locator('hc-notice-prices');
    const sort = prices.getByRole('button', { name: '합계 정렬' });
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
    await prices.locator('[data-price-filter="101"]').click();
    await sort.click();
    await prices.getByRole('button', { name: '다음' }).click();
    await prices.locator('[data-price-expand]:visible').first().click();
    // 같은 예시 화면을 다시 그려도(메뉴 접기·실거래 종류 전환) 선택이 유지된다.
    await page.locator('[data-action="toggle-rail"]').click();
    await page.getByRole('button', { name: '분양권', exact: true }).click();
    assert.equal(await pressedBuilding(prices), '101');
    assert.equal(await sort.innerText(), '합계 높은 순');
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '6–8 / 8개');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);
    // 다른 탭(내 자금)을 다녀오면 초기화된다.
    await page.getByRole('link', { name: '내 자금', exact: true }).click();
    await prices.waitFor({ state: 'detached' });
    await page.getByRole('link', { name: '가격 비교', exact: true }).click();
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
    assert.equal(await pressedBuilding(prices), '');
    assert.equal(await sort.innerText(), '합계 낮은 순');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
    // 다른 합성 예시(#sample/expanded)로 이동했다가 돌아와도 초기화된다.
    await prices.locator('[data-price-filter="101"]').click();
    await sort.click();
    await page.getByRole('link', { name: '구 자동 확대', exact: true }).click();
    await page.getByRole('link', { name: '같은 동 비교', exact: true }).click();
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
    assert.equal(await pressedBuilding(prices), '');
    assert.equal(await sort.innerText(), '합계 낮은 순');
  } finally {
    await context.close();
  }
});

test('새 응답에서 이전 동 필터가 사라지거나 비어 있으면 전체로 복원하고 페이지·펼침을 일관되게 보정한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const initialSpecs = [
    ...Array.from({ length: 6 }, (_, i) => ({ building: '102', room: `102동 ${301 + i}호`, extra: BigInt(i) * 1000000n })),
    ...Array.from({ length: 4 }, (_, i) => ({ building: '101', room: `101동 ${201 + i}호`, extra: BigInt(6 + i) * 1000000n })),
  ];
  const initialComparison = await comparisonWithPriceRows(initialSpecs);
  const without102 = (await comparisonWithPriceRows([
    ...Array.from({ length: 4 }, (_, i) => ({ building: '101', room: `101동 ${201 + i}호`, extra: BigInt(i) * 1000000n })),
    ...Array.from({ length: 4 }, (_, i) => ({ building: '103', room: `103동 ${401 + i}호`, extra: BigInt(4 + i) * 1000000n })),
  ])).json.result;
  const singleBuilding = (await comparisonWithPriceRows(
    Array.from({ length: 7 }, (_, i) => ({ building: '101', room: `101동 ${501 + i}호`, extra: BigInt(i) * 1000000n })),
  )).json.result;
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : initialComparison);
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    const filter = prices.locator('[data-price-filter]');
    const sort = prices.getByRole('button', { name: '합계 정렬' });
    await prices.locator('[data-price-page-status]').getByText('1–5 / 10개').waitFor();
    await prices.locator('[data-price-filter="102"]').click();
    await sort.click();
    await prices.getByRole('button', { name: '다음' }).click();
    await prices.locator('[data-price-expand]:visible').first().click();
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '6–6 / 6개');

    // 1) 선택했던 102동이 새 응답에서 사라지면 전체 칩("")이 눌린 상태로 복원되고 page = 0, 펼침 해제.
    const nextState = await remountNoticePrices(page, without102);
    assert.equal(nextState.building, '');
    assert.equal(nextState.page, 0);
    assert.equal(nextState.descending, true);
    assert.equal(nextState.expandedRoom, null);
    assert.equal(await pressedBuilding(prices), '');
    assert.equal(await sort.innerText(), '합계 높은 순');
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '1–5 / 8개');
    assert.match(await prices.locator('[data-price-summary]').innerText(), /^가격이 확인된 대상 8개/);
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
    assert.equal(await prices.locator('[data-price-row]:visible').first().getByRole('rowheader').innerText(), '103동 404호');

    // 2) previousView.building이 undefined여도 눌린 칩이 없는 상태가 되지 않는다.
    const undefState = await remountNoticePrices(page, without102, 'undefinedBuilding');
    assert.equal(undefState.building, '');
    assert.equal(await pressedBuilding(prices), '');
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '1–5 / 8개');

    // 3) 동 필터를 고른 상태에서 새 응답에 1개 동만 남아 동 필터 칩이 사라져도 1페이지로 안전하게 복원된다.
    await prices.locator('[data-price-filter="103"]').click();
    const singleState = await remountNoticePrices(page, singleBuilding, {
      page: 1, descending: false, size: 5, building: '103', expandedRoom: '103동 404호',
    });
    assert.equal(singleState.building, '');
    assert.equal(singleState.page, 0);
    assert.equal(singleState.expandedRoom, null);
    assert.equal(await filter.count(), 0);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '1–5 / 7개');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
  } finally {
    await context.close();
  }
});

test('새 응답에서 행 수가 줄어 이전 페이지가 범위를 넘거나 비정상 값이 와도 마지막 유효 페이지로 보정한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const makeRooms = count => Array.from({ length: count }, (_, i) => ({
    building: i % 2 === 0 ? '101' : '102',
    room: `${i % 2 === 0 ? '101' : '102'}동 ${201 + i}호`,
    extra: BigInt(i) * 1000000n,
  }));
  const initialComparison = await comparisonWithPriceRows(makeRooms(12));
  const sevenRows = (await comparisonWithPriceRows(makeRooms(7))).json.result;
  const twoRows = (await comparisonWithPriceRows(makeRooms(2))).json.result;
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : initialComparison);
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    await prices.locator('[data-price-page-status]').getByText('1–5 / 12개').waitFor();
    await prices.getByRole('button', { name: '다음' }).click();
    await prices.getByRole('button', { name: '다음' }).click();
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '11–12 / 12개');

    // 12개(3페이지, page = 2) -> 7개(2페이지)로 줄면 마지막 유효 페이지(page = 1, 6–7 / 7개)로 보정.
    const clampedSeven = await remountNoticePrices(page, sevenRows);
    assert.equal(clampedSeven.page, 1);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '6–7 / 7개');
    assert.equal(await prices.locator('[data-price-row]:visible').count(), 2);
    assert.equal(await prices.getByRole('button', { name: '이전' }).isDisabled(), false);
    assert.equal(await prices.getByRole('button', { name: '다음' }).isDisabled(), true);

    // 2개(1페이지)로 줄면 page = 0, 페이지네이션 숨김.
    const clampedTwo = await remountNoticePrices(page, twoRows);
    assert.equal(clampedTwo.page, 0);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '1–2 / 2개');
    assert.equal(await prices.locator('[data-price-pagination]').isHidden(), true);

    // 음수·NaN·비정수·Infinity 같은 비정상 page 값도 모두 0페이지로 방어한다.
    for (const mode of ['negativePage', 'nanPage', 'floatPage', 'infinityPage']) {
      const recovered = await remountNoticePrices(page, initialComparison.json.result, mode);
      assert.equal(recovered.page, 0, mode);
      assert.equal(await prices.locator('[data-price-page-status]').innerText(), '1–5 / 12개', mode);
    }
  } finally {
    await context.close();
  }
});

test('새 응답에서 행 순서가 바뀌거나 펼친 호실이 사라져도 호실명 기준으로 정확히 펼침을 유지하거나 닫는다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const initialComparison = await comparisonWithPriceRows();
  const baseRooms = initialComparison.json.result.noticePrice.confirmedRooms;
  // 1) 순서 변경: 기존 6번 인덱스(101동 207호)를 1번 인덱스로 옮기고, 6번 인덱스 자리에 다른 호실(101동 208호)을 둔다.
  const reorderedSpecs = [
    baseRooms[0], baseRooms[6], baseRooms[2], baseRooms[3], baseRooms[4],
    baseRooms[5], baseRooms[7], baseRooms[1], baseRooms[8],
  ].map(entry => ({
    building: entry.room.startsWith('102') ? '102' : '101',
    room: entry.room,
    extra: BigInt(entry.subtotalWon) - BigInt(baseRooms[0].subtotalWon),
  }));
  const reorderedResult = (await comparisonWithPriceRows(reorderedSpecs)).json.result;
  // 2) 삭제: 101동 207호를 제거하고 같은 6번 인덱스·같은 금액대에 새 호실(101동 299호)을 넣는다.
  const removedSpecs = baseRooms.map(entry => ({
    building: entry.room.startsWith('102') ? '102' : '101',
    room: entry.room === '101동 207호' ? '101동 299호' : entry.room,
    extra: BigInt(entry.subtotalWon) - BigInt(baseRooms[0].subtotalWon),
  }));
  const removedResult = (await comparisonWithPriceRows(removedSpecs)).json.result;
  // 3) 범위 이탈: 101동 207호가 최저가가 되어 1페이지로 밀려나면 2페이지에서는 닫힌다.
  const movedOffPageSpecs = baseRooms.map(entry => ({
    building: entry.room.startsWith('102') ? '102' : '101',
    room: entry.room,
    extra: entry.room === '101동 207호' ? -1000000n : BigInt(entry.subtotalWon) - BigInt(baseRooms[0].subtotalWon),
  }));
  const movedOffPageResult = (await comparisonWithPriceRows(movedOffPageSpecs)).json.result;
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : initialComparison);
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
    await prices.getByRole('button', { name: '다음' }).click();
    const targetRow = prices.locator('[data-price-row][data-room-key="101동 207호"]');
    await targetRow.getByRole('button', { name: '구성' }).click();
    assert.equal(await targetRow.getByRole('button').getAttribute('aria-expanded'), 'true');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);

    // 순서가 뒤바뀌어 detailId 인덱스가 달라져도 정확히 101동 207호만 펼쳐진다.
    const reorderedState = await remountNoticePrices(page, reorderedResult);
    assert.equal(reorderedState.expandedRoom, '101동 207호');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);
    assert.equal(await prices.locator('[data-price-row][data-room-key="101동 207호"] [data-price-expand]').getAttribute('aria-expanded'), 'true');
    assert.equal(await prices.locator('[data-price-row][data-room-key="101동 208호"] [data-price-expand]').getAttribute('aria-expanded'), 'false');

    // 펼친 호실이 사라지고 다른 호실이 같은 인덱스에 들어오면 아무 행도 펼쳐지지 않는다.
    const removedState = await remountNoticePrices(page, removedResult);
    assert.equal(removedState.expandedRoom, null);
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
    assert.equal(await prices.locator('[data-price-expand][aria-expanded="true"]').count(), 0);

    // 101동 207호가 새 데이터에 남아 있지만 현재 2페이지 범위 밖(1페이지)으로 이동하면 닫힌다.
    await remountNoticePrices(page, initialComparison.json.result, {
      page: 1, descending: false, size: 5, building: '', expandedRoom: '101동 207호',
    });
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);
    const offPageState = await remountNoticePrices(page, movedOffPageResult);
    assert.equal(offPageState.expandedRoom, null);
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 0);
    assert.equal(await prices.locator('[data-price-expand][aria-expanded="true"]').count(), 0);
  } finally {
    await context.close();
  }
});

test('데스크톱과 모바일 폭 전환 시 첫 행 기준으로 페이지를 보정하고 숨김(width=0)과 마운트 폭 불일치를 방어한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const comparison = await comparisonWithPriceRows();
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : comparison);
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();

    // 데스크톱(5개) 2페이지(6–9 / 9개, 첫 행 인덱스 5 = 101동 206호)에서 첫 행 펼침.
    await prices.getByRole('button', { name: '다음' }).click();
    await prices.locator('[data-price-page-status]').getByText('6–9 / 9개').waitFor();
    await prices.locator('[data-price-row][data-room-key="101동 206호"] [data-price-expand]').click();
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);

    // 컨테이너가 display: none(width = 0)이 되어도 모바일(size = 3)로 잘못 전환되지 않는다.
    const hiddenState = await page.evaluate(async () => {
      const panel = document.querySelector('.price-panel');
      panel.style.display = 'none';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stateWhileHidden = document.querySelector('hc-notice-prices').getViewState();
      panel.style.display = '';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { stateWhileHidden, stateAfterShow: document.querySelector('hc-notice-prices').getViewState() };
    });
    assert.equal(hiddenState.stateWhileHidden.size, 5);
    assert.equal(hiddenState.stateWhileHidden.page, 1);
    assert.equal(hiddenState.stateAfterShow.size, 5);
    assert.equal(hiddenState.stateAfterShow.page, 1);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '6–9 / 9개');

    // 데스크톱(1920px, size 5, page 1 -> 인덱스 5) -> 모바일(390px, size 3): floor(5 / 3) = 1 -> 4–6 / 9개, 101동 206호 펼침 유지.
    await page.setViewportSize({ width: 390, height: 900 });
    await prices.locator('[data-price-page-status]').getByText('4–6 / 9개').waitFor();
    assert.equal(await prices.locator('[data-price-row][data-room-key="101동 206호"] [data-price-expand]').getAttribute('aria-expanded'), 'true');
    assert.equal(await prices.locator('.notice-price-detail:visible').count(), 1);

    // 모바일 3페이지(7–9 / 9개, 인덱스 6) -> 데스크톱(1920px, size 5): floor(6 / 5) = 1 -> 6–9 / 9개.
    await prices.getByRole('button', { name: '다음' }).click();
    await prices.locator('[data-price-page-status]').getByText('7–9 / 9개').waitFor();
    await page.setViewportSize({ width: 1920, height: 900 });
    await prices.locator('[data-price-page-status]').getByText('6–9 / 9개').waitFor();

    // 모바일 2페이지(4–6 / 9개, 인덱스 3) -> 데스크톱(1920px, size 5): floor(3 / 5) = 0 -> 1–5 / 9개.
    await page.setViewportSize({ width: 390, height: 900 });
    await prices.locator('[data-price-page-status]').getByText('4–6 / 9개').waitFor();
    await page.setViewportSize({ width: 1920, height: 900 });
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();

    // 마운트 직후 previousView.size(3)와 실제 폭(1920px -> 5)이 다를 때도 즉시 보정된다.
    const mountedDesktop = await remountNoticePrices(page, comparison.json.result, 'mobilePageThree');
    assert.equal(mountedDesktop.size, 5);
    assert.equal(mountedDesktop.page, 1);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '6–9 / 9개');

    // 마운트 직후 previousView.size(5)와 실제 폭(390px -> 3)이 다를 때도 즉시 보정된다.
    await page.setViewportSize({ width: 390, height: 900 });
    await prices.locator('[data-price-page-status]').getByText('4–6 / 9개').waitFor();
    const mountedMobile = await remountNoticePrices(page, comparison.json.result, 'desktopPageTwo');
    assert.equal(mountedMobile.size, 3);
    assert.equal(mountedMobile.page, 1);
    assert.equal(await prices.locator('[data-price-page-status]').innerText(), '4–6 / 9개');
  } finally {
    await context.close();
  }
});

test('늦은 근거 응답 도착 시 비교 화면의 펼침 상태와 가격표 포커스를 유지하고 탭 이동 시 초기화한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 } });
  const comparison = await comparisonWithPriceRows();
  const rooms = comparison.json.result.noticePrice.confirmedRooms;
  const evidence = Promise.withResolvers();
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : comparison);
    await context.route('**' + retryRunPath + '/evidence', async route => {
      await evidence.promise;
      await route.fulfill({
        json: {
          ...retryRun,
          contractVersion: 'comparison-evidence-detail/v1',
          priceBreakdowns: rooms.map(room => ({ room: room.room, salePrice: { won: room.salePriceWon, items: [] } })),
        },
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/' + retryRunHash);
    const prices = page.locator('hc-notice-prices');
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();

    const marketToggle = page.locator('button.trade-evidence-toggle').first();
    // 정상 결과에서는 비교 대상 판정 근거 펼침과 보류·제외 집계, 하단 자료 근거 카드를 두지 않는다(2026-12 시안).
    assert.equal(await page.locator('details.keypage-scope-method, details.scope-breakdown').count(), 0);
    assert.equal(await page.locator('.result-evidence, details.collection-disclosure').count(), 0);
    await marketToggle.click();
    assert.equal(await marketToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.trade-evidence-row:not([hidden])').count(), 1);

    await prices.getByRole('button', { name: '다음' }).click();
    await prices.locator('[data-price-page-status]').getByText('6–9 / 9개').waitFor();
    const expandButton = prices.locator('[data-price-expand="101동 206호"]');
    await expandButton.click();
    await expandButton.focus();

    evidence.resolve();
    await prices.locator('.notice-price-components').first().waitFor({ state: 'attached' });
    assert.equal(await marketToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.trade-evidence-row:not([hidden])').count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-price-expand')), '101동 206호');

    await page.getByRole('link', { name: '내 자금', exact: true }).click();
    await prices.waitFor({ state: 'detached' });
    await page.getByRole('link', { name: '가격 비교', exact: true }).click();
    await prices.locator('[data-price-page-status]').getByText('1–5 / 9개').waitFor();
    assert.equal(await marketToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.trade-evidence-row:not([hidden])').count(), 0);
  } finally {
    evidence.resolve();
    await context.close();
  }
});

const marketInput = {
  kind: 'notice', noticeSource: 'applyhome_remainder', houseManageNo: '9900000001',
  noticeNo: '9900000042', edition: '2026-11-23', modelNo: '01',
};
const marketNewRunId = 'b3000000-0000-4000-8000-000000000006';
const marketNewSnapshotId = 'b3000000-0000-4000-8000-000000000007';
const marketEnqueuePath = `/api/v1/analyses/${retryRun.analysisId}/runs`;
const recentMarketRun = { ...retryRun, title: '합성 매매 분석', status: 'input_ready' };

async function heldMarket() {
  const response = await retryComparison();
  const result = response.json.result;
  result.dataOrigin = 'collected';
  result.completeness = 'partial';
  result.conditions.tradeKinds = ['sale'];
  result.holds = [{ subject: 'ranking', reasonCode: 'straight_line_distance_unverified', targetCoordinateReasonCode: 'address_ambiguous_area' }];
  return response;
}

function marketRunState(input = marketInput) {
  const response = retryRunState('finished');
  response.json.input = input;
  return response;
}

test('direct run links show the selected notice and region with zero directory requests', async () => {
  const context = await browser.newContext();
  const selection = { title: '합성 실행 고정 단지', modelNo: '01', houseType: '059.9314B', regionName: '서울특별시 동대문구' };
  let status = 'running';
  let managed = false;
  await installRunReadFixture(context, async ({ part }) => {
    if (part === 'status') {
      const { json } = retryRunState(status);
      return { json: { ...json,
        input: managed ? { kind: 'snapshot', snapshotId: retryRun.snapshotId } : marketInput,
        selection: managed ? { ...selection, regionName: null, addressRegion: '경기도 합성시' } : selection,
      } };
    }
    const { json } = await retryComparison();
    return { json: { ...json, result: { ...json.result, target: {
      ...json.result.target, name: selection.title, houseType: selection.houseType, exclusiveAreaM2: '59.9314', areaClass: 59,
    } } } };
  });
  const directory = JSON.parse(await readFile(new URL('../../public/app/assets/directory-example.json', import.meta.url)));
  directory.dataOrigin = 'collected';
  await context.route('**/api/v1/notices?*', route => route.fulfill({ json: directory }));
  try {
    const page = await context.newPage();
    const directoryRequests = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (['/api/v1/notices', '/api/v1/notices/regions', '/api/v1/notices/lookup'].includes(path)) directoryRequests.push(path);
    });
    await page.goto(origin + '/' + retryRunHash);
    const active = page.locator('[data-run-status="running"]');
    await active.getByRole('heading').filter({ hasText: selection.title }).waitFor();
    await active.locator('.journey-run-info summary').click();
    await active.locator('.region-chip').getByText(selection.regionName).waitFor();
    await active.getByText(marketInput.noticeNo, { exact: true }).waitFor();

    status = 'finished';
    await page.goto(origin + '/' + retryRunHash + '/news');
    const summary = page.getByRole('region', { name: '선택한 집' });
    await summary.getByText(selection.title, { exact: true }).waitFor();
    await summary.getByText('59㎡형 · 전용 59.9314㎡').waitFor();
    await page.locator('.analysis-context .region-chip').getByText(selection.regionName).waitFor();

    await page.goto(origin + '/' + retryRunHash);
    await summary.getByText(selection.title, { exact: true }).waitFor();
    await page.getByRole('heading', { name: /공고 가격/ }).waitFor();
    managed = true;
    await page.goto(origin + '/' + retryRunHash + '/news');
    await page.locator('.analysis-context .region-chip-address').getByText('경기도 합성시').waitFor();
    assert.deepEqual(directoryRequests, []);

    await summary.getByRole('link', { name: '다른 공고 보기' }).click();
    await page.locator('button.notice-card').first().waitFor();
    assert.deepEqual(directoryRequests, ['/api/v1/notices']);
  } finally {
    await context.close();
  }
});

test('refreshing held sales keeps the same analysis, input and retry key and opens a new run', { timeout: 18000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let firstStarted, releaseFirst;
  const started = new Promise(resolve => { firstStarted = resolve; });
  const waitForRelease = new Promise(resolve => { releaseFirst = resolve; });
  try {
    const old = await heldMarket();
    const updated = structuredClone(old.json.result);
    Object.assign(updated, { completeness: 'complete', holds: [] });
    const newRun = { ...marketRunState().json, runId: marketNewRunId, snapshotId: marketNewSnapshotId };
    await installRunReadFixture(context, ({ part }) => part === 'result' ? old : marketRunState(), [recentMarketRun]);
    await context.route('**' + marketEnqueuePath + '/' + marketNewRunId, route => route.fulfill({ json: newRun }));
    await context.route('**' + marketEnqueuePath + '/' + marketNewRunId + '/result', route =>
      route.fulfill({ json: { ...newRun, result: updated } }));
    const posts = [];
    await context.route('**' + marketEnqueuePath, async route => {
      const request = route.request();
      posts.push({ method: request.method(), body: request.postDataJSON(),
        key: request.headers()['idempotency-key'], auth: request.headers().authorization });
      if (posts.length === 1) {
        firstStarted();
        await waitForRelease;
        return route.fulfill({ status: 403, json: { error: 'notice_source_restricted' } });
      }
      if (posts.length === 2) return route.fulfill(temporaryReadError);
      return route.fulfill({ status: 202, json: { ...newRun, status: 'queued', snapshotId: null } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/' + retryRunHash);
    const refresh = page.locator('[data-action="refresh-market-trades"]');
    await refresh.waitFor();
    await page.getByText('같은 공고·회차·주택형으로 오늘 기준 최근 1년의 아파트 매매를 새로 조회합니다. 이전 결과는 보관됩니다.', { exact: true }).waitFor();
    await page.getByText('공고 공급위치에서 하나의 지번이나 도로명주소를 특정할 수 없어 직선거리 순위를 보류했습니다.', { exact: true }).waitFor();
    await refresh.click();
    await started;
    assert.equal(await refresh.isDisabled(), true);
    await refresh.dispatchEvent('click');
    assert.equal(posts.length, 1);
    releaseFirst();
    await page.locator('.hold-panel [role="alert"]').getByText(/출처/).waitFor();

    await refresh.click();
    await page.locator('.hold-panel [role="alert"]').getByText(/서비스에 연결할 수 없습니다/).waitFor();
    await page.evaluate(run => window.__setFixtureRunHistory([run]), { ...recentMarketRun, runId: marketNewRunId });
    await refresh.click();
    await page.waitForURL(url => url.hash.endsWith('/' + marketNewRunId));
    await page.locator('[data-result-status="complete"]').waitFor();
    assert.deepEqual(posts.map(({ method, body, auth }) => ({ method, body, auth })),
      Array.from({ length: 3 }, () => ({ method: 'POST', body: { input: marketInput }, auth: 'Bearer ' + retryOwner.id })));
    assert.match(posts[0].key, /^[a-f0-9-]{36}$/i);
    assert.notEqual(posts[0].key, posts[1].key);
    assert.equal(posts[1].key, posts[2].key);
    await page.getByRole('link', { name: '이전 매매 비교 결과 보기' }).click();
    await page.waitForURL(url => url.hash === retryRunHash);
    await page.locator('[data-result-status="partial"]').waitFor();
    assert.equal(await refresh.count(), 0);
  } finally {
    releaseFirst();
    await context.close();
  }
});

test('market refresh is hidden on derived, synthetic or superseded results', async () => {
  const cases = [
    { kind: 'snapshot', input: { kind: 'snapshot', snapshotId: retryRun.snapshotId } },
    { kind: 'upload_supplement', input: { ...marketInput, kind: 'upload_supplement' } },
    { kind: 'synthetic', origin: 'synthetic' },
    { kind: 'superseded', recent: { ...recentMarketRun, runId: marketNewRunId } },
  ];
  for (const { origin: dataOrigin, input, recent = recentMarketRun, kind } of cases) {
    const context = await browser.newContext();
    try {
      const comparison = await heldMarket();
      if (dataOrigin) comparison.json.result.dataOrigin = dataOrigin;
      await installRunReadFixture(context, ({ part }) => part === 'result' ? comparison : marketRunState(input), [recent]);
      const page = await context.newPage();
      await page.goto(origin + '/' + retryRunHash);
      await page.locator('[data-result-status="partial"]').waitFor();
      assert.equal(await page.locator('[data-action="refresh-market-trades"]').count(), 0, kind);
    } finally { await context.close(); }
  }
});

test('a market refresh response cannot reopen an analysis after navigation or an account change', { timeout: 15000 }, async () => {
  for (const leave of ['route', 'account']) {
    const context = await browser.newContext();
    let requestStarted, releaseRequest;
    const started = new Promise(resolve => { requestStarted = resolve; });
    const held = new Promise(resolve => { releaseRequest = resolve; });
    try {
      const comparison = await heldMarket();
      await installRunReadFixture(context, ({ part }) => part === 'result' ? comparison : marketRunState(), [recentMarketRun]);
      await context.route('**' + marketEnqueuePath, async route => {
        requestStarted();
        await held;
        await route.fulfill({ status: 202, json: { ...marketRunState().json, runId: marketNewRunId } }).catch(() => {});
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      await page.goto(origin + '/' + retryRunHash);
      await page.getByRole('button', { name: '주변 매매 다시 조회' }).click();
      await started;
      const aborted = page.waitForEvent('requestfailed', {
        predicate: req => req.method() === 'POST' && req.url().endsWith(marketEnqueuePath),
      });
      if (leave === 'route') await page.goto(origin + '/#analyses');
      else await page.evaluate(user => window.__switchRunReader(user), retryOtherOwner);
      const destination = leave === 'route' ? '#analyses' : '#home';
      await page.waitForURL(url => url.hash === destination);
      await aborted;
      releaseRequest();
      assert.equal(new URL(page.url()).hash, destination);
    } finally {
      releaseRequest();
      await context.close();
    }
  }
});

test('analysis status and result outages recover without refreshing or restarting', async () => {
  const context = await browser.newContext();
  try {
    const result = await retryComparison();
    const { requests, mutations } = await installRunReadFixture(context, ({ part, attempt }) => {
      if (part === 'status') {
        if (attempt === 1 || attempt === 3) return temporaryReadError;
        return retryRunState(attempt === 2 ? 'running' : 'finished');
      }
      if (attempt === 1) return { status: 503, contentType: 'text/plain', body: 'synthetic gateway offline' };
      return result;
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + '/' + retryRunHash);
    await page.locator('[data-run-status="running"]').getByRole('status').filter({ hasText: '공고·주택형 및 공식 출처 확인' }).waitFor();
    await page.locator('[data-result-status]').waitFor();
    assert.deepEqual(await page.getByRole('navigation', { name: '분석 보기' }).getByRole('link').allTextContents(),
      ['가격 비교', '내 자금', '출퇴근', '지역 뉴스', '보고서']);
    assert.deepEqual(requests.map(({ part, method }) => [part, method]), [
      ['status', 'GET'], ['status', 'GET'], ['status', 'GET'], ['status', 'GET'],
      ['result', 'GET'], ['result', 'GET'],
    ]);
    assert.deepEqual(mutations, []);
  } finally { await context.close(); }
});

test('analysis lookup stops after two retries and offers the existing manual reload', async () => {
  const context = await browser.newContext();
  try {
    const result = await retryComparison();
    const { requests, mutations } = await installRunReadFixture(context, ({ part, attempt }) => {
      if (part === 'result') return result;
      return attempt <= 3 ? temporaryReadError : retryRunState('finished');
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    await page.goto(origin + '/' + retryRunHash);
    const reload = page.getByRole('button', { name: '다시 조회', exact: true });
    await reload.waitFor();
    assert.deepEqual(requests.map(item => item.part), ['status', 'status', 'status']);
    await reload.click();
    await page.locator('[data-result-status]').waitFor();
    assert.deepEqual(requests.map(item => item.part), ['status', 'status', 'status', 'status', 'result']);
    assert.deepEqual(mutations, []);
  } finally { await context.close(); }
});

test('analysis authentication, permission, missing-run and missing-result errors stop immediately', async () => {
  const cases = [
    { part: 'status', status: 401, code: 'authentication_required' },
    { part: 'status', status: 404, code: 'run_not_found' },
    { part: 'status', status: 404, body: 'synthetic plain 404' },
    { part: 'status', status: 429, body: 'synthetic request limit' },
    { part: 'result', status: 403, code: 'comparison_source_restricted' },
    { part: 'result', status: 409, code: 'comparison_not_available' },
  ];
  await Promise.all(cases.map(async ({ part, status, code, body }) => {
    const context = await browser.newContext();
    try {
      const reply = code ? { status, json: { error: code } } : { status, body, contentType: 'text/plain' };
      const { requests, mutations } = await installRunReadFixture(context, (item) =>
        item.part === part ? reply : retryRunState('finished'));
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      await page.goto(origin + '/' + retryRunHash);
      await page.getByRole('heading', { name: '분석을 불러오지 못했습니다.' }).waitFor();
      // 자동 재조회가 있었다면 첫 1초 대기가 끝난 뒤 같은 GET이 한 번 더 기록된다.
      await page.waitForTimeout(1150);
      assert.deepEqual(requests.map(item => item.part), part === 'status' ? ['status'] : ['status', 'result'],
        code ?? `non-JSON ${status}`);
      assert.deepEqual(mutations, []);
    } finally { await context.close(); }
  }));
});

test('analysis retry delays and in-flight reads end on route, owner and visibility changes', { timeout: 15000 }, async () => {
  const context = await browser.newContext();
  let releaseOldResult, announceOldResult;
  const oldResultStarted = new Promise(resolve => { announceOldResult = resolve; });
  const holdOldResult = new Promise(resolve => { releaseOldResult = resolve; });
  try {
    const result = await retryComparison();
    const { requests, mutations } = await installRunReadFixture(context, async ({ part, owner, attempt }) => {
      if (part === 'result') {
        if (owner === retryOwner.id) {
          announceOldResult();
          await holdOldResult;
        }
        return result;
      }
      return attempt === 1 ? temporaryReadError : retryRunState('finished');
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const firstOutage = () => page.waitForResponse(res => res.url().endsWith(retryRunPath) && res.status() === 503);
    const statuses = owner => requests.filter(item => item.part === 'status' && item.owner === owner.id);
    const firstOwnerOutage = firstOutage();
    await page.goto(origin + '/' + retryRunHash);
    await firstOwnerOutage;
    await page.goto(origin + '/#analyses');
    await page.getByRole('heading', { name: '내 분석', exact: true }).waitFor();
    await page.waitForTimeout(1150);
    assert.equal(statuses(retryOwner).length, 1);

    await page.goto(origin + '/' + retryRunHash);
    await oldResultStarted;
    const aborted = page.waitForEvent('requestfailed', {
      predicate: req => req.url().endsWith(retryRunPath + '/result'),
    });
    await page.evaluate(user => window.__switchRunReader(user), retryOtherOwner);
    await page.waitForURL(url => url.hash === '#home');
    await aborted;
    releaseOldResult();
    assert.equal(await page.locator('[data-result-status]').count(), 0);

    const secondOwnerOutage = firstOutage();
    await page.goto(origin + '/' + retryRunHash);
    await secondOwnerOutage;
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('heading', { name: '세션을 확인하고 있습니다.' }).waitFor();
    await page.waitForTimeout(1150);
    assert.equal(statuses(retryOtherOwner).length, 1);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('[data-result-status]').waitFor();
    assert.equal(statuses(retryOtherOwner).length, 2);
    assert.deepEqual(requests.filter(item => item.part === 'result').map(item => item.owner),
      [retryOwner.id, retryOtherOwner.id]);
    assert.deepEqual(mutations, []);
  } finally {
    releaseOldResult();
    await context.close();
  }
});

test('a completed run opens each source independently, binds its snapshot and releases earlier article text', async () => {
  const analysisId = 'a1000000-0000-4000-8000-000000000001',
    runId = 'a1000000-0000-4000-8000-000000000002',
    snapshotId = 'a1000000-0000-4000-8000-000000000003';
  const owner = { id: 'a1000000-0000-4000-8000-000000000004', email: 'reader@example.invalid' };
  const ctx = await browser.newContext();
  await ctx.addInitScript((user) => {
    // 인증 어댑터만 대체한다. 페이지와 사용자 HTTP 클라이언트는 실제 구현을 실행한다.
    const auth = {
      getSession: async () => ({ data: { session: { user, access_token: 'SYNTHETIC_TEST_SESSION' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    };
    const history = {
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
      limit: async () => ({ data: [] }),
    };
    globalThis.supabase = { createClient: () => ({ auth, from: () => history }) };
  }, owner);
  const { readRegionalNews } = await import('../../src/server/regional-news-request.ts');
  let lawRequests = 0;
  let conditionStatus = 403;
  const comparisonFixture = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url)));
  const buildNewsPage = (pageNumber = 1) =>
    readRegionalNews(
      { analysisId, snapshotId, status: 'ready', region: '서울특별시 광진구' },
      analysisId,
      snapshotId,
      {
        page: pageNumber,
        signal: new AbortController().signal,
        clientId: 'synthetic-browser-id',
        clientSecret: 'synthetic-browser-value',
        fetch: async (input) => {
          const start = Number(new URL(String(input)).searchParams.get('start'));
          const total = 25;
          const count = Math.max(0, Math.min(10, total - start + 1));
          return Response.json({
            total,
            start,
            display: count,
            items: Array.from({ length: count }, (_, index) => ({
              title: '합성 기사 ' + (start + index),
              description: '합성 검색 발췌 ' + (start + index),
              originallink: 'https://example.org/' + (start + index),
              pubDate: 'Mon, 05 Oct 2026 10:00:00 +0900',
            })),
          });
        },
      },
    );
  const ready = await buildNewsPage(1);
  let newsOverride = null, newsHttp = 200, nextNewsPause = null;
  const releaseNews = [];
  function pauseNextNews() {
    let notify, resume;
    const started = new Promise(resolve => { notify = resolve; });
    const gate = new Promise(resolve => { resume = resolve; });
    releaseNews.push(resume);
    nextNewsPause = { notify, gate };
    return { started, resume };
  }
  const requests = [];
  const runPath = '/api/v1/analyses/' + analysisId + '/runs/' + runId;
  const refPath = '/api/v1/analyses/' + analysisId + '/snapshots/' + snapshotId;
  await ctx.route(new RegExp('.+'), async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === runPath)
      return route.fulfill({
        json: { analysisId, runId, snapshotId, status: 'finished', input: { kind: 'snapshot' } },
      });
    if (p === runPath + '/result')
      return route.fulfill(conditionStatus === 200
        ? { json: { analysisId, runId, snapshotId, result: comparisonFixture } }
        : { status: conditionStatus, json: { error: conditionStatus === 403 ? 'comparison_source_restricted' : 'backend_unavailable' } });
    if (p === refPath + '/legal-evidence') {
      lawRequests++;
      return route.abort();
    }
    if (p === refPath + '/regional-news') {
      const bodyText = req.postData();
      const parsed = bodyText ? JSON.parse(bodyText) : {};
      requests.push({ method: req.method(), body: bodyText, auth: req.headers().authorization });
      const payload = newsOverride ?? (await buildNewsPage(parsed.page ?? 1));
      const status = newsHttp;
      if (nextNewsPause) {
        const { notify, gate } = nextNewsPause;
        nextNewsPause = null;
        notify();
        await gate;
      }
      await route.fulfill({ status, json: payload }).catch(() => {});
      return;
    }
    return route.continue();
  });
  try {
    const p = await ctx.newPage();
    p.setDefaultTimeout(6000);
    const hash = '#run/' + analysisId + '/' + runId;
    await p.goto(origin + '/' + hash + '/law');
    await p.waitForURL(url => url.hash === hash);
    await p.getByText('이 결과에 사용된 출처의 표시 권한을 확인 중입니다.').waitFor();
    assert.equal(await p.getByRole('link', { name: '법령 근거', exact: true }).count(), 0);
    assert.equal(await p.locator('.analysis-tabs a[aria-current]').innerText(), '가격 비교');
    assert.equal(requests.length, 0);
    const firstNews = pauseNextNews();
    // 조건 요약이 없는 상태로 뉴스 탭에 들어가면 펼침 없이 조건을 자동 조회한다(일시 오류 503).
    conditionStatus = 503;
    await p.getByRole('link', { name: '지역 뉴스', exact: true }).click();
    await firstNews.started;
    await p.getByText('뉴스를 조회하고 있습니다.', { exact: true }).waitFor();
    assert.equal(await p.locator('#ref-query-action').getAttribute('aria-disabled'), 'true');
    await p.locator('.condition-message').getByRole('button', { name: '조건 다시 조회' }).waitFor();
    conditionStatus = 200;
    await p.getByRole('button', { name: '조건 다시 조회' }).click();
    await p.locator('#analysis-conditions .condition-area').getByText('84㎡형', { exact: true }).waitFor();
    assert.equal(await p.locator('#analysis-conditions').getByText('±5%').count(), 0);
    assert.equal(await p.locator('#analysis-conditions').getByText('(전용면적 정수부)').count(), 0);
    assert.equal(await p.locator('.condition-message').count(), 0);
    conditionStatus = 403;
    assert.equal(requests.length, 1);
    firstNews.resume();
    await p.getByRole('link', { name: '합성 기사 1', exact: true }).waitFor();
    assert.deepEqual(
      (await p.locator('.ref-news-list h3').allInnerTexts()).map((title) => title.trim()),
      Array.from({ length: 10 }, (_, idx) => '합성 기사 ' + (idx + 1)),
    );
    assert.equal(
      await p.getByRole('link', { name: '합성 기사 1', exact: true }).getAttribute('href'),
      'https://example.org/1',
    );
    const searchLink = new URL(await p.getByRole('link', { name: '네이버 검색결과' }).getAttribute('href'));
    assert.equal(searchLink.origin, 'https://search.naver.com');
    assert.equal(searchLink.searchParams.get('query'), ready.search.conditions.query);
    const nav = p.getByRole('navigation', { name: '뉴스 쪽 이동' });
    const prevBtn = nav.getByRole('button', { name: '이전' });
    const nextBtn = nav.getByRole('button', { name: '다음' });
    assert.equal((await nav.locator('.ref-page-status').innerText()).trim(), '1 / 3');
    assert.equal(await prevBtn.isDisabled(), true);
    assert.equal(await nextBtn.isDisabled(), false);

    // 다음 쪽(2쪽)으로 이동하면 본문 {"page":2}로 새 요청하고 11~20번 기사만 표시한다.
    await nextBtn.focus();
    await nextBtn.press('Enter');
    await p.getByRole('link', { name: '합성 기사 11', exact: true }).waitFor();
    assert.equal(await p.locator('.ref-news-list h3').count(), 10);
    assert.equal(await p.getByRole('link', { name: '합성 기사 1', exact: true }).count(), 0);
    assert.equal((await nav.locator('.ref-page-status').innerText()).trim(), '2 / 3');
    assert.equal(await prevBtn.isDisabled(), false);
    assert.equal(await nextBtn.isDisabled(), false);
    assert.equal(await p.evaluate(() => document.activeElement?.id), 'ref-news-next');

    // 마지막 쪽(3쪽)에서는 5건을 표시하고 다음 버튼을 비활성화한다.
    await nextBtn.click();
    await p.getByRole('link', { name: '합성 기사 21', exact: true }).waitFor();
    assert.equal(await p.locator('.ref-news-list h3').count(), 5);
    assert.equal((await nav.locator('.ref-page-status').innerText()).trim(), '3 / 3');
    assert.equal(await prevBtn.isDisabled(), false);
    assert.equal(await nextBtn.isDisabled(), true);

    // 이전 쪽(2쪽)과 첫 쪽(1쪽)으로 되돌아간다.
    await prevBtn.click();
    await p.getByRole('link', { name: '합성 기사 11', exact: true }).waitFor();
    assert.equal((await nav.locator('.ref-page-status').innerText()).trim(), '2 / 3');
    await prevBtn.click();
    await p.getByRole('link', { name: '합성 기사 1', exact: true }).waitFor();
    assert.equal((await nav.locator('.ref-page-status').innerText()).trim(), '1 / 3');
    assert.equal(await prevBtn.isDisabled(), true);

    assert.deepEqual(
      requests.map((r) => ({ method: r.method, page: JSON.parse(r.body).page, auth: r.auth })),
      [1, 2, 3, 2, 1].map((page) => ({ method: 'POST', page, auth: 'Bearer SYNTHETIC_TEST_SESSION' })),
    );
    for (const [status, label] of [
      ['partial', '검색 결과 일부 누락'],
      ['empty', '검색 결과 0건'],
      ['rate_limited', '뉴스 조회 한도 도달'],
      ['source_restricted', '출처 표시 보류'],
    ]) {
      newsOverride = {
        ...ready,
        status,
        search:
          status === 'source_restricted'
            ? null
            : {
                ...ready.search,
                page:
                  status === 'rate_limited'
                    ? null
                    : status === 'empty'
                      ? { number: 1, size: 10, total: 0, lastPage: 0, hasPrevious: false, hasNext: false }
                      : ready.search.page,
                items: [],
                omittedCount: status === 'partial' ? 1 : 0,
              },
      };
      await p.getByRole('button', { name: '새로고침' }).click();
      await p.getByText(label, { exact: true }).waitFor();
      assert.equal(await p.locator('.ref-news-list').count(), 0);
    }
    newsHttp = 429;
    newsOverride = { error: 'news_rate_limited' };
    await p.getByRole('button', { name: '새로고침' }).click();
    await p.getByText('최근 뉴스 요청이 많습니다. 1분 뒤 다시 조회하세요.').waitFor();
    newsHttp = 200;
    newsOverride = null;
    const staleNews = pauseNextNews();
    await p.getByRole('button', { name: '새로고침' }).click();
    await staleNews.started;
    await p.getByRole('link', { name: '가격 비교', exact: true }).click();
    await p.getByText('이 결과에 사용된 출처의 표시 권한을 확인 중입니다.').waitFor();
    newsOverride = { ...ready, status: 'source_restricted', search: null };
    await p.getByRole('link', { name: '지역 뉴스', exact: true }).click();
    await p.getByText('출처 표시 보류', { exact: true }).waitFor();
    staleNews.resume();
    assert.equal(await p.locator('.ref-news-list').count(), 0);
    const stores = await p.evaluate(() =>
      JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)]),
    );
    assert.equal(stores.includes('합성 기사'), false);
    assert.equal(lawRequests, 0);
  } finally {
    releaseNews.forEach(resume => resume());
    await ctx.close();
  }
});

for (const width of [1440, 390]) {
  test(`reference tabs at ${width}px load the guest example's first news page on entry`, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const calls = [];
    await ctx.route(new RegExp('.+'), (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/legal-evidence') || url.pathname.endsWith('/regional-news'))
        calls.push(url.pathname);
      return url.origin === origin ? route.continue() : route.abort();
    });
    try {
      const page = await ctx.newPage();
      await page.goto(origin + '/#sample/saved/law');
      await page.waitForURL(url => url.hash === '#sample/saved');
      await page.locator('.comparison-stage').waitFor();
      assert.equal(await page.getByRole('link', { name: '법령 근거', exact: true }).count(), 0);
      await page.getByRole('link', { name: '지역 뉴스', exact: true }).click();
      await page.locator('.ref-news-list li').first().waitFor();
      assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'ref-query-action');
      assert.equal(await page.locator('.ref-news-list h3').count(), 10);
      assert.equal(await page.locator('.ref-news-list a').count(), 0);
      const guestNav = page.getByRole('navigation', { name: '뉴스 쪽 이동' });
      assert.equal((await guestNav.locator('.ref-page-status').innerText()).trim(), '1 / 3');
      assert.equal(await guestNav.getByRole('button', { name: '이전' }).isDisabled(), true);
      await guestNav.getByRole('button', { name: '다음' }).click();
      await page.waitForFunction(() => document.querySelector('.ref-page-status')?.textContent?.trim() === '2 / 3');
      assert.equal(await page.locator('.ref-news-list h3').count(), 10);
      await guestNav.getByRole('button', { name: '다음' }).click();
      await page.waitForFunction(() => document.querySelector('.ref-page-status')?.textContent?.trim() === '3 / 3');
      assert.equal(await page.locator('.ref-news-list h3').count(), 3);
      assert.equal(await guestNav.getByRole('button', { name: '다음' }).isDisabled(), true);
      await guestNav.getByRole('button', { name: '이전' }).click();
      await page.waitForFunction(() => document.querySelector('.ref-page-status')?.textContent?.trim() === '2 / 3');
      await page.getByRole('link', { name: '가격 비교', exact: true }).click();
      await page.locator('.comparison-stage').waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.querySelector('.ref-page-status')?.textContent?.trim() === '1 / 3');
      assert.equal(await page.locator('.ref-news-list h3').count(), 10);
      const guestStores = await page.evaluate(() =>
        JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)]),
      );
      assert.equal(guestStores.includes('가람구'), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(calls, []);
    } finally {
      await ctx.close();
    }
  });
}

for (const width of [1440, 390]) {
  test(`analysis context, exact amounts and keyboard navigation at ${width}px`, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const sample = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url)));
    const stat = sample.comparables[0].tradeStats.sale;
    Object.assign(stat, { minWon: '515000000', maxWon: '515000001', medianWon: '515000000.5', count: 2 });
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith('/comparison-example.json')) return route.fulfill({ json: sample });
      return route.continue();
    });
    try {
      const p = await ctx.newPage();
      p.setDefaultTimeout(7000);
      await p.goto(origin + '/#notices');
      const cards = p.getByRole('button', { name: '카드 보기' });
      await cards.focus();
      await cards.press('ArrowRight');
      await p.locator('.big-calendar').waitFor();
      assert.equal(await p.locator('[data-view=calendar]').evaluate(e => e === document.activeElement), true);
      await p.goto(origin + '/#sample/saved');
      if (width === 1440) {
        await p.getByRole('button', { name: '메뉴 접기', exact: true }).click();
        assert.equal(await p.locator('.rail-toggle').getAttribute('aria-expanded'), 'false');
        await p.getByRole('button', { name: '메뉴 펼치기', exact: true }).click();
      }
      // 분석 조건은 펼침 버튼 없이 짧은 비교 기준을 바로 보여 준다.
      assert.equal(await p.getByRole('button', { name: '분석 조건', exact: true }).count(), 0);
      await p.locator('#analysis-conditions .condition-area').getByText('84㎡형', { exact: true }).waitFor();
      assert.equal(await p.locator('#analysis-conditions').getByText('±5%').count(), 0);
      const sale = p.getByRole('region', { name: '아파트 매매 단지별 통계' });
      await sale.getByRole('cell', { name: '51,500.00005', exact: true }).waitFor();
      assert.equal(await p.locator('.notice-series strong').innerText(), '7억 1,000만 원');
      assert.equal(await p.locator('.chart-series').count(), 2);
      await p.locator('[data-price-expand]').first().click();
      await p.locator('.price-row-detail-content .notice-price-components').getByText('분양가 구성', { exact: true }).waitFor();
      assert.equal(await p.locator('.price-panel .evidence-disclosure, .price-panel .notice-price-detail button[data-open-evidence], .price-panel .price-crosscheck').count(), 0);
      await p.locator('.price-panel .price-source-button').click();
      const sheet = p.locator('#evidence-sheet[open]');
      await sheet.locator('[data-evidence-item="room:0:requiredOptions"]').click();
      await sheet.getByText('synthetic-v1', { exact: true }).waitFor();
      await sheet.getByText('8쪽', { exact: true }).waitFor();
      await p.keyboard.press('Escape');
      await p.getByRole('button', { name: '아파트 매매' }).press('ArrowRight');
      await p.getByRole('region', { name: '분양권 단지별 통계' }).waitFor();
      assert.equal(await p.locator('.chart-series').last().locator('strong').innerText(), '4억 500만 원');
      assert.equal(await p.locator('[data-trade-kind=presale_right]').evaluate(e => e === document.activeElement), true);
      assert.equal(await p.locator('.price-panel .notice-price-detail:visible').count(), 1);
      await p.getByRole('link', {name: '가격 비교', exact:true}).press('ArrowRight');
      await p.locator('.fund-total').waitFor();
      assert.equal(await p.locator('.analysis-tabs a[aria-current]').evaluate(e => e === document.activeElement), true);
      await p.goto(origin + '/#sample/9900000101/01');
      await p.getByRole('heading', {name: '가격 비교를 보류했습니다'}).waitFor();
      await p.getByRole('heading', {name: '다시 비교하려면'}).waitFor();
      assert.equal(await p.locator('.market-chart').count(), 0);
      assert.equal(await p.locator('.trade-summary .zero').count(), 0);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await ctx.close(); }
  });
}

test('the comparison plots an exact shared domain and only labels a substantiated expansion', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sample = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url)));
  const price = sample.noticePrice, stat = sample.comparables[0].tradeStats.sale;
  Object.assign(price, { minWon: '9007199254740993', maxWon: '9007199254740994' });
  Object.assign(stat, { minWon: '9007199254740992', medianWon: '9007199254740992.5', maxWon: '9007199254740993', count: 2 });
  sample.appliedScope = 'expansion';
  sample.regionDecision.priority.conclusion = 'normal_zero';
  sample.regionDecision.expansion = {name:'합성구', conclusion:'candidates_found'};
  await ctx.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    return url.pathname.endsWith('/comparison-example.json') ? r.fulfill({json:sample}) : r.continue();
  });
  try {
    const page = await ctx.newPage();
    await page.goto(origin + '/#sample/saved');
    await page.locator('#analysis-conditions').getByText('합성구 · 확대', {exact:true}).waitFor();
    assert.equal(await page.locator('.chart-series .series-track b').evaluate(e => e.style.left), '25%');
    assert.equal(await page.locator('.notice-series .series-track i').evaluate(e => e.style.left), '50%');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    price.status = 'held';
    sample.appliedScope = 'priority';
    sample.regionDecision.priority.conclusion = 'held';
    sample.regionDecision.priority.unresolvedRows = 1;
    sample.regionDecision.expansion = null;
    stat.maxWon = stat.minWon;
    stat.medianWon = stat.minWon;
    await page.reload();
    await page.locator('#analysis-conditions').getByText('가람동 · 판정 보류', {exact:true}).waitFor();
    assert.equal(await page.locator('.notice-series, .legend-notice, .notice-price-row').count(), 0);
    assert.equal(await page.locator('.chart-series .series-track b').evaluate(e => e.style.left), '50%');
  } finally { await ctx.close(); }
});

test('a mobile guest can inspect the fixed commute example without sending an address', async () => {
  const page=await browser.newPage({viewport:{width:360,height:800}});
  let requests=0;
  page.on('request',req=>{if(new URL(req.url()).pathname.endsWith('/commute')) requests++;});
  try {
    await page.goto(origin+'/#sample/saved/commute');
    await page.locator('.commute-point').first().getByText('합성시 가람구 가람로 10', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('.commute-point').first().innerText(), /공고 \d+/);
    await page.getByRole('button',{name:'예시 경로 보기'}).click();
    await page.getByRole('region',{name:'수단별 경로 결과'}).waitFor();
    assert.match(await page.locator('.commute-result-origin').innerText(), /합성시 가람구 가람로 10/);
    assert.match(await page.locator('.commute-mode').first().innerText(),/시간 미제공/);
    assert.equal(await page.locator('.commute-time b').first().innerText(),'38');
    assert.ok(await page.locator('#commute-destination').getAttribute('readonly')!==null);
    assert.equal(await page.getByRole('button',{name:'청약 프로필에 저장'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'출발지와 목적지 바꾸기'}).count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.getByRole('link',{name:'지역 뉴스',exact:true}).click();
    await page.getByRole('heading',{name:'지역 뉴스',exact:true}).waitFor();
    assert.equal(await page.locator('.commute-mode').count(),0);
    assert.equal(requests,0);
  } finally { await page.close(); }
});

test('commute lookup shows auto notice origin instead of notice number, supports manual override and confirmed shared destination', async () => {
  const analysis='c1000000-0000-4000-8000-000000000001', run='c1000000-0000-4000-8000-000000000002';
  const snapshot='c1000000-0000-4000-8000-000000000003', owner='c1000000-0000-4000-8000-000000000004';
  const ctx=await browser.newContext();
  await ctx.addInitScript(owner=>{
    window.testProfile={revision:0,commute_destination:null};
    window.confirmations=[];
    const auth={getSession:async()=>({data:{session:{user:{id:owner,email:'reader@example.invalid'},access_token:'SYNTHETIC_USER'}}}),
      onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
    const query={select(){return this;},eq(){return this;},not(){return this;},order(){return this;},abortSignal(){return this;},
      limit:async()=>({data:[]}), maybeSingle:async()=>({data:window.testProfile})};
    globalThis.supabase={createClient:()=>({auth,from:()=>query,rpc(name,args){
      if(name==='list_recent_analyses') return Promise.resolve({data:[],error:null});
      if(name!=='confirm_commute_destination') return {
        setHeader(){return this;},
        abortSignal:async()=>({data:null,error:{code:'42883'}}),
      };
      return {
        async setHeader(){
          window.confirmations.push({name,args});
          window.testProfile={revision:1,commute_destination:args.p_destination};
          return {error:null};
        },
      };
    }})};
  },owner);
  let previews=0, queries=0;
  const postedBodies=[];
  const autoOrigin={
    noticeAddress:'서울특별시 광진구 가람로 999 (가람동, 합성아파트)',
    address:'서울특별시 광진구 가람로 999',
    basis:'notice_address',
    reason:null,
    suggestion:null,
  };
  await ctx.route('**/api/v1/analyses/**',async route=>{
    const req=route.request();
    const path=new URL(req.url()).pathname;
    if(path.endsWith('/commute') && req.method()==='GET') {
      previews++;
      await route.fulfill({json:{contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,status:'ready',origin:autoOrigin}});
    } else if(path.endsWith('/commute') && req.method()==='POST') {
      queries++;
      const body=req.postDataJSON();
      postedBodies.push(body);
      const usedOrigin=body.origin
        ? {noticeAddress:autoOrigin.noticeAddress,address:body.origin,basis:'user_input',reason:null,suggestion:null}
        : autoOrigin;
      const empty={queriedAt:'2026-10-27T08:00:00Z',durationSeconds:null,distanceMeters:null,walkMinutes:null,walkMeters:null,kind:null};
      await route.fulfill({json:{contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,
        status:'ready',originAddress:usedOrigin.address,origin:usedOrigin,
        transit:{...empty,source:'odsay_route',status:'provider_denied'},
        driving:{...empty,source:'kakao_directions',status:'available',durationSeconds:600,distanceMeters:3000,kind:'car'}}});
    } else if(path.endsWith(run)) {
      await route.fulfill({json:{analysisId:analysis,runId:run,snapshotId:snapshot,status:'finished',input:{kind:'notice',noticeNo:'2026000505'}}});
    } else await route.fulfill({status:403,json:{error:'comparison_source_restricted'}});
  });
  try {
    const p=await ctx.newPage(); p.setDefaultTimeout(5000);
    await p.goto(`${origin}/#run/${analysis}/${run}/commute`);
    await p.locator('.commute-point').first().getByText('서울특별시 광진구 가람로 999', { exact: true }).waitFor();
    const originText=await p.locator('.commute-point').first().innerText();
    assert.match(originText, /청약홈 공고 공급위치 기준/);
    assert.match(originText, /서울특별시 광진구 가람로 999 \(가람동, 합성아파트\)/);
    assert.doesNotMatch(originText, /2026000505/);
    const submit=p.getByRole('button',{name:'경로 조회',exact:true});
    assert.equal(await submit.isDisabled(), true);

    const input=p.getByLabel('목적지', { exact: true });
    const destination='서울특별시 중구 세종대로 110';
    const committed=await input.evaluate((field, value)=>{
      field.focus();
      const form=field.form;
      const button=form.querySelector('button[type="submit"]');
      field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      field.value='서';
      field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,inputType:'insertCompositionText',data:'서'}));
      const disabledDuring=button.disabled;
      const sameInput=document.activeElement===field && field.isConnected;
      // 마지막 input 이벤트를 보내지 않는 입력기에서도 조합 완료의 현재 값을 읽어야 한다.
      field.value=value;
      field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:value}));
      return {disabledDuring,sameInput,enabledOnCommit:!button.disabled};
    },destination);
    assert.deepEqual(committed,{disabledDuring:true,sameInput:true,enabledOnCommit:true});
    assert.equal(await submit.isDisabled(), false);
    await submit.click();
    await p.getByText('제공자가 이 환경의 요청을 승인하지 않았습니다.').waitFor();
    assert.equal(await p.locator('.commute-time b').innerText(),'10');
    assert.match(await p.locator('.commute-result-origin').innerText(), /서울특별시 광진구 가람로 999/);
    assert.match(await p.locator('.route-result-meta').innerText(), /청약홈 공고 공급위치 기준[\s\S]*powered by www\.ODsay\.com/);
    assert.equal(await p.locator('.commute-mode a').count(), 0);
    assert.deepEqual(postedBodies[0], {destination});
    assert.equal(await p.evaluate(()=>window.confirmations.length),0);

    await p.getByRole('button',{name:'청약 프로필에 저장'}).click(); await p.getByRole('button',{name:'취소',exact:true}).click();
    assert.equal(await p.evaluate(()=>window.confirmations.length),0);
    await p.getByRole('button',{name:'청약 프로필에 저장'}).click(); await p.getByRole('button',{name:'확인하고 반영'}).click();
    await p.getByText('청약 프로필에 목적지를 저장했습니다.').waitFor();
    assert.deepEqual(await p.evaluate(()=>window.confirmations),[{name:'confirm_commute_destination',
      args:{p_user_id:owner,p_base_revision:0,p_destination:destination}}]);

    // 자동 출발지가 있어도 직접 입력으로 전환해 조회할 수 있다.
    await p.getByRole('button',{name:'출발지 직접 입력'}).click();
    const originInput=p.locator('#commute-origin');
    const manualOrigin='서울특별시 광진구 예시로 15';
    const ime=await ctx.newCDPSession(p);
    await originInput.selectText();
    await ime.send('Input.imeSetComposition',{text:'서',selectionStart:1,selectionEnd:1});
    assert.equal(await originInput.inputValue(),'서');
    assert.equal(await submit.isDisabled(),true);
    await ime.send('Input.insertText',{text:manualOrigin});
    await ime.detach();
    assert.equal(await originInput.inputValue(),manualOrigin);
    assert.equal(await submit.isDisabled(),false);
    await submit.click();
    await p.locator('.route-result-meta').getByText('직접 입력한 출발지 기준').waitFor();
    assert.deepEqual(postedBodies[1], {destination,origin:manualOrigin});

    await input.fill('변경로 10'); assert.equal(await p.locator('.commute-mode').count(),0);
    await p.getByRole('link',{name:'지역 뉴스',exact:true}).click();
    await p.getByRole('link',{name:'출퇴근',exact:true}).click();
    await p.waitForFunction(value=>document.querySelector('#commute-destination')?.value===value,destination);
    await p.getByText('청약 프로필에서 목적지를 불러왔습니다.', { exact: true }).waitFor();
    assert.equal(queries,2);
    assert.equal(previews,2);
    await submit.click();
    await p.getByText('제공자가 이 환경의 요청을 승인하지 않았습니다.').waitFor();
    assert.deepEqual(postedBodies[2], {destination});
    assert.equal(await p.evaluate(()=>window.confirmations.length),1);

    // 저장한 값을 불러온 뒤 공백으로 지우거나 한글 주소를 붙여넣어 바로 조회한다.
    await input.fill('　  ');
    assert.equal(await submit.isDisabled(),true);
    await input.press('Enter');
    assert.equal(queries,3);
    const pasted='  서울특별시 중구 을지로 30　';
    await input.evaluate((field,value)=>{
      // 붙여넣기로 값이 바뀐 뒤 브라우저가 내보내는 input 이벤트다.
      field.setRangeText(value,0,field.value.length,'end');
      field.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:value}));
    },pasted);
    assert.equal(await submit.isDisabled(),false);
    await input.press('Enter');
    await p.getByRole('region',{name:'수단별 경로 결과'}).waitFor();
    assert.deepEqual(postedBodies[3], {destination:pasted.trim()});
    assert.equal(await p.getByText('청약 프로필에서 목적지를 불러왔습니다.').count(),0);
    const reverse=p.getByRole('button',{name:'출발지와 목적지 바꾸기'});
    const official='서울특별시 광진구 가람로 999';
    await reverse.click();
    assert.equal(await p.locator('#commute-origin').inputValue(),pasted.trim());
    assert.equal(await input.inputValue(),official);
    assert.equal(await p.getByRole('region',{name:'수단별 경로 결과'}).count(),0);
    await submit.click();
    await p.getByRole('region',{name:'수단별 경로 결과'}).waitFor();
    assert.deepEqual(postedBodies[4],{origin:pasted.trim(),destination:official});
    await reverse.click();
    assert.equal(await p.locator('#commute-origin').count(),0);
    assert.equal(await input.inputValue(),pasted.trim());
    assert.equal(await p.getByRole('region',{name:'수단별 경로 결과'}).count(),0);
    assert.equal(await p.evaluate(()=>window.confirmations.length),1);

  } finally {await ctx.close();}
});

test('commute ambiguous area shows raw address, reason, suggestion input and submits user origin', async () => {
  const analysis='c2000000-0000-4000-8000-000000000001', run='c2000000-0000-4000-8000-000000000002';
  const snapshot='c2000000-0000-4000-8000-000000000003', owner='c2000000-0000-4000-8000-000000000004';
  const ctx=await browser.newContext();
  await ctx.addInitScript(owner=>{
    const auth={getSession:async()=>({data:{session:{user:{id:owner,email:'reader@example.invalid'},access_token:'SYNTHETIC_USER'}}}),
      onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
    const query={select(){return this;},eq(){return this;},not(){return this;},order(){return this;},abortSignal(){return this;},
      limit:async()=>({data:[]}), maybeSingle:async()=>({data:{revision:0,commute_destination:'서울특별시 중구 합성대로 110'}})};
    globalThis.supabase={createClient:()=>({auth,from:()=>query,rpc:async()=>({error:null})})};
  },owner);
  let mode='ilwon';
  const posted=[];
  await ctx.route('**/api/v1/analyses/**',async route=>{
    const req=route.request();
    const path=new URL(req.url()).pathname;
    if(path.endsWith('/commute') && req.method()==='GET') {
      const origin=mode==='ilwon'
        ? {noticeAddress:'서울특별시 종로구 합성동 28번지 일원',address:null,basis:null,reason:'ambiguous_area',suggestion:'서울특별시 종로구 합성동 28'}
        : {noticeAddress:'인천광역시 서해구 합성역세권 공공주택지구 내 B-1BL',address:null,basis:null,reason:'ambiguous_area',suggestion:null};
      await route.fulfill({json:{contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,status:'ready',origin}});
    } else if(path.endsWith('/commute') && req.method()==='POST') {
      const body=req.postDataJSON();
      posted.push(body);
      const empty={queriedAt:'2026-10-27T08:00:00Z',durationSeconds:null,distanceMeters:null,walkMinutes:null,walkMeters:null,kind:null};
      await route.fulfill({json:{contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,status:'ready',
        originAddress:body.origin,
        origin:{noticeAddress:'서울특별시 종로구 합성동 28번지 일원',address:body.origin,basis:'user_input',reason:null,suggestion:null},
        transit:{...empty,source:'odsay_route',status:'available',durationSeconds:1500,walkMinutes:5,walkMeters:320,kind:'subway'},
        driving:{...empty,source:'kakao_directions',status:'available',durationSeconds:900,distanceMeters:4500,kind:'car'}}});
    } else if(path.endsWith(run)) {
      await route.fulfill({json:{analysisId:analysis,runId:run,snapshotId:snapshot,status:'finished',input:{kind:'notice',noticeNo:'2026000505'}}});
    } else await route.fulfill({status:403,json:{error:'comparison_source_restricted'}});
  });
  try {
    const p=await ctx.newPage(); p.setDefaultTimeout(5000);
    await p.goto(`${origin}/#run/${analysis}/${run}/commute`);
    const originInput=p.locator('#commute-origin');
    await originInput.waitFor();
    const originBlock=await p.locator('.commute-point').first().innerText();
    assert.match(originBlock, /서울특별시 종로구 합성동 28번지 일원/);
    assert.match(originBlock, /공고 공급위치의 대표 지번입니다\. 단지 주소가 맞는지 확인하세요\./);
    assert.doesNotMatch(originBlock, /2026000505/);
    assert.equal(await originInput.inputValue(), '서울특별시 종로구 합성동 28');

    const submit=p.getByRole('button',{name:'경로 조회',exact:true});
    await p.waitForFunction(()=>document.querySelector('#commute-destination')?.value==='서울특별시 중구 합성대로 110');
    assert.equal(await submit.isDisabled(), false);

    // 출발지를 비우면 조회 버튼이 비활성화된다.
    await originInput.fill('');
    assert.equal(await submit.isDisabled(), true);
    await originInput.fill('서울특별시 종로구 합성동 28');
    assert.equal(await submit.isDisabled(), false);
    await submit.click();

    await p.getByRole('region',{name:'수단별 경로 결과'}).waitFor();
    assert.deepEqual(posted, [{destination:'서울특별시 중구 합성대로 110',origin:'서울특별시 종로구 합성동 28'}]);
    assert.match(await p.locator('.commute-result-origin').innerText(), /서울특별시 종로구 합성동 28/);
    assert.match(await p.locator('.route-result-meta').innerText(), /직접 입력한 출발지 기준/);

    // 결과가 있는 상태에서 한글 첫 글자를 조합하는 동안 입력칸을 다시 만들지 않는다('월' → 'ㅇㅝㄹ' 방지).
    const composed = await p.evaluate(async () => {
      const field = document.querySelector('#commute-destination');
      field.focus();
      field.dataset.composeMarker = 'kept';
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      field.value = 'ㅇ';
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: 'ㅇ', inputType: 'insertCompositionText' }));
      field.value = '워';
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '워', inputType: 'insertCompositionText' }));
      const sameDuring = document.querySelector('#commute-destination') === field && field.dataset.composeMarker === 'kept';
      field.value = '월';
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '월' }));
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false, data: '월', inputType: 'insertCompositionText' }));
      await new Promise(resolve => setTimeout(resolve, 30));
      const after = document.querySelector('#commute-destination');
      return { sameDuring, value: after.value, results: document.querySelectorAll('.commute-results').length };
    });
    assert.deepEqual(composed, { sameDuring: true, value: '월', results: 0 });

    // 블록 표기처럼 대표 지번이 없으면 입력칸이 비어 있고 조회 버튼이 비활성으로 시작한다.
    mode='block';
    await p.reload();
    await p.locator('#commute-origin').waitFor();
    assert.equal(await p.locator('#commute-origin').inputValue(), '');
    assert.match(await p.locator('.commute-point').first().innerText(), /B-1BL/);
    assert.equal(await p.getByRole('button',{name:'경로 조회',exact:true}).isDisabled(), true);
  } finally {await ctx.close();}
});

test('browser queries ODsay directly with URI key, strict fetch options, handles all states and stores no coordinates (Q-47)', async () => {
  const analysis='c3000000-0000-4000-8000-000000000001', run='c3000000-0000-4000-8000-000000000002';
  const snapshot='c3000000-0000-4000-8000-000000000003', owner='c3000000-0000-4000-8000-000000000004';
  const ctx=await browser.newContext();
  await ctx.addInitScript(owner=>{
    window.odsayFetches=[];
    const realFetch=window.fetch.bind(window);
    window.fetch=(input, init)=>{
      const url=typeof input==='string' ? input : input?.url ?? '';
      if (url.startsWith('https://api.odsay.com/')) {
        window.odsayFetches.push({
          url,
          method: init?.method,
          credentials: init?.credentials,
          cache: init?.cache,
          redirect: init?.redirect,
          referrerPolicy: init?.referrerPolicy,
          hasSignal: Boolean(init?.signal),
          headers: init?.headers ?? null,
        });
      }
      return realFetch(input, init);
    };
    const auth={getSession:async()=>({data:{session:{user:{id:owner,email:'reader@example.invalid'},access_token:'SYNTHETIC_USER'}}}),
      onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
    const query={select(){return this;},eq(){return this;},not(){return this;},order(){return this;},abortSignal(){return this;},
      limit:async()=>({data:[]}), maybeSingle:async()=>({data:{revision:0,commute_destination:'서울특별시 중구 합성대로 110'}})};
    globalThis.supabase={createClient:()=>({auth,from:()=>query,rpc:async()=>({error:null})})};
  },owner);

  let serverMode='valid';
  let odsayScenario='available';
  let releasePendingOdsay=null;
  const originObj={
    noticeAddress:'서울특별시 광진구 가람로 999',
    address:'서울특별시 광진구 가람로 999',
    basis:'notice_address',
    reason:null,
    suggestion:null,
  };
  await ctx.route('**/api/v1/analyses/**', async route=>{
    const req=route.request();
    const path=new URL(req.url()).pathname;
    if (path.endsWith('/commute') && req.method()==='GET') {
      await route.fulfill({json:{contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,status:'ready',origin:originObj}});
    } else if (path.endsWith('/commute') && req.method()==='POST') {
      const empty={queriedAt:null,durationSeconds:null,distanceMeters:null,walkMinutes:null,walkMeters:null,kind:null};
      const transitQuery=serverMode==='bad_coords'
        ? {provider:'odsay_route',origin:{x:'37.5',y:'127.2'},destination:{x:'127.11',y:'37.4'},apiKey:'synthetic+web/key='}
        : {provider:'odsay_route',origin:{x:'127.10',y:'37.4'},destination:{x:'127.11',y:'37.5'},apiKey:'synthetic+web/key='};
      await route.fulfill({json:{
        contractVersion:'commute/v1',analysisId:analysis,snapshotId:snapshot,status:'ready',
        originAddress:originObj.address,origin:originObj,
        transit:{...empty,source:'odsay_route',status:'client_query'},
        transitQuery,
        driving:{...empty,source:'kakao_directions',status:'available',queriedAt:'2026-10-27T08:00:00Z',durationSeconds:600,distanceMeters:3000,kind:'car'},
      }});
    } else if (path.endsWith(run)) {
      await route.fulfill({json:{analysisId:analysis,runId:run,snapshotId:snapshot,status:'finished',input:{kind:'notice',noticeNo:'2026000505'}}});
    } else await route.fulfill({status:403,json:{error:'comparison_source_restricted'}});
  });

  await ctx.route('https://api.odsay.com/v1/api/searchPubTransPathT**', async route=>{
    if (odsayScenario==='pending_then_available') {
      await new Promise(resolve=>{ releasePendingOdsay=resolve; });
      await route.fulfill({
        status:200,
        headers:{'content-type':'application/json; charset=utf-8','access-control-allow-origin':'*'},
        body:JSON.stringify({result:{searchType:0,path:[{pathType:3,info:{totalTime:31,totalWalkTime:-1,totalWalk:230}}]}}),
      });
      return;
    }
    if (odsayScenario==='timeout') {
      await new Promise(resolve=>setTimeout(resolve, 5600));
      try { await route.abort('timedout'); } catch {}
      return;
    }
    if (odsayScenario==='rate_limited') {
      await route.fulfill({status:429,headers:{'access-control-allow-origin':'*'},body:''});
      return;
    }
    if (odsayScenario==='non_json') {
      await route.fulfill({status:200,headers:{'content-type':'text/plain','access-control-allow-origin':'*'},body:'not json'});
      return;
    }
    const bodies={
      available:{result:{searchType:0,path:[{pathType:1,info:{totalTime:22,totalWalkTime:4,totalWalk:280}}]}},
      no_route:{error:[{code:'-99',msg:'no route'}]},
      points_too_close:{error:[{code:'-98',msg:'too close'}]},
      provider_denied:{error:[{code:'500',message:'[ApiKeyAuthFailed] invalid domain'}]},
      connections_unverified:{result:{searchType:1}},
      malformed:{result:{searchType:0,path:[]}},
    };
    await route.fulfill({
      status:200,
      headers:{'content-type':'application/json','access-control-allow-origin':'*'},
      body:JSON.stringify(bodies[odsayScenario]),
    });
  });

  try {
    const p=await ctx.newPage(); p.setDefaultTimeout(8000);
    await p.goto(`${origin}/#run/${analysis}/${run}/commute`);
    await p.locator('.commute-point').first().getByText('서울특별시 광진구 가람로 999', { exact: true }).waitFor();
    await p.getByText('경로 조회에 쓰이는 정보', { exact: true }).click();
    await p.locator('.commute-provider-info').getByText(/브라우저가 확인된 좌표를 ODsay에 직접 보내 조회합니다/).waitFor();
    await p.waitForFunction(()=>document.querySelector('#commute-destination')?.value==='서울특별시 중구 합성대로 110');

    // 1) 조회 중 상태 표시 후 정상 결과 표시 + fetch 옵션·인코딩·출처 표기 확인
    odsayScenario='pending_then_available';
    const submit=p.getByRole('button',{name:'경로 조회',exact:true});
    await submit.click();
    await p.locator('.commute-mode').first().getByText('대중교통 경로를 조회 중입니다.').waitFor();
    assert.equal(await p.locator('.commute-mode').nth(1).locator('.commute-time b').innerText(), '10');
    assert.match(await p.locator('.route-result-meta').innerText(), /powered by www\.ODsay\.com/);
    assert.equal(await p.locator('.commute-mode a').count(), 0);
    releasePendingOdsay();
    await p.locator('.commute-mode').first().locator('.commute-time b').waitFor();
    assert.equal(await p.locator('.commute-mode').first().locator('.commute-time b').innerText(), '31');
    assert.match(await p.locator('.commute-mode').first().innerText(), /시간 미제공 · 230 m/);

    const firstFetch=(await p.evaluate(()=>window.odsayFetches))[0];
    assert.equal(firstFetch.method, 'GET');
    assert.equal(firstFetch.credentials, 'omit');
    assert.equal(firstFetch.cache, 'no-store');
    assert.equal(firstFetch.redirect, 'error');
    assert.equal(firstFetch.referrerPolicy, 'strict-origin-when-cross-origin');
    assert.equal(firstFetch.hasSignal, true);
    assert.equal(firstFetch.headers, null);
    assert.ok(firstFetch.url.includes('SX=127.10&SY=37.4&EX=127.11&EY=37.5&OPT=0&apiKey=synthetic%2Bweb%2Fkey%3D'));

    // 2) ODsay 오류·형식 이상·제한 상태별 메시지 확인
    for (const [scenario, expectedText] of [
      ['no_route', '제공자가 이 조건에서 찾은 경로가 없습니다.'],
      ['points_too_close', '출발지와 목적지가 너무 가까워 이 수단의 경로를 조회할 수 없습니다.'],
      ['provider_denied', '제공자가 이 환경의 요청을 승인하지 않았습니다.'],
      ['connections_unverified', '도시간 경로의 터미널 연결 구간이 확인되지 않아 전체 소요시간을 표시할 수 없습니다.'],
      ['rate_limited', '제공자의 조회 한도에 도달했습니다.'],
      ['malformed', '제공자의 경로 응답을 확인하지 못했습니다. 잠시 후 다시 조회하세요.'],
      ['non_json', '제공자의 경로 응답을 확인하지 못했습니다. 잠시 후 다시 조회하세요.'],
      ['timeout', '제공자의 경로 응답을 확인하지 못했습니다. 잠시 후 다시 조회하세요.'],
    ]) {
      odsayScenario=scenario;
      await submit.click();
      await p.locator('.commute-mode').first().getByText(expectedText).waitFor();
      assert.equal(await p.locator('.commute-mode').nth(1).locator('.commute-time b').innerText(), '10');
    }

    // 3) 좌표·결과를 브라우저 저장소(localStorage·sessionStorage)에 저장하지 않는다.
    const stored=await p.evaluate(()=>({local:localStorage.length,session:sessionStorage.length}));
    assert.deepEqual(stored, {local:0,session:0});

    // 4) 서버 응답의 transitQuery 좌표 형식이 한국 범위를 벗어나면 클라이언트 검증에서 차단하고 ODsay를 호출하지 않는다.
    const countBeforeBad=await p.evaluate(()=>window.odsayFetches.length);
    serverMode='bad_coords';
    await submit.click();
    await p.locator('.commute-feedback').getByText('요청을 마치지 못했습니다. 연결을 확인하고 다시 시도하세요.').waitFor();
    assert.equal(await p.evaluate(()=>window.odsayFetches.length), countBeforeBad);
  } finally {await ctx.close();}
});

test('band-format notice switches copy to 가격 구간 in comparison, funding, and report views (synthetic)', async () => {
  const bandName = '101동·102동 3호 라인 11~15층';
  const bandUnit = { kind: 'band', buildings: ['101동', '102동'], lines: ['3호'], floors: { from: 11, to: 15 }, households: 3 };
  const comparison = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'));
  comparison.noticePrice.confirmedRooms[0].room = bandName;
  comparison.noticePrice.confirmedRooms[0].unit = bandUnit;
  comparison.noticePrice.confirmedRooms[0].requiredOptionsWon = '0';
  comparison.noticePrice.confirmedRooms[0].subtotalWon = '700000000';
  comparison.noticePrice.heldRooms = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: comparison });
    return route.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/#sample/saved');
    await page.getByRole('heading', { name: '가격 구간별 공고 가격' }).waitFor();
    await page.getByRole('rowheader', { name: bandName }).waitFor();
    await page.getByRole('link', { name: '내 자금', exact: true }).click();
    await page.getByRole('heading', { name: '가격 구간별 자금표' }).waitFor();
    await page.getByLabel('납부 일정을 볼 가격 구간').waitFor();
    assert.equal(await page.locator('#fund-room').inputValue(), bandName);
  } finally {
    await context.close();
  }
});

test('Q-52 groups housing types by area class in notice dialog, displays criterion & reference supply area, and reads legacy ±5% results (synthetic)', async () => {
  const directory = JSON.parse(await readFile(new URL('../../public/app/assets/directory-example.json', import.meta.url), 'utf8'));
  const baseModel = directory.notices[0].models[0];
  directory.notices[0].models = [
    { ...baseModel, modelNo: '01', houseType: '059.9926A', analysisInput: { ...baseModel.analysisInput, modelNo: '01' } },
    { ...baseModel, modelNo: '02', houseType: '084.9800A', analysisInput: { ...baseModel.analysisInput, modelNo: '02' } },
    { ...baseModel, modelNo: '03', houseType: '084.9912B', analysisInput: { ...baseModel.analysisInput, modelNo: '03' } },
  ];
  const comparison = JSON.parse(await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'));
  comparison.comparables[1].supplyAreaReference = {
    status: 'range', m2: null, minM2: '109.63', maxM2: '111.20',
    evidence: { source: 'synthetic-area-register', reference: 'comparison-b/84' },
  };
  let mode = 'q52';
  const legacyComparison = structuredClone(comparison);
  legacyComparison.conditions.area = { basis: 'supply', tolerancePercent: '5', minM2: '106.78', maxM2: '118.02' };
  for (const row of legacyComparison.comparables) {
    delete row.supplyAreaReference;
    delete row.areaClass;
    row.supplyAreaM2 = '112.50';
    row.areaDifferenceM2 = '0.10';
  }

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/assets/directory-example.json') return route.fulfill({ json: directory });
    if (url.pathname === '/app/assets/comparison-example.json') {
      return route.fulfill({ json: mode === 'legacy' ? legacyComparison : comparison });
    }
    return route.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    // 1) 공고 상세 주택형 선택: 평형별 탭(59㎡형 · 84㎡형)으로 묶이고 평형 선택 후 세부 주택형을 고른다.
    await page.goto(origin + '/#notices');
    await page.locator('button.notice-card').first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const tab59 = dialog.locator('[data-area-class-tab="59"]');
    const tab84 = dialog.locator('[data-area-class-tab="84"]');
    await tab59.waitFor();
    await tab84.waitFor();
    assert.equal(await tab59.getAttribute('aria-pressed'), 'true');
    assert.equal(await dialog.locator('[data-area-class-group="59"]').isVisible(), true);
    assert.equal(await dialog.locator('[data-area-class-group="84"]').isVisible(), false);
    await tab84.click();
    assert.equal(await tab84.getAttribute('aria-pressed'), 'true');
    assert.equal(await dialog.locator('[data-area-class-group="84"]').isVisible(), true);
    assert.equal(await dialog.locator('[data-area-class-group="59"]').isVisible(), false);
    assert.equal(await dialog.locator('[data-area-class-group="84"] input[type="radio"]').count(), 2);
    await dialog.locator('[data-area-class-group="84"] input[type="radio"]').nth(1).check();
    assert.equal(await dialog.locator('[data-action="start"]').isDisabled(), false);
    await page.keyboard.press('Escape');

    // 2) 비교 결과 화면: "비교 기준: 84㎡형" 짧은 표시, ±5% 문구 제거.
    //    참고 공급면적(단일·범위)은 카드·통계 표가 아니라 단지 상세 팝업의 값으로만 보인다(2026-12 시안).
    await page.goto(origin + '/#sample/saved');
    await page.locator('[data-comparison-criterion]').getByText('비교 기준: 84㎡형', { exact: true }).waitFor();
    assert.equal(await page.locator('.scope-panel, .comparison-table').getByText(/참고 공급/).count(), 0);
    for (const [complexId, value] of [['comparison-a', '112.50㎡'], ['comparison-b', '109.63–111.20㎡']]) {
      await page.locator(`.scope-panel button[data-open-complex="${complexId}"]`).click();
      await page.locator('#evidence-sheet .complex-criteria').getByText(value, { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#evidence-sheet[open]').waitFor({ state: 'detached' }).catch(() => {});
    }
    await page.getByRole('button', { name: '분양권', exact: true }).click();
    await page.getByRole('region', { name: '분양권 단지별 통계' }).getByText('40,500').first().waitFor();
    assert.equal(await page.locator('.scope-panel').getByText('±5%').count(), 0);

    // 3) 이전 ±5% 저장 결과도 화면에서 깨짐 없이 계속 읽힌다(읽기 호환).
    mode = 'legacy';
    await page.reload();
    // 공급면적 ±5% 기준은 펼침 없이 조건 바 개요에 바로 보인다.
    await page.locator('#analysis-conditions .condition-area').getByText('112.40㎡ (±5%)', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// Q-53·Q-54: 공고 지역 칩(확인·주소 기준·미확인), 단지명 최근 분석 제목과 평형·주택형 보조 줄, 주거전용면적 주 표시(합성 자료).
for (const width of [1440, 390]) {
  test(`region chips, complex-name recent analyses with area-class sub line and exclusive-area display at ${width}px`, async () => {
    const owner = 'c2000000-0000-4000-8000-000000000001';
    const analyses = [
      { analysisId: 'c2000000-0000-4000-8000-000000000011', runId: 'c2000000-0000-4000-8000-000000000012',
        title: '합성 청량 하이루체', status: 'completed', updatedAt: '2026-11-28T02:00:00Z',
        modelNo: '01', houseType: ' 059.9314B ', areaClass: 59 },
      { analysisId: 'c2000000-0000-4000-8000-000000000021', runId: 'c2000000-0000-4000-8000-000000000022',
        title: '합성 청량 하이루체', status: 'completed', updatedAt: '2026-11-28T01:00:00Z',
        modelNo: '03', houseType: '084.9811C', areaClass: 84 },
      { analysisId: 'c2000000-0000-4000-8000-000000000031', runId: 'c2000000-0000-4000-8000-000000000032',
        title: '공고 9900000301 · 주택형 02', status: 'completed', updatedAt: '2026-11-27T01:00:00Z',
        modelNo: '02', houseType: null, areaClass: null },
    ];
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await ctx.addInitScript(({ owner, analyses }) => {
      window.rpcCalls = [];
      const auth = { getSession: async () => ({ data: { session: { user: { id: owner, email: 'reader@example.invalid' }, access_token: 'SYNTHETIC_USER' } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) };
      const query = { select() { return this; }, eq() { return this; }, not() { return this; }, order() { return this; },
        abortSignal() { return this; }, limit: async () => ({ data: [] }), maybeSingle: async () => ({ data: null }) };
      globalThis.supabase = { createClient: () => ({ auth, from: () => query, rpc: async (name, args) => {
        window.rpcCalls.push({ name, args });
        return name === 'list_recent_analyses' ? { data: analyses, error: null } : { data: null, error: { code: '42883' } };
      } }) };
    }, { owner, analyses });
    const notice = (no, title, region) => ({
      houseManageNo: no, noticeNo: no, edition: '2026-11-20', title, kind: 'new_sale', sourceIds: ['applyhome_apt'],
      parentRegionCode: null, application: { start: '2026-11-25', end: '2026-11-27' }, applicationSegments: null,
      applicationStatus: 'upcoming', reasonCodes: [], ...region,
      checks: { schedule: 'verified', kind: 'verified', region: region.regionCode ? 'verified' : 'unverified', models: 'listed' },
      models: [{ modelNo: '01', houseType: '059.9314B', selectionBlockers: region.regionCode ? [] : ['region_unverified'], analysisInput: null }],
    });
    const directory = {
      contractVersion: 'notice-directory/v1', dataOrigin: 'collected', asOf: '2026-11-22', observedAt: '2026-11-22T01:00:00Z',
      publicationWindow: { start: '2026-10-22', end: '2026-11-22' }, counts: { open: 0, upcoming: 3, closed: 0, unknown: 0 },
      zeroStatus: { open: 'confirmed_zero', upcoming: 'not_zero', closed: 'confirmed_zero', unknown: 'confirmed_zero' },
      coverage: { sources: [{ source: 'applyhome_apt', status: 'complete' }] }, scopeIssues: [], page: { offset: 0, limit: 50, nextCursor: null },
      notices: [
        notice('9900000301', '합성 확인 지역 공고', { regionCode: '11230', regionName: '서울특별시 동대문구', addressRegion: null }),
        notice('9900000302', '합성 주소 기준 공고', { regionCode: null, regionName: null, addressRegion: '경기도 화성시' }),
        notice('9900000303', '합성 지역 미확인 공고', { regionCode: null, regionName: null, addressRegion: null }),
      ],
    };
    const saved = analyses[0];
    const olderRun = 'c2000000-0000-4000-8000-000000000042';
    const runPath = '/api/v1/analyses/' + saved.analysisId + '/runs/';
    const snapshotId = 'c2000000-0000-4000-8000-000000000099';
    let comparisonReads = 0, newsReads = 0;
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/v1/notices') return route.fulfill({ json: directory });
      if (url.pathname === runPath + saved.runId || url.pathname === runPath + olderRun) {
        const runId = url.pathname.slice(runPath.length);
        const input = runId === saved.runId ? { kind: 'snapshot', snapshotId } : {
          kind: 'notice', noticeSource: 'applyhome_apt', houseManageNo: '9900000301',
          noticeNo: '9900000301', edition: '2026-11-19', modelNo: '02',
        };
        return route.fulfill({ json: { analysisId: saved.analysisId, runId, snapshotId, status: 'finished', input } });
      }
      if (url.pathname.startsWith(runPath) && url.pathname.endsWith('/result')) comparisonReads++;
      if (url.pathname.endsWith('/' + snapshotId + '/regional-news')) {
        newsReads++;
        assert.equal(route.request().method(), 'POST');
        assert.deepEqual(route.request().postDataJSON(), { page: 1 });
        return route.fulfill({
          json: { contractVersion: 'regional-news/v1', analysisId: saved.analysisId, snapshotId, status: 'region_unverified', search: null },
        });
      }
      return route.continue();
    });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + '/#notices');
      const card = (title) => page.locator('button.notice-card').filter({ hasText: title });
      await card('합성 주소 기준 공고').waitFor();
      const verified = card('합성 확인 지역 공고').locator('.region-chip');
      assert.equal(await verified.getAttribute('class'), 'region-chip region-chip-verified');
      assert.equal((await verified.innerText()).trim(), '서울특별시 동대문구');
      const address = card('합성 주소 기준 공고').locator('.region-chip');
      assert.equal(await address.getAttribute('class'), 'region-chip region-chip-address');
      assert.match(await address.innerText(), /경기도 화성시\s*주소 기준/);
      const unknown = card('합성 지역 미확인 공고').locator('.region-chip');
      assert.equal(await unknown.getAttribute('class'), 'region-chip region-chip-unknown');
      assert.equal((await unknown.innerText()).trim(), '지역 미확인');

      // 공고 상세의 소재지도 같은 칩이며, 주택형은 평형·전용면적을 주 표시로 보인다.
      await card('합성 주소 기준 공고').click();
      const dialog = page.getByRole('dialog');
      assert.match(await dialog.locator('.detail-list .region-chip').innerText(), /경기도 화성시\s*주소 기준/);
      assert.equal((await dialog.locator('.model-option-area').first().innerText()).trim(), '59㎡형 · 전용 59.9314㎡');
      await page.keyboard.press('Escape');

      // 최근 분석은 단지명 제목 아래 평형·주택형 보조 줄로 같은 단지의 분석을 구분한다(바깥 공백 무시).
      if (width >= 1024) {
        const rail = page.locator('.rail-history');
        await rail.getByText('59㎡형 · 059.9314B').waitFor();
        const links = await rail.locator('.rail-history-link').allInnerTexts();
        assert.deepEqual(links.map((x) => x.replace(/\s+/g, ' ').trim()), [
          '합성 청량 하이루체 59㎡형 · 059.9314B',
          '합성 청량 하이루체 84㎡형 · 084.9811C',
          '공고 9900000301 · 주택형 02 모델 02',
        ]);
      }
      await page.goto(origin + '/#analyses');
      const items = page.locator('.history-item');
      await items.first().waitFor();
      assert.equal((await items.nth(0).locator('.history-area').innerText()).trim(), '59㎡형 · 059.9314B');
      assert.equal((await items.nth(1).locator('.history-area').innerText()).trim(), '84㎡형 · 084.9811C');
      assert.deepEqual(await page.evaluate(() => window.rpcCalls.filter((c) => c.name === 'list_recent_analyses').map((c) => c.args)).then((a) => a[0]), { p_limit: 30 });

      // 뉴스 탭에 바로 들어가도 본인 실행의 저장된 평형을 표시한다. 가격은 표시하지 않는다.
      await page.goto(origin + '/#run/' + saved.analysisId + '/' + saved.runId + '/news');
      const summary = page.getByRole('region', { name: '선택한 집' });
      await summary.getByText(saved.title, { exact: true }).waitFor();
      assert.match(await summary.innerText(), /59㎡형 · 전용 59\.9314㎡/);
      assert.equal(await summary.locator('.selection-price').count(), 0);
      await page.getByText('공고 소재지 확인 필요', { exact: true }).waitFor();
      assert.equal(newsReads, 1);

      // 같은 분석의 다른 실행이나 공고번호가 같은 다른 회차에서 주택형을 가져오지 않는다.
      await page.goto(origin + '/#run/' + saved.analysisId + '/' + olderRun + '/news');
      await summary.getByText('모델 02', { exact: true }).waitFor();
      await page.getByText('공고 소재지 확인 필요', { exact: true }).waitFor();
      assert.equal(await summary.locator('.selection-area').count(), 0);
      assert.equal(await summary.getByRole('link', { name: '다른 공고 보기' }).getAttribute('href'), '#notices');
      // 결과 조회는 조건 바 요약을 자동으로 채우는 실행별 1회뿐이며 가격은 표시하지 않는다.
      for (let i = 0; i < 50 && comparisonReads < 2; i++) await page.waitForTimeout(20);
      assert.equal(comparisonReads, 2);
      assert.equal(await page.locator('hc-notice-prices, .selection-price').count(), 0);
      assert.equal(newsReads, 2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}

// 분석 상단 공통 영역: 분석 조건은 일반 텍스트, 탭 전환은 탭 바 위치·포커스를 유지한다(합성 자료).
const analysisTabNames = ['가격 비교', '내 자금', '출퇴근', '지역 뉴스', '보고서'];

async function tabBarState(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('.analysis-context .analysis-tabs');
    const current = document.querySelector('.analysis-tabs a[aria-current="page"]');
    return {
      top: bar.getBoundingClientRect().top,
      scrollY: window.scrollY,
      current: current?.textContent.trim() ?? null,
      focused: Boolean(current) && document.activeElement === current,
      activeTag: document.activeElement?.tagName ?? null,
      conditionHeight: document.querySelector('.analysis-context .condition-bar').getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

async function settleFrames(page, wait = 120) {
  await page.waitForTimeout(wait);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

// 가격 비교 탭에서 중간(탭 바가 아직 고정되기 전) 또는 깊은(sticky 고정) 위치로 스크롤한다.
async function scrollComparison(page, depth) {
  const result = await page.evaluate(depth => {
    const ctx = document.querySelector('.analysis-context');
    const stickyTop = parseFloat(getComputedStyle(ctx).top) || 0;
    window.scrollTo({ top: 0, behavior: 'instant' });
    const naturalTop = ctx.getBoundingClientRect().top;
    const trigger = Math.max(0, naturalTop - stickyTop);
    const max = document.documentElement.scrollHeight - innerHeight;
    const y = depth === 'middle' ? Math.floor(trigger / 2) : Math.min(max, Math.ceil(trigger) + 700);
    window.scrollTo({ top: y, behavior: 'instant' });
    return { y: window.scrollY, trigger, max, sticky: Math.abs(ctx.getBoundingClientRect().top - stickyTop) < 1 };
  }, depth);
  assert.ok(result.y > 0, `스크롤 위치가 0보다 커야 합니다: ${JSON.stringify(result)}`);
  if (depth === 'deep') {
    assert.ok(result.y > result.trigger + 100, `가격 비교 탭이 sticky 깊이까지 길어야 합니다: ${JSON.stringify(result)}`);
    assert.equal(result.sticky, true);
  }
  await settleFrames(page, 30);
  return result;
}

async function expectTabSwitch(page, label, target, perform, { from = null } = {}) {
  const before = await tabBarState(page);
  if (from) assert.equal(before.current, from, label);
  await perform();
  await page.waitForFunction(name =>
    document.querySelector('.analysis-tabs a[aria-current="page"]')?.textContent.trim() === name, target);
  await settleFrames(page);
  const after = await tabBarState(page);
  const detail = `${label}: ${JSON.stringify({ before, after })}`;
  assert.ok(Math.abs(after.top - before.top) <= 2, '탭 바 위치가 유지되어야 합니다 — ' + detail);
  assert.equal(after.focused, true, '새 탭에 포커스가 있어야 합니다 — ' + detail);
  if (before.scrollY > 0) assert.ok(after.scrollY > 0, '페이지 최상단으로 튀지 않아야 합니다 — ' + detail);
  assert.equal(after.overflow, false, detail);
  return { before, after };
}

const tabLink = (page, name) => page.locator('.analysis-tabs a').filter({ hasText: new RegExp('^' + name + '$') });

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`분석 조건은 일반 텍스트이고 탭 전환이 탭 바 위치·포커스를 유지한다 at ${width}px (합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    const sample = (await comparisonWithPriceRows()).json.result;
    // 긴 지역명과 긴 계약 기간도 잘리지 않아야 한다(합성 값).
    sample.regionDecision.priority.name = '경기도 화성시 동탄출장소 청계동';
    sample.regionDecision.priority.conclusion = 'held';
    sample.regionDecision.priority.unresolvedRows = 1;
    Object.assign(sample.conditions.period, { start: '2025-11-28', end: '2026-11-27' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      return url.pathname === '/app/assets/comparison-example.json' ? route.fulfill({ json: sample }) : route.continue();
    });
    try {
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/#sample/saved');
      await page.locator('hc-notice-prices [data-price-page-status]').waitFor();

      // 1) 분석 조건은 버튼·details가 아닌 일반 텍스트이며, 필터 아이콘은 조건 변경 버튼에만 있다.
      const bar = page.locator('.analysis-context .condition-bar');
      assert.equal(await bar.evaluate(el => el.tagName), 'SECTION');
      const key = bar.locator('.condition-key');
      assert.equal(await key.innerText(), '분석 조건');
      assert.equal(await key.evaluate(el => el.tagName), 'SPAN');
      assert.equal(await key.locator('svg').count(), 0);
      assert.equal(await page.locator('.analysis-context details, .analysis-context summary, [data-action="toggle-condition-details"], #condition-details').count(), 0);
      assert.equal(await page.locator('.analysis-context use[href$="#chevron-down"], .selection-change svg').count(), 0);
      const visibleIcons = await bar.locator('svg:visible').evaluateAll(icons => icons.map(svg =>
        [svg.querySelector('use')?.getAttribute('href')?.split('#')[1], svg.closest('button')?.dataset.action ?? null]));
      assert.deepEqual(visibleIcons, [['sliders-horizontal', 'edit-conditions']]);
      const editButton = page.getByRole('button', { name: '조건 변경', exact: true });
      await editButton.click();
      await page.locator('#condition-editor-dialog[open]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#condition-editor-dialog[open]').waitFor({ state: 'detached' });

      // 2) 상단 비교 기준은 짧게, 긴 지역명·계약 기간은 잘리지 않고 가로 넘침이 없다.
      const overview = page.locator('#analysis-conditions');
      assert.equal(await overview.locator('.condition-area strong').innerText(), '84㎡형');
      assert.equal(await overview.getByText('(전용면적 정수부)').count(), 0);
      assert.equal(await overview.locator('.condition-scope strong').innerText(), '경기도 화성시 동탄출장소 청계동 · 판정 보류');
      assert.equal(await overview.locator('.condition-period strong').innerText(), '2025.11.28 – 2026.11.27');
      for (const cls of ['condition-notice', 'condition-model', 'condition-scope', 'condition-period', 'condition-area']) {
        const box = await overview.locator('.' + cls).evaluate(el => {
          const strong = el.querySelector('strong');
          const rect = el.getBoundingClientRect();
          return { visible: rect.width > 0 && getComputedStyle(el).display !== 'none',
            clipped: strong.scrollWidth > strong.clientWidth + 1, right: rect.right, inner: innerWidth };
        });
        assert.equal(box.visible, true, cls);
        assert.equal(box.clipped, false, cls);
        assert.ok(box.right <= box.inner, cls);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const headHeight = await page.locator('.analysis-context .condition-head').evaluate(el => el.getBoundingClientRect().height);
      assert.ok(headHeight >= (width > 760 ? 50 : 44) - 0.5, String(headHeight));

      // 3) 긴 탭 ↔ 짧은 탭 전환(클릭·화살표·Home·End·Enter·Space): 탭 바 위치와 포커스를 유지한다.
      const conditionHeights = new Set();
      for (const depth of ['middle', 'deep']) {
        await scrollComparison(page, depth);
        let r = await expectTabSwitch(page, depth + ' 클릭 → 출퇴근', '출퇴근', () => tabLink(page, '출퇴근').click(), { from: '가격 비교' });
        conditionHeights.add(r.before.conditionHeight).add(r.after.conditionHeight);
        await expectTabSwitch(page, depth + ' 클릭 → 가격 비교', '가격 비교', () => tabLink(page, '가격 비교').click());

        await scrollComparison(page, depth);
        await tabLink(page, '가격 비교').evaluate(el => el.focus({ preventScroll: true }));
        r = await expectTabSwitch(page, depth + ' ArrowRight → 내 자금', '내 자금', () => page.keyboard.press('ArrowRight'));
        conditionHeights.add(r.after.conditionHeight);
        await expectTabSwitch(page, depth + ' ArrowLeft → 가격 비교', '가격 비교', () => page.keyboard.press('ArrowLeft'));

        await scrollComparison(page, depth);
        await tabLink(page, '가격 비교').evaluate(el => el.focus({ preventScroll: true }));
        r = await expectTabSwitch(page, depth + ' End → 보고서', '보고서', () => page.keyboard.press('End'));
        conditionHeights.add(r.after.conditionHeight);
        await expectTabSwitch(page, depth + ' Home → 가격 비교', '가격 비교', () => page.keyboard.press('Home'));

        await scrollComparison(page, depth);
        await tabLink(page, '지역 뉴스').evaluate(el => el.focus({ preventScroll: true }));
        r = await expectTabSwitch(page, depth + ' Enter → 지역 뉴스', '지역 뉴스', () => page.keyboard.press('Enter'));
        conditionHeights.add(r.after.conditionHeight);
        await tabLink(page, '가격 비교').evaluate(el => el.focus({ preventScroll: true }));
        await expectTabSwitch(page, depth + ' Space → 가격 비교', '가격 비교', () => page.keyboard.press(' '));
        await scrollComparison(page, depth);
        await tabLink(page, '내 자금').evaluate(el => el.focus({ preventScroll: true }));
        await expectTabSwitch(page, depth + ' Space → 내 자금', '내 자금', () => page.keyboard.press(' '));
        // 현재 탭에서 Space를 눌러도 페이지가 스크롤되지 않고 포커스가 남는다.
        const still = await tabBarState(page);
        await page.keyboard.press(' ');
        await settleFrames(page, 60);
        const stillAfter = await tabBarState(page);
        assert.ok(Math.abs(stillAfter.scrollY - still.scrollY) <= 1 && stillAfter.focused, JSON.stringify({ still, stillAfter }));
        await expectTabSwitch(page, depth + ' 클릭 복귀', '가격 비교', () => tabLink(page, '가격 비교').click());
      }
      // 조건 변경 버튼이 있는 탭과 없는 탭에서 조건 바 높이가 같다.
      assert.equal(conditionHeights.size, 1, JSON.stringify([...conditionHeights]));
      assert.equal(await tabLink(page, '내 자금').getAttribute('role'), null);
      assert.equal(await tabLink(page, '내 자금').getAttribute('tabindex'), null);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  test(`인증 실행의 해시 이동·뒤로/앞으로·지연 근거 재렌더에서도 탭 바와 가격표 상태를 유지한다 at ${width}px (합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    const comparison = await comparisonWithPriceRows();
    const rooms = comparison.json.result.noticePrice.confirmedRooms;
    const evidence = Promise.withResolvers();
    try {
      await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : comparison);
      await context.route('**' + retryRunPath + '/evidence', async route => {
        await evidence.promise;
        await route.fulfill({ json: { ...retryRun, contractVersion: 'comparison-evidence-detail/v1',
          priceBreakdowns: rooms.map(room => ({ room: room.room, salePrice: { won: room.salePriceWon, items: [] } })) } }).catch(() => {});
      });
      await context.route('**' + retryRunPath + '/conversation', route => route.fulfill({ json: { ...retryRun,
        contractVersion: 'analysis-conversation/v1', turns: [], previousRunId: null, hasEarlier: false } }));
      await context.route('**' + retryRunPath + '/upload-supplement', route => route.fulfill(temporaryReadError));
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/' + retryRunHash);
      const prices = page.locator('hc-notice-prices');
      const sort = prices.getByRole('button', { name: '합계 정렬' });
      await prices.locator('[data-price-page-status]').waitFor();
      await page.getByRole('heading', { name: '공고 PDF 보완 상태를 불러오지 못했습니다' }).waitFor();
      await prices.locator('[data-price-filter="101"]').click();
      await sort.click();
      assert.equal(await page.locator('.analysis-context .condition-key').evaluate(el => el.tagName), 'SPAN');

      // 지연 근거 도착 재렌더: 같은 탭이면 스크롤·탭 바·포커스·가격표 선택이 그대로다.
      await scrollComparison(page, 'deep');
      await tabLink(page, '가격 비교').evaluate(el => el.focus({ preventScroll: true }));
      const beforeEvidence = await tabBarState(page);
      evidence.resolve();
      await prices.locator('.notice-price-components').first().waitFor({ state: 'attached' });
      await settleFrames(page);
      const afterEvidence = await tabBarState(page);
      assert.ok(Math.abs(afterEvidence.top - beforeEvidence.top) <= 2, JSON.stringify({ beforeEvidence, afterEvidence }));
      assert.ok(Math.abs(afterEvidence.scrollY - beforeEvidence.scrollY) <= 2, JSON.stringify({ beforeEvidence, afterEvidence }));
      assert.equal(afterEvidence.focused, true);
      assert.equal(await pressedBuilding(prices), '101');
      assert.equal(await sort.innerText(), '합계 높은 순');

      // 해시 라우팅으로 짧은 탭 이동.
      await expectTabSwitch(page, '해시 → 출퇴근', '출퇴근',
        () => page.evaluate(hash => { location.hash = hash; }, retryRunHash + '/commute'), { from: '가격 비교' });
      const commuteHeight = (await tabBarState(page)).conditionHeight;
      assert.equal(commuteHeight, afterEvidence.conditionHeight, '조건 요약 캐시로 조건 바 높이가 같아야 합니다');
      assert.match(await page.locator('#analysis-conditions').innerText(), /84㎡형/);
      // 뒤로가기: 가격 비교로 돌아오며 다른 탭을 다녀왔으므로 가격표 선택은 초기화된다(PR #24).
      await expectTabSwitch(page, '뒤로가기 → 가격 비교', '가격 비교', () => page.goBack());
      await prices.locator('[data-price-page-status]').getByText(/ \/ 9개$/).waitFor();
      assert.equal(await pressedBuilding(prices), '');
      assert.equal(await sort.innerText(), '합계 낮은 순');
      // 깊게 스크롤한 뒤 앞으로가기: 짧은 탭에서도 탭 바가 튀지 않는다.
      await scrollComparison(page, 'deep');
      await expectTabSwitch(page, '앞으로가기 → 출퇴근', '출퇴근', () => page.goForward());
      await expectTabSwitch(page, '클릭 → 내 자금', '내 자금', () => tabLink(page, '내 자금').click());
      await expectTabSwitch(page, '뒤로가기 → 출퇴근', '출퇴근', () => page.goBack());
      await expectTabSwitch(page, '클릭 → 가격 비교', '가격 비교', () => tabLink(page, '가격 비교').click());
      // 같은 탭 재렌더(실거래 종류 전환)에서는 가격표 선택과 탭 바 위치를 유지한다.
      await prices.locator('[data-price-filter="101"]').click();
      await scrollComparison(page, 'deep');
      const beforeRerender = await tabBarState(page);
      await page.getByRole('button', { name: '분양권', exact: true }).click();
      await settleFrames(page);
      const afterRerender = await tabBarState(page);
      assert.ok(Math.abs(afterRerender.top - beforeRerender.top) <= 2, JSON.stringify({ beforeRerender, afterRerender }));
      assert.equal(await pressedBuilding(prices), '101');
      assert.deepEqual(errors, []);
    } finally {
      evidence.resolve();
      await context.close();
    }
  });
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`주변 실거래 비교표 개편(선택기 숨김·6열 정렬 불변·실거래 근거 펼침·상태 유지)을 ${width}x${height}에서 검증한다 (합성 자료)`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    const singleSale = (await retryComparison()).json.result;
    singleSale.conditions.tradeKinds = ['sale'];
    singleSale.tradeKinds = { sale: singleSale.tradeKinds.sale };
    singleSale.comparables[0].supplyAreaReference = { status: 'missing', m2: null, minM2: null, maxM2: null, evidence: null };
    singleSale.comparables[0].distance = {
      ...singleSale.comparables[0].distance,
      targetAddressBasis: 'parcel_address',
      candidateAddressBasis: 'road_address',
    };
    singleSale.comparables[0].tradeStats.sale = {
      status: 'confirmed',
      priceMeaning: 'sale_transaction_amount',
      count: 3,
      minWon: '840000000',
      medianWon: '890000000',
      maxWon: '1045000000',
      smallSample: false,
      observations: [
        { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 1, position: 1, contractDate: '2026-10-20', exclusiveAreaM2: '84.00', floor: '7', buildYear: null, collectedAt: '2026-11-10T01:00:02Z', won: '840000000' },
        { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 1, position: 2, contractDate: '2026-10-15', exclusiveAreaM2: '84.00', floor: '11', buildYear: null, collectedAt: '2026-11-10T01:00:02Z', won: '890000000' },
        { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 1, position: 3, contractDate: '2026-10-08', exclusiveAreaM2: '84.00', floor: null, buildYear: null, collectedAt: '2026-11-10T01:00:02Z', won: '1045000000' },
      ],
    };
    singleSale.comparables[1].selectionReason = 'manual_replacement';
    singleSale.comparables[1].tradeStats = {
      sale: {
        status: 'provisional',
        priceMeaning: 'sale_transaction_amount',
        count: 1,
        minWon: '720000000',
        medianWon: '720000000',
        maxWon: '720000000',
        smallSample: true,
        observations: [
          { recordId: 'col-apt_trade-99999-202610', source: 'apt_trade', page: 1, position: 4, contractDate: '2026-10-03', exclusiveAreaM2: '84.50', floor: '5', buildYear: null, collectedAt: '2026-11-10T01:00:02Z', won: '720000000' },
        ],
      },
    };
    singleSale.comparables.push({
      ...structuredClone(singleSale.comparables[1]),
      complexId: 'comparison-c',
      name: '합성 비교 C',
      rank: 3,
      selectionReason: 'straight_line_distance',
      tradeStats: {},
    });
    singleSale.targetReferences = [
      {
        ...structuredClone(singleSale.comparables[0]),
        complexId: 'target',
        name: '합성 가람 아파트',
        rank: null,
        selectionReason: 'target_complex',
      },
    ];

    const multiKinds = structuredClone(singleSale);
    multiKinds.conditions.tradeKinds = ['sale', 'presale_right', 'occupancy_right'];
    multiKinds.tradeKinds = {
      sale: singleSale.tradeKinds.sale,
      presale_right: { conclusion: 'candidates_found', confirmedCandidateCount: 1, unresolvedRows: 0, collectionStatus: 'complete', recordIds: [], displayedCandidateCount: 1 },
      occupancy_right: { conclusion: 'normal_zero', confirmedCandidateCount: 0, unresolvedRows: 0, collectionStatus: 'complete', recordIds: [], displayedCandidateCount: 0 },
    };
    multiKinds.comparables[0].tradeStats.presale_right = {
      status: 'confirmed',
      priceMeaning: 'reported_rights_transaction_amount',
      count: 1,
      minWon: '610000000',
      medianWon: '610000000',
      maxWon: '610000000',
      smallSample: true,
      observations: [
        { recordId: 'col-apt_rights-99999-202610', source: 'apt_rights', page: 1, position: 1, contractDate: '2026-10-12', exclusiveAreaM2: '84.00', floor: '9', buildYear: null, collectedAt: '2026-11-10T01:00:01Z', won: '610000000' },
      ],
    };

    let currentSample = singleSale;
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/app/assets/comparison-example.json') return route.fulfill({ json: currentSample });
      return route.continue();
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(origin + '/#sample/saved');

      const market = page.locator('.market-panel');
      await market.waitFor();
      // 1) 매매 단일 유형에서는 거래 유형 선택기 미노출
      assert.equal(await market.locator('.trade-selector').count(), 0);

      // 2) 6열 머리글, 공고 소계 차트 유지·표 제거, 단지명 일반 텍스트, 불필요 요소 제거
      const statsRegion = market.getByRole('region', { name: '아파트 매매 단지별 통계' });
      const statsTable = statsRegion.locator('table.comparison-table');
      assert.deepEqual(
        await statsTable.locator('> thead > tr > th').allTextContents(),
        ['단지', '거래 근거', '건수', '최저', '중위', '최고'],
      );
      assert.equal(await market.locator('.market-chart .notice-series').count(), 1);
      assert.equal(await statsTable.locator('.notice-price-row').count(), 0);
      assert.equal(await statsTable.locator('.complex-row-trigger, .complex-row-hint, [data-open-complex]').count(), 0);
      assert.equal(await statsTable.locator('.trade-complex-name').count(), 3);
      assert.equal(await statsTable.locator('.manual-replace-tag').textContent(), '직접 교체');
      assert.equal(await market.locator('.trade-note, .market-row-toggle, .trade-source').count(), 0);
      const marketText = await market.innerText();
      assert.doesNotMatch(marketText, /참고 공급 없음|공고 지번 기준 직선거리|거래 내역/);
      assert.equal(await statsTable.getByText('확정', { exact: true }).count(), 0);
      assert.equal((await market.locator('.table-heading span').first().innerText()).trim(), '단위 만 원');

      // 5-a) 소표본·잠정·미확인 유지 및 대상 단지 자체 거래 표 확인
      const rowA = statsTable.locator('> tbody > tr.trade-data-row').nth(0);
      const rowB = statsTable.locator('> tbody > tr.trade-data-row').nth(1);
      const rowC = statsTable.locator('> tbody > tr.trade-data-row').nth(2);
      assert.equal(await rowA.locator('button.trade-evidence-toggle').count(), 1);
      assert.equal(await rowB.locator('button.trade-evidence-toggle').count(), 1);
      await rowB.getByText('잠정', { exact: true }).waitFor();
      await rowB.getByText('소표본', { exact: true }).waitFor();
      await rowC.getByText('미확인', { exact: true }).waitFor();
      assert.equal(await rowC.locator('button.trade-evidence-toggle').count(), 0);

      // 대상 단지 자체 거래 표와 ID 중복 없음 확인
      const allToggleTargets = await market.locator('button.trade-evidence-toggle').evaluateAll(
        nodes => nodes.map(node => node.getAttribute('data-trade-evidence-toggle')),
      );
      assert.equal(new Set(allToggleTargets).size, allToggleTargets.length);

      // 3~4) 펼치기 전후 열 width·숫자 셀 right 좌표 차이 <= 1px, colspan="6" 전체 너비, 제목 없음, 3열, 클릭·Enter·Space 토글
      const measureRow = () => statsTable.evaluate(table => {
        const row = table.querySelector('tbody > tr.trade-data-row');
        const cells = [...row.children].map(cell => {
          const rect = cell.getBoundingClientRect();
          return { width: rect.width, right: rect.right };
        });
        return { tableWidth: table.getBoundingClientRect().width, cells };
      });
      const before = await measureRow();
      const toggleA = rowA.locator('button.trade-evidence-toggle');
      assert.equal(await toggleA.getAttribute('aria-expanded'), 'false');

      // 클릭으로 펼침
      await toggleA.click();
      assert.equal(await toggleA.getAttribute('aria-expanded'), 'true');
      const detailRowA = statsTable.locator(`#${await toggleA.getAttribute('aria-controls')}`);
      assert.equal(await detailRowA.evaluate(node => node.hidden), false);
      assert.equal(await detailRowA.locator('> td').getAttribute('colspan'), '6');
      assert.equal(await detailRowA.locator('h1, h2, h3, h4, h5, h6').count(), 0);
      const innerTable = detailRowA.locator('table.trade-transactions-table');
      assert.deepEqual(await innerTable.locator('thead th').allTextContents(), ['계약일', '층', '금액']);
      assert.deepEqual(
        await innerTable.locator('tbody tr').first().locator('td').allTextContents(),
        ['2026.10.20', '7층', '84,000'],
      );
      assert.deepEqual(
        await innerTable.locator('tbody tr').nth(2).locator('td').allTextContents(),
        ['2026.10.08', '—', '104,500'],
      );

      const after = await measureRow();
      const detailCellWidth = await detailRowA.locator('> td').evaluate(td => td.getBoundingClientRect().width);
      assert.ok(Math.abs(detailCellWidth - after.tableWidth) <= 1, `colspan width mismatch: ${detailCellWidth} vs ${after.tableWidth}`);
      for (let i = 0; i < before.cells.length; i++) {
        assert.ok(
          Math.abs(after.cells[i].width - before.cells[i].width) <= 1,
          `col ${i} width shifted at ${width}px: ${before.cells[i].width} -> ${after.cells[i].width}`,
        );
      }
      for (let i = 2; i < before.cells.length; i++) {
        assert.ok(
          Math.abs(after.cells[i].right - before.cells[i].right) <= 1,
          `numeric col ${i} right shifted at ${width}px: ${before.cells[i].right} -> ${after.cells[i].right}`,
        );
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      // 키보드 Enter / Space로 닫고 다시 열기
      await toggleA.focus();
      await page.keyboard.press('Enter');
      assert.equal(await toggleA.getAttribute('aria-expanded'), 'false');
      assert.equal(await detailRowA.evaluate(node => node.hidden), true);
      await page.keyboard.press('Space');
      assert.equal(await toggleA.getAttribute('aria-expanded'), 'true');
      assert.equal(await detailRowA.evaluate(node => node.hidden), false);
      await toggleA.click();
      assert.equal(await toggleA.getAttribute('aria-expanded'), 'false');

      // 여러 거래 유형에서는 선택기 노출·전환 및 정상 0건 배지 유지
      currentSample = multiKinds;
      await page.reload();
      await market.locator('.trade-selector').waitFor();
      assert.deepEqual(
        await market.locator('.trade-selector button').allTextContents(),
        ['아파트 매매', '분양권', '입주권'],
      );
      await market.locator('.trade-summary').getByText('입주권 · 해당 범위 0건', { exact: true }).waitFor();
      await market.locator('.trade-selector button', { hasText: '분양권' }).click();
      assert.equal(await market.locator('.trade-selector button[data-trade-kind="presale_right"]').getAttribute('aria-pressed'), 'true');
      await market.getByRole('region', { name: '분양권 단지별 통계' }).getByText('61,000').first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    } finally {
      await context.close();
    }
  });
}

test('지연된 /evidence 재렌더 시 실거래 근거 펼침과 버튼 포커스를 유지하고 탭 이동 시 초기화한다 (합성 자료)', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const comparison = await comparisonWithPriceRows();
  const rooms = comparison.json.result.noticePrice.confirmedRooms;
  const evidence = Promise.withResolvers();
  try {
    await installRunReadFixture(context, ({ part }) => part === 'status' ? retryRunState('finished') : comparison);
    await context.route('**' + retryRunPath + '/evidence', async route => {
      await evidence.promise;
      await route.fulfill({
        json: {
          ...retryRun,
          contractVersion: 'comparison-evidence-detail/v1',
          priceBreakdowns: rooms.map(room => ({ room: room.room, salePrice: { won: room.salePriceWon, items: [] } })),
        },
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + '/' + retryRunHash);

    const toggle = page.locator('button.trade-evidence-toggle').first();
    await toggle.waitFor();
    const toggleId = await toggle.getAttribute('data-trade-evidence-toggle');
    await toggle.click();
    await toggle.focus();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator(`#${toggleId}`).evaluate(node => node.hidden), false);

    evidence.resolve();
    await page.locator('hc-notice-prices .notice-price-components').first().waitFor({ state: 'attached' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator(`#${toggleId}`).evaluate(node => node.hidden), false);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-trade-evidence-toggle')), toggleId);

    await page.getByRole('link', { name: '내 자금', exact: true }).click();
    await page.locator('hc-notice-prices').waitFor({ state: 'detached' });
    await page.getByRole('link', { name: '가격 비교', exact: true }).click();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator(`#${toggleId}`).evaluate(node => node.hidden), true);
  } finally {
    evidence.resolve();
    await context.close();
  }
});

for (const { width, height, pageSize } of [
  { width: 1440, height: 900, pageSize: 5 },
  { width: 390, height: 844, pageSize: 3 },
]) {
  test(`호실·구간 공고 가격 목록, 단일 공고 원문 버튼, 단지 주요정보, 1열 유지 및 보고서 근거를 검증한다 (${width}x${height}, 합성 자료)`, async () => {
    const baseComparison = JSON.parse(
      await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'),
    );
    const baseEvidence = JSON.parse(
      await readFile(new URL('../../public/app/assets/comparison-evidence-example.json', import.meta.url), 'utf8'),
    );
    const bandSpecs = [
      { room: '101동 6호 라인 · 11~15층', buildings: ['101동'], sale: '833830975', options: '17550000', subtotal: '851380975' },
      { room: '101동 6호 라인 · 16~20층', buildings: ['101동'], sale: '850000000', options: '0', subtotal: '850000000' },
      { room: '101동 6호 라인 · 6~10층', buildings: ['101동'], sale: '820000000', options: '10000000', subtotal: '830000000' },
      { room: '102동 1호 라인 · 1~5층', buildings: ['102동'], sale: '810000000', options: '12000000', subtotal: '822000000' },
      { room: '102동 1호 라인 · 6~10층', buildings: ['102동'], sale: '840000000', options: '15000000', subtotal: '855000000' },
      { room: '102동 1호 라인 · 11~15층', buildings: ['102동'], sale: '860000000', options: '15000000', subtotal: '875000000' },
    ];
    let scenario = 'band-multi';
    const makeScenarioComparison = () => {
      const data = structuredClone(baseComparison);
      if (scenario === 'band-multi') {
        const refSale = data.noticePrice.confirmedRooms[0].evidence.salePrice;
        const refOpt = data.noticePrice.confirmedRooms[0].evidence.requiredOptions;
        data.noticePrice = {
          status: 'confirmed',
          scope: 'confirmed_rooms',
          basis: 'sale_price_plus_required_options',
          room: null,
          won: null,
          minWon: '822000000',
          maxWon: '875000000',
          confirmedRooms: bandSpecs.map((item) => ({
            room: item.room,
            unit: { kind: 'band', buildings: item.buildings },
            salePriceWon: item.sale,
            requiredOptionsWon: item.options,
            subtotalWon: item.subtotal,
            evidence: { salePrice: refSale, requiredOptions: refOpt },
          })),
          heldRooms: [{ room: '102동 2호 라인 · 16~20층', unit: { kind: 'band', buildings: ['102동'] }, reasons: ['required_options_unverified'] }],
          reasons: [],
        };
      } else if (scenario === 'single-not-found') {
        data.noticePrice = {
          ...data.noticePrice,
          minWon: '710000000',
          maxWon: '710000000',
          confirmedRooms: [data.noticePrice.confirmedRooms[0]],
          heldRooms: [],
        };
      } else if (scenario === 'unverified-partial') {
        data.noticePrice = {
          status: 'held',
          scope: 'confirmed_rooms',
          basis: 'sale_price_plus_required_options',
          room: null,
          won: null,
          minWon: null,
          maxWon: null,
          confirmedRooms: [],
          heldRooms: [],
          reasons: ['no_confirmed_room_subtotal'],
        };
      }
      return data;
    };
    const makeScenarioEvidence = () => {
      const bundle = structuredClone(baseEvidence);
      const saved = bundle.savedEvidence;
      const sampleBreakdown = saved.priceBreakdowns?.[0];
      if (scenario === 'band-multi' && sampleBreakdown) {
        saved.priceBreakdowns = bandSpecs.map((item) => ({
          ...structuredClone(sampleBreakdown),
          room: item.room,
          salePrice: { ...structuredClone(sampleBreakdown.salePrice), won: item.sale },
          requiredOptions: { ...structuredClone(sampleBreakdown.requiredOptions), won: item.options },
          subtotalCrosscheck: { kind: 'notice_grand_total', evidence: sampleBreakdown.salePrice.evidence },
        }));
      } else if (scenario === 'single-not-found') {
        saved.complexInfo = { status: 'not_found', evidence: null, fields: [], schedule: [], inquiry: null };
      } else if (scenario === 'unverified-partial') {
        saved.complexInfo = { ...saved.complexInfo, status: 'partial' };
      }
      return bundle;
    };

    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith('/comparison-example.json')) return route.fulfill({ json: makeScenarioComparison() });
      if (url.pathname.endsWith('/comparison-evidence-example.json')) return route.fulfill({ json: makeScenarioEvidence() });
      return route.continue();
    });

    try {
      const page = await ctx.newPage();
      const errors = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', (err) => errors.push(err.message));

      // 1) 구간형 공고 가격 목록 + 동 필터 + 합계 정렬 + 페이지 번호(1 / 2) + 구성 펼침 + 정확한 원 단위
      await page.goto(origin + '/#sample/saved');
      const pricePanel = page.locator('.price-panel');
      await pricePanel.getByRole('heading', { name: '가격 구간별 공고 가격' }).waitFor();
      assert.equal(await page.locator('.result-evidence').count(), 0);
      assert.equal(await pricePanel.locator('.price-list-summary small').innerText(), '분양가 + 필수 옵션 · 세금·등기 비용 별도');
      await pricePanel.locator('[data-price-summary]').getByText('가격이 확인된 대상 6개 · 8억 2,200만 원 – 8억 7,500만 원', { exact: true }).waitFor();
      assert.equal(await pricePanel.locator('[data-price-page-number]').innerText(), '1 / 2');

      // 101동 필터 + 정확한 한국어 원 단위(8억 3,383만 975원, 1,755만 원, 0원) 및 title 원 단위 확인
      await pricePanel.locator('[data-price-filter="101"]').click();
      const lineRow = pricePanel.locator('[data-price-row][data-room-key="101동 6호 라인 · 11~15층"]');
      await lineRow.waitFor();
      assert.equal(await lineRow.locator('td[data-price-value="분양가"]').innerText(), '8억 3,383만 975원');
      assert.equal(await lineRow.locator('td[data-price-value="분양가"]').getAttribute('title'), '833,830,975원');
      assert.equal(await lineRow.locator('td[data-price-value="필수 옵션"]').innerText(), '1,755만 원');
      assert.equal(await lineRow.locator('td[data-price-value="합계"]').innerText(), '8억 5,138만 975원');
      const zeroOptRow = pricePanel.locator('[data-price-row][data-room-key="101동 6호 라인 · 16~20층"]');
      assert.equal(await zeroOptRow.locator('td[data-price-value="필수 옵션"]').innerText(), '0원');

      // 정렬 전환 및 전체 복원 후 페이지 이동(1 / 2 -> 2 / 2) 확인
      await pricePanel.getByRole('button', { name: '합계 정렬' }).click();
      assert.equal(await pricePanel.locator('[data-price-row]:visible').first().getByRole('rowheader').innerText(), '101동 6호 라인 · 11~15층');
      await pricePanel.locator('[data-price-filter=""]').click();
      assert.equal(await pricePanel.locator('[data-price-page-status]').innerText(), `1–${pageSize} / 6개`);
      assert.equal(await pricePanel.locator('[data-price-page-number]').innerText(), '1 / 2');
      await pricePanel.getByRole('button', { name: '다음' }).click();
      assert.equal(await pricePanel.locator('[data-price-page-number]').innerText(), '2 / 2');
      await pricePanel.getByRole('button', { name: '이전' }).click();

      // 구성 펼침 시 금액 구성만 표시되고 반복 근거 버튼·evidence-disclosure·.price-crosscheck 없음 확인
      const expandBtn = pricePanel.locator('[data-price-expand]:visible').first();
      await expandBtn.click();
      assert.equal(await expandBtn.getAttribute('aria-expanded'), 'true');
      const expandedDetail = pricePanel.locator(`#${await expandBtn.getAttribute('aria-controls')}`);
      await expandedDetail.locator('.price-row-detail-content .notice-price-components').getByText('분양가 구성', { exact: true }).waitFor();
      assert.equal(await pricePanel.locator('.notice-price-detail button[data-open-evidence], .notice-price-detail .evidence-disclosure, .price-crosscheck').count(), 0);
      // 보류 구간 안내 유지 확인
      await pricePanel.locator('.held-room').getByText('102동 2호 라인 · 16~20층 · 소계 보류', { exact: true }).waitFor();

      // 2) 공고 가격·단지 주요정보의 단일 '공고 원문' 버튼 스타일·우측 정렬 통일 및 O-5 시트 확인
      const complexCard = page.locator('.complex-info-panel');
      assert.equal(await complexCard.getByText('공고 원문 대조').count(), 0);
      const priceOrigin = pricePanel.locator('.price-source-button');
      const complexOrigin = complexCard.locator('.price-source-button');
      const btnMetrics = await page.evaluate(() => {
        const a = document.querySelector('.price-panel .price-source-button');
        const b = document.querySelector('.complex-info-panel .price-source-button');
        const sa = getComputedStyle(a);
        const sb = getComputedStyle(b);
        return {
          rightDiff: Math.abs(a.getBoundingClientRect().right - b.getBoundingClientRect().right),
          sameFont: sa.fontSize === sb.fontSize,
          sameBorder: sa.borderTopColor === sb.borderTopColor && sa.borderRadius === sb.borderRadius,
          sameHeight: Math.abs(a.getBoundingClientRect().height - b.getBoundingClientRect().height) <= 1,
        };
      });
      assert.ok(btnMetrics.rightDiff <= 1, `origin buttons should align on the right edge (${btnMetrics.rightDiff})`);
      assert.equal(btnMetrics.sameFont, true);
      assert.equal(btnMetrics.sameBorder, true);
      assert.equal(btnMetrics.sameHeight, true);

      await priceOrigin.click();
      const sheet = page.locator('#evidence-sheet[open]');
      await sheet.locator('#sheet-title').getByText('원문 근거 · 공고 가격').waitFor();
      await sheet.getByText('7쪽, 8쪽', { exact: true }).waitFor();
      await page.keyboard.press('Escape');

      await complexOrigin.click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 단지 주요정보').waitFor();
      await sheet.getByText('1쪽', { exact: true }).waitFor();
      await page.keyboard.press('Escape');

      // 3) 1열 유지(위아래 배치·동일 너비) 확인 + 데스크톱 사이드바 접힘(1440px, 1920px) 확인
      const assertSingleColumn = async (label) => {
        const rects = await page.evaluate(() => {
          const price = document.querySelector('.price-panel').getBoundingClientRect();
          const complex = document.querySelector('.complex-info-panel').getBoundingClientRect();
          const market = document.querySelector('#market-view').getBoundingClientRect();
          return { price, complex, market };
        });
        assert.ok(rects.market.bottom <= rects.price.top + 1, `${label}: market should sit above price`);
        assert.ok(rects.price.bottom <= rects.complex.top + 1, `${label}: price should sit above complex info`);
        assert.ok(Math.abs(rects.price.width - rects.complex.width) <= 1, `${label}: price and complex info widths should match`);
        assert.ok(Math.abs(rects.market.width - rects.price.width) <= 1, `${label}: market and price widths should match`);
      };
      await assertSingleColumn(`${width}px default`);
      if (width === 1440) {
        await page.getByRole('button', { name: '메뉴 접기', exact: true }).click();
        await page.locator('.analysis-shell.rail-compact').waitFor();
        await assertSingleColumn('1440px rail-compact');
        await page.setViewportSize({ width: 1920, height: 900 });
        await assertSingleColumn('1920px rail-compact');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole('button', { name: '메뉴 펼치기', exact: true }).click();
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      // 4) 단일 호실 시 빈 컨트롤 숨김 + 단지 주요정보 not_found 안내 유지
      scenario = 'single-not-found';
      await page.reload();
      await pricePanel.getByRole('heading', { name: '호실별 공고 가격' }).waitFor();
      assert.equal(await pricePanel.locator('.notice-price-controls').isHidden(), true);
      await complexCard.getByText('공고문 첫머리에서 단지 주요정보 표를 찾지 못했습니다. 청약홈 공고 원문에서 확인하세요.', { exact: true }).waitFor();

      // 5) 가격 미확인 안내 + 단지 주요정보 partial 상태 배지·안내 유지
      scenario = 'unverified-partial';
      await page.reload();
      await pricePanel.locator('.narrative').getByText('분양가와 필수 옵션을 함께 확인한 호실이 없습니다.', { exact: true }).waitFor();
      await complexCard.getByText('일부 항목만 확인', { exact: true }).waitFor();
      await complexCard.getByText('표의 일부 칸을 셀 위치로 짝지을 수 없어 확인한 항목만 보여 줍니다. 나머지는 공고 원문에서 확인하세요.', { exact: true }).waitFor();

      // 6) 보고서 화면(#sample/saved/report)의 근거 섹션 유지 확인
      await page.goto(origin + '/#sample/saved/report');
      await page.locator('.report-document[data-sample="true"]').waitFor();
      await page.locator('#report-page-slot').getByRole('heading', { name: '자료 출처와 확인할 항목' }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}
