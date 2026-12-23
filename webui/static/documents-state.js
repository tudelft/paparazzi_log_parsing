const $ = id => document.getElementById(id);
let me = null, data = null, editingId = null;
const admin = () => !!me?.is_admin;

const docsOf = id => data.documents.filter(d => d.group_id === id);
// one request; on failure the error goes into out (an element) and false comes back
async function call(url, method, body, out) {
  const isForm = body instanceof FormData;
  const r = await fetch(url, {method, body: isForm ? body : JSON.stringify(body),
    headers: isForm ? {} : {'Content-Type': 'application/json'}});
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { out.textContent = d.error || r.statusText; return false; }
  return true;
}
async function send(url, method, body, errorBox) {
  const isForm = body instanceof FormData;
  const r = await fetch(url, {method, body: isForm ? body : JSON.stringify(body),
    headers: isForm ? {} : {'Content-Type': 'application/json'}});
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { $(errorBox).textContent = d.error || r.statusText; return false; }
  await load();
  return true;
}
