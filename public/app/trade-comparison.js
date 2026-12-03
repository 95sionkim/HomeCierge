import { badge, dateText, esc, icon, won } from './display.js';
import { halfWon, noticeRange, priceLabel, tradeRange } from './comparison-values.js';
export { noticeRange, priceLabel } from './comparison-values.js';

export const tradeNames = { sale: '아파트 매매', presale_right: '분양권', occupancy_right: '입주권' };

function manwon(value) {
  const amount = halfWon(value);
  if (amount === null) return '—';
  const fraction = ((amount % 20000n) * 5n).toString().padStart(5, '0').replace(/0+$/, '');
  return (amount / 20000n).toLocaleString('ko-KR') + (fraction ? '.' + fraction : '');
}

function rangeChart(price, rows) {
  const trades = rows.filter(row => row.range);
  if (!trades.length) return '';
  const series = [...(price ? [{ name: '공고 소계', range: price, notice: true }] : []), ...trades];
  const edges = series.flatMap(row => [row.range.min, row.range.max])
    .sort((a, b) => halfWon(a) < halfWon(b) ? -1 : halfWon(a) > halfWon(b) ? 1 : 0);
  const first = halfWon(edges[0]), spread = halfWon(edges.at(-1)) - first;
  const position = value => spread === 0n ? 50 : Number((halfWon(value) - first) * 10000n / spread) / 100;
  return `<figure class="market-chart"><figcaption>가격 분포</figcaption>
    <div class="chart-legend">${price ? '<span class="legend-notice">공고 소계</span>' : ''}<span class="legend-trade">실거래 최저–최고 · 중위값</span></div>
    ${series.map(({ name, range, notice }) => `<div class="chart-series${notice ? ' notice-series' : ''}">
      <span class="series-name">${esc(name)}</span><span class="series-track" aria-hidden="true"><i style="left:${position(range.min)}%;right:${100 - position(range.max)}%"></i>
      ${range.mid ? `<b style="left:${position(range.mid)}%"></b>` : ''}</span><strong>${esc(range.mid ? won(range.mid) : priceLabel(range))}</strong></div>`).join('')}
    <div class="chart-axis" aria-hidden="true"><div><span>${esc(won(edges[0]))}</span>${spread ? `<span>${esc(won(edges.at(-1)))}</span>` : ''}</div></div>
    </figure>`;
}

function statsTable(rows, name, kind) {
  return `<div class="trade-scroll" role="region" tabindex="0" aria-label="${esc(name)}"><table role="table" class="data-table trade-table comparison-table">
    <caption class="sr-only">${esc(name)}. 가격 단위는 만 원입니다.</caption><colgroup><col style="width:21%" /><col style="width:25%" /><col style="width:9%" /><col style="width:15%" /><col style="width:15%" /><col style="width:15%" /></colgroup><thead><tr><th scope="col">단지</th><th scope="col">거래 근거</th><th scope="col">건수</th><th scope="col">최저</th><th scope="col">중위</th><th scope="col">최고</th></tr></thead>
    <tbody>
    ${rows.map(({ complexId, role, name, stat, range, manual }, index) => {
      const observations = stat?.observations ?? [];
      const rowKey = `${kind ?? ''}:${role}:${complexId || name}:${index}`;
      const detailId = `trade-evidence-${role}-${index}`;
      const statusBadge = !range
        ? badge('unknown', 'circle-help', '미확인')
        : stat.status === 'provisional'
          ? badge('partial', 'circle-pause', '잠정')
          : '';
      const evidenceButton = observations.length
        ? `<button type="button" class="trade-evidence-toggle" data-trade-evidence-toggle="${esc(detailId)}" data-preserve-disclosure="${esc(`market-row:${rowKey}`)}" aria-controls="${esc(detailId)}" aria-expanded="false" aria-label="${esc(name)} 실거래 근거">${icon('database')}<span>실거래 근거</span>${icon('chevron-down')}</button>`
        : '';
      const evidenceCell = statusBadge && evidenceButton
        ? `<div class="trade-evidence-cell">${statusBadge}${evidenceButton}</div>`
        : statusBadge || evidenceButton || '—';
      const detailRow = observations.length
        ? `<tr class="trade-evidence-row" id="${esc(detailId)}" hidden><td colspan="6"><div class="trade-evidence-content"><table class="trade-transactions-table"><caption class="sr-only">${esc(name)} 실거래 근거. 금액 단위는 만 원입니다.</caption><colgroup><col style="width:44%" /><col style="width:20%" /><col style="width:36%" /></colgroup><thead><tr><th scope="col">계약일</th><th scope="col">층</th><th scope="col">금액</th></tr></thead><tbody>${observations.map(obs => `<tr><td>${esc(dateText(obs.contractDate))}</td><td>${obs.floor != null && String(obs.floor).trim() !== '' ? esc(obs.floor) + '층' : '—'}</td><td title="${esc(won(obs.won))}">${esc(manwon(obs.won))}</td></tr>`).join('')}</tbody></table></div></td></tr>`
        : '';
      return `<tr class="trade-data-row"><th scope="row"><span class="trade-complex-name">${esc(name)}</span>${manual ? '<span class="manual-replace-tag">직접 교체</span>' : ''}</th>
      <td>${evidenceCell}</td>
      <td>${range ? stat.count + '건' : '—'}${range && stat.smallSample ? '<small>소표본</small>' : ''}</td>
      ${['min', 'mid', 'max'].map(k => `<td${range ? ' title="' + esc(won(range[k])) + '"' : ''}>${range ? manwon(range[k]) : '—'}</td>`).join('')}</tr>${detailRow}`;
    }).join('')}
    </tbody></table></div>`;
}

