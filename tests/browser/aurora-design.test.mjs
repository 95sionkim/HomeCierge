// Aurora 디자인 적용(2026-11-30)을 실제 네트워크·계정 없이 합성 자료로 검사한다.
// 채팅 홈 v1.0 구성, 분석 화면 v1.1(단계 표시·선택 요약·검토 탭·탭 머리·다음 행동), 캐릭터 상태, 모션 감소, 키보드 초점.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';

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

async function guestContext(options = {}) {
  const context = await browser.newContext(options);
  const apiCalls = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/v1/') && url.pathname !== '/api/v1/client-config') apiCalls.push(url.pathname);
    return route.continue();
  });
  return { context, apiCalls };
}

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// 모든 캐릭터는 대체 텍스트 속성을 갖고, 장식이면 비워 화면 낭독기에서 숨긴다. 앱용 이미지는 256px로 줄인 파일을 읽는다.
async function assertMascots(page) {
  const mascots = await page.locator('img.mascot').evaluateAll((items) => Promise.all(items.map(async (img) => {
    await img.decode();
    return {
      alt: img.getAttribute('alt'), hidden: img.getAttribute('aria-hidden'), natural: img.naturalWidth,
      state: img.dataset.mascot, src: new URL(img.src).pathname,
    };
  })));
  assert.ok(mascots.length > 0);
  for (const m of mascots) {
    assert.equal(typeof m.alt, 'string');
    if (m.alt === '') assert.equal(m.hidden, 'true');
    assert.match(m.src, /^\/app\/brand\/mascot\/0[1-7]-[a-z-]+\.png$/);
    assert.ok(m.natural > 0 && m.natural <= 256, 'app mascot files load at up to 256px');
  }
  return mascots;
}

