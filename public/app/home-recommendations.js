import { dateText, errorText, esc, icon, isoDate, publicationScopeLabel, rangeLabel, won } from './display.js';

const kindLabels = {
  new_sale: '신규 분양',
  unranked: '무순위',
  remaining: '잔여세대',
  resupply: '재공급',
};

export function recommendationId(notice, replyId = '') {
  const noticeId = `${notice.houseManageNo}-${notice.noticeNo}-${notice.edition}`;
  return replyId ? `${replyId}-${noticeId}` : noticeId;
}

export function selectedRecommendationModel(notice, selected, replyId = '') {
  return notice.models.find(model => model.modelNo === selected.get(recommendationId(notice, replyId))) ?? notice.models[0];
}

export function recommendationCard(notice, selected, busy, starting, replyId = '') {
  const id = recommendationId(notice, replyId);
  const reply = replyId ? ` data-recommendation-reply="${esc(replyId)}"` : '';
  const model = selectedRecommendationModel(notice, selected, replyId);
  const label = `${model.areaClass}㎡형 · ${model.houseType}`;
  const open = notice.applicationStatus === 'open';
  const { start, end } = notice.application;
  const period = start === end ? start : `${start} ~ ${end}`;
  return `<article class="home-notice-card home-recommendation" aria-labelledby="recommendation-title-${esc(id)}">
    <div class="home-notice-top">
      <p>${esc([notice.regionName, kindLabels[notice.kind]].filter(Boolean).join(' · '))}</p>
      <span class="home-notice-status${open ? ' open' : ''}">${open ? '접수 중' : '접수 예정'}</span>
    </div>
    <h3 id="recommendation-title-${esc(id)}">${esc(notice.title)}</h3>
    <p class="home-notice-period recommendation-period">접수 ${esc(period)}</p>
    ${notice.models.length > 1 ? `<label class="home-model-line recommendation-model" for="recommendation-model-${esc(id)}"><span>주택형</span>
      <select id="recommendation-model-${esc(id)}" data-recommendation-model="${esc(id)}"${reply}${busy ? ' disabled' : ''}>
        ${notice.models.map(item => `<option value="${esc(item.modelNo)}"${item.modelNo === model.modelNo ? ' selected' : ''}>${esc(`${item.areaClass}㎡형 · ${item.houseType}`)}</option>`).join('')}
      </select></label>` : `<p class="home-model-line recommendation-model"><span>주택형</span><strong>${esc(label)}</strong></p>`}
    <div class="home-notice-price recommendation-price"><span>최고분양가 <small>(옵션 제외)</small></span><strong>${esc(won(model.apiTopPriceWon))}</strong></div>
    <button type="button" class="home-notice-start recommendation-start" id="recommendation-start-${esc(id)}"
      data-recommendation-start="${esc(id)}"${reply} aria-labelledby="recommendation-start-${esc(id)} recommendation-title-${esc(id)}"${busy ? ' disabled' : ''}>
      ${starting === id ? '분석 접수 중' : '분석하러 가기'} ${icon('arrow-right')}
    </button>
  </article>`;
}

export function recommendationInput(notice, selected, replyId = '') {
  const { noticeSource, houseManageNo, noticeNo, edition } = notice;
  const { modelNo } = selectedRecommendationModel(notice, selected, replyId);
  return { kind: 'notice', noticeSource, houseManageNo, noticeNo, edition, modelNo };
}

