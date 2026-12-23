// The header of the page.
function renderHead() {
  const k = KINDS[KIND], it = D.item;
  document.title = `${it.name} · ${k.label}`;
  $('title').textContent = k.label;
  $('name').textContent = it.name;
  $('crumb').textContent = k.listLabel;
  $('crumb').href = k.list;
  const chips = [];
  if (KIND === 'people') {
    if (it.is_admin) chips.push('Admin');
    if (!it.is_active) chips.push('Deactivated');
    // how the person signs in (sign_in_label in app.py), not how the account was made; a deactivated one cannot
    else if (it.sign_in) chips.push(it.sign_in === 'Not active yet' || it.sign_in === 'No sign-in yet' ? {t: it.sign_in, cls: 'pending'} : it.sign_in);
  } else if (KIND === 'aircraft') {
    if (it.unique_id) chips.push(it.unique_id);
    if (it.status) chips.push(it.status);
  } else if (KIND === 'projects') {
    if (it.role) chips.push(D.all ? 'Admin' : ACCESS[it.role] || it.role);
    if (it.archived) chips.push('Archived');
  } else if (KIND === 'locations') {
    chips.push(it.indoor ? 'Indoor' : 'Outdoor');
  }
  $('chips').innerHTML = chips.map(c => {
    const t = typeof c === 'string' ? c : c.t;
    const cls = typeof c === 'string' ? '' : (c.cls ? ' ' + c.cls : '');
    return `<span class="chip${cls}">${esc(t)}</span>`;
  }).join(' ');
  $('itemDescription').textContent = it.description || '';
  $('itemDescription').hidden = !it.description;
  $('scope').textContent = D.all ? '' : 'Only flights and log files you have access to are counted.';
  $('viewAsBtn').hidden = !(KIND === 'people' && it.can_view_as);
  // Edit <item> for who may change it: its Edit dialog here (edit-dialogs.js); Save reloads the item, Delete goes to
  // the list. People: each admin tab has its own Edit button instead (personAdminTabs).
  const admin = !!D.all, edit = {people: false, projects: (admin || it.role === 'manager') && 'project',
    aircraft: (admin || it.can_edit) && 'aircraft', locations: admin && 'location'}[KIND];
  $('editItemBtn').hidden = !edit;
  if (edit) {
    $('editItemBtn').textContent = `Edit ${edit}`;
    $('editItemBtn').onclick = () => EditDialogs.open(edit, ITEM_ID, {saved: loadItem, deleted: () => location.replace(KINDS[KIND].list)});
  }
  $('mapTitle').textContent = KIND === 'locations' ? 'Area and takeoff points' : 'Takeoff locations';
  renderInfo();
}

$('viewAsBtn').onclick = async () => {
  $('viewAsBtn').disabled = true;
  const r = await fetch(`/api/view-as/${ITEM_ID}`, {method: 'POST'});
  if (r.ok) { location.href = '/'; return; }
  $('viewAsBtn').disabled = false;
  $('err').textContent = (await r.json().catch(() => ({}))).error || `Could not view as this person (${r.status}).`;
};
