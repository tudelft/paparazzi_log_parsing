// Modules (LOGDB_MODULES, TECHNICAL.md Modules): their page scripts (window.MODULE_SCRIPTS, put before this file by the
// server) load here, before the page's own code, and only register functions at hooks of the page:
// Modules.on('home.attention', fn). The page calls them where it offers the hook: Modules.call (the results),
// Modules.html (the strings joined) or Modules.first. A failing hook is logged and skipped, so a page still works.
window.Modules = (() => {
  const hooks = {};
  const call = (name, ...args) => (hooks[name] || []).map(fn => {
    try { return fn(...args); } catch (e) { console.error(`module hook ${name}:`, e); return undefined; }
  });
  return {
    on(name, fn) { (hooks[name] = hooks[name] || []).push(fn); },
    has: name => !!(hooks[name] || []).length,
    call,
    html: (name, ...args) => call(name, ...args).filter(x => typeof x === 'string').join(''),
    first: (name, ...args) => call(name, ...args).find(x => x !== undefined && x !== null),
    // The joined lists of the hooks
    list: (name, ...args) => call(name, ...args).flat().filter(x => x !== undefined && x !== null),
    // Puts the HTML of the hooks where the page has a <template data-slot="hook">
    fillSlots() {
      for (const slot of document.querySelectorAll('template[data-slot]')) slot.outerHTML = this.html(slot.dataset.slot);
    },
  };
})();

(function () {
  const path = location.pathname;
  for (const s of window.MODULE_SCRIPTS || [])
    if (s.pages.some(p => path === p || path.startsWith(p + '/')) && /^\/modules\/[a-z0-9_]+\/[\w.-]+\.js$/.test(s.src))
      document.write(`<script src="${s.src}"><\/script>`);  // in order, before the page's own scripts
})();
