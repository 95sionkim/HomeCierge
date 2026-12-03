import {
  areaClassLabel,
  badge,
  comparisonAreaCriterion,
  dateText,
  errorText,
  esc,
  icon,
  supplyLabel,
  won,
} from './display.js';
import { halfWon, noticeRange, priceLabel, tradeRange } from './comparison-values.js';
import { evidenceReasonLabel, formatMeters } from './comparison-scope.js';

const tradeNames = { sale: '아파트 매매', presale_right: '분양권', occupancy_right: '입주권' };
const tradeShortNames = { sale: '매매', presale_right: '분양권', occupancy_right: '입주권' };
const sourceLabels = {
  kapt: 'K-apt',
  building_register: '건축물대장',
  apt_trade: '국토부 매매 실거래',
  apt_rights: '국토부 분양·입주권',
  'synthetic-complex-register': '합성 단지 대장',
  'synthetic-region-register': '합성 지역 대장',
  'synthetic-coordinate-register': '합성 좌표 대장',
  'synthetic-area-register': '합성 면적 대응',
};

function labelSource(source) {
  if (typeof source !== 'string' || !source) return '출처 미확인';
  return sourceLabels[source] ?? source;
}

function manwon(value) {
  const amount = halfWon(value);
  if (amount === null) return '—';
  const fraction = ((amount % 20000n) * 5n).toString().padStart(5, '0').replace(/0+$/, '');
  return (amount / 20000n).toLocaleString('ko-KR') + (fraction ? '.' + fraction : '');
}

function locatorKey(ref) {
  if (!ref || typeof ref.recordId !== 'string' || typeof ref.source !== 'string') return null;
  if (!Number.isSafeInteger(ref.page) || !Number.isSafeInteger(ref.position)) return null;
  return `${ref.recordId}\0${ref.source}\0${ref.page}\0${ref.position}`;
}

function observationMap(evidenceDetail) {
  const map = new Map();
  for (const row of evidenceDetail?.tradeObservations ?? []) {
    const key = locatorKey(row);
    if (key) map.set(key, row);
  }
  return map;
}

// R-09: 이름만으로 단지를 연결하지 않는다. 지역코드·단지번호·지번·도로명 식별 키만 대조한다.
function verifiedIdentityKeys(identifiers) {
  if (!identifiers || typeof identifiers !== 'object') return [];
  const keys = [];
  const sgg = identifiers.sggCd;
  const name = identifiers.aptNm;
  const seq = identifiers.aptSeq;
  const umd = identifiers.umdNm;
  const jibun = identifiers.jibun;
  const road = identifiers.roadNm;
  const roadMain = identifiers.roadNmBonbun;
  const roadSub = identifiers.roadNmBubun ?? '';
  if (sgg && seq) keys.push(`seq:${sgg}:${seq}`);
  if (sgg && umd && name && jibun) keys.push(`parcel:${sgg}:${umd}:${name}:${jibun}`);
  if (sgg && name && road && roadMain) keys.push(`road:${sgg}:${name}:${road}:${roadMain}:${roadSub}`);
  return keys;
}

function formatRoadAddress(id) {
  if (!id?.roadNm) return null;
  const main = id.roadNmBonbun ? String(Number(id.roadNmBonbun) || id.roadNmBonbun) : '';
  const sub = id.roadNmBubun && Number(id.roadNmBubun) > 0 ? '-' + String(Number(id.roadNmBubun)) : '';
  return [id.roadNm, main + sub].filter(Boolean).join(' ');
}

function formatJibun(id) {
  if (id?.jibun) return id.jibun;
  if (id?.bonbun) {
    const main = String(Number(id.bonbun) || id.bonbun);
    const sub = id.bubun && Number(id.bubun) > 0 ? '-' + String(Number(id.bubun)) : '';
    return main + sub;
  }
  return null;
}

function emptyDash(ariaLabel = '값 없음') {
  return `<span class="hc-cell-empty" aria-label="${esc(ariaLabel)}">—</span>`;
}

function uniqueValues(items) {
  return [...new Set(items.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()))];
}