for (const width of [1440, 390]) {
  test(`chat home at ${width}px follows the v1.0 layout and the condition example fills the composer without sending`, async () => {
    const { context, apiCalls } = await guestContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + '/#home');
      const hero = page.locator('.home-hero');
      await hero.getByRole('heading', { level: 1, name: '조건을 이야기하면, 맞는 공고를 근거와 함께 찾아요.' }).waitFor();
      assert.equal(await hero.locator('h1 .gradient-text').innerText(), '맞는 공고를 근거와 함께 찾아요.');
      assert.equal(await hero.locator('.home-chip').innerText(), '대화로 찾는 나의 첫 집');
      assert.equal(await hero.locator('img.mascot[data-mascot="welcome"]').getAttribute('width'), '128');
      // 안내 칩 → 캐릭터 → 제목 → 설명 → 입력창 순서.
      const order = await hero.evaluate((section) => ['.home-chip', '.home-visual', 'h1', '.home-lead', '#chat-home-form']
        .map((selector) => section.querySelector(selector).getBoundingClientRect().top));
      assert.deepEqual([...order].sort((a, b) => a - b), order);
      assert.equal(await page.locator('.home-prompts .chat-start-card').count(), 3);
      assert.deepEqual((await page.locator('.home-flow li').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ')), ['01 질문을 조건으로', '02 조건에 맞는 공고로', '03 근거 있는 검토로']);
      // 합성 화면 안내 문구는 실제 앱에 쓰지 않는다. 합성 예시 채팅은 계속 '합성 자료'로 표시한다.
      assert.equal(await page.getByText('합성 화면 시안').count(), 0);
      await page.locator('.chat-eyebrow').getByText('합성 자료', { exact: true }).waitFor();

      await page.locator('[data-home-prompt="conditions"]').click();
      const input = page.locator('#chat-home-input');
      assert.equal(await input.inputValue(), '광진구나 성동구에서 7억 이하, 59㎡형 정도로 찾아줘');
      assert.equal(await input.evaluate((el) => el === document.activeElement), true);
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert.deepEqual(apiCalls, []);
      await assertMascots(page);
      assert.equal(await noOverflow(page), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('the root opens chat home, with notices available in the menu and no separate custom search entry', async () => {
  const { context, apiCalls } = await guestContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/');
    await page.locator('#chat-home-input').waitFor();
    assert.equal(await page.title(), '채팅 홈 | HomeCierge');
    assert.equal(await page.locator('nav a[href="#search"]').count(), 0);
    await page.locator('.rail-menu a[href="#notices"]').click();
    await page.locator('#notice-search').waitFor();
    const brand = page.locator('.rail .rail-brand');
    assert.equal(await brand.getAttribute('aria-label'), '홈시어지 HomeCierge 홈');
    assert.equal(await brand.locator('img.mascot').getAttribute('alt'), '');
    assert.deepEqual((await brand.locator('.brand-name').innerText()).split('\n'), ['홈시어지', 'HomeCierge']);
    const newChat = page.getByRole('link', { name: '새 대화', exact: true });
    await newChat.focus();
    await newChat.press('Enter');
    await page.waitForFunction(() => location.hash === '#home');
    await page.waitForFunction(() => document.activeElement?.id === 'chat-home-input');
    assert.deepEqual(apiCalls, []);
  } finally {
    await context.close();
  }
});

for (const width of [1440, 390]) {
  test(`analysis at ${width}px shows the journey, ordered review tabs, tab guide and accessible conversation`, async () => {
    const { context, apiCalls } = await guestContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + '/#sample/saved');
      await page.locator('[data-result-status]').waitFor();

      const journey = page.locator('.analysis-journey');
      assert.equal(await journey.locator('li').count(), 4);
      assert.equal((await journey.locator('li[aria-current="step"]').innerText()).replace(/\s+/g, ''), '03가격·생활확인');
      assert.equal(await journey.locator('li.done').count(), 2);

      // Q-53: 주거전용면적 평형을 먼저, 공급면적은 부가 정보. 확인 호실 소계는 분양가 + 필수 옵션 기준.
      const summary = page.getByRole('region', { name: '선택한 집' });
      await summary.getByText('합성 가람 아파트', { exact: true }).waitFor();
      const summaryText = await summary.innerText();
      assert.match(summaryText, /84㎡형 · 전용 84\.0000㎡/);
      assert.match(summaryText, /확인 호실 소계 7억 1,000만 원/);
      assert.doesNotMatch(summaryText, /±5%|최근접/);
      if (width === 1440) assert.match(summaryText, /공급 112\.40㎡ \(부가 정보\)/);
      else assert.equal(await summary.locator('.selection-supply').isVisible(), false);
      assert.equal(await summary.getByRole('link', { name: '선택 변경' }).getAttribute('href'), '#notices');

      const tabs = page.locator('.analysis-tabs a');
      assert.deepEqual(await tabs.allInnerTexts(), ['가격 비교', '내 자금', '출퇴근', '지역 뉴스', '보고서']);
      assert.equal(await page.locator('.analysis-tabs a[aria-current="page"]').innerText(), '가격 비교');

      const guide = page.locator('.tab-guide[data-guide="comparison"]');
      assert.equal(await guide.locator('.tab-guide-question').innerText(), '선택한 집의 가격을 근거와 함께 볼게요.');
      assert.equal(await guide.locator('img.mascot').getAttribute('data-mascot'), 'complete');

      assert.equal(await page.locator('.next-step').count(), 0);
      assert.equal(await page.locator('.comparison-stage .conversation-panel').count(), 0);
      if (width === 1440) {
        const [chatRight, resultsLeft] = await page.evaluate(() => [
          document.querySelector('.analysis-chat').getBoundingClientRect().right,
          document.querySelector('.analysis-results').getBoundingClientRect().left,
        ]);
        assert.ok(chatRight < resultsLeft);
      } else {
        const toggle = page.getByRole('button', { name: '비교 대화', exact: true });
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await toggle.click();
        await page.getByRole('heading', { name: '비교 대화', exact: true }).waitFor();
        await toggle.click();
      }

      // 키보드로 탭을 열면 검토 탭의 현재 위치와 안내가 바뀐다.
      const fundingTab = page.getByRole('link', { name: '내 자금', exact: true });
      await page.getByRole('link', { name: '가격 비교', exact: true }).press('Tab');
      assert.equal(await fundingTab.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle), 'solid');
      await fundingTab.press('Enter');
      await page.locator('.fund-total').waitFor();
      assert.equal(await page.locator('.analysis-tabs a[aria-current="page"]').innerText(), '내 자금');
      await page.locator('.tab-guide[data-guide="funding"]').waitFor();
      assert.equal(await page.locator('.next-step').count(), 0);

      // 보고서 탭은 04 검토 정리 단계이며 다음 행동이 없다.
      await page.getByRole('link', { name: '보고서', exact: true }).click();
      await page.locator('.report-document').waitFor();
      assert.equal((await journey.locator('li[aria-current="step"]').innerText()).replace(/\s+/g, ''), '04검토정리');
      assert.equal(await page.locator('.next-step').count(), 0);
      assert.equal(await page.locator('.tab-guide[data-guide="report"] img.mascot').getAttribute('data-mascot'), 'complete');

      await assertMascots(page);
      assert.equal(await noOverflow(page), true);
      assert.deepEqual(apiCalls, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('a held comparison guide uses the needs-check character with the held wording, not a verdict', async () => {
  const { context } = await guestContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#sample/held');
    const guide = page.locator('.tab-guide[data-guide="comparison"]');
    await guide.waitFor();
    assert.equal(await guide.locator('img.mascot').getAttribute('data-mascot'), 'needs-check');
    assert.match(await guide.locator('.tab-guide-detail').innerText(), /공고 가격은 확인했어요.*주변 실거래/);
    await page.getByRole('heading', { name: '주변 실거래 비교를 일부 보류했습니다' }).waitFor();
  } finally {
    await context.close();
  }
});

test('empty, failed and loading states show the matching character next to the words', async () => {
  const { context } = await guestContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#notices');
    await page.locator('button.notice-card').first().waitFor();
    await page.locator('#notice-search').fill('합성 결과 없음 검색어');
    const empty = page.locator('.empty-state').filter({ hasText: '표시할 공고가 없습니다.' });
    await empty.waitFor();
    assert.equal(await empty.locator('img.mascot').getAttribute('data-mascot'), 'empty');
    assert.equal(await empty.locator('img.mascot').getAttribute('alt'), '');

    // 합성 목록을 읽지 못하면 오류 문구와 다시 시도 캐릭터를 함께 보인다.
    await context.route('**/app/assets/directory-example.json', (route) => route.fulfill({ status: 503, body: '' }));
    const failed = await context.newPage();
    await failed.goto(origin + '/#notices');
    const error = failed.locator('.empty-state').filter({ hasText: '공고를 불러오지 못했습니다.' });
    await error.waitFor();
    assert.equal(await error.locator('img.mascot').getAttribute('data-mascot'), 'retry');
    await error.getByRole('button', { name: '다시 조회' }).waitFor();
  } finally {
    await context.close();
  }
});

test('decorative motion stops when the system asks for reduced motion', async () => {
  for (const [reducedMotion, expected] of [['no-preference', 'home-float'], ['reduce', 'none']]) {
    const { context } = await guestContext({ viewport: { width: 1440, height: 900 }, reducedMotion });
    try {
      const page = await context.newPage();
      await page.goto(origin + '/#home');
      // 세션 확인이 끝나면 홈이 다시 그려진다. 현재 문서의 캐릭터를 찾은 프레임에서 스타일도 읽는다.
      const animation = await page.waitForFunction(() => {
        const mascot = document.querySelector('.home-hero img.home-mascot');
        if (!mascot || !document.querySelector('.topbar button[data-action="auth"]:enabled')) return false;
        return getComputedStyle(mascot).animationName;
      });
      assert.equal(await animation.jsonValue(), expected);
    } finally {
      await context.close();
    }
  }
});
