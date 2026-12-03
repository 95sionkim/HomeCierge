// 합성 자료로 분석 대기·실행 상태 화면(매물명 색, 한 자리 단계 문구, 오로라·아파트·캐릭터·발자국 타이밍,
// prefers-reduced-motion, 자동 상태 확인 실패 복구, failed/cancelled 상태, 시안 도구 미노출)을 검증한다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

const SYNTHETIC_OWNER = {
  id: 'e1000000-0000-4000-8000-000000000001',
  email: 'synthetic-journey@example.invalid',
};
const SYNTHETIC_RUN = {
  analysisId: 'e1000000-0000-4000-8000-000000000010',
  runId: 'e1000000-0000-4000-8000-000000000011',
  snapshotId: 'e1000000-0000-4000-8000-000000000012',
};
const SYNTHETIC_RUN_HASH = `#run/${SYNTHETIC_RUN.analysisId}/${SYNTHETIC_RUN.runId}`;
const SYNTHETIC_RUN_PATH = `/api/v1/analyses/${SYNTHETIC_RUN.analysisId}/runs/${SYNTHETIC_RUN.runId}`;
const SYNTHETIC_INPUT = {
  kind: 'notice',
  noticeSource: 'applyhome_remainder',
  houseManageNo: '9900000099',
  noticeNo: '9900000042',
  edition: '2026-11-23',
  modelNo: '01',
};
const SYNTHETIC_SELECTION = {
  title: '합성 푸른숲 아파트',
  modelNo: '01',
  houseType: '084.0000A',
  regionName: '서울특별시 강동구',
};
const PREVIEW_TOOL_SELECTORS =
  '.capture-design-switcher, .journey-preview-toolbar, .journey-review-controls, .capture-about';
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

let server, browser, origin, syntheticComparison;

before(async () => {
  syntheticComparison = JSON.parse(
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

function syntheticRunPayload(status, extra = {}) {
  return {
    ...SYNTHETIC_RUN,
    status,
    snapshotId: status === 'finished' ? SYNTHETIC_RUN.snapshotId : null,
    submittedAt: '2026-11-30T02:11:00Z',
    input: SYNTHETIC_INPUT,
    selection: SYNTHETIC_SELECTION,
    ...extra,
  };
}

function syntheticResultPayload() {
  const result = structuredClone(syntheticComparison);
  result.target.name = SYNTHETIC_SELECTION.title;
  return { ...SYNTHETIC_RUN, result };
}

async function installSyntheticJourneyContext(options, handlers) {
  const context = await browser.newContext(options);
  await context.addInitScript(({ owner }) => {
    const session = { user: owner, access_token: 'SYNTHETIC_TOKEN_' + owner.id };
    const auth = {
      getSession: async () => ({ data: { session }, error: null }),
      signOut: async () => ({ error: null }),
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
        rpc: async () => ({ data: [], error: null }),
      }),
    };
  }, { owner: SYNTHETIC_OWNER });

  const calls = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === '/api/v1/profile') {
      return route.fulfill({
        json: {
          contractVersion: 'shared-profile/v1',
          revision: 1,
          selectedProfile: { id: 'synthetic-profile-1', name: '합성 기본 프로필' },
          conditions: { region_codes: ['11740'], budget_max_won: '900000000' },
        },
      });
    }
    if (p === SYNTHETIC_RUN_PATH && req.method() === 'GET') {
      const attempt = calls.filter((c) => c.part === 'status').length + 1;
      calls.push({ part: 'status', method: 'GET', attempt });
      const res = await handlers.onStatus(attempt);
      if (res === 'abort') return route.abort('failed');
      return route.fulfill(res).catch(() => {});
    }
    if (p === SYNTHETIC_RUN_PATH + '/result' && req.method() === 'GET') {
      const attempt = calls.filter((c) => c.part === 'result').length + 1;
      calls.push({ part: 'result', method: 'GET', attempt });
      const res = handlers.onResult ? await handlers.onResult(attempt) : { json: syntheticResultPayload() };
      if (res === 'abort') return route.abort('failed');
      return route.fulfill(res).catch(() => {});
    }
    if (p === SYNTHETIC_RUN_PATH + '/cancel' && req.method() === 'POST') {
      calls.push({ part: 'cancel', method: 'POST' });
      const res = handlers.onCancel
        ? await handlers.onCancel()
        : { json: syntheticRunPayload('cancelled') };
      return route.fulfill(res).catch(() => {});
    }
    if (p === SYNTHETIC_RUN_PATH + '/conversation' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          contractVersion: 'analysis-conversation/v1',
          analysisId: SYNTHETIC_RUN.analysisId,
          runId: SYNTHETIC_RUN.runId,
          hasEarlier: false,
          turns: [],
        },
      });
    }
    if (p === SYNTHETIC_RUN_PATH + '/evidence' && req.method() === 'GET') {
      return route.fulfill({ status: 404, json: { error: 'not_found' } });
    }
    return route.continue();
  });

  return { context, calls };
}

