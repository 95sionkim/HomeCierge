import * as api from './client.js';
import { esc, icon, badge, runLabels, errorText, won, houseTypeArea } from './display.js';
import { mascot } from './mascot.js';
import { recommendationId, recommendationInput, recommendationsMarkup } from './home-recommendations.js';

const kstStamp = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const analysisStatusLabels = {
  draft: '초안',
  input_ready: '분석 완료',
  queued: '분석 대기',
  running: '분석 중',
  retry_wait: '다시 시도 대기',
  partial: '부분 결과',
  completed: '분석 완료',
  finished: '분석 완료',
  failed: '분석 실패',
  cancelled: '분석 취소',
};

function formatActivity(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? kstStamp.format(ms) : '시각 확인 중';
}

function statusPill(latestAnalysis) {
  if (!latestAnalysis) return badge('zero', 'message-square', '대화');
  const raw = latestAnalysis.latestRunStatus || latestAnalysis.status;
  const label = runLabels[raw] ?? analysisStatusLabels[raw] ?? '상태 확인 필요';
  const style = {
    finished: 'verified',
    completed: 'verified',
    input_ready: 'verified',
    failed: 'failed',
    cancelled: 'zero',
    running: 'upcoming',
    queued: 'upcoming',
    retry_wait: 'partial',
    partial: 'partial',
    draft: 'unknown',
  }[raw] ?? 'unknown';
  const symbol = {
    finished: 'circle-check',
    completed: 'circle-check',
    input_ready: 'circle-check',
    failed: 'triangle-alert',
    cancelled: 'circle-minus',
    running: 'loader-circle',
    queued: 'clock-3',
    retry_wait: 'clock-3',
    partial: 'chart-pie',
    draft: 'circle-help',
  }[raw] ?? 'circle-help';
  return badge(style, symbol, label);
}

function summarizeProfile(profile, names = new Map()) {
  if (!profile) return null;
  const c = profile.conditions ?? {};
  const parts = [];
  if (Array.isArray(c.region_codes) && c.region_codes.length) {
    const labels = c.region_codes.map(code => names.get(code));
    parts.push(labels.every(Boolean) ? labels.join(' · ') : `희망 지역 ${c.region_codes.length}곳`);
  }
  const budget = c.sale_price_budget_max_won ?? c.budget_max_won;
  if (typeof budget === 'string' && /^(?:0|[1-9]\d*)$/.test(budget)) {
    const label = budget.length <= 20 ? won(budget) : `${budget}원`;
    parts.push(`${c.sale_price_budget_max_won ? '분양가 예산' : '예산 상한'} ${label}`);
  }
  // Q-53: 희망 면적은 주거전용면적 평형(㎡형)이다. 이전 기준(공급면적) 저장값은 적용하지 않음을 함께 알린다.
  const areaClass = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 999;
  if (areaClass(c.exclusive_area_class_min) && areaClass(c.exclusive_area_class_max)) {
    parts.push(c.exclusive_area_class_min === c.exclusive_area_class_max
      ? `희망 평형 ${c.exclusive_area_class_min}㎡형`
      : `희망 평형 ${c.exclusive_area_class_min}㎡형–${c.exclusive_area_class_max}㎡형`);
  }
  if (c.supply_area_min_m2 || c.supply_area_max_m2) {
    parts.push('이전 기준(공급면적) 희망 면적은 적용하지 않음 · 다시 입력 필요');
  }
  const pending = (profile.proposals ?? []).filter((p) => p.status === 'pending').length;
  return {
    revision: Number.isSafeInteger(profile.revision) ? profile.revision : 0,
    name: profile.selectedProfile?.name || '나의 청약 프로필',
    parts,
    pending,
  };
}

const CONDITION_EXAMPLE = '광진구나 성동구에서 7억 이하, 59㎡형 정도로 찾아줘';

