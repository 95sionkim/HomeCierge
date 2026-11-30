import * as api from './client.js';
import { mascot } from './mascot.js';
import { isChatRecommendationResult, recommendationCard, recommendationId, recommendationInput, recommendationPublicationLabel } from './home-recommendations.js';
import {
  esc,
  icon,
  badge,
  scheduleBadge,
  runBadge,
  runLabels,
  publicationText,
  rangesFor,
  rangeLabel,
  publicationScopeLabel,
  dateText,
  errorText,
  won,
  groupModelsByAreaClass,
  areaClassRangeLabel,
  houseTypeArea,
  regionChip,
} from './display.js';

const AGENT_POLL_MS = 2500;

const searchProposalStatusLabels = {
  pending: '확인 대기',
  confirmed: '검색 실행됨',
  rejected: '거절됨',
  cancelled: '취소됨',
};

const searchProposalStatusStyles = {
  pending: 'upcoming',
  confirmed: 'verified',
  rejected: 'zero',
  cancelled: 'zero',
};

const profileProposalStatusLabels = {
  pending: 'O-3 승인 대기',
  approved: '승인 반영됨',
  rejected: '거절됨',
  cancelled: '취소됨',
};

const profileProposalStatusStyles = {
  pending: 'partial',
  approved: 'verified',
  rejected: 'zero',
  cancelled: 'zero',
};

const profileFieldLabels = {
  region_codes: '희망 시·군·구',
  sale_price_budget_max_won: '분양가 예산 (옵션 제외)',
  budget_max_won: '이전 구매 예산 (필수 옵션 포함)',
  exclusive_area_class_min: '희망 평형 최소(전용)',
  exclusive_area_class_max: '희망 평형 최대(전용)',
  supply_area_min_m2: '이전 기준 공급면적 최소',
  supply_area_max_m2: '이전 기준 공급면적 최대',
  move_in_start_month: '입주 시작월',
  move_in_end_month: '입주 종료월',
};

const lookupKinds = {
  new_sale: '신규분양',
  unranked: '무순위',
  remaining: '잔여세대',
  resupply: '재공급',
  unknown: '유형 확인 필요',
};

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

const sourceLabels = {
  applyhome_apt: '청약홈 아파트 공고',
  applyhome_remainder: '청약홈 잔여세대·무순위 공고',
};

const coverageLabels = {
  complete: '수집 완료',
  empty: '정상 0건',
  partial: '부분 수집',
  failed: '조회 실패',
};

const kstStamp = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const kstTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatStamp(value, short = false) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '—';
  return (short ? kstTime : kstStamp).format(ms);
}

function noticeKey(notice) {
  return `${notice.houseManageNo}:${notice.noticeNo}`;
}

function analysisStatusBadge(analysis) {
  if (analysis.latestRunStatus) return runBadge(analysis.latestRunStatus);
  const label = analysisStatusLabels[analysis.status] ?? runLabels[analysis.status] ?? '상태 확인 필요';
  const style = {
    completed: 'verified',
    input_ready: 'verified',
    partial: 'partial',
    failed: 'failed',
    cancelled: 'zero',
    running: 'upcoming',
    queued: 'upcoming',
  }[analysis.status] ?? 'unknown';
  const symbol = {
    completed: 'circle-check',
    input_ready: 'circle-check',
    partial: 'chart-pie',
    failed: 'triangle-alert',
    cancelled: 'circle-minus',
    running: 'loader-circle',
    queued: 'clock-3',
  }[analysis.status] ?? 'circle-help';
  return badge(style, symbol, label);
}

function loginGateView(mode) {
  const heading = mode === 'lookup' ? '로그인한 뒤 공고 찾기를 이용할 수 있습니다.' : '로그인한 뒤 채팅을 열 수 있습니다.';
  return `<div class="chat-gate-wrap">
    <div class="empty-state chat-gate-card">
      ${icon('shield-check')}
      <h1>${esc(heading)}</h1>
      <p>비로그인 상태에서는 공고 탐색과 채팅·분석을 실행하지 않습니다. 로그인하면 이 계정의 채팅과 분석 결과를 기기 간에 복원합니다.</p>
      <div class="chat-empty-actions">
        <button type="button" class="action primary" data-action="auth">${icon('log-in')}로그인</button>
        <a class="action secondary" href="#home">채팅 홈으로</a>
        <a class="action secondary" href="#notices">오늘의 청약 예시</a>
      </div>
    </div>
  </div>`;
}

function lookupScopeBanner(lookup) {
  const windowLabel = rangeLabel(lookup.publicationWindow, false);
  const scope = publicationScopeLabel(lookup.publicationScope);
  const observedLabel = formatStamp(lookup.observedAt);
  const sources = (lookup.coverage?.sources ?? [])
    .map((src) => `${sourceLabels[src.source] ?? src.source} · ${coverageLabels[src.status] ?? '확인 필요'}`)
    .join(' / ');
  const incomplete = lookup.scopeIssues?.length || lookup.coverage?.status !== 'complete';
  return `<div class="lookup-scope-box" aria-label="조회 범위와 관측 시각">
    <div class="lookup-scope-meta">
      ${scope ? `<span>수집 범위 <strong>${esc(scope)}</strong></span>` : ''}
      <span>${icon('database')}모집공고일 범위 <strong>${esc(windowLabel)}</strong></span>
      <span>관측 시각 <strong>${esc(observedLabel)} KST</strong></span>
    </div>
    ${sources ? `<p class="small muted">${esc(sources)}</p>` : ''}
    <p class="lookup-scope-limit">${esc(lookup.outOfScopeNotice)}</p>
    ${incomplete ? `<p class="hold-note">${icon('circle-help')}관측일 또는 수집 범위를 확인 중입니다. 누락된 회차가 있을 수 있어 0건으로 단정하지 않습니다.</p>` : ''}
  </div>`;
}

function lookupCardMarkup(notice, selectedKey) {
  const key = noticeKey(notice);
  const checked = key === selectedKey;
  const ranges = rangesFor(notice);
  const scheduleSummary = ranges.length ? ranges.map((r) => rangeLabel(r, false)).join(', ') : '접수일 미확인';
  const verifiedModels = (notice.models ?? []).filter((m) => m.analysisInput && !m.selectionBlockers?.length).length;
  const classLabels = groupModelsByAreaClass(notice.models)
    .filter((g) => g.areaClass !== null)
    .map((g) => g.label);
  const classPrefix = classLabels.length ? `${classLabels.join(' · ')} · ` : '';
  const modelNote = !notice.models?.length
    ? '주택형 확인 필요'
    : verifiedModels === notice.models.length
      ? `${classPrefix}주택형 ${notice.models.length}개 확인`
      : `${classPrefix}주택형 ${notice.models.length}개 (선택 가능 ${verifiedModels}개)`;
  return `<label class="lookup-edition-card${checked ? ' selected' : ''}">
    <input type="radio" name="lookup-edition" value="${esc(key)}"${checked ? ' checked' : ''}>
    <span class="lookup-edition-body">
      <span class="lookup-edition-head">
        <strong>${esc(notice.title || `공고 ${notice.noticeNo}`)}</strong>
        <span class="lookup-edition-badges">
          ${scheduleBadge(notice.applicationStatus)}
          <span class="lookup-kind-pill">${esc(lookupKinds[notice.kind] ?? '유형 확인 필요')}</span>
        </span>
      </span>
      <span class="lookup-edition-ids">
        <span>공고일 <strong>${esc(publicationText(notice))}</strong></span>
        <span>공고번호 <span class="code">${esc(notice.noticeNo)}</span></span>
        <span>주택관리번호 <span class="code">${esc(notice.houseManageNo)}</span></span>
      </span>
      <span class="lookup-edition-meta">
        ${regionChip(notice)}
        <span>${icon('calendar-days')}${esc(scheduleSummary)}</span>
        <span>${esc(modelNote)}</span>
      </span>
      ${
        notice.sameTitleCount > 1
          ? '<span class="lookup-edition-warn">같은 이름의 다른 회차 공고입니다. 공고일·공고번호·주택관리번호를 확인해 구분하세요.</span>'
          : ''
      }
    </span>
  </label>`;
}

