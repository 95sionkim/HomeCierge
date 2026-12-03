import { trackRunJourney } from './run-journey.js';
import * as api from './client.js';
import { esc, icon, dateText, todayKst, errorText, isoDate, houseTypeArea, regionChip } from './display.js';
import { directoryMatchCount, directoryPanels, directoryView, homeView, emptyState } from './directory-view.js';
import { analysisConditionBar, comparisonEvidenceItems, comparisonView, runView, sampleHeld } from './result-view.js';
import { complexInfoEvidenceItems } from './complex-info.js';
import { marketView, tradeNames } from './trade-comparison.js';
import { createComplexDetailSheet } from './complex-detail.js';
import { createEvidenceViewerSheet } from './evidence-viewer.js';
import { frame, authDialog, noticeDialog, sourceDialog, accountDialog } from './dialogs.js';
import { createSearchPage } from './search-page.js';
import { createFundingPage } from './funding-page.js';
import { createCommutePage } from './commute-page.js';
import { createReferencePage } from './reference-page.js';
import { createConversationPanel } from './conversation-panel.js';
import { createConditionEditor } from './condition-editor.js';
import { createProfilePage } from './profile-page.js';
import { isSharedProfileConfigured } from './profile-settings.js';
import { createProfileReview } from './profile-review.js';
import { createReportPage } from './report-page.js';
import { createPrivacyPage } from './privacy-page.js';
import { createUploadSupplementPanel } from './upload-supplement.js';
import { createChatHome } from './chat-home.js';
import { createChatView } from './chat-view.js';
import { reportExample } from '/vendor/planning-example.js';
import { mascot } from './mascot.js';
import { reviewSections, selectionSummary } from './analysis-guide.js';
import { hasMarketHolds } from './comparison-values.js';

const root = document.querySelector('#app');
const dialog = document.querySelector('#workspace-dialog');
const evidenceSheet = document.querySelector('#evidence-sheet');
const announcement = document.querySelector('#announcement');
const state = {
  session: null,
  directory: null,
  analyses: [],
  historyError: null,
  dirError: null,
  run: null,
  comparison: null,
  evidenceDetail: null,
  runError: null,
  sample: null,
  sampleError: null,
  filter: 'all',
  query: '',
  view: 'cards',
  visible: 12,
  month: null,
  day: null,
  includeClosed: false,
  directoryLoading: true,
  historyLoading: false,
  authPending: true,
  suspended: false,
  sessionProblem: null,
  tradeKind: 'sale',
  cachedConditions: null,
  conditionLookup: null,
  railExpanded: true,
  runRegionChip: '',
};
let epoch = 0,
  dirVersion = 0,
  historyVersion = 0,
  routeVersion = 0,
  restoreVersion = 0,
  pollTimer,
  runReadController;
let dialogNotice = null,
  dialogChatId = null,
  pendingChatLookup = null,
  pendingStandaloneLookup = null,
  sendingStart = false,
  sessionSubscription;
let demoDirectory, demoComparison, demoEvidenceBundle;
let directoryController = null;
function analysisRegionChip() {
  const selection = state.run?.selection;
  return selection?.regionName || selection?.addressRegion || ['notice', 'upload_supplement'].includes(state.run?.input?.kind)
    ? regionChip(selection)
    : '';
}
let evidenceController = null,
  evidenceCacheKey = null,
  evidencePending = null;
let analysisKey, originRun = null;
let pendingTabAnchor = null,
  pinnedTabScroll = null;
let marketRefresh = null;
let profileDraft = null;
let reviewFromProfile = null;
let signedOutReceipt = null;
// 사이드바 '새 대화': 채팅 홈으로 이동한 뒤 입력창에 초점을 둔다(빈 채팅을 미리 만들지 않는다).
let pendingComposerFocus = false;
let profileCheck = null, profileConfigured = null, profilePromptShownFor = null, profileStamp = null;
const profileChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('homecierge-profile') : null;

async function startRecommendedAnalysis(input, chatId = null) {
  const account = epoch, version = routeVersion;
  const ownerId = state.session?.id;
  const route = readRoute();
  if (!ownerId || state.suspended || state.sessionProblem ||
    (chatId ? route.key !== 'chat' || route.chatId !== chatId : route.key !== 'home')) return;
  const result = await api.startNoticeAnalysis(input, { chatId, ownerId });
  if (account !== epoch) return;
  void loadHistory();
  if (version === routeVersion) {
    navigate('#run/' + result.analysisId + '/' + result.runId);
    announce('분석을 접수했습니다.');
  }
}

function marketRefreshSource(route) {
  const { run, comparison, session } = state;
  if (!session || state.suspended || state.sessionProblem || state.runError || route.key !== 'run' ||
      route.section !== 'comparison' || run?.status !== 'finished' || run.input?.kind !== 'notice' ||
      run.analysisId !== route.analysisId || run.runId !== route.runId ||
      comparison?.dataOrigin !== 'collected' || !comparison.conditions?.tradeKinds?.includes('sale') ||
      !hasMarketHolds(comparison)) return null;
  // 다른 실행의 승인 조건을 최신 실행으로 덮지 않도록 현재 목록의 최신 원본 실행에서만 연다.
  return state.analyses.some(a => a.analysisId === run.analysisId && a.runId === run.runId) ? run : null;
}

function resetMarketRefresh() {
  marketRefresh?.controller?.abort();
  marketRefresh = null;
}

async function refreshMarketTrades() {
  const run = marketRefreshSource(readRoute());
  if (!run || marketRefresh?.controller) return;
  const ownerId = state.session.id;
  const hash = location.hash;
  const controller = new AbortController();
  const valid = () => marketRefresh?.controller === controller && !controller.signal.aborted &&
    state.session?.id === ownerId && location.hash === hash;
  marketRefresh = { controller, error: null };
  render();
  try {
    const result = await api.refreshMarketTrades(run, { ownerId, signal: controller.signal });
    if (!valid()) return;
    originRun = { analysisId: result.analysisId, fromRunId: run.runId, toRunId: result.runId, marketRefresh: true };
    void loadHistory();
    navigate('#run/' + result.analysisId + '/' + result.runId);
    announce('주변 매매 재조회를 접수했습니다.');
  } catch (error) {
    if (!valid()) return;
    marketRefresh = { controller: null, error };
    render();
    if (document.activeElement === document.body) defaultFocus('[data-action="refresh-market-trades"]');
  }
}

const searchPage = createSearchPage({ root, render, user: () => state.session, selectNotice: selectSearchNotice,
  onProfileRead: recordProfile });
const chatHome = createChatHome({
  root,
  render,
  announce,
  user: () => state.session,
  navigate,
  readProfile: readWorkspaceProfile,
  onOpenLookup(mode, query) {
    if (!state.session || state.suspended || state.sessionProblem) return;
    pendingStandaloneLookup = { owner: state.session.id, chatId: null, query, lookup: null };
    navigate('#lookup/' + mode);
  },
  onStartRecommendation: startRecommendedAnalysis,
  openAuth() {
    openDialog(authDialog(), '#auth-email');
  },
  onOpenChat(chatId, initialLookup) {
    pendingChatLookup = initialLookup ? { owner: state.session?.id ?? null, chatId, ...initialLookup } : null;
  },
});
const chatView = createChatView({
  root,
  render,
  announce,
  user: () => state.session,
  navigate,
  onStartRecommendation: startRecommendedAnalysis,
  openAuth() {
    openDialog(authDialog(), '#auth-email');
  },
  openNoticeModels(notice, chatId) {
    dialogNotice = notice;
    dialogChatId = chatId;
    openDialog(noticeDialog(notice, !state.session));
    const activeGroup = dialog.querySelector('.model-class-group:not([hidden])');
    const radio = (activeGroup ?? dialog).querySelector('input[name=model]:not(:disabled)');
    if (radio) {
      radio.checked = true;
      radio.dispatchEvent(new Event('change', { bubbles: true }));
    }
  },
  onOpenChat(chatId, initialLookup) {
    pendingChatLookup = initialLookup ? { owner: state.session?.id ?? null, chatId, ...initialLookup } : null;
  },
  onOpenLookup({ chatId, mode, query, lookup = null, lookupReceivedAt = null }) {
    const route = readRoute();
    if (!state.session || state.suspended || state.sessionProblem || route.key !== 'chat' || route.chatId !== chatId) return;
    const lookupMode = mode === 'name' || mode === 'number' ? mode : 'auto';
    const age = Number.isFinite(lookupReceivedAt) ? Date.now() - lookupReceivedAt : Infinity;
    const observedLookup = age >= 0 && age < 60_000 && lookup?.asOf === todayKst() &&
      lookup.contractVersion === 'notice-lookup/v1' && lookup.query?.raw === query &&
      lookup.query.mode === lookupMode ? lookup : null;
    pendingStandaloneLookup = { owner: state.session.id, chatId, query, lookup: observedLookup };
    navigate(lookupMode === 'auto' ? '#lookup' : '#lookup/' + lookupMode);
  },
  onReviewProfileChange(proposal) {
    if (!state.session || state.suspended || state.sessionProblem || !proposal?.changeId) return;
    profileReview.show({ id: proposal.changeId, analysisId: null, runId: null });
  },
  onChatsChanged() {},
});
const profilePage = createProfilePage({ root, render, announce, user: () => state.session, onProfileChanged: profile => recordProfile(profile, true),
  onStartSearch: (profile, text) => chatHome.startProfileSearch(profile, text) });
