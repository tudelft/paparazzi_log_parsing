// The Configuration tab of the flight: the parts and software it flew with, next to those of the aircraft's flight
// before it, the changed ones first, the others with since which flight they are the same; and the line about them on
// the Overview.
// From flight-*.js: D, kv(), EditFlight. From aircraft-part-value.js: PartValue.
// From aircraft-software-file.js: SoftwareFile. From theme.js: esc(), Times.
window.FlightConfiguration = (() => {
  const SOURCES = {hand: 'by hand', checklist: 'from the checklist'};
  const NONE = '<span class="mute">–</span>';
  const NOT_SET = 'Not set';

  const data = () => D.configuration || {};
  const hasNamed = () => data().choices?.length > 0 || Boolean(data().unknown);

  // ---- The rows: {name, html, lastHtml, changed, unchanged, beforeHtml}
  // unchanged: {since, before} of the server, when it is the same as on the previous flight; beforeHtml: of before

  function namedText() {
    const {named, unknown} = data();
    if (unknown) return `Unknown configuration: ${unknown}`;
    return named ? named.name : NOT_SET;
  }

  function namedHtml() {
    const {named, source} = data();
    if (!source) return '';
    const description = named?.description ? `: ${named.description}` : '';
    return `${esc(namedText() + description)} <span class="mute">(${SOURCES[source]})</span>`;
  }

  function namedRow() {
    const last = data().last_named || NOT_SET;
    return {
      name: 'Configuration',
      html: EditFlight.valueHtml('configuration', namedHtml() || NONE),
      lastHtml: esc(last),
      changed: Boolean(data().last_flight) && last !== namedText(),
      unchanged: data().unchanged_named,
      beforeHtml: name => name ? esc(name) : NOT_SET,
    };
  }

  const partHtml = line => line ? esc(PartValue.text(line)) : NONE;

  function partRow(row) {
    return {
      name: row.part,
      html: partHtml(row.value && row),
      lastHtml: partHtml(row.last),
      changed: row.changed,
      unchanged: row.unchanged,
      beforeHtml: line => line ? partHtml(line) : 'not fitted',
    };
  }

  const labelOf = ({value, number}) => number ? `${value} · v${number}` : value;

  // An airframe or flight plan opens as it was flown
  function fileHtml(key, side) {
    const number = side.number ? ` <span class="mute">v${side.number}</span>` : '';
    if (!side.aircraft_id || key === 'autopilot') return esc(side.value) + number;
    return SoftwareFile.buttonHtml({key, id: side.aircraft_id, label: labelOf(side)}, side.value) + number;
  }

  // What changed in a file since another one of the aircraft
  function changesHtml({key, ...side}, other) {
    if (key === 'autopilot' || !side.aircraft_id || !other.aircraft_id) return '';
    const button = SoftwareFile.buttonHtml(
      {key, id: side.aircraft_id, label: labelOf(side), previous: other.aircraft_id, opensChanges: true}, 'Changes');
    return ` · ${button}`;
  }

  function softwareRow(row) {
    const valueHtml = row.commits ? SoftwareFile.commitsHtml(row.commits) : fileHtml(row.key, row);
    return {
      name: row.item,
      html: valueHtml + (row.changed ? changesHtml(row, row.last) : ''),
      lastHtml: row.last ? fileHtml(row.key, row.last) : NONE,
      changed: row.changed,
      unchanged: row.unchanged,
      beforeHtml: side => fileHtml(row.key, side) + changesHtml(row, side),
    };
  }

  function rows() {
    const {hardware = [], software = []} = data();
    return [...(hasNamed() ? [namedRow()] : []), ...hardware.map(partRow), ...software.map(softwareRow)];
  }

  // ---- The tab

  const flightLinkHtml = ({flight_id: id, takeoff_utc: takeoff}) =>
    `<a href="/flight/${id}#configuration" title="Flight ${id}">${esc(Times.dateTime(takeoff))}</a>`;

  // "Same since 2026-12-10 11:20 · before: 2× 6S 16000mAh"; without before when it was never another
  function sameHtml({unchanged, beforeHtml}) {
    if (!unchanged) return '<span class="mute">Same</span>';
    const before = 'before' in unchanged ? ` <span class="mute">· before:</span> ${beforeHtml(unchanged.before)}` : '';
    return `<span class="mute">Same since</span> ${flightLinkHtml(unchanged.since)}${before}`;
  }

  function rowHtml(row) {
    const {name, html, lastHtml, changed} = row;
    const mark = changed ? ' <span class="changed-mark">changed</span>' : '';
    const last = changed || lastHtml === NONE ? lastHtml : sameHtml(row);
    return `<tr><td>${esc(name)}${mark}</td><td>${html}</td>${data().last_flight ? `<td>${last}</td>` : ''}</tr>`;
  }

  function lastHeadHtml({flight_id: id, takeoff_utc: takeoff}) {
    return `<th><a href="/flight/${id}#configuration" title="Flight ${id}">On the previous flight</a>
      <span class="mute">${esc(Times.dateTime(takeoff))}</span></th>`;
  }

  function tableHtml(all) {
    const last = data().last_flight;
    const changedFirst = [...all.filter(row => row.changed), ...all.filter(row => !row.changed)];
    return `<table class="aircraft-table flight-configuration">
      <thead><tr><th>Item</th><th>On this flight</th>${last ? lastHeadHtml(last) : ''}</tr></thead>
      <tbody>${changedFirst.map(rowHtml).join('')}</tbody></table>`;
  }

  function render() {
    const all = rows();
    $('tab-configuration').hidden = !all.length && !D.autopilot_versions.length;
    $('configurationTable').innerHTML = all.length ? tableHtml(all) : '<p class="mute">Nothing recorded.</p>';
    const link = $('aircraftConfiguration');
    link.hidden = D.entry.drone_id == null;
    link.href = `/aircraft/${D.entry.drone_id}?tab=configuration`;
  }

  // ---- The line on the Overview: the name of the configuration, and how much changed since the previous flight

  function changesLinkHtml(count) {
    const tip = 'Compared with the previous flight of this aircraft: open the Configuration tab';
    const text = count ? `${count} changed` : 'Same as previous flight';
    return `<a href="#configuration" class="${count ? 'changed-mark' : ''}" title="${tip}">${text}</a>`;
  }

  function summaryHtml() {
    const all = rows();
    if (!all.length) return '';
    const {named, last_flight: last} = data();
    const parts = [
      named && EditFlight.valueHtml('configuration', esc(named.name)),
      last && changesLinkHtml(all.filter(row => row.changed).length),
    ].filter(Boolean);
    const label = '<span title="Configuration: the parts and software of the aircraft">Config.</span>';
    return kv(label, parts.join(' · ') || '<a href="#configuration">Show</a>');
  }

  $('panel-configuration').addEventListener('click', event => {
    const button = event.target.closest('[data-software]');
    if (button) SoftwareFile.open(button.dataset);
  });

  return {render, summaryHtml};
})();
