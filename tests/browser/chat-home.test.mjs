// 실제 네트워크와 계정 없이 S-01 채팅 홈·채팅 화면·S-02 공고 찾기·계정 격리를 데스크톱·모바일에서 검사한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createDevServer } from '../../dev/server.ts';
import { serveWorkspace } from '../../dev/static.ts';
import { createHandler } from '../../src/server/handler.ts';
import { ApiError } from '../../src/server/http-input.ts';
import { evaluateNoticeDirectory, parseNoticeDirectoryQuery } from '../../src/server/notice-directory.ts';
import { evaluateNoticeLookup, parseNoticeLookupQuery } from '../../src/server/notice-lookup.ts';

const OWNER_A = { id: 'a1000000-0000-4000-8000-000000000001', email: 'alpha@example.invalid', token: 'SYNTHETIC_TOKEN_A' };
const OWNER_B = { id: 'b2000000-0000-4000-8000-000000000002', email: 'beta@example.invalid', token: 'SYNTHETIC_TOKEN_B' };
const AS_OF = '2026-11-22';
const OBSERVED_AT = '2026-11-22T00:17:00+09:00';
const PUB_WINDOW = { start: '2026-09-24', end: '2026-11-22' };
const RECOMMEND_QUERY = '성동구에서 분양가 7억 5천만 원 이하인 접수 중 청약 찾아줘';
const BROAD_QUERY = '서울과 경기도에서 분양가 7억 5천만 원 이하인 접수 중 청약 찾아줘';
const SEOUL_FOLLOW_UP = '서울만 다시 보여줘';
const SEOUL_INTRO = [
  '서울만 남겨서 다시 살펴봤어요. 앞에서 비교했던 경기 지역을 빼고, 같은 분양가 예산과 같은 전용면적 범위를 적용했어요. 현재 접수 중이라고 확인된 서울 공고는 한 곳입니다.',
  '아래에서 같은 단지의 주택형별 최고분양가를 비교할 수 있어요. 가격은 발코니 확장비와 선택 옵션을 제외한 금액이에요. 접수일은 청약홈에서 확인한 일정을 함께 표시해 두었어요.',
  '관심 있는 공고라면 먼저 접수 기간을 확인하고 주택형을 골라 보세요. 주택형을 선택한 뒤에는 공고문과 주변 실거래의 근거를 분석 화면에서 더 자세히 확인할 수 있어요.',
].join('\n');
const CONFIGURED_PROFILE = {
  contractVersion: 'shared-profile/v1', revision: 2, updatedAt: '2026-11-21T09:00:00Z', destination: null,
  conditions: { region_codes: ['11200'], sale_price_budget_max_won: '750000000',
    exclusive_area_class_min: 59, exclusive_area_class_max: 84 },
  proposals: [], nextCursor: null,
};

function makeSyntheticIndex() {
  return {
    contractVersion: 'notice-search-index/v1',
    dataOrigin: 'collected',
    observedAt: OBSERVED_AT,
    publicationWindow: { ...PUB_WINDOW },
    publicationScope: 'recent_60_days',
    regionCodes: ['11200', '11215'],
    regionNames: { '11215': '서울특별시 광진구', '11200': '서울특별시 성동구' },
    coverage: {
      status: 'complete',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'complete' },
      ],
    },
    notices: [
      {
        houseManageNo: '9900000040',
        noticeNo: '9900000040',
        edition: '2026-10-23',
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        application: { start: '2026-10-28', end: '2026-10-29' },
        moveIn: null,
        inventoryComplete: false,
        models: [{ modelNo: '01', houseType: '084.9811C', supplyAreaM2: null, areaEvidence: [], rooms: [] }],
        sourceIds: ['applyhome_remainder', 'applyhome_remainder_model'],
        reasonCodes: [],
      },
      {
        houseManageNo: '9900000019',
        noticeNo: '9900000019',
        edition: '2026-09-24',
        title: '합성 센트럴 아이파크',
        kind: 'resupply',
        regionCode: '11215',
        application: { start: '2026-09-25', end: '2026-09-26' },
        moveIn: null,
        inventoryComplete: false,
        models: [],
        sourceIds: ['applyhome_remainder'],
        reasonCodes: ['model_unverified'],
      },
      {
        houseManageNo: '9900000101',
        noticeNo: '9900000101',
        edition: '2026-11-10',
        title: '합성 가람 아파트',
        kind: 'new_sale',
        regionCode: '11200',
        application: { start: '2026-11-20', end: '2026-11-24' },
        moveIn: null,
        inventoryComplete: false,
        models: [
          { modelNo: '01', houseType: '084.0000A', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '750000000' },
          { modelNo: '02', houseType: '059.0000C', supplyAreaM2: null, areaEvidence: [], rooms: [], apiTopPriceWon: '650000000' },
        ],
        sourceIds: ['applyhome_apt', 'applyhome_apt_model'],
        reasonCodes: [],
      },
    ],
  };
}

