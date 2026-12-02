// 가격 목록의 필터, 정렬, 페이지와 금액 구성은 같은 실제 호실·구간을 가리킨다.
import { won } from './display.js';

if (globalThis.customElements && !customElements.get('hc-notice-prices')) {
  customElements.define('hc-notice-prices', class extends HTMLElement {
    connectedCallback() {
      const body = this.querySelector('[data-price-rows]');
      if (!body || this.initialized) return;
      this.initialized = true;
      const rows = [...body.querySelectorAll('[data-price-row]')].map(row => ({
        row,
        button: row.querySelector('[data-price-expand]'),
        detail: row.nextElementSibling,
        buildings: JSON.parse(row.dataset.buildings),
        total: BigInt(row.dataset.total),
      }));
      const sort = this.querySelector('[data-price-sort]');
      const filter = this.querySelector('[data-price-filter]');
      const pagination = this.querySelector('[data-price-pagination]');
      const previous = this.querySelector('[data-price-page="previous"]');
      const next = this.querySelector('[data-price-page="next"]');
      const status = this.querySelector('[data-price-page-status]');
      const summary = this.querySelector('[data-price-summary]');
      const originalSummary = summary.textContent;
      let page = 0, descending = false, size = 5, expanded = null;

      function showExpanded() {
        for (const item of rows) {
          item.button.setAttribute('aria-expanded', String(item === expanded));
          item.detail.hidden = item !== expanded;
        }
      }

      function render() {
        const building = filter?.value || '';
        const filtered = rows.filter(item => !building || item.buildings.includes(building));
        const pages = Math.ceil(filtered.length / size);
        page = Math.min(page, Math.max(0, pages - 1));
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
        sort.hidden = filtered.length < 2;
        sort.setAttribute('aria-pressed', String(descending));
        sort.textContent = descending ? '합계 높은 순' : '합계 낮은 순';
        status.textContent = filtered.length
          ? (start + 1) + '–' + Math.min(start + size, filtered.length) + ' / ' + filtered.length + '개'
          : '0개';
        const lower = descending ? ordered.at(-1)?.total : ordered[0]?.total;
        const upper = descending ? ordered[0]?.total : ordered.at(-1)?.total;
        const totalRange = lower === upper ? won(String(lower)) : won(String(lower)) + '–' + won(String(upper));
        summary.textContent = building
          ? filtered.length ? `가격이 확인된 대상 ${filtered.length}개 · ${totalRange}` : '선택한 동의 가격을 확인한 대상이 없습니다.'
          : originalSummary;
      }

      this.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || !this.contains(button)) return;
        if (button.hasAttribute('data-price-sort')) {
          descending = !descending;
          expanded = null;
          page = 0;
          render();
        } else if (button.dataset.pricePage) {
          page += button.dataset.pricePage === 'next' ? 1 : -1;
          expanded = null;
          render();
        } else if (button.hasAttribute('data-price-expand')) {
          const item = rows.find(row => row.button === button);
          expanded = expanded === item ? null : item;
          showExpanded();
        }
      });
      filter?.addEventListener('change', () => {
        expanded = null;
        page = 0;
        render();
      });
      this.observer = new ResizeObserver(([entry]) => {
        const nextSize = entry.contentRect.width <= 620 ? 3 : 5;
        if (size === nextSize) return;
        size = nextSize;
        page = 0;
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