function formatSupplyAreaRefValue(complex) {
  const ref = complex?.supplyAreaReference;
  if (ref && typeof ref === 'object') {
    if (ref.status === 'single' && ref.m2) {
      const s = supplyLabel(ref.m2);
      return s !== '면적 미확인' ? esc(s) : emptyDash('참고 공급면적 없음');
    }
    if (ref.status === 'range' && ref.minM2 && ref.maxM2) {
      const low = supplyLabel(ref.minM2);
      const high = supplyLabel(ref.maxM2);
      if (low !== '면적 미확인' && high !== '면적 미확인') {
        return esc(`${low.replace(/㎡$/, '')}–${high}`);
      }
      return emptyDash('참고 공급면적 없음');
    }
    if (ref.status === 'restricted_for_llm') {
      return '제공 제한';
    }
    return emptyDash('참고 공급면적 없음');
  }
  if (complex?.supplyAreaM2) {
    const s = supplyLabel(complex.supplyAreaM2);
    return s !== '면적 미확인' ? esc(s) : emptyDash('참고 공급면적 없음');
  }
  return emptyDash('참고 공급면적 없음');
}

function renderPropertyValues(values, { code = false } = {}) {
  if (!values.length) return emptyDash();
  if (values.length === 1) {
    return code ? `<span class="code">${esc(values[0])}</span>` : esc(values[0]);
  }
  const textHtml = code
    ? `<span class="code">${esc(values.join(' · '))}</span>`
    : `<span>${esc(values.join(' · '))}</span>`;
  return `<div class="sheet-inline-list">${textHtml} ${badge('conflict', 'link-2-off', '출처 충돌')}</div>`;
}

// 사용승인일은 오직 characteristics의 approvalDate 항목만 읽는다(실거래 buildYear로 대체 금지).
function renderApprovalDate(characteristics) {
  const matching = (characteristics ?? []).filter((c) => c && c.field === 'approvalDate');
  if (!matching.length) return emptyDash();

  const confirmed = matching.filter((c) => c.status === 'confirmed' && c.value != null);
  const conflicts = matching.filter((c) => c.status === 'conflict');
  const failed = matching.filter((c) => c.status === 'failed');

  const distinctConfirmed = new Map();
  for (const item of confirmed) {
    const valStr = String(item.value);
    const sources = distinctConfirmed.get(valStr) ?? [];
    sources.push(labelSource(item.evidence?.source));
    distinctConfirmed.set(valStr, sources);
  }

  const valueConflict = distinctConfirmed.size > 1 || conflicts.length > 0;
  if (valueConflict) {
    const segments = [];
    if (distinctConfirmed.size > 0) {
      const rendered = [...distinctConfirmed.entries()]
        .map(([raw, sources]) => `${dateText(raw)} (${[...new Set(sources)].join(', ')})`)
        .join(' · ');
      segments.push(`<span class="num">${esc(rendered)}</span>`);
    }
    const conflictSources = uniqueValues(conflicts.map((c) => labelSource(c.evidence?.source)));
    segments.push(
      badge(
        'conflict',
        'link-2-off',
        conflictSources.length ? `출처 충돌 (${conflictSources.join('·')})` : '출처 충돌',
      ),
    );
    return `<div class="sheet-inline-list">${segments.join(' ')}</div>`;
  }

  if (failed.length > 0 && distinctConfirmed.size === 0) {
    return `<div class="sheet-inline-list">${emptyDash()} ${badge('failed', 'triangle-alert', '조회 실패')}</div>`;
  }

  if (distinctConfirmed.size === 1) {
    const [raw] = distinctConfirmed.keys();
    const formatted = dateText(raw);
    if (failed.length > 0) {
      return `<div class="sheet-inline-list"><span class="num">${esc(formatted)}</span> ${badge('failed', 'triangle-alert', '조회 실패')}</div>`;
    }
    return formatted !== '—' ? `<span class="num">${esc(formatted)}</span>` : emptyDash();
  }

  return emptyDash();
}