// 실제 createHandler에 연결되는 메모리 합성 저장소 (계정 격리·멱등성·시간순 저장 검증용).
function createInMemoryStore() {
  const chats = new Map();
  const messages = new Map();
  const analyses = new Map();
  const runs = new Map();
  const chatReqKeys = new Map();
  const msgReqKeys = new Map();
  const runReqKeys = new Map();
  const index = makeSyntheticIndex();
  let recommendationIndexAvailable = true;
  let tick = Date.parse('2026-11-22T01:00:00Z');
  const nextIso = () => new Date((tick += 1000)).toISOString();

  function summaryFor(chat) {
    const msgs = messages.get(chat.chatId) ?? [];
    const anas = analyses.get(chat.chatId) ?? [];
    const lastMsg = msgs.at(-1) ?? null;
    const latestAna = [...anas].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
    const times = [chat.updatedAt, ...(lastMsg ? [lastMsg.createdAt] : []), ...(latestAna ? [latestAna.updatedAt] : [])];
    const lastActivityAt = times.sort().at(-1);
    return {
      chatId: chat.chatId,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      lastActivityAt,
      messageCount: msgs.length,
      analysisCount: anas.length,
      lastMessagePreview: lastMsg ? lastMsg.content.slice(0, 120) : null,
      latestAnalysis: latestAna,
    };
  }

  function assistantReplyFor(op) {
    if (op.replyAction === 'help') {
      return '공고명이나 10자리 공고번호를 입력하시면 게시된 청약홈 공유 색인에서 회차를 구별해 찾아 드립니다. 개인 청약 자격 판정이나 가격 전망은 제공하지 않습니다.';
    }
    if (op.replyAction === 'pdf_guide') {
      return '공고 PDF 보완은 공고와 주택형을 먼저 고른 뒤 분석 화면에서 진행할 수 있습니다.';
    }
    const q = op.query ?? '';
    const matched = index.notices.filter((n) =>
      op.mode === 'number'
        ? n.noticeNo.includes(q) || n.houseManageNo.includes(q)
        : n.title.replace(/\s+/g, '').includes(q.replace(/\s+/g, '')),
    );
    if (!matched.length) {
      return `조회 범위(모집공고일 2026.09.24–2026.11.22, 관측 시각 2026.11.22 00:17 KST) 안에서 '${q}'에 해당하는 공고를 찾지 못했습니다. 이 기간 밖의 회차는 현재 조회 범위 밖입니다.`;
    }
    return `'${q}' 검색 결과 총 ${matched.length}건을 찾았습니다. 같은 이름의 다른 회차는 합치지 않았습니다. 공고일·공고번호·주택관리번호를 확인해 회차를 고르세요.`;
  }

  function createBackendFor(config) {
    const owner = config.token === OWNER_A.token ? OWNER_A : config.token === OWNER_B.token ? OWNER_B : null;
    return {
      getUser: async () => (owner ? { id: owner.id, isAnonymous: false } : null),
      getProfile: async () => null,
      getUploadContent: async () => null,
      getNoticeSearchIndex: async () => {
        if (!recommendationIndexAvailable) throw new ApiError('backend_unavailable');
        return index;
      },
      readSearchProfile: async () => CONFIGURED_PROFILE,
      runAnalysis: async (op) => {
        if (op.action === 'get') {
          const run = runs.get(op.runId);
          if (!run || run.ownerId !== owner?.id || run.analysisId !== op.analysisId) throw new ApiError('run_not_found');
          const { ownerId: _ignore, ...publicRun } = run;
          return publicRun;
        }
        throw new ApiError('run_not_found');
      },
      getFundingInputs: async () => { throw new Error('unused'); },
      getLegalEvidence: async () => { throw new Error('unused'); },
      prepareCommute: async () => { throw new Error('unused'); },
      prepareRegionalNews: async () => { throw new Error('unused'); },
      getComparison: async () => { throw new ApiError('comparison_not_available'); },
      analysisConversation: async () => { throw new Error('unused'); },
      savedReport: async () => { throw new Error('unused'); },
      dataDeletion: async () => { throw new Error('unused'); },
      chatHome: async (op) => {
        if (!owner) throw new ApiError('authentication_required');
        if (op.action === 'list') {
          const owned = [...chats.values()]
            .filter((c) => c.ownerId === owner.id)
            .map(summaryFor)
            .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || b.chatId.localeCompare(a.chatId));
          return { contractVersion: 'chat-home/v1', chats: owned.slice(0, op.limit), nextCursor: null };
        }
        if (op.action === 'create') {
          const rk = `${owner.id}:${op.requestId}`;
          const existingId = chatReqKeys.get(rk);
          const title = op.title ?? '새 채팅';
          if (existingId) {
            const existing = chats.get(existingId);
            if (existing.title !== title) throw new ApiError('chat_conflict');
            return { contractVersion: 'chat-home/v1', chat: summaryFor(existing) };
          }
          const chatId = randomUUID();
          const now = nextIso();
          const record = { chatId, ownerId: owner.id, title, createdAt: now, updatedAt: now };
          chats.set(chatId, record);
          messages.set(chatId, []);
          analyses.set(chatId, []);
          chatReqKeys.set(rk, chatId);
          return { contractVersion: 'chat-home/v1', chat: summaryFor(record) };
        }
        const chat = chats.get(op.chatId);
        if (!chat || chat.ownerId !== owner.id) throw new ApiError('chat_not_found');
        if (op.action === 'detail') {
          return {
            contractVersion: 'chat-detail/v1',
            chat: summaryFor(chat),
            messages: [...(messages.get(chat.chatId) ?? [])],
            analyses: [...(analyses.get(chat.chatId) ?? [])],
          };
        }
        if (op.action === 'rename') {
          chat.title = op.title;
          chat.updatedAt = nextIso();
          return { contractVersion: 'chat-home/v1', chat: summaryFor(chat) };
        }
        if (op.action === 'message') {
          const rk = `${owner.id}:${chat.chatId}:${op.requestId}`;
          const existing = msgReqKeys.get(rk);
          if (existing) {
            if (existing.userMessage.content !== op.message) throw new ApiError('chat_conflict');
            return { contractVersion: 'chat-message/v1', chatId: chat.chatId, action: op.replyAction, ...existing };
          }
          const userMessage = { id: randomUUID(), role: 'user', content: op.message, createdAt: nextIso() };
          const assistantMessage = { id: randomUUID(), role: 'assistant', content: assistantReplyFor(op), createdAt: nextIso() };
          if ([RECOMMEND_QUERY, BROAD_QUERY, SEOUL_FOLLOW_UP].includes(op.message)) {
            userMessage.agentReply = {
              id: randomUUID(), status: 'queued', model: 'gpt-6.2-sol',
              assistantMessageId: assistantMessage.id, answer: null, citations: [], completedAt: null,
            };
          }
          messages.get(chat.chatId).push(userMessage, assistantMessage);
          chat.updatedAt = assistantMessage.createdAt;
          msgReqKeys.set(rk, { userMessage, assistantMessage });
          return { contractVersion: 'chat-message/v1', chatId: chat.chatId, action: op.replyAction, userMessage, assistantMessage };
        }
        if (op.action === 'startAnalysis') {
          const rk = `${owner.id}:${op.requestId}`;
          const prior = runReqKeys.get(rk);
          if (prior) {
            if (prior.chatId !== chat.chatId) throw new ApiError('chat_conflict');
            return prior.response;
          }
          const notice = index.notices.find(
            (n) => n.houseManageNo === op.input.houseManageNo && n.noticeNo === op.input.noticeNo,
          );
          const model = notice?.models.find((m) => m.modelNo === op.input.modelNo);
          if (!notice || !model) throw new ApiError('notice_model_not_found');
          const analysisId = randomUUID();
          const runId = randomUUID();
          const now = nextIso();
          const title = `${notice.title} · ${model.houseType}`;
          const analysisItem = {
            analysisId,
            title,
            status: 'queued',
            latestRunId: runId,
            latestRunStatus: 'queued',
            latestRunErrorCode: null,
            noticeNo: notice.noticeNo,
            houseManageNo: notice.houseManageNo,
            edition: notice.edition,
            modelNo: model.modelNo,
            houseType: model.houseType,
            createdAt: now,
            updatedAt: now,
          };
          analyses.get(chat.chatId).push(analysisItem);
          chat.updatedAt = now;
          const runObj = {
            ownerId: owner.id,
            analysisId,
            runId,
            status: 'queued',
            attempt: 0,
            submittedAt: now,
            finishedAt: null,
            snapshotId: null,
            errorCode: null,
            input: op.input,
          };
          runs.set(runId, runObj);
          const response = { ...runObj, chatId: chat.chatId };
          delete response.ownerId;
          runReqKeys.set(rk, { chatId: chat.chatId, response });
          return response;
        }
        throw new Error('unsupported');
      },
    };
  }

  const handler = createHandler({
    env: {
      SUPABASE_URL: 'https://synthetic.invalid',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_SYNTHETIC_TEST_ONLY',
      APP_ENV: 'development',
    },
    now: () => new Date('2026-11-22T02:00:00Z'),
    createBackend: createBackendFor,
  });

  return {
    handler,
    setRecommendationIndexAvailable(available) {
      recommendationIndexAvailable = available;
    },
    addTimelineNotices() {
      const base = index.notices.find(notice => notice.title === '합성 가람 아파트');
      const additional = Array.from({ length: 9 }, (_, i) => {
        const id = String(9900000200 + i);
        return { ...base, houseManageNo: id, noticeNo: id, regionCode: '41135', title: `합성 경기 단지 ${i + 1}` };
      });
      index.regionCodes.push('41135');
      index.regionNames['41135'] = '경기도 성남시 분당구';
      index.notices.push(...additional);
      return () => {
        index.notices.splice(-additional.length);
        index.regionCodes.pop();
        delete index.regionNames['41135'];
      };
    },
    settleRecommendations(chatId) {
      for (const message of messages.get(chatId) ?? []) {
        if (message.agentReply?.status !== 'queued') continue;
        const regions = message.content === BROAD_QUERY ? ['11', '41'] :
          message.content === SEOUL_FOLLOW_UP ? ['11'] : ['11200'];
        Object.assign(message.agentReply, {
          status: 'answered', intent: 'recommendations',
          answer: message.content === SEOUL_FOLLOW_UP ? SEOUL_INTRO : '조건에 맞는 접수 중 청약 공고를 확인해 볼게요.',
          recommendationConditions: {
            regionCodes: regions, salePriceBudgetMaxWon: '750000000',
            exclusiveArea: { basis: 'exclusive_area_class', min: 59, max: 84 }, applicationStatuses: ['open'],
          },
          completedAt: nextIso(),
        });
      }
    },
  };
}

