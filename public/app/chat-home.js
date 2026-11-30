import * as api from './client.js';
import { esc, icon, badge, runLabels, errorText, won, houseTypeArea } from './display.js';
import { mascot } from './mascot.js';
import { recommendationId, recommendationsMarkup, selectedRecommendationModel } from './home-recommendations.js';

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
  if (!latestAnalysis) return badge('zero', 'message-square', '탐색 중');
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

function summarizeProfile(profile) {
  if (!profile) return null;
  const c = profile.conditions ?? {};
  const parts = [];
  if (Array.isArray(c.region_codes) && c.region_codes.length) parts.push(`희망 지역 ${c.region_codes.length}곳`);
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
  if (c.move_in_start_month && c.move_in_end_month) {
    parts.push(`입주 ${c.move_in_start_month}–${c.move_in_end_month}`);
  }
  if (typeof profile.destination === 'string' && profile.destination) {
    parts.push(`목적지 ${profile.destination}`);
  }
  const pending = (profile.proposals ?? []).filter((p) => p.status === 'pending').length;
  return {
    revision: Number.isSafeInteger(profile.revision) ? profile.revision : 0,
    summary: parts.length ? parts.join(' · ') : '승인된 탐색 조건이 아직 없습니다.',
    pending,
  };
}

function pdfGuideMarkup(open, signedIn) {
  if (!open) return '';
  return `<div class="chat-info-banner" id="pdf-supplement-guide" role="region" aria-label="PDF 보완 안내">
    <div class="chat-info-head">
      <strong>${icon('file-text')}공고 PDF 보완 안내</strong>
      <button type="button" class="quiet-icon" data-chat-home="close-pdf" aria-label="PDF 안내 닫기">${icon('x')}</button>
    </div>
    <p>공고를 먼저 고른 뒤 분석 화면에서 PDF로 보완할 수 있습니다. 같은 이름의 공고는 공고일·공고번호·주택관리번호로 회차를 구분해 선택한 뒤 진행해 주세요.</p>
    <div class="chat-info-actions">
      ${
        signedIn
          ? `<a class="action secondary compact" href="#lookup/name">${icon('building-2')}공고명으로 찾기</a>
             <a class="action secondary compact" href="#analyses">${icon('folder-open')}내 분석 열기</a>`
          : `<button type="button" class="action primary compact" data-action="auth">${icon('log-in')}로그인하고 공고 찾기</button>`
      }
    </div>
  </div>`;
}

// 예시 질문 카드: 조건 예시는 입력창에 채우기만 하고(자동 전송하지 않는다), 공고명·공고번호 찾기는 기존 찾기 화면을 연다.
const CONDITION_EXAMPLE = '광진구나 성동구에서 7억 이하, 59㎡형 정도로 찾아줘';

function promptCardsMarkup(pdfOpen, signedIn) {
  return `<section class="home-prompts" aria-labelledby="home-prompts-heading">
    <h2 id="home-prompts-heading" class="home-section-label">이렇게 대화를 시작해 보세요</h2>
    <div class="chat-start-grid">
      <button type="button" class="chat-start-card" data-home-prompt="conditions">
        <span class="chat-start-icon">${icon('search')}</span>
        <strong>내 조건에 맞는 청약을 찾고 싶어요</strong>
        <span>지역·예산·희망 평형을 말하면 확인한 뒤 검색해요.</span>
        <small class="chat-start-go">입력창에 예시 채우기</small>
      </button>
      <button type="button" class="chat-start-card" data-chat-home="start-name">
        <span class="chat-start-icon">${icon('building-2')}</span>
        <strong>눈여겨본 공고를 이름으로 찾을래요</strong>
        <span>같은 이름의 공고가 여러 건이면 공고일·공고번호·유형으로 회차를 구분해 고릅니다.</span>
        <small class="chat-start-go">공고명으로 찾기 ${icon('arrow-up-right')}</small>
      </button>
      <button type="button" class="chat-start-card" data-chat-home="start-number">
        <span class="chat-start-icon">${icon('database')}</span>
        <strong>공고번호로 바로 찾을래요</strong>
        <span>청약홈 공고번호(최대 10자리 숫자)로 공유 색인에서 바로 찾습니다.</span>
        <small class="chat-start-go">공고번호로 찾기 ${icon('arrow-up-right')}</small>
      </button>
    </div>
    <button type="button" class="text-button home-pdf-toggle${pdfOpen ? ' active' : ''}" data-chat-home="start-pdf" aria-expanded="${pdfOpen}" aria-controls="pdf-supplement-guide">${icon('file-text')}PDF로 보완</button>
    ${pdfGuideMarkup(pdfOpen, signedIn)}
  </section>`;
}