function otherWaysMarkup() {
  return `<section class="home-other-section" aria-labelledby="home-other-title">
    <div class="home-block-heading"><h2 id="home-other-title">다른 방법으로 찾기</h2>
      <button class="home-text-link" type="button" data-home-prompt="conditions">예시 질문 넣기</button></div>
    <div class="home-entry-grid"><button type="button" class="home-entry" data-chat-home="open-lookup">${icon('building-2')}<span><strong>공고명·번호로 찾기</strong><small>이미 알고 있는 공고가 있다면</small></span>${icon('chevron-right')}</button></div>
  </section>`;
}

function lookupForm(s) {
  const number = s.lookupMode === 'number';
  return `<div class="home-lookup"><div role="group" aria-label="공고 찾기 방식">
    <button type="button" data-chat-home="lookup-name" aria-pressed="${!number}">공고명</button>
    <button type="button" data-chat-home="lookup-number" aria-pressed="${number}">공고번호</button></div>
    <form id="home-lookup-form"><label for="home-lookup-input">${number ? '공고번호' : '공고명'}</label>
      <input id="home-lookup-input" name="query" required autocomplete="off" placeholder="${number ? '최대 10자리 숫자' : '공고명 또는 단지명'}" ${number ? 'inputmode="numeric" maxlength="10" pattern="[0-9]{1,10}"' : 'maxlength="120"'} value="${esc(s.lookupText)}">
      <button type="submit" class="action primary compact">공고 찾기</button></form>
    <details id="pdf-supplement-guide"><summary>공고 PDF 보완 안내</summary><p>공고와 회차를 먼저 고른 뒤 분석 화면에서 PDF로 보완할 수 있어요. 같은 이름의 공고는 공고일·공고번호·유형을 확인해 주세요.</p></details></div>`;
}

function heroMarkup({ composer, after = '' }) {
  return `<section class="home-hero" aria-labelledby="page-heading">
    <div class="home-visual" aria-hidden="true">
      <span class="home-halo"></span><span class="home-ring"></span>
      ${mascot('welcome', { size: 128, className: 'home-mascot' })}
      <span class="orbit-label orbit-one">${icon('search')}청약 공고</span>
      <span class="orbit-label orbit-two">${icon('chart-line')}가격 비교</span>
      <span class="orbit-label orbit-three">${icon('wallet')}자금 계획</span>
    </div>
    <h1 id="page-heading">나에게 맞는 청약, <span class="gradient-text">청약이와 찾아요.</span></h1>
    <p class="home-lead">지역·예산부터 가격·자금·출퇴근까지, 차근차근 알아볼 수 있어요.</p>
    ${composer}
    ${after}
  </section>`;
}

function guestView(s) {
  const composer = `<form id="chat-home-form" class="chat-composer-card home-composer" novalidate>
      <label class="sr-only" for="chat-home-input">공고명 또는 공고번호 입력</label>
      <textarea id="chat-home-input" name="message" rows="2" placeholder="예: ${esc(CONDITION_EXAMPLE)}" autocomplete="off">${esc(s.composerText)}</textarea>
      <div class="chat-composer-foot">
        <span class="small muted">로그인하면 조건에 맞는 공고를 찾아 채팅에서 살펴볼 수 있어요.</span>
        <button type="submit" class="action primary compact">${icon('log-in')}로그인하고 시작</button>
      </div>
    </form>`;
  const after = `${s.guestNotice ? `<p class="chat-inline-feedback" role="status">${esc(s.guestNotice)}</p>` : ''}
    <div class="home-quick-actions">
      <button type="button" class="action secondary compact" data-action="auth">${icon('log-in')}로그인</button>
      <a class="action secondary compact" href="#notices">${icon('calendar-days')}오늘의 청약</a>
    </div>`;
  return `<div class="chat-home-wrap aurora-home">
    ${heroMarkup({ composer, after })}

    <div class="home-redesign">
      <section><div class="home-block-heading"><h2>이어서 살펴보기</h2></div>
        <div class="home-small-empty"><p>로그인하면 이전 대화를 이어갈 수 있어요.</p><button type="button" data-action="auth">로그인</button></div></section>
      <section><div class="home-block-heading"><h2>내 조건에 맞는 공고</h2></div>
        <div class="home-profile-invite"><div>${icon('user-round')}로그인하면 저장한 조건으로 공고를 살펴볼 수 있어요.</div></div></section>
      ${otherWaysMarkup()}
    </div>
    ${homeListDialog(s)}
  </div>`;
}

