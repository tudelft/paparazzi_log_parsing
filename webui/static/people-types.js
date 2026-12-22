// The Qualification types tab (administrators): a list with what each type asks for. Clicking a type opens it, the
// handle reorders (people-type-order.js).
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From people-type-order.js: PeopleTypeOrder.
// From the theme: esc, typeGroups.
window.PeopleTypes = (() => {
  const state = PeopleState;
  // What a type asks for, with its chip in the list
  const FLAG_LABELS = {
    requires_evidence: 'Evidence',
    requires_start: 'Valid from',
    requires_expiry: 'Valid until',
    requires_number: 'Number',
    internal: 'Internal',
  };
  const SWITCHES = [...Object.keys(FLAG_LABELS), 'active'];
  const NEW_TYPE = {
    name: '', description: '', requires_evidence: 1, requires_start: 1, requires_expiry: 1, requires_number: 0,
    internal: 0, active: 1,
  };
  let editedId = null;  // the type in the dialog; null: a new one

  // {requires_evidence: true, ...} by valueOf(name)
  const switchValues = valueOf => Object.fromEntries(SWITCHES.map(name => [name, valueOf(name)]));

  // ---- The list. Inactive types are left out unless Show inactive (?inactive=1); they stay in the list, hidden, so a
  // drag keeps their place in the saved order.

  const isInactiveShown = () => $('typeInactive').checked;
  const isShown = type => type.active || isInactiveShown();

  function rowHtml(type) {
    const classes = type.active ? 'type-row' : 'type-row off';
    const chips = Object.entries(FLAG_LABELS)
      .filter(([flag]) => type[flag])
      .map(([, label]) => `<span class="chip">${label}</span>`);
    const inactiveChip = type.active ? '' : ' <span class="chip warn">inactive</span>';
    const description = esc(type.description || '');
    return `<div class="${classes}" data-type-row data-id="${type.id}"${isShown(type) ? '' : ' hidden'}>
      <button type="button" class="drag-handle" aria-label="Drag to reorder">↕</button>
      <div class="type-body" onclick="PeopleTypes.edit(${type.id})" title="Click to change">
        <strong>${esc(type.name)}</strong>${inactiveChip}
        <span class="type-desc" title="${description}">${description}</span></div>
      <div class="type-chips">${chips.join('')}</div>
      <span></span>
    </div>`;
  }

  // Each group in its own block: a type is dragged within its group, a group by the handle on its heading. Types
  // without a group (Other) always come last.
  function groupHtml(group) {
    const shownCount = group.types.filter(isShown).length;
    const isNamed = !!(group.types[0].grp || '').trim();
    const title = 'Drag to move the whole group';
    const handle = isNamed
      ? `<button type="button" class="drag-handle" aria-label="${title}" title="${title}">↕</button>`
      : '';
    return `<div class="type-group" data-type-group${shownCount ? '' : ' hidden'}>
      <div class="type-group-head">${handle}${esc(group.name)} <span class="n">${shownCount}</span></div>
      ${group.types.map(rowHtml).join('')}</div>`;
  }

  // Under the headings of their groups once types have groups
  function listHtml() {
    const hasGroups = state.types.some(type => (type.grp || '').trim());
    const blocks = hasGroups ? window.typeGroups(state.types).map(groupHtml) : state.types.map(rowHtml);
    return blocks.join('') || '<p class="mute">No qualification types yet.</p>';
  }

  function countText(inactiveCount) {
    const active = state.counted(state.types.length - inactiveCount, 'type');
    if (!inactiveCount) return active;
    return `${active} · ${inactiveCount} inactive${isInactiveShown() ? '' : ' hidden'}`;
  }

  function render() {
    const inactiveCount = state.types.filter(type => !type.active).length;
    $('typeInactive').checked = state.urlParam('inactive') === '1';
    $('typeInactiveLabel').hidden = !inactiveCount;
    $('typeCount').textContent = countText(inactiveCount);
    $('typeSettings').innerHTML = `<div id="typeList">${listHtml()}</div>`;
    PeopleTypeOrder.bind();
  }

  function showInactive(isChecked) {
    state.saveInUrl({inactive: isChecked ? '1' : ''}, false);
    render();
  }

  // ---- The dialog

  // id null: a new type
  function edit(id) {
    const type = state.types.find(known => known.id === id) || NEW_TYPE;
    const form = $('typeForm');
    const groups = [...new Set(state.types.map(known => known.grp).filter(Boolean))];
    editedId = id;
    form.name.value = type.name;
    form.description.value = type.description || '';
    form.grp.value = type.grp || '';
    $('typeGroupList').innerHTML = groups.map(group => `<option value="${esc(group)}">`).join('');
    for (const name of SWITCHES) form[name].checked = !!type[name];
    $('typeTitle').textContent = id ? 'Edit qualification type' : 'Add qualification type';
    $('typeError').textContent = '';
    $('typeDialog').showModal();
    form.name.focus();
  }

  async function save(event) {
    event.preventDefault();
    const form = $('typeForm');
    const body = {
      name: form.name.value,
      description: form.description.value,
      grp: form.grp.value,
      ...switchValues(name => form[name].checked),
    };
    const url = '/api/qualification-types' + (editedId ? `/${editedId}` : '');
    try {
      await state.request(url, state.jsonRequest(editedId ? 'PUT' : 'POST', body));
      $('typeDialog').close();
      await PeoplePage.load();
    } catch (error) {
      $('typeError').textContent = error.message;
    }
  }

  return {edit, render, save, showInactive, switchValues};
})();
