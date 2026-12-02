import { runJourney } from './run-journey.js';
import {
  esc,
  icon,
  badge,
  runBadge,
  won,
  reasonText,
  dateText,
  todayKst,
  errorText,
  rangeLabel,
  supplyLabel,
  exclusiveAreaClass,
  comparisonAreaCriterion,
  houseTypeArea,
} from './display.js';
import { emptyState } from './directory-view.js';
import { evidence } from './planning-fields.js';
import { marketView, noticeRange, priceLabel, tradeNames } from './trade-comparison.js';
import { marketOnlyHolds, priceHoldReasonTexts, priceUnitNoun } from './comparison-values.js';
import { complexInfoCard, priceComponentsView } from './complex-info.js';
import { comparisonScopeView, scopeInfo } from './comparison-scope.js';
import { evidenceChip, normalizeDocRefs } from './evidence-viewer.js';
import { mascot } from './mascot.js';
import './notice-price-list.js';

function rawWon(value) {
  const text = String(value ?? '');
  return /^\d+$/.test(text) ? BigInt(text).toLocaleString('ko-KR') + '원' : null;
}

export function comparisonEvidenceItems(data) {
  if (!data || data.contractVersion !== 'comparison/v1') return [];
  const items = [];
  const supply = data.target?.supplyArea;
  if (supply?.evidence?.length) {
    // Q-53: 근거 보기에서도 주거전용면적 평형을 먼저 밝히고 공급면적은 부가 정보로 둔다.
    const area = houseTypeArea(data.target?.houseType, { exclusiveM2: data.target?.exclusiveAreaM2, areaClass: data.target?.areaClass });
    items.push({
      id: 'target:supplyArea',
      label: '대상 주택형 공급면적(부가 정보)',
      displayValue: supply.status === 'confirmed' ? '공급 ' + supplyLabel(supply.m2) : '면적 미확인',
      rawValue: supply.m2 ? supply.m2 + '㎡' : null,
      context: `주거전용면적 ${area.primary}${data.target?.houseType ? ` · 주택형 ${data.target.houseType}` : ''}`,
      status: supply.status ?? 'unverified',
      refs: supply.evidence,
    });
  }
  const priceRefs = (data.noticePrice?.confirmedRooms ?? []).flatMap(room => [
    ...(room.evidence?.salePrice ?? []), ...(room.evidence?.requiredOptions ?? []),
  ]);
  if (priceRefs.length) items.push({ id: 'notice-price:original', label: '공고 가격', status: 'confirmed', refs: priceRefs });
  (data.noticePrice?.confirmedRooms ?? []).forEach((room, idx) => {
    if (room.evidence?.salePrice?.length) {
      items.push({
        id: `room:${idx}:salePrice`,
        label: `${room.room} 분양가`,
        displayValue: won(room.salePriceWon),
        rawValue: rawWon(room.salePriceWon),
        status: 'confirmed',
        refs: room.evidence.salePrice,
      });
    }
    if (room.evidence?.requiredOptions?.length) {
      items.push({
        id: `room:${idx}:requiredOptions`,
        label: `${room.room} 필수 옵션`,
        displayValue: won(room.requiredOptionsWon),
        rawValue: rawWon(room.requiredOptionsWon),
        status: 'confirmed',
        refs: room.evidence.requiredOptions,
      });
    }
  });
  return items;
}

function scopeLabel(data) {
  const info = scopeInfo(data);
  return {
    name: info.name,
    detail: info.detail,
    expanded: info.expanded,
    pending: info.pending,
  };
}

