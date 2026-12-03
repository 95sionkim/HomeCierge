// 12월 2일 승인된 홈·분석 레이아웃, 키보드 초점, 캐릭터와 모션 감소를 합성 자료로 검사한다.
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
  test(`chat home at ${width}px shows the three home sections and the condition example fills the composer without sending`, async () => {
    const { context, apiCalls } = await guestContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + '/#home');
      const hero = page.locator('.home-hero');
      await hero.getByRole('heading', { level: 1, name: '나에게 맞는 청약, 청약이와 찾아요.' }).waitFor();
      assert.equal(await hero.locator('h1 .gradient-text').innerText(), '청약이와 찾아요.');
      assert.equal(await hero.locator('img.mascot[data-mascot="welcome"]').getAttribute('width'), '128');
      assert.deepEqual(await hero.locator('.orbit-label').allInnerTexts(), ['청약 공고', '가격 비교', '자금 계획']);
      const order = await hero.evaluate(section => ['.home-visual', 'h1', '.home-lead', '#chat-home-form']
        .map(selector => section.querySelector(selector).getBoundingClientRect().top));
      assert.deepEqual([...order].sort((a, b) => a - b), order);
      assert.deepEqual(await page.locator('.home-redesign h2').allInnerTexts(), ['이어서 살펴보기', '내 조건에 맞는 공고', '다른 방법으로 찾기']);
      assert.equal(await page.locator('.home-resume-list li, .home-notice-card').count(), 0);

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
  test(`analysis at ${width}px shows selected home, five review tabs, keyboard navigation and accessible questions`, async () => {
    const { context, apiCalls } = await guestContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + '/#sample/saved');
      await page.locator('[data-result-status]').waitFor();

      const summary = page.getByRole('region', { name: '선택한 집' });
      await summary.getByText('합성 가람 아파트', { exact: true }).waitFor();
      assert.match(await summary.innerText(), /84㎡형 · 전용 84\.0000㎡/);
      if (width === 1440) assert.match(await summary.innerText(), /공급 112\.40㎡/);
      assert.equal(await summary.getByRole('link', { name: '다른 공고 보기' }).getAttribute('href'), '#notices');
      // 분석 조건은 펼침 없이 일반 텍스트 제목과 다섯 항목 개요로 보인다.
      const conditionBar = page.getByRole('region', { name: '분석 조건' });
      assert.equal(await conditionBar.locator('.condition-key').evaluate(el => el.tagName), 'SPAN');
      assert.equal(await page.locator('[data-action="toggle-condition-details"], #condition-details, details.condition-bar').count(), 0);
      await conditionBar.locator('#analysis-conditions').getByText('공고 번호', { exact: true }).waitFor();
      assert.equal(await conditionBar.locator('.condition-area strong').innerText(), '84㎡형');

      const tabs = page.locator('.analysis-tabs a');
      assert.deepEqual(await tabs.allInnerTexts(), ['가격 비교', '내 자금', '출퇴근', '지역 뉴스', '보고서']);
      assert.equal(await page.locator('.analysis-tabs a[aria-current="page"]').innerText(), '가격 비교');

      await page.getByRole('heading', { name: '가격 비교', exact: true }).waitFor();
      await page.locator('.result-heading').getByText('비교 검산 완료').waitFor();
      await page.getByRole('heading', { name: /별 공고 가격/ }).waitFor();
      if (width === 1440) {
        const [chatRight, resultsLeft] = await page.evaluate(() => [
          document.querySelector('.analysis-chat').getBoundingClientRect().right,
          document.querySelector('.analysis-results').getBoundingClientRect().left,
        ]);
        assert.ok(chatRight < resultsLeft);
      } else {
        const toggle = page.getByRole('button', { name: '청약이에게 물어보기', exact: true });
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await toggle.click();
        await page.getByRole('heading', { name: '청약이에게 물어보기', exact: true }).waitFor();
        await toggle.click();
      }

      // 키보드로 탭을 열면 검토 탭의 현재 위치와 안내가 바뀐다.
      const fundingTab = page.getByRole('link', { name: '내 자금', exact: true });
      await page.getByRole('link', { name: '가격 비교', exact: true }).press('Tab');
      assert.equal(await fundingTab.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle), 'solid');
      await fundingTab.press('Enter');
      await page.locator('.fund-total').waitFor();
      assert.equal(await page.locator('.analysis-tabs a[aria-current="page"]').innerText(), '내 자금');
      await page.getByRole('button', { name: /자금 관리/ }).waitFor();
      await page.getByRole('link', { name: '보고서', exact: true }).click();
      await page.locator('.report-document').waitFor();
      assert.equal(await page.locator('.analysis-tabs a[aria-current="page"]').innerText(), '보고서');

      await assertMascots(page);
      assert.equal(await noOverflow(page), true);
      assert.deepEqual(apiCalls, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('a held comparison keeps the confirmed notice prices and discloses unresolved market evidence', async () => {
  const { context } = await guestContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#sample/held');
    await page.getByRole('heading', { name: '주변 실거래 비교를 일부 보류했습니다' }).waitFor();
    await page.getByRole('heading', { name: /별 공고 가격/ }).waitFor();
    await page.locator('.hold-panel').getByRole('heading', { name: '확인하지 못한 항목' }).waitFor();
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
