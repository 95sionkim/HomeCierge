// 완료된 비교 분석 대화 UI의 데스크톱·모바일, IME·키보드, 복원·오류·409 재시도·계정 전환·게스트 예시를 검증한다.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';
import { createHandler } from '../../src/server/handler.ts';
import { parseComparisonSnapshot } from '../../src/server/analysis-runs.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function installMockAuth(context, initialUser, analyses = []) {
  await context.addInitScript(
    ({ user, rows }) => {
      let current = user;
      let listeners = [];
      window.__mockAuth = {
        switchUser(nextUser) {
          current = nextUser;
          for (const cb of listeners) cb(nextUser ? 'SIGNED_IN' : 'SIGNED_OUT', nextUser ? { user: nextUser, access_token: 'TOKEN_' + nextUser.id } : null);
        },
        setAnalyses(nextRows) {
          rows = nextRows;
        },
      };
      const auth = {
        getSession: async () => ({
          data: { session: current ? { user: current, access_token: 'TOKEN_' + current.id } : null },
          error: null,
        }),
        signInWithPassword: async ({ email }) => {
          const next = current && current.email === email
            ? current
            : { id: 'b2000000-0000-4000-8000-000000000099', email };
          current = next;
          const session = { user: current, access_token: 'TOKEN_' + current.id };
          return { data: { session }, error: null };
        },
        signOut: async () => {
          current = null;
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
      const query = {
        select() { return this; },
        eq() { return this; },
        not() { return this; },
        order() { return this; },
        limit: async () => ({ data: rows, error: null }),
      };
      globalThis.supabase = { createClient: () => ({ auth, from: () => query }) };
    },
    { user: initialUser, rows: analyses },
  );
}

for (const width of [1440, 390]) {
  test(`authenticated comparison conversation layout, IME, code points, XSS safety and approve/reject/cancel at ${width}px`, async () => {
    const aid = 'a1000000-0000-4000-8000-000000000010';
    const rid1 = 'a1000000-0000-4000-8000-000000000011';
    const rid2 = 'a1000000-0000-4000-8000-000000000012';
    const snap1 = 'a1000000-0000-4000-8000-000000000013';
    const snap2 = 'a1000000-0000-4000-8000-000000000014';
    const owner = { id: 'a1000000-0000-4000-8000-000000000015', email: 'buyer@example.invalid' };

    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await installMockAuth(ctx, owner, [
      { id: aid, latest_run_id: rid1, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
    ]);

    const turnsByRun = {
      [rid1]: [
        {
          id: 'turn-initial',
          runId: rid1,
          message: '기존 질문입니다',
          intent: 'inclusion',
          createdAt: '2026-11-10T01:01:00Z',
          answer: '가람동에서 공급면적 ±5% 기준을 충족한 거래만 포함했습니다.',
          proposal: null,
        },
        ...Array.from({ length: 8 }, (_, index) => ({
          id: 'history-' + (index + 1),
          runId: rid1,
          message: '합성 문의 ' + (index + 1),
          intent: 'price',
          createdAt: '2026-11-10T01:02:00Z',
          answer: '저장된 비교 결과에서 표시하는 합성 답변입니다.',
          proposal: null,
        })),
      ],
      [rid2]: [
        {
          id: 'turn-run2',
          runId: rid2,
          message: '새 실행 기록 확인',
          intent: 'period',
          createdAt: '2026-11-10T02:00:00Z',
          answer: '2026.10.12 – 2026.10.25 기간으로 재비교한 실행의 별도 대화입니다.',
          proposal: null,
        },
      ],
    };

    const run2States = ['queued', 'running', 'finished'];
    let run2Polls = 0;
    const postedMessages = [];
    const decisions = [];
    let conversationReads = 0;

    const comparison2 = structuredClone(comparisonFixture);
    comparison2.conditions.period.start = '2026-10-12';
    comparison2.conditions.period.end = '2026-10-25';

    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;

      if (p === `/api/v1/analyses/${aid}/runs/${rid1}`) {
        return route.fulfill({
          json: { analysisId: aid, runId: rid1, snapshotId: snap1, status: 'finished', input: { kind: 'snapshot' } },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid1}/result`) {
        return route.fulfill({
          json: { analysisId: aid, runId: rid1, snapshotId: snap1, result: comparisonFixture },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid2}`) {
        const status = run2States[Math.min(run2Polls, run2States.length - 1)];
        run2Polls++;
        return route.fulfill({
          json: {
            analysisId: aid,
            runId: rid2,
            snapshotId: status === 'finished' ? snap2 : null,
            status,
            submittedAt: '2026-11-10T01:55:00Z',
            input: { kind: 'snapshot' },
          },
        });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid2}/result`) {
        return route.fulfill({
          json: { analysisId: aid, runId: rid2, snapshotId: snap2, result: comparison2 },
        });
      }

      const convMatch = p.match(/^\/api\/v1\/analyses\/([^/]+)\/runs\/([^/]+)\/conversation$/);
      if (convMatch) {
        const rid = convMatch[2];
        if (req.method() === 'GET') {
          conversationReads++;
          return route.fulfill({
            json: {
              contractVersion: 'analysis-conversation/v1',
              analysisId: aid,
              runId: rid,
              hasEarlier: rid === rid1,
              turns: turnsByRun[rid] ?? [],
            },
          });
        }
        if (req.method() === 'POST') {
          const body = req.postDataJSON();
          assert.match(body.requestId, UUID_RE);
          postedMessages.push(body);
          const id = 'turn-' + postedMessages.length;
          let turn;
          if (body.message.includes('최근 6개월')) {
            turn = {
              id,
              runId: rid,
              message: body.message,
              intent: 'change_period',
              createdAt: '2026-11-10T01:05:00Z',
              answer: '최근 6개월 기간 변경을 제안합니다.',
              proposal: {
                start: '2026-05-11',
                end: '2026-11-10',
                previousStart: '2026-10-10',
                previousEnd: '2026-10-31',
                status: 'pending',
                resultRunId: null,
              },
            };
          } else if (body.message.includes('2026-10-12')) {
            turn = {
              id,
              runId: rid,
              message: body.message,
              intent: 'change_period',
              createdAt: '2026-11-10T01:06:00Z',
              answer: '2026-10-12부터 2026-10-25까지 기간 변경을 제안합니다.',
              proposal: {
                start: '2026-10-12',
                end: '2026-10-25',
                previousStart: '2026-10-10',
                previousEnd: '2026-10-31',
                status: 'pending',
                resultRunId: null,
              },
            };
          } else {
            turn = {
              id,
              runId: rid,
              message: body.message,
              intent: 'inclusion',
              createdAt: '2026-11-10T01:04:00Z',
              answer: '안전한 답변 <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
              proposal: null,
            };
          }
          turnsByRun[rid] = [...(turnsByRun[rid] ?? []), turn];
          return route.fulfill({
            json: {
              contractVersion: 'analysis-conversation/v1',
              analysisId: aid,
              runId: rid,
              hasEarlier: rid === rid1,
              turns: turnsByRun[rid],
            },
          });
        }
      }

      const decMatch = p.match(/^\/api\/v1\/analyses\/([^/]+)\/runs\/([^/]+)\/conversation\/([^/]+)\/decision$/);
      if (decMatch && req.method() === 'POST') {
        const [, , rid, turnId] = decMatch;
        const body = req.postDataJSON();
        decisions.push({ rid, turnId, decision: body.decision });
        const statusMap = { approve: 'approved', reject: 'rejected', cancel: 'cancelled' };
        turnsByRun[rid] = turnsByRun[rid].map((t) =>
          t.id === turnId
            ? {
                ...t,
                proposal: {
                  ...t.proposal,
                  status: statusMap[body.decision],
                  resultRunId: body.decision === 'approve' ? rid2 : null,
                },
              }
            : t,
        );
        return route.fulfill({
          json: {
            contractVersion: 'analysis-conversation/v1',
            analysisId: aid,
            runId: rid,
            hasEarlier: rid === rid1,
            turns: turnsByRun[rid],
          },
        });
      }

      return route.continue();
    });

    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(`${origin}/#run/${aid}/${rid1}`);
      const toggle = page.getByRole('button', { name: '청약이에게 물어보기', exact: true });
      const input = page.locator('#conversation-input');
      if (width === 390) {
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        assert.equal(await input.isVisible(), false);
        await toggle.focus();
        await toggle.press('Enter');
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      }
      await page.getByRole('heading', { name: '청약이에게 물어보기' }).waitFor();
      await page.getByText('이전 대화가 더 있습니다. 이 실행의 최근 대화를 표시합니다.').waitFor();
      await page.getByText('기존 질문입니다', { exact: true }).waitFor();

      await page.locator('.comparison-stage').waitFor();
      assert.equal(await page.locator('.next-step, .comparison-stage .conversation-panel').count(), 0);
      if (width === 1440) {
        const results = page.locator('.analysis-results');
        const chat = page.locator('.analysis-chat');
        const resultBox = await results.boundingBox();
        const chatBox = await chat.boundingBox();
        assert.ok(chatBox.x + chatBox.width < resultBox.x && Math.abs(chatBox.y - resultBox.y) <= 1);
        assert.equal(await chat.evaluate(el => getComputedStyle(el).position), 'sticky');
        await page.getByRole('button', { name: '메뉴 접기', exact: true }).click();
        assert.equal(await page.locator('.rail-toggle').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.setViewportSize({ width: 1280, height: 900 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.getByRole('button', { name: '메뉴 펼치기', exact: true }).click();
        const stage1280 = await results.boundingBox();
        const conv1280 = await chat.boundingBox();
        assert.ok(conv1280.x + conv1280.width < stage1280.x);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      // 탭 전환은 같은 실행의 초안, 대화 스크롤, 내역을 보존한다.
      const thread = page.locator('.conv-thread');
      const threadNode = await thread.elementHandle();
      await input.fill('탭 전환 전 작성한 초안');
      await thread.evaluate((el) => { el.scrollTop = 90; });
      const scrollTop = await thread.evaluate((el) => el.scrollTop);
      assert.ok(scrollTop > 0);
      await page.getByRole('link', { name: '지역 뉴스', exact: true }).click();
      await page.getByRole('heading', { name: '지역 뉴스', exact: true }).waitFor();
      assert.equal(await input.inputValue(), '탭 전환 전 작성한 초안');
      assert.equal(await thread.evaluate((el) => el.scrollTop), scrollTop);
      assert.equal(await thread.evaluate((el, original) => el === original, threadNode), true);
      assert.equal(await page.getByText('기존 질문입니다', { exact: true }).count(), 1);
      await page.getByRole('link', { name: '가격 비교', exact: true }).click();
      await page.locator('.comparison-stage').waitFor();
      assert.equal(await input.inputValue(), '탭 전환 전 작성한 초안');
      assert.equal(await thread.evaluate((el) => el.scrollTop), scrollTop);
      assert.equal(await thread.evaluate((el, original) => el === original, threadNode), true);
      assert.equal(conversationReads, 1);
      if (width === 390) {
        await toggle.click();
        assert.equal(await input.isVisible(), false);
        await toggle.click();
        assert.equal(await thread.evaluate((el) => el.scrollTop), scrollTop);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      // 기존 대화에는 처음 방문용 예시가 나타나지 않는다. 직접 입력은 전송 전 초안이다.
      assert.equal(await page.locator('#conversation-examples').count(), 0);
      await input.fill('왜 이 거래만 포함됐어?');
      assert.equal(await input.inputValue(), '왜 이 거래만 포함됐어?');
      assert.equal(await input.evaluate((el) => el === document.activeElement), true);
      assert.equal(postedMessages.length, 0);

      // 한글 IME 조합 중 Enter는 전송하지 않는다.
      await input.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '왜' }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      assert.equal(postedMessages.length, 0);
      await input.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '왜' }));
      });

      // Shift+Enter는 줄바꿈이며 전송하지 않는다.
      await input.press('Shift+Enter');
      assert.equal(postedMessages.length, 0);

      // 801 코드포인트는 차단하고, 800 코드포인트(이모지/서로게이트 포함)는 허용한다.
      await input.fill('🏠'.repeat(801));
      await page.locator('#conversation-validation').getByText('800자(유니코드 문자 기준) 이하로 입력하세요.').waitFor();
      assert.equal(await page.locator('#conversation-send-btn').isDisabled(), true);
      assert.equal(postedMessages.length, 0);

      await input.fill('🏠'.repeat(800));
      assert.equal(await page.locator('#conversation-count').innerText(), '800 / 800');
      assert.equal(await page.locator('#conversation-send-btn').isDisabled(), false);

      // XSS 페이로드 안전 렌더링 확인 (Enter 전송).
      const payload = '왜 이 거래만 포함됐어? <img src=x onerror="window.__xss=3">';
      await input.fill(payload);
      await input.press('Enter');
      await page.getByText('안전한 답변 <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__xss ?? null), null);
      assert.equal(await page.locator('.conv-thread img:not(.mascot), .conv-thread script').count(), 0);

      // 제안 거절 (reject): 새 실행을 시작하지 않고 기존 조건 유지.
      await page.locator('#conversation-input').fill('최근 6개월로 다시 비교해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      const rejectCard = page.locator('.conv-approve').last();
      await rejectCard.getByText('이번 분석에만 적용', { exact: true }).waitFor();
      assert.equal(decisions.length, 0); // 자동 결정 없음
      await rejectCard.getByRole('button', { name: '거절', exact: true }).click();
      await rejectCard.getByText('거절했습니다. 기존 조건을 유지합니다.', { exact: true }).waitFor();
      assert.ok(page.url().endsWith(`#run/${aid}/${rid1}`));

      // 제안 취소 (cancel): 새 실행을 시작하지 않고 기존 조건 유지.
      await page.locator('#conversation-input').fill('2026-10-12부터 2026-10-25까지로 바꿔줘');
      await input.press('Enter');
      const cancelCard = page.locator('.conv-approve').last();
      await cancelCard.getByRole('button', { name: '취소', exact: true }).click();
      await cancelCard.getByText('취소했습니다. 기존 조건을 유지합니다.', { exact: true }).waitFor();
      assert.ok(page.url().endsWith(`#run/${aid}/${rid1}`));

      // 명시적 승인 (approve): 새 실행 #run/{aid}/{rid2}로 이동해 queued -> running -> finished 추적 + 원래 실행 링크 유지.
      await page.locator('#conversation-input').fill('2026-10-12부터 2026-10-25까지로 바꿔줘');
      await input.press('Enter');
      const approveCard = page.locator('.conv-approve').last();
      await approveCard.getByRole('button', { name: '이 조건으로 다시 비교' }).click();
      await page.waitForFunction((expected) => location.hash === expected, `#run/${aid}/${rid2}`);
      await page.locator('[data-run-status="queued"]').waitFor();
      await page.getByRole('link', { name: '이전 결과와 대화 보기' }).waitFor();

      // 실행 정보를 펼쳐도 상태 새로고침 버튼은 없으며, 자동 상태 확인으로 queued -> running -> finished가 이어진다.
      await page.locator('.journey-run-info summary').click();
      assert.equal(await page.getByRole('button', { name: '상태 새로고침' }).count(), 0);
      await page.locator('[data-run-status="running"]').waitFor();
      await page.locator('[data-run-status="finished"]').waitFor();

      // 새 실행은 자체 실행별 대화 기록을 표시한다.
      if (width === 390) await toggle.click();
      await page.getByText('2026.10.12 – 2026.10.25 기간으로 재비교한 실행의 별도 대화입니다.').waitFor();
      assert.equal(await page.getByText('기존 질문입니다', { exact: true }).count(), 0);

      // 이전 결과와 대화 보기 링크로 원래 실행에 다시 접근 가능하며, 원래 실행에 승인 기록과 새 실행 링크가 남아 있다.
      await page.getByRole('link', { name: '이전 결과와 대화 보기' }).click();
      await page.waitForFunction((expected) => location.hash === expected, `#run/${aid}/${rid1}`);
      if (width === 390) await toggle.click();
      await page.getByText('기존 질문입니다', { exact: true }).waitFor();
      assert.equal(
        await page.getByRole('link', { name: '새 실행 결과 보기' }).getAttribute('href'),
        `#run/${aid}/${rid2}`,
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}

test('errors, 409 conflict, retry with same client UUID, restore on reload/relogin, and account switch isolation', async () => {
  const aidA = 'c1000000-0000-4000-8000-000000000001';
  const ridA = 'c1000000-0000-4000-8000-000000000002';
  const snapA = 'c1000000-0000-4000-8000-000000000003';
  const userA = { id: 'c1000000-0000-4000-8000-000000000004', email: 'alice@example.invalid' };

  const aidB = 'd2000000-0000-4000-8000-000000000001';
  const ridB = 'd2000000-0000-4000-8000-000000000002';
  const snapB = 'd2000000-0000-4000-8000-000000000003';
  const userB = { id: 'd2000000-0000-4000-8000-000000000004', email: 'bob@example.invalid' };

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installMockAuth(ctx, userA, [
    { id: aidA, latest_run_id: ridA, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
  ]);

  let postScript = [
    { status: 503, body: { error: 'backend_unavailable' } },
    { status: 409, body: { error: 'conversation_conflict' } },
    { status: 200, makeProposal: true },
    { status: 409, body: { error: 'conversation_period_unavailable' } },
    { status: 429, body: { error: 'run_rate_limited' } },
    { status: 400, body: { error: 'invalid_conversation_input' } },
    { status: 403, body: { error: 'comparison_source_restricted' } },
    { status: 404, body: { error: 'run_not_found' } },
    { status: 409, body: { error: 'comparison_not_available' } },
  ];
  let decisionScript = [
    { status: 409, body: { error: 'conversation_conflict' } },
    { status: 200 },
  ];

  const seenPosts = [];
  const authHeaders = [];
  const turnsA = [];
  const turnsB = [
    {
      id: 'turn-b-1',
      runId: ridB,
      message: '사용자 B의 비공개 질문',
      intent: 'inclusion',
      createdAt: '2026-11-10T03:00:00Z',
      answer: '사용자 B의 실행에 저장된 답변입니다.',
      proposal: null,
    },
  ];

  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const auth = req.headers().authorization;

    if (p === `/api/v1/analyses/${aidA}/runs/${ridA}`) {
      if (auth !== 'Bearer TOKEN_' + userA.id) return route.fulfill({ status: 404, json: { error: 'run_not_found' } });
      return route.fulfill({ json: { analysisId: aidA, runId: ridA, snapshotId: snapA, status: 'finished', input: { kind: 'snapshot' } } });
    }
    if (p === `/api/v1/analyses/${aidA}/runs/${ridA}/result`) {
      if (auth !== 'Bearer TOKEN_' + userA.id) return route.fulfill({ status: 404, json: { error: 'run_not_found' } });
      return route.fulfill({ json: { analysisId: aidA, runId: ridA, snapshotId: snapA, result: comparisonFixture } });
    }
    if (p === `/api/v1/analyses/${aidB}/runs/${ridB}`) {
      return route.fulfill({ json: { analysisId: aidB, runId: ridB, snapshotId: snapB, status: 'finished', input: { kind: 'snapshot' } } });
    }
    if (p === `/api/v1/analyses/${aidB}/runs/${ridB}/result`) {
      return route.fulfill({ json: { analysisId: aidB, runId: ridB, snapshotId: snapB, result: comparisonFixture } });
    }

    if (p === `/api/v1/analyses/${aidA}/runs/${ridA}/conversation`) {
      authHeaders.push({ path: p, auth });
      if (req.method() === 'GET') {
        return route.fulfill({
          json: { contractVersion: 'analysis-conversation/v1', analysisId: aidA, runId: ridA, hasEarlier: false, turns: turnsA },
        });
      }
      if (req.method() === 'POST') {
        const payload = req.postDataJSON();
        seenPosts.push(payload);
        const step = postScript.shift() ?? { status: 200 };
        if (step.status !== 200) return route.fulfill({ status: step.status, json: step.body });
        turnsA.push({
          id: 'turn-a-' + turnsA.length,
          runId: ridA,
          message: payload.message,
          intent: step.makeProposal ? 'change_period' : 'inclusion',
          createdAt: '2026-11-10T01:10:00Z',
          answer: '사용자 A의 재시도 성공 답변입니다.',
          proposal: step.makeProposal
            ? {
                start: '2026-10-12',
                end: '2026-10-25',
                previousStart: '2026-10-10',
                previousEnd: '2026-10-31',
                status: 'pending',
                resultRunId: null,
              }
            : null,
        });
        return route.fulfill({
          json: { contractVersion: 'analysis-conversation/v1', analysisId: aidA, runId: ridA, hasEarlier: false, turns: turnsA },
        });
      }
    }

    if (p.startsWith(`/api/v1/analyses/${aidA}/runs/${ridA}/conversation/`) && p.endsWith('/decision')) {
      const step = decisionScript.shift() ?? { status: 200 };
      if (step.status !== 200) return route.fulfill({ status: step.status, json: step.body });
      turnsA[0] = { ...turnsA[0], proposal: { ...turnsA[0].proposal, status: 'rejected', resultRunId: null } };
      return route.fulfill({
        json: { contractVersion: 'analysis-conversation/v1', analysisId: aidA, runId: ridA, hasEarlier: false, turns: turnsA },
      });
    }

    if (p === `/api/v1/analyses/${aidB}/runs/${ridB}/conversation` && req.method() === 'GET') {
      authHeaders.push({ path: p, auth });
      return route.fulfill({
        json: { contractVersion: 'analysis-conversation/v1', analysisId: aidB, runId: ridB, hasEarlier: false, turns: turnsB },
      });
    }

    return route.continue();
  });

  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(`${origin}/#run/${aidA}/${ridA}`);
    await page.getByRole('heading', { name: '청약이에게 물어보기' }).waitFor();

    // 1) 503 -> 다시 시도 -> 409 conversation_conflict -> 다시 시도 -> 200: 모두 동일한 클라이언트 UUID 재사용!
    const input = page.locator('#conversation-input');
    await input.fill('2026-10-12부터 2026-10-25까지로 바꿔줘');
    await input.press('Enter');
    await page.locator('#conversation-submit-error').getByText('서비스에 연결할 수 없습니다. 잠시 후 다시 시도하세요.').waitFor();

    await page.getByRole('button', { name: '다시 시도' }).click();
    await page.locator('#conversation-submit-error').getByText('다른 대화나 결정이 먼저 처리됐습니다. 최신 대화 내역을 확인한 뒤 다시 진행하세요.').waitFor();
    await page.getByRole('button', { name: '최신 대화 불러오기' }).waitFor();

    await page.getByRole('button', { name: '다시 시도' }).click();
    await page.getByText('사용자 A의 재시도 성공 답변입니다.').waitFor();

    assert.equal(seenPosts.length, 3);
    assert.match(seenPosts[0].requestId, UUID_RE);
    assert.equal(seenPosts[1].requestId, seenPosts[0].requestId, 'Retry after 503 must reuse same client UUID');
    assert.equal(seenPosts[2].requestId, seenPosts[0].requestId, 'Retry after 409 must reuse same client UUID');

    // 2) 결정 409 conversation_conflict -> 다시 시도 -> 성공.
    const card = page.locator('.conv-approve').first();
    await card.getByRole('button', { name: '거절', exact: true }).click();
    await card.getByText('다른 대화나 결정이 먼저 처리됐습니다. 최신 대화 내역을 확인한 뒤 다시 진행하세요.').waitFor();
    await card.getByRole('button', { name: '다시 시도' }).click();
    await card.getByText('거절했습니다. 기존 조건을 유지합니다.').waitFor();

    // 3) 나머지 오류 키 (409 period_unavailable, 429, 400, 403, 404, 409 comparison_not_available) 및 메시지 수정 시 새 UUID 발급.
    const expectedErrors = [
      ['기간 오류 테스트', '요청한 기간은 현재 수집 자료로 비교할 수 없습니다. 기간을 조정해 다시 질문하세요.'],
      ['한도 테스트', '최근 분석 요청이 많습니다. 1분 뒤 다시 시도하세요.'],
      ['입력 오류 테스트', '질문은 1~800자 이내로 입력하고, 현재 분석 화면에서 다시 시도하세요.'],
      ['출처 제한 테스트', '이 결과에 사용된 출처의 표시 권한을 확인 중입니다.'],
      ['없는 실행 테스트', '이 계정에서 조회할 수 있는 분석이 없습니다.'],
      ['비교 미준비 테스트', '아직 저장된 비교 결과가 없습니다. 실행 상태를 확인하세요.'],
    ];
    let prevUuid = seenPosts[0].requestId;
    for (const [msg, expected] of expectedErrors) {
      await input.fill(msg);
      await input.press('Enter');
      await page.locator('#conversation-submit-error').getByText(expected, { exact: true }).waitFor();
      const latestUuid = seenPosts.at(-1).requestId;
      assert.notEqual(latestUuid, prevUuid, 'Edited message must issue a fresh client UUID');
      prevUuid = latestUuid;
    }

    // 4) 새로고침(재오픈) 시 서버 API 이력 복원.
    await page.reload();
    await page.getByText('사용자 A의 재시도 성공 답변입니다.').waitFor();
    await page.getByText('거절했습니다. 기존 조건을 유지합니다.').waitFor();

    // 4-b) 로그아웃 후 같은 계정으로 재로그인 -> 원래 실행을 다시 열면 서버 API 이력이 복원된다.
    await page.locator('.topbar [data-action="account"]').click();
    await page.locator('dialog[open] [data-action="logout"]').click();
    await page.waitForFunction(() => location.hash === '#home');
    assert.equal(await page.getByText('사용자 A의 재시도 성공 답변입니다.').count(), 0);

    await page.evaluate((sameUser) => window.__mockAuth.switchUser(sameUser), userA);
    await page.goto(`${origin}/#run/${aidA}/${ridA}`);
    await page.getByText('사용자 A의 재시도 성공 답변입니다.').waitFor();
    await page.getByText('거절했습니다. 기존 조건을 유지합니다.').waitFor();

    // 5) 계정 전환 시 사용자 A의 대화·초안이 완전히 제거되고 사용자 B에게 노출되지 않는다.
    await page.locator('#conversation-input').fill('사용자 A의 미전송 비공개 초안');
    await page.evaluate((nextUser) => window.__mockAuth.switchUser(nextUser), userB);
    await page.waitForFunction(() => location.hash === '#home');
    assert.equal(await page.getByText('사용자 A의 재시도 성공 답변입니다.').count(), 0);
    assert.equal(await page.getByText('사용자 A의 미전송 비공개 초안').count(), 0);

    await page.goto(`${origin}/#run/${aidB}/${ridB}`);
    await page.getByText('사용자 B의 실행에 저장된 답변입니다.').waitFor();
    assert.equal(await page.getByText('사용자 A의 재시도 성공 답변입니다.').count(), 0);
    assert.equal(await page.locator('#conversation-input').inputValue(), '');

    // 브라우저 저장소에 대화 본문이 남지 않는다.
    const stored = await page.evaluate(() => JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)]));
    assert.equal(stored.includes('사용자 A'), false);
    assert.equal(stored.includes('사용자 B'), false);
    assert.ok(authHeaders.some((h) => h.path.includes(ridB) && h.auth === 'Bearer TOKEN_' + userB.id));
  } finally {
    await ctx.close();
  }
});

for (const width of [1440, 390]) {
  test(`synthetic guest sample labels preview, explains grounded data, previews proposal with login link and zero API/storage at ${width}px`, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const forbiddenCalls = [];
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/v1/analyses/')) {
        forbiddenCalls.push(url.pathname);
      }
      return route.continue();
    });
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(6500);
      await page.goto(`${origin}/#sample/saved`);
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
      await page.getByText('합성 예시 대화', { exact: true }).waitFor();

      // 1) 실경로와 동일한 conversationExample 기반 근거 설명 및 후속 질문 확인
      await page.getByRole('button', { name: /주변 시세와 얼마나 차이 나나요/ }).click();
      assert.equal(await page.locator('#conversation-input').inputValue(), '주변 시세와 얼마나 차이 나나요?');
      assert.equal(await page.locator('#conversation-examples').isVisible(), false);
      await page.locator('#conversation-input').fill('왜 이 거래만 포함됐어?');
      await page.locator('#conversation-input').press('Enter');
      await page.locator('.conv-msg-agent').last().getByText(/비교표에 포함된 주변 단지는 2곳입니다.*매매 1건, 분양권 1건, 입주권 1건.*해제된 거래를 제외했습니다.*계약 기간 밖의 거래를 제외했습니다/).waitFor();

      await page.locator('#conversation-input').fill('더 알려줘');
      await page.locator('#conversation-input').press('Enter');
      await page.locator('.conv-msg-agent').last().getByText(/합성 비교 A의 2026-10-20 매매 신고금액은 515,000,000원입니다/).waitFor();

      // 2) 합성 예시(10월 10~31일) 범위를 벗어나는 최근 6개월 요청은 제안 카드를 만들지 않고 수집 기간을 설명한다.
      await page.locator('#conversation-input').fill('최근 6개월로 다시 비교해줘');
      await page.locator('#conversation-input').press('Enter');
      await page.locator('.conv-msg-agent').last().getByText('이 예시에서 수집한 계약 기간은 2026-10-10부터 2026-10-31까지입니다. 이 안의 날짜로 요청해 주세요.', { exact: true }).waitFor();
      assert.equal(await page.locator('.conv-approve.is-preview').count(), 0);

      // 3) 수집 범위 안의 2026-10-12 ~ 2026-10-25 요청은 기간 변경 제안 미리보기 카드를 표시한다 (실제 실행 없음, 로그인 직접 연결).
      await page.locator('#conversation-input').fill('2026-10-12부터 2026-10-25까지로 바꿔줘');
      await page.locator('#conversation-input').press('Enter');
      const preview = page.locator('.conv-approve.is-preview').last();
      await preview.getByText('예시 미리보기 · 실행 안 함', { exact: true }).waitFor();
      await preview.getByText('2026.10.12 – 2026.10.25').waitFor();
      assert.equal(await preview.getByRole('button', { name: '이 조건으로 다시 비교' }).count(), 0);

      // 로그인 버튼으로 바로 로그인 대화상자 열기
      if (width === 1440) {
        // 결과가 길어도 왼쪽의 입력란과 전송 버튼을 한 화면에서 사용할 수 있다.
        await page.evaluate(() => window.scrollTo(0, 0));
        const sendBox = await page.locator('#conversation-send-btn').boundingBox();
        assert.ok(sendBox && sendBox.y >= 0 && sendBox.y + sendBox.height <= 844);
      }
      await preview.getByRole('button', { name: '로그인하고 내 분석 열기' }).click();
      await page.locator('dialog[open] #auth-email').waitFor();
      await page.keyboard.press('Escape');

      // 미리보기 닫기 동작
      await preview.getByRole('button', { name: '미리보기 닫기' }).click();
      await preview.getByText('미리보기를 닫았습니다. 예시 조건을 유지합니다.').waitFor();

      // 4) 보류 예시 화면에서도 같은 conversationExample 규칙으로 응답한다.
      await page.goto(`${origin}/#sample/9900000101/01`);
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
      await page.getByRole('button', { name: /주변 시세와 얼마나 차이 나나요/ }).click();
      assert.equal(await page.locator('#conversation-input').inputValue(), '주변 시세와 얼마나 차이 나나요?');
      assert.equal(await page.locator('#conversation-examples').isVisible(), false);
      await page.locator('#conversation-input').fill('왜 이 거래만 포함됐어?');
      await page.locator('#conversation-input').press('Enter');
      await page.locator('.conv-msg-agent').last().getByText(/0건이라고 확정할 수는 없습니다.*평형/).waitFor();
      await page.locator('#conversation-input').fill('2026-10-12부터 2026-10-25까지로 바꿔줘');
      await page.locator('#conversation-input').press('Enter');
      await page.locator('.conv-msg-agent').last().getByText('이 예시에는 날짜를 바꿔 비교할 수 있는 확정 계약 기간이 없습니다.', { exact: true }).waitFor();
      assert.equal(await page.locator('.conv-approve.is-preview').count(), 0);

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(forbiddenCalls, []);
      const stored = await page.evaluate(() => JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)]));
      assert.equal(stored.includes('왜 이 거래만 포함됐어?'), false);
    } finally {
      await ctx.close();
    }
  });
}