export function isChatRecommendationResult(data) {
  return data?.contractVersion === 'home-recommendations/v1' &&
    ['ready', 'partial', 'unavailable'].includes(data.status) && isoDate(data.asOf) &&
    Array.isArray(data.notices) && (data.status !== 'unavailable' || data.notices.length === 0) &&
    data.notices.every(notice => notice &&
      typeof notice.title === 'string' && typeof notice.edition === 'string' &&
      /^\d{10}$/.test(notice.houseManageNo) && /^\d{10}$/.test(notice.noticeNo) &&
      ['applyhome_apt', 'applyhome_remainder'].includes(notice.noticeSource) &&
      ['open', 'upcoming'].includes(notice.applicationStatus) && isoDate(notice.application?.start) &&
      isoDate(notice.application?.end) && notice.application.start <= notice.application.end &&
      Array.isArray(notice.models) && notice.models.length > 0 &&
      notice.models.every(model => model && /^\d{1,20}$/.test(model.modelNo) &&
        typeof model.houseType === 'string' && Number.isInteger(model.areaClass) &&
        model.areaClass >= 1 && model.areaClass <= 999 && typeof model.apiTopPriceWon === 'string' &&
        /^[1-9]\d{0,19}$/.test(model.apiTopPriceWon))) &&
    new Set(data.notices.map(notice => recommendationId(notice))).size === data.notices.length;
}

export function recommendationPublicationLabel(data) {
  const window = data.publicationWindow;
  const windowLabel = isoDate(window?.start) && isoDate(window?.end) ? rangeLabel(window, false) : null;
  return [
    isoDate(data.asOf) ? `${dateText(data.asOf)} 기준` : null,
    publicationScopeLabel(data.publicationScope),
    windowLabel ? `모집공고일 ${windowLabel}` : null,
  ].filter(Boolean).join(' · ');
}

export function recommendationsMarkup(s, profileSummary = '', showAll = false) {
  const items = s.recommendations?.notices ?? [];
  const partial = s.recommendations?.status === 'partial';
  const scope = s.recommendations ? recommendationPublicationLabel(s.recommendations) : '';
  const visible = showAll ? items : items.slice(0, 3);
  const heading = showAll ? '' : `<div class="home-block-heading"><h2 id="home-recommendations-heading">내 조건에 맞는 공고</h2>
    ${items.length ? `<button type="button" class="home-text-link" data-chat-home="all-notices">공고 모두 보기 ${icon('chevron-right')}</button>` : ''}</div>`;
  return `<section class="home-discovery-section home-recommendations" aria-label="내 조건에 맞는 공고" aria-busy="${s.recommendationsLoading}">
    ${heading}${profileSummary}
    ${s.recommendationsLoading ? '<p class="home-minor-copy" role="status">청약홈 공고를 불러오고 있어요.</p>' : ''}
    ${s.recommendationsError ? `<div class="home-feed-state" role="status"><strong>공고를 불러오지 못했어요.</strong><p>${esc(errorText(s.recommendationsError))}</p><button type="button" data-chat-home="reload-recommendations">다시 불러오기</button></div>` : ''}
    ${s.recommendationStartError ? `<p class="plan-error" role="alert">${esc(s.recommendationStartError)}</p>` : ''}
    ${s.recommendations?.status === 'profile_incomplete' ? '<p class="home-minor-copy">희망 지역과 분양가 예산을 설정하면 맞춤 공고를 볼 수 있어요.</p>' : ''}
    ${visible.length && (showAll || s.openList !== 'notices') ? `<div class="${showAll ? 'home-notice-modal-grid' : 'home-notice-grid'}">${visible.map(item => recommendationCard(item, s.recommendationModels, s.busy, s.recommendationStarting)).join('')}</div>` : ''}
    ${partial ? '<p class="home-minor-copy">확인된 공고만 보여 드려요. 일부 일정·지역·주택형·가격은 확인이 필요합니다.</p>' : ''}
    ${s.recommendations?.status === 'ready' && !items.length ? '<div class="home-feed-state"><strong>확인한 공고 중 현재 조건에 맞는 주택형이 없어요.</strong><p>지역이나 분양가 예산을 바꿔 다시 살펴보세요.</p><a class="home-text-link" href="#profile">조건 확인하기</a></div>' : ''}
    ${scope || items.length ? `<p class="home-notice-basis recommendation-source">청약홈 API${scope ? ' · ' + esc(scope) : ''}</p>` : ''}
  </section>`;
}
