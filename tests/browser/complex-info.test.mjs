// 공고 PDF 핵심 정보(Q-54) 화면: 단지 주요정보 카드·금액 구성·'분양가 총액' 교차 확인, 실제 원인을 말하는 가격 보류 문구,
// 공고문 확보 후 값만 읽지 못한 경우와 확보 실패의 업로드 안내 구분을 1440px/390px에서 검사한다. 모든 값은 합성 자료다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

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

async function installMockSupabase(context, owner) {
  await context.addInitScript(({ user }) => {
    const auth = {
      getSession: async () => ({ data: { session: { user, access_token: 'TOKEN_' + user.id } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    };
    const query = {
      select() { return this; },
      eq() { return this; },
      not() { return this; },
      order() { return this; },
      limit: async () => ({ data: [], error: null }),
    };
    globalThis.supabase = {
      createClient: () => ({
        auth,
        from: () => query,
        rpc: () => {
          const p = Promise.resolve({ data: null, error: { code: 'PT404', message: 'unexpected_rpc' } });
          p.setHeader = () => p;
          p.abortSignal = () => p;
          return p;
        },
      }),
    };
  }, { user: owner });
}

const owner = { id: 'c3000000-0000-4000-8000-000000000001', email: 'key-info@example.invalid' };
const aid = 'c3000000-0000-4000-8000-000000000010';
const rid = 'c3000000-0000-4000-8000-000000000011';
const snap = 'c3000000-0000-4000-8000-000000000012';
const doc = 'applyhome:9900000001:9900000042:1:1';
const version = 'sha256:' + 'a'.repeat(64);
const target = {
  title: '합성 가람 아파트', noticeSource: 'applyhome_remainder', houseManageNo: '9900000001', noticeNo: '9900000042',
  edition: '2026-10-05', modelNo: '01', houseType: '084.0000A', room: null,
};

function resupplyComparison() {
  const data = structuredClone(comparisonFixture);
  data.dataOrigin = 'collected';
  data.completeness = 'partial';
  data.noticePrice = {
    status: 'confirmed', scope: 'confirmed_rooms', basis: 'sale_price_plus_required_options', room: null, won: null,
    minWon: '710000000', maxWon: '710000000',
    confirmedRooms: [{
      room: '101동 101호', salePriceWon: '700000000', requiredOptionsWon: '10000000', subtotalWon: '710000000',
      evidence: {
        salePrice: [{ document: doc, version, page: 5, evidenceIndex: 0 }],
        requiredOptions: [{ document: doc, version, page: 5, evidenceIndex: 1 }],
      },
    }],
    heldRooms: [{
      room: '101동 102호',
      reasons: ['sale_price_conflict', 'sale_price_component_mismatch', 'required_options_unverified', 'options_table_not_found'],
    }],
    reasons: [],
  };
  return data;
}

function confirmedPricesAndHeldTrades() {
  const data = resupplyComparison();
  const firstRoom = data.noticePrice.confirmedRooms[0];
  data.noticePrice.confirmedRooms.push({ ...firstRoom, room: '101동 102호' });
  data.noticePrice.heldRooms = [];
  data.target.supplyArea = { status: 'held', m2: null, evidence: [] };
  data.conditions.area = { basis: 'exclusive_area_class', class: 84 };
  data.holds = [
    ...Array.from({ length: 208 }, () => ({ subject: 'trade', reasonCode: 'trade_region_membership_unverified' })),
    { subject: 'ranking', reasonCode: 'straight_line_distance_unverified' },
  ];
  return data;
}

function evidenceDetail() {
  return {
    contractVersion: 'comparison-evidence-detail/v1', analysisId: aid, runId: rid, snapshotId: snap, dataOrigin: 'collected',
    noticeLink: null,
    documents: [{
      id: doc, version, versionShort: 'sha256:aaaaaaaaaaaa…', source: 'official', originCheck: 'confirmed', status: 'accepted',
      reasons: [], houseManageNo: '9900000001', noticeNo: '9900000042', edition: '2026-10-05',
      officialUrl: null, uploadId: null, uploadContentPath: null, uploadStatus: null,
    }],
    tradeObservations: [],
    complexInfo: {
      status: 'partial',
      evidence: { document: doc, version, page: 1 },
      fields: [
        { key: 'housing_kind', label: '주택유형', value: '민영' },
        { key: 'resale_restriction', label: '전매제한', value: '최초 당첨자 발표일로부터 합성 기간' },
        { key: 'other', label: '합성 항목', value: '<b>원문 그대로</b>' },
      ],
      schedule: [
        { key: 'notice_date', label: '입주자모집공고일', value: '2026.10.05.(월)', date: '2026-10-05' },
        { key: 'document_submission', label: '서류접수', value: '2026.10.22.(목)~2026.10.23.(금)', date: null },
      ],
      inquiry: { label: '분양문의', value: '02-0000-0000' },
    },
    priceBreakdowns: [{
      room: '101동 101호',
      salePrice: {
        won: '700000000', basis: 'resupply_base_plus_resale',
        items: [
          { key: 'land', label: null, won: '300000000' }, { key: 'building', label: null, won: '390000000' },
          { key: 'base_price', label: null, won: '690000000' }, { key: 'resale_cost', label: null, won: '10000000' },
        ],
        evidence: [{ document: doc, version, page: 5 }],
      },
      requiredOptions: {
        won: '10000000', basis: 'succession_required',
        items: [
          { key: 'balcony_extension', label: '발코니확장비', won: '9000000' },
          { key: 'selected_item', label: '선택품목-합성 쿡탑', won: '1000000' },
        ],
        evidence: [{ document: doc, version, page: 5 }],
      },
      subtotalCrosscheck: { kind: 'notice_grand_total', evidence: [{ document: doc, version, page: 5 }] },
    }],
  };
}

function supplementContext(mode) {
  const secured = mode !== 'missing';
  const reasons = {
    secured: ['no_confirmed_room_subtotal', 'options_table_not_found', 'sale_price_component_mismatch'],
    blank: [],
    'optional-supply': ['target_supply_area_unverified'],
    schedule: ['payment_schedule_missing', 'target_supply_area_unverified'],
    revision: ['in_pdf_correction_unverified'],
    missing: ['official_document_missing', 'payment_schedule_missing'],
  };
  return {
    contractVersion: 'upload-supplement-context/v1', analysisId: aid, runId: rid, runStatus: 'finished', snapshotId: snap,
    eligible: true, needsSupplement: true, target,
    reasonCodes: reasons[mode],
    documents: secured ? [{
      id: doc, version, source: 'official', originCheck: 'confirmed', status: 'accepted', reasons: [],
      houseManageNo: '9900000001', noticeNo: '9900000042', edition: '2026-10-05',
    }] : [],
    issues: mode === 'secured' ? [
      { code: 'sale_price_component_mismatch', stage: null, modelNo: '01', houseType: '084.0000A', room: '101동 102호', item: 'sale_price' },
      { code: 'options_table_not_found', stage: null, modelNo: '01', houseType: '084.0000A', room: '101동 102호', item: 'required_options' },
    ] : mode === 'blank' ? [
      { code: 'options_table_not_found', stage: null, modelNo: '02', houseType: '099.0000A', room: null, item: 'required_options' },
    ] : [],
    currentSupplement: null, recentSupplements: [],
    uploadRules: { bucket: 'analysis-uploads', accept: 'application/pdf', maxBytes: 50 * 1024 * 1024, sameNoticeRequired: true },
  };
}

async function openRun(width, mode, evidence = evidenceDetail(), comparison = resupplyComparison()) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await installMockSupabase(ctx, owner);
  const calls = { evidence: 0 };
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
      return route.fulfill({ json: {
        analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', attempt: 1,
        submittedAt: '2026-11-28T01:00:00Z', finishedAt: '2026-11-28T01:01:00Z', errorCode: null,
        input: { kind: 'notice', noticeSource: 'applyhome_remainder', houseManageNo: '9900000001', noticeNo: '9900000042', edition: '2026-10-05', modelNo: '01' },
      } });
    }
    if (p.endsWith('/result')) {
      return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, rulesVersion: 'v1', result: comparison } });
    }
    if (p.endsWith('/evidence')) {
      calls.evidence += 1;
      return evidence ? route.fulfill({ json: evidence }) : route.fulfill({ status: 503, json: { error: 'backend_unavailable' } });
    }
    if (p.endsWith('/conversation')) return route.fulfill({ json: { analysisId: aid, runId: rid, turns: [], previousRunId: null } });
    if (p.endsWith('/upload-supplement')) return route.fulfill({ json: supplementContext(mode) });
    if (p === '/api/v1/notices') {
      return route.fulfill({ json: {
        contractVersion: 'notice-directory/v1', dataOrigin: 'collected', observedAt: '2026-11-28T00:00:00Z', asOf: '2026-11-28',
        counts: { open: 0, upcoming: 0, closed: 0, unknown: 0 }, page: { offset: 0, limit: 50, nextCursor: null }, notices: [],
      } });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(`${origin}/#run/${aid}/${rid}`);
  return { ctx, page, calls };
}

