// The right side of the header: Download logs, Upload and the name menu (My account, Night mode, Times, Sign out); and
// files dropped on a page, which open the upload dialog.
// Pages keep their #who element (they set the name) and #nightBtn; both move into the name menu.
// From theme-base.js: loadThemeScript(). From theme-remembered.js: Remembered. From theme-times.js: Times.
// From theme-night.js: toggleNight(). From theme-menu.js: HeaderMenu. From theme-start.js, when clicked: logout().
window.HeaderActions = (() => {
  // ---- The dialogs, in files of their own that load the first time they are needed

  const loading = new Map();  // promises, by script

  function loadOnce(src) {
    if (!loading.has(src)) {
      loading.set(src, loadThemeScript(src).catch(error => {
        loading.delete(src);  // tried again at the next click
        throw error;
      }));
    }
    return loading.get(src);
  }

  const waitingDrops = [];  // files dropped while /upload.js loads, or before a load that failed

  // drop: of takeDrop(), the files dropped on the page
  window.openUpload = function (drop) {
    if (drop) waitingDrops.push(drop);
    return loadOnce('/upload.js').then(() => window.LogUpload.open(waitingDrops.splice(0)));
  };

  // Python and MATLAB examples
  window.openDownload = function () {
    return loadOnce('/download.js').then(() => window.LogDownload.open());
  };

  // ---- Buttons and name menu

  const DOWNLOAD_HELP = 'Download logs by flight number from Python or MATLAB';
  const UPLOAD_HELP = 'Upload logs, zips or folders, and photos, videos or documents for your flights '
    + '(or drop them on the page)';
  const ACTIONS = `
    <button type="button" id="downloadBtn" title="${DOWNLOAD_HELP}">⬇<span
      class="upload-label"> Download logs</span></button>
    <button type="button" id="uploadBtn" title="${UPLOAD_HELP}">⬆<span class="upload-label"> Upload</span></button>
    <button type="button" id="userMenuBtn"></button>`;

  function userMenuHtml() {
    const zone = String(Times.browserZone()).replace(/[&<>"']/g, '');
    return `<a href="/account" role="menuitem">My account</a>
      <button type="button" role="menuitem" id="nightBtn"><span class="when-day">Night mode</span><span
        class="when-night">Day mode</span></button>
      <div class="times-switch" role="group" aria-label="Times"><span>Times</span><span class="seg">
        <button type="button" role="menuitemradio" data-utc="0" aria-checked="${!Times.utc()}">Local</button><button
          type="button" role="menuitemradio" data-utc="1" aria-checked="${Times.utc()}">UTC</button></span></div>
      <div class="times-zone">Local: ${zone}</div>
      <hr><button type="button" role="menuitem" id="signOutBtn">Sign out</button>`;
  }

  // The name of a page that does not set it itself (e.g. a module's page)
  async function fillName(element) {
    try {
      const response = await fetch('/api/me');
      const user = response.ok && (await response.json())?.user;
      if (!user || element.textContent.trim()) return;
      element.textContent = (user.display_name || user.username) + (user.is_admin ? ' (admin)' : '');
    } catch (error) {}
  }

  // The page's #who (else an element of our own) and ▾
  function fillNameButton(button, who) {
    const name = who || document.createElement('span');
    if (who) {
      who.style.cssText = '';
      who.onclick = null;
    }
    button.append(name, ' ▾');
    if (!name.textContent.trim()) fillName(name);
  }

  function bindUserMenu(panel) {
    panel.querySelector('#nightBtn').onclick = () => window.toggleNight();
    panel.querySelector('#signOutBtn').onclick = () => window.logout();
    for (const button of panel.querySelectorAll('.times-switch [data-utc]')) {
      const isUtc = button.dataset.utc === '1';
      button.onclick = () => {
        if (isUtc !== Times.utc()) Times.set(isUtc);
      };
    }
  }

  function paint() {
    const oldNightButton = document.getElementById('nightBtn');
    if (!oldNightButton || document.getElementById('headerActions')) return;
    const actions = document.createElement('span');
    actions.id = 'headerActions';
    actions.className = 'header-actions';
    actions.innerHTML = ACTIONS;
    const nameButton = actions.querySelector('#userMenuBtn');
    fillNameButton(nameButton, document.getElementById('who'));
    oldNightButton.parentElement.replaceChildren(actions);

    const panel = HeaderMenu.createPanel('userMenu');
    panel.innerHTML = userMenuHtml();
    bindUserMenu(panel);
    HeaderMenu.bind(nameButton, panel, {alignRight: true});
    actions.querySelector('#uploadBtn').onclick = () => window.openUpload();
    actions.querySelector('#downloadBtn').onclick = () => window.openDownload();
    paintUpload();
  }

  // Only for users who may add logs: admins, project members with add or full access
  function paintUpload() {
    const button = document.getElementById('uploadBtn');
    if (button) button.hidden = !Remembered.canUpload();
  }

  // ---- Files dropped anywhere on a page (pages with their own drop zones handle theirs)

  function isForUpload(event) {
    const hasFiles = [...(event.dataTransfer?.types || [])].includes('Files');
    const button = document.getElementById('uploadBtn');
    return hasFiles && !event.defaultPrevented && button && !button.hidden;
  }

  // What was dropped: {entries, files}. Called before anything that waits: the browser empties dataTransfer after the
  // event. Also for drops on the upload dialog (upload-dialog.js)
  function takeDrop({dataTransfer}) {
    const entries = [...(dataTransfer?.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    return {entries, files: entries.length ? [] : [...(dataTransfer?.files || [])]};
  }

  document.addEventListener('dragover', event => {
    if (isForUpload(event)) event.preventDefault();
  });
  document.addEventListener('drop', event => {
    if (!isForUpload(event)) return;
    event.preventDefault();
    window.openUpload(takeDrop(event)).catch(() => {
      alert('Upload could not be opened: no connection. Your files are kept: press Upload to try again.');
    });
  });

  return {paint, paintUpload, takeDrop};
})();
