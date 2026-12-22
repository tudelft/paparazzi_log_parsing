// The menu of a ZIP download (theme-zip-download.js): logs, logs + attachments and MATLAB + attachments, each with its
// size. The MATLAB exports are prepared on the server first; the menu stays open and shows the progress.
// The menu's element has its state in element.zipState: {key, selection, sizes, label, buttonClass, title, hasLogsOnly,
// matlab: false or {problem, tip, start()}}; start() asks the server for the export and gives the response.
// From theme-base.js: esc(), fmtBytes().
window.ZipMenu = (() => {
  const POLL_MS = 2000;
  const MENU_GAP_PX = 6;
  const matlabJobs = {};  // menu key -> MATLAB export status, kept while the page is open

  const plural = (count, name) => `${count} ${name}${count === 1 ? '' : 's'}`;

  // The selection as URL parameters: logs=1,2&flights=3
  function query(selection) {
    return ['logs', 'flights', 'records']
      .filter(kind => selection[kind]?.length)
      .map(kind => `${kind}=${selection[kind].join(',')}`)
      .join('&');
  }

  // ---- The menu's HTML

  function zipItem(selection, hasAttachments, text, bytes, tip) {
    const href = `/api/downloads/zip?${query(selection)}${hasAttachments ? '&attachments=1' : ''}`;
    return `<a class="ext-item" role="menuitem" href="${href}" download
      title="${tip}">${text} <span class="mute">${fmtBytes(bytes)}</span></a>`;
  }

  function logsItem({selection, sizes, hasLogsOnly}) {
    if (!sizes.logs || !hasLogsOnly) return '';
    const tip = 'The whole logs of the ticked entries';
    return zipItem(selection, false, plural(sizes.logs, 'log'), sizes.log_bytes, tip);
  }

  function attachmentsItem({selection, sizes, hasLogsOnly}) {
    if (!sizes.attachments) return '';
    const tip = 'The original logs and the files attached to them, their flights and paper records '
      + '(videos can be large)';
    const ofSelection = sizes.logs ? plural(sizes.logs, 'log') + ' + ' : '';
    const text = (hasLogsOnly ? ofSelection : 'Original log + ') + plural(sizes.attachments, 'attachment');
    return zipItem(selection, true, text, sizes.log_bytes + sizes.attachment_bytes, tip);
  }

  function matlabProgress(job, sizes) {
    switch (job?.status) {
      case 'queued': return 'waiting';
      case 'running': return `preparing ${Math.round(job.progress * 100)}%`;
      case 'failed': return `<span class="warn">${esc(job.error)}</span>`;
      default: return `${fmtBytes(sizes.attachment_bytes)} + .mat`;
    }
  }

  const isBusy = job => ['queued', 'running'].includes(job?.status);

  function matlabItem({key, selection, sizes, matlab}) {
    if (!matlab) return '';
    const job = matlabJobs[key];
    const text = `MATLAB${sizes.attachments ? ' + ' + plural(sizes.attachments, 'attachment') : ''}`;
    if (matlab.problem) {
      return `<button type="button" class="ext-item" disabled title="${esc(matlab.problem)}">${text}</button>`;
    }
    if (job?.status === 'ready') {
      const href = `/api/matlab-exports/${job.id}/download?${query(selection)}&attachments=1`;
      const size = fmtBytes(job.size_bytes + sizes.attachment_bytes);
      return `<a class="ext-item" role="menuitem" href="${href}" download
          title="${esc(matlab.tip)}">${text} <span class="mute">${size}</span></a>`;
    }
    return `<button type="button" class="ext-item" role="menuitem" data-zip-matlab${isBusy(job) ? ' disabled' : ''}
          title="${esc(matlab.tip)}; prepared on the server first">${text}
          <span class="mute">${matlabProgress(job, sizes)}</span></button>`;
  }

  function render(element) {
    const state = element.zipState;
    const {key, sizes, label, buttonClass, title} = state;
    const oldMenu = element.querySelector('.menu-pop');  // stays open, and where it is
    const isOpen = !!oldMenu && !oldMenu.hidden;
    const style = oldMenu?.getAttribute('style') || '';
    const nothing = '<button type="button" class="ext-item" disabled>Nothing to download</button>';
    element.innerHTML = `<span class="menu-wrap zip-menu" data-key="${esc(key)}"><button type="button"
      class="${buttonClass}" data-zip-menu aria-haspopup="menu" aria-expanded="${isOpen}"
      title="${esc(title)}">${label}</button><div class="menu-pop" role="menu"
      style="${esc(style)}"${isOpen ? '' : ' hidden'}>
      ${logsItem(state)}
      ${attachmentsItem(state)}
      ${matlabItem(state)}
      ${sizes.logs || sizes.attachments ? '' : nothing}</div></span>`;
  }

  // ---- MATLAB + attachments: start the export, then ask until it is ready

  function setJob(key, job) {
    matlabJobs[key] = job;
    for (const wrap of document.querySelectorAll('.zip-menu')) {
      const element = wrap.parentNode;
      if (wrap.dataset.key === key && element.zipState) render(element);
    }
  }

  async function startMatlab(element) {
    const {key, matlab} = element.zipState;
    setJob(key, {status: 'queued', progress: 0});
    const response = await matlab.start();
    const data = await response.json().catch(() => ({}));
    const error = data.error || `Export failed (HTTP ${response.status}).`;
    setJob(key, response.ok ? data : {status: 'failed', error});
    while (isBusy(matlabJobs[key])) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
      await readJob(key);
    }
  }

  async function readJob(key) {
    const response = await fetch(`/api/matlab-exports/${matlabJobs[key].id}`);
    const lost = {status: 'failed', error: 'The export was lost (server restart?); try again.'};
    setJob(key, response.ok ? await response.json() : lost);
  }

  // ---- Opening and closing

  // Closes every menu of the page (also the page's own), except the one in `wrap`
  function closeOthers(wrap) {
    for (const menu of document.querySelectorAll('.menu-pop:not([hidden])')) {
      if (menu.parentNode === wrap) continue;
      menu.hidden = true;
      menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
    }
  }

  // In a table's scroll box, which would cut the menu off: fixed on the screen, above the button when there is no room
  // below it
  function placeOutsideTable(menu, button) {
    const box = button.getBoundingClientRect();
    const top = box.bottom + MENU_GAP_PX;
    Object.assign(menu.style, {position: 'fixed', left: 'auto', right: `${innerWidth - box.right}px`, top: `${top}px`});
    const height = menu.getBoundingClientRect().height;
    const topAbove = box.top - MENU_GAP_PX - height;
    if (top + height > innerHeight && topAbove > 0) menu.style.top = `${topAbove}px`;
  }

  function toggle(wrap, button) {
    closeOthers(wrap);
    const menu = wrap.querySelector('.menu-pop');
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
    if (!menu.hidden && menu.closest('.scroll')) placeOutsideTable(menu, button);
  }

  // stopImmediatePropagation: the page's own menu handler would close or toggle the menu again
  document.addEventListener('click', event => {
    const wrap = event.target.closest('.zip-menu');
    if (!wrap) {
      document.querySelectorAll('.zip-menu .menu-pop').forEach(menu => { menu.hidden = true; });
      return;
    }
    if (event.target.closest('[data-zip-matlab]')) {
      event.stopImmediatePropagation();
      startMatlab(wrap.parentNode);
      return;
    }
    const button = event.target.closest('[data-zip-menu]');
    if (!button) return;  // a link in the menu downloads; the page closes its own menus
    event.stopImmediatePropagation();
    toggle(wrap, button);
  }, true);

  return {plural, query, render};
})();
