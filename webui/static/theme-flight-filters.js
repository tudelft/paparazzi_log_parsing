(function () {
  const KEY = 'logdbFlightFilters';
  const PERIODS = {'30d': 'Last 30 days', '3m': 'Last 3 months', '1y': 'Last year',
    '2y': 'Last 2 years', '3y': 'Last 3 years', '5y': 'Last 5 years', all: 'All time', custom: 'Custom dates'};
  const OPERATORS = {all: 'All operators', own: 'Own operations only', other: 'Other operators only'};
  const CATEGORIES = {all: 'All categories', national: 'National rules (ROC / ROC-light)', open: 'OPEN', specific: 'SPECIFIC',
    luc: 'LUC', indoor: 'Indoor', unknown: 'Unknown category', check: 'Category to check'};
  // indoor, nonflights, nologs and unknownDates mean "shown"; by default everything is shown (the panel offers Hide
  // options). Saved selections keep their values, so a browser that hid them keeps hiding them. nologs: logs that
  // produced no flight (the Logbook lists them as rows of their own); a selection saved before it existed follows
  // nonflights, which used to include them.
  const defaults = () => ({period: '3y', from: '', to: '', indoor: true, nonflights: true, nologs: true, unknownDates: true, operator: 'all', category: 'all', tags: []});
  // tags: [{name, out}]: only entries with any tag that is not out, none that is out (#368)
  const validTags = t => Array.isArray(t) && t.length <= 20 && t.every(x => x && typeof x.name === 'string' && x.name
    && x.name.length <= 40 && !x.name.includes(',') && typeof x.out === 'boolean');
  let storageWarning = '';
  const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  function read() {
    storageWarning = '';
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return defaults();
      const value = JSON.parse(raw);
      if (!value || !Object.hasOwn(PERIODS, value.period)
          || !['from', 'to'].every(k => value[k] === '' || validDay(value[k]))
          || typeof value.indoor !== 'boolean' || typeof value.nonflights !== 'boolean'
          || (value.unknownDates !== undefined && typeof value.unknownDates !== 'boolean')
          || (value.nologs !== undefined && typeof value.nologs !== 'boolean')
          || (value.operator !== undefined && !Object.hasOwn(OPERATORS, value.operator))
          || (value.category !== undefined && !Object.hasOwn(CATEGORIES, value.category))
          || (value.tags !== undefined && !validTags(value.tags))
          || (value.from && value.to && value.from > value.to)) {
        throw new Error('Invalid saved flight filters');
      }
      return {period: value.period, from: value.from, to: value.to,
        indoor: value.indoor, nonflights: value.nonflights, nologs: value.nologs ?? value.nonflights,
        unknownDates: value.unknownDates ?? true,
        operator: value.operator ?? 'all', category: value.category ?? 'all', tags: value.tags ?? []};
    } catch (error) {
      console.warn('Could not restore flight filters:', error);
      storageWarning = 'Saved filters could not be restored. Using the default selection.';
      return defaults();
    }
  }
  let state = read();
  let boundsCache = null;
  const api = window.flightFilters = {
    defaults,
    get state() { return {...state}; },
    restore(value) {
      if (!value || !Object.hasOwn(PERIODS, value.period)
          || !['from', 'to'].every(k => value[k] === '' || validDay(value[k]))
          || ['indoor','nonflights','nologs','unknownDates'].some(k => typeof value[k] !== 'boolean')
          || !Object.hasOwn(OPERATORS, value.operator || 'all')
          || !Object.hasOwn(CATEGORIES, value.category || 'all')
          || !validTags(value.tags || [])
          || (value.from && value.to && value.from > value.to)) return false;
      state = {...value, operator: value.operator || 'all', category: value.category || 'all', tags: value.tags || []};
      paint();
      return true;
    },
  periodStart(range) {
    if (!range || range === 'all') return null;
    const start = new Date(Times.today() + 'T00:00:00Z');  // today in the zone in use; calendar arithmetic in UTC
    const n = parseInt(range, 10), unit = range.slice(-1);
    if (unit === 'd') start.setUTCDate(start.getUTCDate() - n + 1);
    else if (unit === 'm') {
      start.setUTCMonth(start.getUTCMonth() - n);
      start.setUTCDate(start.getUTCDate() + 1);
    } else {
      start.setUTCFullYear(start.getUTCFullYear() - n);
      start.setUTCDate(start.getUTCDate() + 1);
    }
    return start.toISOString().slice(0, 10);
  },
  bounds() {  // asked per flight while filtering: kept while the filters and today stay the same
    const today = Times.today();
    if (boundsCache?.state !== state || boundsCache.today !== today) boundsCache = {state, today,
      value: state.period === 'custom' ? {from: state.from, to: state.to} : {from: this.periodStart(state.period) || '', to: ''}};
    return {...boundsCache.value};
  },
  day(f) {
    return f.date_ok && f.takeoff_utc ? Times.date(f.takeoff_utc) : (f.date_override || '').slice(0, 10);
  },
  includesDate(f) {
    const {from, to} = this.bounds();
    const day = this.day(f);
    return day ? (!from || day >= from) && (!to || day <= to) : state.unknownDates;
  },
  includes(f) {
    return (state.indoor || !f.indoor)
      && (state.nonflights || (!f.simulation?.detected && !['ground', 'uncertain'].includes(f.verdict)))
      && (state.operator === 'all' || (state.operator === 'own') === (f.operator_own !== false))
      && (state.category === 'all' || (state.category === 'check' ? !!f.category_check
        : state.category === 'unknown' ? !f.category : f.category === state.category))
      && this.includesTags(f)
      && this.includesDate(f);
  },
  // only with any of the tags that are not out, none that is out; a tag hidden by default only when asked for
  includesTags(f) {
    const own = new Set((f.tags || []).map(t => t.toLowerCase()));
    const only = state.tags.filter(t => !t.out).map(t => t.name.toLowerCase());
    return (!only.length || only.some(t => own.has(t))) && !state.tags.some(t => t.out && own.has(t.name.toLowerCase()))
      && (f.tags_hidden || []).every(t => only.includes(t.toLowerCase()));
  },
  logs(logs, allFlights, shownFlights) {
    const ids = new Set(shownFlights.flatMap(f => f.log_ids || []));
    const flightIds = new Set(allFlights.flatMap(f => f.log_ids || []));
    return logs.filter(l => ids.has(l.id) || (state.nologs && l.status === 'done'
      && l.num_flights === 0 && !flightIds.has(l.id) && this.includesTags(l)  // its upload tags (#396)
      && this.includesDate({takeoff_utc: l.start_utc, date_ok: l.date_ok, date_override: l.date_override})));
  },
  params() {
    const {from, to} = this.bounds();
    return new URLSearchParams({from, to, indoor: state.indoor ? '1' : '0',
      nonflights: state.nonflights ? '1' : '0', unknown_dates: state.unknownDates ? '1' : '0', operator: state.operator,
      category: state.category, tags: state.tags.filter(t => !t.out).map(t => t.name).join(','),
      not_tags: state.tags.filter(t => t.out).map(t => t.name).join(',')});
  },
  periodLabel() {
    return state.period === 'custom' ? `${state.from || 'Any date'} – ${state.to || 'Any date'}`
      : PERIODS[state.period];
  },
  summary() {
    return `${this.periodLabel()} · Indoor/no-GPS ${state.indoor ? 'shown' : 'hidden'} · Non-flights ${state.nonflights ? 'shown' : 'hidden'} · Logs without flights ${state.nologs ? 'shown' : 'hidden'} · Unknown dates ${state.unknownDates ? 'shown' : 'hidden'}`
      + (state.operator === 'all' ? '' : ` · ${OPERATORS[state.operator]}`)
      + (state.category === 'all' ? '' : ` · ${CATEGORIES[state.category]}`)
      + (state.tags.length ? ' · Tags ' + state.tags.map(t => (t.out ? '⊘' : '✓') + t.name).join(' ') : '');
  },
};

  function changed() {
    paint();
    window.dispatchEvent(new Event('flightfilterschange'));
  }
  function paint() {
    const button = document.getElementById('flightFiltersButton');
    if (!button) return;
    const extra = Number(!state.indoor) + Number(!state.nonflights) + Number(!state.nologs) + Number(!state.unknownDates) + Number(state.operator !== 'all') + Number(state.category !== 'all') + Number(state.tags.length > 0);
    // a funnel icon, then the period and how many other filters are changed (the full summary is the tooltip)
    button.innerHTML = '<svg class="filter-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
      + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>'
      + `<span class="filter-label">Flight filters · ${api.periodLabel()}${extra ? ' · +' + extra : ''} ▾</span>`;
    button.setAttribute('aria-label', 'Flight filters: ' + api.summary());
    button.title = api.summary();
    document.getElementById('flightFiltersNotice').textContent = storageWarning;
  }
  // Hidden while there is nothing in the user's logbook (logdbLogbook, set from /api/me): nothing to filter.
  function showFlightFilters() {
    const wrapper = document.getElementById('flightFiltersMenu');
    let empty = false;
    try { empty = localStorage.getItem('logdbLogbook') === '0'; } catch (e) {}
    if (wrapper) wrapper.hidden = empty;
    document.querySelector('body > header')?.classList.toggle('has-flight-filters', !!wrapper && !empty);
  }
  window.showFlightFilters = showFlightFilters;
  function mount() {
    const nav = document.getElementById('nav');
    if (!nav || /^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) return;
    const wrapper = document.createElement('div');
    wrapper.id = 'flightFiltersMenu';
    wrapper.innerHTML = `<button type="button" id="flightFiltersButton" aria-expanded="false" aria-controls="flightFiltersPanel"></button>
      <form id="flightFiltersPanel" hidden aria-label="Flight filters">
        <div class="filter-heading"><strong>Flight filters</strong><button type="button" id="flightFiltersReset">Reset</button></div>
        <div class="filter-grid">
        <label class="filter-field">${Times.head('Period')}<select name="period">${Object.entries(PERIODS).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
        <div class="filter-field" title="✓ only entries with this tag; ⊘ leave them out. Click a tag to switch.">Tags<div id="flightFiltersTags"></div></div>
        <div class="filter-dates" hidden>
          <label class="filter-field">From<input type="date" name="from"></label>
          <label class="filter-field">To<input type="date" name="to"></label>
        </div>
        </div>
        <div class="filter-options">
          <label><input type="checkbox" name="indoor"> Hide indoor / no-GPS flights</label>
          <label title="Ground runs, uncertain flights and simulations"><input type="checkbox" name="nonflights"> Hide non-flights</label>
          <label title="Parsed logs that produced no flight"><input type="checkbox" name="nologs"> Hide logs without flights</label>
          <label><input type="checkbox" name="unknownDates"> Hide unknown dates</label>
        </div>
        <details class="filter-more"><summary>More filters</summary><div class="filter-grid">
          <label class="filter-field">Operator<select name="operator">${Object.entries(OPERATORS).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
          <label class="filter-field">Category<select name="category">${Object.entries(CATEGORIES).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
        </div></details>
        <details class="filter-help"><summary>Help</summary>
          <p>Non-flights are ground runs, uncertain flights and simulations; uncertain flights are marked (?). Logs that produced no flight have a filter of their own: the Logbook lists them as rows marked "no flight", with their log number. Edit flight on the flight page confirms a flight as a flight or not a flight.</p>
          <p>Records without a known date are shown alongside the selected period unless Hide unknown dates is ticked. Other visibility filters still apply.</p>
          <p>Own operations are flights under our own operator registration: use them for operator reporting. Pilot experience counts all operators.</p>
          <p>Category: the rules a flight was flown under. Before 2021 that was national rules (ROC / ROC-light); since then OPEN or SPECIFIC under an operational authorisation. To check: SPECIFIC without an authorisation, or flown outside its validity.</p>
          <p>Tags: ✓ shows only entries with any of these tags, ⊘ leaves entries with the tag out; click a tag to switch. Entries with a tag that is hidden by default (dashed) are left out of the logbook and totals until you add that tag with ✓.</p>
          <p>Shared across flight overviews in this browser. Changing pages keeps these settings.</p>
        </details>
        <p id="flightFiltersNotice" role="status"></p>
        <div class="filter-actions"><button type="button" id="flightFiltersCancel">Cancel</button><button type="submit">Apply filters</button></div>
      </form>`;
    nav.after(wrapper);
    document.body.querySelector('header').classList.add('has-flight-filters');
    showFlightFilters();
    const button = wrapper.querySelector('#flightFiltersButton'), form = wrapper.querySelector('form');
    const fields = form.elements;
    const tagField = window.tagInput(form.querySelector('#flightFiltersTags'), {mode: 'filter', placeholder: 'Any tag'});
    // Operator and category, less used: under More filters, open when one is set, its title then says which
    const more = form.querySelector('.filter-more');
    function syncMore(open) {
      const set = [fields.operator.value !== 'all' && OPERATORS[fields.operator.value],
        fields.category.value !== 'all' && CATEGORIES[fields.category.value]].filter(Boolean);
      more.querySelector('summary').textContent = 'More filters' + (set.length ? ' · ' + set.join(' · ') : '');
      if (open) more.open = set.length > 0;
    }
    fields.operator.addEventListener('change', () => syncMore(false));
    fields.category.addEventListener('change', () => syncMore(false));
    function syncDates() {
      const custom = fields.period.value === 'custom';
      form.querySelector('.filter-dates').hidden = !custom;
      fields.from.disabled = fields.to.disabled = !custom;
      fields.to.setCustomValidity('');
    }
    function fill(value) {
      for (const key of ['period', 'from', 'to', 'operator', 'category']) fields[key].value = value[key];
      for (const key of ['indoor', 'nonflights', 'nologs', 'unknownDates']) fields[key].checked = !value[key];  // ticked = hidden
      tagField.values = value.tags || [];
      syncMore(true);
      syncDates();
    }
    function close(focus = false) {
      form.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (focus) button.focus();
    }
    button.onclick = () => {
      if (!form.hidden) { close(); return; }
      fill(state);
      form.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      const rect = button.getBoundingClientRect();
      const width = form.offsetWidth;
      form.style.left = `${Math.max(12, Math.min(rect.right - width, innerWidth - width - 12))}px`;
      form.style.top = `${rect.bottom + 8}px`;
      form.style.maxHeight = `${Math.max(120, innerHeight - rect.bottom - 20)}px`;
      fields.period.focus();
    };
    fields.period.onchange = () => {
      if (fields.period.value === 'custom' && !fields.from.value && !fields.to.value) {
        const bounds = api.bounds();
        fields.from.value = bounds.from;
        fields.to.value = bounds.to || Times.today();
      }
      syncDates();
    };
    fields.from.oninput = fields.to.oninput = () => fields.to.setCustomValidity('');
    wrapper.querySelector('#flightFiltersReset').onclick = () => fill(defaults());
    wrapper.querySelector('#flightFiltersCancel').onclick = () => close(true);
    form.onsubmit = event => {
      event.preventDefault();
      const custom = fields.period.value === 'custom';
      if (custom && fields.from.value && fields.to.value && fields.from.value > fields.to.value) {
        fields.to.setCustomValidity('The end date must be on or after the start date.');
        fields.to.reportValidity();
        return;
      }
      state = {period: fields.period.value, from: custom ? fields.from.value : '', to: custom ? fields.to.value : '',
        indoor: !fields.indoor.checked, nonflights: !fields.nonflights.checked, nologs: !fields.nologs.checked, unknownDates: !fields.unknownDates.checked,
        operator: fields.operator.value, category: fields.category.value, tags: tagField.values};
      try { localStorage.setItem(KEY, JSON.stringify(state)); storageWarning = ''; }
      catch (error) {
        console.warn('Could not save flight filters:', error);
        storageWarning = 'Filters are active here but could not be saved for other pages in this browser.';
      }
      changed();
      if (!storageWarning) close(true);
    };
    // the path as dispatched: a chip that redraws itself on click is no longer inside the panel afterwards
    document.addEventListener('click', event => { if (!event.composedPath().includes(wrapper)) close(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !form.hidden) close(true); });
    window.addEventListener('resize', () => close());
    window.addEventListener('storage', event => {
      if (event.key === KEY || event.key === null) { state = read(); close(); changed(); }
    });
    paint();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