// 시안 v1.0 홈의 3단계 흐름 줄.
function flowMarkup() {
  return `<ol class="home-flow" aria-label="홈시어지 검토 흐름">
    <li><b>01</b>질문을 조건으로</li>
    <li><b>02</b>조건에 맞는 공고로</li>
    <li><b>03</b>근거 있는 검토로</li>
  </ol>`;
}

// 시안 v1.0 홈 머리: 안내 칩 → 캐릭터 → 두 줄 제목(둘째 줄 그라데이션) → 짧은 설명 → 큰 입력창.
function heroMarkup({ composer, after = '' }) {
  return `<section class="home-hero" aria-labelledby="page-heading">
    <span class="home-chip"><i aria-hidden="true"></i>대화로 찾는 나의 첫 집</span>
    <div class="home-visual" aria-hidden="true">
      <span class="home-halo"></span><span class="home-ring"></span>
      ${mascot('welcome', { size: 128, className: 'home-mascot' })}
      <span class="orbit-label orbit-one">${icon('search')}청약 공고</span>
      <span class="orbit-label orbit-two">${icon('chart-line')}가격 근거</span>
      <span class="orbit-label orbit-three">${icon('wallet')}자금 계획</span>
    </div>
    <h1 id="page-heading">조건을 이야기하면, <span class="gradient-text">맞는 공고를 근거와 함께 찾아요.</span></h1>
    <p class="home-lead">청약 공고부터 가격, 자금, 출퇴근까지 한곳에서 살펴봐요. 확인한 값은 출처와 함께, 확인하지 못한 값은 이유와 함께 보여 드려요.</p>
    ${composer}
    ${after}
  </section>`;
}

function guestView(s) {
  const composer = `<form id="chat-home-form" class="chat-composer-card home-composer" novalidate>
      <label class="sr-only" for="chat-home-input">공고명 또는 공고번호 입력</label>
      <textarea id="chat-home-input" name="message" rows="2" placeholder="로그인 후 공고명·10자리 공고번호 또는 지역·예산 조건을 입력하세요." autocomplete="off">${esc(s.composerText)}</textarea>
      <div class="chat-composer-foot">
        <span class="small muted">로그인한 뒤 공고명·공고번호 찾기와 채팅 저장을 시작합니다.</span>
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

    ${promptCardsMarkup(s.pdfNoticeOpen, false)}
    ${flowMarkup()}

    <div class="chat-auth-notice" role="note">
      <div>
        <strong>${icon('shield-check')}로그인 후 탐색과 채팅을 시작합니다</strong>
        <p>비로그인 상태에서는 공고 찾기·채팅 저장·분석을 실행하지 않습니다. 로그인하면 여러 채팅과 분석 결과를 다른 기기에서도 이어서 볼 수 있습니다.</p>
      </div>
      <button type="button" class="action primary compact" data-action="auth">로그인하기</button>
    </div>

    <section class="chat-home-section" aria-labelledby="guest-chat-heading">
      <div class="section-top">
        <div>
          <div class="chat-eyebrow">${badge('closed', 'layers', '합성 자료')}<span>로그인 전 예시 화면</span></div>
          <h2 id="guest-chat-heading">예시 채팅</h2>
        </div>
        <a class="text-button" href="#notices">오늘의 청약 보기 ${icon('arrow-right')}</a>
      </div>
      <div class="chat-list-grid">
        <a class="chat-list-card synthetic" href="#sample/saved">
          <div class="chat-card-top">
            <strong>합성 가람 아파트 · 084.0000A</strong>
            ${badge('closed', 'layers', '합성 자료')}
          </div>
          <p class="chat-card-preview">합성 자료로 구성한 비교 결과 예시입니다. 실제 공고 탐색과 채팅 저장은 로그인 후 이용하세요.</p>
          <div class="chat-card-meta">
            <span>예시 분석 1건</span>
            <span>비교 결과 예시 보기</span>
          </div>
        </a>
      </div>
    </section>

    <section class="home-links" aria-label="다른 탐색 진입점">
      <a class="panel home-link" href="#notices">${icon('calendar-days')}<strong>오늘의 청약</strong><span>오늘 접수 중·예정인 공고 일정을 카드와 달력으로 확인합니다.</span>${icon('arrow-right')}</a>
    </section>
  </div>`;
}

