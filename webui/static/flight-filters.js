// The filter of a series of a message in a chart. It is part of its key, also in links and saved plots, where the
// server reads it too (logbook/value_filters.py): plot:motor_rpm~median0.2, msg:INS.ins_xdd~low5-only. low: low-pass,
// Hz; median: seconds; slope: derivative per second, after a low-pass of so many Hz; -only: without the logged line
// behind it. The menu to choose one: flight-filter-menu.js.
window.SeriesFilter = (() => {
  const FILTER = /^(low|median|slope)(\d{1,4}(?:\.\d{1,4})?)(-only)?$/;
  const LIMITS = {low: [.01, 5000], median: [.001, 60], slope: [.01, 5000]};
  const DECIMALS = 4;
  const FUNNEL = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" '
    + 'stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M1 1.5h10L7.2 6v4.5L4.8 9V6z"/></svg>';

  const isInLimits = (kind, amount) => amount >= LIMITS[kind][0] && amount <= LIMITS[kind][1];

  // {kind, amount, isOnly}; null when it is not a filter
  function parse(text) {
    const found = text.match(FILTER);
    if (!found) return null;
    const [, kind, digits, only] = found;
    const amount = Number(digits);
    return isInLimits(kind, amount) ? {kind, amount, isOnly: only != null} : null;
  }

  // {base, filter, isValid} of a key: the key of the logged values, and its filter (null: none)
  function split(key) {
    const at = /^(plot|msg):/.test(key) ? key.indexOf('~') : -1;
    if (at < 0) return {base: key, filter: null, isValid: true};
    const filter = parse(key.slice(at + 1));
    return {base: key.slice(0, at), filter, isValid: filter != null};
  }

  const baseOf = key => split(key).base;

  // For the server: without -only
  const toText = ({kind, amount}) => kind + Number(amount.toFixed(DECIMALS));

  function toKey(base, filter) {
    if (!filter) return base;
    return `${base}~${toText(filter)}${filter.isOnly && filter.kind !== 'slope' ? '-only' : ''}`;
  }

  // Whether the logged line shows behind the filtered one; a derivative has another unit
  const showsLogged = filter => filter != null && filter.kind !== 'slope' && !filter.isOnly;

  function shortText({kind, amount}) {
    return {low: `≤ ${amount} Hz`, median: `median ${amount} s`, slope: `d/dt ≤ ${amount} Hz`}[kind];
  }

  function longText({kind, amount}) {
    return {
      low: `Low-pass ${amount} Hz`,
      median: `Median over ${amount} s`,
      slope: `Derivative, low-pass ${amount} Hz`,
    }[kind];
  }

  // The unit of the values through the filter
  function unitOf(unit, filter) {
    if (filter?.kind !== 'slope') return unit;
    if (/\/s$/.test(unit)) return unit + '²';
    if (/\/s²$/.test(unit)) return unit.replace('²', '³');
    return unit + '/s';
  }

  // In the line above a chart
  function buttonHtml(key, label) {
    const {filter} = split(key);
    const title = filter ? longText(filter) : 'No filter · click to choose one';
    return `<button type="button" class="chip-filter${filter ? ' is-on' : ''}" data-filter="${key}" `
      + `aria-haspopup="dialog" aria-label="Filter of ${esc(label)}: ${filter ? longText(filter) : 'none'}" `
      + `title="${title}">${filter ? shortText(filter) : FUNNEL}</button>`;
  }

  return {LIMITS, baseOf, buttonHtml, isInLimits, longText, shortText, showsLogged, split, toKey, toText, unitOf};
})();