function lookupPanelMarkup(s) {
  const modeOptions = [
    ['auto', '자동 판별'],
    ['name', '공고명'],
    ['number', '공고번호'],
  ];
  const placeholder =
    s.lookupMode === 'number'
      ? '청약홈 공고번호(최대 10자리 숫자)를 입력하세요.'
      : s.lookupMode === 'name'
        ? '공고명이나 단지명 일부를 입력하세요.'
        : '공고명 또는 공고번호를 입력하세요.';
  const selected = s.lookup?.notices?.find((n) => noticeKey(n) === s.selectedKey) ?? null;
  const pubLabel = selected ? publicationText(selected) : null;
  const ctaLabel = selected
    ? `${pubLabel && pubLabel !== '미확인' ? pubLabel + ' ' : ''}공고 주택형 선택`
    : '공고를 먼저 선택하세요';

  let resultsBody = '';
  if (s.lookupLoading) {
    resultsBody = `<div class="empty-state compact-empty">${mascot('searching', { size: 60, className: 'state-mascot' })}<h3>공유 색인에서 공고를 찾고 있습니다.</h3></div>`;
  } else if (s.lookupError) {
    resultsBody = `<div class="empty-state compact-empty">${mascot('retry', { size: 60, className: 'state-mascot' })}<h3>공고를 조회하지 못했습니다.</h3><p>${esc(errorText(s.lookupError))}</p><button type="button" class="action secondary compact" data-chat-view="retry-lookup">다시 찾기</button></div>`;
  } else if (s.lookup) {
    const notices = s.lookup.notices ?? [];
    if (!notices.length) {
      const windowLabel = rangeLabel(s.lookup.publicationWindow, false);
      const observedLabel = formatStamp(s.lookup.observedAt);
      // 부분 수집·조회 불가 색인의 0건은 정상 0건으로 표시하지 않는다.
      resultsBody =
        s.lookup.coverage?.status === 'complete'
          ? `${lookupScopeBanner(s.lookup)}
        <div class="empty-state compact-empty">
          ${mascot('empty', { size: 60, className: 'state-mascot' })}
          <h3>조회 범위 안에서 일치하는 공고를 찾지 못했습니다.</h3>
          <p>모집공고일 ${esc(windowLabel)} (관측 시각 ${esc(observedLabel)} KST) 기준 공유 색인에 해당하는 회차가 없습니다. 이 기간 밖의 회차는 조회 범위 밖입니다.</p>
        </div>`
          : `${lookupScopeBanner(s.lookup)}
        <div class="empty-state compact-empty" data-lookup-hold="coverage">
          ${mascot('needs-check', { size: 60, className: 'state-mascot' })}
          <h3>수집이 완전하지 않아 0건으로 확정하지 않습니다.</h3>
          <p>모집공고일 ${esc(windowLabel)} (관측 시각 ${esc(observedLabel)} KST) 공유 색인의 공고 수집이 완전하지 않습니다. 누락된 회차가 있을 수 있으니 수집 상태를 확인한 뒤 다시 찾아 주세요.</p>
        </div>`;
    } else {
      const truncated = s.lookup.counts.matched > s.lookup.counts.returned;
      resultsBody = `${lookupScopeBanner(s.lookup)}
        <div class="lookup-results-head">
          <h3>검색 결과 <small>${esc(s.lookup.counts.matched)}건${truncated ? ` (상위 ${s.lookup.counts.returned}건 표시)` : ''}</small></h3>
          ${s.lookup.counts.sameTitleGroups > 0 ? badge('partial', 'info', '같은 이름 회차 구분') : ''}
        </div>
        ${truncated ? '<p class="lookup-scope-limit">더 오래된 회차를 보려면 공고명 전체 또는 10자리 공고번호로 범위를 좁혀 찾아보세요.</p>' : ''}
        ${
          s.lookup.counts.sameTitleGroups > 0
            ? '<p class="lookup-dup-banner" role="note">같은 이름의 공고가 여러 회차 존재합니다. 이름만 같은 다른 회차를 합치지 않았으므로 공고일·공고번호·주택관리번호를 확인해 고르세요.</p>'
            : ''
        }
        <div class="lookup-radio-list" role="radiogroup" aria-label="검토할 공고 회차">
          ${notices.map((n) => lookupCardMarkup(n, s.selectedKey)).join('')}
        </div>
        <div class="lookup-actions-bar">
          <button type="button" class="action primary" data-chat-view="select-edition"${selected ? '' : ' disabled'}>${esc(ctaLabel)} ${icon('arrow-right')}</button>
          ${
            !s.lookupChatId
              ? `<button type="button" class="action secondary" data-chat-view="open-in-new-chat"${s.creatingChat ? ' disabled' : ''}>${icon('message-square')}${s.creatingChat ? '채팅 생성 중' : '새 채팅에 기록하고 이어가기'}</button>`
              : ''
          }
        </div>`;
    }
  } else {
    resultsBody = `<div class="empty-state compact-empty">
      ${icon('search')}
      <h3>검토할 공고를 찾아 보세요.</h3>
      <p>공고명이나 공고번호를 입력하면 같은 이름의 회차를 공고일·공고번호·주택관리번호·유형·접수 상태로 구분해 보여줍니다.</p>
    </div>`;
  }

  return `<section class="lookup-panel" aria-labelledby="lookup-heading">
    <div class="lookup-panel-head">
      <h2 id="lookup-heading">공고 찾기</h2>
      <p class="small muted">회차를 하나 고르면 주택형 선택(S-03)과 분석 시작으로 이어집니다.</p>
    </div>
    <form id="notice-lookup-form" class="lookup-form" novalidate>
      <div class="lookup-mode-row" role="group" aria-label="찾기 기준">
        ${modeOptions
          .map(
            ([value, label]) =>
              `<button type="button" class="filter" data-lookup-mode="${value}" aria-pressed="${s.lookupMode === value}">${label}</button>`,
          )
          .join('')}
      </div>
      <div class="lookup-input-row">
        <label class="sr-only" for="lookup-query">공고명 또는 공고번호</label>
        <input id="lookup-query" name="q" type="search" maxlength="120" value="${esc(s.lookupQuery)}" placeholder="${esc(placeholder)}" autocomplete="off">
        <button type="submit" class="action primary compact" ${s.lookupLoading ? 'disabled' : ''}>${icon('search')}${s.lookupLoading ? '찾는 중' : '찾기'}</button>
      </div>
      ${s.lookupFormError ? `<p class="plan-error" role="alert">${esc(s.lookupFormError)}</p>` : ''}
    </form>
    ${resultsBody}
    <div class="lookup-pdf-note" role="note">
      ${icon('file-text')}
      <span><strong>PDF 보완 안내:</strong> 공고를 먼저 고른 뒤 분석 화면에서 PDF로 보완할 수 있습니다.</span>
    </div>
  </section>`;
}

function mergedTimeline(messages, analyses) {
  const items = [];
  messages.forEach((m, index) => {
    const ms = Date.parse(m.createdAt);
    items.push({ kind: 'message', sortMs: Number.isFinite(ms) ? ms : 0, tie: 0, order: index, data: m });
  });
  analyses.forEach((a, index) => {
    const ms = Date.parse(a.createdAt);
    items.push({ kind: 'analysis', sortMs: Number.isFinite(ms) ? ms : 0, tie: 1, order: index, data: a });
  });
  items.sort((left, right) => left.sortMs - right.sortMs || left.tie - right.tie || left.order - right.order);
  return items;
}

function renderMultiline(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => `<p>${esc(line)}</p>`)
    .join('');
}

function formatBudgetWon(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,19})$/.test(value)) return '—';
  return won(value);
}

function formatPriceRange(minWon, maxWon) {
  if (!minWon && !maxWon) return '가격 확인 필요';
  if (minWon && maxWon && minWon !== maxWon) return `${formatBudgetWon(minWon)} ~ ${formatBudgetWon(maxWon)}`;
  return formatBudgetWon(minWon || maxWon);
}

function formatRegionList(codes, regionLabels) {
  const labels = regionLabels && typeof regionLabels === 'object' ? regionLabels : {};
  return (codes ?? [])
    .map((code) => {
      const name = labels[code];
      return name
        ? `<span class="chat-region-chip">${esc(name)} <span class="code">${esc(code)}</span></span>`
        : `<span class="chat-region-chip"><span class="code">${esc(code)}</span></span>`;
    })
    .join('');
}

function legacyAreaNotice(area) {
  const unit = area?.unit === 'pyeong' ? '평' : '㎡';
  const range = area?.min && area?.max ? ` ${area.min}–${area.max}${unit}` : '';
  return `이전 기준(공급면적${range})으로 만든 희망 면적입니다. 이 조건은 적용하지 않으니 희망 평형(전용 ㎡형)으로 다시 입력해 주세요.`;
}

// 같은 단지의 여러 분석을 '59㎡형 · 059.9314B'(평형·주택형)로 구분한다.
function analysisAreaLine(a) {
  const area = houseTypeArea(a?.houseType, { areaClass: a?.areaClass });
  return area.areaClass !== null ? `${area.areaClass}㎡형 · ${a.houseType}` : `주택형 ${a.houseType}`;
}

function formatProfilePatchValue(key, value) {
  if (value === null || value === undefined) return '해제';
  if (key === 'region_codes' && Array.isArray(value)) return value.join(', ');
  if (key === 'budget_max_won' || key === 'sale_price_budget_max_won') return formatBudgetWon(String(value));
  if (key === 'exclusive_area_class_min' || key === 'exclusive_area_class_max') return `${value}㎡형`;
  if (key === 'supply_area_min_m2' || key === 'supply_area_max_m2') return `공급 ${value}㎡(이전 기준)`;
  return String(value);
}

function renderSearchSummaryNotice(notice, group) {
  const roomLine =
    group === 'matched'
      ? `충족 호실 ${notice.matchedRoomsCount}개${notice.needsReviewRoomsCount ? ` · 확인 필요 ${notice.needsReviewRoomsCount}개` : ''}`
      : `확인 필요 호실 ${notice.needsReviewRoomsCount}개 · 주택형 ${notice.modelsCount}개`;
  return `<div class="chat-summary-notice" data-summary-group="${esc(group)}">
    <div class="chat-summary-notice-head">
      <strong>${esc(notice.title || `공고 ${notice.noticeNo}`)}</strong>
      <span class="chat-summary-notice-badges">
        ${scheduleBadge(notice.applicationStatus)}
        <span class="lookup-kind-pill">${esc(lookupKinds[notice.kind] ?? '유형 확인 필요')}</span>
      </span>
    </div>
    <div class="chat-summary-notice-meta">
      <span>공고일 ${esc(dateText(notice.edition))}</span>
      <span>공고번호 <span class="code">${esc(notice.noticeNo)}</span></span>
      ${regionChip({ regionName: notice.regionName || (notice.regionCode ? `지역 코드 ${notice.regionCode}` : null), addressRegion: notice.addressRegion })}
    </div>
    <div class="chat-summary-notice-foot">
      <span>${esc(formatPriceRange(notice.minSubtotalWon, notice.maxSubtotalWon))} · ${esc(roomLine)}</span>
      <button type="button" class="action secondary compact" data-chat-agent="open-notice-lookup" data-notice-no="${esc(notice.noticeNo)}">회차 확인·주택형 선택</button>
    </div>
  </div>`;
}