export function analysisConditionBar(data, input, open, lookup = null, { canEdit = false, regionChip = '' } = {}) {
  const target = data?.target;
  const notice = target?.noticeNo || input?.noticeNo;
  const model = target?.houseType || (input?.modelNo ? '모델 ' + input.modelNo : '주택형 미확인');
  const scope = scopeLabel(data);
  const c = data?.conditions;
  const period = c?.period?.status === 'confirmed' ? rangeLabel(c.period, false) : '기간 미확인';
  const criterion = comparisonAreaCriterion(data);
  const isAreaClass = criterion.basis === 'exclusive_area_class';
  const areaBase = target?.supplyArea?.status === 'confirmed' ? supplyLabel(target.supplyArea.m2) : '면적 미확인';
  const exclusive = houseTypeArea(target?.houseType, { exclusiveM2: target?.exclusiveAreaM2, areaClass: target?.areaClass });
  const tol = !isAreaClass && c?.area?.tolerancePercent != null ? '±' + c.area.tolerancePercent + '%' : null;
  const areaSummary = isAreaClass
    ? criterion.full
    : areaBase !== '면적 미확인' && tol
      ? `${areaBase} (${tol})`
      : areaBase;
  const kinds = (c?.tradeKinds ?? []).map(k => tradeNames[k]).filter(Boolean).join(' · ');
  const manualCount = (data?.comparables ?? []).filter(item => item?.selectionReason === 'manual_replacement').length;
  const cell = (label, value, cls = '') => `<span class="condition-item ${cls}"><small>${label}</small><strong>${esc(value)}</strong></span>`;
  if (!data) {
    const known = notice ? cell('공고 번호', notice) + cell('주택형', model) :
      cell('분석 입력', input?.kind === 'synthetic' ? '합성 분석' : '저장된 수집본');
    const note = lookup?.error ? errorText(lookup.error) : lookup?.loading ? '분석 조건을 불러오고 있습니다.' :
      lookup ? '펼치면 이 결과에 적용한 비교 조건을 조회합니다.' : '현재 확인할 수 있는 비교 조건이 없습니다.';
    return `<details class="condition-bar"${open ? ' open' : ''}><summary id="analysis-conditions">
      <span class="condition-key">${icon('sliders-horizontal')}분석 조건</span>${regionChip}${known}${icon('chevron-down', 'condition-chevron')}</summary>
      <div class="condition-message" role="status">${esc(note)}${lookup?.error && lookup.error.code !== 'comparison_source_restricted' ? '<button type="button" class="text-button" data-action="reload-conditions">조건 다시 조회</button>' : ''}</div></details>`;
  }
  const detailRows = isAreaClass
    ? [
        ['공고 번호', notice || '미확인'],
        ['주택형', model],
        ['주거전용면적', exclusive.primary],
        ['비교 기준', criterion.full],
        ['지역', [scope.name, scope.detail].filter(Boolean).join(' · ')],
        ['계약 기간', period],
        ['공급면적 (부가 정보)', areaBase],
        ['거래 유형', kinds || '미확인'],
        ['단지 선정', manualCount > 0 ? `직접 교체 ${manualCount}건` : '직선거리순 자동 선정'],
      ]
    : [
        ['공고 번호', notice || '미확인'],
        ['주택형', model],
        ['지역', [scope.name, scope.detail].filter(Boolean).join(' · ')],
        ['계약 기간', period],
        ['공급면적', areaBase],
        ['면적 허용 범위', tol || '미확인'],
        ['거래 유형', kinds || '미확인'],
        ['단지 선정', manualCount > 0 ? `직접 교체 ${manualCount}건` : '자동 선정'],
      ];
  const edit = canEdit ? `<button type="button" class="action secondary compact condition-edit-btn" data-action="edit-conditions" aria-haspopup="dialog">${icon('sliders-horizontal')}<span class="condition-edit-label">조건 변경</span></button>` : '';
  return `<div class="condition-bar-wrap"><section class="condition-bar" aria-label="분석 조건">
    <div class="condition-head"><button type="button" class="condition-key" data-action="toggle-condition-details" aria-controls="condition-details" aria-expanded="${open}">분석 조건</button>${regionChip}${edit}</div>
    <div class="condition-overview" id="analysis-conditions">${cell('공고 번호', notice || '미확인', 'condition-notice')}${cell('주택형', model, 'condition-model')}${cell('비교 범위', scope.name + (scope.expanded ? ' · 확대' : scope.pending ? ' · 판정 보류' : ''), 'condition-scope')}${cell('계약 기간', period, 'condition-period')}${cell(isAreaClass ? '비교 기준' : '공급면적', areaSummary, 'condition-area')}</div>
    <dl id="condition-details" class="condition-detail"${open ? '' : ' hidden'}>${detailRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    </section></div>`;
}

function priceBuildings(room) {
  const recorded = room.unit?.buildings;
  if (Array.isArray(recorded) && recorded.length) {
    return recorded.map(value => String(value).trim().replace(/동$/, '')).filter(Boolean);
  }
  return Array.from(String(room.room ?? '').matchAll(/(\d+)\s*동/g), (match) => match[1]);
}