const reportPage = createReportPage({ root, render, announce, user: () => state.session, navigate });
const privacyPage = createPrivacyPage({
  root, render, announce, user: () => state.session,
  onDeleted() {
    resetPrivate(true);
    render();
    if (state.session) void loadHistory();
  },
  async onAccountRequested(receipt) {
    const owner = state.session?.id;
    signedOutReceipt = receipt;
    try {
      await api.signOut();
    } catch {
      announce('삭제가 접수됐습니다. 접수번호로 처리 상태를 확인하세요.');
    } finally {
      if (state.session?.id === owner) setUser(null, true);
    }
  },
});
const profileReview = createProfileReview({
  dialog, openDialog, announce,
  editProfile(draft) {
    if (!state.session || !draft) return;
    profileDraft = { ...draft, owner: state.session.id };
    closeDialog();
    navigate('#profile');
  },
  onDecided(proposal, profile) {
    recordProfile(profile, true);
    if (readRoute().key === 'chat') chatView.refresh();
  },
});
const fundingPage = createFundingPage({ root, render });
const referencePage = createReferencePage({ root, render });
const commutePage = createCommutePage({ root, render });
const conversationPanel = createConversationPanel({
  root,
  announce,
  onOpenReport() {
    const route = readRoute();
    if (!['run', 'sample'].includes(route.key)) return;
    if (route.section === 'report') announce('보고서 탭을 보고 있습니다.');
    else navigate(analysisBase(route) + '/report');
  },
  onSharedProfile({ message, analysisId, runId }) {
    const route = readRoute();
    if (!state.session || state.suspended || state.sessionProblem || route.key !== 'run' ||
        analysisId !== route.analysisId || runId !== route.runId) return;
    profileReview.begin({ message, analysisId, runId });
  },
  onConditionBounds(nextBounds) {
    conditionEditor.syncBounds(nextBounds);
  },
  onApprovedRun({ analysisId, resultRunId, fromRunId }) {
    originRun = { analysisId, fromRunId, toRunId: resultRunId };
    void loadHistory();
    navigate('#run/' + analysisId + '/' + resultRunId);
    announce('승인한 조건으로 새 분석 실행으로 이동했습니다.');
  },
});
const uploadSupplementPanel = createUploadSupplementPanel({
  root,
  render,
  announce,
  user: () => state.session,
  onRunFinished({ analysisId, runId, fromRunId }) {
    originRun = { analysisId, fromRunId, toRunId: runId };
    void loadHistory();
    navigate('#run/' + analysisId + '/' + runId);
  },
});
async function loadEvidence(runContext) {
  if (!runContext || !state.session || state.suspended || state.sessionProblem) return null;
  const { analysisId, runId, account } = runContext;
  const key = `${analysisId}/${runId}/${account}`;
  if (state.evidenceDetail && evidenceCacheKey === key) return state.evidenceDetail;
  if (evidencePending && evidencePending.key === key) return evidencePending.promise;
  evidenceController?.abort();
  const controller = new AbortController();
  evidenceController = controller;
  const promise = (async () => {
    const data = await api.getComparisonEvidence(analysisId, runId, controller.signal);
    if (
      data?.contractVersion !== 'comparison-evidence-detail/v1' ||
      data.analysisId !== analysisId ||
      data.runId !== runId
    ) {
      throw Object.assign(new Error('invalid evidence'), { code: 'backend_unavailable' });
    }
    if (epoch !== account || analysisKey !== `${analysisId}/${runId}`) return null;
    state.evidenceDetail = data;
    evidenceCacheKey = key;
    return data;
  })().finally(() => {
    if (evidencePending?.promise === promise) evidencePending = null;
    if (evidenceController === controller) evidenceController = null;
  });
  evidencePending = { key, promise };
  return promise;
}
const complexDetailSheet = createComplexDetailSheet({
  sheet: evidenceSheet,
  announce,
  loadEvidence,
});
const evidenceViewerSheet = createEvidenceViewerSheet({
  sheet: evidenceSheet,
  announce,
  loadEvidence,
  downloadUpload: (analysisId, uploadId) => api.downloadAnalysisUpload(analysisId, uploadId),
});
function clearEvidenceState() {
  evidenceController?.abort();
  evidenceController = null;
  evidencePending = null;
  evidenceCacheKey = null;
  state.evidenceDetail = null;
  complexDetailSheet.reset();
  evidenceViewerSheet.reset();
}
const conditionEditor = createConditionEditor({
  dialog: document.querySelector('#condition-editor-dialog'),
  announce,
  onSubmit({ conditions, message }) {
    return conversationPanel.submitConditionEdit({ conditions, message });
  },
  onSubmitted: conversationPanel.focusConditionResult,
});
// 검토 탭 이름·순서는 analysis-guide.js가 정한다. 문서 제목은 각 화면의 제목을 그대로 쓴다.
const resultSections = reviewSections;
const referenceTitles = { news: '지역 뉴스', commute: '출퇴근 경로' };
const navs = [
  ['home', 'house', '채팅 홈'],
  ['notices', 'calendar-days', '오늘의 청약'],
  ['analyses', 'folder-open', '내 분석'],
  ['reports', 'file-text', '저장 보고서'],
  ['profile', 'user-round', '청약 프로필'],
];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const samplePresets = new Set(['saved', 'expanded', 'held']);
function readRoute() {
  const bits = location.hash.replace(/^#\/?/, '').split('/');
  // 저장된 채팅의 호실별 검색 결과 링크는 예전 주소에서 계속 열 수 있다.
  if (bits.length === 1 && bits[0] === 'search') return { key: 'search' };
  if (bits.length === 1 && bits[0] === 'privacy') return { key:'privacy' };
  if (bits[0] === 'chat' && bits.length === 2) {
    return uuid.test(bits[1])
      ? { key: 'chat', chatId: bits[1].toLowerCase() }
      : { key: 'chat', chatId: bits[1], invalid: true };
  }
  if (bits[0] === 'lookup' && (bits.length === 1 || (bits.length === 2 && ['name', 'number'].includes(bits[1])))) {
    return { key: 'lookup', mode: bits[1] ?? 'auto' };
  }
  let section = 'comparison', legacyLaw = false;
  const isPreset = bits[0] === 'sample' && samplePresets.has(bits[1]);
  const sectionAt = isPreset ? 2 : 3;
  if (['run', 'sample'].includes(bits[0]) && bits.length === sectionAt + 1 &&
      ['funding', 'law', 'news', 'commute', 'report'].includes(bits.at(-1))) {
    const requested = bits.pop();
    legacyLaw = requested === 'law';
    if (!legacyLaw) section = requested;
  }
  if (bits[0] === 'reports' && bits.length === 2 && uuid.test(bits[1])) return { key: 'reports', reportId: bits[1].toLowerCase() };
  if (bits[0] === 'run' && bits.length === 3 && uuid.test(bits[1]) && uuid.test(bits[2]))
    return { key: 'run', analysisId: bits[1].toLowerCase(), runId: bits[2].toLowerCase(), section, legacyLaw };
  if (isPreset && bits.length === 2) return { key: 'sample', saved: bits[1] === 'saved', preset: bits[1], section, legacyLaw };
  if (bits[0] === 'sample' && bits.length === 3) {
    try {
      return { key: 'sample', noticeNo: decodeURIComponent(bits[1]), modelNo: decodeURIComponent(bits[2]), section, legacyLaw };
    } catch {
      return { key: 'notices' };
    }
  }
  return { key: navs.some((n) => n[0] === bits[0]) ? bits[0] : 'home' };
}
function announce(message) {
  announcement.textContent = message;
}
function navigate(to) {
  if (location.hash === to) routeChanged();
  else location.hash = to;
}

function showProfilePrompt({ roomSearchNeedsSetup = false } = {}) {
  const owner = state.session?.id;
  const route = readRoute().key;
  if (!owner || profileConfigured !== false || profilePromptShownFor === owner ||
      state.authPending || state.suspended || state.sessionProblem || document.hidden ||
      ['profile', 'privacy'].includes(route) || (route === 'search' && !roomSearchNeedsSetup) ||
      document.querySelector('dialog[open]')) return;
  profilePromptShownFor = owner;
  openDialog(`<div class="profile-invite">
    <button type="button" class="profile-invite-close" data-action="close" aria-label="프로필 안내 닫기">${icon('x')}</button>
    <p class="profile-invite-eyebrow">나에게 맞는 청약을 찾기 위해</p>
    <h2 id="dialog-title">나의 청약 프로필을 만들어 볼까요?</h2>
    <div class="profile-invite-visual" aria-hidden="true"><i class="profile-invite-halo"></i><i class="profile-invite-spark spark-a"></i><i class="profile-invite-spark spark-b"></i><img src="/app/brand/keypage/profile-invite.png" alt=""></div>
    <p class="profile-invite-description">희망 지역과 분양가 예산을 알려주시면 나에게 맞는 청약을 함께 찾아드려요.</p>
    <div class="profile-invite-actions"><button class="profile-invite-primary" type="button" data-action="open-profile">나의 청약 프로필 만들기 ${icon('arrow-right')}</button><button type="button" class="profile-invite-later" data-action="close">나중에</button></div></div>`,
    '[data-action="open-profile"]');
}

function recordProfile(profile, publish = false) {
  if (!state.session || state.suspended || profile?.contractVersion !== 'shared-profile/v1') return;
  const owner = state.session.id;
  const profileId = profile.selectedProfile?.id ?? null;
  const revision = profile.revision;
  if (Number.isSafeInteger(revision)) {
    const stamp = { owner, profileId, revision };
    const changed = !profileStamp || profileStamp.revision !== revision || profileStamp.profileId !== profileId;
    profileStamp = stamp;
    if (changed && publish) profileChannel?.postMessage(stamp);
  }
  profileConfigured = isSharedProfileConfigured(profile);
  if (profileConfigured) profilePromptShownFor = null;
  // 저장된 호실별 검색을 다시 열면 그 화면의 기존 예산을 사용할 수 있다.
  const c = profile.conditions;
  showProfilePrompt({ roomSearchNeedsSetup: !c?.region_codes?.length || typeof c.budget_max_won !== 'string' });
}

async function readWorkspaceProfile() {
  if (profileCheck) return profileCheck.promise;
  const account = epoch;
  const controller = new AbortController();
  const promise = api.readSharedProfile(controller.signal).then(profile => {
    if (account === epoch && profileCheck?.controller === controller) recordProfile(profile);
    return profile;
  }).finally(() => {
    if (profileCheck?.controller === controller) profileCheck = null;
  });
  profileCheck = { controller, promise };
  return promise;
}

function resetPrivate(keepPrivacy = false) {
  profileCheck?.controller.abort();
  profileCheck = null;
  profileConfigured = null;
  profileStamp = null;
  analysisKey = null;
  state.conditionLookup = null;
  state.cachedConditions = null;
  pendingTabAnchor = null;
  pinnedTabScroll = null;
  originRun = null;
  profileDraft = null;
  reviewFromProfile = null;
  pendingChatLookup = null;
  pendingStandaloneLookup = null;
  state.tradeKind = 'sale';
  chatHome.reset();
  chatView.reset();
  searchPage.reset();
  profilePage.reset();
  if (!keepPrivacy) privacyPage.reset();
  reportPage.reset();
  fundingPage.reset();
  referencePage.reset();
  commutePage.reset();
  conversationPanel.reset();
  uploadSupplementPanel.reset();
  conditionEditor.close();
  ++epoch;
  ++dirVersion;
  directoryController?.abort();
  directoryController = null;
  ++historyVersion;
  ++routeVersion;
  stopRunReads();
  resetMarketRefresh();
  Object.assign(state, {
    directory: null,
    analyses: [],
    dirError: null,
    historyError: null,
    run: null,
    comparison: null,
    runError: null,
    sample: null,
    sampleError: null,
    directoryLoading: false,
    historyLoading: false,
    month: null,
    day: null,
    query: '',
    filter: 'all',
    includeClosed: false,
    visible: 12,
  });
  clearEvidenceState();
  closeDialog();
}
function setUser(user, force = false) {
  if (
    !force &&
    !state.authPending &&
    !state.suspended &&
    !state.sessionProblem &&
    state.session?.id === user?.id
  )
    return;
  ++restoreVersion;
  const leaving = Boolean(state.session && state.session.id !== user?.id);
  if (!user || leaving) profilePromptShownFor = null;
  if (user) signedOutReceipt = null;
  resetPrivate();
  state.authPending = false;
  state.sessionProblem = null;
  state.suspended = false;
  state.session = user;
  const route = readRoute();
  if (leaving && route.key === 'chat')
    history.replaceState(null, '', '#home');
  else if ((leaving && (route.key === 'run' || (route.key === 'reports' && route.reportId))) || (user && route.key === 'sample'))
    history.replaceState(null, '', '#home');
  render();
  // 합성 검색에서 상세를 열 때 공고 예시를 재사용한다. 인증 공고 목록은 필요한 화면에서 읽는다.
  if (!user) void loadDirectory();
  if (user) void loadHistory();
  routeChanged();
}
async function restore(force = false) {
  const version = ++restoreVersion;
  try {
    const user = await api.getSession();
    if (version === restoreVersion) setUser(user, force);
  } catch (error) {
    if (version !== restoreVersion) return;
    if (state.session || state.suspended) {
      resetPrivate();
      state.authPending = false;
      state.suspended = false;
      state.sessionProblem = error;
      render();
    } else setUser(null, force);
  }
}
async function getFixture(type) {
  const url =
    type === 'directory' ? '/app/assets/directory-example.json' : '/app/assets/comparison-example.json';
  let data = type === 'directory' ? demoDirectory : demoComparison;
  if (!data) {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error('fixture unavailable');
    data = await response.json();
    if (
      data.dataOrigin !== 'synthetic' ||
      data.contractVersion !== (type === 'directory' ? 'notice-directory/v1' : 'comparison/v1')
    )
      throw new Error('invalid fixture');
    if (type === 'directory') demoDirectory = data;
    else demoComparison = data;
  }
  return data;
}
async function getEvidenceFixture() {
  if (!demoEvidenceBundle) {
    const response = await fetch('/app/assets/comparison-evidence-example.json', { credentials: 'omit' });
    if (!response.ok) throw new Error('evidence fixture unavailable');
    const data = await response.json();
    if (data?.dataOrigin !== 'synthetic' || data.contractVersion !== 'synthetic-evidence-examples/v1')
      throw new Error('invalid evidence fixture');
    demoEvidenceBundle = data;
  }
  return demoEvidenceBundle;
}
function validDirectory(d, origin) {
  if (
    d?.contractVersion !== 'notice-directory/v1' ||
    d.dataOrigin !== origin ||
    !isoDate(d.asOf) ||
    !Array.isArray(d.notices) ||
    !d.counts ||
    !d.page
  )
    throw new Error('invalid directory');
}
async function selectSearchNotice(notice, model) {
  const account = epoch, version = routeVersion;
  const feeds = values => values.filter(x => x === 'applyhome_apt' || x === 'applyhome_remainder');
  const source = feeds(notice.sourceIds);
  const fail = () => { throw Object.assign(new Error('selection'), { code: 'search_selection_changed' }); };
  if (source.length !== 1) fail();
  const match = n => n.noticeNo === notice.noticeNo && n.houseManageNo === notice.houseManageNo && n.edition === notice.edition;
  let entry;
  if (!state.session) entry = (await getFixture('directory')).notices.find(match);
  else {
    // 검색과 개별 목록은 별도 관측이므로 선택 시점의 최신 공식 모델을 다시 확인한다.
    let cursor = null, observation;
    const seen = new Set();
    do {
      const page = await api.listNotices({ includeClosed: true, limit: 50, cursor });
      if (epoch !== account || version !== routeVersion) return;
      validDirectory(page, 'collected');
      if (observation && observation !== page.observedAt) fail();
      observation = page.observedAt;
      entry = page.notices.find(match);
      cursor = page.page.nextCursor;
      if (cursor && seen.has(cursor)) fail();
      seen.add(cursor);
    } while (!entry && cursor);
  }
  if (epoch !== account || version !== routeVersion) return;
  const selected = entry?.models.find(m => m.modelNo === model.modelNo && m.houseType === model.houseType
    && m.analysisInput?.noticeSource === source[0] && !m.selectionBlockers?.length);
  if (!selected) fail();
  dialogNotice = { ...entry, models: [selected] };
  dialogChatId = null;
  openDialog(noticeDialog(dialogNotice, !state.session));
  const radio = dialog.querySelector('input[name=model]:not(:disabled)');
  if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', {bubbles:true})); }
}
function directoryNeedsAllPages() {
  const route = readRoute().key;
  return route === 'notices' &&
    (state.filter !== 'all' || state.query.trim() !== '' || state.day !== null || state.view === 'calendar');
}

function loadDirectoryMatches() {
  if (state.session && !state.directoryLoading && !state.dirError && state.directory?.page.nextCursor &&
      directoryNeedsAllPages()) void loadDirectory({ append: true });
}

async function loadDirectory({ append = false } = {}) {
  if (append && (state.directoryLoading || !state.directory?.page.nextCursor)) return;
  directoryController?.abort();
  const controller = new AbortController();
  directoryController = controller;
  const version = ++dirVersion,
    account = epoch;
  const valid = () => version === dirVersion && account === epoch;
  const real = Boolean(state.session);
  state.directoryLoading = true;
  state.dirError = null;
  render();
  let partial = null;
  try {
    if (!real) {
      partial = await getFixture('directory');
      validDirectory(partial, 'synthetic');
    } else {
      const query = { includeClosed: state.includeClosed, limit: 50 };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          partial = attempt === 0 && append ? { ...state.directory, notices: [...state.directory.notices] } : null;
          let cursor = partial?.page.nextCursor ?? null;
          const seen = new Set();
          if (cursor) seen.add(cursor);
          do {
            const d = await api.listNotices({ ...query, cursor }, controller.signal);
            if (!valid()) return;
            validDirectory(d, 'collected');
            if (!partial) {
              partial = { ...d, notices: [...d.notices] };
              if (d.page.nextCursor && directoryNeedsAllPages()) {
                state.directory = d;
                state.month ??= d.asOf.slice(0, 7);
                render();
              }
            } else if (
              partial.observedAt === d.observedAt &&
              partial.asOf === d.asOf &&
              partial.publicationScope === d.publicationScope &&
              partial.publicationWindow?.start === d.publicationWindow?.start &&
              partial.publicationWindow?.end === d.publicationWindow?.end &&
              d.page.offset === partial.notices.length
            ) {
              partial.notices.push(...d.notices);
              partial.page = d.page;
            } else throw Object.assign(new Error('changed'), { code: 'directory_page_changed' });
            cursor = d.page.nextCursor;
            if (cursor && seen.has(cursor)) throw new Error('duplicate cursor');
            if (cursor) seen.add(cursor);
          } while (cursor && directoryNeedsAllPages());
          break;
        } catch (error) {
          if (error.code === 'directory_page_changed' && attempt === 0) {
            state.directory = null;
            render();
            continue;
          }
          throw error;
        }
      }
    }
    if (!valid()) return;
    state.directory = partial;
    state.month ??= partial.asOf.slice(0, 7);
  } catch (error) {
    if (!valid()) return;
    const mustDiscard = [
      'authentication_required',
      'search_source_restricted',
      'notice_source_restricted',
      'notice_search_source_use_not_allowed',
      'directory_page_changed',
    ].includes(error?.code);
    state.directory = mustDiscard ? null : partial;
    if (mustDiscard && (error.code === 'authentication_required' || !dialog.querySelector('[data-profile-review-dialog]'))) closeDialog();
    state.dirError = error;
  } finally {
    if (valid()) {
      directoryController = null;
      state.directoryLoading = false;
      render();
    }
  }
}
async function loadHistory() {
  if (!state.session) return;
  const version = ++historyVersion,
    account = epoch;
  state.historyLoading = true;
  state.historyError = null;
  render();
  try {
    const data = await api.listAnalyses();
    if (version === historyVersion && account === epoch) state.analyses = data;
  } catch (error) {
    if (version === historyVersion && account === epoch) state.historyError = error;
  } finally {
    if (version === historyVersion && account === epoch) {
      state.historyLoading = false;
      render();
    }
  }
}
const accountHistoryStates = {
  draft: '초안',
  input_ready: '입력 완료',
  queued: '분석 대기',
  running: '분석 중',
  partial: '부분 결과',
  completed: '분석 완료',
  failed: '분석 실패',
  cancelled: '분석 취소',
};
function historyList(home = false) {
  if (!state.session)
    return `<a class="history-item" href="#sample/saved"><span class="history-icon">${icon('chart-no-axes-combined')}</span><span class="history-body"><strong>합성 가람 아파트</strong><small>비교 근거가 확인된 예시 · 공고 9900000042</small></span>${icon('chevron-right')}</a>`;
  if (state.historyError)
    return emptyState(
      'triangle-alert',
      '분석 목록을 불러오지 못했습니다.',
      errorText(state.historyError),
      '<button class="action secondary" data-action="reload-history">다시 조회</button>',
    );
  if (!state.analyses.length)
    return state.historyLoading
      ? emptyState('loader-circle', '내 분석을 불러오는 중입니다.')
      : emptyState(
          'folder-open',
          '아직 저장된 분석이 없습니다.',
          '공고에서 주택형을 선택하면 내 분석에 저장됩니다.',
          '<a class="action primary" href="#notices">공고 살펴보기</a>',
        );
  return `<div class="listing">${state.analyses
    .slice(0, home ? 3 : state.analyses.length)
    .map(
      (r) =>
        `<a class="history-item" href="#run/${esc(r.analysisId)}/${esc(r.runId)}"><span class="history-icon">${icon('file-text')}</span><span class="history-body"><strong>${esc(r.title ?? '청약 분석')}</strong>${historySubLine(r) ? `<small class="history-area">${esc(historySubLine(r))}</small>` : ''}<small>${esc(dateText(todayKst(r.updatedAt)))} · ${esc(accountHistoryStates[r.status] ?? '상태 확인 필요')}</small></span>${icon('chevron-right')}</a>`,
    )
    .join('')}</div>`;
}
// 같은 단지의 여러 분석을 평형·주택형 보조 줄로 구분한다. 예: '59㎡형 · 059.9314B'.
function historySubLine(r) {
  const houseType = typeof r?.houseType === 'string' ? r.houseType.trim() : '';
  if (!houseType) return r?.modelNo ? `모델 ${r.modelNo}` : '';
  const area = houseTypeArea(houseType, { areaClass: r.areaClass });
  return area.areaClass !== null ? `${area.areaClass}㎡형 · ${houseType}` : houseType;
}
function historyRail() {
  if (state.authPending || state.suspended || state.sessionProblem) return '';
  const links = state.session
    ? state.analyses
        .slice(0, 3)
        .map((r) => ({ title: r.title ?? '청약 분석', sub: historySubLine(r), href: `#run/${r.analysisId}/${r.runId}` }))
    : [{ title: '합성 가람 아파트', sub: '84㎡형 · 084.0000A', href: '#sample/saved' }];
  return `<section class="rail-history"><h2>${state.session ? '최근 분석' : '예시 분석'}</h2>${links.map((r) => `<a class="rail-history-link" href="${esc(r.href)}">${icon('file-text')}<span class="rail-history-text"><span>${esc(r.title)}</span>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span></a>`).join('') || '<p class="rail-empty">아직 분석이 없습니다.</p>'}</section>`;
}
function shell(body, route) {
  const analysis = ['run', 'sample'].includes(route.key);
  const withRailToggle = analysis || ['home', 'chat', 'profile'].includes(route.key);
  const active = analysis ? 'analyses' : ['chat', 'lookup'].includes(route.key) ? 'home' : route.key;
  const label = route.key === 'chat' ? '청약이와 집 찾기' : route.key === 'lookup' ? '공고 찾기' : active === 'privacy' ? '내 데이터 관리' : active === 'search' ? '호실별 검색' : navs.find((n) => n[0] === active)?.[2] ?? '채팅 홈';
  const nav = (mobile = false) =>
    navs
      .filter(([key]) => !mobile || !['profile', 'reports'].includes(key))
      .map(
        ([key, symbol, name]) =>
          `<a href="#${key}" title="${name}" class="${mobile ? '' : 'nav-item '}${active === key ? 'active' : ''}"${active === key ? ' aria-current="page"' : ''}>${icon(symbol)}<span>${name}</span></a>`,
      )
      .join('');
  const mode = state.session ? '내 워크스페이스' : state.authPending ? '세션 확인 중' : '예시 둘러보기';
  const accountAction = `data-action="${state.session ? 'account' : 'auth'}"${state.authPending ? ' disabled aria-label="세션 확인 중"' : ''}`;
  const railToggle = withRailToggle ? `<button type="button" class="rail-toggle" data-action="toggle-rail" aria-controls="main-rail-nav" aria-expanded="${state.railExpanded}" aria-label="${state.railExpanded ? '메뉴 접기' : '메뉴 펼치기'}" title="${state.railExpanded ? '메뉴 접기' : '메뉴 펼치기'}">${icon('panel-left')}</button>` : '';
  // 브랜드: 캐릭터(장식)와 '홈시어지 / HomeCierge'. 화면 낭독기는 링크 이름으로 읽는다.
  const brand = (cls, size = 36) => `<a class="${cls}" href="#home" aria-label="홈시어지 HomeCierge 홈">${mascot('welcome', { size })}<span class="brand-name"><span>홈시어지</span><small>HomeCierge</small></span></a>`;
  const newChat = `<a class="rail-new-chat" href="#home" data-new-conversation title="새 대화">${icon('plus')}<span>새 대화</span></a>`;
  return `<div class="shell${withRailToggle ? ' analysis-shell' + (state.railExpanded ? '' : ' rail-compact') : ''}"><aside class="rail">${railToggle}${brand('rail-brand')}${newChat}<nav class="rail-menu" id="main-rail-nav" aria-label="주 메뉴">${nav()}</nav>${historyRail()}<div class="rail-bottom"><button class="nav-item" data-action="source" type="button" aria-label="자료 근거" title="자료 근거">${icon('database')}<span>자료 근거</span></button><button type="button" class="account-control" title="${state.session ? '내 계정' : '로그인'}" ${accountAction}><span class="account-symbol">${icon('user-round')}</span><span>${state.session ? '내 계정' : '게스트'}<small>${esc(state.session?.email ?? '예시 둘러보기')}</small></span>${icon('chevron-right')}</button></div></aside>
    <div class="work"><header class="topbar"><div class="breadcrumb">${withRailToggle ? brand('compact-brand') : ''}<a href="#home" aria-label="홈">${icon('house')}</a>${icon('chevron-right')}<strong>${label}${route.key === 'run' || route.key === 'sample' ? ' · 분석 결과' : ''}</strong></div>${brand('mobile-wordmark')}<div class="top-tools"><span class="mode-pill">${icon(state.session ? 'shield-check' : 'layers')}${mode}</span><button type="button" class="action compact ${state.session ? 'secondary' : 'primary'}" ${accountAction}>${state.session ? icon('user-round') + '내 계정' : '로그인 ' + icon('arrow-right')}</button></div></header><main id="main-content" tabindex="-1" class="content">${body}</main></div>
    <nav aria-label="모바일 주 메뉴" class="mobile-nav">${nav(true)}<button ${accountAction}${active === 'profile' ? ' class="active"' : ''}>${icon('user-round')}계정</button></nav></div>`;
}
function focusedControl(node) {
  if (!node || !root.contains(node)) return null;
  const section = ['.rail', '.topbar', '.mobile-nav', 'main'].find((selector) => node.closest(selector));
  if (section && node.tagName === 'SUMMARY' && node.parentElement?.hasAttribute('data-preserve-disclosure')) {
    return `${section} details[data-preserve-disclosure="${CSS.escape(node.parentElement.getAttribute('data-preserve-disclosure'))}"] > summary`;
  }
  const attribute = [
    'id',
    'data-action',
    'data-notice',
    'data-filter',
    'data-view',
    'data-price-filter',
    'data-price-sort',
    'data-price-page',
    'data-price-expand',
    'data-fund-scenario',
    'data-trade-kind',
    'data-trade-evidence-toggle',
    'data-open-complex',
    'data-open-evidence',
    'data-date',
    'data-month',
    'data-lookup-mode',
    'data-chat-home',
    'data-chat-view',
    'data-chat-agent',
    'href',
  ].find((name) => node.hasAttribute(name));
  if (!section || !attribute) return null;
  const selector = `[${attribute}="${CSS.escape(node.getAttribute(attribute))}"]`;
  if (attribute === 'data-fund-scenario' && node.hasAttribute('data-fund-slot')) {
    return `${section} [data-fund-slot="${CSS.escape(node.getAttribute('data-fund-slot'))}"]${selector}`;
  }
  if (attribute === 'data-open-complex') {
    const panel = ['.market-panel', '.scope-panel'].find((candidate) => node.closest(candidate));
    if (panel) return `${section} ${panel} ${selector}`;
  }
  return `${section} ${selector}`;
}
// 한글 등 입력기 조합 중에 화면을 다시 그리면 입력칸이 새로 만들어져 조합이 끊긴다('월' → 'ㅇㅝㄹ').
// 조합 중인 입력칸이 있으면 다시 그리기를 미루고 조합이 끝난 뒤 한 번 그린다.
let composingEntry = null;
let renderDeferred = false;
function isTextEntry(target) {
  return target instanceof HTMLTextAreaElement
    || (target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'file'].includes(target.type));
}
root.addEventListener('compositionstart', event => {
  if (isTextEntry(event.target)) composingEntry = event.target;
});
root.addEventListener('compositionend', event => {
  if (event.target !== composingEntry) return;
  composingEntry = null;
  if (!renderDeferred) return;
  renderDeferred = false;
  // 조합 완료 직후의 input 처리기가 먼저 상태를 갱신하도록 다음 차례에 그린다.
  setTimeout(() => { if (!composingEntry) render(); }, 0);
});

