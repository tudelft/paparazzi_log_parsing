(function () {
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.type = 'image/svg+xml';
  icon.href = '/favicon.svg?v=2';  // bump when the icon changes; browsers cache it hard
  document.head.appendChild(icon);

  try {
    if (localStorage.getItem('logdbNight') === '1')
      document.documentElement.classList.add('night');
  } catch (e) {}
  window.toggleNight = function () {
    const root = document.documentElement;
    root.classList.toggle('night');
    try { localStorage.setItem('logdbNight', root.classList.contains('night') ? '1' : '0'); } catch (e) {}
    window.dispatchEvent(new Event('nightchange'));
  };

  const ADMIN_KEY = 'logdbAdmin';
  const TRAINING_KEY = 'logdbTraining';
  const DOCUMENTS_KEY = 'logdbDocuments';
  const SAFETY_KEY = 'logdbSafety';
  const UPLOAD_KEY = 'logdbCanUpload';
  const MODULE_NAV_KEY = 'logdbModuleNav';
  const LOGBOOK_KEY = 'logdbLogbook';  // '0': nothing in this user's logbook yet (no log or paper record in their projects)  // menu entries of optional modules (LOGDB_MODULES), from /api/me
  // There is no Edit mode any more (UI rule): every page offers its changes per item. Forget the old setting.
  try { localStorage.removeItem('logdbEdit'); } catch (e) {}
  // Menu: Home · Logbook · Agenda (module) · Training · Safety (each when enabled) · Directory ▾ (People … Logs, Statistics); Upload logs and the name menu on the right.
  // With nothing in the logbook yet: Home · Projects · …, with Logbook under Directory (above Logs) and no flight filters.
  const DIRECTORY = [['/people', 'People'], ['/aircraft', 'Aircraft'], ['/projects', 'Projects'], ['/locations', 'Locations'],
    ['/documents', 'Documents'],  // only when LOGDB_DOCUMENTS is on (see paintNav)
    null, ['/logs', 'Logs'], ['/stats', 'Statistics'], ['/audit', 'Audit log', 'admin']];  // 'admin': administrators only

  function cachedAdmin() {
    try { return localStorage.getItem(ADMIN_KEY) === '1'; } catch (e) { return false; }
  }
  function setCachedAdmin(on) {
    try { localStorage.setItem(ADMIN_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function cachedTraining() {
    try { return localStorage.getItem(TRAINING_KEY) === '1'; } catch (e) { return false; }
  }
  function setCachedTraining(on) {
    try { localStorage.setItem(TRAINING_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function cachedDocuments() {
    try { return localStorage.getItem(DOCUMENTS_KEY) === '1'; } catch (e) { return false; }
  }
  function cachedLogbook() {  // unknown (not signed in yet): the full menu
    try { return localStorage.getItem(LOGBOOK_KEY) !== '0'; } catch (e) { return true; }
  }
  function cachedSafety() {
    try { return localStorage.getItem(SAFETY_KEY) === '1'; } catch (e) { return false; }
  }
  function cachedModuleNav() {
    try {
      const items = JSON.parse(localStorage.getItem(MODULE_NAV_KEY) || '[]');
      return Array.isArray(items) ? items.filter(i => i && typeof i.href === 'string' && i.href.startsWith('/')) : [];
    } catch (e) { return []; }
  }
  function currentTab() {
    const p = location.pathname;
    for (const item of cachedModuleNav())
      if (p === item.href || p.startsWith(item.href + '/')) return item.href;
    if (p === '/logbook' || p === '/review' || p.startsWith('/flight/') || p.startsWith('/historical/')) return '/';
    if (p === '/home') return '/home';
    if (p === '/training' || p.startsWith('/training/')) return '/training';
    if (p === '/documents') return '/documents';
    if (p === '/safety' || p.startsWith('/safety/')) return '/safety';
    for (const [tab] of DIRECTORY.filter(Boolean))
      if (p === tab || p.startsWith(tab + '/')) return tab;
    if (p === '/' || p === '') return '/';
    return '';
  }

  // A small menu panel under its button: fixed position (so a scrolling header does not clip it), closes on a click
  // elsewhere, Escape or a choice.
  let openMenu = null;
  function closeMenu() {
    if (!openMenu) return;
    openMenu.panel.hidden = true;
    openMenu.button.setAttribute('aria-expanded', 'false');
    openMenu = null;
  }
  function bindMenu(button, panel, alignRight) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = e => {
      e.stopPropagation();
      if (openMenu && openMenu.panel === panel) { closeMenu(); return; }
      closeMenu();
      const r = button.getBoundingClientRect();
      panel.hidden = false;
      panel.style.top = `${r.bottom + 2}px`;
      panel.style.left = alignRight ? `${Math.max(8, r.right - panel.offsetWidth)}px`
        : `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - panel.offsetWidth - 8))}px`;  // kept on screen
      button.setAttribute('aria-expanded', 'true');
      openMenu = {button, panel};
      panel.querySelector('a, button')?.focus();
    };
    panel.addEventListener('click', e => { if (e.target.closest('a, button')) closeMenu(); });
  }
  document.addEventListener('click', e => { if (openMenu && !openMenu.panel.contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openMenu) { const b = openMenu.button; closeMenu(); b.focus(); }
  });
  window.addEventListener('resize', closeMenu);

  function paintNav() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    const here = currentTab();
    const tab = (href, label) => `<a href="${href}"${href === here ? ' class="cur" aria-current="page"' : ''}>${label}</a>`;
    const modules = cachedModuleNav();
    // module entries: tabs after Safety; Directory entries after the built-in reference lists (before Logs)
    const logbook = cachedLogbook();
    const directory = DIRECTORY.filter(item => !item || (item[0] !== '/documents' || cachedDocuments()) && (item[2] !== 'admin' || cachedAdmin())
      && (item[0] !== '/projects' || logbook));
    if (!logbook) directory.splice(directory.indexOf(null) + 1, 0, ['/', 'Logbook']);
    const extra = modules.filter(m => m.place === 'directory').map(m => [esc(m.href), esc(m.label)]);
    directory.splice(directory.indexOf(null), 0, ...extra);
    const inDirectory = directory.some(item => item && item[0] === here);
    // what people use daily first; the reference lists, Documents, Logs and Statistics under Directory. Module tabs
    // follow the tab they name (after), else come after Safety (the agenda: Agenda after Logbook).
    const tabs = [['/home', 'Home'], logbook ? ['/', 'Logbook'] : ['/projects', 'Projects'], ...(cachedTraining() ? [['/training', 'Training']] : []),
      ...(cachedSafety() ? [['/safety', 'Safety']] : [])];
    for (const m of modules.filter(m => m.place === 'main')) {
      const at = m.after ? tabs.findIndex(t => t[0] === m.after) : -1;
      tabs.splice(at < 0 ? tabs.length : at + 1, 0, [esc(m.href), esc(m.label)]);
    }
    nav.innerHTML = tabs.map(([href, label]) => tab(href, label)).join('')
      + `<button type="button" class="nav-drop${inDirectory ? ' cur' : ''}" id="directoryBtn">Directory ▾</button>`;
    let panel = document.getElementById('directoryMenu');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'directoryMenu';
      panel.className = 'menu-panel';
      panel.setAttribute('role', 'menu');
      panel.hidden = true;
      document.body.appendChild(panel);
    }
    panel.innerHTML = directory.map(item => item
      ? `<a href="${item[0]}" role="menuitem"${item[0] === here ? ' class="cur" aria-current="page"' : ''}>${item[1]}</a>` : '<hr>').join('');
    bindMenu(document.getElementById('directoryBtn'), panel, false);
  }

  // The right side of the header: Download logs, Upload logs, Edit and a name menu (My account, Night mode, Times, Sign out). Pages keep
  // their #who element (they set the name); the old Night and Sign out buttons are folded into the menu.
  function paintActions() {
    const night = document.getElementById('nightBtn');
    const who = document.getElementById('who');
    if (!night || document.getElementById('headerActions')) return;
    const right = night.parentElement;
    const actions = document.createElement('span');
    actions.id = 'headerActions';
    actions.className = 'header-actions';
    actions.innerHTML = `<button type="button" id="downloadBtn" title="Download logs by flight number from Python or MATLAB">⬇<span class="upload-label"> Download logs</span></button>
      <button type="button" id="uploadBtn" title="Upload logs, zips or folders, and photos, videos or documents for your flights (or drop them on the page)">⬆<span class="upload-label"> Upload</span></button>
      <button type="button" id="userMenuBtn"></button>`;
    const nameButton = actions.querySelector('#userMenuBtn');
    if (who) { who.style.cssText = ''; who.onclick = null; nameButton.append(who); }
    nameButton.append(' ▾');
    // A page that does not set its #who (e.g. a module's page) still shows the name: filled from /api/me
    const name = who || nameButton.insertBefore(document.createElement('span'), nameButton.firstChild);
    if (!name.textContent.trim()) fetch('/api/me').then(r => r.ok ? r.json() : null).then(d => {
      if (d && d.user && !name.textContent.trim()) name.textContent = (d.user.display_name || d.user.username) + (d.user.is_admin ? ' (admin)' : '');
    }).catch(() => {});
    right.replaceChildren(actions);
    const panel = document.createElement('div');
    panel.id = 'userMenu';
    panel.className = 'menu-panel';
    panel.setAttribute('role', 'menu');
    panel.hidden = true;
    panel.innerHTML = `<a href="/account" role="menuitem">My account</a>
      <button type="button" role="menuitem" id="nightBtn"><span class="when-day">Night mode</span><span class="when-night">Day mode</span></button>
      <div class="times-switch" role="group" aria-label="Times"><span>Times</span><span class="seg">
        <button type="button" role="menuitemradio" data-utc="0" aria-checked="${!Times.utc()}">Local</button><button type="button"
          role="menuitemradio" data-utc="1" aria-checked="${Times.utc()}">UTC</button></span></div>
      <div class="times-zone">Local: ${String(Times.browserZone()).replace(/[&<>"']/g, '')}</div>
      <hr><button type="button" role="menuitem" id="signOutBtn">Sign out</button>`;
    document.body.appendChild(panel);
    panel.querySelector('#nightBtn').onclick = () => window.toggleNight();
    panel.querySelector('#signOutBtn').onclick = () => window.logout();
    panel.querySelectorAll('.times-switch [data-utc]').forEach(b => b.onclick = () => {
      if ((b.dataset.utc === '1') !== Times.utc()) Times.set(b.dataset.utc === '1');
    });
    bindMenu(nameButton, panel, true);
    actions.querySelector('#uploadBtn').onclick = () => window.openUpload();
    actions.querySelector('#downloadBtn').onclick = () => window.openDownload();
    paintUpload();
  }
  // Only users who may add logs (admins, project members with add or full access) see Upload logs.
  function canUpload() {
    try { return localStorage.getItem(UPLOAD_KEY) !== '0'; } catch (e) { return true; }
  }
  function paintUpload() {
    const btn = document.getElementById('uploadBtn');
    if (btn) btn.hidden = !canUpload();
  }

  // The upload dialog lives in /upload.js, loaded the first time it is needed (button or files dropped on a page).
  let uploadScript = null;
  window.openUpload = function (dropEvent) {
    if (!uploadScript) uploadScript = new Promise((ok, fail) => {
      const tag = document.createElement('script');
      tag.src = '/upload.js';
      tag.onload = ok;
      tag.onerror = fail;
      document.head.appendChild(tag);
    });
    return uploadScript.then(() => window.LogUpload.open(dropEvent));
  };
  // The download dialog (Python and MATLAB examples) lives in /download.js, loaded the first time it is opened.
  let downloadScript = null;
  window.openDownload = function () {
    if (!downloadScript) downloadScript = new Promise((ok, fail) => {
      const tag = document.createElement('script');
      tag.src = '/download.js';
      tag.onload = ok;
      tag.onerror = () => { downloadScript = null; fail(); };
      document.head.appendChild(tag);
    });
    return downloadScript.then(() => window.LogDownload.open());
  };

  // Copy to the clipboard, also without the clipboard API (plain http): select the text in a temporary field.
  window.copyText = async function (text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const field = Object.assign(document.createElement('textarea'), {value: text});
      document.body.append(field); field.select();
      const ok = document.execCommand('copy'); field.remove();
      return ok;
    }
  };
  // A small copy button: copyButton('1234', 'flight number 1234'). Its click is handled here, before row handlers
  // (a click on it does not expand a row or follow a link); it shows ✓ for a moment.
  window.copyButton = (text, what) => {
    const value = esc(text), label = esc(what || text);
    return `<button type="button" class="copy-btn" data-copy="${value}" title="Copy ${label}" aria-label="Copy ${label}">⧉</button>`;
  };
  document.addEventListener('click', async e => {
    const btn = e.target.closest?.('[data-copy]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const text = btn.dataset.copy;
    if (!await window.copyText(text)) { prompt('Copy:', text); return; }
    btn.classList.add('copied');
    const old = btn.dataset.copyLabel || btn.textContent;
    btn.dataset.copyLabel = old;
    btn.textContent = btn.classList.contains('copy-text') ? 'Copied' : '✓';
    clearTimeout(btn.copyTimer);
    btn.copyTimer = setTimeout(() => { btn.textContent = old; btn.classList.remove('copied'); delete btn.dataset.copyLabel; }, 1500);
  }, true);

  // Dropping files anywhere on a page opens the upload dialog with them (pages with their own drop zones handle theirs).
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const uploadShown = () => { const b = document.getElementById('uploadBtn'); return b && !b.hidden; };
  document.addEventListener('dragover', e => {
    if (hasFiles(e) && !e.defaultPrevented && uploadShown()) e.preventDefault();
  });
  document.addEventListener('drop', e => {
    if (!hasFiles(e) || e.defaultPrevented || !uploadShown()) return;
    e.preventDefault();
    window.openUpload(e);
  });

  function paintVersion(version) {
    let footer = document.getElementById('webuiVersion');
    if (!footer) {
      footer = document.createElement('footer');
      footer.id = 'webuiVersion';
      document.body.appendChild(footer);
    }
    const link = document.createElement('a');
    const repo = 'https://github.com/tudelft/paparazzi_log_parsing';
    link.href = version?.commit ? `${repo}/commit/${version.commit}` : repo;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const release = version?.tag ? version.tag.replace(/^webui-/, '') : '';
    const ahead = version?.commits_since_tag
      ? ` + ${version.commits_since_tag} commit${version.commits_since_tag === 1 ? '' : 's'}` : '';
    link.textContent = version?.commit
      ? `Web UI · ${release ? release + ahead + ' · ' : ''}${version.commit.slice(0, 8)}${version.modified ? ' (modified)' : ''}`
      : 'GitHub · Web UI version unavailable';
    link.title = version?.commit
      ? `Running revision: ${version.commit}${version.modified ? ' with local tracked changes' : ''}. Recorded at server startup. View on GitHub.`
      : 'The running revision could not be determined. Open the project on GitHub.';
    // The configured logos (LOGDB_FOOTER_LOGOS, day and night versions; theme.css shows one) and text, above the version.
    const brand = document.createElement('div');
    brand.className = 'brand';
    for (const item of SITE.footer_logos || []) {
      const holder = document.createElement(item.href ? 'a' : 'span');
      if (item.href) Object.assign(holder, {href: item.href, target: '_blank', rel: 'noopener noreferrer', title: item.href});
      holder.className = 'logo-' + item.name;
      holder.append(logoImg(item.name, 'day'), logoImg(item.night, 'night'));
      brand.append(holder);
    }
    const credit = document.createElement('div');
    credit.textContent = (SITE.footer_text || SITE.name) + ' · ';
    credit.append(link);
    footer.replaceChildren(...(brand.childElementCount ? [brand] : []), credit);
  }

  // A logo at a whole-pixel width (its CSS height times the file's aspect ratio, rounded): a fractional width blurs the
  // edges of a small logo on a standard-resolution screen.
  function logoImg(name, cls) {
    const img = document.createElement('img');
    img.alt = '';
    if (cls) img.className = cls;
    img.addEventListener('load', () => {
      const height = parseFloat(getComputedStyle(img).height);
      if (height && img.naturalWidth && img.naturalHeight)
        img.style.width = Math.round(height * img.naturalWidth / img.naturalHeight) + 'px';
      snapLogos();
    });
    img.src = `/logos/${encodeURIComponent(name)}.svg`;
    return img;
  }

  // Centring can still put the footer logos half a pixel off; shift them onto the screen's pixel grid.
  function snapLogos() {
    const brand = document.querySelector('#webuiVersion .brand');
    if (!brand) return;
    brand.style.transform = '';
    const dpr = window.devicePixelRatio || 1;
    const left = brand.firstElementChild ? brand.firstElementChild.getBoundingClientRect().left * dpr : 0;
    const shift = (Math.round(left) - left) / dpr;
    if (Math.abs(shift) > 0.01) brand.style.transform = `translateX(${shift}px)`;
  }
  window.addEventListener('resize', snapLogos);

  // While an administrator views the site as someone else (LOGDB_VIEW_AS): a band above the header on every page.
  function paintViewAs(by, user) {
    document.getElementById('viewAsBar')?.remove();
    if (!by || !user) return;
    const bar = document.createElement('div');
    bar.id = 'viewAsBar';
    bar.setAttribute('role', 'status');
    const who = document.createElement('span');
    who.innerHTML = 'Viewing as <b></b>: you see and change everything as this person.';
    who.querySelector('b').textContent = user.display_name;
    who.title = `Signed in as ${by.display_name}. Passwords, API keys and script sign-ins stay blocked.`;
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = 'Stop viewing as';
    stop.onclick = async () => {
      stop.disabled = true;
      await fetch('/api/view-as/stop', {method: 'POST'});
      location.href = `/people/${user.id}`;
    };
    bar.append(who, stop);
    document.body.prepend(bar);
  }

  // The site logo (LOGDB_SITE_LOGO), else its name, at the left of the header; it leads to the Home page. The page's own
  // <h1> stays for screen readers and for pages that change it. The sign-in pages show the logo in their card and add
  // the site name to the tab title.
  function paintBrand() {
    const header = document.querySelector('body > header');
    const h1 = header && header.querySelector('h1');
    if (h1 && !header.querySelector('.site-brand')) {
      const a = document.createElement('a');
      a.className = 'site-brand';
      a.href = '/home';
      a.title = `${SITE.name} · Home`;
      if (SITE.logo) {
        const img = logoImg(SITE.logo.night);  // the header is dark in day and night mode
        img.alt = SITE.name;
        a.append(img);
      } else a.append(Object.assign(document.createElement('span'), {textContent: SITE.name}));
      h1.classList.add('sr-only');
      h1.before(a);
    }
    const heading = document.querySelector('[data-site-heading]');
    if (heading) {
      if (SITE.logo) {
        heading.replaceChildren(logoImg(SITE.logo.name, 'day'), logoImg(SITE.logo.night, 'night'));
        heading.classList.add('site-logo');
        heading.setAttribute('aria-label', SITE.name);
      } else heading.textContent = SITE.name;
    }
    document.querySelectorAll('[data-site-name]').forEach(el => { el.textContent = SITE.name; });
    if (/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname) && !document.title.endsWith(SITE.name))
      document.title += ' - ' + SITE.name;
  }

  window.logout = async function () {
    try { [ADMIN_KEY, TRAINING_KEY, UPLOAD_KEY, MODULE_NAV_KEY, LOGBOOK_KEY].forEach(k => localStorage.removeItem(k)); } catch (e) {}
    await fetch('/logout', {method: 'POST'});
    location.href = '/login';
  };

  let admin = cachedAdmin();
  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  ready(() => {
    paintBrand();
    paintNav();
    if (!/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) {
      paintActions();
      paintVersion(null);
    }
  });

  // Your flights without a pre-flight inspection: asked when you open the site (preflight.js visit)
  function askPreflight(uid) {
    if (window.Preflight) { window.Preflight.visit(uid).catch(() => {}); return; }
    const tag = document.createElement('script');
    tag.src = '/preflight.js';
    tag.onload = () => window.Preflight.visit(uid).catch(() => {});
    document.head.appendChild(tag);
  }

  if (!/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) {
    fetch('/api/me').then(async r => {
      if (r.status === 401) {
        try { [ADMIN_KEY, TRAINING_KEY, DOCUMENTS_KEY, SAFETY_KEY, MODULE_NAV_KEY, LOGBOOK_KEY].forEach(k => localStorage.removeItem(k)); } catch (e) {}
        return;
      }
      if (!r.ok) throw new Error(`Could not load account and Web UI version (${r.status})`);
      const d = await r.json();
      ready(() => paintVersion(d.webui_version));
      ready(() => paintViewAs(d.viewing_as_by, d.user));
      if (!d.viewing_as_by && d.logbook !== false && !new URLSearchParams(location.search).has('preflight'))
        ready(() => setTimeout(() => askPreflight(d.user?.id), 1500));  // after the page's own dialogs (e.g. an email link)
      admin = !!(d.user && d.user.is_admin);
      setCachedAdmin(admin);
      setCachedTraining(!!d.training);
      try { localStorage.setItem(DOCUMENTS_KEY, d.documents ? '1' : '0'); } catch (e) {}
      try { localStorage.setItem(SAFETY_KEY, d.safety ? '1' : '0'); } catch (e) {}
      try { localStorage.setItem(MODULE_NAV_KEY, JSON.stringify(d.module_nav || [])); } catch (e) {}
      try { localStorage.setItem(UPLOAD_KEY, d.can_upload === false ? '0' : '1'); } catch (e) {}
      try { localStorage.setItem(LOGBOOK_KEY, d.logbook === false ? '0' : '1'); } catch (e) {}
      ready(() => window.showFlightFilters?.());
      paintUpload();
      paintNav();
    }).catch(error => { console.warn('Could not load account and Web UI version:', error); });
  }
})();