function rowsFor(candidates, kind, role) {
  return (candidates ?? []).map(c => ({
    complexId: typeof c.complexId === 'string' && c.complexId ? c.complexId : null,
    role,
    name: c.name || '단지명 미확인',
    stat: c.tradeStats?.[kind],
    range: tradeRange(c.tradeStats?.[kind]),
    manual: c.selectionReason === 'manual_replacement',
  }));
}

export function marketView(data, kind) {
  const configured = Array.isArray(data.conditions?.tradeKinds) ? data.conditions.tradeKinds : Object.keys(data.tradeKinds ?? {});
  const kinds = Object.keys(tradeNames).filter(key => configured.includes(key));
  const active = kinds.includes(kind) ? kind : kinds[0];
  const rows = rowsFor(data.comparables, active, 'comparable');
  const own = rowsFor(data.targetReferences, active, 'target');
  const price = noticeRange(data.noticePrice);
  const rankPending = data.holds?.some(h =>
    ['straight_line_distance_unverified', 'straight_line_coordinate_conflict', 'straight_line_distance_tie'].includes(h.reasonCode));
  const hasEligibleCandidates = kind => rankPending &&
    data.candidatePool?.some(candidate => candidate.eligible && candidate.tradeKinds?.includes(kind));
  const verifiedZero = kinds.filter(k => {
    const scope = data.tradeKinds?.[k];
    return !hasEligibleCandidates(k) && scope?.conclusion === 'normal_zero' &&
      scope.collectionStatus === 'complete' && scope.unresolvedRows === 0;
  });
  const hasStats = rows.some(row => row.range);
  const name = tradeNames[active] ?? '거래';
  const emptyText = hasEligibleCandidates(active)
    ? '거래가 확인된 단지 후보가 있습니다. 직선거리 순위가 보류되어 비교 단지의 통계를 표시하지 못했습니다.'
    : verifiedZero.includes(active) ? '적용한 범위에서 ' + name + ' 거래가 0건으로 확인됐습니다.'
      : rows.length || own.length ? '현재 자료로 ' + name + ' 비교 가격을 산출할 수 없습니다.' : '현재 자료로 주변 실거래 가격을 비교할 수 없습니다.';
  return `<section class="panel market-panel" aria-label="주변 실거래 비교">
    <div class="market-head"><div class="panel-title">${icon('chart-no-axes-combined')}<h2>주변 실거래 비교</h2></div>${rows.length ? `<span class="small muted">비교 단지 ${rows.length}곳</span>` : ''}</div>
    ${(rows.length || own.length) && kinds.length > 1 ? `<div class="segmented trade-selector" aria-label="거래 유형" role="group" data-choice-group>${kinds.map(k => `<button type="button" data-trade-kind="${k}" aria-pressed="${k === active}" tabindex="${k === active ? 0 : -1}">${tradeNames[k]}</button>`).join('')}</div>` : ''}
    ${rangeChart(price, rows)}
    ${hasStats && rankPending ? '<p class="scope-note">직선거리 순위는 보류했습니다. 아래 표에서 근거가 확인된 거래의 단지별 통계를 볼 수 있습니다.</p>' : ''}
    ${rows.some(r => r.range && r.stat.status === 'provisional') ? `<p class="scope-note">${icon('circle-pause')}잠정 통계에는 근거를 확인한 거래만 포함합니다. 추가 확인에 따라 값과 순위가 달라질 수 있습니다.</p>` : ''}
    ${!hasStats ? `<p class="market-empty">${icon(verifiedZero.includes(active) ? 'circle-minus' : 'circle-pause')}${esc(emptyText)}</p>` : ''}
    ${rows.length ? `<div class="table-heading"><h3>단지별 거래 통계</h3><span>단위 만 원</span></div>${statsTable(rows, name + ' 단지별 통계', active)}` : ''}
    ${verifiedZero.length ? `<div class="trade-summary">${verifiedZero.map(k => badge('zero', 'circle-minus', tradeNames[k] + ' · 해당 범위 0건')).join('')}</div>` : ''}
    ${own.length ? `<div class="own-trades"><div class="table-heading"><h3>대상 단지 자체 거래</h3><span>단위 만 원</span></div>${statsTable(own, '대상 단지 자체 거래 통계', active)}</div>` : ''}
    </section>`;
}
