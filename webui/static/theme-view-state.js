// "Edit <item>" on an item page (/projects/<id>, /aircraft/<id>, /locations/<id>) opens its Edit dialog right there
// (edit-dialogs.js), as the Edit button of a list row does over the list (/people/<id>: admin tabs with their own Edit
// buttons, person-dialog.js); old links to the list with ?open=,
// ?place=, ?edit_project=, ?edit_person= or ?edit=1 open the item page (the list pages redirect them).

(function () {
  const filters = window.flightFilters;
  const filterKeys = {period:'period', from:'from', to:'to', indoor:'indoor',
    nonflights:'nonflights', nologs:'nologs', unknownDates:'unknown_dates', operator:'operator', category:'category'};
  const filterParams = [...Object.values(filterKeys), 'tags', 'not_tags'];
  const integer = (value, fallback, min = 1) => /^\d+$/.test(value || '')
    && Number.isSafeInteger(+value) && +value >= min ? +value : fallback;
  window.viewState = {
    integer,
    restoring:false,
    // usesFilters: the page lists flights with the flight filters, which it then keeps in its URL (only the values
    // that differ from the defaults) and in its history entries; other pages keep none of them in the URL
    setup(read, write, redraw, {usesFilters = false} = {}) {
      const api = this;
      let pendingScroll = history.state?.viewScroll;
      const restore = () => {
        const params = new URLSearchParams(location.search);
        if (usesFilters && filterParams.some(param => params.has(param))) {
          const value = filters.defaults();  // a filter left out of the URL has its default value
          for (const [key, param] of Object.entries(filterKeys)) {
            if (!params.has(param)) continue;
            value[key] = typeof value[key] === 'boolean' ? params.get(param) !== '0' : params.get(param) || '';
          }
          const list = param => (params.get(param) || '').split(',').filter(Boolean);
          value.tags = [...list('tags').map(name => ({name, out: false})), ...list('not_tags').map(name => ({name, out: true}))];
          if (!filters.restore(value)) console.warn('Invalid URL flight filters; keeping current filters');
        } else if (usesFilters && history.state?.viewFilters) filters.restore(history.state.viewFilters);
        read(params, history.state?.viewExtra || {});
      };
      const saveScroll = () => history.replaceState({...history.state, viewScroll:[scrollX, scrollY]}, '');
      api.save = (push = false) => {
        if (api.restoring) return;
        const params = new URLSearchParams(location.search);
        const extra = write(params) || {};
        const state = filters.state, defaults = filters.defaults();
        for (const [key, param] of Object.entries(filterKeys)) {
          const value = state[key];
          if (!usesFilters || value === defaults[key]) params.delete(param);
          else params.set(param, typeof value === 'boolean' ? (value ? '1' : '0') : value);
        }
        for (const [param, out] of [['tags', false], ['not_tags', true]]) {  // tags as comma-separated names
          const names = (state.tags || []).filter(t => t.out === out).map(t => t.name);
          if (usesFilters && names.length) params.set(param, names.join(',')); else params.delete(param);
        }
        const viewFilters = usesFilters ? state : undefined;
        const url = location.pathname + (params.size ? '?' + params : '') + location.hash;
        if (push && url !== location.pathname + location.search + location.hash) {
          saveScroll();
          history.pushState({viewExtra:extra, viewFilters}, '', url);
        } else history.replaceState({...history.state, viewExtra:extra, viewFilters}, '', url);
      };
      api.ready = () => {
        api.save();
        if (pendingScroll) {
          const target = pendingScroll;
          pendingScroll = null;
          setTimeout(() => scrollTo(...target), 0);
        }
      };
      restore();
      api.save();
      document.addEventListener('click', event => {
        if (event.target.closest('a[href]')) { api.save(); saveScroll(); }
      }, true);
      window.addEventListener('pagehide', saveScroll);
      window.addEventListener('pageshow', event => {
        if (event.persisted && history.state?.viewScroll) {
          const target = history.state.viewScroll;
          setTimeout(() => scrollTo(...target), 0);
        }
      });
      window.addEventListener('popstate', () => {
        api.restoring = true;
        pendingScroll = history.state?.viewScroll || [0, 0];
        restore();
        redraw();
        api.restoring = false;
        api.save();
      });
      history.scrollRestoration = 'manual';
    },
    set(params, key, value, defaultValue = '') {
      if (String(value) === String(defaultValue)) params.delete(key);
      else params.set(key, String(value));
    },
    // Rows per page, the same on every list: 20 by default.
    ROW_SIZES: [20, 50, 100, 200],
    rowSize(value) { return this.ROW_SIZES.includes(+value) ? +value : this.ROW_SIZES[0]; },
    // The foot of a list: "Rows per page" and the pages, in an empty element (hidden while everything fits on one
    // page of the smallest size). changeSize(size) is called with the chosen size; the caller goes back to page 1.
    rowsPager(el, page, size, total, changePage, changeSize) {
      el.classList.add('rows-pager');
      if (!el.querySelector(':scope > select')) {
        el.innerHTML = `<span class="mute">Rows per page</span><select aria-label="Rows per page">${this.ROW_SIZES.map(n =>
          `<option>${n}</option>`).join('')}</select><div class="navigation-pages"></div>`;
        el.querySelector('select').onchange = e => el._changeSize(+e.target.value);
      }
      el._changeSize = changeSize;
      el.querySelector(':scope > select').value = String(size);
      el.hidden = total <= this.ROW_SIZES[0] && size === this.ROW_SIZES[0];
      this.pager(el.querySelector('.navigation-pages'), page, size, total, changePage);
    },
    pager(el, page, size, total, change) {
      const last = Math.max(1, Math.ceil(total / size));
      const current = Math.min(last, page + 1);
      const signature = `${current}:${size}:${total}`;
      if (el.dataset.pageState === signature && el.contains(document.activeElement)) return;
      el.dataset.pageState = signature;
      const numbers = [...new Set([1, last, ...Array.from({length:5}, (_, i) => current + i - 2)])]
        .filter(n => n >= 1 && n <= last).sort((a,b) => a-b);
      el.innerHTML = `<button type="button" class="page-step" aria-label="Previous page" title="Previous page" data-page="${current-1}"${current === 1 ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button>` +
        numbers.map((n,i) => `${i && n > numbers[i-1]+1 ? '<span>…</span>' : ''}` +
          (n === current
            ? `<input type="number" aria-label="Current page — type a page number" aria-current="page" title="Current page — type a page number (1–${last})" min="1" max="${last}" value="${current}" required>`
            : `<button type="button" class="page-number" aria-label="Page ${n}" data-page="${n}">${n}</button>`)).join('') +
        `<button type="button" class="page-step" aria-label="Next page" title="Next page" data-page="${current+1}"${current === last ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
        <span class="mute">${total ? (current-1)*size+1 : 0}–${Math.min(current*size,total)} of ${total}</span>`;
      el.querySelectorAll('button').forEach(b => { b.onclick = () => change(+b.dataset.page - 1); });
      const input = el.querySelector('input');
      const choosePage = () => {
        if (input.reportValidity() && +input.value !== current) change(+input.value - 1);
      };
      input.onfocus = () => input.select();
      input.onchange = choosePage;
      input.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); choosePage(); }
        if (event.key === 'Escape') { input.value = current; input.blur(); }
      };
    },
  };
})();
