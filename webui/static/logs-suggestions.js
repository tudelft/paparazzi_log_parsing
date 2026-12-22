// Dates suggested for logs without a usable date (matching GCS log, date in the file/folder name, or neighbours).
async function countDateSuggestions() {
  const r = await fetch('/api/admin/date-suggestions');
  if (!r.ok) return;
  const n = (await r.json()).suggestions.length;
  $('acceptDateSuggestions').hidden = !n;  // in Manage ▾
  $('acceptDateSuggestions').textContent = `Review date suggestions (${n})`;
}
async function acceptDateSuggestions() {
  const r = await fetch('/api/admin/date-suggestions');
  const list = r.ok ? (await r.json()).suggestions : [];
  if (!list.length) return;
  const folders = {};
  for (const s of list) {
    const path = (s.log_name || '').replace(/\\/g, '/');
    const cut = path.lastIndexOf('/');
    (folders[cut < 0 ? '' : path.slice(0, cut)] ||= []).push({...s, file: path.slice(cut + 1)});
  }
  $('suggestList').innerHTML = Object.keys(folders).sort().map(f => `<h3 title="${esc(f || '(top level)')}">${esc(f || '(top level)')}</h3>`
    + folders[f].map(s => `<label title="${esc(s.log_name)}: ${esc(s.reason)}"><input type="checkbox" data-log="${s.log_id}" checked onchange="suggestCount()">`
      + `<span>${esc(s.file)}</span><strong>${esc(s.date)}</strong><span class="mute">${esc(s.reason)}</span></label>`).join('')).join('');
  $('suggestTitle').textContent = `Date suggestions (${list.length})`;
  $('suggestAll').checked = true;
  $('suggestError').textContent = '';
  suggestCount();
  $('suggestDialog').showModal();
}
function suggestCount() {
  const n = document.querySelectorAll('#suggestList input[data-log]:checked').length;
  $('suggestAccept').textContent = `Use ${n} selected date${n === 1 ? '' : 's'}`;
  $('suggestAccept').disabled = !n;
}
async function acceptChosenSuggestions() {
  const ids = [...document.querySelectorAll('#suggestList input[data-log]:checked')].map(c => +c.dataset.log);
  const done = await fetch('/api/admin/date-suggestions', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({log_ids: ids})});
  const result = await done.json().catch(() => ({}));
  if (!done.ok) { $('suggestError').textContent = result.error || 'Could not use the suggestions'; return; }
  $('suggestDialog').close();
  countDateSuggestions();
  refresh();
}
