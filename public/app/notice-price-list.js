// 가격 목록의 필터, 정렬, 페이지와 금액 구성은 같은 실제 호실·구간을 가리킨다.
import { won } from './display.js';

const COMPACT_WIDTH = 620;
const COMPACT_PAGE_SIZE = 3;
const DESKTOP_PAGE_SIZE = 5;

function normalizePage(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizePageSize(value) {
  return value === COMPACT_PAGE_SIZE ? COMPACT_PAGE_SIZE
    : value === DESKTOP_PAGE_SIZE ? DESKTOP_PAGE_SIZE
      : null;
}

function pageSizeForWidth(width) {
  if (!Number.isFinite(width) || width <= 0) return null;
  return width <= COMPACT_WIDTH ? COMPACT_PAGE_SIZE : DESKTOP_PAGE_SIZE;
}

function remapPage(currentPage, previousSize, nextSize) {
  return Math.floor((normalizePage(currentPage) * previousSize) / nextSize);
}

if (globalThis.customElements && !customElements.get('hc-notice-prices')) {
  customElements.define('hc-notice-prices', class extends HTMLElement {
    connectedCallback() {
      const body = this.querySelector('[data-price-rows]');
      if (!body || this.initialized) return;
      this.initialized = true;
      const rows = [...body.querySelectorAll('[data-price-row]')].map(row => ({
        row,
        roomKey: row.dataset.roomKey ?? row.querySelector('th')?.textContent ?? '',
        button: row.querySelector('[data-price-expand]'),
        detail: row.nextElementSibling,
        buildings: JSON.parse(row.dataset.buildings),
        total: BigInt(row.dataset.total),
      }));
      const controls = this.querySelector('.notice-price-controls');
      const sort = this.querySelector('[data-price-sort]');
      // 동 필터는 선택박스 대신 칩 버튼이다. data-price-filter 값이 ''이면 전체.
      const filters = [...this.querySelectorAll('button[data-price-filter]')];
      const hasFilter = filters.length > 0;
      const pagination = this.querySelector('[data-price-pagination]');
      const previous = this.querySelector('[data-price-page="previous"]');
      const next = this.querySelector('[data-price-page="next"]');
      const pageNumber = this.querySelector('[data-price-page-number]');
      const status = this.querySelector('[data-price-page-status]');
      const summary = this.querySelector('[data-price-summary]');
      const originalSummary = summary.textContent;
      const previousView = this.initialView && typeof this.initialView === 'object' ? this.initialView : null;
      const requestedBuilding = typeof previousView?.building === 'string' ? previousView.building : '';
      const hasBuilding = filters.some(button => button.dataset.priceFilter === requestedBuilding);
      let building = hasBuilding ? requestedBuilding : '';
      const filterInvalidated = !hasBuilding && requestedBuilding !== '';

      const previousSize = normalizePageSize(previousView?.size);
      const measuredSize = pageSizeForWidth(this.getBoundingClientRect().width);
      let size = previousSize ?? measuredSize ?? DESKTOP_PAGE_SIZE;
      let descending = previousView?.descending === true;
      let page = filterInvalidated ? 0 : normalizePage(previousView?.page);
      if (measuredSize !== null && measuredSize !== size) {
        page = remapPage(page, size, measuredSize);
        size = measuredSize;
      }
      const requestedRoom = !filterInvalidated && typeof previousView?.expandedRoom === 'string'
        ? previousView.expandedRoom
        : '';
      const matchedExpanded = requestedRoom ? rows.filter(item => item.roomKey === requestedRoom) : [];
      let expanded = matchedExpanded.length === 1 ? matchedExpanded[0] : null;

      this.getViewState = () => ({
        page,
        descending,
        size,
        building,
        expandedRoom: expanded?.roomKey || null,
      });

      function showExpanded() {
        for (const item of rows) {
          item.button.setAttribute('aria-expanded', String(item === expanded));
          item.detail.hidden = item !== expanded;
        }
      }

      function render() {
        for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.priceFilter === building));
        const filtered = rows.filter(item => !building || item.buildings.includes(building));
        const pages = Math.ceil(filtered.length / size);
        page = Math.min(normalizePage(page), Math.max(0, pages - 1));
        const start = page * size;
        const ordered = [...filtered].sort((a, b) => {
          const order = a.total === b.total ? 0 : a.total < b.total ? -1 : 1;
          return descending ? -order : order;
        });
        const visible = new Set(ordered.slice(start, start + size));
        if (expanded && !visible.has(expanded)) expanded = null;
        for (const item of rows) item.row.hidden = !visible.has(item);
        showExpanded();
        for (const { row, detail } of ordered) body.append(row, detail);
        pagination.hidden = pages < 2;
        previous.disabled = page === 0;
        next.disabled = page >= pages - 1;
        if (pageNumber) pageNumber.textContent = pages > 0 ? `${page + 1} / ${pages}` : '';
        sort.hidden = filtered.length < 2;
        if (controls) controls.hidden = !hasFilter && sort.hidden;
        sort.setAttribute('aria-pressed', String(descending));
        sort.textContent = descending ? '합계 높은 순' : '합계 낮은 순';
        status.textContent = filtered.length
          ? (start + 1) + '–' + Math.min(start + size, filtered.length) + ' / ' + filtered.length + '개'
          : '0개';
        const lower = descending ? ordered.at(-1)?.total : ordered[0]?.total;
        const upper = descending ? ordered[0]?.total : ordered.at(-1)?.total;
        const totalRange = filtered.length
          ? (lower === upper ? won(String(lower)) : won(String(lower)) + '–' + won(String(upper)))
          : '';
        summary.textContent = building
          ? filtered.length ? `가격이 확인된 대상 ${filtered.length}개 · ${totalRange}` : '선택한 동의 가격을 확인한 대상이 없습니다.'
          : originalSummary;
      }

      this.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || !this.contains(button)) return;
        if (button.hasAttribute('data-price-filter')) {
          building = button.dataset.priceFilter;
          expanded = null;
          page = 0;
          render();
        } else if (button.hasAttribute('data-price-sort')) {
          descending = !descending;
          expanded = null;
          page = 0;
          render();
        } else if (button.dataset.pricePage) {
          page = Math.max(0, normalizePage(page) + (button.dataset.pricePage === 'next' ? 1 : -1));
          expanded = null;
          render();
        } else if (button.hasAttribute('data-price-expand')) {
          const item = rows.find(row => row.button === button);
          expanded = expanded === item ? null : item;
          showExpanded();
        }
      });
      this.observer = new ResizeObserver(([entry]) => {
        const nextSize = pageSizeForWidth(entry?.contentRect?.width);
        if (nextSize === null || size === nextSize) return;
        page = remapPage(page, size, nextSize);
        size = nextSize;
        render();
      });
      this.observer.observe(this);
      render();
    }

    disconnectedCallback() {
      this.observer?.disconnect();
    }
  });
}