async function readFootprintSnapshot(page) {
  return page.evaluate(() => {
    const content = document.querySelector('.journey-content');
    const scene = document.querySelector('.journey-scene');
    const traveler = document.querySelector('.journey-traveler');
    const start = (parseFloat(getComputedStyle(content).getPropertyValue('--journey-start')) || 12) * 10;
    const width = scene.clientWidth;
    const leftPx = parseFloat(getComputedStyle(traveler).left);
    const reached = width ? (leftPx / width) * 1000 : NaN;
    const marks = [...scene.querySelectorAll('.journey-footprint')].map((mark, index) => {
      const m = mark.transform.baseVal.consolidate().matrix;
      return {
        index,
        x: m.e,
        edge: m.e + 10 * Math.hypot(m.a, m.b),
        passed: mark.classList.contains('is-passed'),
      };
    });
    return { width, start, reached, marks };
  });
}

for (const { name, width, height } of VIEWPORTS) {
  test(`대기 화면(${name} ${width}x${height})에서 매물명 색·한 자리 상태 전환·장식 요소·분석 정보 펼침·시안 도구 미노출을 확인한다 (합성 자료)`, async () => {
    const sequence = ['queued', 'running', 'retry_wait', 'finished'];
    const { context, calls } = await installSyntheticJourneyContext(
      { viewport: { width, height } },
      {
        onStatus: (attempt) => ({
          json: syntheticRunPayload(sequence[Math.min(attempt - 1, sequence.length - 1)]),
        }),
      },
    );
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);

      // 1) queued: 매물명 색 구분, 한 자리 단계 문구(role=status, aria-live), 오로라·아파트·캐릭터·포즈 표시.
      const queued = page.locator('[data-run-status="queued"]');
      await queued.waitFor();
      const statusEl = page.locator('#journey-status');
      assert.equal(await statusEl.innerText(), '분석 접수 대기');
      assert.equal(await statusEl.getAttribute('role'), 'status');
      assert.equal(await statusEl.getAttribute('aria-live'), 'polite');
      assert.equal(await statusEl.getAttribute('aria-atomic'), 'true');
      assert.equal(await page.locator('.journey-current-task').count(), 1);

      const colors = await page.evaluate(() => ({
        title: getComputedStyle(document.querySelector('#journey-title')).color,
        property: getComputedStyle(document.querySelector('.journey-property')).color,
      }));
      assert.equal(colors.property, 'rgb(109, 91, 208)');
      assert.notEqual(colors.property, colors.title);

      // 오로라·먼 아파트·캐릭터·3포즈 스프라이트 표시 확인.
      const visual = await page.evaluate(() => {
        const aurora = document.querySelector('.journey-aurora');
        const veils = [...document.querySelectorAll('.journey-aurora .aurora-veil')];
        const apt = document.querySelector('.journey-apartment');
        const traveler = document.querySelector('.journey-traveler');
        const pose = document.querySelector('.journey-pose');
        return {
          auroraExists: Boolean(aurora) && veils.length === 3,
          aptRect: apt.getBoundingClientRect().width > 0 && apt.getBoundingClientRect().height > 0,
          aptBg: getComputedStyle(apt).backgroundImage,
          travelerAnim: getComputedStyle(traveler).animationName,
          poseAnim: getComputedStyle(pose).animationName,
          poseBg: getComputedStyle(pose).backgroundImage,
        };
      });
      assert.equal(visual.auroraExists, true);
      assert.equal(visual.aptRect, true);
      assert.match(visual.aptBg, /journey-apartment\.png/);
      assert.equal(visual.travelerAnim, 'journey-walk');
      assert.equal(visual.poseAnim, 'journey-poses');
      assert.match(visual.poseBg, /journey-poses\.png/);

      // 시안 전환 메뉴 미노출 확인.
      assert.equal(await page.locator(PREVIEW_TOOL_SELECTORS).count(), 0);

      // 분석 정보 펼침: 공고·모델·지역 표시, 상태 새로고침 버튼 0개.
      await page.locator('.journey-run-info summary').click();
      const info = page.locator('.journey-run-info');
      assert.equal(await info.evaluate((el) => el.open), true);
      await info.locator('.region-chip').getByText(SYNTHETIC_SELECTION.regionName).waitFor();
      await info.getByText(SYNTHETIC_INPUT.noticeNo, { exact: true }).waitFor();
      await info.getByText(SYNTHETIC_INPUT.modelNo, { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);
      assert.equal(await page.locator('[data-action="reload-run"]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      // 2) 자동 상태 확인으로 running -> retry_wait -> finished 전환.
      await page.locator('[data-run-status="running"]').waitFor();
      assert.equal(await page.locator('#journey-status').innerText(), '공고·주택형 및 공식 출처 확인');
      assert.equal(await page.locator('.journey-run-info').evaluate((el) => el.open), true);
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);

      await page.locator('[data-run-status="retry_wait"]').waitFor();
      assert.equal(await page.locator('#journey-status').innerText(), '다시 시도 대기');
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);

      await page.locator('[data-run-status="finished"][data-result-status]').waitFor();
      assert.equal(calls.filter((c) => c.part === 'status').length, 4);
      assert.equal(await page.locator(PREVIEW_TOOL_SELECTORS).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

for (const { name, width, height } of VIEWPORTS) {
  test(`발자국 타이밍(${name} ${width}x${height}): 캐릭터가 지나간 뒤에만 발자국이 켜지고 앞쪽·숨김(clientWidth=0)·종료 구간에서는 꺼진다 (합성 자료)`, async () => {
    const { context } = await installSyntheticJourneyContext(
      { viewport: { width, height } },
      { onStatus: () => ({ json: syntheticRunPayload('running') }) },
    );
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);
      await page.locator('[data-run-status="running"]').waitFor();

      // 초기 위치(t = 200ms): 캐릭터 앞쪽의 모든 발자국은 is-passed가 아니다.
      await page.evaluate(async () => {
        const anim = document.querySelector('.journey-traveler')
          .getAnimations()
          .find((a) => a.animationName === 'journey-walk');
        anim.currentTime = 200;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const initial = await readFootprintSnapshot(page);
      assert.ok(initial.width > 0);
      assert.equal(initial.marks.filter((m) => m.passed).length, 0, '초기 위치에서는 앞쪽 발자국이 켜지지 않아야 한다');

      // 중간 위치(t = 10000ms, 50% 진행): 지나간 뒤쪽 발자국만 is-passed이고 앞쪽은 꺼져 있다.
      await page.evaluate(async () => {
        const anim = document.querySelector('.journey-traveler')
          .getAnimations()
          .find((a) => a.animationName === 'journey-walk');
        anim.currentTime = 10000;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const mid = await readFootprintSnapshot(page);
      const passedMid = mid.marks.filter((m) => m.passed);
      const unpassedMid = mid.marks.filter((m) => !m.passed);
      assert.ok(passedMid.length > 0, '중간 위치에서 지나간 뒤쪽 발자국이 켜져야 한다');
      assert.ok(unpassedMid.length > 0, '중간 위치에서 앞쪽 발자국은 남아 있어야 한다');
      for (const mark of mid.marks) {
        const expected = mark.x >= mid.start && mark.edge + 8 < mid.reached;
        assert.equal(mark.passed, expected, `footprint #${mark.index} (reached=${mid.reached.toFixed(1)})`);
      }

      // scene.clientWidth === 0 상태에서도 앞쪽 발자국이 잘못 켜지지 않는다.
      const hiddenForwardPassed = await page.evaluate(async () => {
        const scene = document.querySelector('.journey-scene');
        const beforeCount = scene.querySelectorAll('.journey-footprint.is-passed').length;
        scene.style.display = 'none';
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const duringCount = scene.querySelectorAll('.journey-footprint.is-passed').length;
        scene.style.display = '';
        return { beforeCount, duringCount };
      });
      assert.equal(hiddenForwardPassed.duringCount, hiddenForwardPassed.beforeCount);

      // 96% 이후 구간(t = 19400ms, 97% 진행): 모든 발자국이 초기화된다.
      await page.evaluate(async () => {
        const anim = document.querySelector('.journey-traveler')
          .getAnimations()
          .find((a) => a.animationName === 'journey-walk');
        anim.currentTime = 19400;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const reset = await readFootprintSnapshot(page);
      assert.equal(reset.marks.filter((m) => m.passed).length, 0, '96% 이후에는 발자국이 초기화되어야 한다');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

for (const { name, width, height } of VIEWPORTS) {
  test(`prefers-reduced-motion: reduce(${name} ${width}x${height})에서 모션이 멈추고 정지 위치 앞쪽 발자국이 꺼지며 동적 전환 시 잔여 발자국도 정리된다 (합성 자료)`, async () => {
    const { context } = await installSyntheticJourneyContext(
      { viewport: { width, height }, reducedMotion: 'reduce' },
      { onStatus: () => ({ json: syntheticRunPayload('running') }) },
    );
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);
      await page.locator('[data-run-status="running"]').waitFor();

      const animations = await page.evaluate(() => ({
        traveler: getComputedStyle(document.querySelector('.journey-traveler')).animationName,
        character: getComputedStyle(document.querySelector('.journey-character')).animationName,
        shadow: getComputedStyle(document.querySelector('.journey-traveler-shadow')).animationName,
        pose: getComputedStyle(document.querySelector('.journey-pose')).animationName,
        veils: [...document.querySelectorAll('.journey-aurora .aurora-veil')].map((el) => getComputedStyle(el).animationName),
      }));
      assert.equal(animations.traveler, 'none');
      assert.equal(animations.character, 'none');
      assert.equal(animations.shadow, 'none');
      assert.equal(animations.pose, 'none');
      assert.deepEqual(animations.veils, ['none', 'none', 'none']);

      const reducedSnap = await readFootprintSnapshot(page);
      assert.ok(Math.abs(reducedSnap.reached - 460) < 5, `정지 위치는 약 46%여야 한다: ${reducedSnap.reached}`);
      assert.ok(reducedSnap.marks.some((m) => m.passed), '정지 위치 뒤쪽 발자국은 표시되어야 한다');
      for (const mark of reducedSnap.marks) {
        const expected = mark.x >= reducedSnap.start && mark.edge + 8 < reducedSnap.reached;
        assert.equal(mark.passed, expected, `reduced footprint #${mark.index}`);
      }

      // 동적 전환: 일반 모션으로 전환해 80% 위치까지 발자국을 켠 뒤 다시 reduce로 전환하면 앞쪽 잔여 발자국이 제거된다.
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(async () => {
        const anim = document.querySelector('.journey-traveler')
          .getAnimations()
          .find((a) => a.animationName === 'journey-walk');
        anim.currentTime = 16000;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const beforeReduce = await readFootprintSnapshot(page);
      assert.ok(
        beforeReduce.marks.some((m) => m.edge + 8 >= 460 && m.passed),
        '일반 모션 80% 위치에서는 46% 앞쪽 발자국도 켜져 있어야 한다',
      );

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const afterReduce = await readFootprintSnapshot(page);
      for (const mark of afterReduce.marks) {
        const expected = mark.x >= afterReduce.start && mark.edge + 8 < afterReduce.reached;
        assert.equal(mark.passed, expected, `dynamic reduce footprint #${mark.index}`);
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('자동 상태 확인이 5xx 또는 네트워크 오류로 재시도를 소진하면 오류 화면과 다시 조회를 제공하고 클릭으로 복구한다 (합성 자료)', async () => {
  for (const mode of ['5xx', 'network']) {
    const { context, calls } = await installSyntheticJourneyContext(
      { viewport: { width: 1440, height: 900 } },
      {
        onStatus: (attempt) => {
          if (attempt <= 3) {
            return mode === '5xx'
              ? { status: 503, json: { error: 'backend_unavailable' } }
              : 'abort';
          }
          return { json: syntheticRunPayload('running') };
        },
      },
    );
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);
      await page.getByRole('heading', { name: '분석을 불러오지 못했습니다.' }).waitFor();
      assert.equal(calls.filter((c) => c.part === 'status').length, 3, `${mode}: 초기 1회 + 재시도 2회`);
      const retryButton = page.getByRole('button', { name: '다시 조회', exact: true });
      await retryButton.waitFor();
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);

      await retryButton.click();
      await page.locator('[data-run-status="running"]').waitFor();
      assert.equal(await page.locator('#journey-status').innerText(), '공고·주택형 및 공식 출처 확인');
      assert.equal(calls.filter((c) => c.part === 'status').length, 4);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('failed 상태와 분석 취소(cancelled 전환)에서 실제 상태 배지·문구·마스코트를 표시하고 상태 새로고침은 노출하지 않는다 (합성 자료)', async () => {
  // 1) failed 상태 검증.
  {
    const { context } = await installSyntheticJourneyContext(
      { viewport: { width: 1440, height: 900 } },
      {
        onStatus: () => ({
          json: syntheticRunPayload('failed', { errorCode: 'comparison_source_restricted' }),
        }),
      },
    );
    try {
      const page = await context.newPage();
      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);
      const failed = page.locator('[data-run-status="failed"]');
      await failed.waitFor();
      await failed.getByText('분석 실패', { exact: true }).waitFor();
      assert.equal(await failed.locator('img.mascot').getAttribute('data-mascot'), 'retry');
      assert.equal(await failed.getByRole('heading', { name: SYNTHETIC_SELECTION.title }).count(), 1);
      assert.equal(await failed.getByText(SYNTHETIC_INPUT.noticeNo, { exact: true }).count(), 1);
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);
      assert.equal(await page.locator('[data-action="reload-run"]').count(), 0);
      assert.equal(await page.locator(PREVIEW_TOOL_SELECTORS).count(), 0);
    } finally {
      await context.close();
    }
  }

  // 2) running -> 분석 취소 대화상자 -> cancelled 상태 전환 검증(모바일 포함).
  for (const { width, height } of VIEWPORTS) {
    let currentStatus = 'running';
    const { context, calls } = await installSyntheticJourneyContext(
      { viewport: { width, height } },
      {
        onStatus: () => ({ json: syntheticRunPayload(currentStatus) }),
        onCancel: () => {
          currentStatus = 'cancelled';
          return { json: syntheticRunPayload('cancelled') };
        },
      },
    );
    try {
      const page = await context.newPage();
      await page.goto(origin + '/' + SYNTHETIC_RUN_HASH);
      await page.locator('[data-run-status="running"]').waitFor();
      await page.getByRole('button', { name: '분석 취소', exact: true }).click();
      await page.getByRole('heading', { name: '실행을 취소할까요?' }).waitFor();
      await page.getByRole('button', { name: '실행 취소', exact: true }).click();

      const cancelled = page.locator('[data-run-status="cancelled"]');
      await cancelled.waitFor();
      assert.equal(calls.filter((c) => c.part === 'cancel').length, 1);
      await cancelled.getByText('분석 취소', { exact: true }).waitFor();
      await cancelled.getByText('요청에 따라 실행을 취소했습니다.', { exact: true }).waitFor();
      assert.equal(await cancelled.locator('img.mascot').getAttribute('data-mascot'), 'needs-check');
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);
      assert.equal(await page.locator('[data-action="reload-run"]').count(), 0);
      assert.equal(await page.locator(PREVIEW_TOOL_SELECTORS).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
      await context.close();
    }
  }
});