test('initial GET conversation error offers reload recovery and preserves comparison result', async () => {
  const aid = 'e1000000-0000-4000-8000-000000000001';
  const rid = 'e1000000-0000-4000-8000-000000000002';
  const snap = 'e1000000-0000-4000-8000-000000000003';
  const owner = { id: 'e1000000-0000-4000-8000-000000000004', email: 'recover@example.invalid' };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installMockAuth(ctx, owner);
  let convAttempts = 0;
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${rid}`) {
      return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
      return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
    }
    if (url.pathname === `/api/v1/analyses/${aid}/runs/${rid}/conversation`) {
      convAttempts++;
      if (convAttempts === 1) {
        return route.fulfill({ status: 503, json: { error: 'backend_unavailable' } });
      }
      return route.fulfill({
        json: {
          contractVersion: 'analysis-conversation/v1',
          analysisId: aid,
          runId: rid,
          hasEarlier: false,
          turns: [
            {
              id: 'turn-recovered',
              runId: rid,
              message: '복구된 질문',
              intent: 'inclusion',
              createdAt: '2026-11-10T01:20:00Z',
              answer: '다시 불러오기로 복구한 대화입니다.',
              proposal: null,
            },
          ],
        },
      });
    }
    return route.continue();
  });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(`${origin}/#run/${aid}/${rid}`);
    // 비교 결과는 그대로 열람 가능하면서 대화 패널만 오류와 다시 불러오기 버튼을 보여준다.
    await page.getByRole('region', { name: '선택한 집' }).getByText('합성 가람 아파트', { exact: true }).waitFor();
    await page.locator('.conversation-panel').getByText('서비스에 연결할 수 없습니다. 잠시 후 다시 시도하세요.').waitFor();
    await page.getByRole('button', { name: '다시 불러오기' }).click();
    await page.getByText('다시 불러오기로 복구한 대화입니다.').waitFor();
    assert.equal(convAttempts, 2);
  } finally {
    await ctx.close();
  }
});

