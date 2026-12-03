// 12월 2일 승인된 홈·분석 레이아웃, 키보드 초점, 캐릭터와 모션 감소를 합성 자료로 검사한다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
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

// 사이드바 공통 머리 영역: 접기 버튼이 있는 화면도 '내 분석'과 같은 로고~'새 대화' 간격과 세로 위치를 쓴다.
// 사이드바 너비도 화면마다 같다(12월 3일 결정: '내 분석'을 채팅 홈·청약 프로필에 맞춤). 접으면 68px이다.
for (const width of [1440, 1100, 761]) {
  test(`sidebar width and new-chat button stay the same across screens and reloads at ${width}px`, async () => {
    const { context } = await guestContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const railBox = () => page.evaluate(() => {
        const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
        const rail = box('.rail');
        const button = box('.rail-new-chat');
        const logo = box('.rail-brand .brand-name');
        return { railLeft: rail.left, railWidth: rail.width,
          top: button.top, left: button.left, width: button.width, height: button.height,
          gap: logo && logo.height ? button.top - logo.bottom : null };
      });
      await page.goto(origin + '/#home');
      await page.locator('#chat-home-input').waitFor();
      const boxes = {};
      for (const [hash, ready] of [['#home', '#chat-home-input'], ['#profile', '.rail-new-chat'],
        ['#analyses', '.rail-new-chat']]) {
        await page.evaluate((value) => { location.hash = value; }, hash);
        await page.waitForFunction((value) => location.hash === value, hash);
        await page.locator(ready).first().waitFor();
        boxes[hash] = await railBox();
        await page.reload();
        await page.locator(ready).first().waitFor();
        assert.deepEqual(await railBox(), boxes[hash], `${hash} 새로고침 뒤 위치`);
      }
      const reference = boxes['#analyses'];
      assert.ok(reference.gap >= 20 && reference.gap <= 28, `로고와 새 대화 사이 ${reference.gap}px`);
      assert.equal(reference.railLeft, 0);
      assert.equal(reference.railWidth, 240, `'내 분석' 사이드바 너비`);
      for (const hash of ['#home', '#profile']) {
        assert.equal(boxes[hash].railLeft, reference.railLeft, `${hash} 사이드바 왼쪽`);
        assert.equal(boxes[hash].railWidth, reference.railWidth, `${hash} 사이드바 너비`);
        assert.equal(boxes[hash].top, reference.top, `${hash} 새 대화 세로 위치`);
        assert.equal(boxes[hash].gap, reference.gap, `${hash} 로고 간격`);
        assert.equal(boxes[hash].left, reference.left, `${hash} 새 대화 왼쪽 정렬`);
        assert.equal(boxes[hash].width, reference.width, `${hash} 새 대화 너비`);
        assert.equal(boxes[hash].height, reference.height, `${hash} 새 대화 높이`);
      }
      // 메뉴를 접으면 68px이 되고 '새 대화'의 세로 위치는 같다. 다시 펴면 원래 너비로 돌아온다.
      await page.evaluate(() => { location.hash = '#home'; });
      await page.locator('#chat-home-input').waitFor();
      await page.getByRole('button', { name: '메뉴 접기', exact: true }).click();
      const compact = await railBox();
      assert.equal(compact.railWidth, 68, '접힌 사이드바 너비');
      assert.equal(compact.top, reference.top);
      await page.getByRole('button', { name: '메뉴 펼치기', exact: true }).click();
      assert.equal((await railBox()).railWidth, reference.railWidth);
    } finally {
      await context.close();
    }
  });
}

