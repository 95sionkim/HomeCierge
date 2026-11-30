import { badge, errorText, esc, icon, won } from './display.js';

const kindLabels = {
  new_sale: '신규 분양',
  unranked: '무순위',
  remaining: '잔여세대',
  resupply: '재공급',
};

export function recommendationId(notice) {
  return `${notice.houseManageNo}-${notice.noticeNo}-${notice.edition}`;
}

export function selectedRecommendationModel(notice, selected) {
  return notice.models.find(model => model.modelNo === selected.get(recommendationId(notice))) ?? notice.models[0];
}

function card(notice, selected, busy, starting) {
  const id = recommendationId(notice);
  const model = selectedRecommendationModel(notice, selected);
  const label = `${model.areaClass}㎡형 · ${model.houseType}`;
  const open = notice.applicationStatus === 'open';
  const { start, end } = notice.application;
  const period = start === end ? start : `${start} ~ ${end}`;
  return `<article class="chat-list-card home-recommendation" aria-labelledby="recommendation-title-${esc(id)}">
    <div class="chat-card-top">
      <div><p class="small muted">${esc([notice.regionName, kindLabels[notice.kind]].filter(Boolean).join(' · '))}</p>
        <h3 id="recommendation-title-${esc(id)}">${esc(notice.title)}</h3></div>
      ${open ? badge('open', 'calendar-check', '접수 중') : badge('upcoming', 'calendar-days', '접수 예정')}
    </div>
    <p class="recommendation-period small muted">접수 ${esc(period)}</p>
    ${notice.models.length > 1 ? `<label class="recommendation-model" for="recommendation-model-${esc(id)}">주택형
      <select id="recommendation-model-${esc(id)}" data-recommendation-model="${esc(id)}"${busy ? ' disabled' : ''}>
        ${notice.models.map(item => `<option value="${esc(item.modelNo)}"${item.modelNo === model.modelNo ? ' selected' : ''}>${esc(`${item.areaClass}㎡형 · ${item.houseType}`)}</option>`).join('')}
      </select></label>` : `<p class="recommendation-model"><span>주택형</span><strong>${esc(label)}</strong></p>`}
    <div class="recommendation-price"><div>최고분양가 <span>(옵션 제외)</span></div><strong>${esc(won(model.apiTopPriceWon))}</strong></div>
    <button type="button" class="action primary compact recommendation-start" id="recommendation-start-${esc(id)}"
      data-recommendation-start="${esc(id)}" aria-labelledby="recommendation-start-${esc(id)} recommendation-title-${esc(id)}"${busy ? ' disabled' : ''}>
      ${starting === id ? '분석 접수 중' : '분석하러 가기'} ${icon('arrow-right')}
    </button>
  </article>`;
}

export function recommendationsMarkup(s) {
  if (s.recommendations?.status === 'profile_incomplete' && s.profile?.conditions?.region_codes?.length
      && typeof s.profile.conditions.sale_price_budget_max_won === 'string') {
    return `<section class="chat-home-section home-recommendations" aria-labelledby="home-recommendations-heading">
      <div class="section-top"><h2 id="home-recommendations-heading">내 조건에 맞는 공고</h2></div>
      <p class="small muted">저장된 프로필 조건을 확인해 주세요.
        <a class="text-button" href="#profile">프로필 설정하기 ${icon('arrow-right')}</a></p>
    </section>`;
  }
  if (!s.recommendationsLoading && !s.recommendationsError
      && (!s.recommendations || s.recommendations.status === 'profile_incomplete')) return '';
  const items = s.recommendations?.notices ?? [];
  const partial = s.recommendations?.status === 'partial';
  return `<section class="chat-home-section home-recommendations" aria-labelledby="home-recommendations-heading"
    aria-busy="${s.recommendationsLoading}">
    <div class="section-top"><h2 id="home-recommendations-heading">내 조건에 맞는 공고${items.length ? `<small>${items.length}건</small>` : ''}</h2></div>
    ${s.recommendationsLoading ? '<p class="small muted" role="status">청약홈 공고를 불러오고 있습니다.</p>' : ''}
    ${s.recommendationsError ? `<p class="small muted" role="status">공고를 불러오지 못했습니다. ${esc(errorText(s.recommendationsError))}
      <button class="text-button" type="button" data-chat-home="reload-recommendations">다시 조회</button></p>` : ''}
    ${s.recommendationStartError ? `<p class="plan-error" role="alert">${esc(s.recommendationStartError)}</p>` : ''}
    ${items.length ? `<p class="small muted recommendation-source">청약홈 API · 저장한 프로필 조건을 적용했습니다.</p>
      <div class="chat-list-grid">${items.map(item => card(item, s.recommendationModels, s.busy, s.recommendationStarting)).join('')}</div>` : ''}
    ${partial ? '<p class="small muted">확인된 공고만 보여 드립니다. 일정·지역·주택형·최고분양가가 미확인인 공고가 있거나 수집 자료가 최신이 아닐 수 있어요.</p>' : ''}
    ${s.recommendations?.status === 'ready' && !items.length ? '<p class="small muted">확인한 접수 중·예정 공고 중 프로필 조건에 맞는 주택형이 없습니다.</p>' : ''}
  </section>`;
}