test('browser UI integrates end-to-end with real createHandler conversation routes and server previousRunId', async () => {
  const aid = 'f1000000-0000-4000-8000-000000000001';
  const rid1 = 'f1000000-0000-4000-8000-000000000002';
  const rid2 = 'f1000000-0000-4000-8000-000000000003';
  const snap1 = 'f1000000-0000-4000-8000-000000000004';
  const snap2 = 'f1000000-0000-4000-8000-000000000005';
  const turn1 = 'f1000000-0000-4000-8000-000000000011';
  const turn2 = 'f1000000-0000-4000-8000-000000000012';
  const owner = { id: 'f1000000-0000-4000-8000-000000000006', email: 'real@example.invalid' };

  const comp2 = structuredClone(comparisonFixture);
  comp2.conditions.period.start = '2026-05-11';
  comp2.conditions.period.end = '2026-11-10';
  const snaps = {
    [rid1]: parseComparisonSnapshot({ analysisId: aid, runId: rid1, snapshotId: snap1, rulesVersion: 'v1', result: comparisonFixture }, aid, rid1),
    [rid2]: parseComparisonSnapshot({ analysisId: aid, runId: rid2, snapshotId: snap2, rulesVersion: 'v1', result: comp2 }, aid, rid2),
  };
  const dbTurns = { [rid1]: [], [rid2]: [] };
  let turnSeq = 0;

  const handler = createHandler({
    env: { APP_ENV: 'development', SUPABASE_URL: 'https://synthetic.invalid', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_TEST_ONLY' },
    createBackend: () => ({
      getUser: async () => ({ id: owner.id, isAnonymous: false }),
      runAnalysis: async (op) => ({
        analysisId: aid,
        runId: op.runId,
        snapshotId: op.runId === rid1 ? snap1 : snap2,
        status: 'finished',
        attempt: 1,
        submittedAt: '2026-11-10T01:00:00Z',
        finishedAt: '2026-11-10T01:01:00Z',
        errorCode: null,
        input: { kind: 'snapshot' },
      }),
      getComparison: async (_aid, rid) => snaps[rid],
      analysisConversation: async (op) => {
        if (op.action === 'submit') {
          const id = turnSeq++ === 0 ? turn1 : turn2;
          dbTurns[op.runId].push({
            id,
            runId: op.runId,
            message: op.message,
            intent: op.intent,
            createdAt: '2026-11-10T01:05:00Z',
            proposal: op.period
              ? {
                  start: op.period.start,
                  end: op.period.end,
                  previousStart: '2026-10-10',
                  previousEnd: '2026-10-31',
                  status: 'pending',
                  resultRunId: null,
                }
              : null,
          });
        } else if (op.action === 'decide') {
          dbTurns[op.runId] = dbTurns[op.runId].map((t) =>
            t.id === op.turnId
              ? {
                  ...t,
                  proposal: {
                    ...t.proposal,
                    status: op.decision === 'approve' ? 'approved' : op.decision === 'reject' ? 'rejected' : 'cancelled',
                    resultRunId: op.decision === 'approve' ? rid2 : null,
                  },
                }
              : t,
          );
        }
        return {
          analysisId: aid,
          runId: op.runId,
          previousRunId: op.runId === rid2 ? rid1 : null,
          hasEarlier: false,
          turns: dbTurns[op.runId],
        };
      },
    }),
    log: () => {},
  });

  const realServer = createDevServer((request) => serveWorkspace(request, handler));
  const listening = once(realServer, 'listening');
  realServer.listen(0, '127.0.0.1');
  await listening;
  const realOrigin = 'http://127.0.0.1:' + realServer.address().port;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installMockAuth(ctx, owner);
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(`${realOrigin}/#run/${aid}/${rid1}`);
    await page.locator('#conversation-input').fill('왜 이 거래만 포함됐어?');
    await page.locator('#conversation-input').press('Enter');
    await page.locator('.conv-msg-agent').getByText(/비교표에 포함된 주변 단지는 2곳입니다/).waitFor();

    await page.locator('#conversation-input').fill('최근 6개월로 다시 비교해줘');
    await page.locator('#conversation-input').press('Enter');
    const card = page.locator('.conv-approve').last();
    await card.getByText('2026.05.11 – 2026.11.10').waitFor();
    await card.getByRole('button', { name: '이 조건으로 다시 비교' }).click();
    await page.waitForFunction((expected) => location.hash === expected, `#run/${aid}/${rid2}`);
    await page.getByRole('link', { name: '이전 결과와 대화 보기' }).waitFor();

    // 새로고침 후에도 서버 previousRunId로 이전 결과와 대화 링크가 유지된다.
    await page.reload();
    assert.equal(
      await page.getByRole('link', { name: '이전 결과와 대화 보기' }).getAttribute('href'),
      `#run/${aid}/${rid1}`,
    );

    // 로그아웃 후 재로그인해 로컬 캐시 없이 새 실행을 직접 열어도 previousRunId로 이전 결과·대화로 돌아갈 수 있다.
    await page.locator('.topbar [data-action="account"]').click();
    await page.locator('dialog[open] [data-action="logout"]').click();
    await page.waitForFunction(() => location.hash === '#home');
    await page.evaluate((sameUser) => window.__mockAuth.switchUser(sameUser), owner);
    await page.goto(`${realOrigin}/#run/${aid}/${rid2}`);
    await page.getByRole('link', { name: '이전 결과와 대화 보기' }).click();
    await page.waitForFunction((expected) => location.hash === expected, `#run/${aid}/${rid1}`);
    assert.equal(
      await page.getByRole('link', { name: '새 실행 결과 보기' }).getAttribute('href'),
      `#run/${aid}/${rid2}`,
    );
  } finally {
    await ctx.close();
    await new Promise((resolve) => realServer.close(resolve));
  }
});

