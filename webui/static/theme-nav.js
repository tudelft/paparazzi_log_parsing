// The menu in the header (#nav): Home · Logbook · Agenda (module) · Training · Safety (each when enabled) ·
// Directory ▾. With nothing in the user's logbook yet: Home · Projects · …, with Logbook under Directory (above Logs)
// and no flight filters.
// From theme-base.js: esc(). From theme-remembered.js: Remembered. From theme-menu.js: HeaderMenu.
window.SiteNav = (() => {
  // There is no Edit mode any more (UI rule): every page offers its changes per item. Forget the old setting.
  try {
    localStorage.removeItem('logdbEdit');
  } catch (error) {}

  const LINE = null;
  const LOGBOOK = {href: '/', label: 'Logbook'};
  const PROJECTS = {href: '/projects', label: 'Projects'};
  // The lists above the line, overviews and administration below it; isShown: not always there
  const DIRECTORY = [
    {href: '/people', label: 'People'},
    {href: '/aircraft', label: 'Aircraft'},
    {...PROJECTS, isShown: () => Remembered.hasLogbook()},  // else a tab
    {href: '/locations', label: 'Locations'},
    {href: '/documents', label: 'Documents', isShown: () => Remembered.hasDocuments()},
    {...LOGBOOK, isShown: () => !Remembered.hasLogbook()},  // else a tab
    {href: '/logs', label: 'Logs'},
    LINE,
    {href: '/stats', label: 'Statistics'},
    {href: '/audit', label: 'Audit log', isShown: () => Remembered.isAdmin()},
  ];

  const isUnder = (path, href) => path === href || path.startsWith(href + '/');

  // The menu entry of the page that is open; '' when it has none
  function currentHref() {
    const path = location.pathname;
    const ofModule = Remembered.moduleNav().find(item => isUnder(path, item.href));
    if (ofModule) return ofModule.href;
    if (['/', '', '/logbook', '/review'].includes(path) || /^\/(flight|historical)\//.test(path)) return '/';
    if (path === '/home') return '/home';
    const others = ['/training', '/safety', ...DIRECTORY.filter(Boolean).map(item => item.href)];
    return others.find(href => href !== '/' && isUnder(path, href)) || '';
  }

  // Module entries with this place in the menu: {href, label, after}, ready for use in HTML
  function moduleItems(place) {
    return Remembered.moduleNav()
      .filter(item => item.place === place)
      .map(item => ({href: esc(item.href), label: esc(item.label), after: item.after}));
  }

  // What people use daily. Module tabs follow the tab they name (after: the agenda after Logbook), else come last.
  function tabItems() {
    const tabs = [{href: '/home', label: 'Home'}, Remembered.hasLogbook() ? LOGBOOK : PROJECTS];
    if (Remembered.hasTraining()) tabs.push({href: '/training', label: 'Training'});
    if (Remembered.hasSafety()) tabs.push({href: '/safety', label: 'Safety'});
    for (const item of moduleItems('main')) {
      const before = item.after ? tabs.findIndex(tab => tab.href === item.after) : -1;
      tabs.splice(before < 0 ? tabs.length : before + 1, 0, item);
    }
    return tabs;
  }

  // Module entries (servers, GitHub) follow Statistics; no line when Statistics is the only entry below it
  function directoryItems() {
    const items = DIRECTORY.filter(item => !item?.isShown || item.isShown());
    const statistics = items.findIndex(item => item?.href === '/stats');
    items.splice(statistics + 1, 0, ...moduleItems('directory'));
    const isStatisticsLast = statistics === items.length - 1;
    return isStatisticsLast ? items.filter(item => item !== LINE) : items;
  }

  function linkHtml({href, label}, isCurrent, attrs = '') {
    return `<a href="${href}"${attrs}${isCurrent ? ' class="cur" aria-current="page"' : ''}>${label}</a>`;
  }

  function paint() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    const current = currentHref();
    const directory = directoryItems();
    const isInDirectory = directory.some(item => item && item.href === current);
    nav.innerHTML = tabItems().map(item => linkHtml(item, item.href === current)).join('')
      + `<button type="button" class="nav-drop${isInDirectory ? ' cur' : ''}" id="directoryBtn">Directory ▾</button>`;
    const panel = document.getElementById('directoryMenu') || HeaderMenu.createPanel('directoryMenu');
    panel.innerHTML = directory
      .map(item => item ? linkHtml(item, item.href === current, ' role="menuitem"') : '<hr>')
      .join('');
    HeaderMenu.bind(document.getElementById('directoryBtn'), panel);
  }

  return {paint};
})();
