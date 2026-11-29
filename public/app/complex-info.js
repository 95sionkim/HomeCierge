// 공고 PDF 핵심 정보(Q-54): 첫머리 '단지 주요정보' 카드와 확인된 금액의 구성·교차 확인 표시.
// 값은 근거 API(comparison-evidence-detail/v1)의 complexInfo·priceBreakdowns를 그대로 쓰며 해석·축약하지 않는다.
import { badge, esc, icon, won } from './display.js';
import { evidenceChip } from './evidence-viewer.js';

export const COMPLEX_INFO_EVIDENCE_ID = 'complexInfo';

const saleComponentLabels = {
  land: '대지비',
  building: '건축비',
  vat: '부가가치세',
  base_price: '공급금액(A)',
  resale_cost: '재분양비',
};

const saleBasisText = {
  resupply_base_plus_resale: '재공급 공급금액표 · 공급금액(A) = 대지비 + 건축비, 분양가 = 계(A+B)',
  land_building_resale: '공급금액표 · 대지비 + 건축비 + 재분양비 = 분양가',
  land_building_vat: '공급금액표 · 대지비 + 건축비 + 부가가치세 = 분양가',
  land_building: '공급금액표 · 대지비 + 건축비 = 분양가',
};

const optionBasisText = {
  succession_required: '공고에 필수·승계 조건이 적힌 옵션 · 품목 합계 = 필수 옵션',
  option_table: '옵션표 · 품목 합계 = 필수 옵션',
};

function pageRefs(value) {
  return (Array.isArray(value) ? value : [value]).filter(
    (ref) =>
      ref &&
      typeof ref.document === 'string' &&
      typeof ref.version === 'string' &&
      Number.isSafeInteger(ref.page) &&
      ref.page >= 1,
  );
}

function validInfo(detail) {
  const info = detail?.complexInfo;
  if (!info || !['confirmed', 'partial', 'not_found'].includes(info.status)) return null;
  if (!Array.isArray(info.fields) || !Array.isArray(info.schedule)) return null;
  return info;
}

function breakdownFor(detail, room) {
  const list = Array.isArray(detail?.priceBreakdowns) ? detail.priceBreakdowns : [];
  const found = list.filter((entry) => entry?.room === room);
  return found.length === 1 ? found[0] : null;
}

function crosscheckId(room) {
  return 'crosscheck:' + room;
}

// 근거 시트(O-5)에 단지 주요정보와 '분양가 총액' 교차 확인 쪽을 함께 올린다.
export function complexInfoEvidenceItems(detail) {
  const items = [];
  const info = validInfo(detail);
  const infoRefs = pageRefs(info?.evidence);
  if (info && info.status !== 'not_found' && infoRefs.length) {
    items.push({
      id: COMPLEX_INFO_EVIDENCE_ID,
      label: '단지 주요정보',
      displayValue: `${info.fields.length}개 항목 · 일정 ${info.schedule.length}건`,
      rawValue: null,
      status: info.status === 'confirmed' ? 'confirmed' : 'unverified',
      refs: infoRefs,
    });
  }
  for (const entry of Array.isArray(detail?.priceBreakdowns) ? detail.priceBreakdowns : []) {
    const refs = pageRefs(entry?.subtotalCrosscheck?.evidence ?? []);
    if (typeof entry?.room === 'string' && refs.length) {
      items.push({
        id: crosscheckId(entry.room),
        label: `${entry.room} 분양가 총액 교차 확인`,
        displayValue: '분양가 + 필수 옵션 = 공고의 분양가 총액',
        rawValue: null,
        status: 'confirmed',
        refs,
      });
    }
  }
  return items;
}

function scheduleValue(entry) {
  const text = esc(entry.value);
  return entry.date ? `<time datetime="${esc(entry.date)}">${text}</time>` : text;
}

function telHref(value) {
  const digits = String(value ?? '').replace(/[^0-9]/g, '');
  return /^[0-9][0-9-]{6,19}$/.test(String(value ?? '')) && digits.length >= 7 ? 'tel:' + digits : null;
}