function renderPriceRange(stat, notice, kind) {
  const range = tradeRange(stat);
  if (!range) {
    return `<div class="complex-price-card">
      <dl class="complex-price-metrics">
        <div><dt>최저</dt><dd>${emptyDash()}</dd></div>
        <div class="complex-median"><dt>중위</dt><dd>${emptyDash()}</dd></div>
        <div><dt>최고</dt><dd>${emptyDash()}</dd></div>
      </dl>
      ${notice ? `<p class="complex-notice-price"><span>공고 소계</span><strong>${esc(priceLabel(notice))}</strong></p>` : ''}
      <p class="complex-price-empty-note">${esc(`${tradeNames[kind] ?? '해당 종류'} 유효 거래 없음`)}</p>
    </div>`;
  }

  const values = [range.min, range.max, ...(notice ? [notice.min, notice.max] : [])]
    .sort((a, b) => (halfWon(a) < halfWon(b) ? -1 : halfWon(a) > halfWon(b) ? 1 : 0));
  const first = halfWon(values[0]);
  const spread = halfWon(values.at(-1)) - first;
  const pos = (v) => (spread === 0n ? 50 : 8 + (Number(((halfWon(v) - first) * 10000n) / spread) / 100) * 0.84);
  const rawLeft = pos(range.min);
  const rawRight = pos(range.max);
  const medianPos = pos(range.mid);
  const width = Math.max(2, rawRight - rawLeft);
  const left = rawRight - rawLeft < 2 ? Math.max(0, Math.min(98, medianPos - 1)) : rawLeft;
  const noticeMid = notice
    ? halfWon(notice.min) === halfWon(notice.max)
      ? pos(notice.min)
      : (pos(notice.min) + pos(notice.max)) / 2
    : null;

  const axisLabel = `실거래 최저 ${won(range.min)}, 중위 ${won(range.mid)}, 최고 ${won(range.max)}${
    notice ? `. 공고 소계 ${priceLabel(notice)}` : ''
  }`;
  const isRights = kind === 'presale_right' || kind === 'occupancy_right';

  return `<div class="complex-price-card">
    <dl class="complex-price-metrics">
      <div><dt>최저</dt><dd>${esc(won(range.min))}</dd></div>
      <div class="complex-median"><dt>중위</dt><dd>${esc(won(range.mid))}</dd></div>
      <div><dt>최고</dt><dd>${esc(won(range.max))}</dd></div>
    </dl>
    <div class="complex-price-axis" role="img" aria-label="${esc(axisLabel)}">
      <span class="complex-axis-line"></span>
      <span class="complex-axis-range" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></span>
      <span class="complex-axis-median" style="left:${medianPos.toFixed(2)}%"></span>
      ${noticeMid !== null ? `<span class="complex-axis-notice" style="left:${noticeMid.toFixed(2)}%"></span>` : ''}
    </div>
    ${notice ? `<p class="complex-notice-price"><span>공고 소계</span><strong>${esc(priceLabel(notice))}</strong></p>` : ''}
    ${isRights ? '<p class="complex-price-note">신고된 권리 거래금액입니다.</p>' : ''}
  </div>`;
}

