// The ⋯ menu next to the downloads: Add to technical log (of the aircraft), Re-parse (for who may change this
// flight) and Delete (for who may delete the log), per recording. From theme.js: actDialog(), esc().
// From flight-*.js: D, me, LOG_TYPE_NAMES, FlightChanges, FlightTechnicalLog, LogInfo.
window.MoreMenu = (() => {
  const POLL_MS = 2000;
  const MAX_POLLS = 300;  // 10 minutes
  const MARGIN = 8;  // px from the left edge of the page
  const GAP = 6;  // px under the button
  const menu = $('moreMenu');
  const button = $('moreBtn');

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  // ---- The items

  const ADD_ENTRY = `<button type="button" class="ext-item" role="menuitem" data-more="technical-log">Add to technical
    log…</button>`;

  function itemHtml(action, label, source, className) {
    return `<button type="button" class="${className}" role="menuitem" data-more="${action}" `
      + `data-log="${source.log_id}" title="${esc(source.log_name)}">${label}</button>`;
  }

  function keptItemHtml(label, keptUntil) {
    const reason = `Kept until ${esc(keptUntil)}. Flight records are kept for the retention period (EU 2019/947: `
      + '3 years); an administrator can hide its flights in the Logbook, or delete it with a reason';
    return `<button type="button" class="ext-item" role="menuitem" disabled title="${reason}">${label}</button>`;
  }

  function deleteItemHtml(what, source) {
    const info = LogInfo.of(source.log_id);
    if (!info?.can_delete) return '';
    const label = `Delete${what}…`;
    if (info.kept_until && !me?.is_admin) return keptItemHtml(label, info.kept_until);
    return itemHtml('delete', label, source, 'ext-item danger-item');
  }

  function render() {
    const byLog = new Map();
    for (const source of D.entry.sources || []) {
      if (!byLog.has(source.log_id)) byLog.set(source.log_id, source);
    }
    const canReparse = me?.is_admin || D.entry.can_edit_project;
    menu.innerHTML = (FlightTechnicalLog.canAdd() ? ADD_ENTRY : '') + [...byLog.values()].map(source => {
      const what = byLog.size > 1 ? ' ' + esc(LOG_TYPE_NAMES[source.log_type] || source.log_type) : ' log';
      const reparse = canReparse ? itemHtml('reparse', `Re-parse${what}…`, source, 'ext-item') : '';
      return reparse + deleteItemHtml(what, source);
    }).join('');
    $('moreWrap').hidden = !menu.innerHTML;
  }

  // ---- Opening and closing

  function close() {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }

  // Under the button, right-aligned with it (the tab row scrolls sideways, so the menu is outside it)
  function open() {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const {bottom, right} = button.getBoundingClientRect();
    menu.style.top = `${bottom + scrollY + GAP}px`;
    menu.style.left = `${Math.max(MARGIN, right + scrollX - menu.offsetWidth)}px`;
    menu.querySelector('button')?.focus();
  }

  // ---- Re-parse

  function openReparse(logId, name) {
    const text = `<p style="margin:0">Parse <b>${name}</b> again with the current parser. Its flights keep their numbers
      when their takeoff stays within a minute; changes made here stay. The page reloads when it is done.</p>`;
    actDialog('Re-parse log', text, 'Re-parse', errorBox => reparse(logId, errorBox));
  }

  async function reparse(logId, errorBox) {
    const url = `/api/logs/${logId}/reparse`;
    if (!await FlightChanges.send(url, 'POST', null, errorBox, 'Could not queue the log')) return;
    errorBox.textContent = 'Queued; waiting for the parser…';
    for (let i = 0; i < MAX_POLLS; i++) {
      await pause(POLL_MS);
      const info = await LogInfo.request(logId);
      if (info?.status === 'done' || info?.status === 'error') {
        location.reload();
        return;
      }
    }
    errorBox.textContent = 'Still parsing; reload the page later.';
  }

  // ---- Delete

  // Within the retention period only administrators can delete, with a reason
  function reasonHtml(keptUntil) {
    return `<p>Its flights are kept until <b>${esc(keptUntil)}</b> (retention period). Hiding them in the Logbook keeps
        the record; to delete it anyway, give the reason. It is kept with a copy of the log's details.</p>
      <label class="field">Reason
        <textarea id="deleteReason" class="comment" rows="2" maxlength="1000" required minlength="5"></textarea>
      </label>`;
  }

  function openDelete(logId, name) {
    const keptUntil = LogInfo.of(logId)?.kept_until;
    const text = `<p style="margin:0">Delete <b>${name}</b>, its files and the flights parsed from it? This cannot be
      undone.</p>${keptUntil ? reasonHtml(keptUntil) : ''}`;
    actDialog('Delete log', text, 'Delete', async errorBox => {
      const body = keptUntil ? {reason: $('deleteReason').value.trim()} : null;
      const isDeleted = await FlightChanges.send(`/api/logs/${logId}`, 'DELETE', body, errorBox,
        'Could not delete the log');
      if (isDeleted) location.href = '/';
    });
  }

  // ---- Events

  button.onclick = event => {
    event.stopPropagation();
    if (menu.hidden) open();
    else close();
  };
  menu.onclick = event => {
    const item = event.target.closest('[data-more]');
    if (!item) return;
    close();
    if (item.dataset.more === 'technical-log') {
      FlightTechnicalLog.add();
      return;
    }
    const logId = Number(item.dataset.log);
    const source = D.entry.sources.find(candidate => candidate.log_id === logId);
    const name = esc(source?.log_name || 'this log');
    if (item.dataset.more === 'reparse') openReparse(logId, name);
    else openDelete(logId, name);
  };
  document.addEventListener('click', event => {
    if (!event.target.closest('#moreWrap, #moreMenu')) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden) return;
    close();
    button.focus();
  });
  addEventListener('resize', close);

  return {render};
})();