// 모바일 경계(760px)부터는 세 화면 모두 사이드바를 숨기고 본문이 화면 너비를 쓴다.
test('the sidebar stays hidden on home, profile and analyses at the 760px mobile boundary', async () => {
  const { context } = await guestContext({ viewport: { width: 760, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#home');
    await page.locator('#chat-home-input').waitFor();
    for (const hash of ['#home', '#profile', '#analyses']) {
      await page.evaluate((value) => { location.hash = value; }, hash);
      await page.waitForFunction((value) => location.hash === value, hash);
      await page.locator('.mobile-nav').first().waitFor();
      assert.equal(await page.locator('.rail').isVisible(), false, `${hash} 사이드바 숨김`);
      const workLeft = await page.locator('.work').evaluate((el) => el.getBoundingClientRect().left);
      assert.equal(workLeft, 0, `${hash} 본문 왼쪽`);
      assert.ok(await noOverflow(page), `${hash} 가로 넘침 없음`);
    }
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

// 합성 자료로 사이드바 선택 스타일(왼쪽 선 없음·포커스 링 유지)과 로그인 사용자 화면의 아바타·헤더·시안 도구 비노출을 검증한다.
const FORBIDDEN_REVIEW_SELECTOR = [
  '.capture-design-switcher',
  '.home-review-controls',
  '.conversation-review-controls',
  '.profile-review-controls',
  '.journey-preview-toolbar',
  '.journey-review-controls',
  '.capture-about',
].join(', ');

// 대상 바로 앞의 초점 가능 요소에서 Tab을 눌러 키보드 초점으로 대상에 들어간 뒤 외곽선 형태를 읽는다.
async function tabIntoFocusStyle(page, selector) {
  await page.locator(selector).evaluate((target) => {
    const focusable = [...document.querySelectorAll('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    focusable[focusable.indexOf(target) - 1].focus();
  });
  await page.keyboard.press('Tab');
  return page.locator(selector).evaluate((el) => document.activeElement === el && el.matches(':focus-visible') && getComputedStyle(el).outlineStyle);
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`signed-in workspace removes sidebar left bar, keeps focus ring, aligns chat avatars and hides design review UI at ${width}x${height}`, async () => {
    const comparisonFixture = JSON.parse(
      await readFile(new URL('../../public/app/assets/comparison-example.json', import.meta.url), 'utf8'),
    );
    const owner = { id: 'a9000000-0000-4000-8000-000000000001', email: 'design-check@example.invalid' };
    const chatId = 'a9000000-0000-4000-8000-000000000002';
    const aid = 'a9000000-0000-4000-8000-000000000003';
    const rid = 'a9000000-0000-4000-8000-000000000004';
    const snap = 'a9000000-0000-4000-8000-000000000005';
    const profileId = 'a9000000-0000-4000-8000-000000000006';

    const context = await browser.newContext({ viewport: { width, height } });
    await context.addInitScript(({ user, pid, analysisId, runId }) => {
      const profilePayload = {
        contractVersion: 'shared-profile/v1',
        revision: 2,
        updatedAt: '2026-12-01T02:00:00Z',
        conditions: {
          region_codes: ['11200'],
          sale_price_budget_max_won: '750000000',
          exclusive_area_class_min: 59,
          exclusive_area_class_max: 84,
        },
        destination: null,
        proposals: [],
        nextCursor: null,
        profiles: [
          {
            id: pid,
            name: '합성 기본 프로필',
            conditions: {
              region_codes: ['11200'],
              sale_price_budget_max_won: '750000000',
              exclusive_area_class_min: 59,
              exclusive_area_class_max: 84,
            },
            destination: null,
          },
        ],
        selectedProfile: { id: pid, name: '합성 기본 프로필' },
        namedHistory: [
          { action: 'create', changes: { name: [null, '합성 기본 프로필'] }, createdAt: '2026-12-01T02:00:00Z' },
        ],
      };
      const auth = {
        getSession: async () => ({
          data: { session: { user: { ...user, is_anonymous: false }, access_token: 'SYNTHETIC_DESIGN_TOKEN' } },
          error: null,
        }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      };
      const query = {
        select() { return this; },
        eq() { return this; },
        not() { return this; },
        order() { return this; },
        limit: async () => ({
          data: [{ id: analysisId, latest_run_id: runId, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-12-01T02:00:00Z' }],
          error: null,
        }),
      };
      const rpcBuilder = (data) => ({
        setHeader() { return this; },
        abortSignal() { return this; },
        then(resolve, reject) { return Promise.resolve({ data, error: null }).then(resolve, reject); },
      });
      globalThis.supabase = {
        createClient: () => ({
          auth,
          from: () => query,
          rpc: (name) => {
            if (name === 'read_search_profile') return rpcBuilder(profilePayload);
            if (name === 'list_profile_regions') {
              return rpcBuilder({ contractVersion: 'profile-regions/v1', regions: [{ code: '11200', name: '서울특별시 성동구' }] });
            }
            if (name === 'list_recent_analyses') {
              return rpcBuilder([
                { analysisId, runId, title: '합성 가람 아파트', status: 'completed', updatedAt: '2026-12-01T02:00:00Z', modelNo: '01', houseType: '084.0000A', areaClass: 84 },
              ]);
            }
            return rpcBuilder(null);
          },
        }),
      };
    }, { user: owner, pid: profileId, analysisId: aid, runId: rid });

    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;
      if (p === '/api/v1/chats') {
        return route.fulfill({
          json: {
            contractVersion: 'chat-home/v1',
            chats: [
              {
                chatId,
                title: '합성 청약 상담',
                createdAt: '2026-12-01T01:00:00Z',
                updatedAt: '2026-12-01T01:05:00Z',
                lastActivityAt: '2026-12-01T01:05:00Z',
                messageCount: 2,
                analysisCount: 0,
                lastMessagePreview: '합성 성동구 공고 알려줘',
                latestAnalysis: null,
              },
            ],
            nextCursor: null,
          },
        });
      }
      if (p === `/api/v1/chats/${chatId}`) {
        return route.fulfill({
          json: {
            contractVersion: 'chat-detail/v1',
            chat: {
              chatId,
              title: '합성 청약 상담',
              createdAt: '2026-12-01T01:00:00Z',
              updatedAt: '2026-12-01T01:05:00Z',
              lastActivityAt: '2026-12-01T01:05:00Z',
              messageCount: 2,
              analysisCount: 0,
            },
            messages: [
              {
                id: 'a9000000-0000-4000-8000-000000000011',
                role: 'user',
                content: '합성 성동구 공고 알려줘',
                createdAt: '2026-12-01T01:01:00Z',
                agentReply: {
                  id: 'a9000000-0000-4000-8000-000000000013',
                  status: 'answered',
                  model: 'gpt-6.2-sol',
                  assistantMessageId: 'a9000000-0000-4000-8000-000000000012',
                  answer: '합성 AI 응답 본문입니다. 아바타와 겹치지 않아야 합니다.',
                  citations: [],
                  completedAt: '2026-12-01T01:02:00Z',
                },
              },
              {
                id: 'a9000000-0000-4000-8000-000000000012',
                role: 'assistant',
                content: '합성 기본 응답 본문입니다.',
                createdAt: '2026-12-01T01:01:30Z',
              },
            ],
            analyses: [],
          },
        });
      }
      if (p === '/api/v1/notices/recommendations') {
        return route.fulfill({
          json: {
            contractVersion: 'home-recommendations/v1',
            status: 'ready',
            asOf: '2026-12-01',
            publicationScope: 'recent_60_days',
            publicationWindow: { start: '2026-10-02', end: '2026-12-01' },
            notices: [
              {
                houseManageNo: '9900000101',
                noticeNo: '9900000101',
                edition: '2026-11-10',
                noticeSource: 'applyhome_apt',
                title: '합성 가람 아파트',
                regionName: '서울특별시 성동구',
                kind: 'new_sale',
                applicationStatus: 'open',
                application: { start: '2026-11-28', end: '2026-12-05' },
                models: [
                  { modelNo: '01', houseType: '084.0000A', areaClass: 84, apiTopPriceWon: '750000000' },
                  { modelNo: '02', houseType: '059.0000C', areaClass: 59, apiTopPriceWon: '650000000' },
                ],
              },
            ],
          },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation`) {
        return route.fulfill({
          json: {
            contractVersion: 'analysis-conversation/v1',
            analysisId: aid,
            runId: rid,
            hasEarlier: false,
            turns: [
              {
                id: 'a9000000-0000-4000-8000-000000000020',
                runId: rid,
                message: '합성 비교 질문',
                intent: 'inclusion',
                createdAt: '2026-12-01T02:01:00Z',
                answer: '합성 비교 응답 본문입니다.',
                proposal: null,
              },
            ],
          },
        });
      }
      return route.continue();
    });

    async function assertNoDesignReviewLeak(page) {
      assert.equal(await page.locator(FORBIDDEN_REVIEW_SELECTOR).count(), 0);
      const text = await page.evaluate(() => document.body.innerText);
      assert.equal(text.includes('성수 라일락파크'), false);
      assert.equal(text.includes('시안 화면'), false);
      assert.equal(await noOverflow(page), true);
    }

    async function assertAvatarAligned(locator) {
      const info = await locator.evaluate((article) => {
        const avatar = article.querySelector('.conv-mascot.hc-assistant-avatar');
        const img = avatar?.querySelector('img');
        const body = article.querySelector('.chat-bubble-body, .conv-msg-body, .hc-msg-body');
        if (!avatar || !img || !body) return null;
        const avStyle = getComputedStyle(avatar);
        const imgStyle = getComputedStyle(img);
        const avRect = avatar.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        return {
          position: avStyle.position,
          overflow: avStyle.overflow,
          imgPosition: imgStyle.position,
          noOverlap: avRect.right <= bodyRect.left + 1,
        };
      });
      assert.ok(info, 'expected .conv-mascot.hc-assistant-avatar with aligned image');
      assert.equal(info.position, 'relative');
      assert.equal(info.overflow, 'hidden');
      assert.equal(info.imgPosition, 'absolute');
      assert.equal(info.noOverlap, true);
    }

    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));

      // 1) 홈 화면 + 추천 공고 카드 마크업 정합성
      await page.goto(origin + '/#home');
      const card = page.getByRole('article', { name: '합성 가람 아파트' });
      await card.waitFor();
      assert.equal(await card.locator('label.home-model-line > span').innerText(), '주택형');
      assert.equal(await card.locator('.home-notice-price > span > small').innerText(), '(옵션 제외)');
      await assertNoDesignReviewLeak(page);

      // 2) 전체 대화 화면: 헤더에 제목 변경 버튼 없음 + 공통 아바타 정렬·비겹침
      await page.goto(origin + `/#chat/${chatId}`);
      await page.getByRole('heading', { name: '청약이와 집 찾기' }).waitFor();
      assert.equal(await page.locator('.hc-conversation-head button, .chat-rename-form').count(), 0);
      assert.equal((await page.locator('.hc-conversation-head').innerText()).includes('제목 변경'), false);
      await assertAvatarAligned(page.locator('.hc-chat--full .hc-msg-assistant').first());
      await assertAvatarAligned(page.locator('.hc-chat--full .chat-agent-card').first());
      await assertNoDesignReviewLeak(page);

      // 3) 분석 결과 화면: 공통 아바타 정렬·비겹침 + 시안 도구 미노출
      await page.goto(origin + `/#run/${aid}/${rid}`);
      await page.locator('[data-result-status]').waitFor();
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
      await page.locator('.conv-msg-agent').first().waitFor();
      await assertAvatarAligned(page.locator('.conv-msg-agent').first());
      await assertNoDesignReviewLeak(page);

      // 4) 청약 프로필 화면 + 사이드바 선택 표시(왼쪽 선 없음, 옅은 배경, 키컬러 텍스트·아이콘, 키보드 포커스 링 유지)
      await page.goto(origin + '/#profile');
      await page.getByRole('heading', { level: 1, name: '청약 프로필', exact: true }).waitFor();
      await page.locator('.profile-history > summary').click();
      await page.locator('.profile-history-footnote').getByText('프로필을 수정해도 기존 분석과 보고서의 조건은 유지돼요.').waitFor();

      if (width === 1440) {
        const checkRailActive = async () => {
          const style = await page.locator('.rail .nav-item.active').evaluate((el) => {
            const cs = getComputedStyle(el);
            const iconCs = getComputedStyle(el.querySelector('.icon'));
            const probe = document.createElement('span');
            probe.style.color = 'var(--primary)';
            document.body.append(probe);
            const primaryColor = getComputedStyle(probe).color;
            probe.remove();
            return {
              boxShadow: cs.boxShadow,
              borderLeftWidth: cs.borderLeftWidth,
              backgroundColor: cs.backgroundColor,
              color: cs.color,
              iconColor: iconCs.color,
              primaryColor,
            };
          });
          assert.equal(style.boxShadow, 'none');
          assert.equal(style.borderLeftWidth, '0px');
          assert.notEqual(style.backgroundColor, 'rgba(0, 0, 0, 0)');
          assert.equal(style.color, style.primaryColor);
          assert.equal(style.iconColor, style.primaryColor);
        };
        await checkRailActive();
        // 사이드바 접힘 상태에서도 동일하게 왼쪽 선 없음·키컬러 유지
        await page.getByRole('button', { name: '메뉴 접기', exact: true }).click();
        assert.equal(await page.locator('.rail-toggle').getAttribute('aria-expanded'), 'false');
        await checkRailActive();
        await page.getByRole('button', { name: '메뉴 펼치기', exact: true }).click();
        assert.equal(await page.locator('.rail-toggle').getAttribute('aria-expanded'), 'true');

        // 키보드 Tab으로 선택 항목에 들어가도 :focus-visible 외곽선이 유지된다.
        assert.equal(await tabIntoFocusStyle(page, '.rail .nav-item.active'), 'solid');
      } else {
        const activeNav = page.locator('.mobile-nav .active');
        const mobileStyle = await activeNav.evaluate((el) => {
          const cs = getComputedStyle(el);
          return { boxShadow: cs.boxShadow, borderLeftWidth: cs.borderLeftWidth, text: el.innerText.trim() };
        });
        assert.equal(mobileStyle.boxShadow, 'none');
        assert.equal(mobileStyle.borderLeftWidth, '0px');
        // 모바일 하단 메뉴에는 청약 프로필 항목이 없어 #profile에서는 계정 버튼이 선택 상태다.
        assert.equal(mobileStyle.text, '계정');
        assert.equal(await tabIntoFocusStyle(page, '.mobile-nav .active'), 'solid');
      }

      await assertNoDesignReviewLeak(page);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