let renderedConversation = null;
let renderedAnalysisViewKey = null;
function currentAnalysisViewKey(route, comparison) {
  if (state.authPending || state.suspended || state.sessionProblem) {
    return null;
  }
  if (route.key === 'run') {
    if (
      !state.session ||
      state.runError ||
      state.run?.status !== 'finished' ||
      state.run.analysisId !== route.analysisId ||
      state.run.runId !== route.runId ||
      (['comparison', 'funding'].includes(route.section) && !comparison)
    ) {
      return null;
    }
    return [
      'run',
      epoch,
      routeVersion,
      state.session.id,
      route.analysisId,
      route.runId,
      state.run.snapshotId ?? '',
      route.section,
    ].join(':');
  }
  if (route.key === 'sample') {
    if (state.session || state.sampleError || !comparison) return null;
    const sampleId = route.preset ?? `${route.noticeNo}/${route.modelNo}`;
    return ['sample', epoch, routeVersion, sampleId, route.section].join(':');
  }
  return null;
}
function conditionSummaryFrom(result) {
  if (!result || result.contractVersion !== 'comparison/v1') return null;
  const { target, conditions, regionDecision, appliedScope } = result;
  return { target, conditions, regionDecision, appliedScope };
}
function contextStickyTriggerY(ctx) {
  if (!ctx) return 0;
  const topOffset = parseFloat(getComputedStyle(ctx).top) || 0;
  const head = ctx.previousElementSibling;
  let normalDocTop;
  if (head) {
    const headBottomMargin = parseFloat(getComputedStyle(head).marginBottom) || 0;
    const ctxTopMargin = parseFloat(getComputedStyle(ctx).marginTop) || 0;
    const gap =
      headBottomMargin >= 0 && ctxTopMargin >= 0
        ? Math.max(headBottomMargin, ctxTopMargin)
        : headBottomMargin <= 0 && ctxTopMargin <= 0
          ? Math.min(headBottomMargin, ctxTopMargin)
          : headBottomMargin + ctxTopMargin;
    normalDocTop = head.getBoundingClientRect().bottom + window.scrollY + gap;
  } else {
    normalDocTop = ctx.getBoundingClientRect().top + window.scrollY;
  }
  return Math.max(0, normalDocTop - topOffset);
}
function captureTabAnchor(targetHash, focusTab = false) {
  const ctx = root.querySelector('.analysis-context');
  const tabBar = ctx?.querySelector('.analysis-tabs');
  if (!ctx || !tabBar) return null;
  const beforeTop = tabBar.getBoundingClientRect().top;
  const beforeScrollY = window.scrollY;
  const stickyTriggerY = contextStickyTriggerY(ctx);
  const wasSticky = beforeScrollY > stickyTriggerY + 0.5;
  const targetScrollY = wasSticky ? Math.ceil(stickyTriggerY) : beforeScrollY;
  const anchor = {
    hash: targetHash,
    beforeTop,
    beforeScrollY,
    stickyTriggerY,
    wasSticky,
    targetScrollY,
    focusTab,
  };
  pendingTabAnchor = anchor;
  return anchor;
}
function ensurePanelScrollFloor(panel, targetScrollY) {
  if (!panel) return;
  panel.style.minHeight = '';
  if (targetScrollY <= 0) return;
  const requiredDocHeight = Math.ceil(targetScrollY + window.innerHeight);
  if (document.documentElement.scrollHeight >= requiredDocHeight) return;
  const panelDocTop = panel.getBoundingClientRect().top + window.scrollY;
  const neededFromTop = Math.max(0, requiredDocHeight - panelDocTop);
  const shortfall = requiredDocHeight - document.documentElement.scrollHeight;
  const baseHeight = Math.max(panel.getBoundingClientRect().height + shortfall, neededFromTop);
  panel.style.minHeight = `${Math.ceil(baseHeight)}px`;
  const remaining = requiredDocHeight - document.documentElement.scrollHeight;
  if (remaining > 0) {
    panel.style.minHeight = `${Math.ceil(baseHeight + remaining)}px`;
  }
}
function renderWorkspace(html, conversation, analysisViewKey = null) {
  if (conversation && conversation === renderedConversation) {
    // 같은 실행에서는 브라우저가 대화의 스크롤과 입력 위치를 그대로 유지하도록 채팅을 마운트한 채 둔다.
    const next = document.createElement('template');
    next.innerHTML = html;
    // 같은 화면(동일 계정·라우트·실행·탭)의 표 조작과 펼침 상태만 이어받고 내용은 새 응답으로 그린다.
    if (analysisViewKey && analysisViewKey === renderedAnalysisViewKey) {
      const prices = next.content.querySelector('hc-notice-prices');
      if (prices) prices.initialView = root.querySelector('hc-notice-prices')?.getViewState?.() ?? null;
      const disclosures = new Map(
        Array.from(
          root.querySelectorAll('.analysis-results details[data-preserve-disclosure]'),
          node => [node.dataset.preserveDisclosure, node.open],
        ),
      );
      for (const node of next.content.querySelectorAll('.analysis-results details[data-preserve-disclosure]')) {
        const key = node.dataset.preserveDisclosure;
        if (disclosures.has(key)) node.open = disclosures.get(key);
      }
      const tradeDisclosures = new Set(
        Array.from(
          root.querySelectorAll('.analysis-results button[data-trade-evidence-toggle][data-preserve-disclosure]'),
          node => (node.getAttribute('aria-expanded') === 'true' ? node.dataset.preserveDisclosure : null),
        ).filter(Boolean),
      );
      for (const button of next.content.querySelectorAll('.analysis-results button[data-trade-evidence-toggle][data-preserve-disclosure]')) {
        if (!tradeDisclosures.has(button.dataset.preserveDisclosure)) continue;
        const targetId = button.dataset.tradeEvidenceToggle;
        const detailRow = targetId ? next.content.getElementById(targetId) : null;
        if (!detailRow) continue;
        button.setAttribute('aria-expanded', 'true');
        detailRow.hidden = false;
      }
    }
    root.firstElementChild.className = next.content.firstElementChild.className;
    for (const selector of ['.rail', '.topbar', '.mobile-nav']) {
      root.querySelector(selector)?.replaceWith(next.content.querySelector(selector));
    }
    const curResults = root.querySelector('.analysis-results');
    const nextResults = next.content.querySelector('.analysis-results');
    const curHead = curResults?.querySelector(':scope > .analysis-head');
    const nextHead = nextResults?.querySelector(':scope > .analysis-head');
    const curCtx = curResults?.querySelector(':scope > .analysis-context');
    const nextCtx = nextResults?.querySelector(':scope > .analysis-context');
    const curTabs = curCtx?.querySelector(':scope > .analysis-tabs');
    const nextTabs = nextCtx?.querySelector(':scope > .analysis-tabs');
    const curPanel = curResults?.querySelector(':scope > .analysis-tab-panel');
    const nextPanel = nextResults?.querySelector(':scope > .analysis-tab-panel');
    if (curHead && nextHead && curCtx && nextCtx && curTabs && nextTabs && curPanel && nextPanel) {
      if (curHead.innerHTML !== nextHead.innerHTML) curHead.replaceWith(nextHead);
      const curCond = curCtx.querySelector(':scope > .condition-bar-wrap');
      const nextCond = nextCtx.querySelector(':scope > .condition-bar-wrap');
      if (curCond && nextCond) {
        if (curCond.innerHTML !== nextCond.innerHTML) curCond.replaceWith(nextCond);
      } else if (nextCond) {
        curCtx.prepend(nextCond);
      }
      // 탭 링크 요소를 제자리에 두어 키보드 포커스와 가로 스크롤 위치를 끊지 않는다.
      const curLinks = [...curTabs.querySelectorAll('a')];
      const nextLinks = [...nextTabs.querySelectorAll('a')];
      if (curLinks.length === nextLinks.length) {
        curLinks.forEach((link, idx) => {
          const nextLink = nextLinks[idx];
          const href = nextLink.getAttribute('href');
          if (link.getAttribute('href') !== href) link.setAttribute('href', href);
          if (nextLink.hasAttribute('aria-current')) {
            link.setAttribute('aria-current', nextLink.getAttribute('aria-current'));
          } else {
            link.removeAttribute('aria-current');
          }
          if (link.textContent !== nextLink.textContent) link.textContent = nextLink.textContent;
        });
      } else {
        curTabs.replaceWith(nextTabs);
      }
      if (curPanel.style.minHeight) nextPanel.style.minHeight = curPanel.style.minHeight;
      curPanel.replaceWith(nextPanel);
    } else if (curResults && nextResults) {
      curResults.replaceWith(nextResults);
    }
  } else {
    if (renderedConversation && renderedConversation === conversationPanel.getRenderContext())
      conversationPanel.captureScroll();
    root.innerHTML = html;
    conversationPanel.restoreScroll();
  }
  renderedConversation = conversation;
  renderedAnalysisViewKey = analysisViewKey;
}