function collectComplexTrades(comparison, complex, evidenceDetail) {
  const obsByKey = observationMap(evidenceDetail);
  const includedKeys = new Set();
  const identityKeys = new Set();
  const includedRows = [];
  const matchedIdentifiers = [];

  for (const kind of Object.keys(tradeNames)) {
    const stat = complex.tradeStats?.[kind];
    if (!stat || !Array.isArray(stat.observations)) continue;
    for (const obs of stat.observations) {
      const key = locatorKey(obs);
      if (key) includedKeys.add(key);
      const snapObs = key ? obsByKey.get(key) : null;
      if (snapObs?.identifiers) {
        matchedIdentifiers.push(snapObs.identifiers);
        for (const idKey of verifiedIdentityKeys(snapObs.identifiers)) identityKeys.add(idKey);
      }
      includedRows.push({
        bucket: 'included',
        kind,
        contractDate: obs.contractDate ?? snapObs?.contractDate ?? null,
        exclusiveAreaM2: obs.exclusiveAreaM2 ?? snapObs?.exclusiveAreaM2 ?? null,
        supplyAreaM2: complex.supplyAreaM2 ?? null,
        floor: obs.floor ?? snapObs?.floor ?? null,
        won: obs.won ?? snapObs?.amountWon ?? null,
        status: stat.status === 'provisional' ? 'provisional' : 'confirmed',
        reasonCode: null,
        cancelled: false,
        cancellationDate: null,
        page: obs.page,
        position: obs.position,
      });
    }
  }

  const excludedRows = [];
  for (const ex of comparison.exclusions ?? []) {
    if (!ex || typeof ex !== 'object') continue;
    const key = locatorKey(ex.reference);
    if (key && includedKeys.has(key)) continue;
    const snapObs = key ? obsByKey.get(key) : null;
    let belongs = ex.complexId === complex.complexId;
    if (!belongs && ex.complexId === null && snapObs?.identifiers && identityKeys.size > 0) {
      const exKeys = verifiedIdentityKeys(snapObs.identifiers);
      belongs = exKeys.some((k) => identityKeys.has(k));
    }
    if (!belongs) continue;
    if (snapObs?.identifiers) matchedIdentifiers.push(snapObs.identifiers);
    excludedRows.push({
      bucket: 'excluded',
      kind: ex.tradeKind ?? snapObs?.tradeKind ?? null,
      contractDate: snapObs?.contractDate ?? null,
      exclusiveAreaM2: snapObs?.exclusiveAreaM2 ?? ex.exclusiveAreaM2 ?? null,
      supplyAreaM2: ex.supplyAreaM2 ?? null,
      floor: snapObs?.floor ?? null,
      won: snapObs?.amountWon ?? null,
      status: 'excluded',
      reasonCode: ex.reasonCode,
      cancelled: ex.reasonCode === 'cancelled_trade' || snapObs?.cancellationStatus === 'cancelled',
      cancellationDate: snapObs?.cancellationDate ?? null,
      page: ex.reference?.page ?? null,
      position: ex.reference?.position ?? null,
    });
  }

  const heldRows = [];
  for (const hold of comparison.holds ?? []) {
    if (!hold || typeof hold !== 'object') continue;
    const refs = hold.reference ? [hold.reference] : Array.isArray(hold.references) ? hold.references : [null];
    for (const ref of refs) {
      const key = locatorKey(ref);
      const snapObs = key ? obsByKey.get(key) : null;
      let belongs = hold.complexId === complex.complexId;
      if (!belongs && hold.complexId == null && snapObs?.identifiers && identityKeys.size > 0) {
        const holdKeys = verifiedIdentityKeys(snapObs.identifiers);
        belongs = holdKeys.some((k) => identityKeys.has(k));
      }
      if (!belongs) continue;
      if (snapObs?.identifiers) matchedIdentifiers.push(snapObs.identifiers);
      heldRows.push({
        bucket: 'held',
        kind: hold.tradeKind ?? snapObs?.tradeKind ?? null,
        contractDate: snapObs?.contractDate ?? null,
        exclusiveAreaM2: snapObs?.exclusiveAreaM2 ?? null,
        supplyAreaM2: null,
        floor: snapObs?.floor ?? null,
        won: snapObs?.amountWon ?? null,
        status: 'held',
        reasonCode: hold.reasonCode,
        cancelled: false,
        cancellationDate: null,
        page: ref?.page ?? null,
        position: ref?.position ?? null,
      });
    }
  }

  const byDateDesc = (a, b) =>
    (b.contractDate ?? '').localeCompare(a.contractDate ?? '') ||
    (a.page ?? 0) - (b.page ?? 0) ||
    (a.position ?? 0) - (b.position ?? 0);

  return {
    includedRows: includedRows.sort(byDateDesc),
    excludedRows: excludedRows.sort(byDateDesc),
    heldRows: heldRows.sort(byDateDesc),
    matchedIdentifiers,
  };
}

function shortCancelDate(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const value = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.slice(2).replaceAll('-', '.') : value;
}