for (const width of [1440, 390]) {
  test(`guest sample shows the notice complex info card and price components at ${width}px`, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin !== origin ? r.abort() : r.continue()));
    try {
      const page = await ctx.newPage();
      await page.goto(origin + '/#sample/saved');
      const card = page.getByRole('region', { name: '단지 주요정보' });
      await card.getByRole('heading', { name: '단지 주요정보' }).waitFor();
      assert.equal(await card.getByText('공고 원문 대조').count(), 0);
      assert.equal(await card.locator('.complex-info-list dt').first().innerText(), '주택유형');
      await card.getByText('당첨자 발표일로부터 합성 기간', { exact: true }).waitFor();
      assert.equal(await card.locator('time[datetime="2026-10-05"]').innerText(), '2026.10.05.(월)');
      assert.equal(await card.locator('.complex-info-inquiry a').getAttribute('href'), 'tel:0200000000');
      // 확인 호실의 행에서 실제 금액 구성을 펼친다(부가세 서식). 반복 근거 칩·교차 확인 문구는 행 안에 두지 않는다.
      await page.locator('[data-price-expand]').first().click();
      const components = page.locator('.price-panel .notice-price-components');
      await components.getByText('공급금액표 · 대지비 + 건축비 + 부가가치세 = 분양가', { exact: true }).waitFor();
      assert.equal(await components.locator('dt', { hasText: '부가가치세' }).count(), 1);
      assert.equal(await page.locator('.price-crosscheck').count(), 0);
      assert.equal(await page.locator('.price-panel .notice-price-detail .evidence-source-chip, .price-panel .notice-price-detail .evidence-disclosure').count(), 0);
      assert.equal(await page.locator('.result-evidence').count(), 0);
      // 제목 오른쪽 공고 원문 버튼이 같은 근거 시트(O-5)에서 공고 p.1을 연다.
      const cardOrigin = card.getByRole('button', { name: '단지 주요정보 공고 원문 보기' });
      assert.equal(await cardOrigin.evaluate((el) => el.classList.contains('price-source-button')), true);
      assert.equal((await cardOrigin.innerText()).trim(), '공고 원문');
      await cardOrigin.click();
      await page.locator('#evidence-sheet[open]').getByText('단지 주요정보', { exact: true }).first().waitFor();
      await page.locator('#evidence-sheet[open]').getByText('1쪽', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
      await ctx.close();
    }
  });

  test(`run result explains the real hold cause, shows resupply A+B components and separates read failures from acquisition at ${width}px`, async () => {
    const { ctx, page, calls } = await openRun(width, 'secured');
    try {
      const card = page.getByRole('region', { name: '단지 주요정보' });
      await card.getByText('일부 항목만 확인', { exact: true }).waitFor();
      // 원문 값은 문자열로만 표시한다(태그로 해석하지 않는다).
      await card.getByText('<b>원문 그대로</b>', { exact: true }).waitFor();
      assert.equal(await card.locator('b').count(), 0);
      await page.locator('[data-price-expand]').first().click();
      const components = page.locator('.price-panel .notice-price-components');
      await components.getByText('재분양비(B)', { exact: true }).waitFor();
      await components.getByText('분양가 · 계(A+B)', { exact: true }).waitFor();
      await components.getByText('공고에 필수·승계 조건이 적힌 옵션 · 품목 합계 = 필수 옵션', { exact: true }).waitFor();
      assert.equal(await page.locator('.price-crosscheck').count(), 0);
      assert.equal(await page.locator('.price-panel .notice-price-detail .evidence-source-chip, .price-panel .notice-price-detail .evidence-disclosure').count(), 0);
      // 교차 확인 근거는 행 안의 반복 칩 대신 O-5 공고 원문 시트에서 계속 보존된다.
      await page.locator('.price-panel .price-source-button').click();
      const sheet = page.locator('#evidence-sheet[open]');
      await sheet.locator('[data-evidence-item="crosscheck:101동 101호"]').click();
      await sheet.locator('#sheet-title').getByText('원문 근거 · 101동 101호 분양가 총액 교차 확인').waitFor();
      await page.keyboard.press('Escape');

      const held = page.locator('.held-room', { hasText: '101동 102호' });
      const heldText = await held.innerText();
      assert.match(heldText, /공급금액표의 구성 금액\(대지비·건축비 등\)을 더한 값이 표의 합계와 맞지 않아/);
      assert.match(heldText, /옵션표나 옵션 포함 여부를 알리는 문구를 찾지 못했습니다/);
      assert.doesNotMatch(heldText, /판본마다/);
      assert.doesNotMatch(heldText, /분양가 근거가 서로 맞지 않아/);

      const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="values-unread"]');
      await panel.getByRole('heading', { name: '공고문 일부 값 확인 보류' }).waitFor();
      assert.equal(
        await panel.locator('.upload-supp-lead').innerText(),
        '공고문은 확보했지만 다음 값을 읽지 못했습니다: 분양가, 필수 옵션, 호실 소계. 아래 사유는 공식 공고문을 자동 점검한 결과입니다.',
      );
      assert.equal(await panel.getByText('이 실행에서 공식 모집공고문의 확보를 확인하지 못했습니다.', { exact: false }).count(), 0);
      // 업로드는 접힌 보조 행동이며 주 버튼으로 내세우지 않는다.
      assert.equal(await panel.locator('details.upload-supp-alt').evaluate((e) => e.open), false);
      assert.equal(await panel.locator('#upload-supplement-form button[type="submit"].primary').count(), 0);
      await panel.getByText('다른 판본의 공고 PDF로 다시 점검하기', { exact: true }).click();
      await panel.locator('#upload-supplement-form button[type="submit"].secondary').waitFor();
      assert.ok(calls.evidence >= 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
      await ctx.close();
    }
  });
}