// 같은 단지의 여러 분석을 평형·주택형으로 구분한다. 예: ' · 59㎡형 · 059.9314B'.
function latestAreaLine(analysis) {
  const houseType = typeof analysis?.houseType === 'string' ? analysis.houseType.trim() : '';
  if (!houseType) return '';
  const area = houseTypeArea(houseType, { areaClass: analysis.areaClass });
  return area.areaClass !== null ? ` · ${area.areaClass}㎡형 · ${houseType}` : ` · ${houseType}`;
}

function recentChatsMarkup(s) {
  if (s.loading && !s.chats.length) {
    return `<div class="empty-state">${mascot('searching', { size: 60, className: 'state-mascot' })}<h3>최근 채팅을 불러오는 중입니다.</h3></div>`;
  }
  if (s.error && !s.chats.length) {
    return `<div class="empty-state">${mascot('retry', { size: 60, className: 'state-mascot' })}<h3>채팅 목록을 불러오지 못했습니다.</h3><p>${esc(errorText(s.error))}</p><button type="button" class="action secondary" data-chat-home="reload">다시 조회</button></div>`;
  }
  if (!s.chats.length) {
    return `<div class="empty-state">${mascot('empty', { size: 60, className: 'state-mascot' })}<h3>아직 저장된 채팅이 없습니다.</h3><p>새 채팅을 만들거나 위 입력창에 공고명·공고번호를 입력해 시작해 보세요.</p><div class="chat-empty-actions"><button type="button" class="action primary" data-chat-home="new-chat">${icon('message-square')}새 채팅 만들기</button><a class="action secondary" href="#notices">${icon('calendar-days')}오늘의 청약</a></div></div>`;
  }
  return `${s.error ? `<div class="scope-note">${icon('triangle-alert')}<span>일부 목록을 갱신하지 못했습니다. ${esc(errorText(s.error))} <button type="button" class="text-button" data-chat-home="reload">다시 조회</button></span></div>` : ''}
    <div class="chat-list-grid" role="list">
      ${s.chats
        .map((chat) => {
          const analysisText = chat.analysisCount > 0 ? `연결된 분석 ${chat.analysisCount}건` : '연결된 분석 없음';
          const detailLine = chat.latestAnalysis
            ? `최근 분석: ${chat.latestAnalysis.title}${latestAreaLine(chat.latestAnalysis)}`
            : chat.lastMessagePreview || '대화를 이어서 공고를 찾을 수 있습니다.';
          return `<a class="chat-list-card" role="listitem" href="#chat/${esc(chat.chatId)}">
            <div class="chat-card-top">
              <strong>${esc(chat.title)}</strong>
              ${statusPill(chat.latestAnalysis)}
            </div>
            <p class="chat-card-preview">${esc(detailLine)}</p>
            <div class="chat-card-meta">
              <span>${esc(analysisText)}</span>
              <time datetime="${esc(chat.lastActivityAt)}">${esc(formatActivity(chat.lastActivityAt))}</time>
            </div>
          </a>`;
        })
        .join('')}
    </div>
    ${
      s.nextCursor
        ? `<div class="more-notices"><button type="button" class="action secondary" data-chat-home="load-more" ${s.loadingMore ? 'disabled' : ''}>${s.loadingMore ? '불러오는 중' : '채팅 더 보기'}</button></div>`
        : ''
    }`;
}

