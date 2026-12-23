// Complete your flights: ask the uploader (and PIC) for the date and location their flights miss. Used by the notice on
// the Logbook, the link in the reminder email and on Home (/?incomplete=all) and after an upload (upload.js).
// Dates are saved per log (PUT /api/logs/<id>/date), locations per flight (PUT /api/logbook/records).
(function () {
  const CUT = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  let dlg = null, shown = [], saved = false, closed = null;

  async function missing({since, overdue} = {}) {
    const query = new URLSearchParams();
    if (since) query.set('since', since);
    if (overdue) query.set('overdue', '1');
    const r = await fetch('/api/incomplete-flights?' + query);
    return r.ok ? r.json() : {flights: [], places: []};
  }
  const duration = s => `${Math.floor(Math.round(s || 0) / 60)}m ${String(Math.round(s || 0) % 60).padStart(2, '0')}s`;
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const options = (places, first) => `<option value="">${first}</option>` + places.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  const all = sel => [...dlg.querySelectorAll(sel)];

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'entry-dialog';
    dlg.id = 'incompleteDialog';
    dlg.setAttribute('aria-labelledby', 'incompleteTitle');
    dlg.style.width = 'min(780px,calc(100% - 32px))';
    dlg.innerHTML = `<div class="dialog-header"><h2 id="incompleteTitle">Complete your flights</h2>
        <button type="button" data-close>Close</button></div>
      <form id="incompleteForm">
        <p class="mute" id="incompleteWhat" style="margin:0"></p>
        <div class="row" id="incompleteFill" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <span>For the ticked flights</span>
          <input type="date" id="incompleteDate" aria-label="Date for the ticked flights" style="width:150px">
          <select id="incompletePlace" aria-label="Location for the ticked flights" style="width:200px"></select>
          <button type="button" class="sec" id="incompleteApply" title="Fill these in below; nothing is saved yet">Fill in</button></div>
        <div style="overflow:auto;max-height:calc(100vh - 410px);min-height:120px"><table class="log" style="width:100%;min-width:0">
          <thead><tr><th class="chk"><input type="checkbox" id="incompleteAll" checked aria-label="Tick all" title="Tick all"></th>
            <th>No.</th><th>Aircraft</th><th>Duration</th><th>Date flown</th><th>Location</th></tr></thead>
          <tbody id="incompleteRows"></tbody></table></div>
        <p class="mute" id="incompleteHelp" style="margin:0">Location not in the list? Ask an administrator to add it.</p>
        <p class="dialog-error" id="incompleteError" role="alert"></p>
        <div class="row"><button type="submit" class="primary" id="incompleteSave">Save</button>
          <button type="button" class="sec" data-close title="Ask again later (Logbook notice and reminder emails)">Later</button></div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.querySelectorAll('[data-close]').forEach(b => b.onclick = () => dlg.close());
    dlg.addEventListener('close', () => {
      dropParam();
      if (saved) window.dispatchEvent(new Event('flightscompleted'));
      closed?.();
    });
    dlg.querySelector('#incompleteAll').onchange = e => all('[data-tick]').forEach(c => { c.checked = e.target.checked; });
    dlg.querySelector('#incompleteApply').onclick = fill;
    dlg.querySelector('#incompleteRows').onchange = e => {
      if (e.target.matches('[data-date]')) sameLog(+e.target.dataset.date, e.target.value);
      if (e.target.matches('[data-tick]')) dlg.querySelector('#incompleteAll').checked = all('[data-tick]').every(c => c.checked);
      count();
    };
    dlg.querySelector('#incompleteForm').onsubmit = e => { e.preventDefault(); save(); };
  }

  // The date belongs to the log: the other flights of the same log follow
  function sameLog(i, value) {
    all('[data-date]').forEach(el => {
      if (shown[+el.dataset.date].date_log_ids.some(id => shown[i].date_log_ids.includes(id))) el.value = value;
    });
  }
  function fill() {
    const date = dlg.querySelector('#incompleteDate').value, place = dlg.querySelector('#incompletePlace').value;
    for (const c of all('[data-tick]:checked')) {
      const i = +c.dataset.tick;
      const d = dlg.querySelector(`[data-date="${i}"]`), p = dlg.querySelector(`[data-place="${i}"]`);
      if (date && d) sameLog(i, date);
      if (place && p) p.value = place;
    }
    count();
  }
  function filled() { return all('[data-date], [data-place]').filter(el => el.value); }
  function count() { dlg.querySelector('#incompleteSave').disabled = !filled().length; }

  // The link (?incomplete=all) is used once: closing the dialog takes it out of the address
  function dropParam() {
    const url = new URL(location.href);
    if (!url.searchParams.has('incomplete')) return;
    url.searchParams.delete('incomplete');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  function whatText({since, overdue}) {
    if (since) return 'Some of the flights you just uploaded miss a date or location. Fill them in now, or later.';
    if (overdue) return 'Flights of everyone, uploaded over two weeks ago, that miss a date or location.';
    return 'Flights you uploaded or flew as PIC that miss a date or location.';
  }

  // opts.since: only logs uploaded since then (after an upload); opts.all: say so when nothing is open (a link);
  // opts.overdue: everyone's that are still open after two weeks (administrators).
  // Resolves when the dialog is closed, or at once without anything to ask.
  async function open(opts = {}) {
    const {flights, places} = await missing(opts);
    if (!flights.length) {
      if (opts.overdue) alert('Nothing to complete: these flights have a date and location.');
      if (opts.all) alert('Nothing to complete: your flights have a date and location.');
      dropParam();
      return;
    }
    if (!dlg) build();
    if (dlg.open) return;
    shown = flights;
    saved = false;
    const dates = flights.some(e => e.date_log_ids.length), gaps = flights.some(e => e.location);
    dlg.querySelector('#incompleteWhat').textContent = whatText(opts);
    dlg.querySelector('#incompleteDate').hidden = !dates;
    dlg.querySelector('#incompleteDate').value = '';
    dlg.querySelector('#incompleteDate').max = today();
    dlg.querySelector('#incompletePlace').hidden = dlg.querySelector('#incompleteHelp').hidden = !gaps;
    dlg.querySelector('#incompletePlace').innerHTML = options(places, 'Location…');
    dlg.querySelector('#incompleteFill').style.display = flights.length > 1 ? 'flex' : 'none';
    dlg.querySelector('#incompleteAll').checked = true;
    dlg.querySelector('#incompleteRows').innerHTML = flights.map((e, i) => `<tr>
        <td class="chk"><input type="checkbox" data-tick="${i}" checked aria-label="Tick flight ${e.flight_id}"></td>
        <td><a href="/flight/${e.flight_id}" target="_blank" rel="noopener">${e.flight_id}</a></td>
        <td style="max-width:170px;${CUT}" title="${esc(e.aircraft)}">${esc(e.aircraft || '')}</td>
        <td style="white-space:nowrap">${duration(e.duration_s)}</td>
        <td style="white-space:nowrap">${e.date_log_ids.length
          ? `<input type="date" data-date="${i}" max="${today()}" aria-label="Date of flight ${e.flight_id}">` : esc(e.takeoff_utc.length > 10 ? Times.dateTime(e.takeoff_utc) : e.takeoff_utc)}</td>
        <td>${e.location ? `<select data-place="${i}" style="width:100%;max-width:220px" aria-label="Location of flight ${e.flight_id}"
          title="${e.location === 'none' ? 'No GPS in this log, and no location set' : 'GPS puts the takeoff outside every known location'}">
          ${options(places, e.location === 'none' ? 'No GPS: choose…' : 'Unknown place: choose…')}</select>` : '<span class="mute">–</span>'}</td></tr>`).join('');
    dlg.querySelector('#incompleteError').textContent = '';
    count();
    const done = new Promise(resolve => { closed = resolve; });
    dlg.showModal();
    return done;
  }

  async function put(url, body) {
    const r = await fetch(url, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `server error ${r.status}`);
    saved = true;
  }
  async function save() {
    const btn = dlg.querySelector('#incompleteSave'), err = dlg.querySelector('#incompleteError');
    if (btn.disabled) return;
    btn.disabled = true;
    err.textContent = '';
    const dates = new Map(), places = new Map();
    for (const el of filled()) {
      if (el.dataset.date) shown[+el.dataset.date].date_log_ids.forEach(id => dates.set(id, el.value));
      else places.set(el.value, [...(places.get(el.value) || []), ...shown[+el.dataset.place].flight_ids.map(id => 'log:' + id)]);
    }
    try {
      for (const [place, keys] of places) await put('/api/logbook/records', {record_keys: keys, place_id: +place});
      for (const [id, date] of dates) await put(`/api/logs/${id}/date`, {date_override: date});
    } catch (e) {
      err.textContent = 'Could not save everything: ' + e.message;
      count();
      return;
    }
    dlg.close();
  }

  // The one-line notice (Logbook): how many of your flights miss something, with Fill in…
  async function notice(el) {
    const {flights} = await missing();
    el.hidden = !flights.length;
    if (!flights.length) return;
    const n = flights.length, dates = flights.filter(e => e.date_log_ids.length).length, gaps = flights.filter(e => e.location).length;
    el.innerHTML = `<strong>${n} of your flights ${n === 1 ? 'is' : 'are'} incomplete.</strong>
      <span>${[dates && `${dates} without a date`, gaps && `${gaps} without a known location`].filter(Boolean).join(', ')}.</span>
      <button type="button" style="margin-left:auto">Fill in…</button>`;
    el.querySelector('button').onclick = () => open({all: true});
  }

  window.Incomplete = {open, notice};
})();