function renderSearchSummaryCard(summary) {
  if (!summary || typeof summary !== 'object') return '';
  const counts = summary.counts ?? { matched: 0, needsReview: 0, excluded: 0 };
  const windowLabel = summary.publicationWindow ? rangeLabel(summary.publicationWindow, false) : '—';
  const matchedList = Array.isArray(summary.matched) ? summary.matched : [];
  const reviewList = Array.isArray(summary.needsReview) ? summary.needsReview : [];
  let statusNote = '';
  if (counts.matched === 0 && summary.zeroStatus === 'confirmed_zero') {
    statusNote = '<p class="chat-proposal-note">수집 범위 안에서 조건을 충족한 공고는 0건으로 확인됐습니다.</p>';
  } else if (counts.matched === 0) {
    statusNote = '<p class="chat-proposal-note">확인 필요 공고 또는 수집 범위 제한이 남아 있어 0건으로 확정하지 않았습니다.</p>';
  } else if (summary.coverage?.status && summary.coverage.status !== 'complete') {
    statusNote = '<p class="chat-proposal-note">일부 출처 수집이 완전하지 않아 누락된 공고가 있을 수 있습니다.</p>';
  }
  const omittedNote =
    summary.truncation?.matchedOmitted > 0 || summary.truncation?.needsReviewOmitted > 0
      ? `<p class="small muted">채팅 요약에는 상위 공고만 표시했습니다(충족 ${summary.truncation.matchedOmitted}건, 확인 필요 ${summary.truncation.needsReviewOmitted}건 생략).</p>`
      : '';

  return `<section class="chat-search-summary" data-chat-search-summary aria-label="맞춤 검색 결과 요약">
    <div class="chat-summary-counts">
      <span class="chat-summary-stat">조건 충족 <strong>${esc(counts.matched)}건</strong></span>
      <span class="chat-summary-stat">확인 필요 <strong>${esc(counts.needsReview)}건</strong></span>
      <span class="chat-summary-stat muted">제외 ${esc(counts.excluded)}건</span>
    </div>
    <p class="small muted">기준일 ${esc(dateText(summary.asOf))} · 모집공고일 ${esc(windowLabel)} · 분양가+필수 옵션 기준(세금·금융비용 별도)</p>
    ${statusNote}
    ${
      matchedList.length
        ? `<div class="chat-summary-group"><h4>조건 충족 공고</h4>${matchedList.map((n) => renderSearchSummaryNotice(n, 'matched')).join('')}</div>`
        : ''
    }
    ${
      reviewList.length
        ? `<div class="chat-summary-group"><h4>확인 필요 공고</h4>${reviewList.map((n) => renderSearchSummaryNotice(n, 'needsReview')).join('')}</div>`
        : ''
    }
    ${omittedNote}
    <div class="chat-summary-footer">
      <a class="text-button" href="#search">맞춤 검색 화면에서 자세히 보기 ${icon('arrow-right')}</a>
    </div>
  </section>`;
}

function renderSearchEditForm(reply, s) {
  const draft = s.editDraft;
  const sp = reply.searchProposal;
  const labels = { ...(sp.regionLabels ?? {}) };
  for (const opt of s.regionOptions ?? []) {
    if (opt?.code && opt?.name) labels[opt.code] = opt.name;
  }
  const availableToAdd = (s.regionOptions ?? []).filter((opt) => !draft.regionCodes.includes(opt.code));
  const budgetPreview = /^(?:0|[1-9][0-9]{0,19})$/.test(draft.budgetMaxWon.trim())
    ? formatBudgetWon(draft.budgetMaxWon.trim())
    : '원 단위 정수로 입력하세요.';
  const busy = s.decisionBusyReplyId === reply.id;

  return `<form class="chat-edit-form" data-chat-edit-form="${esc(reply.id)}" novalidate>
    <div class="chat-edit-field">
      <span class="chat-edit-label">희망 시·군·구 (공식 지역)</span>
      <div class="chat-edit-chips">
        ${
          draft.regionCodes.length
            ? draft.regionCodes
                .map(
                  (code) => `<span class="chat-region-chip editable">
                    ${esc(labels[code] || code)} <span class="code">${esc(code)}</span>
                    <button type="button" class="chat-chip-remove" data-chat-agent="edit-remove-region" data-code="${esc(code)}" aria-label="${esc(labels[code] || code)} 제거"${busy ? ' disabled' : ''}>${icon('x')}</button>
                  </span>`,
                )
                .join('')
            : '<span class="small muted">지역을 1곳 이상 선택해 주세요.</span>'
        }
      </div>
      ${
        s.regionOptionsLoading
          ? '<p class="small muted">공식 지역 목록을 불러오는 중입니다.</p>'
          : availableToAdd.length
            ? `<div class="chat-edit-region-add">
                <label class="sr-only" for="chat-edit-region-select">추가할 공식 지역</label>
                <select id="chat-edit-region-select" name="addRegion"${busy ? ' disabled' : ''}>
                  <option value="">공식 시·군·구 추가 선택</option>
                  ${availableToAdd
                    .map(
                      (opt) =>
                        `<option value="${esc(opt.code)}"${draft.selectedAddRegion === opt.code ? ' selected' : ''}>${esc(opt.name)} (${esc(opt.code)})</option>`,
                    )
                    .join('')}
                </select>
                <button type="button" class="action secondary compact" data-chat-agent="edit-add-region"${busy ? ' disabled' : ''}>지역 추가</button>
              </div>`
            : s.regionOptionsError
              ? `<p class="small muted">공식 지역 목록을 불러오지 못해 기존 제안 지역만 유지합니다.</p>`
              : ''
      }
    </div>

    <div class="chat-edit-field">
      <label class="chat-edit-label" for="chat-edit-budget">최대 예산 (원, 분양가+필수 옵션 기준)</label>
      <input id="chat-edit-budget" name="budgetMaxWon" type="text" inputmode="numeric" maxlength="20" value="${esc(draft.budgetMaxWon)}" autocomplete="off"${busy ? ' disabled' : ''}>
      <span class="small muted" data-chat-edit-budget-preview>${esc(budgetPreview)}</span>
    </div>

    ${draft.legacyArea ? `<p class="hold-note" role="status">${esc(legacyAreaNotice(draft.legacyArea))}</p>` : ''}
    <div class="chat-edit-row">
      <div class="chat-edit-field">
        <label class="chat-edit-label" for="chat-edit-area-min">희망 평형 최소 (선택, 전용 ㎡형)</label>
        <input id="chat-edit-area-min" name="areaClassMin" type="text" inputmode="numeric" maxlength="3" placeholder="예: 59" value="${esc(draft.areaClassMin)}" autocomplete="off"${busy ? ' disabled' : ''}>
      </div>
      <div class="chat-edit-field">
        <label class="chat-edit-label" for="chat-edit-area-max">희망 평형 최대 (선택, 전용 ㎡형)</label>
        <input id="chat-edit-area-max" name="areaClassMax" type="text" inputmode="numeric" maxlength="3" placeholder="예: 84" value="${esc(draft.areaClassMax)}" autocomplete="off"${busy ? ' disabled' : ''}>
      </div>
    </div>
    <p class="small muted">주택형의 주거전용면적 정수부(평형)로 찾고 양 끝 평형을 포함합니다. 공급면적은 결과에 부가 정보로 표시합니다.</p>

    <div class="chat-edit-row">
      <div class="chat-edit-field">
        <label class="chat-edit-label" for="chat-edit-move-start">입주 시작월 (선택, YYYY-MM)</label>
        <input id="chat-edit-move-start" name="moveInStart" type="text" maxlength="7" placeholder="예: 2027-01" value="${esc(draft.moveInStart)}" autocomplete="off"${busy ? ' disabled' : ''}>
      </div>
      <div class="chat-edit-field">
        <label class="chat-edit-label" for="chat-edit-move-end">입주 종료월 (선택, YYYY-MM)</label>
        <input id="chat-edit-move-end" name="moveInEnd" type="text" maxlength="7" placeholder="예: 2028-12" value="${esc(draft.moveInEnd)}" autocomplete="off"${busy ? ' disabled' : ''}>
      </div>
    </div>

    <label class="chat-edit-check">
      <input type="checkbox" name="includeClosed"${draft.includeClosed ? ' checked' : ''}${busy ? ' disabled' : ''}>
      <span>접수 종료 공고도 함께 보기</span>
    </label>

    ${s.editError ? `<p class="plan-error" role="alert">${esc(s.editError)}</p>` : ''}
    ${s.decisionError?.replyId === reply.id ? `<p class="plan-error" role="alert">${esc(errorText(s.decisionError.error))}</p>` : ''}

    <div class="chat-proposal-actions">
      <button type="submit" class="action primary compact"${busy ? ' disabled' : ''}>${busy ? '검색 실행 중' : '수정한 조건으로 공고 찾기'}</button>
      <button type="button" class="action secondary compact" data-chat-agent="cancel-edit"${busy ? ' disabled' : ''}>수정 닫기</button>
    </div>
  </form>`;
}

