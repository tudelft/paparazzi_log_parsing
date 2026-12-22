// The state of a page (page, filters, what is expanded, scroll position) in its URL and history entry, so Back returns
// to the same view.
// From theme-flight-filters.js: flightFilters. From theme-pager.js: ListPager.
window.viewState = (() => {
  const FILTER_PARAMS = {  // flight filter -> URL parameter
    period: 'period',
    from: 'from',
    to: 'to',
    indoor: 'indoor',
    nonflights: 'nonflights',
    nologs: 'nologs',
    unknownDates: 'unknown_dates',
    operator: 'operator',
    category: 'category',
  };
  const TAGS = 'tags';  // tags as comma-separated names
  const NOT_TAGS = 'not_tags';
  const ALL_PARAMS = [...Object.values(FILTER_PARAMS), TAGS, NOT_TAGS];

  // The whole number in a URL parameter, or the fallback
  function integer(text, fallback, min = 1) {
    const isNumber = /^\d+$/.test(text || '') && Number.isSafeInteger(Number(text));
    return isNumber && Number(text) >= min ? Number(text) : fallback;
  }

  // Sets a URL parameter, or removes it at its default value
  function set(params, key, value, defaultValue = '') {
    if (String(value) === String(defaultValue)) params.delete(key);
    else params.set(key, String(value));
  }

  // ---- The flight filters in the URL: only the values that differ from the defaults

  function filtersFrom(params) {
    const value = flightFilters.defaults();
    for (const [key, param] of Object.entries(FILTER_PARAMS)) {
      if (!params.has(param)) continue;
      const isSwitch = typeof value[key] === 'boolean';
      value[key] = isSwitch ? params.get(param) !== '0' : params.get(param) || '';
    }
    const tags = (param, out) => (params.get(param) || '').split(',').filter(Boolean).map(name => ({name, out}));
    value.tags = [...tags(TAGS, false), ...tags(NOT_TAGS, true)];
    return value;
  }

  function writeFilters(params) {
    const state = flightFilters.state;
    const defaults = flightFilters.defaults();
    const text = value => typeof value === 'boolean' ? String(Number(value)) : value;
    for (const [key, param] of Object.entries(FILTER_PARAMS)) set(params, param, text(state[key]), text(defaults[key]));
    const names = isOut => (state.tags || []).filter(tag => tag.out === isOut).map(tag => tag.name).join(',');
    set(params, TAGS, names(false));
    set(params, NOT_TAGS, names(true));
  }

  function restoreFilters(params) {
    if (ALL_PARAMS.some(param => params.has(param))) {
      if (!flightFilters.restore(filtersFrom(params))) {
        console.warn('Invalid URL flight filters; keeping current filters');
      }
    } else if (history.state?.viewFilters) flightFilters.restore(history.state.viewFilters);
  }

  // ---- Scroll position

  const saveScroll = () => history.replaceState({...history.state, viewScroll: [scrollX, scrollY]}, '');
  const scrollLater = position => setTimeout(() => scrollTo(...position), 0);

  // Once per page. read(params, extra) takes the page's state from the URL parameters and what write returned earlier;
  // write(params) puts it there and may return more for the history entry; redraw() shows it after Back or Forward.
  // usesFilters: the page lists flights with the flight filters, which it then keeps in its URL and in its history
  // entries; other pages keep none of them in the URL.
  // The page calls viewState.save(push) after each change (push: a new history entry) and viewState.ready() when its
  // content is there, to scroll back.
  function setup(read, write, redraw, {usesFilters = false} = {}) {
    let pendingScroll = history.state?.viewScroll;

    function restore() {
      const params = new URLSearchParams(location.search);
      if (usesFilters) restoreFilters(params);
      read(params, history.state?.viewExtra || {});
    }

    viewState.save = (push = false) => {
      if (viewState.restoring) return;
      const params = new URLSearchParams(location.search);
      const viewExtra = write(params) || {};
      if (usesFilters) writeFilters(params);
      else ALL_PARAMS.forEach(param => params.delete(param));
      const viewFilters = usesFilters ? flightFilters.state : undefined;
      const url = location.pathname + (params.size ? '?' + params : '') + location.hash;
      const isNewUrl = url !== location.pathname + location.search + location.hash;
      if (push && isNewUrl) {
        saveScroll();
        history.pushState({viewExtra, viewFilters}, '', url);
      } else history.replaceState({...history.state, viewExtra, viewFilters}, '', url);
    };

    viewState.ready = () => {
      viewState.save();
      if (!pendingScroll) return;
      scrollLater(pendingScroll);
      pendingScroll = null;
    };

    restore();
    viewState.save();
    document.addEventListener('click', event => {
      if (!event.target.closest('a[href]')) return;
      viewState.save();
      saveScroll();
    }, true);
    window.addEventListener('pagehide', saveScroll);
    window.addEventListener('pageshow', event => {  // from the browser's back-forward cache
      if (event.persisted && history.state?.viewScroll) scrollLater(history.state.viewScroll);
    });
    window.addEventListener('popstate', () => {
      viewState.restoring = true;
      pendingScroll = history.state?.viewScroll || [0, 0];
      restore();
      redraw();
      viewState.restoring = false;
      viewState.save();
    });
    history.scrollRestoration = 'manual';
  }

  return {
    integer,
    set,
    setup,
    restoring: false,
    ROW_SIZES: ListPager.ROW_SIZES,
    rowSize: ListPager.rowSize,
    rowsPager: ListPager.rowsPager,
    pager: ListPager.pager,
  };
})();