test('acquisition failure keeps the upload panel as the main action and a failed evidence read hides the card', async () => {
  const { ctx, page } = await openRun(1440, 'missing', null);
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="supplement"]');
    await panel.getByRole('heading', { name: '공고 PDF로 보완' }).waitFor();
    await panel.getByText('공고 PDF 보완 필요', { exact: true }).waitFor();
    await panel.getByText('이 실행에서 공식 모집공고문의 확보를 확인하지 못했습니다.', { exact: false }).waitFor();
    assert.equal(await panel.locator('details.upload-supp-alt').count(), 0);
    assert.equal(await panel.locator('#upload-supplement-form button[type="submit"].primary').count(), 1);
    await page.locator('.price-panel').waitFor();
    assert.equal(await page.locator('.complex-info-panel').count(), 0);
    assert.equal(await page.locator('.notice-price-components').count(), 0);
  } finally {
    await ctx.close();
  }
});

for (const width of [1440, 390]) {
  for (const mode of ['blank', 'optional-supply']) {
    test(`confirmed official prices and trade-only holds avoid PDF repair with ${mode} reasons at ${width}px`, async () => {
      const { ctx, page } = await openRun(width, mode, evidenceDetail(), confirmedPricesAndHeldTrades());
      try {
        const results = page.locator('[data-result-status="partial"]');
        await results.locator('.result-heading').getByText('공고 가격은 확인했습니다.', { exact: false }).waitFor();
        await results.locator('.result-heading').getByText('거래의 법정동·읍·면 소속과 단지의 직선거리 확인이 필요합니다.', { exact: false }).waitFor();
        const hold = results.locator('.hold-panel');
        await hold.getByRole('heading', { name: '주변 실거래 비교를 일부 보류했습니다' }).waitFor();
        await hold.getByText('거래가 어느 법정동·읍·면에 속하는지 확인해야 합니다.', { exact: true }).waitFor();
        await hold.getByText('단지 좌표가 확인되지 않아 거리 순위를 정할 수 없습니다.', { exact: true }).waitFor();
        await hold.getByText('직선거리 계산에 필요한 단지 좌표', { exact: true }).waitFor();
        assert.equal(await hold.getByText(/수집 자료 또는 공고 근거/).count(), 0);
        await page.locator('.selection-summary').getByText('84㎡형', { exact: false }).first().waitFor();
        assert.equal(await results.locator('.price-panel .room-breakdown').count(), 2);
        assert.equal(await results.locator('.price-panel .held-room').count(), 0);
        assert.equal(await results.locator('.result-evidence').count(), 0);
        await page.locator('.upload-supp-panel.is-loading').waitFor({ state: 'detached' });
        assert.equal(await page.locator('.upload-supp-panel, #upload-supplement-form').count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally {
        await ctx.close();
      }
    });
  }
}

test('known official document with uncertain revision may use the existing upload path', async () => {
  const { ctx, page } = await openRun(390, 'revision');
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="supplement"]');
    await panel.getByText('출처를 확인한 문서가 있습니다. 공고에 적용할 판본이나 첨부를 추가로 확인해야 합니다.', { exact: false }).waitFor();
    assert.equal(await panel.getByText(/확보를 확인하지 못했습니다/).count(), 0);
    assert.equal(await panel.locator('#upload-supplement-form button[type="submit"].primary').count(), 1);
  } finally {
    await ctx.close();
  }
});

