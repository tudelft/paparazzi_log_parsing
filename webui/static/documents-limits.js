// Who sees a document: the limits as text (on 🔒) and as ticks in the Edit document dialog. Administrators always see
// it; others must meet every limit.
// From documents-state.js: DocumentsState, $. From the theme: esc, typeGroups.
window.DocumentsLimits = (() => {
  const state = DocumentsState;

  // ---- As text

  const nameIn = (items, id) => (items || []).find(item => item.id === id)?.name;
  const typeName = id => esc(nameIn(state.data.types, id) || '?');
  const roleName = id => esc(nameIn(state.data.roles, id) || '?');

  function rolesHtml(roleIds) {
    if (!roleIds.length) return 'roles: none left (administrators only)';
    return `roles: ${roleIds.map(roleName).join(', ')}`;
  }

  // '' without limits. The names are escaped: it goes into attributes.
  function textHtml(item) {
    if (item.admin_only) return 'administrators only';
    const limits = [];
    if (item.type_ids.length) limits.push(`with ${item.type_ids.map(typeName).join(' or ')}`);
    if (item.roles_limited) limits.push(rolesHtml(item.role_ids));
    return limits.length ? `visible ${limits.join(' and ')}` : '';
  }

  // ---- As ticks

  const form = $('docForm');

  const tickedIn = list => [...list.querySelectorAll('input:checked')].map(box => Number(box.value));

  function typeHtml(type, isTicked) {
    return `<label class="check"><input type="checkbox" value="${type.id}"${isTicked ? ' checked' : ''}>
      ${esc(type.name)}${type.active ? '' : ' (inactive)'}</label>`;
  }

  function typesHtml(typeIds) {
    // active types, plus the document's own types that are no longer active, so saving never drops a limit
    const shownTypes = (state.data.types || []).filter(type => type.active || typeIds.includes(type.id));
    const listHtml = types => types.map(type => typeHtml(type, typeIds.includes(type.id))).join('');
    const hasGroups = shownTypes.some(type => (type.grp || '').trim());
    if (!hasGroups) return listHtml(shownTypes);
    return window.typeGroups(shownTypes)
      .map(group => `<div class="type-group-head">${esc(group.name)}</div>${listHtml(group.types)}`)
      .join('');
  }

  function roleHtml(role, isTicked) {
    return `<label class="check"><input type="checkbox" value="${role.id}" onchange="DocumentsLimits.update()"${
      isTicked ? ' checked' : ''}> ${esc(role.name)}</label>`;
  }

  // Ticks the limits of a document
  function fill(item) {
    $('typeList').innerHTML = typesHtml(item.type_ids);
    form.admin_only.checked = item.admin_only;
    form.roles_limited.checked = item.roles_limited;
    $('roleLimit').hidden = !state.data.profiles && !item.roles_limited;
    $('roleList').innerHTML = (state.data.roles || [])
      .map(role => roleHtml(role, item.role_ids.includes(role.id)))
      .join('');
    update();
  }

  function roleNote() {
    if (!form.roles_limited.checked) return '';
    if (!state.data.profiles) return 'Person profiles are off: only administrators see this document.';
    if (!tickedIn($('roleList')).length) return 'No role chosen: only administrators see this document.';
    return '';
  }

  // After each tick: shows only the limits that matter
  function update() {
    $('otherLimits').hidden = form.admin_only.checked;
    $('roleList').hidden = !form.roles_limited.checked;
    $('roleNote').textContent = roleNote();
  }

  function entered() {
    const isRolesLimited = form.roles_limited.checked;
    return {
      type_ids: tickedIn($('typeList')),
      admin_only: form.admin_only.checked,
      roles_limited: isRolesLimited,
      role_ids: isRolesLimited ? tickedIn($('roleList')) : [],
    };
  }

  return {entered, fill, textHtml, update};
})();