function render() {
  if (composingEntry && composingEntry.isConnected && document.activeElement === composingEntry) {
    renderDeferred = true;
    return;
  }
  composingEntry = null;
  const route = readRoute();
  document.body.dataset.workspaceView = route.key;
  const focus = document.activeElement;
  const previousControl = focusedControl(focus);
  if (
    pinnedTabScroll &&
    pinnedTabScroll.version === routeVersion &&
    pinnedTabScroll.appliedScrollY !== null &&
    Math.abs(window.scrollY - pinnedTabScroll.appliedScrollY) > 2
  ) {
    pinnedTabScroll = null;
  }
  const activePin = pinnedTabScroll && pinnedTabScroll.version === routeVersion ? pinnedTabScroll : null;
  const prevTabBar = root.querySelector('.analysis-context .analysis-tabs');
  const stableScroll =
    !activePin && prevTabBar && ['run', 'sample'].includes(route.key)
      ? { scrollY: window.scrollY, top: prevTabBar.getBoundingClientRect().top }
      : null;
  const searchFocus =
    ['notice-search', 'commute-origin', 'commute-destination', 'conversation-input', 'chat-home-input', 'chat-message-input', 'lookup-query', 'chat-title-input'].includes(focus?.id)
      ? { id: focus.id, start: focus.selectionStart, end: focus.selectionEnd }
      : null;
  let body, conversation = null;
  if (state.suspended || state.sessionProblem)
    body = emptyState(
      'shield-check',
      state.sessionProblem ? '세션을 확인하지 못했습니다.' : '세션을 확인하고 있습니다.',
      state.sessionProblem ? errorText(state.sessionProblem) : '',
      state.sessionProblem
        ? '<button type="button" class="action secondary" data-action="restore">다시 연결</button>'
        : '',
    );
  else if (route.key === 'home')
    body = state.authPending ? emptyState('loader-circle', '세션을 확인하고 있습니다.') : homeView(state, chatHome.view());
  else if (route.key === 'chat' || route.key === 'lookup')
    body = state.authPending ? emptyState('loader-circle', '세션을 확인하고 있습니다.') : chatView.view(route.key);
  else if (route.key === 'search') body = searchPage.view();
  else if (route.key === 'profile') body = state.authPending ? emptyState('loader-circle', '계정을 확인하고 있습니다.') : profilePage.view();
  else if (route.key === 'privacy') body = state.authPending ? emptyState('loader-circle', '계정을 확인하고 있습니다.') : privacyPage.view();
  else if (route.key === 'reports') body = state.authPending ? emptyState('loader-circle', '계정을 확인하고 있습니다.') : reportPage.view();
  else if (route.key === 'analyses')
    body = `<section class="section-header"><h1>내 분석</h1><p>${state.session ? '계정에 저장된 분석을 최근 순으로 확인하세요.' : '합성 자료로 만든 분석에서 가격과 근거를 살펴보세요.'}</p><a href="#reports" class="action secondary">${icon('file-text')}저장 보고서 열기</a></section>${historyList()}`;
  else if (route.key === 'run') {
    state.runRegionChip = analysisRegionChip();
    body = state.authPending
      ? emptyState('loader-circle', '세션을 확인하고 있습니다.')
      : runView(
          state,
          originRun,
          route.section === 'comparison' ? uploadSupplementPanel.view() : '',
          marketRefreshSource(route) ? marketRefresh ?? {} : null,
        );
  } else if (route.key === 'sample')
    body = state.session
      ? emptyState(
          'user-round',
          '로그인한 계정의 분석 목록을 확인하세요.',
          '',
          '<a class="action primary" href="#analyses">내 분석</a>',
        )
      : state.sampleError
        ? emptyState(
            'circle-help',
            '예시 결과를 불러올 수 없습니다.',
            '',
            '<a class="action secondary" href="#notices">공고로 돌아가기</a>',
          )
        : state.sample
          ? comparisonView(
              state.sample,
              null,
              state.tradeKind,
              route.preset ?? null,
              '',
              state.evidenceDetail,
            )
          : emptyState('loader-circle', '예시 결과를 불러오고 있습니다.');
  else body = directoryView(state);
  const comparison = route.key === 'run' ? state.comparison : route.key === 'sample' ? state.sample : null;
  const finished = route.key === 'run' && state.run?.status === 'finished' && uuid.test(state.run.snapshotId);
  if ((comparison || finished) && !state.suspended && !state.sessionProblem) {
    const base = analysisBase(route);
    const tabs = Object.entries(resultSections).map(([key,label]) =>
      `<a href="${esc(base + (key === 'comparison' ? '' : '/' + key))}"${key === route.section ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    if (route.section === 'report' && !state.runError) body = reportPage.view();
    else if (route.section === 'commute' && !state.runError) body = commutePage.view() || body;
    else if (isReference(route) && !state.runError) body = referencePage.view() || body;
    else if (route.section === 'funding' && comparison && !state.runError) body = fundingPage.view();
    const lookup = route.key === 'run' && isReference(route) ? state.conditionLookup : null;
    const canEditConditions = route.section === 'comparison' && Boolean(comparison) && !state.runError;
    const conditionData = state.runError
      ? null
      : comparison || lookup?.data || (route.key === 'run' ? state.cachedConditions : null);
    const conditions = analysisConditionBar(conditionData, state.run?.input, lookup, {
      canEdit: canEditConditions, regionChip: route.key === 'run' ? state.runRegionChip : '',
    });
    const input = state.run?.input ?? null;
    const recent = state.analyses.find(a => a.analysisId === route.analysisId && a.runId === route.runId);
    const selection = selectionSummary({
      data: conditionData, input, recent, selection: state.runError ? null : state.run?.selection,
    });
    const head = `<div class="analysis-head">${selection}</div>`;
    body = `${head}<div class="analysis-context">${conditions}<nav class="analysis-tabs" aria-label="분석 보기">${tabs}</nav></div><div class="analysis-tab-panel">${body}</div>`;
    conversation = state.runError ? null : conversationPanel.getRenderContext();
    if (conversation) {
      const chat = conversation === renderedConversation ? '' : conversationPanel.view();
      body = `<div class="analysis-workspace">${chat}<div class="analysis-results">${body}</div></div>`;
    }
  }
  const chatScroll = chatView.captureTimeline();
  renderWorkspace(shell(body, route), conversation, currentAnalysisViewKey(route, comparison));
  if (activePin) {
    const tabBar = root.querySelector('.analysis-context .analysis-tabs');
    const panel = root.querySelector('.analysis-tab-panel');
    if (tabBar && panel) {
      let targetY = activePin.targetScrollY;
      ensurePanelScrollFloor(panel, targetY);
      window.scrollTo({ top: targetY, behavior: 'instant' });
      const afterTop = tabBar.getBoundingClientRect().top;
      const delta = afterTop - activePin.beforeTop;
      if (Math.abs(delta) > 0.5) {
        targetY = Math.max(0, window.scrollY + delta);
        ensurePanelScrollFloor(panel, targetY);
        window.scrollTo({ top: targetY, behavior: 'instant' });
      }
      activePin.targetScrollY = targetY;
      activePin.appliedScrollY = window.scrollY;
    }
  } else if (stableScroll) {
    const panel = root.querySelector('.analysis-tab-panel');
    if (panel) {
      if (stableScroll.scrollY <= 0) {
        panel.style.minHeight = '';
      } else {
        ensurePanelScrollFloor(panel, stableScroll.scrollY);
        if (Math.abs(window.scrollY - stableScroll.scrollY) > 1) {
          window.scrollTo({ top: stableScroll.scrollY, behavior: 'instant' });
        }
      }
    }
  }
  trackRunJourney(root);
  document.title =
    (route.section === 'funding' ? '호실별 자금표' : route.section === 'report' ? '분석 보고서' : isReference(route) ? referenceTitles[route.section] : { notices: '오늘의 청약', search: '맞춤 공고 찾기', home: '채팅 홈', chat: '채팅', lookup: '공고 찾기', analyses: '내 분석', reports: '저장 보고서', profile: '청약 프로필', privacy:'내 데이터 관리', run: '분석 결과', sample: '분석 예시' }[
      route.key
    ] ?? '오늘의 청약') + ' | HomeCierge';
  if (searchFocus) {
    const next = document.getElementById(searchFocus.id);
    next?.focus({ preventScroll: true });
    next?.setSelectionRange(searchFocus.start, searchFocus.end);
  } else if (activePin?.focusTab && root.querySelector('.analysis-tabs a[aria-current="page"]')) {
    const activeTab = root.querySelector('.analysis-tabs a[aria-current="page"]');
    if (document.activeElement !== activeTab) activeTab.focus({ preventScroll: true });
    activePin.focusTab = false;
  } else if (previousControl) defaultFocus(previousControl);
  chatView.restoreTimeline(chatScroll);
}
function stopRunReads() {
  clearTimeout(pollTimer);
  runReadController?.abort();
  runReadController = null;
}

function waitForRunRetry(delay, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function readRun(route, version = routeVersion) {
  if (!state.session || state.suspended || document.hidden || version !== routeVersion) return;
  stopRunReads();
  const account = epoch;
  const hash = location.hash;
  const controller = new AbortController();
  runReadController = controller;
  const { signal } = controller;
  const valid = () => runReadController === controller && version === routeVersion &&
    account === epoch && hash === location.hash && !document.hidden;
  const read = async (request) => {
    for (let retry = 0; valid(); retry++) {
      try {
        return await request(route.analysisId, route.runId, signal);
      } catch (error) {
        const transient = error?.code === 'backend_unavailable' &&
          (error.status == null || [500, 502, 503, 504].includes(error.status));
        if (!valid() || !transient || retry === 2) throw error;
        // 이 실행의 GET만 다시 읽고 화면을 떠나면 대기도 취소한다.
        await waitForRunRetry(1000 * 2 ** retry, signal);
      }
    }
    throw new DOMException('Analysis read was superseded', 'AbortError');
  };
  state.runError = null;
  try {
    const r = await read(api.getRun);
    if (!valid()) return;
    if (r.analysisId !== route.analysisId || r.runId !== route.runId) throw new Error('unbound result');
    state.run = r;
    if (r.status === 'finished') {
      conversationPanel.enter({
        guest: false,
        ownerId: state.session.id,
        analysisId: route.analysisId,
        runId: route.runId,
        originRun,
      });
    }
    if (r.status === 'finished' && route.section === 'report') {
      try {
        const data = await read(api.getResult);
        if (!valid()) return;
        state.comparison = boundComparison(data, route, r.snapshotId);
        state.cachedConditions = conditionSummaryFrom(state.comparison);
      } catch (error) {
        if (!valid()) return;
        if (error.code === 'comparison_source_restricted') {
          state.cachedConditions = null;
        } else {
          throw error;
        }
      }
      const price = state.comparison?.noticePrice;
      const roomEntries = [...(price?.confirmedRooms ?? []), ...(price?.heldRooms ?? [])];
      const rooms = [...new Set(roomEntries
        .map(r => r.room).filter(r => typeof r === 'string' && r.trim()))];
      const unitKind = price?.unit?.kind === 'band' || (roomEntries.length > 0 && roomEntries.every(r => r?.unit?.kind === 'band'))
        ? 'band' : 'room';
      void reportPage.enter({kind:'run',analysisId:r.analysisId,runId:r.runId,guest:false,rooms,unitKind,
        selectedRoom:price?.scope === 'selected_room' ? price.room : null, fundingRoom:null});
    } else if (r.status === 'finished' && isReference(route)) {
      if (!uuid.test(r.snapshotId)) throw new Error('unbound snapshot');
      const title = r.selection?.title || state.analyses.find(a => a.analysisId === r.analysisId)?.title;
      state.conditionLookup = state.cachedConditions ? { data: state.cachedConditions } : {};
      loadReference(route, title || (r.input?.noticeNo ? '공고 ' + r.input.noticeNo : ''), r.snapshotId);
      if (!state.cachedConditions) void loadReferenceConditions();
    } else if (r.status === 'finished') {
      const data = await read(api.getResult);
      if (!valid()) return;
      state.comparison = boundComparison(data, route, r.snapshotId);
      state.cachedConditions = conditionSummaryFrom(state.comparison);
      if (route.section === 'funding') void loadFunding(route, data.result, r.snapshotId);
      else if (route.section === 'comparison') {
        uploadSupplementPanel.enter({
          ownerId: state.session.id,
          analysisId: route.analysisId,
          runId: route.runId,
          comparison: state.comparison,
        });
        // 단지 주요정보 카드와 금액 구성은 근거 응답에서 읽는다. 실패하면 카드 없이 결과를 그대로 보여 준다.
        void loadEvidence({ analysisId: route.analysisId, runId: route.runId, account })
          .then((detail) => { if (detail && valid()) render(); })
          .catch(() => {});
        if (reviewFromProfile?.owner === state.session.id && reviewFromProfile.proposal.analysisId === route.analysisId &&
            reviewFromProfile.proposal.runId === route.runId) {
          profileReview.show(reviewFromProfile.proposal);
          reviewFromProfile = null;
        }
      }
    } else {
      state.cachedConditions = null;
      if (['queued', 'running', 'retry_wait'].includes(r.status)) {
        pollTimer = setTimeout(() => {
          if (valid()) void readRun(route, version);
        }, 4000);
      }
    }
  } catch (error) {
    if (valid()) {
      state.runError = error;
      state.cachedConditions = null;
    }
  }
  if (valid()) render();
}
function boundComparison(data, route, snapshotId) {
  if (data.analysisId !== route.analysisId || data.runId !== route.runId ||
      data.snapshotId !== snapshotId)
    throw new Error('unbound result');
  return data.result;
}

async function loadReferenceConditions() {
  const route = readRoute();
  const lookup = state.conditionLookup;
  if (!isReference(route) || !state.session || state.suspended || !lookup || lookup.loading || lookup.data) return;
  const snapshotId = state.run?.snapshotId;
  if (!uuid.test(snapshotId)) return;
  lookup.loading = true;
  lookup.error = null;
  render();
  try {
    const response = await api.getResult(route.analysisId, route.runId);
    if (state.conditionLookup !== lookup) return;
    const result = boundComparison(response, route, snapshotId);
    const summary = conditionSummaryFrom(result);
    if (!summary) throw new Error('unsupported result');
    lookup.data = summary;
    state.cachedConditions = summary;
  } catch (error) {
    if (state.conditionLookup !== lookup) return;
    if (error?.code === 'comparison_source_restricted') state.cachedConditions = null;
    lookup.error = error;
  }
  lookup.loading = false;
  render();
}
async function readSample(route, version) {
  try {
    if (route.preset === 'saved') {
      const [d, bundle] = await Promise.all([
        getFixture('comparison'),
        getEvidenceFixture().catch(() => null),
      ]);
      if (version !== routeVersion) return;
      state.sample = d;
      state.evidenceDetail = bundle?.savedEvidence ?? null;
    } else if (route.preset === 'expanded' || route.preset === 'held') {
      const bundle = await getEvidenceFixture();
      if (version !== routeVersion) return;
      const scenario = bundle?.scenarios?.[route.preset];
      if (
        scenario?.comparison?.dataOrigin !== 'synthetic' ||
        scenario.comparison.contractVersion !== 'comparison/v1'
      )
        throw new Error('sample not found');
      state.sample = scenario.comparison;
      state.evidenceDetail = scenario.evidence ?? null;
    } else {
      const dir = await getFixture('directory');
      if (version !== routeVersion) return;
      const n = dir.notices.find((x) => x.noticeNo === route.noticeNo),
        m = n?.models.find((x) => x.modelNo === route.modelNo && x.analysisInput);
      if (!m) throw new Error('sample not found');
      state.sample = sampleHeld(n, m, dir.asOf);
      state.evidenceDetail = null;
    }
  } catch (error) {
    if (version === routeVersion) state.sampleError = error;
  }
  if (version === routeVersion) {
    if (state.sample) {
      conversationPanel.enter({
        guest: true,
        ownerId: null,
        analysisId: null,
        runId: null,
        sampleKey: route.preset ?? route.noticeNo + '/' + route.modelNo,
        comparison: state.sample,
        originRun: null,
      });
    }
    if (route.section === 'report' && state.sample) {
      void reportPage.enter({kind:'run',guest:true,sampleReport:reportExample(state.sample)});
    }
    if (state.sample && isReference(route)) loadReference(route, state.sample.target?.name);
    if (route.section === 'funding' && state.sample) void loadFunding(route, state.sample);
    render();
  }
}
function isReference(route) {
  return ['news', 'commute'].includes(route.section);
}
function analysisBase(route) {
  return route.section === 'comparison' && !route.legacyLaw
    ? location.hash : location.hash.slice(0, location.hash.lastIndexOf('/'));
}
function loadReference(route, name, snapshotId) {
  const page = route.section === 'commute' ? commutePage : referencePage;
  page.enter({ section: route.section, guest: route.key === 'sample', saved: Boolean(route.preset),
    ownerId: state.session?.id, analysisId: route.analysisId, snapshotId, name });
}
function loadFunding(route, result, snapshotId) {
  return fundingPage.enter({
    guest: route.key === 'sample', ownerId: state.session?.id, analysisId: route.analysisId, snapshotId,
    modelNo: result.target?.modelNo, houseType: result.target?.houseType, name: result.target?.name,
    price: result.noticePrice, origin: result.dataOrigin,
  });
}
function routeChanged(focus = false) {
  let route = readRoute();
  if (route.legacyLaw) {
    // 저장해 둔 법령 탭 주소로 접속하면 같은 분석의 비교와 대화를 연다.
    history.replaceState(null, '', analysisBase(route));
    route = readRoute();
  }
  const version = ++routeVersion;
  const key = route.key === 'run' ? route.analysisId + '/' + route.runId :
    route.key === 'sample' ? 'sample/' + (route.preset ?? route.noticeNo + '/' + route.modelNo) : null;
  const sameAnalysis = key !== null && key === analysisKey;
  let tabAnchor = null;
  if (sameAnalysis) {
    if (pendingTabAnchor && pendingTabAnchor.hash === location.hash) {
      tabAnchor = pendingTabAnchor;
    } else {
      const shouldFocus =
        Boolean(focus && !isTextEntry(document.activeElement)) ||
        Boolean(document.activeElement?.closest('.analysis-tabs'));
      tabAnchor = captureTabAnchor(location.hash, shouldFocus);
    }
  }
  pendingTabAnchor = null;
  if (tabAnchor) {
    pinnedTabScroll = {
      version,
      beforeTop: tabAnchor.beforeTop,
      targetScrollY: tabAnchor.targetScrollY,
      appliedScrollY: null,
      focusTab: tabAnchor.focusTab,
    };
  } else {
    pinnedTabScroll = null;
  }
  if (!sameAnalysis) {
    conversationPanel.reset();
    analysisKey = key;
    state.tradeKind = 'sale';
    state.cachedConditions = null;
  }
  if (route.key !== 'run' || route.section !== 'comparison' || reviewFromProfile?.proposal.analysisId !== route.analysisId ||
      reviewFromProfile?.proposal.runId !== route.runId) reviewFromProfile = null;
  const draft = route.key === 'profile' && state.session && profileDraft?.owner === state.session.id
    ? { message: profileDraft.message, analysisId: profileDraft.analysisId, runId: profileDraft.runId } : null;
  profileDraft = null;
  chatHome.reset();
  chatView.reset();
  profilePage.reset();
  privacyPage.reset();
  if (route.key !== 'privacy') signedOutReceipt = null;
  reportPage.reset();
  searchPage.reset();
  if (!sameAnalysis) fundingPage.reset();
  referencePage.reset();
  commutePage.reset();
  uploadSupplementPanel.reset();
  conditionEditor.close();
  stopRunReads();
  resetMarketRefresh();
  clearEvidenceState();
  closeDialog();
  if (!sameAnalysis) state.run = state.sample = null;
  state.conditionLookup = null;
  state.comparison = null;
  state.runError = null;
  state.sampleError = null;
  if (route.key !== 'chat') pendingChatLookup = null;
  if (route.key !== 'lookup') pendingStandaloneLookup = null;
  if (state.session && !state.suspended && !state.authPending && !state.sessionProblem) {
    if (route.key === 'notices') {
      if (!state.directory && !state.directoryLoading && !state.dirError) void loadDirectory();
      else loadDirectoryMatches();
    } else if (directoryController) {
      directoryController.abort();
      directoryController = null;
      ++dirVersion;
      state.directoryLoading = false;
    }
  }
  if (route.key === 'home' && !state.suspended && !state.authPending && !state.sessionProblem)
    void chatHome.enter();
  else if (route.key === 'chat' && !state.suspended && !state.authPending && !state.sessionProblem) {
    const handoff =
      pendingChatLookup && pendingChatLookup.owner === state.session?.id && pendingChatLookup.chatId === route.chatId
        ? { lookup: pendingChatLookup.lookup, lookupError: pendingChatLookup.lookupError }
        : null;
    pendingChatLookup = null;
    chatView.enter({ kind: 'chat', chatId: route.chatId, invalid: Boolean(route.invalid), initialLookup: handoff });
  } else if (route.key === 'lookup' && !state.suspended && !state.authPending && !state.sessionProblem) {
    const linkedLookup = pendingStandaloneLookup?.owner === state.session?.id ? pendingStandaloneLookup : null;
    pendingStandaloneLookup = null;
    chatView.enter({ kind: 'lookup', mode: route.mode, linkedLookup });
  } else if (route.key === 'sample' && !state.session && !state.suspended && !state.authPending)
    void readSample(route, version);
  else if (route.key === 'search' && !state.suspended && !state.authPending && !state.sessionProblem)
    void searchPage.enter();
  else if (route.key === 'profile' && !state.suspended && !state.authPending && !state.sessionProblem)
    void profilePage.enter(draft);
  else if (route.key === 'privacy' && !state.suspended && !state.authPending && !state.sessionProblem) {
    const receipt = state.session ? null : signedOutReceipt;
    signedOutReceipt = null;
    void privacyPage.enter(receipt);
  }
  else if (route.key === 'reports' && !state.suspended && !state.authPending && !state.sessionProblem)
    void reportPage.enter({kind:route.reportId ? 'detail' : 'list',reportId:route.reportId,guest:!state.session});
  else if (route.key === 'run' && state.session && !state.suspended) void readRun(route, version);
  render();
  if (state.session && !state.suspended && !state.sessionProblem && !['profile', 'privacy', 'search'].includes(route.key) &&
      profilePromptShownFor !== state.session.id) {
    if (profileConfigured === null) void readWorkspaceProfile().catch(() => {});
    else showProfilePrompt();
  }
  if (pendingComposerFocus) {
    pendingComposerFocus = false;
    const composer = route.key === 'home' ? document.querySelector('#chat-home-input') : null;
    if (composer && !composer.disabled) {
      composer.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
  }
  if (focus && !sameAnalysis) {
    const main = document.querySelector('#main-content');
    main?.classList.add('route-focus');
    main?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}
function openDialog(html, focusSelector = null) {
  dialog.innerHTML = html;
  dialog.classList.toggle('profile-invitation', Boolean(dialog.querySelector('.profile-invite')));
  if (!dialog.open) dialog.showModal();
  if (focusSelector) dialog.querySelector(focusSelector)?.focus();
}
function closeDialog() {
  profileReview.reset();
  if (dialog.open) dialog.close();
  dialogNotice = null;
  dialogChatId = null;
  sendingStart = false;
}
function feedback(text, success = false) {
  const message = dialog.querySelector('#form-message');
  if (message) {
    message.textContent = text;
    message.className = 'form-message' + (success ? ' success' : '');
  }
}
function monthShift(delta) {
  const [year, month] = (state.month ?? todayKst().slice(0, 7)).split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + delta));
  if (next.getUTCFullYear() >= 1000 && next.getUTCFullYear() <= 9999)
    state.month = next.toISOString().slice(0, 7);
}
function defaultFocus(selector) {
  document.querySelector(selector)?.focus({ preventScroll: true });
}
function authRetrySubscription() {
  sessionSubscription?.();
  sessionSubscription = api.onSessionChange((user) => {
    if (!document.hidden) setUser(user);
  });
}
root.addEventListener('click', (event) => {
  const start = event.target.closest('a[data-new-conversation]');
  if (start && root.contains(start) && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    event.preventDefault();
    pendingComposerFocus = true;
    navigate('#home');
    return;
  }
  const tabLink = event.target.closest('.analysis-tabs a[href]');
  if (tabLink && root.contains(tabLink) && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    if (tabLink.hash === location.hash) return;
    if (!pendingTabAnchor || pendingTabAnchor.hash !== tabLink.hash) {
      captureTabAnchor(tabLink.hash, true);
    }
  }
});
root.addEventListener('click', (event) => {
  const control = event.target.closest('button');
  if (!control) return;
  const { action, notice, view, filter, date, month } = control.dataset;
  if (control.dataset.profileReview && state.session && readRoute().key === 'profile') {
    const proposal = profilePage.getProposal(control.dataset.profileReview);
    if (proposal && uuid.test(proposal.analysisId) && uuid.test(proposal.runId)) {
      reviewFromProfile = { owner: state.session.id, proposal };
      navigate('#run/' + proposal.analysisId + '/' + proposal.runId);
    }
    return;
  }
  if (control.dataset.openComplex) {
    const route = readRoute();
    const data = route.key === 'sample' ? state.sample : route.key === 'run' ? state.comparison : null;
    if (!data || state.suspended || state.sessionProblem || state.runError) return;
    evidenceViewerSheet.close({ restoreFocus: false });
    const runContext =
      route.key === 'run' && state.session
        ? { analysisId: route.analysisId, runId: route.runId, account: epoch }
        : null;
    void complexDetailSheet.open({
      comparison: data,
      complexId: control.dataset.openComplex,
      role: control.dataset.complexRole === 'target' ? 'target' : 'comparable',
      tradeKind: state.tradeKind,
      evidenceDetail: state.evidenceDetail,
      trigger: control,
      runContext,
    });
    return;
  }
  if (control.dataset.openEvidence) {
    const route = readRoute();
    const data = route.key === 'sample' ? state.sample : route.key === 'run' ? state.comparison : null;
    if (!data || state.suspended || state.sessionProblem || state.runError) return;
    complexDetailSheet.close({ restoreFocus: false });
    const items =
      route.section === 'funding'
        ? fundingPage.getEvidenceItems()
        : [...comparisonEvidenceItems(data), ...complexInfoEvidenceItems(state.evidenceDetail)];
    if (!items.length) return;
    const runContext =
      route.key === 'run' && state.session
        ? { analysisId: route.analysisId, runId: route.runId, account: epoch }
        : null;
    void evidenceViewerSheet.open({
      items,
      activeId: control.dataset.openEvidence,
      target: data.target ?? null,
      dataOrigin: data.dataOrigin ?? (route.key === 'sample' ? 'synthetic' : 'collected'),
      analysisId: route.key === 'run' ? route.analysisId : null,
      evidenceDetail: state.evidenceDetail,
      trigger: control,
      runContext,
    });
    return;
  }
  if (notice !== undefined) {
    const entry = state.directory?.notices[Number(notice)];
    if (!entry) return;
    dialogNotice = entry;
    dialogChatId = null;
    openDialog(noticeDialog(entry, state.directory.dataOrigin === 'synthetic'));
    return;
  }
  if (control.dataset.tradeEvidenceToggle) {
    const targetId = control.dataset.tradeEvidenceToggle;
    const detailRow = root.querySelector(`#${CSS.escape(targetId)}`);
    if (!detailRow) return;
    const expanded = control.getAttribute('aria-expanded') !== 'true';
    control.setAttribute('aria-expanded', String(expanded));
    detailRow.hidden = !expanded;
    return;
  }
  if (control.dataset.tradeKind && Object.hasOwn(tradeNames, control.dataset.tradeKind)) {
    const data = readRoute().key === 'sample' ? state.sample : state.comparison;
    const market = root.querySelector('#market-view');
    if (!market || !data || state.suspended || state.sessionProblem || state.runError) return;
    state.tradeKind = control.dataset.tradeKind;
    market.innerHTML = marketView(data, state.tradeKind);
    defaultFocus('[data-trade-kind="' + state.tradeKind + '"]');
    return;
  }
  if (action === 'toggle-rail') {
    state.railExpanded = !state.railExpanded;
    render();
    return;
  }
  if (view) {
    state.view = view;
    render();
    loadDirectoryMatches();
    defaultFocus(`[data-view="${view}"]`);
    return;
  }
  if (filter) {
    state.visible = 12;
    state.filter = filter;
    render();
    loadDirectoryMatches();
    defaultFocus(`[data-filter="${filter}"]`);
    return;
  }
  if (date && isoDate(date)) {
    state.visible = 12;
    state.day = state.day === date ? null : date;
    render();
    loadDirectoryMatches();
    defaultFocus(`[data-date="${date}"]`);
    announce(state.day ? date + ' 접수 공고를 표시합니다.' : '날짜 선택을 해제했습니다.');
    return;
  }
  if (month) {
    monthShift(Number(month));
    render();
    defaultFocus(`[data-month="${month}"]`);
    return;
  }
  if (action === 'auth') {
    openDialog(authDialog(), '#auth-email');
  } else if (action === 'account' && state.session) openDialog(accountDialog(state.session));
  else if (action === 'source') openDialog(sourceDialog(state.directory));
  else if (action === 'clear-filter') {
    state.filter = 'all';
    state.query = '';
    state.day = null;
    render();
    defaultFocus('#notice-search');
  } else if (action === 'calendar-reset' || action === 'clear-date') {
    state.day = null;
    if (action === 'calendar-reset') state.month = (state.directory?.asOf ?? todayKst()).slice(0, 7);
    render();
    defaultFocus(action === 'calendar-reset' ? '[data-action=calendar-reset]' : '#notice-search');
  } else if (action === 'more-notices') {
    const shown = state.visible;
    state.visible += 12;
    const focusNext = () => document.querySelectorAll('.notice-card')[shown]?.focus();
    if (state.directory?.page.nextCursor && state.visible > directoryMatchCount(state)) {
      void loadDirectory({ append: true }).then(focusNext);
    } else {
      render();
      focusNext();
    }
  } else if (action === 'reload-conditions') void loadReferenceConditions();
  else if (action === 'edit-conditions') {
    const route = readRoute();
    const data = route.key === 'sample' ? state.sample : state.comparison;
    if (!data || route.section !== 'comparison' || state.suspended || state.sessionProblem || state.runError) return;
    conditionEditor.open({
      comparison: data,
      bounds: route.key === 'sample' ? null : conversationPanel.getConditionBounds(),
      guest: route.key === 'sample',
      trigger: control,
    });
  }
  else if (action === 'reload') void loadDirectory();
  else if (action === 'refresh-market-trades') void refreshMarketTrades();
  else if (action === 'reload-run') routeChanged();
  else if (action === 'reload-history') void loadHistory();
  else if (action === 'restore') void restore(true);
  else if (action === 'cancel')
    openDialog(
      frame(
        '실행을 취소할까요?',
        '취소하면 이번 분석의 수집과 계산이 중단됩니다.',
        '<p class="form-message" role="status" id="form-message"></p><div class="form-actions"><button class="action secondary" data-action="close">계속 분석</button><button class="action primary" data-action="confirm-cancel">실행 취소</button></div>',
      ),
    );
});
root.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const tabLink = event.target.closest('.analysis-tabs a[href]');
  if (tabLink && event.key === ' ') {
    event.preventDefault();
    if (tabLink.hash !== location.hash) {
      captureTabAnchor(tabLink.hash, true);
      navigate(tabLink.hash);
    } else {
      tabLink.focus({ preventScroll: true });
    }
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const group = event.target.closest('[data-choice-group], .analysis-tabs');
  if (!group) return;
  const items = [...group.querySelectorAll('button:not(:disabled), a[href]')];
  const at = items.indexOf(event.target);
  if (at < 0) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    (at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
  const item = items[next];
  if (item === event.target) return;
  if (item.matches('a')) captureTabAnchor(item.hash, true);
  item.focus({ preventScroll: true });
  item.click();
});