test('an older supply-area comparison keeps the explicit outstanding area reason', async () => {
  const data = confirmedPricesAndHeldTrades();
  data.conditions.area = { basis: 'supply', tolerancePercent: 5 };
  data.holds = [{ subject: 'area', reasonCode: 'target_supply_area_unverified' }];
  const { ctx, page } = await openRun(1440, 'blank', evidenceDetail(), data);
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="values-unread"]');
    await panel.getByText('공고문은 확보했지만 다음 값을 읽지 못했습니다: 공급면적.', { exact: false }).waitFor();
    assert.equal(await panel.locator('details.upload-supp-alt').evaluate(element => element.open), false);
  } finally {
    await ctx.close();
  }
});

test('an older response with empty reasons keeps the price hold recorded for another available unit', async () => {
  const { ctx, page } = await openRun(390, 'blank');
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="values-unread"]');
    await panel.getByText('공고문은 확보했지만 다음 값을 읽지 못했습니다: 분양가, 필수 옵션.', { exact: false }).waitFor();
    assert.equal(await panel.getByText(/가격·면적·납부 일정이 보류/).count(), 0);
    await page.locator('.price-panel').getByText('101동 101호', { exact: false }).first().waitFor();
  } finally {
    await ctx.close();
  }
});

test('an older response with empty reasons shows a recorded unverified total without assuming missing payment dates', async () => {
  const data = resupplyComparison();
  Object.assign(data.noticePrice, { status: 'held', minWon: null, maxWon: null, confirmedRooms: [], heldRooms: [], reasons: [] });
  const { ctx, page } = await openRun(1440, 'blank', evidenceDetail(), data);
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="values-unread"]');
    await panel.getByText('공고문은 확보했지만 다음 값을 읽지 못했습니다: 호실 소계.', { exact: false }).waitFor();
    assert.equal(await panel.getByText(/납부 일정/).count(), 0);
  } finally {
    await ctx.close();
  }
});