async function attachAuthAdapter(context, initialUser, { profile = CONFIGURED_PROFILE, profileError = null } = {}) {
  await context.addInitScript(({ user, profile, profileError }) => {
    let current = user;
    const listeners = [];
    window.__profileReads = 0;
    window.__setSyntheticProfile = next => { profile = next; };
    window.__noticeStarts = [];
    window.__setSyntheticUser = (next) => {
      current = next;
      const session = next ? { user: { id: next.id, email: next.email, is_anonymous: false }, access_token: next.token } : null;
      for (const fn of listeners) fn(next ? 'SIGNED_IN' : 'SIGNED_OUT', session);
    };
    const auth = {
      getSession: async () => ({
        data: {
          session: current
            ? { user: { id: current.id, email: current.email, is_anonymous: false }, access_token: current.token }
            : null,
        },
        error: null,
      }),
      onAuthStateChange: (cb) => {
        listeners.push(cb);
        return { data: { subscription: { unsubscribe() {} } } };
      },
    };
    const emptyQuery = {
      select() { return this; },
      eq() { return this; },
      not() { return this; },
      order() { return this; },
      limit: async () => ({ data: [], error: null }),
    };
    const profileRpc = {
      setHeader() { return this; },
      abortSignal() { return this; },
      then(resolve) {
        window.__profileReads++;
        return Promise.resolve({ data: profileError ? null : profile, error: profileError }).then(resolve);
      },
    };
    globalThis.supabase = {
      createClient: () => ({
        auth,
        from: () => emptyQuery,
        rpc: (name, params) => {
          if (name === 'start_notice_workspace') {
            window.__noticeStarts.push(params.p_input);
            return { setHeader: () => Promise.resolve({
              data: {
                analysisId: 'e3000000-0000-4000-8000-000000000001',
                runId: 'e3000000-0000-4000-8000-000000000002',
                input: params.p_input,
              },
              error: null,
            }) };
          }
          return profileRpc;
        },
      }),
    };
  }, { user: initialUser, profile, profileError });
}

let server, browser, origin, store;

before(async () => {
  store = createInMemoryStore();
  server = createDevServer((request) => serveWorkspace(request, store.handler));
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

test('home recommends matching API models and starts the selected analysis only after the card action', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await attachAuthAdapter(context, OWNER_A);
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.goto(origin + '/#home');
    const card = page.getByRole('article', { name: '합성 가람 아파트' });
    await card.waitFor();
    await page.getByText('청약홈 API · 2026.11.22 기준 · 최근 60일 · 모집공고일 2026.09.24 – 2026.11.22', { exact: true }).waitFor();
    assert.equal(await card.getByText('7억 5,000만 원', { exact: true }).count(), 1);
    await card.getByRole('combobox', { name: '주택형' }).selectOption('02');
    assert.equal(await card.getByText('6억 5,000만 원', { exact: true }).count(), 1);
    assert.deepEqual(await page.evaluate(() => window.__noticeStarts), []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await card.getByRole('button', { name: /분석하러 가기/ }).click();
    await page.locator('.mobile-nav a[href="#analyses"][aria-current="page"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.__noticeStarts), [{
      kind: 'notice', noticeSource: 'applyhome_apt', houseManageNo: '9900000101', noticeNo: '9900000101',
      edition: '2026-11-10', modelNo: '02',
    }]);
  } finally {
    await context.close();
  }
});

test('a first home message yields read-only recommendations in its saved chat and starts the selected linked analysis', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const starts = [];
  let chatId, delayedDetail, releaseDelayedDetail;
  try {
    await attachAuthAdapter(context, OWNER_A);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() === 'POST' && url.pathname === '/api/v1/chats/' + chatId + '/analyses') {
        starts.push({ path: url.pathname, body: request.postDataJSON() });
      }
      if (delayedDetail && request.method() === 'GET' && url.pathname === '/api/v1/chats/' + chatId &&
        request.headers().authorization === 'Bearer ' + OWNER_A.token) {
        const { started, release } = delayedDetail;
        delayedDetail = null;
        const response = await route.fetch();
        started();
        await release;
        await route.fulfill({ response }).catch(() => {});
        return;
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/#home');
    const composer = page.locator('#chat-home-input');
    await composer.fill(RECOMMEND_QUERY);
    await composer.press('Enter');
    await page.waitForFunction(() => location.hash.startsWith('#chat/'));
    chatId = await page.evaluate(() => location.hash.slice('#chat/'.length));
    const pending = page.getByText('청약이가 응답을 준비하고 있어요.');
    await pending.waitFor();
    assert.equal(await page.locator('.chat-recommendations').count(), 0);
    assert.equal(await page.getByText(/개인 청약 자격 판정이나 가격 전망은 제공하지 않습니다/).count(), 0);

    store.setRecommendationIndexAvailable(false);
    store.settleRecommendations(chatId);
    const retry = page.getByRole('button', { name: '추천 공고 다시 조회' });
    await retry.waitFor();
    assert.deepEqual(starts, []);
    store.setRecommendationIndexAvailable(true);
    await retry.click();
    const recommendations = page.getByRole('region', { name: '추천 청약' });
    const cards = recommendations.getByRole('article', { name: '합성 가람 아파트' });
    const firstCard = cards.first();
    await firstCard.getByText('서울특별시 성동구 · 신규 분양').waitFor();
    await recommendations.getByText(/최근 60일 · 모집공고일 2026\.09\.24 – 2026\.11\.22/).waitFor();
    await firstCard.getByText('접수 2026-11-20 ~ 2026-11-24').waitFor();
    const models = firstCard.getByRole('combobox', { name: '주택형' });
    await models.selectOption('02');
    await firstCard.getByText('6억 5,000만 원', { exact: true }).waitFor();

    const input = page.locator('#chat-message-input');
    await input.fill(RECOMMEND_QUERY);
    await input.press('Enter');
    await pending.waitFor();
    store.settleRecommendations(chatId);
    await cards.nth(1).waitFor();
    const titleIds = await cards.evaluateAll(elements => elements.map(node => node.getAttribute('aria-labelledby')));
    assert.equal(new Set(titleIds).size, 2);
    assert.equal(await models.inputValue(), '02');
    assert.equal(await cards.nth(1).getByRole('combobox', { name: '주택형' }).inputValue(), '01');
    assert.equal(await page.getByRole('region', { name: '탐색 조건 확인 카드' }).count(), 0);
    assert.equal(await page.getByText(/공고명이나 10자리 공고번호를 입력하시면/).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(starts, []);

    await firstCard.getByRole('button', { name: /분석하러 가기/ }).click();
    await page.waitForFunction(() => location.hash.startsWith('#run/'));
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0].body.input, {
      kind: 'notice', noticeSource: 'applyhome_apt', houseManageNo: '9900000101', noticeNo: '9900000101',
      edition: '2026-11-10', modelNo: '02',
    });
    assert.equal(starts[0].path, '/api/v1/chats/' + chatId + '/analyses');

    await page.goto(origin + '/#chat/' + chatId);
    await cards.nth(1).waitFor();
    await page.getByRole('article', { name: '연결된 분석' }).getByText('합성 가람 아파트 · 059.0000C', { exact: true }).waitFor();
    await page.goto(origin + '/#home');
    let detailStarted;
    const started = new Promise(resolve => { detailStarted = resolve; });
    const release = new Promise(resolve => { releaseDelayedDetail = resolve; });
    delayedDetail = { started: detailStarted, release };
    await page.goto(origin + '/#chat/' + chatId);
    await started;
    await page.evaluate(next => window.__setSyntheticUser(next), OWNER_B);
    await page.waitForFunction(() => location.hash === '#home');
    releaseDelayedDetail();
    assert.equal(await page.locator('.chat-recommendations').count(), 0);
    await page.goto(origin + '/#chat/' + chatId);
    await page.getByRole('heading', { name: '채팅을 찾을 수 없습니다.' }).waitFor();
    assert.equal(await page.locator('.chat-recommendations').count(), 0);
    assert.deepEqual(pageErrors, []);
  } finally {
    store.setRecommendationIndexAvailable(true);
    releaseDelayedDetail?.();
    await context.close();
  }
});

