// Modules (LOGDB_MODULES, TECHNICAL.md Modules): their page scripts (window.MODULE_SCRIPTS, put before /theme.js by the
// server) load here, before the page's own code, and only register functions at hooks of the page:
// Modules.on('home.attention', run). The page calls them where it offers the hook: Modules.call (the results),
// Modules.html (the strings joined) or Modules.first. A failing hook is logged and skipped, so a page still works.
window.Modules = (() => {
  const hooks = {};  // name -> functions
  const isGiven = value => value !== undefined && value !== null;

  function call(name, ...args) {
    return (hooks[name] || []).map(run => {
      try {
        return run(...args);
      } catch (error) {
        console.error(`module hook ${name}:`, error);
        return undefined;
      }
    });
  }

  return {
    on(name, run) {
      (hooks[name] = hooks[name] || []).push(run);
    },
    has: name => !!(hooks[name] || []).length,
    call,
    html: (name, ...args) => call(name, ...args).filter(value => typeof value === 'string').join(''),
    first: (name, ...args) => call(name, ...args).find(isGiven),
    // The joined lists of the hooks
    list: (name, ...args) => call(name, ...args).flat().filter(isGiven),
    // Puts the HTML of the hooks where the page has a <template data-slot="hook">
    fillSlots() {
      for (const slot of document.querySelectorAll('template[data-slot]')) {
      slot.outerHTML = this.html(slot.dataset.slot);
    }
    },
  };
})();

// document.write: the scripts then run in order, before the page's own scripts
(() => {
  const path = location.pathname;
  const isForThisPage = script => script.pages.some(page => path === page || path.startsWith(page + '/'));
  const isModuleFile = script => /^\/modules\/[a-z0-9_]+\/[\w.-]+\.js$/.test(script.src);
  for (const script of window.MODULE_SCRIPTS || []) {
    if (isForThisPage(script) && isModuleFile(script)) document.write(`<script src="${script.src}"><\/script>`);
  }
})();
