// ZIP download of whole logs, flights and paper records, optionally with their attachments (GET /api/downloads/zip),
// or the MATLAB export with the attachments. Attachments can be gigabytes of video, so the menus show the size first
// (GET /api/downloads). sel: {logs: [ids], flights: [ids], records: [ids]}; see TECHNICAL.md, "ZIP downloads".

window.zipDownload = (() => {
  const query = sel => ['logs', 'flights', 'records'].filter(k => sel[k]?.length).map(k => `${k}=${sel[k].join(',')}`).join('&');
  const cache = new Map();  // query -> [time, promise]: pages re-render often; sizes are fetched again after a minute
  const sizes = sel => {
    const q = query(sel), hit = cache.get(q);
    if (hit && Date.now() - hit[0] < 60e3) return hit[1];
    const p = fetch('/api/downloads?' + q).then(r => r.ok ? r.json() : null).catch(() => null);
    cache.set(q, [Date.now(), p]);
    return p;
  };
  const href = (sel, attachments) => `/api/downloads/zip?${query(sel)}${attachments ? '&attachments=1' : ''}`;
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const matlabJobs = {};  // menu key -> MATLAB export status, kept while the page is open

  function closeAll(except) {  // every menu-pop of the page (also the page's own menus), but the one of `except`
    document.querySelectorAll('.menu-pop:not([hidden])').forEach(pop => {
      if (except && pop.parentNode === except) return;
      pop.hidden = true;
      pop.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', event => {
    const wrap = event.target.closest('.zip-menu');
    if (wrap && event.target.closest('[data-zip-matlab]')) {
      event.stopImmediatePropagation();  // stays open to show the progress
      startMatlab(wrap.parentNode);
      return;
    }
    const button = wrap && event.target.closest('[data-zip-menu]');
    if (!button) {
      if (!wrap) document.querySelectorAll('.zip-menu .menu-pop').forEach(pop => { pop.hidden = true; });
      return;  // a link in the menu downloads; the page closes its own menus
    }
    event.stopImmediatePropagation();  // the page's own menu handler would toggle it back
    closeAll(wrap);
    const pop = wrap.querySelector('.menu-pop');
    pop.hidden = !pop.hidden;
    button.setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden && pop.closest('.scroll')) {  // in a table's scroll box, which would cut it off: fixed, above when no room
      const r = button.getBoundingClientRect();
      Object.assign(pop.style, {position: 'fixed', left: 'auto', right: (innerWidth - r.right) + 'px', top: (r.bottom + 6) + 'px'});
      const h = pop.getBoundingClientRect().height;
      if (r.bottom + 6 + h > innerHeight && r.top - 6 - h > 0) pop.style.top = (r.top - 6 - h) + 'px';
    }
  }, true);

  // The menu of el (state in el.zipState): logs, logs + attachments and MATLAB + attachments.
  function render(el) {
    const {sel, s, key, label, buttonClass, title, matlab} = el.zipState, job = matlabJobs[key];
    const item = (attachments, text, size, tip) => `<a class="ext-item" role="menuitem" href="${href(sel, attachments)}" download
      title="${tip}">${text} <span class="mute">${fmtBytes(size)}</span></a>`;
    const mat = `MATLAB${s.attachments ? ' + ' + plural(s.attachments, 'attachment') : ''}`;
    let matItem = '';
    if (matlab) {
      if (matlab.why) {
        matItem = `<button type="button" class="ext-item" disabled title="${esc(matlab.why)}">${mat}</button>`;
      } else if (job?.status === 'ready') {
        matItem = `<a class="ext-item" role="menuitem" href="/api/matlab-exports/${job.id}/download?${query(sel)}&attachments=1" download
          title="${esc(matlab.tip)}">${mat} <span class="mute">${fmtBytes(job.size_bytes + s.attachment_bytes)}</span></a>`;
      } else {
        const busy = job?.status === 'queued' || job?.status === 'running';
        const state = job?.status === 'queued' ? 'waiting' : job?.status === 'running' ? `preparing ${Math.round(job.progress * 100)}%`
          : job?.status === 'failed' ? `<span class="warn">${esc(job.error)}</span>` : `${fmtBytes(s.attachment_bytes)} + .mat`;
        matItem = `<button type="button" class="ext-item" role="menuitem" data-zip-matlab${busy ? ' disabled' : ''}
          title="${esc(matlab.tip)}; prepared on the server first">${mat} <span class="mute">${state}</span></button>`;
      }
    }
    const old = el.querySelector('.menu-pop'), shown = !!old && !old.hidden, style = old?.getAttribute('style') || '';
    el.innerHTML = `<span class="menu-wrap zip-menu" data-key="${esc(key)}"><button type="button" class="${buttonClass}" data-zip-menu
      aria-haspopup="menu" aria-expanded="${shown}" title="${esc(title)}">${label}</button><div class="menu-pop" role="menu" style="${esc(style)}"${shown ? '' : ' hidden'}>
      ${s.logs && el.zipState.logsOnly ? item(false, plural(s.logs, 'log'), s.log_bytes, 'The whole logs of the ticked entries') : ''}
      ${s.attachments ? item(true, `${!el.zipState.logsOnly ? 'Original log + ' : s.logs ? plural(s.logs, 'log') + ' + ' : ''}${plural(s.attachments, 'attachment')}`,
        s.log_bytes + s.attachment_bytes, 'The original logs and the files attached to them, their flights and paper records (videos can be large)') : ''}
      ${matItem}
      ${!s.logs && !s.attachments ? '<button type="button" class="ext-item" disabled>Nothing to download</button>' : ''}</div></span>`;
  }

  // MATLAB + attachments: start the export (matlab.start: a fetch), then poll it until it is ready.
  async function startMatlab(el) {
    const {key, matlab} = el.zipState;
    const set = job => {
      matlabJobs[key] = job;
      document.querySelectorAll('.zip-menu').forEach(w => { if (w.dataset.key === key && w.parentNode.zipState) render(w.parentNode); });
    };
    set({status: 'queued', progress: 0});
    const r = await matlab.start();
    const d = await r.json().catch(() => ({}));
    set(r.ok ? d : {status: 'failed', error: d.error || `Export failed (HTTP ${r.status}).`});
    while (['queued', 'running'].includes(matlabJobs[key]?.status)) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const p = await fetch(`/api/matlab-exports/${matlabJobs[key].id}`);
      set(p.ok ? await p.json() : {status: 'failed', error: 'The export was lost (server restart?); try again.'});
    }
  }

  async function show(el, sel, options) {
    const key = `${options.kind}|${query(sel)}|${JSON.stringify(options.matlabKey ?? null)}`;
    if (el.zipState?.key === key && el.innerHTML) return;  // unchanged: keep the menu as it is
    el.zipState = null;
    el.dataset.pending = key;
    const s = await sizes(sel);
    if (el.dataset.pending !== key || !el.isConnected) return;  // changed meanwhile
    return {key, s};
  }

  return {
    // "With attachments ▾" beside a log's own Download button: the original log or (matlab) its MATLAB export,
    // each with the attachments of the log and its flights; nothing when there are none.
    async button(el, sel, matlab = false) {
      if (!el) return;
      const got = await show(el, sel, {kind: 'log', matlabKey: matlab});
      if (!got) return;
      if (!got.s?.attachments) { el.innerHTML = ''; return; }
      el.zipState = {sel, s: got.s, key: got.key, label: 'With attachments ▾', buttonClass: 'sec',
        title: `The log with ${plural(got.s.attachments, 'attachment')} (${fmtBytes(got.s.attachment_bytes)}) of the log and its flights, as one .zip`,
        matlab: matlab && {tip: 'The MATLAB export of the whole log (as MATLAB ▾, Whole log) with the attachments',
          start: () => fetch(`/api/logs/${sel.logs[0]}/matlab`, {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({scope: 'log'})})}};
      render(el);
    },
    // Download ▾ for a selection: the logs only, the logs with their attachments, or (sel.matlab: the logbook's MATLAB
    // entries, see MatlabExport.bulkButton; null when the selection has logs without flights) the .mat exports with them.
    async menu(el, sel) {
      if (!query(sel)) { el.innerHTML = ''; el.zipState = null; return; }
      if (!el.innerHTML) el.innerHTML = '<button type="button" disabled>Download ▾</button>';
      const got = await show(el, sel, {kind: 'selection', matlabKey: sel.matlab});
      if (!got) return;
      if (!got.s) { el.innerHTML = '<button type="button" disabled title="These entries cannot be downloaded">Download ▾</button>'; return; }
      el.zipState = {sel, s: got.s, key: got.key, label: 'Download ▾', buttonClass: '', logsOnly: true,
        title: 'Download the logs of the ticked entries as one .zip',
        matlab: 'matlab' in sel && {
          why: sel.matlab === null ? 'MATLAB of a log without flights: use MATLAB ▾ on that log'
            : !sel.matlab?.length ? 'None of the ticked flights has a Paparazzi SD or GCS log' : '',
          tip: 'The .mat exports of the ticked flights (one per log, as MATLAB ▾) with the files attached to them, their logs and paper records',
          start: () => fetch('/api/matlab-bulk', {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({entries: sel.matlab})})}};
      render(el);
    },
  };
})();