export function complexInfoCard(detail) {
  const info = validInfo(detail);
  if (!info) return '';
  const title = `<div class="panel-title">${icon('list')}<h2>단지 주요정보</h2></div>`;
  if (info.status === 'not_found') {
    return `<section class="panel complex-info-panel is-empty" aria-label="단지 주요정보">${title}
      <p class="complex-info-note">공고문 첫머리에서 단지 주요정보 표를 찾지 못했습니다. 청약홈 공고 원문에서 확인하세요.</p></section>`;
  }
  const chip = evidenceChip(pageRefs(info.evidence), COMPLEX_INFO_EVIDENCE_ID, '단지 주요정보');
  const status =
    info.status === 'confirmed'
      ? badge('verified', 'circle-check', '공고 원문 대조')
      : badge('partial', 'circle-pause', '일부 항목만 확인');
  const fields = info.fields.length
    ? `<dl class="complex-info-list">${info.fields
        .map((field) => `<div><dt>${esc(field.label)}</dt><dd>${esc(field.value)}</dd></div>`)
        .join('')}</dl>`
    : '';
  const schedule = info.schedule.length
    ? `<h3 class="complex-info-subhead">${icon('calendar-days')}청약 일정</h3><dl class="complex-info-list complex-info-schedule">${info.schedule
        .map((entry) => `<div><dt>${esc(entry.label)}</dt><dd>${scheduleValue(entry)}</dd></div>`)
        .join('')}</dl>`
    : '';
  const tel = info.inquiry ? telHref(info.inquiry.value) : null;
  const inquiry = info.inquiry
    ? `<p class="complex-info-inquiry"><span>${esc(info.inquiry.label)}</span>${
        tel ? `<a href="${esc(tel)}">${esc(info.inquiry.value)}</a>` : `<strong>${esc(info.inquiry.value)}</strong>`
      }</p>`
    : '';
  const note =
    info.status === 'partial'
      ? '<p class="complex-info-note">표의 일부 칸을 셀 위치로 짝지을 수 없어 확인한 항목만 보여 줍니다. 나머지는 공고 원문에서 확인하세요.</p>'
      : '';
  return `<section class="panel complex-info-panel" aria-label="단지 주요정보">
    <div class="complex-info-head">${title}${status}</div>
    <p class="complex-info-lead">공고문 첫머리 표의 문구를 그대로 옮겼습니다.${chip ? '' : ' 근거 쪽은 확인되지 않았습니다.'}</p>
    ${chip ? `<div class="evidence-action-row complex-info-source">${chip}</div>` : ''}
    ${note}${fields}${schedule}${inquiry}</section>`;
}

function componentRows(entry, labelOf) {
  return entry.items
    .map((item) => `<div><dt>${esc(labelOf(item))}</dt><dd>${esc(won(item.won))}</dd></div>`)
    .join('');
}

// 확인된 호실의 금액 구성(대지비·건축비·공급금액(A)·재분양비(B), 옵션 품목)과 '분양가 총액' 교차 확인.
export function priceComponentsView(detail, room, { open = false } = {}) {
  const entry = breakdownFor(detail, room);
  if (!entry) return '';
  const parts = [];
  const sale = entry.salePrice;
  if (sale && Array.isArray(sale.items)) {
    const resupply = sale.basis === 'resupply_base_plus_resale';
    const labelOf = (item) =>
      resupply && item.key === 'resale_cost' ? '재분양비(B)' : saleComponentLabels[item.key] ?? '구성 금액';
    parts.push(`<div class="price-component-group"><h4>분양가 구성</h4><p>${esc(saleBasisText[sale.basis] ?? '공급금액표 구성 금액')}</p>
      <dl>${componentRows(sale, labelOf)}<div class="price-component-total"><dt>${resupply ? '분양가 · 계(A+B)' : '분양가'}</dt><dd>${esc(won(sale.won))}</dd></div></dl></div>`);
  }
  const options = entry.requiredOptions;
  if (options && Array.isArray(options.items)) {
    parts.push(`<div class="price-component-group"><h4>필수 옵션 구성</h4><p>${esc(optionBasisText[options.basis] ?? '옵션표 품목 합계')}</p>
      <dl>${componentRows(options, (item) => item.label || '옵션 품목')}<div class="price-component-total"><dt>필수 옵션 · 계</dt><dd>${esc(won(options.won))}</dd></div></dl></div>`);
  }
  if (entry.subtotalCrosscheck) {
    const chip = evidenceChip(entry.subtotalCrosscheck.evidence, crosscheckId(room), room + ' 분양가 총액');
    parts.push(`<p class="price-crosscheck">${icon('circle-check')}<span>소계가 공고의 ‘분양가 총액’과 같습니다.</span>${chip}</p>`);
  }
  if (!parts.length) return '';
  return `<details class="price-components"${open ? ' open' : ''}><summary>${icon('rows-3')}금액 구성 보기${icon('chevron-down')}</summary>${parts.join('')}</details>`;
}
