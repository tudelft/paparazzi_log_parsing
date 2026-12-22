// Manage ▾ → Tags….
// Manage ▾ → Tags… (admins): every tag with its entries, Hidden by default, and ⋯ for rename, merge and delete
let tagList = [], tagActing = null;
async function openTagList() {
  closeMenus();
  tagList = await tagCatalog(true);
  $('tagList').innerHTML = tagList.length ? `<table class="tag-list"><thead><tr><th>Tag</th><th>Entries</th>
      <th title="Left out of the logbook and totals until Flight filters asks for the tag">Hidden by default</th><th></th></tr></thead><tbody>`
    + tagList.map(t => `<tr><td>${tagChips([t.name], t.hidden ? [t.name] : [])}</td><td>${t.entries}</td>
      <td><input type="checkbox" data-hide="${t.id}"${t.hidden ? ' checked' : ''} aria-label="Hide ${esc(t.name)} by default"></td>
      <td style="text-align:right"><button type="button" class="sec" data-act="${t.id}" aria-label="More for ${esc(t.name)}" title="Rename, merge or delete">⋯</button></td></tr>`).join('')
    + '</tbody></table>' : '<p class="mute">No tags yet. Tag entries with Tags… in the selection bar or Edit flight.</p>';
  $('tagListError').textContent = '';
  if (!$('tagListDialog').open) $('tagListDialog').showModal();
}
$('tagList').addEventListener('change', async e => {
  const id = e.target.dataset.hide;
  if (!id) return;
  const r = await fetch('/api/admin/tags/' + id, {method: 'PUT', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({hidden: e.target.checked})});
  if (!r.ok) { $('tagListError').textContent = (await r.json().catch(() => ({}))).error || 'Could not save.'; return; }
  await openTagList();
  loadFlights();
});
$('tagList').addEventListener('click', e => {
  const id = +e.target.closest('[data-act]')?.dataset.act;
  if (!id) return;
  tagActing = tagList.find(t => t.id === id);
  $('tagActTitle').textContent = `Tag “${tagActing.name}”`;
  $('tagActName').value = tagActing.name;
  $('tagActInto').innerHTML = tagList.filter(t => t.id !== id).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
  $('tagActInto').disabled = tagList.length < 2;
  $('tagActError').textContent = '';
  $('tagActDialog').showModal();
});
async function tagAction(what) {
  const t = tagActing;
  if (what === 'merge' && (!$('tagActInto').value || !confirm(`Merge “${t.name}” into “${$('tagActInto').selectedOptions[0].text}”? Its ${t.entries} entries get that tag.`))) return;
  if (what === 'delete' && !confirm(`Delete the tag “${t.name}”? It is removed from its ${t.entries} entries.`)) return;
  const [url, method, body] = what === 'rename' ? ['/api/admin/tags/' + t.id, 'PUT', {name: $('tagActName').value}]
    : what === 'merge' ? [`/api/admin/tags/${t.id}/merge`, 'POST', {into: +$('tagActInto').value}] : ['/api/admin/tags/' + t.id, 'DELETE', null];
  const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
  if (!r.ok) { $('tagActError').textContent = (await r.json().catch(() => ({}))).error || 'Could not save.'; return; }
  $('tagActDialog').close();
  await openTagList();
  loadFlights();
}