function priceView(data, evidenceDetail = null) {
  const p = data.noticePrice ?? {};
  const noun = priceUnitNoun(p);
  const range = noticeRange(p);
  const confirmed = p.confirmedRooms ?? [], held = p.heldRooms ?? [];
  const buildings = [...new Set(confirmed.flatMap(priceBuildings))].sort((a, b) =>
    a.localeCompare(b, 'ko', { numeric: true })
  );
  const origin = comparisonEvidenceItems(data).find(item => item.id === 'notice-price:original');
  const originControl = origin && normalizeDocRefs(origin.refs).length
    ? `<button type="button" class="hc-src evidence-source-chip" data-open-evidence="${origin.id}" aria-haspopup="dialog">${icon('file-text')}공고 원문</button>`
    : '';
  return `<section class="panel price-panel" aria-label="공고 ${noun} 가격">
    <header class="keypage-panel-heading"><div class="panel-title">${icon('building-2')}<h2>${noun}별 공고 가격</h2></div>${originControl}</header>
    ${confirmed.length ? `<hc-notice-prices class="notice-prices">
      <p class="notice-price-summary" data-price-summary>가격이 확인된 대상 ${confirmed.length}개${range ? ' · ' + esc(priceLabel(range)) : ''}</p>
      <div class="notice-price-controls">
        ${buildings.length > 1 ? `<label>동 <select data-price-filter><option value="">전체</option>${buildings.map(building => `<option value="${esc(building)}">${esc(building)}동</option>`).join('')}</select></label>` : ''}
        <button class="action secondary compact" type="button" data-price-sort aria-label="합계 정렬">합계 낮은 순</button>
      </div>
      <table class="notice-price-table"><thead><tr><th scope="col">${esc(noun)}</th><th scope="col">분양가</th><th scope="col">필수 옵션</th><th scope="col">합계</th><th scope="col"><span class="sr-only">금액 구성</span></th></tr></thead>
      <tbody data-price-rows>${confirmed.map((room, index) => {
        const components = priceComponentsView(evidenceDetail, room.room, { embedded: true });
        const sources = [
          ['분양가', room.evidence?.salePrice, `room:${index}:salePrice`, `room:${room.room ?? index}:salePrice`],
          ['필수 옵션', room.evidence?.requiredOptions, `room:${index}:requiredOptions`, `room:${room.room ?? index}:requiredOptions`],
        ].map(([label, refs, id, preserveKey]) => evidenceChip(refs, id, room.room + ' ' + label) +
          evidence(refs, room.room + ' ' + label + ' 근거', preserveKey)).join('');
        const detailId = 'notice-price-detail-' + index;
        return `<tr class="room-breakdown" data-price-row data-room-key="${esc(room.room ?? '')}" data-buildings="${esc(JSON.stringify(priceBuildings(room)))}" data-total="${esc(room.subtotalWon)}">
          <th scope="row">${esc(room.room)}</th><td data-price-value="분양가">${esc(rawWon(room.salePriceWon) ?? '미확인')}</td>
          <td data-price-value="필수 옵션">${esc(rawWon(room.requiredOptionsWon) ?? '미확인')}</td><td class="notice-price-total" data-price-value="합계">${esc(rawWon(room.subtotalWon) ?? '미확인')}</td>
          <td><button class="text-action" type="button" data-price-expand="${esc(room.room ?? detailId)}" aria-expanded="false" aria-controls="${detailId}">구성 ${icon('chevron-down')}</button></td></tr>
          <tr class="notice-price-detail" id="${detailId}" hidden><td colspan="5">${components || '<p class="small muted">세부 구성 자료를 확인하지 못했습니다.</p>'}
          ${sources ? `<div class="evidence-action-row">${sources}</div>` : '<p class="small muted">문서 쪽수 미확인</p>'}</td></tr>`;
      }).join('')}</tbody></table>
      <div class="notice-price-footer"><span data-price-page-status role="status"></span><nav data-price-pagination aria-label="공고 가격 목록 이동">
        <button class="action secondary compact" type="button" data-price-page="previous">이전</button>
        <button class="action secondary compact" type="button" data-price-page="next">다음</button>
      </nav></div>
      <p class="small muted">합계는 분양가와 필수 옵션입니다. 세금·등기 비용은 별도입니다.</p>
    </hc-notice-prices>` : ''}
    ${held.map(r => `<div class="held-room">${icon('circle-pause')}<div><strong>${esc(r.room)} · 소계 보류</strong><p>${esc(priceHoldReasonTexts(r.reasons).join(' ') || `같은 판본에서 ${noun}의 두 금액을 확인해야 합니다.`)}</p></div></div>`).join('')}
    ${!range && !held.length ? `<p class="narrative">${esc(priceHoldReasonTexts(p.reasons).join(' ') || `같은 판본에서 ${noun}별 분양가와 필수 옵션을 확인해야 합니다.`)}</p>` : ''}
    </section>`;
}