function renderRecordRow(row) {
  const dateDisplay = row.contractDate
    ? `<time>${esc(dateText(row.contractDate))}</time>`
    : emptyDash();
  const heldNote =
    row.bucket === 'held'
      ? `<small class="complex-record-note complex-record-note-held">${esc(`보류 · ${evidenceReasonLabel(row.reasonCode)}`)}</small>`
      : '';
  const areaText = row.exclusiveAreaM2 ? supplyLabel(row.exclusiveAreaM2) : '면적 미확인';
  const areaHtml = areaText !== '면적 미확인' ? esc(areaText) : emptyDash();
  const floorHtml = row.floor ? `${esc(row.floor)}층` : emptyDash();
  const amountText = row.won ? manwon(row.won) : '—';

  let amountHtml;
  if (row.cancelled) {
    const cancelDate = shortCancelDate(row.cancellationDate);
    const cancelTag = cancelDate ? `해제 ${cancelDate}` : '해제';
    const strike = row.won
      ? `<s class="cancelled-amount" title="${esc(won(row.won))} (해제)" aria-label="해제된 거래 금액 ${esc(amountText)}만 원">${esc(amountText)}</s>`
      : emptyDash();
    amountHtml = `${strike}<small class="complex-record-note">${esc(cancelTag)}</small>`;
  } else if (row.won) {
    const provisionalNote =
      row.bucket === 'included' && row.status === 'provisional'
        ? '<small class="complex-record-note">잠정</small>'
        : '';
    amountHtml = `<span title="${esc(won(row.won))}">${esc(amountText)}</span>${provisionalNote}`;
  } else {
    amountHtml = emptyDash();
  }

  const rowClass = row.cancelled
    ? 'complex-record-row cancelled'
    : row.bucket === 'held'
      ? 'complex-record-row is-held-row'
      : 'complex-record-row';

  return `<tr class="${rowClass}">
    <td>${dateDisplay}${heldNote}</td>
    <td>${areaHtml}</td>
    <td>${floorHtml}</td>
    <td>${amountHtml}</td>
  </tr>`;
}

function renderRecordTable(rows, regionLabel, complexName) {
  return `<div class="complex-record-scroll" role="region" tabindex="0" aria-label="${esc(regionLabel)}">
    <table class="complex-record-table">
      <caption class="sr-only">${esc(complexName || '단지')} ${esc(regionLabel)}. 금액 단위는 만 원입니다.</caption>
      <colgroup>
        <col style="width:31%" />
        <col style="width:25%" />
        <col style="width:16%" />
        <col style="width:28%" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">계약일</th>
          <th scope="col">전용면적</th>
          <th scope="col">층</th>
          <th scope="col">금액</th>
        </tr>
      </thead>
      <tbody>${rows.map(renderRecordRow).join('')}</tbody>
    </table>
  </div>`;
}

