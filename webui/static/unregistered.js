// Register the aircraft: ask the PIC and uploader for the fleet aircraft of their recent outdoor flights without one.
// Used by the notice on the Logbook and by the links in the reminder email and on Home (/?unregistered=<flight> or all,
// and overdue for administrators: everyone's flights that are still open after two weeks).
// A choice is saved per flight (PUT /api/flights/<id>/aircraft), a new aircraft is asked for with POST
// /api/drone-requests, "flown indoors" sets the category (PUT /api/logbook/records).
// From the theme: api, esc, Times. Gives window.Unregistered; sends the event 'aircraftregistered' after a change.
window.Unregistered = (() => {
  const REQUEST = 'request';
  const INDOORS = 'indoors';
  const PARAM = 'unregistered';
  const CUT = 'max-width:170px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';

  let dialog = null;
  let flights = [];  // the rows of the open dialog
  let projects = [];
  let isChanged = false;

  const find = selector => dialog.querySelector(selector);
  const load = isOverdue => api('/api/unregistered-flights' + (isOverdue ? '?overdue=1' : ''));

  // ---- The dialog

  // On a phone each flight takes two lines: what was flown, and the choice
  const DIALOG_HTML = `
    <style>
      @media (max-width: 640px) {
        #unregisteredDialog thead { display:none; }
        #unregisteredRows tr { display:flex; flex-wrap:wrap; gap:2px 10px; padding:8px 0; }
        #unregisteredRows tr { border-bottom:1px solid var(--line); }
        #unregisteredRows td { border:0; padding:0; }
        #unregisteredRows td:last-child { flex:1 0 100%; }
        #unregisteredRows select[data-choice] { max-width:none !important; }
      }
    </style>
    <div class="dialog-header">
      <h2 id="unregisteredTitle">Register the aircraft</h2>
      <button type="button" data-close>Close</button>
    </div>
    <form>
      <p class="mute" id="unregisteredWhat" style="margin:0"></p>
      <div style="overflow:auto;max-height:calc(100vh - 330px);min-height:120px">
        <table class="log" style="width:100%;min-width:0">
          <thead><tr>
            <th>No.</th><th>Name in the log</th><th>${Times.head('Flown')}</th><th>Location</th><th>Aircraft</th>
          </tr></thead>
          <tbody id="unregisteredRows"></tbody>
        </table>
      </div>
      <label class="check-field" id="unregisteredBoardField">
        <input type="checkbox" id="unregisteredBoard">
        <span id="unregisteredBoardText"></span>
      </label>
      <p class="mute" id="unregisteredHelp" style="margin:0">
        Aircraft not in the list? Ask an administrator to add it.
      </p>
      <p class="dialog-error" id="unregisteredError" role="alert"></p>
      <div class="row">
        <button type="submit" class="primary" id="unregisteredSave">Save</button>
        <button type="button" class="sec" data-close
          title="Ask again later (Logbook notice and reminder emails)">Later</button>
      </div>
    </form>`;

  function build() {
    dialog = document.createElement('dialog');
    dialog.className = 'entry-dialog';
    dialog.id = 'unregisteredDialog';
    dialog.setAttribute('aria-labelledby', 'unregisteredTitle');
    dialog.style.width = 'min(860px,calc(100% - 32px))';
    dialog.innerHTML = DIALOG_HTML;
    document.body.appendChild(dialog);
    dialog.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => dialog.close(); });
    dialog.addEventListener('close', onClose);
    find('#unregisteredRows').onchange = event => {
      if (event.target.matches('[data-choice]')) showRequestFields(event.target);
      updateSave();
    };
    find('form').onsubmit = event => {
      event.preventDefault();
      save();
    };
  }

  function onClose() {
    dropParam();
    if (isChanged) window.dispatchEvent(new Event('aircraftregistered'));
  }

  // The link is used once: closing the dialog takes it out of the address
  function dropParam() {
    const url = new URL(location.href);
    if (!url.searchParams.has(PARAM)) return;
    url.searchParams.delete(PARAM);
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  // ---- The rows

  function choicesHtml(flight, drones) {
    const fleet = drones.filter(drone => drone.status !== 'Discard')
      .map(drone => `<option value="${drone.id}">${esc(drone.name)}</option>`).join('');
    return `<option value="">${flight.outdoor ? 'Choose…' : 'Outdoors? Choose…'}</option>
      ${projects.length ? `<option value="${REQUEST}">＋ Request a new aircraft…</option>` : ''}
      <option value="${INDOORS}">It was flown indoors</option>
      ${fleet ? `<optgroup label="Fleet aircraft">${fleet}</optgroup>` : ''}`;
  }

  function rowHtml(flight, index, drones) {
    const flown = flight.takeoff_utc
      ? esc(Times.dateTime(flight.takeoff_utc)) : '<span class="mute">date unknown</span>';
    return `<tr>
      <td><a href="/flight/${flight.flight_id}" target="_blank" rel="noopener">${flight.flight_id}</a></td>
      <td style="${CUT}" title="${esc(flight.aircraft)}">${esc(flight.aircraft)}</td>
      <td style="white-space:nowrap">${flown}</td>
      <td style="${CUT}" title="${esc(flight.place)}">${esc(flight.place) || '<span class="mute">unknown</span>'}</td>
      <td><select data-choice="${index}" style="width:100%;max-width:240px"
        aria-label="Aircraft of flight ${flight.flight_id}">${choicesHtml(flight, drones)}</select></td>
    </tr>`;
  }

  function requestHtml(flight, index) {
    const options = projects.map(({id, name}) =>
      `<option value="${id}" ${id === flight.project_id ? 'selected' : ''}>${esc(name)}</option>`).join('');
    return `<tr data-request="${index}"><td colspan="5" style="white-space:normal">
      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:end">
        <label class="field">Name <input data-field="name" maxlength="80" style="width:170px"></label>
        <label class="field">Project <select data-field="project_id" style="width:170px">${options}</select></label>
        <label class="field" style="flex:1;min-width:180px">Details
          <input data-field="comments" maxlength="400" placeholder="Type, owner, what it is for"></label>
      </div>
      <p class="mute" style="margin:6px 0 0">A project manager or administrator decides. Once approved, it gets its
        serial number and this flight is linked to it.</p>
    </td></tr>`;
  }

  function showRequestFields(select) {
    const index = select.dataset.choice;
    find(`[data-request="${index}"]`)?.remove();
    if (select.value !== REQUEST) return;
    select.closest('tr').insertAdjacentHTML('afterend', requestHtml(flights[index], index));
    find(`[data-request="${index}"] input`).focus();
  }

  function showBoardField() {
    const shared = flights.filter(flight => flight.board_flights);
    find('#unregisteredBoardField').style.display = shared.length ? '' : 'none'; // its flex layout overrides hidden
    find('#unregisteredBoard').checked = false;
    const counts = shared.map(flight => `${flight.board_flights} of flight ${flight.flight_id}`).join(', ');
    const text = find('#unregisteredBoardText');
    text.textContent = `Also for other flights with the same autopilot board (${counts})`;
  }

  // ---- Saving

  const chosen = () => [...dialog.querySelectorAll('[data-choice]')].filter(select => select.value);
  const updateSave = () => { find('#unregisteredSave').disabled = !chosen().length; };
  const send = (method, url, body) => api(url, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  function requestAircraft(index, isForBoard) {
    const fields = find(`[data-request="${index}"]`);
    const value = name => fields.querySelector(`[data-field="${name}"]`).value.trim();
    return send('POST', '/api/drone-requests', {
      name: value('name'),
      project_id: Number(value('project_id')),
      comments: value('comments'),
      flight_ids: flights[index].flight_ids,
      same_board: isForBoard,
    });
  }

  async function saveRow(select, isForBoard) {
    const index = select.dataset.choice;
    const {flight_ids: ids} = flights[index];
    if (select.value === REQUEST) {
      await requestAircraft(index, isForBoard);
      return;
    }
    if (select.value === INDOORS) {
      const keys = ids.map(id => 'log:' + id);
      await send('PUT', '/api/logbook/records', {record_keys: keys, category: 'indoor', authorisation_id: null});
      return;
    }
    for (const id of ids) {
      await send('PUT', `/api/flights/${id}/aircraft`, {drone_id: Number(select.value), same_board: isForBoard});
    }
  }

  // A saved row is taken out, so that trying again after an error does not send it twice
  function removeRow(select) {
    find(`[data-request="${select.dataset.choice}"]`)?.remove();
    select.closest('tr').remove();
  }

  async function save() {
    const button = find('#unregisteredSave');
    if (button.disabled) return;
    button.disabled = true;
    find('#unregisteredError').textContent = '';
    const isForBoard = find('#unregisteredBoard').checked;
    for (const select of chosen()) {
      try {
        await saveRow(select, isForBoard);
      } catch (error) {
        const {flight_id: id} = flights[select.dataset.choice];
        find('#unregisteredError').textContent = `Flight ${id} is not saved: ${error.message}`;
        updateSave();
        return;
      }
      isChanged = true;
      removeRow(select);
    }
    dialog.close();
  }

  // ---- What the pages use

  // wanted: a flight number (first in the list), 'all' or 'overdue'
  async function open(wanted) {
    const isOverdue = wanted === 'overdue';
    const answer = await load(isOverdue);
    const isWanted = flight => flight.flight_ids.includes(Number(wanted));
    flights = [...answer.flights.filter(isWanted), ...answer.flights.filter(flight => !isWanted(flight))];
    projects = answer.projects;
    if (!flights.length) {
      alert('Nothing to register: your recent outdoor flights have an aircraft, or wait for a requested one.');
      dropParam();
      return;
    }
    if (!dialog) build();
    if (dialog.open) return;
    isChanged = false;
    const whose = isOverdue
      ? 'Outdoor flights of everyone, over two weeks old,' : 'Outdoor flights you uploaded or flew as PIC,';
    find('#unregisteredWhat').textContent = whose + ' with an aircraft that is not in the fleet list. '
      + 'Every aircraft flown outdoors needs a serial number.';
    const rows = flights.map((flight, index) => rowHtml(flight, index, answer.drones));
    find('#unregisteredRows').innerHTML = rows.join('');
    find('#unregisteredHelp').hidden = projects.length > 0;
    find('#unregisteredError').textContent = '';
    showBoardField();
    updateSave();
    dialog.showModal();
  }

  // The one-line notice above the Logbook
  async function notice(element) {
    const {flights: toRegister} = await load(false).catch(() => ({flights: []}));
    const count = toRegister.length;
    element.hidden = !count;
    if (!count) return;
    const outdoors = toRegister.filter(flight => flight.outdoor).length;
    const unknown = count - outdoors;
    const parts = [outdoors && `${outdoors} outdoors`, unknown && `${unknown} without a category`].filter(Boolean);
    const have = count === 1 ? 'has' : 'have';
    element.innerHTML = `<strong>${count} of your flights ${have} no registered aircraft.</strong>
      <span>${parts.join(', ')}.</span>
      <button type="button" style="margin-left:auto">Register…</button>`;
    element.querySelector('button').onclick = () => open('all');
  }

  return {open, notice};
})();
