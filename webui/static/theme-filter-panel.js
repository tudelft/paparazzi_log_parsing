// The Flight filters button in the header and its panel.
// From theme-base.js: isSignInPage(), whenParsed(). From theme-remembered.js: Remembered. From theme-times.js: Times.
// From theme-tags.js: tagInput(). From theme-filter-choice.js: FilterChoice. From theme-flight-filters.js:
// flightFilters.
window.FilterPanel = (() => {
  const EDGE_PX = 12;
  const MIN_HEIGHT_PX = 120;
  const TEXT_FIELDS = ['period', 'from', 'to', 'operator', 'category'];
  const HIDE_FIELDS = ['indoor', 'nonflights', 'nologs', 'unknownDates'];  // ticked = hidden
  const FUNNEL = '<svg class="filter-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
    + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';
  const HELP = `
    <p>Non-flights are ground runs, uncertain flights and simulations; uncertain flights are marked (?). Logs that
      produced no flight have a filter of their own: the Logbook lists them as rows marked "no flight", with their log
      number. Edit flight on the flight page confirms a flight as a flight or not a flight.</p>
    <p>Records without a known date are shown alongside the selected period unless Hide unknown dates is ticked. Other
      visibility filters still apply.</p>
    <p>Own operations are flights under our own operator registration: use them for operator reporting. Pilot experience
      counts all operators.</p>
    <p>Category: the rules a flight was flown under. Before 2021 that was national rules (ROC / ROC-light); since then
      OPEN or SPECIFIC under an operational authorisation. To check: SPECIFIC without an authorisation, or flown outside
      its validity.</p>
    <p>Tags: ✓ shows only entries with any of these tags, ⊘ leaves entries with the tag out; click a tag to switch.
      Entries with a tag that is hidden by default (dashed) are left out of the logbook and totals until you add that
      tag with ✓.</p>
    <p>Shared across flight overviews in this browser. Changing pages keeps these settings.</p>`;

  function optionsHtml(labels) {
    return Object.entries(labels).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  }

  const menuHtml = () => `
    <button type="button" id="flightFiltersButton" aria-expanded="false" aria-controls="flightFiltersPanel"></button>
    <form id="flightFiltersPanel" hidden aria-label="Flight filters">
      <div class="filter-heading"><strong>Flight filters</strong><button type="button"
        id="flightFiltersReset">Reset</button></div>
      <div class="filter-grid">
        <label class="filter-field">${Times.head('Period')}<select
          name="period">${optionsHtml(FilterChoice.PERIODS)}</select></label>
        <div class="filter-field"
          title="✓ only entries with this tag; ⊘ leave them out. Click a tag to switch.">Tags<div
          id="flightFiltersTags"></div></div>
        <div class="filter-dates" hidden>
          <label class="filter-field">From<input type="date" name="from"></label>
          <label class="filter-field">To<input type="date" name="to"></label>
        </div>
      </div>
      <div class="filter-options">
        <label><input type="checkbox" name="indoor"> Hide indoor / no-GPS flights</label>
        <label title="Ground runs, uncertain flights and simulations"><input type="checkbox"
          name="nonflights"> Hide non-flights</label>
        <label title="Parsed logs that produced no flight"><input type="checkbox"
          name="nologs"> Hide logs without flights</label>
        <label><input type="checkbox" name="unknownDates"> Hide unknown dates</label>
      </div>
      <details class="filter-more"><summary>More filters</summary><div class="filter-grid">
        <label class="filter-field">Operator<select
          name="operator">${optionsHtml(FilterChoice.OPERATORS)}</select></label>
        <label class="filter-field">Category<select
          name="category">${optionsHtml(FilterChoice.CATEGORIES)}</select></label>
      </div></details>
      <details class="filter-help"><summary>Help</summary>${HELP}</details>
      <p id="flightFiltersNotice" role="status"></p>
      <div class="filter-actions"><button type="button" id="flightFiltersCancel">Cancel</button><button
        type="submit">Apply filters</button></div>
    </form>`;

  // How many filters other than the period differ from showing everything
  function countOthers({indoor, nonflights, nologs, unknownDates, operator, category, tags}) {
    const isHiding = [!indoor, !nonflights, !nologs, !unknownDates];
    const isChanged = [...isHiding, operator !== 'all', category !== 'all', tags.length > 0];
    return isChanged.filter(Boolean).length;
  }

  // A funnel icon, then the period and how many other filters are changed (the full summary is the tooltip)
  function paintButton() {
    const button = document.getElementById('flightFiltersButton');
    if (!button) return;
    const others = countOthers(FilterChoice.current);
    const text = `Flight filters · ${flightFilters.periodLabel()}${others ? ' · +' + others : ''} ▾`;
    button.innerHTML = `${FUNNEL}<span class="filter-label">${text}</span>`;
    button.setAttribute('aria-label', 'Flight filters: ' + flightFilters.summary());
    button.title = flightFilters.summary();
    document.getElementById('flightFiltersNotice').textContent = FilterChoice.warning;
  }

  function tellChange() {
    paintButton();
    window.dispatchEvent(new Event('flightfilterschange'));
  }

  // Hidden while there is nothing in the user's logbook: nothing to filter
  function updateVisibility() {
    const menu = document.getElementById('flightFiltersMenu');
    const isShown = Remembered.hasLogbook();
    if (menu) menu.hidden = !isShown;
    document.querySelector('body > header')?.classList.toggle('has-flight-filters', !!menu && isShown);
  }

  function mount() {
    const nav = document.getElementById('nav');
    if (!nav || isSignInPage()) return;
    const menu = document.createElement('div');
    menu.id = 'flightFiltersMenu';
    menu.innerHTML = menuHtml();
    nav.after(menu);
    updateVisibility();
    bindPanel(menu);
    paintButton();
  }

  function bindPanel(menu) {
    const button = menu.querySelector('#flightFiltersButton');
    const form = menu.querySelector('form');
    const more = form.querySelector('.filter-more');
    const fields = form.elements;
    const tagField = tagInput(form.querySelector('#flightFiltersTags'), {mode: 'filter', placeholder: 'Any tag'});
    const isCustom = () => fields.period.value === 'custom';

    // Operator and category, less used: under More filters; its title says which are set
    function moreLabels() {
      const {operator, category} = fields;
      return [
        operator.value !== 'all' && FilterChoice.OPERATORS[operator.value],
        category.value !== 'all' && FilterChoice.CATEGORIES[category.value],
      ].filter(Boolean);
    }

    function updateMore() {
      more.querySelector('summary').textContent = ['More filters', ...moreLabels()].join(' · ');
    }

    function updateDates() {
      form.querySelector('.filter-dates').hidden = !isCustom();
      fields.from.disabled = fields.to.disabled = !isCustom();
      fields.to.setCustomValidity('');
    }

    function fill(value) {
      for (const key of TEXT_FIELDS) fields[key].value = value[key];
      for (const key of HIDE_FIELDS) fields[key].checked = !value[key];
      tagField.values = value.tags || [];
      updateMore();
      more.open = moreLabels().length > 0;
      updateDates();
    }

    function chosen() {
      const value = {
        period: fields.period.value,
        from: isCustom() ? fields.from.value : '',
        to: isCustom() ? fields.to.value : '',
      };
      for (const key of HIDE_FIELDS) value[key] = !fields[key].checked;
      value.operator = fields.operator.value;
      value.category = fields.category.value;
      value.tags = tagField.values;
      return value;
    }

    function close() {
      form.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }

    function closeToButton() {
      close();
      button.focus();
    }

    function open() {
      fill(FilterChoice.current);
      form.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      const box = button.getBoundingClientRect();
      const width = form.offsetWidth;
      const left = Math.min(box.right - width, innerWidth - width - EDGE_PX);
      form.style.left = `${Math.max(EDGE_PX, left)}px`;
      form.style.top = `${box.bottom + 8}px`;
      form.style.maxHeight = `${Math.max(MIN_HEIGHT_PX, innerHeight - box.bottom - 20)}px`;
      fields.period.focus();
    }

    // Custom dates start at the period that was chosen
    function onPeriod() {
      if (isCustom() && !fields.from.value && !fields.to.value) {
        const {from, to} = flightFilters.bounds();
        fields.from.value = from;
        fields.to.value = to || Times.today();
      }
      updateDates();
    }

    function apply(event) {
      event.preventDefault();
      const value = chosen();
      if (value.from && value.to && value.from > value.to) {
        fields.to.setCustomValidity('The end date must be on or after the start date.');
        fields.to.reportValidity();
        return;
      }
      FilterChoice.choose(value);
      tellChange();
      if (!FilterChoice.warning) closeToButton();
    }

    button.onclick = () => form.hidden ? open() : close();
    fields.operator.addEventListener('change', updateMore);
    fields.category.addEventListener('change', updateMore);
    fields.period.onchange = onPeriod;
    fields.from.oninput = fields.to.oninput = () => fields.to.setCustomValidity('');
    menu.querySelector('#flightFiltersReset').onclick = () => fill(FilterChoice.defaults());
    menu.querySelector('#flightFiltersCancel').onclick = closeToButton;
    form.onsubmit = apply;
    // the path as dispatched: a chip that redraws itself on click is no longer inside the panel afterwards
    document.addEventListener('click', event => {
      if (!event.composedPath().includes(menu)) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !form.hidden) closeToButton();
    });
    window.addEventListener('resize', close);
    window.addEventListener('storage', event => {  // changed in another tab; null: everything was cleared
      if (event.key !== FilterChoice.KEY && event.key !== null) return;
      FilterChoice.readAgain();
      close();
      tellChange();
    });
  }

  whenParsed(mount);
  return {paintButton, updateVisibility};
})();