root.addEventListener('input', (event) => {
  if (event.target.id === 'notice-search') {
    state.query = event.target.value;
    state.visible = 12;
    // 한글을 조합하는 동안 검색 입력과 커서는 유지하고 결과만 갱신한다.
    const panels = directoryPanels(state);
    document.querySelector('#directory-results').innerHTML = panels.results;
    document.querySelector('#directory-summary').innerHTML = panels.summary;
    loadDirectoryMatches();
  }
});
root.addEventListener('change', (event) => {
  if (event.target.id !== 'include-closed') return;
  state.includeClosed = event.target.checked;
  if (!state.includeClosed && state.filter === 'closed') state.filter = 'all';
  state.visible = 12;
  state.directory = null;
  void loadDirectory();
  defaultFocus('#include-closed');
});
dialog.addEventListener('change', (event) => {
  if (event.target.name === 'model') {
    const submit = dialog.querySelector('[data-action=start]');
    if (submit) submit.disabled = !dialog.querySelector('input[name=model]:checked:not(:disabled)');
  }
});
dialog.addEventListener('cancel', () => {
  profileReview.reset();
  dialogNotice = null;
  dialogChatId = null;
  sendingStart = false;
});
dialog.addEventListener('close', showProfilePrompt);
dialog.addEventListener('click', async (event) => {
  if (event.target === dialog) {
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      closeDialog();
    return;
  }
  const areaTab = event.target.closest('button[data-area-class-tab]');
  if (areaTab) {
    const key = areaTab.dataset.areaClassTab;
    for (const tab of dialog.querySelectorAll('button[data-area-class-tab]')) {
      const active = tab.dataset.areaClassTab === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
    for (const group of dialog.querySelectorAll('.model-class-group')) {
      const active = group.dataset.areaClassGroup === key;
      group.hidden = !active;
      if (!active) {
        for (const checked of group.querySelectorAll('input[name=model]:checked')) {
          checked.checked = false;
        }
      }
    }
    const submit = dialog.querySelector('[data-action=start]');
    if (submit) {
      const visibleChecked = dialog.querySelector('.model-class-group:not([hidden]) input[name=model]:checked:not(:disabled)');
      submit.disabled = !visibleChecked;
    }
    const msg = dialog.querySelector('#form-message');
    if (msg) msg.textContent = '';
    return;
  }
  const button = event.target.closest('button[data-action], a[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'close') return closeDialog();
  if (action === 'open-privacy') {
    event.preventDefault();
    closeDialog();
    navigate('#privacy');
    return;
  }
  if (action === 'open-profile') {
    closeDialog();
    navigate('#profile');
    return;
  }
  if (action === 'auth' || action === 'signup') {
    openDialog(authDialog(action === 'signup'), '#auth-email');
    return;
  }
  if (action === 'logout') {
    button.disabled = true;
    resetPrivate();
    state.suspended = true;
    render();
    try {
      await api.signOut();
      setUser(null);
      closeDialog();
      announce('로그아웃했습니다.');
    } catch (error) {
      state.suspended = false;
      state.sessionProblem = error;
      render();
      if (state.session) {
        openDialog(accountDialog(state.session));
        feedback('로그아웃을 마치지 못했습니다. ' + errorText(error));
      }
    }
    return;
  }
  if (action === 'start') {
    const n = dialogNotice,
      linkedChatId = dialogChatId,
      m = n?.models?.find(
        (x) => x.modelNo === dialog.querySelector('input[name=model]:checked')?.value && x.analysisInput,
      );
    if (!n || !m || sendingStart) return;
    if (!state.session) {
      if (state.directory?.dataOrigin === 'synthetic')
        navigate('#sample/' + encodeURIComponent(n.noticeNo) + '/' + encodeURIComponent(m.modelNo));
      return;
    }
    const account = epoch;
    sendingStart = true;
    button.disabled = true;
    feedback('분석을 접수하고 있습니다.', true);
    try {
      const r = await api.startAnalysis(n, m, linkedChatId ? { chatId: linkedChatId } : {});
      if (account !== epoch) return;
      if (!uuid.test(r.analysisId) || !uuid.test(r.runId)) throw new Error('invalid run');
      void loadHistory();
      navigate('#run/' + r.analysisId + '/' + r.runId);
      announce('분석을 접수했습니다.');
    } catch (error) {
      if (account === epoch && dialogNotice === n) {
        feedback(errorText(error));
        button.disabled = false;
      }
    } finally {
      if (account === epoch) sendingStart = false;
    }
  }
  if (action === 'confirm-cancel') {
    const route = readRoute(),
      version = routeVersion;
    button.disabled = true;
    if (route.key !== 'run' || !state.session) return closeDialog();
    try {
      await api.cancelRun(route.analysisId, route.runId);
      if (version === routeVersion) {
        closeDialog();
        routeChanged();
        void loadHistory();
        announce('실행 상태를 갱신했습니다.');
      }
    } catch (error) {
      if (version === routeVersion) {
        feedback(errorText(error));
        button.disabled = false;
      }
    }
  }
});
dialog.addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.id !== 'auth-form') return;
  event.preventDefault();
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  const email = form.elements.email.value.trim(),
    password = form.elements.password.value;
  submit.disabled = true;
  feedback('');
  try {
    if (form.dataset.mode === 'signup') {
      const response = await api.signUp(email, password);
      if (!response.signedIn) {
        form.elements.password.value = '';
        feedback('가입 요청을 받았습니다. 이메일의 확인 링크를 열어 주세요.', true);
        return;
      }
      setUser(await api.getSession());
    } else setUser(await api.signIn(email, password));
    closeDialog();
    authRetrySubscription();
    announce('로그인했습니다.');
  } catch (error) {
    if (form.isConnected) feedback(errorText(error));
  } finally {
    if (form.isConnected) submit.disabled = false;
  }
});
document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  const main = document.querySelector('#main-content');
  main?.classList.remove('route-focus');
  main?.focus();
});
// 열린 홈 탭에는 확인에 필요한 식별자만 전하고, 개인 조건과 추천은 현재 계정으로 다시 읽는다.
profileChannel?.addEventListener('message', ({ data }) => {
  if (!data || !state.session || state.suspended || document.hidden || readRoute().key !== 'home' ||
      state.session.id !== data.owner || !Number.isSafeInteger(data.revision) ||
      (profileStamp && (data.revision < profileStamp.revision ||
        (data.revision === profileStamp.revision && data.profileId === profileStamp.profileId)))) return;
  profileCheck?.controller.abort();
  profileCheck = null;
  chatHome.refreshProfile();
});
window.addEventListener('hashchange', () => routeChanged(true));
function suspendPrivate() {
  if (!state.session || state.suspended) return;
  resetPrivate();
  state.suspended = true;
  render();
}
window.addEventListener('pagehide', suspendPrivate);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendPrivate();
  else void restore(Boolean(state.suspended));
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    if (state.session) {
      resetPrivate();
      state.suspended = true;
      render();
    }
    void restore(true);
  }
});
authRetrySubscription();
render();
void restore();
