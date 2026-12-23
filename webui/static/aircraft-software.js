// The software in the Configuration tab of an aircraft (aircraft-configuration.js): its airframe and flight plan open
// as they are in the log, with what changed since the version before; an autopilot version links to its commit.
// From aircraft-software-flights.js: SoftwareFlights. From edit-server.js: EditServer.
// From theme.js: esc(), actDialog(), copyButton(), viewState.
window.AircraftSoftware = (() => {
  const DIALOG_WIDTH = 'min(1000px, calc(100% - 32px))';
  let openPeriod = null;  // the line of the history whose versions show, counted from the oldest

  // ---- The values

  // version: that of the airframe or flight plan to open; label: the name with its number
  function buttonHtml(key, version, label, text, opensChanges) {
    const {aircraft_id: id, previous} = version;
    const compare = previous
      ? ` data-previous="${previous.aircraft_id}" data-previous-number="${previous.number}"` : '';
    return `<button type="button" class="text-link" data-software="${key}" data-id="${id}" data-label="${esc(label)}"
      ${compare}${opensChanges ? ' data-changes' : ''}>${esc(text)}</button>`;
  }

  const changesHtml = (key, version, label) => version.previous
    ? ` · ${buttonHtml(key, version, label, 'Changes', true)}` : '';

  function commitHtml({text, url}) {
    if (!url) return esc(text);
    return `<a href="${esc(url)}" target="_blank" rel="noopener" title="Open the commit on GitHub">${esc(text)}</a>`;
  }

  const labelOf = (period, version) => period.has_versions ? `${period.value} · v${version.number}` : period.value;

  // The value of a period; an airframe or flight plan opens the version flown last in it
  function valueHtml({key}, period) {
    if (period.commits) return period.commits.map(commitHtml).join(', ');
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

  // ---- The dialog

  function changeHtml(line) {
    const kinds = {'+': 'added', '-': 'removed', '@': 'place'};
    return `<span class="${kinds[line[0]] || ''}">${esc(line) || ' '}</span>`;
  }

  const changesBodyHtml = changes => changes.length
    ? `<pre class="software-text">${changes.map(changeHtml).join('')}</pre>` : '<p class="mute">No changed lines.</p>';

  function dialogHtml({text, changes}, previousNumber) {
    const tabs = changes ? `<button type="button" class="sec" data-show="changes">
        Changes since v${previousNumber}</button>
      <button type="button" class="sec" data-show="text">Whole file</button>` : '';
    return `<div class="row">${tabs}${copyButton(text, 'the whole file')}</div><div data-shown></div>`;
  }

  async function open({software: key, id, label, previous, previousNumber, changes: opensChanges}) {
    const kind = key === 'airframe' ? 'Airframe' : 'Flight plan';
    actDialog(`${kind} ${label}`, '<p class="mute">Loading…</p>');
    const body = document.getElementById('actBody');
    document.getElementById('actDialog').style.width = DIALOG_WIDTH;
    const place = body.firstElementChild;
    try {
      const compare = previous ? `?compare=${previous}` : '';
      const contents = await EditServer.read(`/api/aircraft/${id}/software/${key}${compare}`);
      if (!place.isConnected) return;  // another one was opened meanwhile
      body.innerHTML = dialogHtml(contents, previousNumber);
      const show = name => {
        body.querySelector('[data-shown]').innerHTML = name === 'changes' ? changesBodyHtml(contents.changes)
          : `<pre class="software-text">${esc(contents.text)}</pre>`;
        for (const button of body.querySelectorAll('[data-show]')) {
          button.setAttribute('aria-pressed', button.dataset.show === name);
        }
      };
      for (const button of body.querySelectorAll('[data-show]')) button.onclick = () => show(button.dataset.show);
      show(opensChanges === undefined ? 'text' : 'changes');
    } catch (error) {
      if (place.isConnected) place.textContent = error.message;
    }
  }

  // ---- For the tab

  function showVersions(place) {
    openPeriod = place;
    window.viewState.save();
  }

  // true when the click was for the software; flights: those of the aircraft
  function onClick(event, render, flights) {
    const button = event.target.closest('[data-software], [data-versions], [data-flights]');
    if (!button) return false;
    if (button.dataset.software) open(button.dataset);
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