function renderSearchProposalCard(reply, s) {
  const sp = reply.searchProposal;
  if (!sp || !sp.conditions) return '';
  const cond = sp.confirmedConditions ?? sp.conditions;
  const status = sp.status ?? 'pending';
  const busy = s.decisionBusyReplyId === reply.id;
  const editing = status === 'pending' && s.editingReplyId === reply.id && Boolean(s.editDraft);
  // Q-53: 이전 공급면적 범위로 만든 카드는 읽을 수 있게 두되 그대로 실행하지 않는다(조건 수정 필요).
  const legacyArea = cond.supplyArea && !cond.exclusiveArea ? cond.supplyArea : null;
  const areaText = cond.exclusiveArea
    ? `전용 ${areaClassRangeLabel(cond.exclusiveArea)}`
    : legacyArea
      ? legacyAreaNotice(legacyArea)
      : '지정 안 함';
  const moveInText = cond.moveIn ? `${cond.moveIn.start}–${cond.moveIn.end}` : '지정 안 함';
  const titleText = status === 'pending' ? '이 조건으로 공고를 찾을까요?' : '탐색 조건 확인 카드';

  return `<section class="chat-proposal-card chat-search-proposal-card" data-search-proposal-status="${esc(status)}" aria-label="탐색 조건 확인 카드">
    <div class="chat-proposal-head">
      <strong>${icon('sliders-horizontal')}${esc(titleText)}</strong>
      ${badge(searchProposalStatusStyles[status] ?? 'unknown', status === 'confirmed' ? 'circle-check' : 'clock-3', searchProposalStatusLabels[status] ?? status)}
    </div>
    <div class="chat-proposal-body">
      ${
        editing
          ? renderSearchEditForm(reply, s)
          : `<dl class="chat-proposal-dl">
              <div>
                <dt>희망 시·군·구</dt>
                <dd class="chat-region-chips">${formatRegionList(cond.regionCodes, sp.regionLabels)}</dd>
              </div>
              <div>
                <dt>최대 예산</dt>
                <dd>${esc(formatBudgetWon(cond.budgetMaxWon))} <span class="small muted">(분양가+필수 옵션 기준 · 세금·금융비용 별도)</span></dd>
              </div>
              <div>
                <dt>희망 면적 (선택)</dt>
                <dd${legacyArea ? ' class="hold-note"' : ''}>${esc(areaText)}</dd>
              </div>
              <div>
                <dt>입주 시기 (선택)</dt>
                <dd>${esc(moveInText)}</dd>
              </div>
              <div>
                <dt>접수 종료 공고</dt>
                <dd>${cond.includeClosed ? '포함' : '제외'}</dd>
              </div>
            </dl>
            ${s.decisionError?.replyId === reply.id ? `<p class="plan-error" role="alert">${esc(errorText(s.decisionError.error))}</p>` : ''}
            ${
              status === 'pending'
                ? `<div class="chat-proposal-actions">
                    ${legacyArea
                      ? `<button type="button" class="action primary compact" data-chat-agent="edit-search" data-reply-id="${esc(reply.id)}"${busy ? ' disabled' : ''}>희망 평형으로 다시 입력</button>`
                      : `<button type="button" class="action primary compact" data-chat-agent="confirm-search" data-reply-id="${esc(reply.id)}"${busy ? ' disabled' : ''}>${busy && s.decisionBusyAction === 'confirm' ? '검색 실행 중' : '이 조건으로 공고 찾기'}</button>
                    <button type="button" class="action secondary compact" data-chat-agent="edit-search" data-reply-id="${esc(reply.id)}"${busy ? ' disabled' : ''}>조건 수정</button>`}
                    <button type="button" class="action secondary compact" data-chat-agent="reject-search" data-reply-id="${esc(reply.id)}"${busy ? ' disabled' : ''}>${busy && s.decisionBusyAction === 'reject' ? '처리 중' : '거절'}</button>
                    <button type="button" class="text-button" data-chat-agent="cancel-search" data-reply-id="${esc(reply.id)}"${busy ? ' disabled' : ''}>취소</button>
                  </div>`
                : status === 'rejected'
                  ? '<p class="chat-proposal-note">거절되어 맞춤 검색을 실행하지 않았습니다.</p>'
                  : status === 'cancelled'
                    ? '<p class="chat-proposal-note">취소되어 맞춤 검색을 실행하지 않았습니다.</p>'
                    : renderSearchSummaryCard(sp.resultSummary)
            }`
      }
    </div>
  </section>`;
}

function renderProfileProposalCard(reply) {
  const pp = reply.profileProposal;
  if (!pp || !pp.changeId) return '';
  const status = pp.status ?? 'pending';
  const patchEntries = Object.entries(pp.patch ?? {});
  return `<section class="chat-proposal-card chat-profile-proposal-card" data-profile-proposal-status="${esc(status)}" aria-label="공유 프로필 변경안">
    <div class="chat-proposal-head chat-proposal-head-profile">
      <strong>${icon('user-round')}공유 프로필 변경안</strong>
      ${badge(profileProposalStatusStyles[status] ?? 'unknown', status === 'approved' ? 'circle-check' : 'clock-3', profileProposalStatusLabels[status] ?? status)}
    </div>
    <div class="chat-proposal-body">
      <dl class="chat-proposal-dl">
        ${patchEntries
          .map(
            ([key, val]) => `<div>
              <dt>${esc(profileFieldLabels[key] ?? key)}</dt>
              <dd>${esc(formatProfilePatchValue(key, pp.previous?.[key]))} → <strong>${esc(formatProfilePatchValue(key, val))}</strong></dd>
            </div>`,
          )
          .join('')}
      </dl>
      ${pp.reason ? `<p class="small muted">사유: ${esc(pp.reason)}</p>` : ''}
      <p class="chat-proposal-note">공유 프로필은 O-3(공유 프로필 변경 검토)에서 직접 승인하기 전까지 바뀌지 않습니다.</p>
      <div class="chat-proposal-actions">
        <button type="button" class="action secondary compact" data-chat-agent="review-profile" data-reply-id="${esc(reply.id)}" data-change-id="${esc(pp.changeId)}">${status === 'pending' ? 'O-3에서 검토·승인하기' : 'O-3 변경 내역 보기'}</button>
      </div>
    </div>
  </section>`;
}

function renderChatRecommendations(reply, s) {
  const result = reply.recommendations;
  if (!isChatRecommendationResult(result) || result.status === 'unavailable') {
    return `<section class="chat-recommendations" aria-label="추천 청약">
      <p class="small muted" role="status">${s.loading ? '추천 공고를 다시 확인하고 있습니다.' : '추천 공고를 확인하지 못했습니다.'}</p>
      ${s.error ? `<p class="small muted">${esc(errorText(s.error))}</p>` : ''}
      <button class="text-button" type="button" data-chat-view="reload-chat"${s.loading ? ' disabled' : ''}>추천 공고 다시 조회</button>
    </section>`;
  }
  const { notices } = result;
  const budget = reply.recommendationConditions?.salePriceBudgetMaxWon;
  const budgetLabel = typeof budget === 'string' && /^(?:0|[1-9][0-9]{0,19})$/.test(budget) ? ` · 분양가 예산 ${won(budget)}` : '';
  return `<section class="chat-recommendations" aria-label="추천 청약">
    <h3>조건에 맞는 청약 공고</h3>
    <p class="small muted">청약홈 API · ${esc(recommendationPublicationLabel(result))}${esc(budgetLabel)}</p>
    ${s.recommendationStartError?.replyId === reply.id ? `<p class="plan-error" role="alert">${esc(s.recommendationStartError.message)}</p>` : ''}
    ${notices.length ? `<div class="chat-list-grid">
      ${notices.map(notice => recommendationCard(notice, s.recommendationModels, Boolean(s.recommendationStarting),
        s.recommendationStarting, reply.id)).join('')}
    </div>` : ''}
    ${result.status === 'partial' ? `<p class="small muted">${notices.length
      ? '일부 공고의 조건을 확인하지 못해 확인된 공고만 보여 드립니다.'
      : '확인된 자료에서는 조건에 맞는 주택형을 찾지 못했습니다. 일정이나 가격이 확인되지 않은 공고가 있을 수 있습니다.'}</p>` : ''}
    ${result.status === 'ready' && !notices.length ? '<p class="small muted">조회 범위에서 조건에 맞는 주택형이 없습니다.</p>' : ''}
  </section>`;
}

function renderAgentReplyMarkup(reply, s) {
  if (!reply || typeof reply !== 'object') return '';
  if (reply.status === 'queued' || reply.status === 'leased') {
    return `<div class="chat-agent-pending" data-chat-item="reply:${esc(reply.id)}" data-agent-reply="${esc(reply.status)}" data-reply-id="${esc(reply.id)}" role="status">
      ${icon('loader-circle', 'spin')}
      <span>AI 응답 작성 중</span>
      <code class="chat-agent-model">${esc(reply.model)}</code>
    </div>`;
  }
  // rejected · failed · expired 상태에서는 '작성 중'을 표시하지 않고 규칙 기반 응답만 유지한다(A-58).
  if (reply.status !== 'answered' || !reply.answer) return '';

  const citations =
    Array.isArray(reply.citations) && reply.citations.length
      ? `<ul class="chat-agent-citations" aria-label="근거 표시">${reply.citations
          .map((c) => `<li>${esc(c.label)}</li>`)
          .join('')}</ul>`
      : '';

  const lookupShortcut = reply.lookupQuery?.query
    ? `<div class="chat-agent-inline-actions">
        <button type="button" class="action secondary compact" data-chat-agent="run-lookup" data-query="${esc(reply.lookupQuery.query)}" data-mode="${esc(reply.lookupQuery.mode || 'auto')}">${icon('arrow-up-right')}공고 회차 보기</button>
      </div>`
    : '';

  return `<article class="chat-agent-card" data-chat-item="reply:${esc(reply.id)}" data-agent-reply="answered" data-reply-id="${esc(reply.id)}" aria-label="AI 응답">
    <header class="chat-agent-meta">
      <div class="chat-agent-title-group">
        <span class="chat-agent-badge">AI 응답</span>
        <code class="chat-agent-model">${esc(reply.model)}</code>
      </div>
      ${reply.completedAt ? `<time datetime="${esc(reply.completedAt)}">${esc(formatStamp(reply.completedAt, true))}</time>` : ''}
    </header>
    <div class="chat-bubble-body">${renderMultiline(reply.answer)}</div>
    ${citations}
    ${reply.intent === 'recommendations'
      ? renderChatRecommendations(reply, s)
      : lookupShortcut + renderSearchProposalCard(reply, s) + renderProfileProposalCard(reply)}
  </article>`;
}

function renderTimelineList(s) {
  const timeline = mergedTimeline(s.messages, s.analyses);
  const msgIds = new Set(s.messages.map((m) => m.id));
  const replyAfterAssistant = new Map();
  const replyAfterUser = new Map();
  for (const m of s.messages) {
    const ar = m.agentReply;
    if (!ar) continue;
    if (ar.assistantMessageId && msgIds.has(ar.assistantMessageId)) {
      replyAfterAssistant.set(ar.assistantMessageId, ar);
    } else {
      replyAfterUser.set(m.id, ar);
    }
  }

  return timeline
    .map((item) => {
      if (item.kind !== 'message') return timelineItemMarkup(item);
      const m = item.data;
      const attached = m.role === 'assistant' ? replyAfterAssistant.get(m.id) : replyAfterUser.get(m.id);
      const awaitingReply = attached?.status === 'queued' || attached?.status === 'leased';
      const base = m.role === 'assistant' && attached?.intent === 'recommendations' && attached.status === 'answered'
        ? '' : timelineItemMarkup(item, awaitingReply);
      return attached ? base + renderAgentReplyMarkup(attached, s) : base;
    })
    .join('');
}