async function verifyCitedConversation(width) {
  const aid = 'f1000000-0000-4000-8000-000000000001';
  const rid = 'f1000000-0000-4000-8000-000000000002';
  const snap = 'f1000000-0000-4000-8000-000000000003';
  const owner = { id: 'f1000000-0000-4000-8000-000000000004', email: 'agent-ui@example.invalid' };
  const tAnswered = 'f1000000-0000-4000-8000-000000000010';
  const tRejected = 'f1000000-0000-4000-8000-000000000011';
  const tFailed = 'f1000000-0000-4000-8000-000000000012';
  const tExpired = 'f1000000-0000-4000-8000-000000000013';
  const tNone = 'f1000000-0000-4000-8000-000000000014';
  const tLegacy = 'f1000000-0000-4000-8000-000000000015';
  const webUrl1 = 'https://example.org/교통?transport=bus&city=sample#안내';
  const webUrl2 = 'https://example.com/transit';
  const webTitle1 = '합성 교통 "자료" <img src=x onerror="window.__aiXss=3">';
  const webTitle2 = '합성 노선 안내';
  const lawQuestion = '이 공고에 적용되는 청약 규정은 어디에서 확인해?';
  const lawUrl = 'https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=99900001';
  const lawTitle = '합성 주택공급 규칙 원문';

  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await installMockAuth(ctx, owner, [
    { id: aid, latest_run_id: rid, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
  ]);

  let pollCount = 0, invalidWebUrl = false, lawTurn = null;
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
      return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
    }
    if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
      return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
    }
    if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation`) {
      if (req.method() === 'GET') pollCount += 1;
      if (req.method() === 'POST') {
        lawTurn = {
          id: 'f1000000-0000-4000-8000-000000000016',
          runId: rid,
          message: req.postDataJSON().message,
          intent: 'help',
          createdAt: '2026-11-10T01:09:00Z',
          answer: '청약 규정의 공식 근거를 확인합니다.',
          proposal: null,
          agentReply: {
            status: 'answered', model: 'gpt-6.2-sol',
            answer: '외부 검색\n합성 규정은 법제처 원문에서 확인할 수 있습니다. [1]',
            citations: [{ kind: 'external_web', reference: lawUrl, label: lawTitle }],
            completedAt: '2026-11-10T01:09:02Z',
          },
        };
      }
      const firstReply =
        pollCount === 1
          ? { status: 'queued', model: 'gpt-6.2-sol', answer: null, citations: [], completedAt: null }
          : {
              status: 'answered',
              model: 'gpt-6.2-sol',
              answer: '가람동에서 주변 단지 2곳을 확인했습니다. 내부 표시 [1]\n\n외부 검색\n합성 교통과 노선 안내 [1][2] <img src=x onerror="window.__aiXss=1">\n같은 웹 출처 [1], 연결되지 않은 표기 [3]',
              citations: [
                { kind: 'comparison', reference: 'comparison/v1', label: '비교 결과 요약' },
                { kind: 'external_web', reference: invalidWebUrl ? 'https://@example.org/transit' : webUrl1, label: webTitle1 },
                { kind: 'condition', reference: 'period', label: '비교 기간' },
                { kind: 'external_web', reference: webUrl2, label: webTitle2 },
              ],
              completedAt: '2026-11-10T01:02:00Z',
            };
      return route.fulfill({
        json: {
          contractVersion: 'analysis-conversation/v1',
          analysisId: aid,
          runId: rid,
          hasEarlier: false,
          turns: [
            {
              id: tAnswered,
              runId: rid,
              message: '왜 이 거래만 포함됐어?',
              intent: 'inclusion',
              createdAt: '2026-11-10T01:01:00Z',
              answer: '규칙 기반: 비교표에 포함된 주변 단지는 2곳입니다.',
              proposal: null,
              agentReply: firstReply,
            },
            {
              id: tRejected,
              runId: rid,
              message: '보류 사유 알려줘',
              intent: 'holds',
              createdAt: '2026-11-10T01:03:00Z',
              answer: '규칙 기반: 보류 항목 안내입니다.',
              proposal: null,
              agentReply: { status: 'rejected', model: 'gpt-6.2-sol', answer: null, citations: [], completedAt: '2026-11-10T01:03:05Z' },
            },
            {
              id: tFailed,
              runId: rid,
              message: '계약 기간 알려줘',
              intent: 'period',
              createdAt: '2026-11-10T01:04:00Z',
              answer: '규칙 기반: 2026-10-10부터 2026-10-31까지입니다.',
              proposal: null,
              agentReply: { status: 'failed', model: 'gpt-6.2-sol', answer: null, citations: [], completedAt: '2026-11-10T01:04:05Z' },
            },
            {
              id: tExpired,
              runId: rid,
              message: '비교 지역 알려줘',
              intent: 'scope',
              createdAt: '2026-11-10T01:05:00Z',
              answer: '규칙 기반: 비교 범위는 가람동입니다.',
              proposal: null,
              agentReply: { status: 'expired', model: 'gpt-6.2-sol', answer: null, citations: [], completedAt: '2026-11-10T01:06:00Z' },
            },
            {
              id: tNone,
              runId: rid,
              message: '기능 꺼짐 질문',
              intent: 'help',
              createdAt: '2026-11-10T01:07:00Z',
              answer: '규칙 기반: 기능 꺼짐 상태의 답변입니다.',
              proposal: null,
              agentReply: null,
            },
            {
              id: tLegacy, runId: rid, message: '이전에 저장한 질문', intent: 'help',
              createdAt: '2026-11-10T01:08:00Z', answer: '규칙 기반: 기존 답변입니다.', proposal: null,
              agentReply: {
                status: 'answered', model: 'gpt-6.2-sol', answer: '기존 문장의 일반 번호 표기 [1]',
                citations: [{ kind: 'comparison', reference: 'comparison/v1', label: '이전 비교 결과 요약' }],
                completedAt: '2026-11-10T01:08:03Z',
              },
            },
            ...(lawTurn ? [lawTurn] : []),
          ],
        },
      });
    }
    return route.continue();
  });

  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${origin}/#run/${aid}/${rid}`);
    if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();

    // queued 턴에는 규칙 기반 답변 없이 'AI 설명 작성 중'만 표시된다(Q-68).
    const turn1 = page.locator(`.conv-turn[data-turn-id="${tAnswered}"]`);
    await turn1.locator('.conv-ai-pending').getByText('AI 설명 작성 중').waitFor();
    assert.equal(await turn1.locator('.conv-msg-agent').count(), 0);

    // rejected · failed · expired 턴에는 '작성 중'·AI 블록·규칙 기반 답변 없이 상태 안내 한 줄만, null 턴에는 규칙 기반 답변만 보인다(Q-68, A-58).
    for (const tid of [tRejected, tFailed, tExpired, tNone]) {
      const turn = page.locator(`.conv-turn[data-turn-id="${tid}"]`);
      assert.equal(await turn.locator('.conv-msg-agent').count(), tid === tNone ? 1 : 0);
      assert.equal(await turn.locator('.conv-ai-unavailable').count(), tid === tNone ? 0 : 1);
      assert.equal(await turn.locator('.conv-msg-ai').count(), 0);
      assert.equal(await turn.locator('.conv-ai-pending').count(), 0);
    }

    // 폴링 후 answered로 도착하면 'AI 설명'과 모델 이름이 표시되고 규칙 기반 답변은 보이지 않는다(Q-68).
    await page.getByRole('link', { name: '지역 뉴스', exact: true }).click();
    await page.getByRole('heading', { name: '지역 뉴스', exact: true }).waitFor();
    const aiBlock = turn1.locator('.conv-msg-ai');
    await aiBlock.waitFor();
    await aiBlock.locator('details.hc-response-meta summary').click();
    await aiBlock.getByText('AI 설명').waitFor();
    await aiBlock.getByText('gpt-6.2-sol').waitFor();
    await aiBlock.getByText('비교 결과 요약').waitFor();
    const external = aiBlock.locator('.conv-ai-web-answer');
    const inline = external.getByRole('link');
    assert.deepEqual(await inline.allTextContents(), ['[1]', '[2]', '[1]']);
    assert.deepEqual(await inline.evaluateAll(links => links.map(link => link.getAttribute('href'))), [webUrl1, webUrl2, webUrl1]);
    assert.equal(await aiBlock.locator('.conv-msg-body > p a').count(), 0);
    await external.getByText(/연결되지 않은 표기 \[3\]/).waitFor();
    const titleLinks = aiBlock.getByRole('region', { name: '웹 출처' }).getByRole('link');
    assert.deepEqual(await titleLinks.evaluateAll(links => links.map(link => link.getAttribute('href'))), [webUrl1, webUrl2]);
    await titleLinks.first().getByText(webTitle1, { exact: false }).waitFor();
    for (const link of [...await inline.all(), ...await titleLinks.all()]) {
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    }
    assert.equal(await aiBlock.locator('img:not(.mascot)').count(), 0);
    assert.equal(await turn1.locator('.conv-msg-agent').count(), 0);
    assert.equal(await turn1.locator('.hc-msg-assistant').count(), 1);
    assert.equal(await page.locator('.conv-ai-pending').count(), 0);
    assert.equal(pollCount, 2);
    assert.equal(await page.evaluate(() => window.__aiXss ?? null), null);
    const legacy = page.locator(`[data-turn-id="${tLegacy}"] .conv-msg-ai`);
    await legacy.getByText('기존 문장의 일반 번호 표기 [1]', { exact: true }).waitFor();
    await legacy.getByText('이전 비교 결과 요약', { exact: true }).waitFor();
    assert.equal(await legacy.getByRole('link').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await page.goto(`${origin}/#analyses`);
    await page.getByRole('heading', { name: '내 분석', exact: true }).waitFor();
    await page.goto(`${origin}/#run/${aid}/${rid}`);
    if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
    await titleLinks.first().waitFor();
    assert.equal(await titleLinks.first().getAttribute('href'), webUrl1);
    assert.equal(pollCount, 3);

    assert.equal(await page.getByRole('link', { name: '법령 근거', exact: true }).count(), 0);
    const lawInput = page.locator('#conversation-input');
    assert.equal(await lawInput.getAttribute('placeholder'), '이 집에 대해 궁금한 점을 입력하세요.');
    await lawInput.fill(lawQuestion);
    await lawInput.press('Enter');
    const lawAnswer = page.locator('.conv-msg-ai').filter({ hasText: '합성 규정은 법제처 원문에서 확인할 수 있습니다.' });
    const lawSource = lawAnswer.getByRole('region', { name: '웹 출처' }).getByRole('link', { name: lawTitle });
    await lawSource.waitFor();
    assert.equal(lawTurn?.message, lawQuestion);
    assert.equal(await lawAnswer.getByRole('link', { name: `웹 출처 1 ${lawTitle} (새 탭)`, exact: true }).getAttribute('href'), lawUrl);
    assert.equal(await lawSource.getAttribute('href'), lawUrl);
    await titleLinks.first().waitFor();

    if (width === 1440) {
      invalidWebUrl = true;
      await page.reload();
      await page.locator('.conversation-panel .conv-inline-error').waitFor();
      assert.equal(await page.locator('.conv-ai-inline-cite, .conv-ai-web-sources').count(), 0);
    }
  } finally {
    await ctx.close();
  }
}

