// Text for use in HTML, also inside an attribute; null and undefined give ''. For every page, script and module.
window.esc = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// Site name, logos and footer text; the server puts the configured values (LOGDB_SITE_*, LOGDB_FOOTER_*) before this file.
window.SITE = Object.assign({name: 'Lab portal', logo: null, footer_text: '', footer_logos: []}, window.SITE || {});

window.fmtBytes = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB'
  : Math.max(1, Math.ceil(n / 1e3)) + ' kB';

// ---- A <datalist> option whose value is completed into the input, with an optional hint (username) next to it. Phone
// browsers show only an option's label, never its value, so the label repeats the value: "Name · hint".
window.datalistOption = (value, hint) => {
  const label = hint && hint !== value ? `${value} · ${hint}` : value;
  return `<option value="${esc(value)}" label="${esc(label)}"></option>`;
};

// ---- helpers the pages share ----

// The JSON answer of a request; on an error status it throws the server's message, with .status and .data (the answer).
window.api = async function (url, options) {
  const r = await fetch(url, options);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error || r.statusText || `HTTP ${r.status}`);
    e.status = r.status; e.data = d;
    throw e;
  }
  return d;
};

// Closes every menu of the page (Manage ▾, ⋯ and the like).
window.closeMenus = function () {
  for (const pop of document.querySelectorAll('.menu-pop')) pop.hidden = true;
  for (const b of document.querySelectorAll('[aria-haspopup="menu"]')) b.setAttribute('aria-expanded', 'false');
};
