// Ask the PIC (and uploader) to confirm the pre-flight inspection of their recent flights without one: the notice on
// the Logbook, the dialog after an upload (upload.js) and the links in the reminder emails (/?preflight=<flight>|all).
// Saving uses PUT /api/flights/<id>/preflight for every log of an entry, like Confirm… on the flight page.
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  let dlg = null, shown = [];

  async function missing(since, visit) {
    const q = new URLSearchParams();
    if (since) q.set('since', since);
    if (visit) q.set('visit', '1');
    const r = await fetch('/api/preflight/missing' + (q.size ? '?' + q : ''));
    if (!r.ok) return [];
    return (await r.json()).flights || [];
  }

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'entry-dialog';
    dlg.id = 'preflightDialog';
    dlg.setAttribute('aria-labelledby', 'preflightTitle');
    dlg.style.width = 'min(640px,calc(100% - 32px))';
    dlg.innerHTML = `<div class="dialog-header"><h2 id="preflightTitle">Confirm the pre-flight inspection</h2>
        <button type="button" data-close>Close</button></div>
      <form id="preflightForm">
        <p class="mute" id="preflightWhat" style="margin:0"></p>
        <div style="overflow-x:auto"><table class="log" style="width:100%;min-width:0">
          <thead><tr><th class="chk"><input type="checkbox" id="preflightAll" aria-label="Tick all" title="Tick all"></th>
            <th>${Times.head('Date')}</th><th>Aircraft</th><th>Takeoff location</th><th title="Why you are asked: PIC of the flight, or you uploaded its log">You</th></tr></thead>
          <tbody id="preflightRows"></tbody></table></div>
        <label class="field">${esc(window.LMRA_LABEL || 'Last-minute risk assessment (LMRA)')} for the ticked flights
          <textarea id="preflightLmra" class="comment" maxlength="1000" rows="2" placeholder="Nothing special"
            title="${esc(window.PREFLIGHT_SPECIAL_HELP || '')}"></textarea></label>
        <p class="dialog-error" id="preflightError" role="alert"></p>
        <div class="row"><button type="submit" class="primary" id="preflightSave">Confirm</button>
          <button type="button" class="sec" data-close title="Ask again later (Logbook notice and reminder emails)">Later</button></div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.querySelectorAll('[data-close]').forEach(b => b.onclick = () => dlg.close());
    dlg.addEventListener('close', dropParam);
    dlg.querySelector('#preflightAll').onchange = e => {
      dlg.querySelectorAll('#preflightRows input').forEach(c => { c.checked = e.target.checked; });
      count();
    };
    dlg.querySelector('#preflightRows').onchange = count;
    dlg.querySelector('#preflightForm').onsubmit = e => { e.preventDefault(); save(); };
  }

  function ticked() { return [...dlg.querySelectorAll('#preflightRows input:checked')].map(c => shown[+c.value]); }
  function count() {
    const n = ticked().length, all = dlg.querySelectorAll('#preflightRows input').length;
    const btn = dlg.querySelector('#preflightSave');
    btn.textContent = n === 1 ? 'Confirm 1 flight' : `Confirm ${n} flights`;
    btn.disabled = !n;
    dlg.querySelector('#preflightAll').checked = n === all;
  }

  // The link from an email (?preflight=…) is used once: closing the dialog takes it out of the address
  function dropParam() {
    const url = new URL(location.href);
    if (!url.searchParams.has('preflight')) return;
    url.searchParams.delete('preflight');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  // opts.flight: only that entry (an email link), opts.since: only logs uploaded since then (after an upload)
  async function open(opts = {}) {
    let rows = opts.rows || await missing(opts.since);
    if (opts.flight) rows = rows.filter(e => e.flight_id === opts.flight || e.flight_ids.includes(opts.flight));
    if (!rows.length) {
      if (opts.flight || opts.all) alert('Nothing to confirm: the pre-flight inspection of these flights is recorded.');
      dropParam();
      return;
    }
    if (!dlg) build();
    shown = rows;
    const one = !!opts.flight || rows.length === 1;
    dlg.querySelector('#preflightWhat').textContent = opts.since
      ? 'The logs you just uploaded have no pre-flight checklist. Confirm the inspection of the flights you did, or later.'
      : 'Your flights of the last 30 days (as PIC, or you uploaded the log) without a pre-flight inspection recorded.';
    dlg.querySelector('#preflightRows').innerHTML = rows.map((e, i) => {
      const when = Times.dateTime(e.takeoff_utc);
      return `<tr><td class="chk"><input type="checkbox" value="${i}" ${one || e.role === 'PIC' ? 'checked' : ''}
          aria-label="Confirm the flight of ${esc(when)}"></td>
        <td><a href="/flight/${e.flight_id}" target="_blank" rel="noopener">${esc(when)}</a></td>
        <td style="max-width:140px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(e.aircraft)}">${esc(e.aircraft || '')}</td>
        <td style="max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(e.place)}">${esc(e.place || '')}</td>
        <td>${esc(e.role)}</td></tr>`;
    }).join('');
    dlg.querySelector('#preflightLmra').value = '';
    dlg.querySelector('#preflightError').textContent = '';
    count();
    if (!dlg.open) dlg.showModal();
  }

  async function save() {
    const btn = dlg.querySelector('#preflightSave'), err = dlg.querySelector('#preflightError');
    const special = dlg.querySelector('#preflightLmra').value.trim();
    btn.disabled = true;
    err.textContent = '';
    try {
      for (const e of ticked())
        for (const fid of e.flight_ids) {
          const r = await fetch(`/api/flights/${fid}/preflight`, {method: 'PUT', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({completed: true, special})});
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `server error ${r.status}`);
        }
    } catch (e) {
      err.textContent = 'Could not confirm: ' + e.message;
      count();
      return;
    }
    dlg.close();
    window.dispatchEvent(new Event('preflightconfirmed'));
  }

  // The one-line notice (Logbook): how many of your flights still need it, with Confirm…
  async function notice(el) {
    const rows = await missing();
    el.hidden = !rows.length;
    if (!rows.length) return;
    const n = rows.length;
    el.innerHTML = `<strong>${n} of your flights ${n === 1 ? 'has' : 'have'} no pre-flight inspection recorded.</strong>
      <span>Confirm the inspection and the LMRA.</span>
      <button type="button" style="margin-left:auto">Confirm…</button>`;
    el.querySelector('button').onclick = () => open({all: true});
  }

  // When the person opens the site (theme.js): once per browser session, or after an upload left before its logs were
  // parsed (upload.js keeps the upload's since in UPLOAD_KEY), ask about their open flights. Never while viewing as
  // someone else (the server answers nothing then) or over another dialog.
  const UPLOAD_KEY = 'preflight.upload';
  const store = (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch (e) {} };
  const stored = k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } };
  async function visit(uid) {
    const ASKED_KEY = 'preflight.asked.' + (uid ?? '');
    let since = stored(UPLOAD_KEY);
    if (since && Date.now() - Date.parse(since) > 2 * 3600000) { store(UPLOAD_KEY, null); since = null; }
    if ((!since && stored(ASKED_KEY)) || document.querySelector('dialog[open]') || window.LogUpload?.busy?.()) return;
    if (since) {  // after an upload: only once all its logs are parsed
      const r = await fetch('/api/logs?mine=1&limit=50').catch(() => null);
      const logs = r?.ok ? (await r.json()).logs || [] : null;
      if (!logs || logs.some(l => l.status === 'queued' || l.status === 'parsing')) return;
    }
    const rows = await missing(since, true);
    if (!rows.length) { store(since ? UPLOAD_KEY : ASKED_KEY, since ? null : '1'); return; }
    if (document.querySelector('dialog[open]') || window.LogUpload?.busy?.()) return;
    store(ASKED_KEY, '1');
    store(UPLOAD_KEY, null);
    open({since, rows});
  }

  window.Preflight = {open, notice, visit, UPLOAD_KEY};
})();