for (const width of [1440, 390]) {
  test(`a follow-up reveals the new recommendation and polling preserves the reader's position at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const removeNotices = store.addTimelineNotices();
    try {
      await attachAuthAdapter(context, OWNER_A);
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(origin + '/#home');

      const homeInput = page.locator('#chat-home-input');
      await homeInput.fill(BROAD_QUERY);
      await homeInput.press('Enter');
      await page.waitForFunction(() => location.hash.startsWith('#chat/'));
      const chatUrl = page.url();
      const chatId = new URL(chatUrl).hash.slice('#chat/'.length);
      const timeline = page.getByRole('region', { name: '청약이와의 대화 내역' });
      const questions = timeline.locator('.chat-bubble-user');
      const pending = timeline.getByText('청약이가 응답을 준비하고 있어요.');
      const lists = timeline.getByRole('region', { name: '추천 청약' });
      const input = page.getByRole('textbox', { name: '청약이에게 질문하기' });
      const insideTimeline = locator => locator.evaluate(node => {
        const item = node.getBoundingClientRect();
        const viewport = node.closest('#chat-timeline').getBoundingClientRect();
        return item.top >= Math.max(viewport.top, 0) - 1 && item.bottom <= Math.min(viewport.bottom, innerHeight) + 1;
      });

      await pending.waitFor();
      store.settleRecommendations(chatId);
      const broadCards = lists.first().getByRole('article');
      await broadCards.nth(9).waitFor();
      assert.equal(await broadCards.count(), 10);
      assert.equal(await insideTimeline(questions.first().locator('.chat-bubble-body')), true);
      assert.equal(await insideTimeline(broadCards.first().locator('h3')), true);
      assert.equal(await insideTimeline(broadCards.last().locator('h3')), false);

      await input.fill(SEOUL_FOLLOW_UP);
      await input.press('Enter');
      await pending.waitFor();
      assert.equal(await insideTimeline(questions.nth(1)), true);
      assert.equal(await insideTimeline(pending), true);
      store.settleRecommendations(chatId);

      const seoulCards = lists.nth(1).getByRole('article');
      await seoulCards.first().getByText('서울특별시 성동구 · 신규 분양').waitFor();
      assert.equal(await seoulCards.count(), 1);
      assert.equal(await insideTimeline(seoulCards.first().locator('h3')), true);
      assert.equal(await insideTimeline(questions.first()), false);
      if (width === 1440) {
        assert.equal(await insideTimeline(questions.nth(1).locator('.chat-bubble-body')), true);
        assert.equal(await insideTimeline(timeline.locator('.chat-agent-card').nth(1).locator('.chat-bubble-body')), true);
      }

      await input.fill(SEOUL_FOLLOW_UP);
      await input.press('Enter');
      await pending.waitFor();
      assert.equal(await insideTimeline(questions.nth(2)), true);
      await timeline.hover();
      await page.mouse.wheel(0, -20000);
      await page.waitForFunction(() => document.querySelector('#chat-timeline').scrollTop === 0);
      await page.mouse.wheel(0, 120);
      await page.waitForFunction(() => {
        const { scrollTop } = document.querySelector('#chat-timeline');
        return scrollTop >= 100 && scrollTop < 200;
      });
      const earlierCardTitle = broadCards.first().locator('h3');
      assert.equal(await insideTimeline(earlierCardTitle), true);
      const earlierCardOffset = await earlierCardTitle.evaluate(node =>
        node.getBoundingClientRect().top - node.closest('#chat-timeline').getBoundingClientRect().top);
      store.settleRecommendations(chatId);
      const newest = lists.nth(2).getByRole('article', { name: '합성 가람 아파트' });
      await newest.waitFor();
      assert.equal(await insideTimeline(earlierCardTitle), true);
      assert.equal(await insideTimeline(newest.locator('h3')), false);
      assert.equal(await earlierCardTitle.evaluate(node =>
        node.getBoundingClientRect().top - node.closest('#chat-timeline').getBoundingClientRect().top), earlierCardOffset);

      // 재진입 시 이전 읽기 위치를 상속하지 않는다.
      await page.goto(origin + '/#home');
      await page.locator('[data-chat-home="new-chat"]').first().click();
      await input.waitFor();
      assert.equal(await questions.count(), 0);
      assert.equal(await timeline.evaluate(node => node.scrollTop), 0);
      await page.goto(chatUrl);
      await newest.waitFor();
      assert.equal(await insideTimeline(newest.locator('h3')), true);

      await page.evaluate(next => window.__setSyntheticUser(next), OWNER_B);
      await page.waitForFunction(() => location.hash === '#home');
      assert.equal(await timeline.count(), 0);
    } finally {
      removeNotices();
      await context.close();
    }
  });
}

test('the first profile prompt appears once for missing settings after confirmed profile lookup', async () => {
  const context = await browser.newContext();
  try {
    await attachAuthAdapter(context, OWNER_A, { profile: { ...CONFIGURED_PROFILE, conditions: {} } });
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.goto(origin + '/#home');
    const prompt = page.getByRole('dialog').filter({ hasText: '나의 청약 프로필을 만들어 볼까요?' });
    await prompt.waitFor();
    await prompt.getByRole('button', { name: '나중에' }).click();
    await page.locator('.rail-menu a[href="#notices"]').click();
    await page.locator('.rail-menu a[href="#notices"][aria-current="page"]').waitFor();
    await page.locator('.rail-brand').click();
    await page.locator('#chat-home-input').waitFor();
    assert.equal(await prompt.count(), 0);
    assert.equal(await page.locator('.home-recommendation').count(), 0);
  } finally {
    await context.close();
  }
});

test('profile lookup failure and guest access do not show the first profile prompt', async () => {
  for (const user of [OWNER_A, null]) {
    const context = await browser.newContext();
    try {
      await attachAuthAdapter(context, user, { profileError: { code: 'PGRST001' } });
      await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
      const page = await context.newPage();
      await page.goto(origin + '/#home');
      await page.locator('#chat-home-input').waitFor();
      if (user) await page.waitForFunction(() => window.__profileReads > 0);
      else assert.equal(await page.evaluate(() => window.__profileReads), 0);
      assert.equal(await page.getByRole('dialog').filter({ hasText: '나의 청약 프로필을 만들어 볼까요?' }).count(), 0);
    } finally {
      await context.close();
    }
  }
});

for (const width of [1440, 390]) {
  test(`guest S-01 and S-02 routes at ${width}px label synthetic preview and block private lookups (A-51)`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const privateCalls = [];
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/v1/chats') || url.pathname === '/api/v1/notices/lookup') {
        privateCalls.push(url.pathname);
      }
      return route.continue();
    });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      await page.goto(origin + '/#home');
      await page.getByRole('heading', { name: '나에게 맞는 청약, 청약이와 찾아요.' }).waitFor();
      assert.equal(await page.locator('.home-resume-list li, .home-notice-card').count(), 0);
      assert.ok((await page.locator('a[href="#notices"]').count()) >= 1);

      // PDF로 보완 카드는 업로드 대신 안내 문구만 표시한다.
      await page.getByRole('button', { name: /공고명·번호로 찾기/ }).click();
      await page.locator('#pdf-supplement-guide summary').click();
      await page.locator('#pdf-supplement-guide').getByText(/공고와 회차를 먼저 고른 뒤/).waitFor();

      // 비로그인 공고명 찾기 클릭 시 로그인 다이얼로그 열림 + API 미호출
      await page.locator('#home-lookup-input').fill('합성 공고');
      await page.getByRole('button', { name: '공고 찾기', exact: true }).click();
      await page.locator('dialog[open] #auth-email').waitFor();
      await page.keyboard.press('Escape');

      // 비로그인으로 직접 채팅/공고 찾기 주소 방문 시 로그인 안내만 표시 + API 미호출
      await page.goto(origin + '/#chat/a1000000-0000-4000-8000-000000000099');
      await page.getByRole('heading', { name: '로그인한 뒤 채팅을 열 수 있습니다.' }).waitFor();
      await page.goto(origin + '/#lookup/number');
      await page.getByRole('heading', { name: '로그인한 뒤 공고 찾기를 이용할 수 있습니다.' }).waitFor();

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(privateCalls, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 390]) {
  test(`signed-in S-01 chat home, S-02 edition lookup, S-03 start, rename and cross-device restore at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await attachAuthAdapter(context, OWNER_A);
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));

    let createdChatId;
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date('2026-11-22T02:00:00Z'));
      page.setDefaultTimeout(7000);
      const errors = [];
      const reads = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', request => reads.push(new URL(request.url()).pathname));

      await page.goto(origin + '/#home');
      await page.getByRole('heading', { name: '나에게 맞는 청약, 청약이와 찾아요.' }).waitFor();
      await page.locator('.home-profile-context').getByText(/분양가 예산/).waitFor();

      // 새 채팅 만들기
      await page.locator('[data-chat-home="new-chat"]').first().click();
      await page.waitForFunction(() => location.hash.startsWith('#chat/'));
      createdChatId = await page.evaluate(() => location.hash.slice('#chat/'.length));
      await page.locator('#chat-message-input').waitFor();
      assert.equal(await page.locator('.lookup-panel, #notice-lookup-form, .chat-lookup-column').count(), 0);
      const column = page.locator('.hc-chat--full .hc-messages');
      const columnWidth = await column.evaluate(node => node.getBoundingClientRect().width);
      assert.ok(columnWidth > 200 && columnWidth <= 780);
      await page.locator('#chat-message-input').click({ trial: true });
      if (width === 390) {
        const input = page.getByRole('textbox', { name: '청약이에게 질문하기' });
        const mobileNav = page.getByRole('navigation', { name: '모바일 주 메뉴' });
        await input.focus();
        // 모바일 키보드처럼 레이아웃 높이는 그대로 두고 보이는 높이만 줄인다.
        await page.evaluate(() => {
          Object.defineProperty(visualViewport, 'height', { configurable: true, value: 390 });
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await mobileNav.waitFor({ state: 'hidden' });
        assert.ok((await input.boundingBox()).y < 390);
        await page.keyboard.insertText('모바일 작성 초안');
        assert.equal(await input.inputValue(), '모바일 작성 초안');
        await page.evaluate(() => {
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await mobileNav.waitFor();
        await input.fill('');
      }

      // 본문은 대화에 집중하고, 전체 대화 목록에서는 기존 대화 제목을 관리할 수 있다.
      await page.getByRole('heading', { name: '청약이와 집 찾기' }).waitFor();
      await page.goto(origin + '/#home');
      await page.getByRole('button', { name: '전체 대화' }).click();
      const list = page.getByRole('dialog', { name: '전체 대화' });
      const pencil = list.locator(`[data-chat-home="rename"][data-chat-id="${createdChatId}"]`);
      await pencil.click();
      await page.locator('#chat-title-input').fill('취소될 제목');
      await list.getByRole('button', { name: '취소', exact: true }).click();
      await pencil.click();
      const customTitle = `광진구 회차 비교 ${width}`;
      await page.locator('#chat-title-input').fill(customTitle);
      await list.getByRole('button', { name: '저장', exact: true }).click();
      await list.getByRole('link', { name: customTitle, exact: true }).click();
      await page.getByRole('heading', { name: '청약이와 집 찾기' }).waitFor();

      // 채팅 입력창에서 같은 이름의 2개 회차 공고 검색
      await page.locator('#chat-message-input').fill('합성 센트럴 아이파크');
      await page.locator('#chat-message-form button[type="submit"]').click();

      // 채팅 기록에 사용자와 도우미 응답이 함께 표시된다.
      await page.locator('.chat-bubble-user').getByText('합성 센트럴 아이파크').waitFor();
      await page.locator('.chat-bubble-assistant').getByText(/총 2건/).waitFor();

      // 채팅에는 폼이 없고 회차 확인이 필요한 경우 별도 화면으로 이동한다.
      assert.equal(await page.locator('.lookup-panel').count(), 0);
      await page.getByRole('button', { name: '조회한 공고 회차 보기' }).click();
      await page.waitForURL(url => url.hash === '#lookup/name');
      assert.equal(await page.getByRole('link', { name: '채팅으로 돌아가기' }).getAttribute('href'), '#chat/' + createdChatId);
      await page.locator('.lookup-dup-banner').waitFor();
      assert.equal(await page.locator('.lookup-edition-card').count(), 2);
      assert.equal(reads.filter(path => path === '/api/v1/notices/lookup').length, 0);
      assert.equal(reads.filter(path => path === '/api/v1/notices').length, 0);
      const cardsText = await page.locator('.lookup-radio-list').innerText();
      assert.ok(cardsText.includes('2026.10.23'));
      assert.ok(cardsText.includes('2026.09.24'));
      assert.ok(cardsText.includes('9900000040'));
      assert.ok(cardsText.includes('9900000019'));
      assert.ok(cardsText.includes('재공급'));
      assert.ok(cardsText.includes('접수 종료'));
      assert.ok((await page.locator('.lookup-scope-box').innerText()).includes('조회 범위 밖'));

      // 두 번째 회차(주택형 미확인 보류 사례)로 라디오를 바꾸면 CTA 공고일이 바뀌고 S-03에서 시작이 막힌다.
      await page.locator('.lookup-edition-card input[value="9900000019:9900000019"]').check();
      assert.ok((await page.locator('[data-chat-view="select-edition"]').innerText()).includes('2026.09.24'));
      await page.locator('[data-chat-view="select-edition"]').click();
      const heldDialog = page.getByRole('dialog');
      await heldDialog.getByText('주택형 확인 필요').waitFor();
      assert.equal(await heldDialog.locator('[data-action="start"]').isDisabled(), true);
      await page.keyboard.press('Escape');

      // 첫 번째 회차 선택 -> S-03 주택형 선택 다이얼로그 -> 분석 시작 (현재 채팅에 연결)
      await page.locator('.lookup-edition-card input[value="9900000040:9900000040"]').check();
      assert.ok((await page.locator('[data-chat-view="select-edition"]').innerText()).includes('2026.10.23'));
      await page.locator('[data-chat-view="select-edition"]').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('084.9811C').waitFor();
      await dialog.locator('[data-action="start"]').click();
      await page.waitForFunction(() => location.hash.startsWith('#run/'));

      // 채팅으로 돌아오면 메시지와 연결된 분석(최신 상태·결과 링크)이 시간순으로 복원된다.
      await page.goto(origin + '/#chat/' + createdChatId);
      await page.locator('.chat-analysis-card').getByText('합성 센트럴 아이파크 · 084.9811C').waitFor();
      await page.locator('.chat-analysis-card a[href^="#run/"]').waitFor();

      // 한글 IME 조합 중 Enter는 전송되지 않는다.
      await page.locator('#chat-message-input').fill('조합중 입력');
      await page.locator('#chat-message-input').evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      });
      assert.equal(await page.locator('#chat-message-input').inputValue(), '조합중 입력');

      // 자유 질문은 LLM 없이 지원 동작 안내 정형 응답만 반환한다.
      await page.locator('#chat-message-input').fill('여기 청약 자격 되나요?');
      await page.locator('#chat-message-form button[type="submit"]').click();
      await page.locator('.chat-bubble-assistant').getByText(/개인 청약 자격 판정이나 가격 전망은 제공하지 않습니다/).waitFor();

      if (width === 390) {
        await page.setViewportSize({ width, height: 400 });
        const timeline = page.getByRole('region', { name: '청약이와의 대화 내역' });
        await timeline.focus();
        await timeline.press('PageDown');
        await page.waitForFunction(() => document.querySelector('#chat-timeline').scrollTop > 0);
        const send = page.getByRole('button', { name: '보내기', exact: true });
        await page.locator('#chat-message-input').fill('모바일 입력 확인');
        await send.click({ trial: true });
        await page.setViewportSize({ width, height: 900 });
      }

      if (width === 1440) {
        // 같은 계정·쿼리여도 최근 결과가 아니면 독립 조회가 서버 권한과 회차를 다시 확인한다.
        await page.locator('#chat-message-input').fill('9900000040');
        await page.locator('#chat-message-form button[type="submit"]').click();
        const lookupLink = page.getByRole('button', { name: '조회한 공고 회차 보기' });
        await lookupLink.waitFor();
        await page.clock.setFixedTime(new Date('2026-11-22T02:01:01Z'));
        await lookupLink.click();
        await page.locator('.lookup-edition-card').getByText('합성 센트럴 아이파크', { exact: true }).waitFor();
        assert.equal(reads.filter(path => path === '/api/v1/notices/lookup').length, 1);
      }

      // 조회 범위 밖 번호 검색 시 범위 밖 안내 표시
      await page.goto(origin + '/#lookup/number');
      await page.locator('#lookup-query').fill('2020000001');
      await page.locator('#notice-lookup-form button[type="submit"]').click();
      await page.getByRole('heading', { name: '조회 범위 안에서 일치하는 공고를 찾지 못했습니다.' }).waitFor();

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }

    // 다른 기기(새 브라우저 컨텍스트)에서 같은 계정으로 로그인해 채팅·분석 복원 확인 (A-15)
    const secondDevice = await browser.newContext({ viewport: { width, height: 900 } });
    await attachAuthAdapter(secondDevice, OWNER_A);
    await secondDevice.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    try {
      const page2 = await secondDevice.newPage();
      await page2.goto(origin + '/#home');
      await page2.getByRole('button', { name: '전체 대화' }).click();
      const card = page2.getByRole('dialog').locator('.home-resume-list li').filter({ hasText: `광진구 회차 비교 ${width}` });
      await card.waitFor();
      await card.getByRole('link', { name: '분석 보기' }).waitFor();
      await card.getByRole('link', { name: `광진구 회차 비교 ${width}`, exact: true }).click();
      await page2.waitForFunction((id) => location.hash === '#chat/' + id, createdChatId);
      await page2.locator('.chat-bubble-user').getByText('합성 센트럴 아이파크').waitFor();
      await page2.locator('.chat-analysis-card a[href^="#run/"]').waitFor();
    } finally {
      await secondDevice.close();
    }
  });
}

