const $ = id => document.getElementById(id);
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
let people = {users: [], unlinked: []};
let me = null, mailOn = false, profileOn = false, profileOptions = null, profileList = [];
let qualificationTypes = [], pendingQualifications = [];
async function adminApi(url, options) {
  const r = await fetch(url, options);
  const data = await r.json().catch(() => { throw new Error(`Invalid server response (${r.status}). Reload before retrying.`); });
  if (!r.ok) throw new Error(data.error || 'Request failed');
  return data;
}
// One small dialog for the ⋯ actions and the selection bar; OK runs the action (true closes it).
// A change through the API: the error goes to out; true when it worked (the caller reloads).
async function call(method, url, body, out) {
  try {
    await adminApi(url, {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    out.textContent = '';
    return true;
  } catch (error) { out.textContent = error.message; return false; }
}