function timelineItemMarkup(item, awaitingReply = false) {
  if (item.kind === 'message') {
    const m = item.data;
    const isUser = m.role === 'user';
    const content = !isUser && awaitingReply &&
      m.content.startsWith('공고명이나 10자리 공고번호를 입력하시면 게시된 청약홈 공유 색인에서')
      ? '지역과 분양가 예산을 알려 주면 조건에 맞는 공고를 찾아볼 수 있습니다. 공고명이나 번호로도 찾을 수 있습니다.'
      : m.content;
    return `<article class="chat-bubble ${isUser ? 'chat-bubble-user' : 'chat-bubble-assistant'}" data-chat-item="message:${esc(m.id)}">
      <header class="chat-bubble-meta">
        <strong>${isUser ? '나' : 'HomeCierge'}</strong>
        <time datetime="${esc(m.createdAt)}">${esc(formatStamp(m.createdAt, true))}</time>
      </header>
      <div class="chat-bubble-body">${renderMultiline(content)}</div>
    </article>`;
  }
  const a = item.data;
  const runHref = a.latestRunId ? `#run/${esc(a.analysisId)}/${esc(a.latestRunId)}` : null;
  const details = [
    a.noticeNo ? `공고 ${a.noticeNo}` : null,
    a.edition ? `공고일 ${dateText(a.edition)}` : null,
    a.houseType ? analysisAreaLine(a) : a.modelNo ? `모델 ${a.modelNo}` : null,
  ].filter(Boolean);
  return `<article class="chat-analysis-card" data-chat-item="analysis:${esc(a.analysisId)}" aria-label="연결된 분석">
    <div class="chat-analysis-top">
      <div>
        <span class="chat-analysis-eyebrow">${icon('building-2')}연결된 분석</span>
        <h3>${esc(a.title)}</h3>
      </div>
      ${analysisStatusBadge(a)}
    </div>
    ${details.length ? `<p class="chat-analysis-meta">${esc(details.join(' · '))}</p>` : ''}
    <div class="chat-analysis-foot">
      <time class="small muted" datetime="${esc(a.updatedAt)}">갱신 ${esc(formatStamp(a.updatedAt, true))}</time>
      ${
        runHref
          ? `<a class="action secondary compact" href="${runHref}">결과 열기 ${icon('arrow-right')}</a>`
          : '<span class="small muted">실행 접수 전</span>'
      }
    </div>
  </article>`;
}

function chatDetailMarkup(s) {
  // 세션 복원 직후 경로 진입 전에도 렌더될 수 있으므로 채팅이 없으면 불러오는 중으로 표시한다.
  if (!s.chat && !s.error) {
    return `<div class="empty-state">${mascot('searching', { size: 60, className: 'state-mascot' })}<h3>채팅을 불러오는 중입니다.</h3></div>`;
  }
  if (s.error && !s.chat) {
    const isNotFound = s.error.code === 'chat_not_found' || s.error.code === 'invalid_chat_input';
    return `<div class="empty-state">
      ${icon(isNotFound ? 'circle-help' : 'triangle-alert')}
      <h1>${isNotFound ? '채팅을 찾을 수 없습니다.' : '채팅을 불러오지 못했습니다.'}</h1>
      <p>${esc(errorText(s.error))}</p>
      <div class="chat-empty-actions">
        <a class="action primary" href="#home">채팅 홈으로</a>
        ${!isNotFound ? '<button type="button" class="action secondary" data-chat-view="reload-chat">다시 조회</button>' : ''}
      </div>
    </div>`;
  }
  const chat = s.chat;
  const hasTimeline = s.messages.length > 0 || s.analyses.length > 0;
  return `<div class="chat-page-wrap chat-detail-wrap">
    <header class="chat-detail-header">
      <div class="chat-header-main">
        <a class="text-button compact-back" href="#home">${icon('arrow-left')}채팅 홈</a>
        ${
          s.editingTitle
            ? `<form id="chat-rename-form" class="chat-rename-form" novalidate>
                <label class="sr-only" for="chat-title-input">채팅 제목</label>
                <input id="chat-title-input" name="title" type="text" maxlength="200" value="${esc(s.titleDraft)}" autocomplete="off" ${s.renaming ? 'disabled' : ''}>
                <button type="submit" class="action primary compact" ${s.renaming ? 'disabled' : ''}>${icon('check')}저장</button>
                <button type="button" class="action secondary compact" data-chat-view="cancel-rename" ${s.renaming ? 'disabled' : ''}>취소</button>
              </form>`
            : `<div class="chat-title-bar">
                <h1 id="page-heading">${esc(chat.title)}</h1>
                <button type="button" class="action secondary compact" data-chat-view="start-rename">제목 변경</button>
              </div>`
        }
        ${s.renameError ? `<p class="plan-error" role="alert">${esc(s.renameError)}</p>` : ''}
        <p class="chat-header-meta">
          <span>최근 활동 ${esc(formatStamp(chat.lastActivityAt))}</span>
          <span>연결된 분석 ${esc(s.analyses.length)}건</span>
          <span>메시지 ${esc(s.messages.length)}건</span>
        </p>
      </div>
    </header>

    <section class="chat-thread-panel" aria-label="대화 및 분석 시간순 기록">
      <div class="chat-timeline" id="chat-timeline" role="region" aria-label="채팅 기록" tabindex="0">
        ${
          hasTimeline
            ? renderTimelineList(s)
            : `<div class="empty-state compact-empty">${icon('message-square')}<h3>대화를 시작해 보세요.</h3><p>희망 지역과 분양가 예산을 말해 보세요. 접수 중이거나 예정된 공고를 찾아봅니다.</p></div>`
        }
        ${s.lookup?.notices?.length ? `<div class="chat-agent-inline-actions">
          <button type="button" class="action secondary compact" data-chat-view="open-lookup-result">${icon('arrow-up-right')}조회한 공고 회차 보기</button>
        </div>` : ''}
      </div>
      <form id="chat-message-form" class="chat-composer-card compact-composer" novalidate>
        <label class="sr-only" for="chat-message-input">채팅 메시지 입력</label>
        <textarea id="chat-message-input" name="message" rows="2" maxlength="800" placeholder="예: 광진구에서 7억 이하로 접수 예정인 청약 찾아줘" ${s.sendingMessage ? 'disabled' : ''}>${esc(s.messageDraft)}</textarea>
        ${s.messageError ? `<p class="plan-error" role="alert">${esc(s.messageError)}</p>` : ''}
        <div class="chat-composer-foot">
          <span class="small muted">Enter 전송 · Shift+Enter 줄바꿈</span>
          <button type="submit" class="action primary compact" ${s.sendingMessage ? 'disabled' : ''}>${icon('send')}${s.sendingMessage ? '전송 중' : '전송'}</button>
        </div>
      </form>
    </section>
  </div>`;
}