test('a payment-specific reason survives filter of confirmed prices and optional supply', async () => {
  const { ctx, page } = await openRun(390, 'schedule', evidenceDetail(), confirmedPricesAndHeldTrades());
  try {
    const panel = page.locator('.upload-supp-panel[data-upload-supp-mode="values-unread"]');
    await panel.getByText('공고문은 확보했지만 다음 값을 읽지 못했습니다: 납부 일정.', { exact: false }).waitFor();
    await panel.getByText('납부 일정을 확인할 수 있는 공고문 근거가 없습니다.', { exact: true }).waitFor();
    assert.equal(await panel.getByText(/공급면적/).count(), 0);
    assert.equal(await page.locator('.price-panel .room-breakdown').count(), 2);
  } finally {
    await ctx.close();
  }
});

for (const width of [1440, 390]) {
  test(`confirmed parcel-based distances identify both origins in cards and details while omitted from statistics table at ${width}px`, async () => {
    const comparison = confirmedPricesAndHeldTrades();
    const base = comparison.comparables[0];
    const cases = [
      { name: '합성 공고 지번 거리', targetAddressBasis: 'parcel_address', candidateAddressBasis: 'road_address',
        text: '공고 지번 기준 직선거리' },
      { name: '합성 비교 단지 지번 거리', targetAddressBasis: 'road_address', candidateAddressBasis: 'parcel_address',
        text: '비교 단지 지번 기준 직선거리' },
      { name: '합성 양쪽 지번 거리', targetAddressBasis: 'parcel_address', candidateAddressBasis: 'parcel_address',
        text: '공고·비교 단지 지번 기준 직선거리' },
    ];
    comparison.comparables = cases.map(({ name, targetAddressBasis, candidateAddressBasis }, index) => ({
      ...base, name, complexId: 'synthetic-distance-' + index, rank: index + 1,
      distance: { ...base.distance, status: 'confirmed', meters: (index + 1) * 400, targetAddressBasis, candidateAddressBasis },
    }));
    const { ctx, page } = await openRun(width, 'blank', evidenceDetail(), comparison);
    try {
      const table = page.getByRole('region', { name: '아파트 매매 단지별 통계' });
      for (const [index, { name, text }] of cases.entries()) {
        // 비교 단지 카드와 단지 상세 팝업은 거리값만 보이고, 거래 통계 표에는 거리 문구를 두지 않는다(2026-12 시안).
        const meters = ['400m', '800m', '1.20km'][index];
        const card = page.locator('.scope-candidate-card').filter({ hasText: name });
        await card.getByText(meters, { exact: true }).waitFor();
        assert.equal(await card.getByText(/직선거리/).count(), 0);
        const row = table.getByRole('row').filter({ hasText: name });
        await row.waitFor();
        assert.equal(await row.getByText(text, { exact: false }).count(), 0);
        await card.getByRole('button', { name: /단지 상세/ }).click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('.complex-criteria').getByText(meters, { exact: true }).waitFor();
        assert.equal(await dialog.getByText(/직선거리/).count(), 0);
        await page.keyboard.press('Escape');
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
      await ctx.close();
    }
  });
}

test('verified sale statistics remain visible while distance ranking is held', async () => {
  const comparison = confirmedPricesAndHeldTrades();
  const candidate = comparison.comparables[0];
  const amount = candidate.tradeStats.sale;
  assert.ok(amount?.count > 0);
  comparison.comparables = [{
    ...candidate, rank: null, selectionReason: 'straight_line_rank_pending',
    distance: { kind: 'straight_line', status: 'unverified', meters: null, evidence: [] },
  }];
  comparison.holds[comparison.holds.length - 1].targetCoordinateReasonCode = 'kakao_key_missing';
  const { ctx, page } = await openRun(390, 'blank', evidenceDetail(), comparison);
  try {
    const market = page.getByRole('region', { name: '주변 실거래 비교' });
    await market.getByText(/직선거리 순위는 보류했습니다.*근거가 확인된 거래의 단지별 통계/).waitFor();
    const row = market.getByRole('row').filter({ hasText: candidate.name });
    await row.waitFor();
    assert.match(await row.locator('td').nth(1).innerText(), new RegExp(amount.count + '건'));
    assert.equal(await market.getByText(/거래가 0건/).count(), 0);
    await page.locator('.hold-panel').getByText('단지 좌표가 확인되지 않아 거리 순위를 정할 수 없습니다.', { exact: true }).waitFor();
    assert.equal(await page.getByText(/하나의 지번이나 도로명주소를 특정할 수 없어/).count(), 0);
    assert.equal(await market.getByText(/지번 기준 직선거리/).count(), 0);
  } finally {
    await ctx.close();
  }
});

test('unranked candidates without published statistics are presented as existing candidates', async () => {
  const comparison = confirmedPricesAndHeldTrades();
  comparison.comparables = [];
  comparison.candidatePool = Array.from({ length: 6 }, (_, index) => ({
    name: '합성 단지 ' + index, complexId: 'synthetic-candidate-' + index,
    eligible: true, selected: false, areaClass: 84, tradeKinds: ['sale'], distanceMeters: null,
  }));
  const { ctx, page } = await openRun(1440, 'blank', evidenceDetail(), comparison);
  try {
    const market = page.getByRole('region', { name: '주변 실거래 비교' });
    await market.getByText(/거래가 확인된 단지 후보가 있습니다.*통계를 표시하지 못했습니다/).waitFor();
    assert.equal(await market.getByText(/0건/).count(), 0);
    assert.equal(await market.getByRole('table').count(), 0);
  } finally {
    await ctx.close();
  }
});
