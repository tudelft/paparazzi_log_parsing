// The airframe or flight plan of a log in a dialog, as it was flown: since which flight it is the same, and what is
// different from the version before it or another one. Also the links to the commits of an autopilot version. For the
// Configuration tabs of an aircraft and of a flight: a click on a [data-software] button is passed on with
// open(button.dataset).
// From edit-server.js: EditServer. From theme.js: esc(), Times, actDialog(), copyButton().
window.SoftwareFile = (() => {
  const DIALOG_WIDTH = 'min(1000px, calc(100% - 32px))';

  // ---- In the page

  // key: airframe or flight_plan; id: of the aircraft in the log; label: the name in the dialog;
  // previous: the aircraft of the log to compare with first, instead of the version flown before
  function buttonHtml({key, id, label, previous, opensChanges}, text) {
    const compare = previous ? ` data-previous="${previous}"` : '';
    return `<button type="button" class="text-link" data-software="${key}" data-id="${id}" data-label="${esc(label)}"
      ${compare}${opensChanges ? ' data-changes' : ''}>${esc(text)}</button>`;
  }

  function commitHtml({text, url}) {
    if (!url) return esc(text);
    return `<a href="${esc(url)}" target="_blank" rel="noopener" title="Open the commit on GitHub">${esc(text)}</a>`;
  }

  const commitsHtml = commits => commits.map(commitHtml).join(', ');

  // ---- The dialog

  function changeHtml(line) {
    const kinds = {'+': 'added', '-': 'removed', '@': 'place'};
    return `<span class="${kinds[line[0]] || ''}">${esc(line) || ' '}</span>`;
  }

  const changesBodyHtml = changes => changes.length
    ? `<pre class="software-text">${changes.map(changeHtml).join('')}</pre>` : '<p class="mute">No changed lines.</p>';

  const flightHtml = ({flight_id: id, takeoff_utc: takeoff}) =>
    `<a href="/flight/${id}">${esc(Times.dateTime(takeoff))}</a>`;

  // The flights in a row that flew this version
  function runHtml(run) {
    if (!run) return '';
    const {first, last, flights, is_latest: isLatest} = run;
    const count = flights === 1 ? '1 flight' : `${flights} flights`;
    if (flights === 1) return `<p class="mute">Flown on ${flightHtml(first)}</p>`;
    if (isLatest) return `<p class="mute">Same since ${flightHtml(first)} · ${count}</p>`;
    return `<p class="mute">Same from ${flightHtml(first)} to ${flightHtml(last)} · ${count}</p>`;
  }

  function versionText({value, number, since}, names) {
    const name = names.size > 1 || !number ? value : '';
    return [name, number && `v${number}`, `from ${Times.dateTime(since)}`].filter(Boolean).join(' · ');
  }

  // chosen: the version to compare with at first
  function compareHtml(others, chosen, names) {
    if (!others.length) return '';
    const options = others.map(version => `<option value="${version.aircraft_id}"${version === chosen ? ' selected' : ''}>
      ${esc(versionText(version, names))}</option>`);
    return `<button type="button" class="sec" data-show="text">Whole file</button>
      <button type="button" class="sec" data-show="changes">Compare with</button>
      <select data-compare aria-label="Version to compare with">${options.join('')}</select>`;
  }

  // The versions to compare with, and the one to start with: previous, else the version flown before, else the latest
  function comparison({versions, previous: before}, id, previous) {
    const has = (version, aircraftId) => version.aircraft_ids.includes(Number(aircraftId));
    const others = versions.filter(version => !has(version, id));
    const chosen = others.find(version => has(version, previous)) || others.find(version => has(version, before));
    return {others, chosen: chosen || others[0], names: new Set(versions.map(({value}) => value))};
  }

  // Fills the dialog; opensChanges: with the changes instead of the whole file
  function showFile(body, url, file, {others, chosen, names}, opensChanges) {
    body.innerHTML = `${runHtml(file.run)}<div class="row software-bar">${compareHtml(others, chosen, names)}
      ${copyButton(file.text, 'the whole file')}</div><div data-shown></div>`;
    const shown = body.querySelector('[data-shown]');
    const select = body.querySelector('[data-compare]');
    let current = '';

    function mark(name) {
      current = name;
      for (const button of body.querySelectorAll('[data-show]')) {
        button.setAttribute('aria-pressed', button.dataset.show === name);
      }
    }

    function showText() {
      mark('text');
      shown.innerHTML = `<pre class="software-text">${esc(file.text)}</pre>`;
    }

    async function showChanges() {
      mark('changes');
      const compared = select.value;
      let html;
      try {
        html = changesBodyHtml((await EditServer.read(`${url}?compare=${compared}`)).changes);
      } catch (error) {
        html = `<p class="mute">${esc(error.message)}</p>`;
      }
      if (current === 'changes' && select.value === compared) shown.innerHTML = html;  // else another was chosen
    }

    if (select) {
      body.querySelector('[data-show=text]').onclick = showText;
      body.querySelector('[data-show=changes]').onclick = showChanges;
      select.onchange = showChanges;
    }
    if (opensChanges && select) showChanges();
    else showText();
  }

  async function open({software: key, id, label, previous, changes}) {
    const kind = key === 'airframe' ? 'Airframe' : 'Flight plan';
    actDialog(`${kind} ${label}`, '<p class="mute">Loading…</p>');
    const body = document.getElementById('actBody');
    document.getElementById('actDialog').style.width = DIALOG_WIDTH;
    const place = body.firstElementChild;
    const url = `/api/aircraft/${id}/software/${key}`;
    try {
      const file = await EditServer.read(url);
      if (!place.isConnected) return;  // another one was opened meanwhile
      showFile(body, url, file, comparison(file, id, previous), changes !== undefined);
    } catch (error) {
      if (place.isConnected) place.textContent = error.message;
    }
  }

  return {buttonHtml, commitsHtml, open};
})();
