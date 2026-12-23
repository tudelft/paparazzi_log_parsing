const $ = id => document.getElementById(id);
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
// No Edit mode (UI rule, TECHNICAL.md#ui-rule): the overview table is the same for everyone; a row opens the
// aircraft beside it, with "Edit aircraft" (one dialog with the fields the user may change) and ⋯ for rare actions.
// Administrators also have Add aircraft, Manage ▾ and the Unlinked names / Shared names tabs; people with a project
// that takes requests have Request aircraft. The server checks every change as before.
let data = {drones: [], unlinked: [], projects: []};
let me = null;
const isAdmin = () => !!me?.is_admin;
const mayEdit = d => !!d && (isAdmin() || !!d.can_edit);  // project managers and its manager: the details only
const editAircraft = id => EditDialogs.open('aircraft', id, {saved: load, deleted: load});
// a row's ⋯ (administrators): the rare actions of Edit aircraft's ⋯
const moreOfAircraft = (id, button) => EditDialogs.more('aircraft', id, button, {saved: load, deleted: load});

// One small dialog for the Manage ▾ and request actions; OK runs the action and reloads.

async function load() {
  const r = await fetch('/api/drones');
  if (!r.ok) { $('err').textContent = 'Could not load aircraft.'; return; }
  data = await r.json();
  $('newProject').innerHTML = projectOptions(null);
  render();
}
// A change: errors go to out (a field, a dialog) or the page; reload unless asked not to (the caller reloads).
async function send(method, url, body, out = $('err'), reload = true) {
  const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
  out.textContent = r.ok ? '' : (((await r.json().catch(() => ({}))).error) || 'failed');
  if (r.ok && reload) await load();
  return r.ok;
}
