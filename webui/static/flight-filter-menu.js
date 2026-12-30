// The menu to choose the filter of a series in a chart (flight-filters.js), below its button in the line above the
// chart. A choice applies at once, a number shortly after it is typed.
// From flight-*.js: MessageSeries, Series, SeriesFilter.
window.FilterMenu = (() => {
  const TYPING_MS = 500;
  const CHOICES = [
    {kind: 'low', label: 'Low-pass', unit: 'Hz', amount: 10,
      help: 'Takes off everything faster than this, without a shift in time'},
    {kind: 'median', label: 'Median', unit: 's', amount: .2,
      help: 'Takes off spikes shorter than half this time, and keeps steps'},
    {kind: 'slope', label: 'Derivative', unit: 'Hz', amount: 5,
      help: 'How fast it changes per second, after a low-pass at this frequency'},
  ];
  const menu = document.createElement('div');
  let opened = null;  // {chart, key, setKeys}
  let timer = null;

  menu.className = 'ext-pop filter-pop';
  menu.hidden = true;
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Filter');
  document.body.append(menu);

  // ---- Its content

  function choiceHtml({kind, label, unit, amount, help}, filter) {
    const isChosen = filter?.kind === kind;
    const [min, max] = SeriesFilter.LIMITS[kind];
    return `<label title="${help}">
      <input type="radio" name="filterKind" value="${kind}"${isChosen ? ' checked' : ''}> ${label}
      <span class="amount">
        <input type="number" data-amount="${kind}" value="${isChosen ? filter.amount : amount}"
          min="${min}" max="${max}" step="any" aria-label="${label}, ${unit}">
        <span>${unit}</span>
      </span></label>`;
  }

  function html(filter, hasLoggedLine) {
    return `<label title="The values as logged">
        <input type="radio" name="filterKind" value=""${filter ? '' : ' checked'}> No filter</label>
      ${CHOICES.map(choice => choiceHtml(choice, filter)).join('')}
      <div class="foot">
        <label${hasLoggedLine ? '' : ' hidden'}>
          <input type="checkbox" data-logged${filter?.isOnly ? '' : ' checked'}> Show the logged line, faint</label>
        <small></small>
      </div>`;
  }

  // What can be chosen; how often the log has a value is known once a filter was used
  function update() {
    if (!opened) return;
    const kind = menu.querySelector('[name=filterKind]:checked').value;
    menu.querySelector('[data-logged]').disabled = !kind || kind === 'slope';
    const hz = MessageSeries.loggedHz(opened.key);
    const rate = hz >= 10 ? Math.round(hz) : hz?.toFixed(1);
    menu.querySelector('small').textContent = hz
      ? `Logged ${rate} times a second: a low-pass above ${Number((hz / 2).toPrecision(2))} Hz changes nothing.`
      : 'Made from every logged value.';
  }

  // ---- Opening and closing

  const buttonOf = ({chart, key}) => chart.head.querySelector(`[data-filter="${CSS.escape(key)}"]`);

  // chart: of flight-chart-list.js; setKeys(keys): changes its series
  function open(chart, key, setKeys) {
    const wasOpen = opened?.chart === chart && opened.key === key;
    close();
    if (wasOpen) return;
    opened = {chart, key, setKeys};
    menu.innerHTML = html(SeriesFilter.split(key).filter, !chart.kind);
    menu.hidden = false;
    update();
    const button = buttonOf(opened).getBoundingClientRect();
    const maxLeft = innerWidth - menu.offsetWidth - 8;
    const fitsBelow = button.bottom + 6 + menu.offsetHeight <= innerHeight;
    const top = fitsBelow ? button.bottom + 6 : Math.max(8, button.top - 6 - menu.offsetHeight);
    menu.style.top = `${top + scrollY}px`;
    menu.style.left = `${Math.max(8, Math.min(button.left, maxLeft)) + scrollX}px`;
    menu.querySelector('[name=filterKind]:checked').focus({preventScroll: true});
  }

  function close() {
    if (!opened) return;
    if (timer != null) apply();
    menu.hidden = true;
    opened = null;
  }

  // ---- A choice

  // The filter as filled in; null: none, undefined: not a number that can be used
  function chosen() {
    const kind = menu.querySelector('[name=filterKind]:checked').value;
    if (!kind) return null;
    const amount = menu.querySelector(`[data-amount=${kind}]`).valueAsNumber;
    if (!SeriesFilter.isInLimits(kind, amount)) return undefined;
    return {kind, amount, isOnly: !menu.querySelector('[data-logged]').checked};
  }

  function apply() {
    clearTimeout(timer);
    timer = null;
    if (!opened) return;  // a changed number also reports it when the menu closes
    const filter = chosen();
    if (filter === undefined) return;
    const {chart, key, setKeys} = opened;
    const newKey = SeriesFilter.toKey(SeriesFilter.baseOf(key), filter);
    update();
    if (newKey === key || !Series.find(newKey)) return;
    MessageSeries.retry(newKey);
    opened.key = newKey;
    const isTaken = !chart.kind && chart.keys.includes(newKey);  // the same line twice says nothing
    setKeys(chart.keys.map(old => old === key ? newKey : old).filter((_, i) => !isTaken || chart.keys[i] !== newKey));
  }

  menu.addEventListener('input', event => {
    const {amount: kind} = event.target.dataset;
    if (!kind) return;
    menu.querySelector(`[value=${kind}]`).checked = true;
    update();
    clearTimeout(timer);
    timer = setTimeout(apply, TYPING_MS);
  });
  menu.addEventListener('change', apply);
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.filter-pop, [data-filter]')) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !opened) return;
    event.stopPropagation();  // not also out of the full screen
    const button = buttonOf(opened);
    close();
    button?.focus();
  }, {capture: true});

  return {close, open, update};
})();