// 같은 단지의 여러 분석을 평형·주택형으로 구분한다. 예: ' · 59㎡형 · 059.9314B'.
function latestAreaLine(analysis) {
  const houseType = typeof analysis?.houseType === 'string' ? analysis.houseType.trim() : '';
  if (!houseType) return '';
  const area = houseTypeArea(houseType, { areaClass: analysis.areaClass });
  return area.areaClass !== null ? ` · ${area.areaClass}㎡형 · ${houseType}` : ` · ${houseType}`;
}

function recentChatsMarkup(s, all = false) {
  if (s.loading && !s.chats.length) return '<div class="home-small-empty" role="status">최근 대화를 불러오고 있어요.</div>';
  if (s.error && !s.chats.length) return `<div class="home-feed-state" role="status"><strong>최근 대화를 불러오지 못했어요.</strong><p>${esc(errorText(s.error))}</p><button type="button" data-chat-home="reload">다시 불러오기</button></div>`;
  if (!s.chats.length) return '<div class="home-small-empty"><p>아직 저장된 대화가 없어요. 첫 질문을 입력해 보세요.</p></div>';
  const items = all ? s.chats : s.chats.slice(0, 3);
  return `${s.error ? `<p class="plan-error" role="alert">${esc(errorText(s.error))} <button type="button" class="text-button" data-chat-home="reload">다시 조회</button></p>` : ''}
    <ul class="home-resume-list">${items.map(chat => {
      const analysis = chat.latestAnalysis;
      const runId = analysis?.latestRunId || analysis?.runId;
      const href = '#chat/' + esc(chat.chatId);
      const subtitle = analysis ? analysis.title + latestAreaLine(analysis) : chat.lastMessagePreview || formatActivity(chat.lastActivityAt);
      return `<li><div><a class="home-chat-title" href="${href}">${esc(chat.title)}</a><p>${esc(subtitle)}</p></div>
        <span class="home-chat-status">${statusPill(analysis)}</span><div class="home-chat-actions">${all ? `<button type="button" data-chat-home="rename" data-chat-id="${esc(chat.chatId)}" aria-label="${esc(chat.title)} 제목 수정">${icon('pencil')}</button>` : ''}${analysis?.analysisId && runId ? `<a href="#run/${esc(analysis.analysisId)}/${esc(runId)}">분석 보기</a>` : ''}
        <a href="${href}" aria-label="${esc(chat.title)} 대화 열기">${icon('chevron-right')}</a></div></li>`;
    }).join('')}</ul>
    ${all && s.nextCursor ? `<button class="action secondary" type="button" data-chat-home="load-more" ${s.loadingMore ? 'disabled' : ''}>${s.loadingMore ? '불러오는 중' : '채팅 더 보기'}</button>` : ''}`;
}

function profileStrip(profile) {
  if (!profile?.parts.length) return `<div class="home-profile-invite"><div>${icon('user-round')}지역과 분양가 예산을 저장하면 다음에도 이어서 찾을 수 있어요.</div><a class="home-text-link" href="#profile">프로필 설정</a></div>`;
  return `<div class="home-profile-context"><div><strong>${esc(profile.name)}</strong><ul>${profile.parts.map(part => `<li>${esc(part)}</li>`).join('')}</ul>
    ${profile.pending ? badge('partial', 'clock-3', '변경 제안 ' + profile.pending + '건') : ''}</div><a class="home-text-link" href="#profile">프로필 보기 ${icon('chevron-right')}</a></div>`;
}