test('another account cannot list or directly open foreign chats and switching accounts clears private chat view (A-43)', async () => {
  // 계정 A로 채팅 생성
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await attachAuthAdapter(ctxA, OWNER_A);
  await ctxA.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  let secretChatId;
  try {
    const pageA = await ctxA.newPage();
    await pageA.goto(origin + '/#home');
    await pageA.locator('[data-chat-home="new-chat"]').first().click();
    await pageA.waitForFunction(() => location.hash.startsWith('#chat/'));
    secretChatId = await pageA.evaluate(() => location.hash.slice('#chat/'.length));
    await pageA.locator('#chat-message-input').fill('계정 A 비밀 검토');
    await pageA.locator('#chat-message-input').press('Enter');
    await pageA.locator('.chat-bubble-user').getByText('계정 A 비밀 검토').waitFor();

    // 같은 탭에서 계정 B로 전환되면 채팅 화면이 닫히고 계정 A 내용이 남지 않는다.
    await pageA.evaluate((nextUser) => window.__setSyntheticUser(nextUser), OWNER_B);
    await pageA.waitForFunction(() => location.hash === '#home');
    assert.equal(await pageA.getByText('계정 A 비밀 검토').count(), 0);
  } finally {
    await ctxA.close();
  }

  // 계정 B로 직접 주소(#chat/<secretChatId>) 방문 시 404 안내
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await attachAuthAdapter(ctxB, OWNER_B);
  await ctxB.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  try {
    const pageB = await ctxB.newPage();
    await pageB.goto(origin + '/#home');
    await pageB.getByText('아직 저장된 대화가 없어요. 첫 질문을 입력해 보세요.').waitFor();
    assert.equal(await pageB.getByText('계정 A 비밀 검토').count(), 0);

    await pageB.goto(origin + '/#chat/' + secretChatId);
    await pageB.getByRole('heading', { name: '채팅을 찾을 수 없습니다.' }).waitFor();
    assert.equal(await pageB.getByText('계정 A 비밀 검토').count(), 0);
  } finally {
    await ctxB.close();
  }
});