function signedInView(s) {
  const profile = summarizeProfile(s.profile);
  const composer = `<form id="chat-home-form" class="chat-composer-card home-composer" novalidate>
      <label class="sr-only" for="chat-home-input">공고명, 공고번호 또는 탐색 조건 입력</label>
      <textarea id="chat-home-input" name="message" rows="2" maxlength="800" placeholder="예: ${esc(CONDITION_EXAMPLE)} · 공고명 · 10자리 공고번호" ${s.busy ? 'disabled' : ''}>${esc(s.composerText)}</textarea>
      <div class="chat-composer-foot">
        <span class="small muted">${profile ? `확인된 프로필 v${profile.revision}${profile.pending ? ` · 변경안 ${profile.pending}건 대기` : ''}` : '공고명·공고번호 또는 지역·예산 조건을 입력하면 새 채팅에서 확인 후 검색합니다.'}</span>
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

    ${recommendationsMarkup(s)}
    ${promptCardsMarkup(s.pdfNoticeOpen, true)}
    ${flowMarkup()}

    <section class="chat-home-section" aria-labelledby="recent-chats-heading">
      <div class="section-top">
        <h2 id="recent-chats-heading">최근 채팅${s.chats.length ? `<small>${s.chats.length}건</small>` : ''}</h2>
        <div class="inline">
          <button type="button" class="text-button" data-chat-home="reload" ${s.loading ? 'disabled' : ''}>${icon('refresh-cw')}새로고침</button>
          <a class="text-button" href="#analyses">전체 분석 보기 ${icon('arrow-right')}</a>
        </div>
      </div>
      ${recentChatsMarkup(s)}
    </section>

    <section class="home-links" aria-label="다른 탐색 진입점">
      <a class="panel home-link" href="#notices">${icon('calendar-days')}<strong>오늘의 청약</strong><span>오늘 접수 중·예정인 공고 일정을 카드와 달력으로 확인합니다.</span>${icon('arrow-right')}</a>
    </section>

    <aside class="chat-profile-bar" aria-label="공유 프로필 요약">
      <div class="chat-profile-copy">
        <strong>${profile ? `확인된 프로필 v${profile.revision}` : '공유 프로필'}</strong>
        <span>${esc(profile ? profile.summary : '희망 지역·예산·출퇴근 목적지를 확인 후 저장할 수 있습니다.')}</span>
        ${profile?.pending ? badge('partial', 'clock-3', `변경안 ${profile.pending}건 대기`) : ''}
      </div>
      <a class="text-button" href="#profile">프로필 보기 ${icon('arrow-right')}</a>
    </aside>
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
    recommendations: null,
    recommendationsLoading: false,
    recommendationsError: null,
    recommendationModels: new Map(),
    recommendationStarting: null,
    recommendationStartError: '',
    composerText: '',
    busy: false,
    submitError: '',
    pdfNoticeOpen: false,
    guestNotice: '',
    pendingCreateKey: null,
    pendingQuickCreateKey: null,
    pendingQuickMessageKey: null,
  };
}

export function createChatHome({ root, render, announce, user, navigate, openAuth, onOpenChat,
  onStartRecommendation, readProfile = api.readSharedProfile }) {
  let s = initialState();
  let generation = 0;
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
    profileController = new AbortController();
    try {
      const data = await readProfile(profileController.signal);
      if (token !== generation || user()?.id !== ownerId) return;
      s.profile = data;
      render();
      const conditions = data.conditions;
      if (conditions.region_codes?.length && typeof conditions.sale_price_budget_max_won === 'string') {
        void loadRecommendations();
      }
    } catch {
      // 프로필 요약 조회 실패가 채팅 홈 사용을 막지 않는다.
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
    const { noticeSource, houseManageNo, noticeNo, edition } = notice;
    const { modelNo } = selectedRecommendationModel(notice, s.recommendationModels);
    const token = generation;
    s.busy = true;
    s.recommendationStarting = id;
    s.recommendationStartError = '';
    render();
    try {
      await onStartRecommendation({ kind: 'notice', noticeSource, houseManageNo, noticeNo, edition, modelNo });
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
      s.submitError = '공고명 또는 공고번호를 입력해 주세요.';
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
      announce('새 채팅에서 공고 찾기를 실행했습니다.');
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

  root.addEventListener('click', (event) => {
    const start = event.target.closest('[data-recommendation-start]');
    if (start) {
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
    if (action === 'new-chat') {
      void handleNewChat();
    } else if (action === 'reload') {
      void loadChats();
    } else if (action === 'load-more') {
      void loadChats({ append: true });
    } else if (action === 'reload-recommendations') {
      void loadRecommendations();
    } else if (action === 'start-pdf') {
      s.pdfNoticeOpen = !s.pdfNoticeOpen;
      render();
    } else if (action === 'close-pdf') {
      s.pdfNoticeOpen = false;
      render();
    } else if (action === 'start-name' || action === 'start-number') {
      if (!user()) {
        s.guestNotice = '공고 찾기는 로그인한 뒤 이용할 수 있습니다.';
        render();
        openAuth();
        return;
      }
      navigate(action === 'start-number' ? '#lookup/number' : '#lookup/name');
    }
  });

  root.addEventListener('change', (event) => {
    const id = event.target.dataset.recommendationModel;
    if (!id) return;
    const modelNo = event.target.value;
    if (recommendationFor(id)?.models.some(model => model.modelNo === modelNo)) {
      s.recommendationModels.set(id, modelNo);
      s.recommendationStartError = '';
      render();
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'chat-home-input') {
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
    if (event.target.id !== 'chat-home-form') return;
    event.preventDefault();
    void handleQuickSubmit();
  });

  return {
    enter,
    reset,
    refresh() {
      if (user()) void loadChats();
    },
    view() {
      return user() ? signedInView(s) : guestView(s);
    },
  };
}