export function createComplexDetailSheet({ sheet, announce, loadEvidence }) {
  let state = null;
  let reqToken = 0;

  function close({ restoreFocus = true } = {}) {
    const trigger = state?.trigger;
    ++reqToken;
    state = null;
    if (sheet.dataset.sheet === 'complex') {
      delete sheet.dataset.sheet;
      if (sheet.open) sheet.close();
      sheet.innerHTML = '';
    }
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }

  function renderSheet() {
    if (!state) return;
    const { comparison, complex, role, activeKind, filter, evidenceDetail, loading, error } = state;
    const isTarget = role === 'target';
    const availableKinds = Object.keys(tradeNames).filter((k) => tradeRange(complex.tradeStats?.[k]));
    const displayKind = availableKinds.includes(activeKind) ? activeKind : (availableKinds[0] ?? activeKind ?? 'sale');
    const stat = complex.tradeStats?.[displayKind] ?? null;
    const notice = noticeRange(comparison.noticePrice);
    const trades = collectComplexTrades(comparison, complex, evidenceDetail);

    const aptSeqs = uniqueValues(trades.matchedIdentifiers.map((i) => i.aptSeq));
    const umdNamesFromObs = uniqueValues(trades.matchedIdentifiers.map((i) => i.umdNm));
    const poolEntry = (comparison.candidatePool ?? []).find((entry) => entry?.complexId === complex.complexId);
    const poolLocalityName =
      typeof poolEntry?.localityName === 'string' && poolEntry.localityName.trim()
        ? poolEntry.localityName.trim()
        : null;
    const umdNames = umdNamesFromObs.length ? umdNamesFromObs : poolLocalityName ? [poolLocalityName] : [];
    const jibuns = uniqueValues(trades.matchedIdentifiers.map(formatJibun));
    const roads = uniqueValues(trades.matchedIdentifiers.map(formatRoadAddress));

    const matchesKind = (row) => availableKinds.length <= 1 || row.kind === null || row.kind === displayKind;
    const includedRows = trades.includedRows.filter(matchesKind);
    const otherAreaRows = trades.excludedRows.filter(
      (row) =>
        matchesKind(row) &&
        !row.cancelled &&
        (row.reasonCode === 'outside_area_class' || row.reasonCode === 'outside_supply_area'),
    );
    const cancelledRows = trades.excludedRows.filter((row) => matchesKind(row) && row.cancelled);
    const heldRows = trades.heldRows.filter(matchesKind);
    const activeFilter = filter === 'other-area' && otherAreaRows.length > 0 ? 'other-area' : 'included';

    const criterion = comparisonAreaCriterion(comparison);
    const isAreaClass = criterion.basis === 'exclusive_area_class';
    const resolvedAreaClass = complex.areaClass ?? criterion.areaClass;
    const hasAreaClass = Number.isSafeInteger(resolvedAreaClass) && resolvedAreaClass >= 1;

    const criteriaAreaHtml = isAreaClass
      ? hasAreaClass
        ? esc(areaClassLabel(resolvedAreaClass))
        : emptyDash('평형 미확인')
      : complex.supplyAreaM2 && supplyLabel(complex.supplyAreaM2) !== '면적 미확인'
        ? esc(`공급 ${supplyLabel(complex.supplyAreaM2)}`)
        : emptyDash('면적 미확인');

    const dist = complex.distance;
    const distDisplay = isTarget
      ? emptyDash('대상 단지')
      : dist?.status === 'confirmed' && typeof dist.meters === 'number'
        ? `<span class="num">${esc(formatMeters(dist.meters))}</span>`
        : dist?.status === 'conflict'
          ? `${emptyDash('좌표 충돌')} ${badge('conflict', 'link-2-off', '좌표 충돌')}`
          : emptyDash('거리 미확인');

    const rankChip = isTarget
      ? badge('zero', 'info', '자체 거래 · 별도 참고')
      : Number.isSafeInteger(complex.rank)
        ? `<span class="scope-rank-chip">${complex.rank}순위</span>`
        : badge('partial', 'circle-pause', '순위 보류');

    const umdSubtitle = umdNames.length ? umdNames.join('·') : null;
    const areaSubtitle = isAreaClass
      ? hasAreaClass
        ? areaClassLabel(resolvedAreaClass)
        : null
      : complex.supplyAreaM2 && supplyLabel(complex.supplyAreaM2) !== '면적 미확인'
        ? `공급 ${supplyLabel(complex.supplyAreaM2)}`
        : null;
    const subtitleParts = [umdSubtitle, areaSubtitle, tradeShortNames[displayKind] ?? null].filter(Boolean);

    const cancelledDetailsHtml = cancelledRows.length
      ? `<details class="complex-cancelled-trades">
          <summary><span>해제 거래 ${cancelledRows.length}건 보기</span>${icon('chevron-down')}</summary>
          ${renderRecordTable(cancelledRows, '해제 거래', complex.name)}
        </details>`
      : '';

    const heldDetailsHtml = heldRows.length
      ? `<details class="complex-held-trades" open>
          <summary><span>보류 거래 ${heldRows.length}건</span>${icon('chevron-down')}</summary>
          ${renderRecordTable(heldRows, '보류 거래', complex.name)}
        </details>`
      : '';

    const includedPanelHtml = `<div id="complex-included-panel" role="tabpanel" aria-labelledby="complex-included-tab"${activeFilter === 'included' ? '' : ' hidden'}>
      ${
        includedRows.length
          ? renderRecordTable(includedRows, '같은 평형 거래', complex.name)
          : '<p class="sheet-empty-list">같은 평형 유효 거래가 없습니다.</p>'
      }
      ${cancelledDetailsHtml}
      ${heldDetailsHtml}
    </div>`;

    const otherAreaPanelHtml = otherAreaRows.length
      ? `<div id="complex-other-area-panel" role="tabpanel" aria-labelledby="complex-other-area-tab"${activeFilter === 'other-area' ? '' : ' hidden'}>
          ${renderRecordTable(otherAreaRows, '다른 평형 거래', complex.name)}
        </div>`
      : '';

    sheet.dataset.sheet = 'complex';
    sheet.innerHTML = `<div class="hc-sheet-shell complex-drawer-shell">
      <header class="hc-sheet-head complex-drawer-head">
        <div class="hc-sheet-title-wrap">
          <div class="tag-row complex-drawer-tags">${rankChip}${comparison.dataOrigin === 'synthetic' ? badge('closed', 'layers', '합성 자료') : ''}</div>
          <h2 id="sheet-title">${esc(complex.name || '단지 상세')}</h2>
          ${subtitleParts.length ? `<p class="hc-sheet-sub">${esc(subtitleParts.join(' · '))}</p>` : ''}
        </div>
        <button type="button" class="complex-drawer-x" data-sheet-close aria-label="단지 상세 닫기">${icon('x')}</button>
      </header>
      <div class="hc-sheet-body complex-drawer-body" tabindex="0">
        ${isTarget ? `<div class="scope-rule-note" role="note">${icon('info')}<span>대상 단지 자체 거래입니다. 주변 비교표와 최대 5단지 집계에서 제외한 별도 참고 자료입니다.</span></div>` : ''}
        ${loading ? `<div class="sheet-status-banner" role="status">${icon('loader-circle', 'spin')}<span>수집본의 식별 근거와 제외 거래를 불러오고 있습니다.</span></div>` : ''}
        ${error ? `<div class="sheet-error-banner" role="alert">${icon('triangle-alert')}<span>${esc(errorText(error))}</span></div>` : ''}

        <section class="sheet-section complex-price-section" aria-labelledby="complex-price-title">
          <div class="sheet-section-head">
            <h3 id="complex-price-title">실거래 가격 비교</h3>
            ${
              availableKinds.length > 1
                ? `<div class="segmented sheet-seg" role="group" aria-label="거래 종류 선택">${availableKinds
                    .map(
                      (k) =>
                        `<button type="button" data-complex-kind="${esc(k)}" aria-pressed="${k === displayKind}">${esc(tradeShortNames[k])}</button>`,
                    )
                    .join('')}</div>`
                : ''
            }
          </div>
          ${renderPriceRange(stat, notice, displayKind)}
        </section>

        <section class="sheet-section complex-criteria-section" aria-label="비교 정보">
          <dl class="complex-criteria">
            <div><dt>비교 평형</dt><dd>${criteriaAreaHtml}</dd></div>
            <div><dt>거리</dt><dd>${distDisplay}</dd></div>
            <div><dt>참고 공급면적</dt><dd>${formatSupplyAreaRefValue(complex)}</dd></div>
          </dl>
        </section>

        <section class="sheet-section complex-properties-section" aria-labelledby="complex-properties-title">
          <h3 id="complex-properties-title">단지 특성</h3>
          <dl class="complex-properties">
            <div><dt>실거래 단지 번호</dt><dd>${renderPropertyValues(aptSeqs, { code: true })}</dd></div>
            <div><dt>법정동</dt><dd>${renderPropertyValues(umdNames)}</dd></div>
            <div><dt>지번</dt><dd>${renderPropertyValues(jibuns)}</dd></div>
            <div><dt>도로명</dt><dd>${renderPropertyValues(roads)}</dd></div>
            <div><dt>사용승인일</dt><dd>${renderApprovalDate(complex.characteristics)}</dd></div>
          </dl>
        </section>

        <section class="sheet-section complex-transactions" aria-labelledby="complex-transactions-title">
          <div class="complex-transactions-heading">
            <h3 id="complex-transactions-title">거래 내역</h3>
            <span>단위 만 원</span>
          </div>
          <div class="complex-record-tabs" role="tablist" aria-label="거래 보기">
            <button
              type="button"
              role="tab"
              id="complex-included-tab"
              aria-controls="complex-included-panel"
              aria-selected="${activeFilter === 'included'}"
              tabindex="${activeFilter === 'included' ? '0' : '-1'}"
              data-trade-filter="included"
            >같은 평형 거래 <span>${includedRows.length}</span></button>
            ${
              otherAreaRows.length
                ? `<button
                    type="button"
                    role="tab"
                    id="complex-other-area-tab"
                    aria-controls="complex-other-area-panel"
                    aria-selected="${activeFilter === 'other-area'}"
                    tabindex="${activeFilter === 'other-area' ? '0' : '-1'}"
                    data-trade-filter="other-area"
                  >다른 평형 보기 <span>${otherAreaRows.length}</span></button>`
                : ''
            }
          </div>
          ${includedPanelHtml}
          ${otherAreaPanelHtml}
        </section>
      </div>
      <footer class="hc-sheet-foot complex-drawer-footer">
        <button type="button" class="action secondary" data-sheet-close>닫기</button>
      </footer>
    </div>`;
  }

  async function open({ comparison, complexId, role = 'comparable', tradeKind = 'sale', evidenceDetail = null, trigger = null, runContext = null }) {
    if (!comparison || !complexId) return;
    const pool = role === 'target' ? comparison.targetReferences : comparison.comparables;
    const complex = (pool ?? []).find((c) => c.complexId === complexId);
    if (!complex) return;
    const token = ++reqToken;
    state = {
      comparison,
      complex,
      role,
      activeKind: tradeKind,
      filter: 'included',
      evidenceDetail,
      loading: !evidenceDetail && Boolean(loadEvidence && runContext),
      error: null,
      trigger,
    };
    renderSheet();
    if (!sheet.open) sheet.showModal();
    sheet.querySelector('[data-sheet-close]')?.focus({ preventScroll: true });
    announce?.(`${complex.name || '단지'} 상세 정보를 열었습니다.`);

    if (!evidenceDetail && loadEvidence && runContext) {
      try {
        const loaded = await loadEvidence(runContext);
        if (token !== reqToken || !state) return;
        state.evidenceDetail = loaded;
        state.loading = false;
        renderSheet();
      } catch (err) {
        if (token !== reqToken || !state) return;
        state.loading = false;
        state.error = err;
        renderSheet();
      }
    }
  }

  sheet.addEventListener('click', (event) => {
    if (sheet.dataset.sheet !== 'complex' || !state) return;
    if (event.target === sheet) {
      const rect = sheet.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        close();
      }
      return;
    }
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-sheet-close')) {
      close();
      return;
    }
    if (btn.dataset.complexKind && Object.hasOwn(tradeNames, btn.dataset.complexKind)) {
      state.activeKind = btn.dataset.complexKind;
      renderSheet();
      sheet.querySelector(`[data-complex-kind="${CSS.escape(state.activeKind)}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (btn.dataset.tradeFilter) {
      state.filter = btn.dataset.tradeFilter;
      renderSheet();
      sheet.querySelector(`[data-trade-filter="${CSS.escape(state.filter)}"]`)?.focus({ preventScroll: true });
    }
  });

  sheet.addEventListener('keydown', (event) => {
    if (sheet.dataset.sheet !== 'complex' || !state) return;
    if (!event.target?.matches?.('[data-trade-filter]')) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...sheet.querySelectorAll('[data-trade-filter]')];
    if (tabs.length < 2) return;
    event.preventDefault();
    const currentIndex = tabs.indexOf(event.target);
    let nextIndex = currentIndex;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    const nextFilter = tabs[nextIndex]?.dataset?.tradeFilter;
    if (!nextFilter) return;
    state.filter = nextFilter;
    renderSheet();
    sheet.querySelector(`[data-trade-filter="${CSS.escape(state.filter)}"]`)?.focus({ preventScroll: true });
  });

  sheet.addEventListener('cancel', (event) => {
    if (sheet.dataset.sheet !== 'complex') return;
    event.preventDefault();
    close();
  });

  return {
    open,
    close,
    reset() {
      close({ restoreFocus: false });
    },
    isOpen() {
      return Boolean(state && sheet.open && sheet.dataset.sheet === 'complex');
    },
  };
}