function evidenceView(data) {
  const target = data.target;
  const supply = target?.supplyArea;
  const area = houseTypeArea(target?.houseType, { exclusiveM2: target?.exclusiveAreaM2, areaClass: target?.areaClass });
  const records = data.collections ?? [];
  const feed = { apt_trade: '아파트 매매', apt_rights: '분양·입주권' };
  const states = {
    complete: ['verified', 'circle-check', '수집 완료'], empty: ['zero', 'circle-minus', '정상 0건'],
    partial: ['partial', 'circle-pause', '일부 수집'], failed: ['failed', 'triangle-alert', '조회 실패'],
  };
  return `<section class="panel result-evidence"><div class="panel-title">${icon('file-text')}<h2>자료 근거</h2></div>
    <dl><div><dt>주거전용면적</dt><dd><strong>${esc(area.areaClass !== null ? `${area.areaClass}㎡형` : area.primary)}</strong>${area.exclusiveM2 !== null ? `<small>전용 ${esc(area.exclusiveM2)}㎡</small>` : ''}${target?.houseType ? `<small>주택형 ${esc(target.houseType)} 표기 기준</small>` : ''}</dd></div>
    <div><dt>공급면적 <small>(부가 정보)</small></dt><dd>${supply?.status === 'confirmed' ? `<span>${esc(supplyLabel(supply.m2))}</span>${supply.evidence?.length ? `<div class="evidence-action-row">${evidenceChip(supply.evidence, 'target:supplyArea', '공급면적')}${evidence(supply.evidence, '공급면적 근거', 'target:supplyArea')}</div>` : ''}` : '근거 미확인'}</dd></div>
    <div><dt>분석 기준일</dt><dd>${esc(dateText(data.conditions?.asOf))}</dd></div>
    </dl>${records.length ? `<details class="collection-disclosure" data-preserve-disclosure="collection-disclosure"><summary>${icon('database')}실거래 수집 기록 ${records.length}개${icon('chevron-down')}</summary><ul>${records.map(record => {
      const status = states[record.status] || ['unknown', 'circle-help', '미확인'];
      const observed = dateText(todayKst(record.collectedAt ?? null));
      return `<li><div><strong>${esc(feed[record.source] || '출처 미확인')}</strong>${badge(...status)}</div><small>계약월 ${esc(record.month)} · 지역 ${esc(record.requestRegionCode)}${observed === '—' ? '' : ' · ' + observed + ' 수집'}</small></li>`;
    }).join('')}</ul></details>` : ''}</section>`;
}

