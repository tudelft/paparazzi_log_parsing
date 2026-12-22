// Unlinked crew names: tick them, then Link to person… or Add as external… in the selection bar.
const unlinkedTicks = new Set();
function tickUnlinked(key, on) { on ? unlinkedTicks.add(key) : unlinkedTicks.delete(key); paintUnlinkedBar(); }
function paintUnlinkedBar() {
  $('unlinkedBar').hidden = !unlinkedTicks.size;
  $('unlinkedSelCount').textContent = `${unlinkedTicks.size} selected`;
}
const tickedNames = () => [...unlinkedTicks].map(k => people.unlinked[+k]).filter(Boolean);
function openLinkPerson() {
  const names = tickedNames();
  const options = [...people.users].sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username))
    .map(u => `<option value="${u.id}">${esc(u.display_name || u.username)} (${esc(u.username)})${u.is_external ? ' · External' : ''}</option>`).join('');
  actDialog('Link to person', `<p style="margin:0">${names.map(e => esc(e.name)).join(', ')} ${names.length === 1 ? 'becomes an alias' : 'become aliases'} of:</p>
    <label class="field">Person<select name="user"><option value="">Choose a person</option>${options}</select></label>`, 'Link', async out => {
    const uid = +$('actBody').querySelector('[name=user]').value;
    if (!uid) { out.textContent = 'Choose a person.'; return false; }
    for (const e of names) if (!await call('POST', '/api/admin/aliases', {user_id: uid, alias: e.name}, out)) return finishTicks(false);
    return finishTicks(true);
  });
}
function openAddExternal() {
  const names = tickedNames();
  actDialog('Add as external', `<p style="margin:0">${names.map(e => esc(e.name)).join(', ')}: crew of another operator. Their flights are linked; they cannot sign in or join projects.</p>
    <label class="field">Flies for<select name="operator">${operatorOptions(null)}</select></label>`, 'Add as external', async out => {
    const value = $('actBody').querySelector('[name=operator]').value;
    for (const e of names)
      if (!await call('POST', '/api/admin/people/external', {name: e.name, operator_id: value ? +value : null}, out)) return finishTicks(false);
    return finishTicks(true);
  });
  const select = $('actBody').querySelector('[name=operator]');
  select.onchange = () => pickNewOperator(select, people.operators, () => { select.innerHTML = operatorOptions(null); });
}
async function finishTicks(ok) { if (ok) unlinkedTicks.clear(); await load(); return ok; }
// The operator a person flies for (#63): their flights default to it.
const operatorOptions = selected => '<option value="">Our own operator</option>' + (people.operators || []).map(o =>
  `<option value="${o.id}"${o.id === selected ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('') + NEW_OPERATOR_OPTION;
const operatorLabelById = id => { const o = (people.operators || []).find(x => x.id === id); return o ? operatorLabel(o) : 'Our own operator'; };
