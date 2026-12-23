// The software in the Configuration tab of an aircraft (aircraft-configuration.js): the versions of its airframe,
// autopilot and flight plan over time.
// From aircraft-software-flights.js: SoftwareFlights. From aircraft-software-file.js: SoftwareFile.
// From theme.js: esc(), viewState.
window.AircraftSoftware = (() => {
  let openPeriod = null;  // the line of the history whose versions show, counted from the oldest

  // ---- The values

  // version: that of the airframe or flight plan to open; label: the name with its number
  function buttonHtml(key, version, label, text, opensChanges) {
    const previous = version.previous && {id: version.previous.aircraft_id, label: `v${version.previous.number}`};
    return SoftwareFile.buttonHtml({key, id: version.aircraft_id, label, previous, opensChanges}, text);
  }

  const changesHtml = (key, version, label) => version.previous
    ? ` · ${buttonHtml(key, version, label, 'Changes', true)}` : '';

  const labelOf = (period, version) => period.has_versions ? `${period.value} · v${version.number}` : period.value;

  // The value of a period; an airframe or flight plan opens the version flown last in it
  function valueHtml({key}, period) {
    if (period.commits) return SoftwareFile.commitsHtml(period.commits);
    const [version] = period.versions;
    if (!version) return esc(period.value);  // not read from the log yet
    const label = labelOf(period, version);
    const number = period.has_versions ? ` <span class="mute">v${version.number}</span>` : '';
    return buttonHtml(key, version, label, period.value) + number;
  }

  // ---- The history

  const cellsHtml = (row, label, timeText) => `<td class="period">${esc(SoftwareFlights.periodText(row))}</td>
    <td class="num">${SoftwareFlights.countHtml(row, label)}</td><td class="num">${timeText(row)}</td><td></td>`;

  function versionRowHtml(key, period, version, timeText) {
    const label = labelOf(period, version);
    return `<tr class="version-row"><td>${buttonHtml(key, version, label, `v${version.number}`)}
      ${changesHtml(key, version, label)}</td>${cellsHtml(version, label, timeText)}</tr>`;
  }

  // place: counted from the oldest, which stays the same when a flight is added
  function periodHtml(item, period, place, timeText) {
    const {versions} = period;
    const isOpen = openPeriod === place;
    const isSingle = versions.length === 1;
    const unfold = versions.length > 1 ? ` · <button type="button" class="text-link" data-versions="${place}"
      aria-expanded="${isOpen}">${versions.length} versions ${isOpen ? '▴' : '▾'}</button>` : '';
    const changes = isSingle ? changesHtml(item.key, versions[0], labelOf(period, versions[0])) : '';
    const rows = isOpen && !isSingle ? versions.map(row => versionRowHtml(item.key, period, row, timeText)) : [];
    return `<tr><td title="${esc(period.value)}">${valueHtml(item, period)}${changes}${unfold}</td>
      ${cellsHtml(period, period.value, timeText)}</tr>${rows.join('')}`;
  }

  const historyHtml = (item, timeText) => item.history
    .map((period, index) => periodHtml(item, period, item.history.length - 1 - index, timeText)).join('');

  // ---- For the tab

  function showVersions(place) {
    openPeriod = place;
    window.viewState.save();
  }

  // true when the click was for the software; flights: those of the aircraft
  function onClick(event, render, flights) {
    const button = event.target.closest('[data-software], [data-versions], [data-flights]');
    if (!button) return false;
    if (button.dataset.software) SoftwareFile.open(button.dataset);
    else if (button.dataset.flights) SoftwareFlights.open(button.dataset, flights);
    else {
      const place = Number(button.dataset.versions);
      showVersions(openPeriod === place ? null : place);
      render();
      document.querySelector(`[data-versions="${place}"]`)?.focus();
    }
    return true;
  }

  function readUrl(params) {
    openPeriod = params.has('versions') ? Number(params.get('versions')) : null;
  }

  const writeUrl = params => window.viewState.set(params, 'versions', openPeriod === null ? '' : String(openPeriod));

  const close = () => {
    openPeriod = null;
  };

  return {close, historyHtml, onClick, readUrl, valueHtml, writeUrl};
})();
