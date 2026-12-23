// What the Projects page knows and the requests its parts share.
const $ = id => document.getElementById(id);
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
let projects = [], users = [], me = null, operators = [], authorisations = [], countries = [], qualificationTypes = [], categoryRules = {};
const isAdmin = () => !!me?.is_admin;
// Project access, each level including the ones before it (role names as stored).
const ACCESS = [['view', 'See'], ['add', 'See, upload'], ['edit', 'See, upload, edit'], ['full', 'See, upload, edit, delete'],
  ['manager', 'Manager']];
const ACCESS_HELP = 'Edit: change comments, crew and other details of the flights, logs and paper records of this project. Delete: also delete them. Manager: also manages the members and decides on aircraft requests of this project, and edits the details of its aircraft (only administrators appoint managers).';
const accessLabel = role => (ACCESS.find(a => a[0] === role) || [, role])[1];

async function read(url) {
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Could not load (${r.status}).`);
  return data;
}
// A change through the API: the error goes to out (or the page); true when it worked.
async function call(method, url, body, out) {
  try {
    const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status}).`);
    if (out) out.textContent = '';
    return true;
  } catch (error) { (out || $('err')).textContent = error.message; return false; }
}