function homeListDialog(s) {
  if (!s.openList) return '';
  const chats = s.openList === 'chats';
  return `<dialog id="home-list-dialog" aria-labelledby="home-list-title"><div class="dialog-wrap">
    <div class="dialog-head"><h2 id="home-list-title">${chats ? '전체 대화' : s.openList === 'lookup' ? '공고명·번호로 찾기' : '내 조건에 맞는 공고'}</h2><button class="quiet-icon" type="button" data-chat-home="close-list" aria-label="닫기">${icon('x')}</button></div>
    ${chats && s.rename ? `<form id="home-rename-chat" class="home-rename-chat">
      <label for="chat-title-input">대화 제목</label><input id="chat-title-input" required maxlength="200" name="title" value="${esc(s.rename.draft)}" ${s.rename.busy ? 'readonly' : ''}>
      ${s.rename.error ? `<p role="alert">${esc(s.rename.error)}</p>` : ''}
      <div><button type="button" class="action secondary compact" data-chat-home="cancel-rename"${s.rename.busy ? ' disabled' : ''}>취소</button>
      <button type="submit" class="action primary compact"${s.rename.busy ? ' disabled' : ''}>저장</button></div></form>` : ''}
    ${chats ? recentChatsMarkup(s, true) : s.openList === 'lookup' ? lookupForm(s) : recommendationsMarkup(s, '', true)}
  </div></dialog>`;
}

function signedInView(s) {
  const profile = summarizeProfile(s.profile, s.regionNames);
  const composer = `<form id="chat-home-form" class="chat-composer-card home-composer" novalidate>
      <label class="sr-only" for="chat-home-input">공고명, 공고번호 또는 탐색 조건 입력</label>
      <textarea id="chat-home-input" name="message" rows="2" maxlength="800" placeholder="예: ${esc(CONDITION_EXAMPLE)}" ${s.busy ? 'disabled' : ''}>${esc(s.composerText)}</textarea>
      <div class="chat-composer-foot">
        <span class="small muted">희망 지역, 분양가 예산 또는 공고명·공고번호를 입력해 보세요.</span>
        <button type="submit" class="action primary compact" ${s.busy ? 'disabled' : ''}>${icon('send')}${s.busy ? '시작 중' : '채팅 시작'}</button>
      </div>
    </form>`;
  const after = `${s.submitError ? `<p class="plan-error" role="alert">${esc(s.submitError)}</p>` : ''}
    <div class="home-quick-actions">
      <button type="button" class="action secondary compact" data-chat-home="new-chat" ${s.busy ? 'disabled' : ''}>${icon('message-square')}${s.busy ? '생성 중' : '새 채팅'}</button>
      <a class="action secondary compact" href="#notices">${icon('calendar-days')}오늘의 청약</a>
    </div>`;
  return `<div class="chat-home-wrap aurora-home">
    ${heroMarkup({ composer, after })}

    <div class="home-redesign">
      <section class="home-resume-section" aria-labelledby="recent-chats-heading"><div class="home-block-heading"><h2 id="recent-chats-heading">이어서 살펴보기</h2>
        ${s.chats.length ? `<button class="home-text-link" type="button" data-chat-home="all-chats">전체 대화 ${icon('chevron-right')}</button>` : ''}</div>
        ${recentChatsMarkup(s)}</section>
      ${recommendationsMarkup(s, s.profileError ? '<div class="home-feed-state" role="status"><strong>청약 프로필을 불러오지 못했어요.</strong><button data-chat-home="reload-profile" type="button">다시 불러오기</button></div>' : profileStrip(profile))}
      ${otherWaysMarkup()}
    </div>
    ${homeListDialog(s)}
  </div>`;
}

function initialState() {
  return {
    chats: [],
    nextCursor: null,
    loading: false,
    loadingMore: false,
    error: null,
    profile: null,
    regionNames: new Map(),
    profileError: false,
    recommendations: null,
    recommendationsLoading: false,
    recommendationsError: null,
    recommendationModels: new Map(),
    recommendationStarting: null,
    recommendationStartError: '',
    composerText: '',
    busy: false,
    submitError: '',
    lookupMode: 'name',
    lookupText: '',
    openList: null,
    rename: null,
    guestNotice: '',
    pendingCreateKey: null,
    pendingQuickCreateKey: null,
    pendingQuickMessageKey: null,
  };
}