test('a zero-match lookup from a partially collected index is held instead of shown as a confirmed zero', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await attachAuthAdapter(context, OWNER_A);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/api/v1/notices/lookup') return route.continue();
    // 합성 색인 응답의 수집 상태만 부분 수집으로 바꿔 0건 보류 표시를 확인한다.
    const response = await route.fetch();
    const body = await response.json();
    body.coverage = {
      status: 'partial',
      sources: [
        { source: 'applyhome_apt', status: 'complete' },
        { source: 'applyhome_remainder', status: 'partial' },
      ],
    };
    body.scopeIssues = ['coverage_incomplete'];
    return route.fulfill({ response, json: body });
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin + '/#lookup/number');
    await page.locator('#lookup-query').waitFor();
    await page.locator('#lookup-query').fill('2020000001');
    await page.locator('#notice-lookup-form button[type="submit"]').click();
    await page.getByRole('heading', { name: '수집이 완전하지 않아 0건으로 확정하지 않습니다.' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '조회 범위 안에서 일치하는 공고를 찾지 못했습니다.' }).count(), 0);
    assert.ok((await page.locator('.lookup-scope-box').innerText()).includes('부분 수집'));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('today’s catalog reaches the last archive page and lookup discloses the 50-row cap and actual publication scope', async () => {
  const index = makeSyntheticIndex();
  index.publicationScope = 'all_available';
  index.publicationWindow = { start: '2020-01-02', end: AS_OF };
  const archive = Array.from({ length: 120 }, (_, i) => {
    const number = String(9900000200 + i);
    const oldest = i === 119;
    return {
      ...index.notices[0],
      houseManageNo: number,
      noticeNo: number,
      title: oldest ? '합성 기록 제목 마지막 회차' : `합성 기록 제목 ${i + 1}`,
      edition: oldest ? '2020-01-02' : '2026-10-26',
      application: oldest ? { start: '2020-01-04', end: '2020-01-05' } : { start: '2026-10-28', end: '2026-10-29' },
    };
  });
  index.notices.push(...archive);
  const oldest = archive.at(-1);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const offsets = [], lookupQueries = [];
  let showRecent = false;
  try {
    await attachAuthAdapter(context, OWNER_A);
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/v1/notices') {
        const result = evaluateNoticeDirectory(index, parseNoticeDirectoryQuery(url.searchParams), AS_OF);
        offsets.push([result.appliedQuery.includeClosed, result.page.offset]);
        return route.fulfill({ json: result });
      }
      if (url.pathname === '/api/v1/notices/lookup') {
        const query = parseNoticeLookupQuery(url.searchParams);
        lookupQueries.push(query.raw);
        const recent = { ...index, publicationScope: 'recent_30_days',
          publicationWindow: { start: '2026-10-24', end: AS_OF },
          notices: index.notices.filter(notice => notice.edition >= '2026-10-24') };
        return route.fulfill({ json: evaluateNoticeLookup(showRecent ? recent : index, query, AS_OF) });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/#home');
    await page.getByRole('article', { name: '합성 가람 아파트' }).waitFor();
    assert.deepEqual(offsets, []);
    await page.getByRole('navigation', { name: '모바일 주 메뉴' })
      .getByRole('link', { name: '오늘의 청약', exact: true }).click();
    const scope = page.locator('.directory-foot');
    await scope.getByText('제공되는 전체 기간', { exact: true }).waitFor();
    assert.match(await scope.innerText(), /2020\.01\.02 – 2026\.11\.22/);
    assert.match(await scope.innerText(), /00:17 KST/);
    assert.deepEqual(offsets, [[false, 0]]);

    await page.getByLabel('종료 공고 포함').check();
    const more = page.getByRole('button', { name: '공고 더 보기' });
    const cards = page.locator('button.notice-card');
    await more.waitFor();
    assert.equal(await cards.count(), 12);
    assert.deepEqual(offsets, [[false, 0], [true, 0]]);
    for (let i = 0; i < 4; i++) await more.click();
    await cards.nth(59).waitFor();
    assert.equal(await cards.count(), 60);
    assert.deepEqual(offsets, [[false, 0], [true, 0], [true, 50]]);

    await page.locator('#notice-search').fill(oldest.title);
    await cards.getByText(oldest.title, { exact: true }).waitFor();
    assert.equal(await cards.count(), 1);
    assert.deepEqual(offsets, [[false, 0], [true, 0], [true, 50], [true, 100]]);
    await page.locator('[data-filter="open"]').click();
    await page.getByRole('heading', { name: '표시할 공고가 없습니다.' }).waitFor();
    await page.locator('[data-filter="closed"]').click();
    await cards.getByText(oldest.title, { exact: true }).waitFor();

    await page.goto(origin + '/#lookup/name');
    const lookup = page.locator('#lookup-query');
    const submit = page.locator('#notice-lookup-form button[type="submit"]');
    await lookup.fill('합성 기록 제목');
    await submit.click();
    await page.getByRole('heading', { name: /120건.*상위 50건 표시/ }).waitFor();
    await page.getByText(/10자리 공고번호로 범위를 좁혀/).waitFor();
    const lookupScope = page.locator('.lookup-scope-box');
    await lookupScope.getByText('제공되는 전체 기간', { exact: true }).waitFor();
    assert.equal(await page.locator('.lookup-edition-card').count(), 50);

    await page.locator('[data-lookup-mode="number"]').click();
    await lookup.fill(oldest.noticeNo);
    await submit.click();
    await page.locator('.lookup-edition-card').getByText(oldest.title, { exact: true }).waitFor();
    assert.equal(await page.locator('.lookup-edition-card').count(), 1);
    showRecent = true;
    await submit.click();
    await lookupScope.getByText('최근 30일', { exact: true }).waitFor();
    assert.match(await lookupScope.innerText(), /2026\.10\.24 – 2026\.11\.22/);
    await page.getByRole('heading', { name: '조회 범위 안에서 일치하는 공고를 찾지 못했습니다.' }).waitFor();
    assert.deepEqual(lookupQueries, ['합성 기록 제목', oldest.noticeNo, oldest.noticeNo]);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('exact notice number starts the selected model from its historical edition', async () => {
  const index = makeSyntheticIndex();
  index.publicationScope = 'all_available';
  index.publicationWindow.start = '2020-01-01';
  const current = index.notices[0];
  const archived = {
    ...current, houseManageNo: '9900000007', edition: '2020-10-05',
    application: { start: '2020-10-15', end: '2020-10-17' },
    models: [
      { ...current.models[0], modelNo: '01', houseType: '066.8113' },
      { ...current.models[0], modelNo: '02', houseType: '068.9883' },
    ],
  };
  index.notices.push(archived);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await attachAuthAdapter(context, OWNER_A);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname !== '/api/v1/notices/lookup') return route.continue();
      return route.fulfill({ json: evaluateNoticeLookup(index, parseNoticeLookupQuery(url.searchParams), AS_OF) });
    });
    const page = await context.newPage();
    for (const [area, model] of [['66', archived.models[0]], ['68', archived.models[1]]]) {
      await page.goto(origin + '/#lookup/number');
      await page.locator('#lookup-query').fill(archived.noticeNo);
      await page.locator('#notice-lookup-form button[type="submit"]').click();
      const editions = page.locator('.lookup-edition-card input');
      await editions.nth(1).waitFor();
      assert.equal(await editions.count(), 2);
      await page.locator(`input[name=lookup-edition][value="${archived.houseManageNo}:${archived.noticeNo}"]`).check();
      await page.locator('[data-chat-view="select-edition"]').click();
      const dialog = page.getByRole('dialog');
      await dialog.locator(`[data-area-class-tab="${area}"]`).click();
      await dialog.getByText(model.houseType, { exact: true }).waitFor();
      await dialog.locator(`input[name=model][value="${model.modelNo}"]`).check();
      await dialog.locator('[data-action="start"]').click();
      await page.waitForFunction(() => location.hash.startsWith('#run/'));
      assert.deepEqual(await page.evaluate(() => window.__noticeStarts.at(-1)), {
        kind: 'notice', noticeSource: 'applyhome_remainder', houseManageNo: archived.houseManageNo,
        noticeNo: archived.noticeNo, edition: archived.edition, modelNo: model.modelNo,
      });
    }
  } finally {
    await context.close();
  }
});