function standaloneLookupMarkup(s) {
  return `<div class="chat-page-wrap">
    <header class="chat-detail-header">
      <div class="chat-header-main">
        <a class="text-button compact-back" href="${s.lookupChatId ? `#chat/${esc(s.lookupChatId)}` : '#home'}">${icon('arrow-left')}${s.lookupChatId ? '채팅으로 돌아가기' : '채팅 홈'}</a>
        <h1 id="page-heading">공고 찾기</h1>
        <p class="chat-header-meta">공고명이나 공고번호로 같은 이름의 회차를 구분해 선택한 뒤 주택형 선택과 분석 시작으로 이어집니다.</p>
      </div>
    </header>
    <div class="standalone-lookup-wrap">
      ${lookupPanelMarkup(s)}
    </div>
  </div>`;
}

function initialState() {
  return {
    routeKind: 'chat',
    chatId: null,
    chat: null,
    messages: [],
    analyses: [],
    loading: false,
    error: null,
    editingTitle: false,
    titleDraft: '',
    renaming: false,
    renameError: '',
    messageDraft: '',
    sendingMessage: false,
    messageError: '',
    pendingMessageKey: null,
    recommendationModels: new Map(),
    recommendationStarting: null,
    recommendationStartError: null,
    lookupMode: 'auto',
    lookupChatId: null,
    lookupQuery: '',
    lookupLoading: false,
    lookupError: null,
    lookupFormError: '',
    lookup: null,
    lookupReceivedAt: null,
    selectedKey: null,
    creatingChat: false,
    pendingNewChatKey: null,
    pendingNewMsgKey: null,
    decisionBusyReplyId: null,
    decisionBusyAction: null,
    decisionError: null,
    editingReplyId: null,
    editDraft: null,
    editError: '',
    regionOptions: null,
    regionOptionsLoading: false,
    regionOptionsError: null,
  };
}

export function createChatView({ root, render, announce, user, navigate, openAuth, openNoticeModels, onOpenChat, onOpenLookup, onReviewProfileChange, onChatsChanged, onStartRecommendation }) {
  let s = initialState();
  let generation = 0;
  let detailController = null;
  let lookupController = null;
  let decisionController = null;
  let pollTimer = null;
  let renderedTimeline = null;
  let followedTurn = null;

  function stopFollowingOnScroll() {
    if (!followedTurn || renderedTimeline?.state !== s) return;
    const { element, scrollTop } = renderedTimeline;
    if (!element.isConnected) return;
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
    if (Math.abs(element.scrollTop - Math.min(scrollTop, maxScroll)) > 1) followedTurn = null;
  }

  root.addEventListener('scroll', (event) => {
    if (event.target === renderedTimeline?.element) stopFollowingOnScroll();
  }, true);

  function captureTimeline() {
    if (renderedTimeline?.state !== s || !renderedTimeline.element.isConnected) return null;
    stopFollowingOnScroll();
    const { element } = renderedTimeline;
    const top = element.getBoundingClientRect().top;
    const item = [...element.children].find((child) => child.dataset.chatItem && child.getBoundingClientRect().bottom > top);
    return {
      state: s,
      scrollTop: element.scrollTop,
      anchor: item?.dataset.chatItem,
      offset: item ? item.getBoundingClientRect().top - top : 0,
    };
  }

  function restoreTimeline(snapshot) {
    const element = root.querySelector('#chat-timeline');
    if (!element) {
      renderedTimeline = null;
      return;
    }
    const itemFor = (key) => key && element.querySelector(`[data-chat-item="${CSS.escape(key)}"]`);
    const top = element.getBoundingClientRect().top;
    if (snapshot?.state === s) {
      const anchor = itemFor(snapshot.anchor);
      if (anchor) element.scrollTop += anchor.getBoundingClientRect().top - top - snapshot.offset;
      else element.scrollTop = snapshot.scrollTop;
    } else {
      // 새로 열면 저장된 최신 질문부터 본다. 다른 채팅의 위치나 추적 상태를 가져오지 않는다.
      const userIndex = s.messages.findLastIndex((message) => message.role === 'user');
      const assistant = s.messages[userIndex + 1];
      followedTurn = userIndex < 0 ? null : {
        userId: s.messages[userIndex].id,
        assistantId: assistant?.role === 'assistant' ? assistant.id : null,
        shown: false,
      };
    }
    if (followedTurn?.userId) {
      const question = itemFor('message:' + followedTurn.userId);
      const reply = s.messages.find((message) => message.id === followedTurn.userId)?.agentReply;
      const pending = reply?.status === 'queued' || reply?.status === 'leased' ||
        (followedTurn.loadingRecommendations && !reply?.recommendations);
      if (question && (!followedTurn.shown || !pending)) {
        const answer = (reply && itemFor('reply:' + reply.id)) ||
          (followedTurn.assistantId && itemFor('message:' + followedTurn.assistantId));
        const questionTop = question.getBoundingClientRect().top;
        const answerRect = answer?.getBoundingClientRect();
        const firstCardTitle = answer?.querySelector('.home-recommendation h3');
        // 첫 공고 제목을 보이게 하는 데 필요한 만큼만 이동해 질문과 답변을 최대한 함께 표시한다.
        const introBottom = firstCardTitle ? firstCardTitle.getBoundingClientRect().bottom + 8 :
          answerRect ? answerRect.top + Math.min(answerRect.height, 160, element.clientHeight / 2) : questionTop;
        const revealTop = Math.max(questionTop, introBottom - element.clientHeight);
        element.scrollTop += revealTop - top;
        followedTurn.shown = true;
      }
      if (!pending) followedTurn = null;
    }
    renderedTimeline = { element, state: s, scrollTop: element.scrollTop };
  }

  function syncKeyboardViewport() {
    const viewport = window.visualViewport;
    // 모바일 키보드가 레이아웃을 그대로 두고 보이는 높이만 줄인 경우를 처리한다.
    const isOpen = root.querySelector('#chat-message-input:focus') &&
      viewport?.scale === 1 && window.innerHeight - viewport.height > 100;
    root.classList.toggle('chat-keyboard-open', Boolean(isOpen));
    if (isOpen) root.style.setProperty('--chat-visible-height', `${viewport.height}px`);
    else root.style.removeProperty('--chat-visible-height');
  }

  window.visualViewport?.addEventListener('resize', syncKeyboardViewport);
  root.addEventListener('focusin', syncKeyboardViewport);
  root.addEventListener('focusout', () => requestAnimationFrame(syncKeyboardViewport));

  function clearPoll() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function hasPendingAgentReplies() {
    return (
      s.routeKind === 'chat' &&
      Boolean(s.chatId) &&
      s.messages.some((m) => m.agentReply && (m.agentReply.status === 'queued' || m.agentReply.status === 'leased'))
    );
  }

  function scheduleAgentPoll() {
    clearPoll();
    if (!hasPendingAgentReplies() || document.hidden || s.sendingMessage || Boolean(s.decisionBusyReplyId) || s.error) {
      return;
    }
    const targetChatId = s.chatId;
    const token = generation;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (token === generation && s.chatId === targetChatId && hasPendingAgentReplies() && !document.hidden && !detailController) {
        void loadChatDetail(targetChatId, { silent: true });
      }
    }, AGENT_POLL_MS);
  }

  function abortAll() {
    clearPoll();
    detailController?.abort();
    detailController = null;
    lookupController?.abort();
    lookupController = null;
    decisionController?.abort();
    decisionController = null;
  }

  function reset() {
    ++generation;
    abortAll();
    s = initialState();
    followedTurn = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && hasPendingAgentReplies() && !detailController) {
      scheduleAgentPoll();
    }
  });

  function applyLookupResult(lookup, lookupError = null) {
    s.lookup = lookup ?? null;
    s.lookupReceivedAt = lookup && !lookupError ? Date.now() : null;
    s.lookupError = lookupError ? (typeof lookupError === 'string' ? { code: lookupError } : lookupError) : null;
    if (lookup?.query) {
      s.lookupQuery = lookup.query.raw;
      s.lookupMode = lookup.query.mode;
    }
    const notices = lookup?.notices ?? [];
    if (!notices.length) {
      s.selectedKey = null;
    } else if (!notices.some((n) => noticeKey(n) === s.selectedKey)) {
      s.selectedKey = noticeKey(notices[0]);
    }
  }

  async function loadChatDetail(chatId, { silent = false } = {}) {
    const owner = user();
    if (!owner) return;
    const token = generation;
    const ownerId = owner.id;
    clearPoll();
    detailController?.abort();
    const controller = new AbortController();
    detailController = controller;
    const current = () => token === generation && user()?.id === ownerId &&
      detailController === controller && s.chatId === chatId;
    if (!silent) {
      s.loading = true;
      s.error = null;
      render();
    }
    try {
      const detail = await api.getChat(chatId, controller.signal);
      if (!current()) return;
      if (detail.chat.chatId !== chatId) throw new Error('invalid_chat_response');
      s.chat = detail.chat;
      s.messages = detail.messages;
      s.analyses = detail.analyses;
      if (!s.editingTitle) s.titleDraft = detail.chat.title;
      s.error = null;
    } catch (error) {
      if (error?.name === 'AbortError' || !current()) return;
      if (!silent) s.error = error;
    } finally {
      if (current()) {
        detailController = null;
        if (!silent) s.loading = false;
        render();
        scheduleAgentPoll();
      }
    }
  }

  function findAgentReply(replyId) {
    for (const m of s.messages) {
      if (m.agentReply?.id === replyId) return m.agentReply;
    }
    return null;
  }

  function recommendationFor(replyId, key) {
    const reply = findAgentReply(replyId);
    if (reply?.status !== 'answered' || reply.intent !== 'recommendations' ||
      !isChatRecommendationResult(reply.recommendations)) return null;
    return reply.recommendations.notices.find(notice => recommendationId(notice, replyId) === key) ?? null;
  }

  async function startRecommendation(replyId, key) {
    const ownerId = user()?.id;
    const chatId = s.chat?.chatId;
    if (!ownerId || !chatId || s.routeKind !== 'chat' || s.recommendationStarting) return;
    const notice = recommendationFor(replyId, key);
    if (!notice) return;
    const token = generation;
    const current = () => token === generation && user()?.id === ownerId && s.chatId === chatId;
    s.recommendationStarting = key;
    s.recommendationStartError = null;
    render();
    try {
      await onStartRecommendation(recommendationInput(notice, s.recommendationModels, replyId), chatId);
    } catch (error) {
      if (current()) s.recommendationStartError = { replyId, message: errorText(error) };
    } finally {
      if (current()) {
        s.recommendationStarting = null;
        render();
      }
    }
  }

  function updateAgentReply(updatedReply, resultMessage) {
    if (updatedReply?.id) {
      s.messages = s.messages.map((m) =>
        m.agentReply?.id === updatedReply.id ? { ...m, agentReply: updatedReply } : m,
      );
    }
    if (resultMessage?.id && !s.messages.some((m) => m.id === resultMessage.id)) {
      s.messages = [...s.messages, resultMessage];
      if (s.chat && resultMessage.createdAt) {
        s.chat = { ...s.chat, lastActivityAt: resultMessage.createdAt, messageCount: s.messages.length };
      }
    }
  }

  async function ensureRegionOptions() {
    if (s.regionOptions || s.regionOptionsLoading) return;
    const token = generation;
    const ownerId = user()?.id;
    s.regionOptionsLoading = true;
    s.regionOptionsError = null;
    render();
    try {
      const data = await api.listSearchRegions();
      if (token !== generation || user()?.id !== ownerId) return;
      s.regionOptions = Array.isArray(data?.regions) ? data.regions : [];
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.regionOptionsError = error;
    } finally {
      if (token === generation && user()?.id === ownerId) {
        s.regionOptionsLoading = false;
        render();
      }
    }
  }

  function openInlineEdit(replyId) {
    const reply = findAgentReply(replyId);
    const cond = reply?.searchProposal?.conditions;
    if (!cond || reply.searchProposal.status !== 'pending') return;
    s.editingReplyId = replyId;
    s.editError = '';
    s.decisionError = null;
    s.editDraft = {
      regionCodes: [...(cond.regionCodes ?? [])],
      budgetMaxWon: String(cond.budgetMaxWon ?? ''),
      areaClassMin: Number.isSafeInteger(cond.exclusiveArea?.min) ? String(cond.exclusiveArea.min) : '',
      areaClassMax: Number.isSafeInteger(cond.exclusiveArea?.max) ? String(cond.exclusiveArea.max) : '',
      // 이전 공급면적 값은 평형으로 옮기지 않고 안내만 한다.
      legacyArea: cond.supplyArea && !cond.exclusiveArea ? cond.supplyArea : null,
      moveInStart: cond.moveIn?.start ? String(cond.moveIn.start) : '',
      moveInEnd: cond.moveIn?.end ? String(cond.moveIn.end) : '',
      includeClosed: Boolean(cond.includeClosed),
      selectedAddRegion: '',
    };
    render();
    void ensureRegionOptions();
  }

  async function submitSearchDecision(replyId, decision, conditions = undefined) {
    const owner = user();
    if (!owner || !s.chat || s.decisionBusyReplyId) return;
    const token = generation;
    const ownerId = owner.id;
    decisionController?.abort();
    decisionController = new AbortController();
    s.decisionBusyReplyId = replyId;
    s.decisionBusyAction = decision;
    s.decisionError = null;
    s.editError = '';
    render();
    try {
      const data = await api.decideChatSearchProposal(
        s.chat.chatId,
        replyId,
        { decision, conditions },
        decisionController.signal,
      );
      if (token !== generation || user()?.id !== ownerId) return;
      updateAgentReply(data.agentReply, data.resultMessage);
      if (s.editingReplyId === replyId) {
        s.editingReplyId = null;
        s.editDraft = null;
      }
      onChatsChanged?.();
      announce(
        decision === 'confirm'
          ? '확인한 조건으로 맞춤 검색을 실행했습니다.'
          : decision === 'reject'
            ? '탐색 조건 확인을 거절했습니다.'
            : '탐색 조건 확인을 취소했습니다.',
      );
    } catch (error) {
      if (error?.name === 'AbortError' || token !== generation || user()?.id !== ownerId) return;
      s.decisionError = { replyId, error };
    } finally {
      if (token === generation && user()?.id === ownerId) {
        decisionController = null;
        s.decisionBusyReplyId = null;
        s.decisionBusyAction = null;
        render();
        scheduleAgentPoll();
      }
    }
  }

  function submitInlineEdit(replyId) {
    const draft = s.editDraft;
    if (!draft || s.editingReplyId !== replyId) return;
    if (!draft.regionCodes.length) {
      s.editError = '희망 시·군·구를 1곳 이상 선택해 주세요.';
      render();
      return;
    }
    const budget = draft.budgetMaxWon.trim();
    if (!/^(?:0|[1-9][0-9]{0,19})$/.test(budget)) {
      s.editError = '최대 예산은 원 단위 정수로 입력해 주세요. (예: 700000000)';
      render();
      return;
    }
    const conditions = {
      regionCodes: [...draft.regionCodes],
      budgetMaxWon: budget,
      includeClosed: Boolean(draft.includeClosed),
    };
    const areaMin = draft.areaClassMin.trim();
    const areaMax = draft.areaClassMax.trim();
    const areaPattern = /^[1-9][0-9]{0,2}$/;
    if (areaMin || areaMax) {
      if (!areaMin || !areaMax || !areaPattern.test(areaMin) || !areaPattern.test(areaMax) || Number(areaMin) > Number(areaMax)) {
        s.editError = '희망 평형은 최소·최대 모두 1~999 사이의 정수 ㎡형으로 입력하고 최소값이 최대값 이하여야 합니다.';
        render();
        return;
      }
      conditions.exclusiveArea = { basis: 'exclusive_area_class', min: Number(areaMin), max: Number(areaMax) };
    }
    const moveStart = draft.moveInStart.trim();
    const moveEnd = draft.moveInEnd.trim();
    const monthPattern = /^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])$/;
    if (moveStart || moveEnd) {
      if (!moveStart || !moveEnd || !monthPattern.test(moveStart) || !monthPattern.test(moveEnd) || moveStart > moveEnd) {
        s.editError = '입주 시기는 시작월·종료월 모두 YYYY-MM 형식으로 입력하고 시작월이 종료월 이하여야 합니다.';
        render();
        return;
      }
      conditions.moveIn = { start: moveStart, end: moveEnd };
    }
    void submitSearchDecision(replyId, 'confirm', conditions);
  }

  async function runLookup(queryText, mode) {
    const owner = user();
    if (!owner) {
      openAuth();
      return;
    }
    const trimmed = String(queryText ?? '').trim();
    if (!trimmed) {
      s.lookupFormError = mode === 'number' ? '공고번호 숫자를 입력해 주세요.' : '공고명 또는 공고번호를 입력해 주세요.';
      render();
      return;
    }
    if (mode === 'number' && !/^[0-9]{1,10}$/.test(trimmed.replace(/[\s-]+/g, ''))) {
      s.lookupFormError = '공고번호는 최대 10자리 숫자로 입력해 주세요.';
      render();
      return;
    }
    const token = generation;
    const ownerId = owner.id;
    lookupController?.abort();
    lookupController = new AbortController();
    s.lookupFormError = '';
    s.lookupLoading = true;
    s.lookupError = null;
    render();
    try {
      const result = await api.lookupNotices({ q: trimmed, mode }, lookupController.signal);
      if (token !== generation || user()?.id !== ownerId) return;
      applyLookupResult(result, null);
      announce(
        result.counts.matched > 0
          ? `공고 ${result.counts.matched}건을 찾았습니다.`
          : '조회 범위 안에서 일치하는 공고를 찾지 못했습니다.',
      );
    } catch (error) {
      if (error?.name === 'AbortError' || token !== generation || user()?.id !== ownerId) return;
      s.lookup = null;
      s.selectedKey = null;
      s.lookupError = error;
    } finally {
      if (token === generation && user()?.id === ownerId) {
        s.lookupLoading = false;
        render();
      }
    }
  }

  async function submitRename() {
    const owner = user();
    if (!owner || !s.chat || s.renaming) return;
    const trimmed = s.titleDraft.trim();
    if (!trimmed || Array.from(trimmed).length > 200) {
      s.renameError = '채팅 제목은 1~200자 이내로 입력해 주세요.';
      render();
      return;
    }
    const token = generation;
    const ownerId = owner.id;
    s.renaming = true;
    s.renameError = '';
    render();
    try {
      const updated = await api.renameChat(s.chat.chatId, trimmed);
      if (token !== generation || user()?.id !== ownerId) return;
      s.chat = { ...s.chat, title: updated.chat.title, updatedAt: updated.chat.updatedAt, lastActivityAt: updated.chat.lastActivityAt };
      s.titleDraft = updated.chat.title;
      s.editingTitle = false;
      s.renaming = false;
      onChatsChanged?.();
      announce('채팅 제목을 변경했습니다.');
      render();
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.renaming = false;
      s.renameError = errorText(error);
      render();
    }
  }

  async function submitMessage() {
    const owner = user();
    if (!owner || !s.chat || s.sendingMessage) return;
    const text = s.messageDraft.trim();
    if (!text) {
      s.messageError = '공고명, 공고번호 또는 질문을 입력해 주세요.';
      render();
      return;
    }
    if (Array.from(text).length > 800) {
      s.messageError = '메시지는 800자 이내로 입력해 주세요.';
      render();
      return;
    }
    const token = generation;
    const ownerId = owner.id;
    // 새 턴을 기록하는 동안 이전 목록 응답이 도착해도 메시지를 덮어쓰지 않게 한다.
    clearPoll();
    detailController?.abort();
    detailController = null;
    s.loading = false;
    s.sendingMessage = true;
    s.messageError = '';
    s.pendingMessageKey ??= crypto.randomUUID();
    const follow = { userId: null, assistantId: null, shown: false };
    followedTurn = follow;
    if (renderedTimeline?.state === s) renderedTimeline.scrollTop = renderedTimeline.element.scrollTop;
    render();
    try {
      const reply = await api.sendChatMessage(s.chat.chatId, {
        requestId: s.pendingMessageKey,
        message: text,
        mode: 'auto',
      });
      if (token !== generation || user()?.id !== ownerId) return;
      s.pendingMessageKey = null;
      s.messageDraft = '';
      s.sendingMessage = false;
      const appendUnique = (msg) => {
        if (msg && !s.messages.some((m) => m.id === msg.id)) s.messages.push(msg);
      };
      const userMsg = reply.userMessage
        ? { ...reply.userMessage, agentReply: reply.userMessage.agentReply ?? reply.agentReply ?? null }
        : null;
      appendUnique(userMsg);
      appendUnique(reply.assistantMessage);
      follow.userId = userMsg?.id ?? null;
      follow.assistantId = reply.assistantMessage?.id ?? null;
      follow.loadingRecommendations = userMsg?.agentReply?.status === 'answered' &&
        userMsg.agentReply.intent === 'recommendations' && !userMsg.agentReply.recommendations;
      if (reply.assistantMessage?.createdAt) {
        s.chat = { ...s.chat, lastActivityAt: reply.assistantMessage.createdAt, messageCount: s.messages.length };
      }
      if (reply.action === 'lookup') {
        applyLookupResult(reply.lookup, reply.lookupError);
      }
      onChatsChanged?.();
      announce('응답을 기록했습니다.');
      render();
      if (follow.loadingRecommendations) {
        void loadChatDetail(s.chat.chatId, { silent: true }).finally(() => {
          if (followedTurn === follow) followedTurn = null;
        });
      } else scheduleAgentPoll();
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.sendingMessage = false;
      if (followedTurn === follow) followedTurn = null;
      if (error?.code !== 'backend_unavailable') s.pendingMessageKey = null;
      s.messageError = errorText(error);
      render();
      scheduleAgentPoll();
    }
  }

  async function openLookupInNewChat() {
    const owner = user();
    if (!owner || !s.lookup || s.creatingChat) return;
    const token = generation;
    const ownerId = owner.id;
    s.creatingChat = true;
    s.pendingNewChatKey ??= crypto.randomUUID();
    s.pendingNewMsgKey ??= crypto.randomUUID();
    render();
    try {
      const q = s.lookup.query.raw;
      const mode = s.lookup.query.mode;
      const created = await api.createChat({
        requestId: s.pendingNewChatKey,
        title: Array.from(q).slice(0, 60).join('') || '새 채팅',
      });
      if (token !== generation || user()?.id !== ownerId) return;
      const reply = await api.sendChatMessage(created.chat.chatId, {
        requestId: s.pendingNewMsgKey,
        message: q,
        mode,
      });
      if (token !== generation || user()?.id !== ownerId) return;
      const handoffLookup = reply.lookup ?? s.lookup;
      const handoffError = reply.lookupError ?? null;
      s.pendingNewChatKey = null;
      s.pendingNewMsgKey = null;
      s.creatingChat = false;
      onChatsChanged?.();
      onOpenChat?.(created.chat.chatId, { lookup: handoffLookup, lookupError: handoffError });
      navigate('#chat/' + created.chat.chatId);
    } catch (error) {
      if (token !== generation || user()?.id !== ownerId) return;
      s.creatingChat = false;
      if (error?.code !== 'backend_unavailable') {
        s.pendingNewChatKey = null;
        s.pendingNewMsgKey = null;
      }
      s.lookupFormError = errorText(error);
      render();
    }
  }

  function enter({ kind, chatId = null, mode = 'auto', invalid = false, initialLookup = null, linkedLookup = null }) {
    ++generation;
    abortAll();
    s = initialState();
    followedTurn = null;
    s.routeKind = kind;
    s.chatId = chatId;
    s.lookupChatId = linkedLookup?.chatId ?? null;
    s.lookupMode = mode === 'name' || mode === 'number' ? mode : 'auto';
    if (initialLookup) {
      applyLookupResult(initialLookup.lookup, initialLookup.lookupError);
    }
    if (!user()) {
      render();
      return;
    }
    if (kind === 'chat') {
      if (invalid || !chatId) {
        s.error = { code: 'chat_not_found' };
        render();
        return;
      }
      void loadChatDetail(chatId);
    } else if (linkedLookup?.lookup) {
      applyLookupResult(linkedLookup.lookup);
      render();
    } else if (linkedLookup?.query) {
      s.lookupQuery = linkedLookup.query;
      void runLookup(linkedLookup.query, s.lookupMode);
    } else render();
  }

  root.addEventListener('click', (event) => {
    const start = event.target.closest('[data-recommendation-start][data-recommendation-reply]');
    if (start) {
      void startRecommendation(start.dataset.recommendationReply, start.dataset.recommendationStart);
      return;
    }
    const modeBtn = event.target.closest('[data-lookup-mode]');
    if (modeBtn) {
      const next = modeBtn.dataset.lookupMode;
      if (['auto', 'name', 'number'].includes(next)) {
        s.lookupMode = next;
        s.lookupFormError = '';
        render();
      }
      return;
    }
    const agentBtn = event.target.closest('[data-chat-agent]');
    if (agentBtn) {
      const action = agentBtn.dataset.chatAgent;
      const replyId = agentBtn.dataset.replyId;
      if (action === 'confirm-search' && replyId) {
        void submitSearchDecision(replyId, 'confirm');
      } else if (action === 'reject-search' && replyId) {
        void submitSearchDecision(replyId, 'reject');
      } else if (action === 'cancel-search' && replyId) {
        void submitSearchDecision(replyId, 'cancel');
      } else if (action === 'edit-search' && replyId) {
        openInlineEdit(replyId);
      } else if (action === 'cancel-edit') {
        s.editingReplyId = null;
        s.editDraft = null;
        s.editError = '';
        render();
      } else if (action === 'edit-remove-region' && s.editDraft) {
        const code = agentBtn.dataset.code;
        s.editDraft.regionCodes = s.editDraft.regionCodes.filter((c) => c !== code);
        s.editError = '';
        render();
      } else if (action === 'edit-add-region' && s.editDraft) {
        const code = s.editDraft.selectedAddRegion;
        if (code && !s.editDraft.regionCodes.includes(code)) {
          s.editDraft.regionCodes = [...s.editDraft.regionCodes, code].sort();
          s.editDraft.selectedAddRegion = '';
          s.editError = '';
          render();
        }
      } else if (action === 'open-notice-lookup') {
        const noticeNo = agentBtn.dataset.noticeNo;
        if (noticeNo && s.chat) onOpenLookup({ chatId: s.chat.chatId, query: noticeNo, mode: 'number' });
      } else if (action === 'run-lookup') {
        const q = agentBtn.dataset.query;
        const m = agentBtn.dataset.mode || 'auto';
        if (q && s.chat) onOpenLookup({ chatId: s.chat.chatId, query: q, mode: m });
      } else if (action === 'review-profile' && replyId) {
        const reply = findAgentReply(replyId);
        if (reply?.profileProposal?.changeId) {
          onReviewProfileChange?.(reply.profileProposal);
        }
      }
      return;
    }
    const control = event.target.closest('[data-chat-view]');
    if (!control) return;
    const action = control.dataset.chatView;
    if (action === 'reload-chat' && s.chatId) {
      void loadChatDetail(s.chatId);
    } else if (action === 'start-rename' && s.chat) {
      s.editingTitle = true;
      s.titleDraft = s.chat.title;
      s.renameError = '';
      render();
      document.getElementById('chat-title-input')?.focus();
    } else if (action === 'cancel-rename') {
      s.editingTitle = false;
      s.renameError = '';
      s.titleDraft = s.chat?.title ?? '';
      render();
    } else if (action === 'retry-lookup') {
      void runLookup(s.lookupQuery, s.lookupMode);
    } else if (action === 'open-lookup-result' && s.chat && s.lookup) {
      onOpenLookup({ chatId: s.chat.chatId, mode: s.lookupMode, query: s.lookupQuery,
        lookup: s.lookup, lookupReceivedAt: s.lookupReceivedAt });
    } else if (action === 'select-edition') {
      const selected = s.lookup?.notices?.find((n) => noticeKey(n) === s.selectedKey);
      if (selected) {
        openNoticeModels(selected, s.lookupChatId);
      }
    } else if (action === 'open-in-new-chat') {
      void openLookupInNewChat();
    }
  });

  root.addEventListener('change', (event) => {
    const { recommendationReply, recommendationModel } = event.target.dataset;
    if (recommendationReply && recommendationModel) {
      const modelNo = event.target.value;
      if (recommendationFor(recommendationReply, recommendationModel)?.models.some(model => model.modelNo === modelNo)) {
        s.recommendationModels.set(recommendationModel, modelNo);
        s.recommendationStartError = null;
        render();
      }
    } else if (event.target.name === 'lookup-edition') {
      s.selectedKey = event.target.value;
      render();
    } else if (s.editDraft && event.target.closest('[data-chat-edit-form]')) {
      const { name, value, checked } = event.target;
      if (name === 'addRegion') s.editDraft.selectedAddRegion = value;
      else if (name === 'includeClosed') s.editDraft.includeClosed = Boolean(checked);
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'chat-title-input') {
      s.titleDraft = event.target.value;
      if (s.renameError) s.renameError = '';
    } else if (event.target.id === 'chat-message-input') {
      s.messageDraft = event.target.value;
      s.pendingMessageKey = null;
      if (s.messageError) s.messageError = '';
    } else if (event.target.id === 'lookup-query') {
      s.lookupQuery = event.target.value;
      if (s.lookupFormError) s.lookupFormError = '';
    } else if (s.editDraft && event.target.closest('[data-chat-edit-form]')) {
      const { name, value } = event.target;
      if (name === 'budgetMaxWon') {
        s.editDraft.budgetMaxWon = value;
        const preview = event.target.closest('.chat-edit-field')?.querySelector('[data-chat-edit-budget-preview]');
        if (preview) {
          preview.textContent = /^(?:0|[1-9][0-9]{0,19})$/.test(value.trim())
            ? formatBudgetWon(value.trim())
            : '원 단위 정수로 입력하세요.';
        }
      } else if (name === 'areaClassMin') s.editDraft.areaClassMin = value;
      else if (name === 'areaClassMax') s.editDraft.areaClassMax = value;
      else if (name === 'moveInStart') s.editDraft.moveInStart = value;
      else if (name === 'moveInEnd') s.editDraft.moveInEnd = value;
      if (s.editError) s.editError = '';
    }
  });

  root.addEventListener('keydown', (event) => {
    if (event.target.id === 'chat-message-input') {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        void submitMessage();
      }
    } else if (event.target.id === 'chat-title-input' && event.key === 'Escape') {
      event.preventDefault();
      s.editingTitle = false;
      s.renameError = '';
      s.titleDraft = s.chat?.title ?? '';
      render();
    }
  });

  root.addEventListener('submit', (event) => {
    const editForm = event.target.closest('[data-chat-edit-form]');
    if (editForm) {
      event.preventDefault();
      submitInlineEdit(editForm.dataset.chatEditForm);
      return;
    }
    if (event.target.id === 'chat-rename-form') {
      event.preventDefault();
      void submitRename();
    } else if (event.target.id === 'chat-message-form') {
      event.preventDefault();
      void submitMessage();
    } else if (event.target.id === 'notice-lookup-form') {
      event.preventDefault();
      void runLookup(s.lookupQuery, s.lookupMode);
    }
  });

  return {
    captureTimeline,
    restoreTimeline,
    enter,
    reset,
    refresh() {
      if (s.routeKind === 'chat' && s.chatId && user()) {
        void loadChatDetail(s.chatId, { silent: true });
      }
    },
    currentChatId() {
      return s.routeKind === 'chat' ? s.chat?.chatId ?? null : null;
    },
    // 현재 화면 경로(chat·lookup)를 받아 초기화 직후에도 경로와 다른 화면을 그리지 않는다.
    view(routeKind = s.routeKind) {
      const kind = routeKind === 'lookup' ? 'lookup' : 'chat';
      if (!user()) return loginGateView(kind);
      return kind === 'lookup' ? standaloneLookupMarkup(s) : chatDetailMarkup(s);
    },
  };
}