export function createChatHome({ root, render, announce, user, navigate, openAuth, onOpenChat,
  onStartRecommendation, onOpenLookup, readProfile = api.readSharedProfile }) {
  let s = initialState();
  let generation = 0;
  let profileAttempt = null;
  let listController = null;
  let profileController = null;
  let recommendationController = null;

  function abortRequests() {
    listController?.abort();
    listController = null;
    profileController?.abort();
    profileController = null;
    recommendationController?.abort();
    recommendationController = null;
  }

  function reset() {
    ++generation;
    abortRequests();
    profileAttempt = null;
    s = initialState();
  }

  async function loadChats({ append = false } = {}) {
    const owner = user();
    if (!owner) return;
    if (append && (!s.nextCursor || s.loadingMore)) return;
    const token = generation;
    const ownerId = owner.id;
    if (!append) {
      listController?.abort();
      listController = new AbortController();
      s.loading = true;
      s.error = null;
    } else {
      s.loadingMore = true;
      s.error = null;
    }
    const signal = listController?.signal;
    render();
    try {
      const data = await api.listChats({ before: append ? s.nextCursor : null, limit: 20 }, signal);
      if (token !== generation || user()?.id !== ownerId) return;
      if (append) {
        const seen = new Set(s.chats.map((c) => c.chatId));
        for (const item of data.chats) if (!seen.has(item.chatId)) s.chats.push(item);
      } else {
        s.chats = data.chats;
      }
      s.nextCursor = data.nextCursor;
    } catch (error) {
      if (error?.name === 'AbortError' || token !== generation || user()?.id !== ownerId) return;
      s.error = error;
    } finally {
      if (token === generation && user()?.id === ownerId) {
        s.loading = false;
        s.loadingMore = false;
        render();
      }
    }
  }

  async function loadProfileSummary() {
    const owner = user();
    if (!owner) return;
    const token = generation;
    const ownerId = owner.id;
    profileController?.abort();
    const controller = new AbortController();
    profileController = controller;
    s.profileError = false;
    try {
      const data = await readProfile(controller.signal);
      if (token !== generation || user()?.id !== ownerId) return;
      if (profileController !== controller) return;
      s.profile = data;
      render();
      const conditions = data.conditions;
      if (conditions.region_codes?.length && typeof conditions.sale_price_budget_max_won === 'string') {
        void loadRecommendations();
        const regions = await api.listProfileRegions(controller.signal).catch(() => []);
        if (token !== generation || user()?.id !== ownerId || profileController !== controller) return;
        s.regionNames = new Map(regions.map(region => [region.code, region.name]));
        render();
      }
    } catch {
      if (token === generation && user()?.id === ownerId && profileController === controller) {
        s.profileError = true;
        render();
      }
    }
  }

  async function loadRecommendations() {
    const ownerId = user()?.id;
    if (!ownerId) return;
    const token = generation;
    recommendationController?.abort();
    const controller = new AbortController();
    recommendationController = controller;
    s.recommendationsLoading = true;
    s.recommendationsError = null;
    render();
    const current = () => token === generation && user()?.id === ownerId && recommendationController === controller;
    try {
      const data = await api.listHomeRecommendations(controller.signal);
      if (current()) {
        if (data?.contractVersion !== 'home-recommendations/v1'
            || !['ready', 'partial', 'profile_incomplete'].includes(data.status) || !Array.isArray(data.notices)) {
          throw new Error('invalid_recommendations_response');
        }
        s.recommendations = data;
      }
    } catch (error) {
      if (current() && error?.name !== 'AbortError') {
        s.recommendations = null;
        s.recommendationsError = error;
      }
    } finally {
      if (current()) {
        s.recommendationsLoading = false;
        render();
      }
    }
  }

  function recommendationFor(id) {
    return s.recommendations?.notices.find(item => recommendationId(item) === id);
  }

  async function startRecommendation(id) {
    const ownerId = user()?.id;
    if (!ownerId || s.busy) return;
    const notice = recommendationFor(id);
    if (!notice) return;
    const token = generation;
    s.busy = true;
    s.recommendationStarting = id;
    s.recommendationStartError = '';
    render();
    try {
      await onStartRecommendation(recommendationInput(notice, s.recommendationModels));
    } catch (error) {
      if (token === generation && user()?.id === ownerId) s.recommendationStartError = errorText(error);
    } finally {
      if (token === generation && user()?.id === ownerId) {
        s.busy = false;
        s.recommendationStarting = null;
        render();
      }
    }
  }

  function refreshProfile() {
    if (!user()) return;
    profileController?.abort();
    recommendationController?.abort();
    recommendationController = null;
    s.profile = null;
    s.recommendations = null;
    s.recommendationsLoading = false;
    s.recommendationsError = null;
    s.recommendationModels.clear();
    s.regionNames.clear();
    render();
    void loadProfileSummary();
  }

  function enter() {
    s.submitError = '';
    s.guestNotice = '';
    if (!user()) {
      render();
      return;
    }
    void loadChats();
    void loadProfileSummary();
  }

  async function handleNewChat() {
    const owner = user();
    if (!owner) {
      s.guestNotice = '새 채팅을 만들려면 먼저 로그인해 주세요.';
      render();
      openAuth();
      return;
    }
    if (s.busy) return;
    const token = generation;
    const ownerId = owner.id;
    s.busy = true;
    s.submitError = '';
    s.pendingCreateKey ??= crypto.randomUUID();
    render();
    try {
      const created = await api.createChat({ requestId: s.pendingCreateKey, title: '새 채팅' });
      if (token !== generation || user()?.id !== ownerId) return;
      s.pendingCreateKey = null;
      s.busy = false;
      announce('새 채팅을 만들었습니다.');
      onOpenChat(created.chat.chatId, null);
      navigate('#chat/' + created.chat.chatId);
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.busy = false;
      if (error?.code !== 'backend_unavailable') s.pendingCreateKey = null;
      s.submitError = errorText(error);
      render();
    }
  }

  async function handleQuickSubmit() {
    const owner = user();
    if (!owner) {
      s.guestNotice = '비로그인 상태에서는 공고 찾기와 채팅을 실행하지 않습니다. 로그인해 주세요.';
      render();
      openAuth();
      return;
    }
    const text = s.composerText.trim();
    if (!text) {
      s.submitError = '희망 지역과 분양가 예산 또는 공고명·공고번호를 입력해 주세요.';
      render();
      return;
    }
    if (Array.from(text).length > 800) {
      s.submitError = '메시지는 800자 이내로 입력해 주세요.';
      render();
      return;
    }
    if (s.busy) return;
    const token = generation;
    const ownerId = owner.id;
    s.busy = true;
    s.submitError = '';
    s.pendingQuickCreateKey ??= crypto.randomUUID();
    s.pendingQuickMessageKey ??= crypto.randomUUID();
    render();
    try {
      const initialTitle = Array.from(text.replace(/\s+/gu, ' ')).slice(0, 60).join('');
      const created = await api.createChat({ requestId: s.pendingQuickCreateKey, title: initialTitle || '새 채팅' });
      if (token !== generation || user()?.id !== ownerId) return;
      const reply = await api.sendChatMessage(created.chat.chatId, {
        requestId: s.pendingQuickMessageKey,
        message: text,
        mode: 'auto',
      });
      if (token !== generation || user()?.id !== ownerId) return;
      s.pendingQuickCreateKey = null;
      s.pendingQuickMessageKey = null;
      s.composerText = '';
      s.busy = false;
      announce('새 채팅에 메시지를 보냈습니다.');
      onOpenChat(created.chat.chatId, { lookup: reply.lookup ?? null, lookupError: reply.lookupError ?? null });
      navigate('#chat/' + created.chat.chatId);
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.busy = false;
      if (error?.code !== 'backend_unavailable') {
        s.pendingQuickCreateKey = null;
        s.pendingQuickMessageKey = null;
      }
      s.submitError = errorText(error);
      render();
    }
  }

  async function startProfileSearch(profile, text) {
    const ownerId = user()?.id;
    const profileId = profile?.selectedProfile?.id;
    const revision = profile?.revision;
    if (!ownerId || !profileId || !Number.isSafeInteger(revision)) throw new Error('선택한 청약 프로필을 다시 불러와 주세요.');
    const message = text?.trim() || `‘${profile.selectedProfile.name || '나의 청약'}’ 프로필로 청약 공고를 찾아줘`;
    if (profileAttempt?.busy) return;
    if (profileAttempt?.profileId !== profileId || profileAttempt?.revision !== revision || profileAttempt?.message !== message) {
      profileAttempt = { profileId, revision, message, createKey: crypto.randomUUID(), sendKey: crypto.randomUUID(), chatId: null, busy: false };
    }
    const attempt = profileAttempt;
    const current = () => attempt === profileAttempt && user()?.id === ownerId;
    attempt.busy = true;
    try {
      if (!attempt.chatId) {
        const result = await api.createChat({ requestId: attempt.createKey, title: (profile.selectedProfile.name || '청약 프로필') + ' 공고 탐색' });
        if (!current()) return;
        attempt.chatId = result.chat.chatId;
      }
      const reply = await api.sendChatMessage(attempt.chatId, { requestId: attempt.sendKey, message, mode: 'auto', profileId, profileRevision: revision });
      if (!current()) return;
      onOpenChat(attempt.chatId, { lookup: reply.lookup ?? null, lookupError: reply.lookupError ?? null });
      profileAttempt = null;
      navigate('#chat/' + attempt.chatId);
    } catch (error) {
      if (!current()) return;
      if (error.status === 409 || error.code === 'profile_changed' || error.code === 'chat_profile_changed') await readProfile();
      throw error;
    } finally {
      attempt.busy = false;
    }
  }

  async function saveChatTitle() {
    const edit = s.rename;
    const ownerId = user()?.id;
    if (!edit || !ownerId || edit.busy) return;
    const title = edit.draft.trim();
    if (!title || Array.from(title).length > 200) {
      edit.error = '대화 제목을 1~200자로 입력해 주세요.';
      render();
      return;
    }
    edit.busy = true;
    edit.error = '';
    render();
    try {
      const { chat } = await api.renameChat(edit.chatId, title);
      if (s.rename !== edit || user()?.id !== ownerId) return;
      const row = s.chats.find(item => item.chatId === edit.chatId);
      if (row) Object.assign(row, { title: chat.title, updatedAt: chat.updatedAt, lastActivityAt: chat.lastActivityAt });
      s.rename = null;
      announce('대화 제목을 변경했습니다.');
      render();
      queueMicrotask(() => root.querySelector(`[data-chat-home="rename"][data-chat-id="${edit.chatId}"]`)?.focus());
    } catch (error) {
      if (s.rename !== edit || user()?.id !== ownerId) return;
      edit.busy = false;
      edit.error = errorText(error);
      render();
    }
  }

  function closeList() {
    const opener = { chats: 'all-chats', lookup: 'open-lookup', notices: 'all-notices' }[s.openList];
    s.openList = null;
    s.rename = null;
    render();
    root.querySelector(`[data-chat-home="${opener}"]`)?.focus();
  }

  root.addEventListener('cancel', event => {
    if (event.target.id !== 'home-list-dialog') return;
    event.preventDefault();
    closeList();
  }, true);

  root.addEventListener('click', (event) => {
    const start = event.target.closest('[data-recommendation-start]');
    if (start && !start.dataset.recommendationReply) {
      void startRecommendation(start.dataset.recommendationStart);
      return;
    }
    const prompt = event.target.closest('[data-home-prompt]');
    if (prompt && root.contains(prompt)) {
      if (s.busy) return;
      s.composerText = CONDITION_EXAMPLE;
      s.pendingQuickCreateKey = null;
      s.pendingQuickMessageKey = null;
      s.submitError = '';
      render();
      const input = document.getElementById('chat-home-input');
      if (input && !input.disabled) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
        input.scrollIntoView?.({ block: 'center', behavior: 'instant' });
      }
      announce('입력창에 조건 예시를 채웠습니다. 내용을 고친 뒤 보내세요.');
      return;
    }
    const control = event.target.closest('[data-chat-home]');
    if (!control) return;
    const action = control.dataset.chatHome;
    if (['all-chats', 'all-notices'].includes(action)) {
      s.openList = action === 'all-chats' ? 'chats' : 'notices';
      render();
    } else if (action === 'rename' && !s.rename?.busy) {
      const chat = s.chats.find(item => item.chatId === control.dataset.chatId);
      if (!chat) return;
      s.rename = { chatId: chat.chatId, draft: chat.title, busy: false, error: '' };
      render();
      queueMicrotask(() => root.querySelector('#chat-title-input')?.select());
    } else if (action === 'cancel-rename' && !s.rename?.busy) {
      const id = s.rename?.chatId;
      s.rename = null;
      render();
      queueMicrotask(() => root.querySelector(`[data-chat-home="rename"][data-chat-id="${id}"]`)?.focus());
    } else if (action === 'close-list') {
      closeList();
    } else if (action === 'open-lookup') {
      s.openList = 'lookup';
      s.lookupMode = 'name';
      s.lookupText = '';
      render();
      queueMicrotask(() => root.querySelector('#home-lookup-input')?.focus());
    } else if (action === 'lookup-name' || action === 'lookup-number') {
      s.lookupMode = action === 'lookup-number' ? 'number' : 'name';
      s.lookupText = '';
      render();
      queueMicrotask(() => root.querySelector('#home-lookup-input')?.focus());
    } else if (action === 'new-chat') {
      void handleNewChat();
    } else if (action === 'reload') {
      void loadChats();
    } else if (action === 'load-more') {
      void loadChats({ append: true });
    } else if (action === 'reload-profile') {
      void loadProfileSummary();
    } else if (action === 'reload-recommendations') {
      void loadRecommendations();

    }
  });

  root.addEventListener('change', (event) => {
    const id = event.target.dataset.recommendationModel;
    if (!id || event.target.dataset.recommendationReply) return;
    const modelNo = event.target.value;
    if (recommendationFor(id)?.models.some(model => model.modelNo === modelNo)) {
      s.recommendationModels.set(id, modelNo);
      s.recommendationStartError = '';
      render();
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'home-lookup-input') {
      s.lookupText = event.target.value;
    } else if (event.target.id === 'chat-title-input' && s.rename) {
      s.rename.draft = event.target.value;
    } else if (event.target.id === 'chat-home-input') {
      s.composerText = event.target.value;
      s.pendingQuickCreateKey = null;
      s.pendingQuickMessageKey = null;
      if (s.submitError) {
        s.submitError = '';
      }
    }
  });

  root.addEventListener('keydown', (event) => {
    if (event.target.id !== 'chat-home-input') return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void handleQuickSubmit();
    }
  });

  root.addEventListener('submit', (event) => {
    if (event.target.id === 'home-lookup-form') {
      event.preventDefault();
      const query = s.lookupText.trim();
      if (!query) return;
      if (user()) onOpenLookup(s.lookupMode, query);
      else {
        closeList();
        openAuth();
      }
    } else if (event.target.id === 'home-rename-chat') {
      event.preventDefault();
      void saveChatTitle();
    } else if (event.target.id === 'chat-home-form') {
      event.preventDefault();
      void handleQuickSubmit();
    }
  });

  return {
    enter,
    reset,
    startProfileSearch,
    refreshProfile,
    refresh() {
      if (user()) void loadChats();
    },
    view() {
      if (s.openList) queueMicrotask(() => {
        const dialog = root.querySelector('#home-list-dialog');
        if (dialog && !dialog.open) dialog.showModal();
      });
      return user() ? signedInView(s) : guestView(s);
    },
  };
}