test('reloading a signed-in chat or lookup address restores that screen after the session check', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  await attachAuthAdapter(context, OWNER_A);
  await context.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin + '/#home');
    await page.locator('[data-chat-home="new-chat"]').first().click();
    await page.waitForFunction(() => location.hash.startsWith('#chat/'));
    await page.locator('#chat-message-input').fill('새로고침 합성 채팅');
    await page.locator('#chat-message-input').press('Enter');
    await page.locator('.chat-bubble-user').getByText('새로고침 합성 채팅').waitFor();
    await page.reload();
    await page.getByRole('heading', { name: '청약이와 집 찾기' }).waitFor();
    await page.locator('.chat-bubble-user').getByText('새로고침 합성 채팅').waitFor();

    await page.goto(origin + '/#lookup/number');
    await page.reload();
    await page.locator('#lookup-query').waitFor();
    assert.equal(await page.locator('[data-lookup-mode="number"]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an open home tab reads the changed account profile and ignores a previous recommendation response', { timeout: 30000 }, async () => {
  const oldId = 'be000000-0000-4000-8000-000000000011';
  const newId = 'be000000-0000-4000-8000-000000000012';
  const first = { ...CONFIGURED_PROFILE, selectedProfile: { id: oldId, name: '합성 첫 프로필' } };
  const second = { ...CONFIGURED_PROFILE, revision: first.revision + 1, selectedProfile: { id: newId, name: '합성 둘째 프로필' } };
  const context = await browser.newContext();
  let releasePrevious;
  try {
    await attachAuthAdapter(context, OWNER_A, { profile: first });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const reader = await context.newPage();
    reader.setDefaultTimeout(7000);
    let count = 0;
    let previousStarted;
    const started = new Promise(resolve => { previousStarted = resolve; });
    const defer = new Promise(resolve => { releasePrevious = resolve; });
    await reader.route('**/api/v1/notices/recommendations', async route => {
      const n = ++count;
      const data = await (await route.fetch()).json();
      data.notices[0].title = n === 1 ? '합성 이전 추천' : '합성 최신 추천';
      if (n === 1) {
        previousStarted();
        await defer;
      }
      await route.fulfill({ json: data }).catch(() => {});
    });
    await reader.goto(origin + '/#home');
    await started;
    await reader.locator('.home-profile-context').getByText(first.selectedProfile.name).waitFor();
    const source = await context.newPage();
    await source.goto(origin + '/#notices');
    const publish = payload => source.evaluate(stamp => {
      const channel = new BroadcastChannel('homecierge-profile');
      channel.postMessage(stamp);
      channel.close();
    }, payload);
    const before = await reader.evaluate(() => window.__profileReads);
    await publish({ owner: OWNER_B.id, profileId: newId, revision: second.revision });
    await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await reader.evaluate(() => window.__profileReads), before);
    await reader.evaluate(profile => window.__setSyntheticProfile(profile), second);
    await publish({ owner: OWNER_A.id, profileId: newId, revision: second.revision });
    await reader.locator('.home-profile-context').getByText(second.selectedProfile.name).waitFor();
    await reader.getByRole('article', { name: '합성 최신 추천' }).waitFor();
    releasePrevious();
    await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(count, 2);
    assert.equal(await reader.getByRole('article', { name: '합성 이전 추천' }).count(), 0);
  } finally {
    releasePrevious?.();
    await context.close();
  }
});