function holdPanel(data, marketRefresh = null) {
  const holds = data.holds ?? [];
  if (!holds.length && data.completeness === 'complete') return '';
  const subjects = {
    collection: '요청한 지역·계약월의 거래 자료를 모두 확인하지 못했습니다.',
    trade: '거래의 유효성 또는 단지 대응을 확인해야 합니다.',
    selection: '선택한 분석 조건을 확인해야 합니다.',
    ranking: '비교 단지의 순위를 확정할 수 없습니다.',
  };
  const missingTargetAddress = holds.some(h => h.reasonCode === 'straight_line_distance_unverified' &&
    ['address_ambiguous_area', 'road_address_missing'].includes(h.targetCoordinateReasonCode));
  const reasons = [...new Set(holds.map(h =>
    h.reasonCode === 'straight_line_distance_unverified' && missingTargetAddress
      ? '공고 공급위치에서 하나의 지번이나 도로명주소를 특정할 수 없어 직선거리 순위를 보류했습니다.'
      : reasonText(h.reasonCode) || subjects[h.subject] || '비교에 필요한 근거 중 확인하지 못한 항목이 있습니다.'))];
  const noun = priceUnitNoun(data.noticePrice);
  const marketOnly = marketOnlyHolds(data);
  const codes = new Set(holds.map(h => h.reasonCode));
  const needed = [];
  if (codes.has('target_area_class_unverified'))
    needed.push('선택한 주택형의 전용면적(평형)을 확인할 수 있는 공고 주택형 자료');
  if (codes.has('target_supply_area_unverified') || codes.has('trade_supply_area_unverified'))
    needed.push('해당 주택형의 전용면적과 주거공용면적을 확인할 수 있는 공급면적 자료');
  if (codes.has('no_confirmed_room_subtotal') || codes.has('notice_room_price_unverified'))
    needed.push(`같은 회차·판본에서 같은 ${noun}의 분양가와 필수 옵션을 확인할 수 있는 공고문`);
  if (codes.has('trade_link_unverified') || codes.has('comparison_evidence_unverified'))
    needed.push('거래 당시의 단지와 주택형을 연결하는 자료');
  if (codes.has('trade_region_membership_unverified'))
    needed.push('거래가 속한 법정동·읍·면을 확인할 수 있는 자료');
  if (codes.has('straight_line_distance_unverified'))
    needed.push(missingTargetAddress ? '공고 사업지의 단일 지번 또는 공식 도로명주소' : '직선거리 계산에 필요한 단지 좌표');
  if (holds.some(h => h.subject === 'collection')) needed.push('누락된 지역·계약월의 수집 자료');
  if (codes.has('contract_period_unverified')) needed.push('양 끝 날짜가 확인된 계약 기간');
  const kept = [];
  if (data.target?.houseType) {
    const area = houseTypeArea(data.target.houseType, { exclusiveM2: data.target.exclusiveAreaM2, areaClass: data.target.areaClass });
    kept.push('선택 주택형 ' + data.target.houseType + (area.areaClass !== null ? ` (${area.primary})` : ''));
  }
  if (noticeRange(data.noticePrice)) kept.push(`근거가 확인된 ${noun} 소계`);
  if (data.target?.supplyArea?.status === 'confirmed') kept.push('확인된 공급면적(부가 정보)');
  if (data.comparables?.length) kept.push('근거가 확인된 거래 통계');
  const title = marketOnly
    ? data.completeness === 'unavailable' ? '주변 실거래 비교를 보류했습니다' : '주변 실거래 비교를 일부 보류했습니다'
    : data.completeness === 'unavailable' ? '가격 비교를 보류했습니다' : '일부 항목의 비교를 보류했습니다';
  const unknownEvidence = marketOnly ? '보류된 거래·단지를 확인할 수 있는 자료' : '보류된 항목을 확인할 수 있는 수집 자료 또는 공고 근거';
  return `<section class="panel hold-panel"><div class="panel-title">${icon('circle-pause')}<h2>${title}</h2></div>
    <div class="hold-columns"><div><h3>확인하지 못한 항목</h3><ul>${(reasons.length ? reasons : ['현재 자료로 비교에 필요한 근거를 모두 확인할 수 없습니다.']).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div><h3>다시 비교하려면</h3><ul>${(needed.length ? needed : [unknownEvidence]).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
    ${kept.length ? `<div><h3>지금 확인할 수 있는 결과</h3><ul>${kept.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}</div>
    ${marketRefresh ? '<p class="small muted">같은 공고·회차·주택형으로 오늘 기준 최근 1년의 아파트 매매를 새로 조회합니다. 이전 결과는 보관됩니다.</p>' : ''}
    ${marketRefresh?.error ? `<p class="plan-error" role="alert">${esc(errorText(marketRefresh.error))}</p>` : ''}
    <div class="hold-actions">
      ${marketRefresh ? `<button type="button" class="action primary compact" data-action="refresh-market-trades"${marketRefresh.controller ? ' disabled' : ''}>${icon('refresh-cw')}${marketRefresh.controller ? '재조회 접수 중' : '주변 매매 다시 조회'}</button>` : ''}
      <button type="button" class="action secondary compact" data-action="edit-conditions" aria-haspopup="dialog">${icon('sliders-horizontal')}비교 조건 변경</button>
    </div></section>`;
}

const sampleScenarioLinks = [
  ['saved', '같은 동 비교 (#sample/saved)'],
  ['expanded', '구 자동 확대 (#sample/expanded)'],
  ['held', '확대 보류 (#sample/held)'],
];

export function comparisonView(data, title, tradeKind = 'sale', samplePreset = null, supplementHtml = '', evidenceDetail = null, {
  marketRefresh = null, previousResultLink = '',
} = {}) {
  if (!data || data.contractVersion !== 'comparison/v1')
    return emptyState('circle-help', '결과를 표시할 수 없습니다.', '확인 가능한 분석 결과 형식이 필요합니다.');
  const complete = data.completeness === 'complete', partial = data.completeness === 'partial';
  const marketOnly = marketOnlyHolds(data);
  const scope = scopeLabel(data);
  const verifiedScope = (data.appliedScope === 'priority' || scope.expanded) && scope.name !== '범위 미판정' &&
    data.regionDecision?.[data.appliedScope]?.conclusion === 'candidates_found';
  const compared = verifiedScope && data.comparables?.length
    ? scope.name + '에서 비교 단지 ' + data.comparables.length + '곳을 확인했습니다.' : '';
  const marketChecks = [];
  if (marketOnly && data.holds.some(hold => hold.reasonCode === 'trade_region_membership_unverified'))
    marketChecks.push('거래의 법정동·읍·면 소속');
  if (marketOnly && data.holds.some(hold => hold.reasonCode === 'straight_line_distance_unverified'))
    marketChecks.push('단지의 직선거리');
  const marketDetail = marketChecks.length
    ? `주변 실거래 비교에서는 ${marketChecks.join('과 ')} 확인이 필요합니다.`
    : '주변 실거래의 보류 사유는 아래에서 확인할 수 있습니다.';
  const summary = marketOnly
    ? `공고 가격은 확인했습니다. ${compared ? compared + ' ' : ''}${marketDetail}`
    : compared ? compared
    : complete ? '적용한 조건으로 가격과 거래 근거를 확인했습니다.' : partial ? '확인된 값과 근거가 부족한 항목을 함께 표시합니다.' : '저장된 분석에서 확인하지 못한 항목을 살펴보세요.';
  const presetNav = samplePreset
    ? `<nav class="sample-scenario-nav" aria-label="합성 비교 예시 선택"><span class="sample-scenario-label">합성 예시</span>${sampleScenarioLinks
        .map(
          ([key, label]) =>
            `<a class="sample-scenario-link" href="#sample/${key}"${samplePreset === key ? ' aria-current="page"' : ''}>${esc(label.replace(/ \(.*\)$/, ''))}</a>`,
        )
        .join('')}</nav>`
    : '';
  const status = badge(complete ? 'verified' : partial ? 'partial' : 'unknown',
    complete ? 'shield-check' : 'circle-pause',
    complete ? '비교 검산 완료' : marketOnly ? '실거래 비교 보류' : partial ? '일부 보류' : '비교 보류');
  const stage = `<div class="comparison-stage keypage-comparison">
    <header class="section-header result-heading"><div><h1>가격 비교</h1><p>${esc(summary)}</p>${previousResultLink}</div>
    <div class="tag-row">${status}${data.dataOrigin === 'synthetic' ? badge('closed', 'layers', '합성 자료') : ''}</div></header>
    ${presetNav}${holdPanel(data, marketRefresh)}${supplementHtml}${comparisonScopeView(data)}<div class="comparison-layout"><div id="market-view">${marketView(data, tradeKind)}</div><aside class="result-stack" aria-label="선택 공고의 금액과 근거">${priceView(data, evidenceDetail)}${complexInfoCard(evidenceDetail)}${evidenceView(data)}</aside></div></div>`;
  return `<section data-run-status="finished" data-result-status="${esc(data.completeness)}">${stage}</section>`;
}

export function sampleHeld(n, m, asOf) {
  const areaClass = exclusiveAreaClass(m?.houseType);
  return {
    contractVersion: 'comparison/v1',
    dataOrigin: 'synthetic',
    completeness: 'unavailable',
    appliedScope: null,
    target: {
      name: n.title,
      noticeNo: n.noticeNo,
      houseManageNo: n.houseManageNo,
      edition: n.edition,
      modelNo: m.modelNo,
      houseType: m.houseType,
      areaClass,
      supplyArea: null,
    },
    conditions: {
      asOf,
      area: areaClass !== null ? { basis: 'exclusive_area_class', class: areaClass } : null,
    },
    regionDecision: { priority: null, expansion: null },
    noticePrice: {
      status: 'unverified',
      reasons: ['no_confirmed_room_subtotal'],
      confirmedRooms: [],
      heldRooms: [],
    },
    holds: [
      { reasonCode: areaClass === null ? 'target_area_class_unverified' : 'comparison_evidence_unverified' },
      { reasonCode: 'no_confirmed_room_subtotal' },
    ],
    exclusions: [],
    comparables: [],
    collections: [],
  };
}

export function runView(state, originRun = null, supplementHtml = '', marketRefresh = null) {
  const { run, comparison, runError, session } = state;
  if (!session)
    return emptyState(
      'log-in',
      '로그인이 필요한 분석입니다.',
      '접수할 때 사용한 계정으로 로그인하세요.',
      '<button class="action primary" data-action="auth">로그인</button>',
    );
  if (runError)
    return emptyState(
      'triangle-alert',
      '분석을 불러오지 못했습니다.',
      errorText(runError),
      '<button class="action secondary" data-action="reload-run">다시 조회</button>',
    );
  if (!run) return emptyState('loader-circle', '실행 상태를 확인하고 있습니다.', '', '', 'thinking');
  const title = comparison?.target?.name || run.selection?.title ||
    state.analyses?.find((x) => x.runId === run.runId)?.title || '청약 분석';
  const hasOrigin = originRun && originRun.analysisId === run.analysisId && originRun.toRunId === run.runId;
  if (run.status === 'finished' && comparison) {
    const previousResultLink = hasOrigin && originRun.marketRefresh
      ? `<a class="text-button origin-run-link" href="#run/${esc(run.analysisId)}/${esc(originRun.fromRunId)}">${icon('arrow-left')}이전 매매 비교 결과 보기</a>` : '';
    return comparisonView(comparison, title, state.tradeKind, null, supplementHtml, state.evidenceDetail, {
      marketRefresh, previousResultLink,
    });
  }
  const active = ['queued', 'running', 'retry_wait'].includes(run.status);
  const originLink =
    hasOrigin
      ? `<a class="text-button origin-run-link" href="#run/${esc(originRun.analysisId)}/${esc(originRun.fromRunId)}">${icon('arrow-left')}이전 결과와 대화 보기</a>`
      : '';
  const caption =
    {
      queued: '실행을 접수했습니다. 작업자가 수집을 시작하면 자동으로 갱신합니다.',
      running: '공고와 주택형, 공식 출처를 확인하고 있습니다.',
      retry_wait: '일시적인 수집 오류가 있어 다음 시도를 기다리고 있습니다.',
      finished: '저장된 결과를 불러오고 있습니다.',
      cancelled: '요청에 따라 실행을 취소했습니다.',
      failed: reasonText(run.errorCode) ?? '실행을 마치지 못했습니다.',
    }[run.status] ?? '현재 실행 상태를 확인할 수 없습니다.';
  if (active) return runJourney(run, title, caption, state.runRegionChip, originLink);
  // 실행 상태의 캐릭터: 접수·수집 중은 분석 중, 실패는 다시 시도, 취소·확인 불가는 확인 필요. 상태 배지와 문구가 뜻을 전한다.
  const runMascot = active || run.status === 'finished' ? 'thinking' : run.status === 'failed' ? 'retry' : 'needs-check';
  return `<section data-run-status="${esc(run.status)}"><div class="section-header run-state-header">${mascot(runMascot, { size: 60, className: 'state-mascot' })}<div><div class="tag-row">${runBadge(run.status)}${state.runRegionChip ?? ''}</div><h1>${esc(title)}</h1><p>${esc(caption)}</p></div></div><div class="result-layout"><section class="panel"><h2>실행 상태</h2><ul class="detail-list"><li><span>접수일</span><strong>${esc(dateText(todayKst(run.submittedAt)))}</strong></li><li><span>공고 번호</span><strong class="code">${esc(run.input?.noticeNo ?? '—')}</strong></li><li><span>모델 번호</span><strong class="code">${esc(run.input?.modelNo ?? run.selection?.modelNo ?? '—')}</strong></li></ul><div class="form-actions">${active ? '<button class="action secondary" data-action="cancel">실행 취소</button>' : ''}${originLink}<button class="text-button" data-action="reload-run">${icon('refresh-cw')}상태 새로고침</button></div></section></div></section>`;
}