for (const width of [1440, 390]) {
  test(`comparison conversation preserves web citations, scopes links and retains old replies at ${width}px`, () => verifyCitedConversation(width));
}

// 합성 자료로 분석 대화의 한글 IME 조합 중 2.5초 폴링 보호(연속 음절 포함)와 빈 상태 예시 질문·아바타 정렬을 검증한다.
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`analysis conversation protects Korean IME composition during 2.5s polling at ${width}x${height}`, async () => {
    const aid = 'f2000000-0000-4000-8000-000000000001';
    const rid = 'f2000000-0000-4000-8000-000000000002';
    const snap = 'f2000000-0000-4000-8000-000000000003';
    const owner = { id: 'f2000000-0000-4000-8000-000000000004', email: 'ime-conv@example.invalid' };
    const ctx = await browser.newContext({ viewport: { width, height } });
    await installMockAuth(ctx, owner, [
      { id: aid, latest_run_id: rid, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
    ]);

    let pollCount = 0;
    let resolvePoll2;
    const poll2Completed = new Promise((resolve) => { resolvePoll2 = resolve; });
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;
      if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation` && req.method() === 'GET') {
        pollCount += 1;
        const reply = pollCount === 1
          ? { status: 'queued', model: 'gpt-6.2-sol', answer: null, citations: [], completedAt: null }
          : {
              status: 'answered',
              model: 'gpt-6.2-sol',
              answer: '합성 2.5초 폴링 AI 답변입니다.',
              citations: [{ kind: 'comparison', reference: 'comparison/v1', label: '비교 결과 요약' }],
              completedAt: '2026-11-10T01:02:00Z',
            };
        await route.fulfill({
          json: {
            contractVersion: 'analysis-conversation/v1',
            analysisId: aid,
            runId: rid,
            hasEarlier: false,
            turns: [
              {
                id: 'f2000000-0000-4000-8000-000000000010',
                runId: rid,
                message: '합성 주변 시세 질문',
                intent: 'inclusion',
                createdAt: '2026-11-10T01:01:00Z',
                answer: '규칙 기반 합성 답변입니다.',
                proposal: null,
                agentReply: reply,
              },
            ],
          },
        });
        if (pollCount === 2) resolvePoll2();
        return;
      }
      return route.continue();
    });

    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(9000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(`${origin}/#run/${aid}/${rid}`);
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
      await page.locator('.conv-ai-pending').getByText('AI 설명 작성 중').waitFor();

      const input = page.locator('#conversation-input');
      await input.focus();
      await input.evaluate((el) => {
        window.__convInputNode = el;
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '분' }));
        el.value = '분';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });

      // 2.5초 폴링이 answered를 수신해도 IME 조합 중에는 입력 DOM 노드를 교체하지 않는다.
      await poll2Completed;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => document.querySelector('#conversation-input') === window.__convInputNode), true);
      assert.equal(await page.evaluate(() => document.activeElement === window.__convInputNode), true);
      assert.equal(await page.getByText('합성 2.5초 폴링 AI 답변입니다.').count(), 0);

      // 연속 한글 음절(compositionend 직후 같은 틱에 다음 compositionstart)에서도 조합을 끊지 않고 유예한다.
      await input.evaluate((el) => {
        el.value = '분양';
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '분' }));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '가' }));
      });
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 25)));
      assert.equal(await page.evaluate(() => document.querySelector('#conversation-input') === window.__convInputNode), true);
      assert.equal(await page.getByText('합성 2.5초 폴링 AI 답변입니다.').count(), 0);

      // 최종 음절 조합이 끝나면 도착한 AI 답변을 표시하고 작성 중인 초안·포커스를 유지한다.
      await input.evaluate((el) => {
        el.value = '분양가';
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.locator('.conv-msg-ai').getByText('합성 2.5초 폴링 AI 답변입니다.').waitFor();
      assert.equal(await input.inputValue(), '분양가');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'conversation-input');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  test(`analysis conversation hides empty examples on input, never restores them after first turn, and aligns mascot avatar at ${width}x${height}`, async () => {
    const aid = 'f3000000-0000-4000-8000-000000000001';
    const rid = 'f3000000-0000-4000-8000-000000000002';
    const snap = 'f3000000-0000-4000-8000-000000000003';
    const owner = { id: 'f3000000-0000-4000-8000-000000000004', email: 'examples-conv@example.invalid' };
    const ctx = await browser.newContext({ viewport: { width, height } });
    await installMockAuth(ctx, owner, [
      { id: aid, latest_run_id: rid, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
    ]);

    const turns = [];
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;
      if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation`) {
        if (req.method() === 'POST') {
          const body = req.postDataJSON();
          turns.push({
            id: 'f3000000-0000-4000-8000-000000000010',
            runId: rid,
            message: body.message,
            intent: 'inclusion',
            createdAt: '2026-11-10T01:05:00Z',
            answer: '합성 대화 첫 응답입니다. 주변 비교 근거를 확인해 보세요.',
            proposal: null,
          });
        }
        return route.fulfill({
          json: {
            contractVersion: 'analysis-conversation/v1',
            analysisId: aid,
            runId: rid,
            hasEarlier: false,
            turns,
          },
        });
      }
      return route.continue();
    });

    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(`${origin}/#run/${aid}/${rid}`);
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();

      const examples = page.locator('#conversation-examples');
      await examples.waitFor();
      assert.equal(await examples.isVisible(), true);
      assert.equal(await examples.locator('.conv-example').count(), 3);
      assert.equal(await examples.locator('.conv-example .conv-example-arrow').count(), 3);

      // 입력값이 생기면 예시 질문을 숨기고, 입력값을 비우면 빈 대화에서 다시 보인다.
      const input = page.locator('#conversation-input');
      await input.fill('합성 질문 입력 중');
      assert.equal(await examples.isVisible(), false);
      await input.fill('');
      assert.equal(await examples.isVisible(), true);

      // 첫 메시지 전송 후 대화가 시작되면 입력창이 비워져도 예시 질문이 다시 덮이지 않는다.
      await input.fill('합성 첫 질문');
      await input.press('Enter');
      await page.locator('.conv-msg-agent').getByText('합성 대화 첫 응답입니다. 주변 비교 근거를 확인해 보세요.').waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(await page.locator('#conversation-examples').count(), 0);

      // 공통 아바타(.conv-mascot.hc-assistant-avatar)가 컨테이너 안에 정렬되어 본문과 겹치지 않는다.
      const avatarLayout = await page.locator('.conv-msg-agent').first().evaluate((article) => {
        const avatar = article.querySelector('.conv-mascot.hc-assistant-avatar');
        const img = avatar?.querySelector('img');
        const body = article.querySelector('.conv-msg-body');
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
          width: avRect.width,
          height: avRect.height,
        };
      });
      assert.ok(avatarLayout, 'expected .conv-mascot.hc-assistant-avatar in analysis conversation');
      assert.equal(avatarLayout.position, 'relative');
      assert.equal(avatarLayout.overflow, 'hidden');
      assert.equal(avatarLayout.imgPosition, 'absolute');
      assert.equal(avatarLayout.noOverlap, true);
      assert.ok(avatarLayout.width > 0 && avatarLayout.height > 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}

// Q-68: 분석 대화는 질문마다 답변을 하나만 보인다. 에이전트 대기열이 있으면 AI 답변만, 없으면(에이전트 꺼짐·이전 턴) 규칙 기반 답변만 보인다.
// 합성 자료로 queued·leased·answered·rejected·failed·expired·null 상태별 표시 개수와 조건 변경 카드 유지, 전송→폴링 흐름을 확인한다.
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`analysis conversation shows a single reply per turn for every agent status at ${width}x${height}`, async () => {
    const aid = 'f4000000-0000-4000-8000-000000000001';
    const rid = 'f4000000-0000-4000-8000-000000000002';
    const snap = 'f4000000-0000-4000-8000-000000000003';
    const owner = { id: 'f4000000-0000-4000-8000-000000000004', email: 'single-reply@example.invalid' };
    const ids = {
      queued: 'f4000000-0000-4000-8000-000000000010',
      leased: 'f4000000-0000-4000-8000-000000000011',
      answered: 'f4000000-0000-4000-8000-000000000012',
      rejected: 'f4000000-0000-4000-8000-000000000013',
      failed: 'f4000000-0000-4000-8000-000000000014',
      expired: 'f4000000-0000-4000-8000-000000000015',
      off: 'f4000000-0000-4000-8000-000000000016',
      proposal: 'f4000000-0000-4000-8000-000000000017',
      sent: 'f4000000-0000-4000-8000-000000000018',
    };
    const model = 'gpt-6.2-sol';
    const pending = (status) => ({ status, model, answer: null, citations: [], completedAt: null });
    const closed = (status, at) => ({ status, model, answer: null, citations: [], completedAt: at });
    const answered = (answer, at) => ({
      status: 'answered', model, answer,
      citations: [{ kind: 'comparison', reference: 'comparison/v1', label: '비교 결과 요약' }],
      completedAt: at,
    });
    const turn = (id, message, intent, minute, answer, agentReply, proposal = null) => ({
      id, runId: rid, message, intent, createdAt: `2026-11-10T01:${minute}:00Z`, answer, proposal, agentReply,
    });
    const turns = [
      turn(ids.queued, '대기 중 질문', 'inclusion', '01', '규칙 기반: 대기 중 답변', pending('queued')),
      turn(ids.leased, '작성 중 질문', 'holds', '02', '규칙 기반: 작성 중 답변', pending('leased')),
      turn(ids.answered, '완료 질문', 'scope', '03', '규칙 기반: 완료 답변', answered('합성 AI 답변: 비교 범위는 가람동입니다.', '2026-11-10T01:03:05Z')),
      turn(ids.rejected, '거절 질문', 'price', '04', '규칙 기반: 거절 답변', closed('rejected', '2026-11-10T01:04:05Z')),
      turn(ids.failed, '실패 질문', 'period', '05', '규칙 기반: 실패 답변', closed('failed', '2026-11-10T01:05:05Z')),
      turn(ids.expired, '만료 질문', 'help', '06', '규칙 기반: 만료 답변', closed('expired', '2026-11-10T01:06:05Z')),
      turn(ids.off, '에이전트 꺼짐 질문', 'help', '07', '규칙 기반: 에이전트 꺼짐 답변', null),
      turn(ids.proposal, '최근 6개월로 바꿔줘', 'change_period', '08', '규칙 기반: 기간 변경 제안 답변', closed('failed', '2026-11-10T01:08:05Z'), {
        start: '2026-05-11', end: '2026-11-10', previousStart: '2026-10-10', previousEnd: '2026-10-31', status: 'pending', resultRunId: null,
      }),
    ];
    let sentPolls = 0;
    const ctx = await browser.newContext({ viewport: { width, height } });
    await installMockAuth(ctx, owner, [
      { id: aid, latest_run_id: rid, title: '합성 가람 아파트', status: 'completed', updated_at: '2026-11-10T01:00:00Z' },
    ]);
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;
      if (p === `/api/v1/analyses/${aid}/runs/${rid}`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, status: 'finished', input: { kind: 'snapshot' } } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/result`) {
        return route.fulfill({ json: { analysisId: aid, runId: rid, snapshotId: snap, result: comparisonFixture } });
      }
      if (p === `/api/v1/analyses/${aid}/runs/${rid}/conversation`) {
        const sentIndex = turns.findIndex((t) => t.id === ids.sent);
        if (req.method() === 'POST') {
          turns.push(turn(ids.sent, req.postDataJSON().message, 'inclusion', '09', '규칙 기반: 새 질문 답변', pending('queued')));
        } else if (sentIndex >= 0) {
          sentPolls += 1;
          turns[sentIndex] = {
            ...turns[sentIndex],
            agentReply: sentPolls === 1 ? pending('leased') : answered('합성 AI 답변: 새 질문에 답합니다.', '2026-11-10T01:09:05Z'),
          };
        }
        return route.fulfill({
          json: { contractVersion: 'analysis-conversation/v1', analysisId: aid, runId: rid, hasEarlier: false, turns },
        });
      }
      return route.continue();
    });

    const counts = (tid) =>
      page.locator(`.conv-turn[data-turn-id="${tid}"]`).evaluate((el) => ({
        assistant: el.querySelectorAll('.hc-msg-assistant').length,
        rule: el.querySelectorAll('.conv-msg-agent').length,
        ai: el.querySelectorAll('.conv-msg-ai').length,
        pending: el.querySelectorAll('.conv-ai-pending').length,
        unavailable: el.querySelectorAll('.conv-ai-unavailable').length,
        text: el.textContent,
      }));
    let page;
    try {
      page = await ctx.newPage();
      page.setDefaultTimeout(9000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`${origin}/#run/${aid}/${rid}`);
      if (width === 390) await page.getByRole('button', { name: '청약이에게 물어보기', exact: true }).click();
      await page.locator(`.conv-turn[data-turn-id="${ids.proposal}"]`).waitFor();

      // queued·leased: 규칙 기반 답변 없이 '작성 중' 표시만 보인다.
      for (const tid of [ids.queued, ids.leased]) {
        const c = await counts(tid);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [0, 0, 0, 1, 0], tid);
        assert.match(c.text, /AI 설명 작성 중/);
        assert.doesNotMatch(c.text, /규칙 기반/);
      }
      // answered: AI 답변 하나만 보인다.
      {
        const c = await counts(ids.answered);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [1, 0, 1, 0, 0]);
        assert.match(c.text, /합성 AI 답변: 비교 범위는 가람동입니다\./);
        assert.doesNotMatch(c.text, /규칙 기반/);
      }
      // rejected·failed·expired: 챗봇 답변 없이 짧은 상태 안내 한 줄만 보인다.
      for (const [tid, line] of [
        [ids.rejected, 'AI 답변을 만들지 못했습니다. 질문을 바꿔 다시 시도해 주세요.'],
        [ids.failed, 'AI 답변을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'],
        [ids.expired, 'AI 답변을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'],
      ]) {
        const c = await counts(tid);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [0, 0, 0, 0, 1], tid);
        assert.equal(
          (await page.locator(`.conv-turn[data-turn-id="${tid}"] .conv-ai-unavailable`).textContent()).trim(),
          line,
        );
        assert.doesNotMatch(c.text, /규칙 기반/);
      }
      // 에이전트 꺼짐(대기열 없음): 규칙 기반 답변 하나만 보인다.
      {
        const c = await counts(ids.off);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [1, 1, 0, 0, 0]);
        assert.match(c.text, /규칙 기반: 에이전트 꺼짐 답변/);
      }
      // 조건 변경 제안 턴: AI 실패여도 승인 카드는 그대로 남고 답변은 표시하지 않는다.
      {
        const c = await counts(ids.proposal);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [0, 0, 0, 0, 1]);
        const card = page.locator(`[data-turn-card="${ids.proposal}"]`);
        await card.getByRole('button', { name: '이 조건으로 다시 비교' }).waitFor();
        await card.getByRole('button', { name: '거절', exact: true }).waitFor();
        await card.getByRole('button', { name: '취소', exact: true }).waitFor();
      }
      assert.equal(await page.locator('.conv-turn').count(), turns.length);
      assert.equal(await page.locator('.conv-turn .conv-msg-agent').count(), 1);
      if (process.env.HC_CAPTURE_DIR) {
        await page.screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-history-${width}.png`, fullPage: false });
        await page.locator(`.conv-turn[data-turn-id="${ids.queued}"]`).screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-queued-${width}.png` });
        await page.locator(`.conv-turn[data-turn-id="${ids.answered}"]`).screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-answered-${width}.png` });
        await page.locator(`.conv-turn[data-turn-id="${ids.rejected}"]`).screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-rejected-${width}.png` });
        await page.locator(`.conv-turn[data-turn-id="${ids.off}"]`).screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-agent-off-${width}.png` });
        await page.locator(`.conv-turn[data-turn-id="${ids.proposal}"]`).screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-proposal-failed-${width}.png` });
      }

      // 새 질문 전송: 응답 직후에는 '작성 중'만, 폴링으로 answered가 오면 AI 답변 하나만 보인다.
      const input = page.locator('#conversation-input');
      await input.fill('합성 새 질문');
      await input.press('Enter');
      const sent = page.locator(`.conv-turn[data-turn-id="${ids.sent}"]`);
      await sent.locator('.conv-ai-pending').waitFor();
      {
        const c = await counts(ids.sent);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [0, 0, 0, 1, 0]);
      }
      await sent.locator('.conv-msg-ai').getByText('합성 AI 답변: 새 질문에 답합니다.').waitFor();
      {
        const c = await counts(ids.sent);
        assert.deepEqual([c.assistant, c.rule, c.ai, c.pending, c.unavailable], [1, 0, 1, 0, 0]);
        assert.doesNotMatch(c.text, /규칙 기반/);
      }
      assert.ok(sentPolls >= 2);
      if (process.env.HC_CAPTURE_DIR) {
        await sent.screenshot({ path: `${process.env.HC_CAPTURE_DIR}/single-reply-sent-answered-${width}.png` });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}