// 합성 자료로 전체 대화(#chat/{id})의 2.5초 폴링 중 한글 IME 연속 음절 조합 보호를 검증한다.
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`full chat preserves Korean IME continuous syllable composition during 2.5s polling at ${width}x${height}`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    let chatId = null;
    let watchNextDetail = false;
    let resolveSettledPoll;
    const settledPollDone = new Promise((resolve) => { resolveSettledPoll = resolve; });
    try {
      await attachAuthAdapter(context, OWNER_A);
      await context.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (watchNextDetail && chatId && req.method() === 'GET' && url.pathname === '/api/v1/chats/' + chatId) {
          watchNextDetail = false;
          const response = await route.fetch();
          await route.fulfill({ response });
          resolveSettledPoll();
          return;
        }
        return route.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));

      await page.goto(origin + '/#home');
      const homeInput = page.locator('#chat-home-input');
      await homeInput.fill(RECOMMEND_QUERY);
      await homeInput.press('Enter');
      await page.waitForFunction(() => location.hash.startsWith('#chat/'));
      chatId = await page.evaluate(() => location.hash.slice('#chat/'.length));
      await page.getByText('청약이가 응답을 준비하고 있어요.').waitFor();

      const input = page.locator('#chat-message-input');
      await input.focus();
      await input.evaluate((el) => {
        window.__chatInputNode = el;
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '성' }));
        el.value = '성';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        // 조합 중 isComposing 플래그가 없는 Enter도 composing 상태로 차단한다.
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      assert.equal(await input.inputValue(), '성');

      // 2.5초 폴링이 answered 추천 응답을 수신해도 IME 조합 중에는 입력 DOM 노드를 교체하지 않는다.
      watchNextDetail = true;
      store.settleRecommendations(chatId);
      await settledPollDone;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => document.querySelector('#chat-message-input') === window.__chatInputNode), true);
      assert.equal(await page.evaluate(() => document.activeElement === window.__chatInputNode), true);
      assert.equal(await page.locator('.chat-recommendations').count(), 0);

      // 연속 음절: 첫 음절 compositionend 직후 같은 틱에 다음 음절 compositionstart가 와도 렌더가 유실되지 않고 재유예된다.
      await input.evaluate((el) => {
        el.value = '성동';
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '성' }));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '구' }));
      });
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 25)));
      assert.equal(await page.evaluate(() => document.querySelector('#chat-message-input') === window.__chatInputNode), true);
      assert.equal(await page.locator('.chat-recommendations').count(), 0);

      // 두 번째 음절 조합 종료 후 유예됐던 추천 응답이 정상 반영되고 초안·포커스가 유지된다.
      await input.evaluate((el) => {
        el.value = '성동구';
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '구' }));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.getByRole('region', { name: '추천 청약' }).getByRole('article', { name: '합성 가람 아파트' }).waitFor();
      assert.equal(await input.inputValue(), '성동구');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'chat-message-input');
      assert.equal(await page.locator('.hc-conversation-head button').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
