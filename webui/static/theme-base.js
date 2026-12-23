// Small helpers for every page, script and module, and the site's name and logos. First of the theme-*.js files, which
// the server sends as one script, /theme.js (the order is in logbook/pages.py). Load-time code may only use what an
// earlier file defines.

// Text for use in HTML, also inside an attribute; null and undefined give ''.
window.esc = value => {
  const ENTITIES = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  return String(value ?? '').replace(/[&<>"']/g, character => ENTITIES[character]);
};

// Site name, logos and footer text; the server puts the configured values (LOGDB_SITE_*, LOGDB_FOOTER_*) before this
// file.
window.SITE = Object.assign({name: 'Lab portal', logo: null, footer_text: '', footer_logos: []}, window.SITE || {});

// The pages without menu, account and footer: signing in and what comes right after it
window.isSignInPage = () => /^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname);

// Runs the function when the page's HTML is there (at once when it already is)
window.whenParsed = run => {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
};

// Loads a script file; the promise fails when it cannot be loaded
window.loadThemeScript = src => new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = src;
  script.onload = resolve;
  script.onerror = reject;
  document.head.appendChild(script);
});

window.fmtBytes = bytes => {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.ceil(bytes / 1e3)) + ' kB';
};

// A <datalist> option whose value is completed into the input, with an optional hint (username) next to it. Phone
// browsers show only an option's label, never its value, so the label repeats the value: "Name · hint".
window.datalistOption = (value, hint) => {
  const label = hint && hint !== value ? `${value} · ${hint}` : value;
  return `<option value="${esc(value)}" label="${esc(label)}"></option>`;
};

// The JSON answer of a request; on an error status it throws the server's message, with .status and .data (the answer).
window.api = async function (url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const error = new Error(data.error || response.statusText || `HTTP ${response.status}`);
  error.status = response.status;
  error.data = data;
  throw error;
};

// Closes every menu of the page (Manage ▾, ⋯ and the like; .lb-menu: those of the Logbook).
window.closeMenus = function () {
  for (const menu of document.querySelectorAll('.menu-pop, .lb-menu')) menu.hidden = true;
  for (const button of document.querySelectorAll('[aria-haspopup="menu"]')) {
    button.setAttribute('aria-expanded', 'false');
  }
};
