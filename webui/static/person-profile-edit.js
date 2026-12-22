// Edit profile: an administrator fills in or corrects someone's profile, saved with the person's own rules.
// From person-*.js: PersonState, PersonForms, PersonProfile.
// From theme.js: datalistOption().
window.PersonProfileEdit = (() => {
  const $ = id => document.getElementById(id);
  const HINT = 'Fields may stay empty, but what is filled in must be valid. '
    + 'The person checks the profile at their next sign-in.';

  let userId = null;
  let options = null;  // the roles, departments and possible supervisors to choose from
  let supervisors = [];  // [{id, name}]; without id: someone without an account here

  // ---- The fields

  const optionHtml = (item, selectedId) =>
    `<option value="${item.id}"${item.id === selectedId ? ' selected' : ''}>${esc(item.name)}</option>`;

  function departmentGroupHtml(group, selectedId) {
    const items = options.departments.filter(department => (department.grp || '') === group);
    const html = items.map(department => optionHtml(department, selectedId)).join('');
    return group ? `<optgroup label="${esc(group)}">${html}</optgroup>` : html;
  }

  function departmentHtml(profile) {
    const groups = [...new Set(options.departments.map(department => department.grp || ''))];
    const isOther = !profile.department_id && profile.department_text;
    return `<label class="field">Department / section<select id="pfDept">
        <option value="">Choose…</option>
        ${groups.map(group => departmentGroupHtml(group, profile.department_id)).join('')}
        <option value="other"${isOther ? ' selected' : ''}>Other… (type it)</option></select>
      <input id="pfDeptText" maxlength="120" value="${esc(profile.department_text || '')}"
        placeholder="Department or section"${isOther ? '' : ' hidden'}></label>`;
  }

  const endHtml = profile => `
    <label class="field">Expected end
      <input type="date" id="pfEnd" value="${esc(profile.end_date || '')}"${
        profile.indefinite ? ' disabled' : ''}></label>
    <label class="field">&nbsp;<span>
      <input type="checkbox" id="pfIndef"${profile.indefinite ? ' checked' : ''}> Indefinite</span></label>`;

  const supervisorsHtml = () => `<div class="field wide">Supervisors <span id="pfSups"></span>
    <span class="panel-row" style="margin:4px 0 0">
      <input id="pfSupInput" list="pfSupList" maxlength="120" placeholder="Type a name and pick it from the list">
      <button type="button" class="sec" id="pfSupExternal"
        title="Add the typed name as a supervisor without an account here">Add external</button></span>
    <datalist id="pfSupList">
      ${options.supervisors.map(person => datalistOption(person.name)).join('')}</datalist></div>`;

  function stateHtml(data) {
    const missing = PersonProfile.missingText(data);
    if (!data.profile) return '<p class="mute" style="margin:0">Profile not filled in yet</p>';
    return missing ? `<p class="mute" style="margin:0">Profile still to fill in: ${esc(missing)}</p>` : '';
  }

  function fieldsHtml(data) {
    const profile = data.profile || {};
    return `${stateHtml(data)}
      <div class="edit-grid" id="profileForm">
      <label class="field">Role<select id="pfRole"><option value="">Choose…</option>
        ${options.roles.map(role => optionHtml(role, profile.role_id)).join('')}</select></label>
      ${departmentHtml(profile)}
      ${endHtml(profile)}
      <label class="field">Student / employee no.
        <input id="pfNumber" maxlength="40" autocomplete="off" value="${esc(profile.number || '')}"></label>
      <label class="field wide">Research / work
        <textarea id="pfWork" rows="3" maxlength="1000">${esc(profile.work || '')}</textarea></label>
      ${supervisorsHtml()}
      <span class="field-error wide" data-error="profile"></span></div>`;
  }

  // ---- Supervisors

  function chipHtml({id, name}, index) {
    return `<span class="chip">${id ? '' : 'External: '}${esc(name)}<button type="button"
      aria-label="Remove ${esc(name)}" data-drop="${index}">×</button></span>`;
  }

  function renderSupervisors() {
    $('pfSups').innerHTML = supervisors.map(chipHtml).join('') || '<span class="mute">none</span>';
  }

  // The typed name: someone from the list; nothing happens when it is not in there
  function addFromList() {
    const name = $('pfSupInput').value.trim().toLowerCase();
    const person = name && options.supervisors.find(item => item.name.toLowerCase() === name);
    if (person) add({id: person.id, name: person.name}, item => item.id === person.id);
  }

  function addExternal() {
    const name = $('pfSupInput').value.trim();
    if (name) add({name}, item => !item.id && item.name.toLowerCase() === name.toLowerCase());
  }

  function add(supervisor, isSame) {
    if (!supervisors.some(isSame)) supervisors.push(supervisor);
    $('pfSupInput').value = '';
    renderSupervisors();
  }

  function drop(event) {
    const button = event.target.closest('[data-drop]');
    if (!button) return;
    supervisors.splice(Number(button.dataset.drop), 1);
    renderSupervisors();
  }

  function listen() {
    $('pfDept').onchange = event => { $('pfDeptText').hidden = event.target.value !== 'other'; };
    $('pfIndef').onchange = event => { $('pfEnd').disabled = event.target.checked; };
    $('pfSups').onclick = drop;
    $('pfSupExternal').onclick = addExternal;
    $('pfSupInput').onchange = addFromList;
    $('pfSupInput').onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();  // no Save
      addFromList();
    };
  }

  // ---- Save

  function profileBody() {
    const department = $('pfDept').value, isOther = department === 'other', isIndefinite = $('pfIndef').checked;
    return {
      role_id: Number($('pfRole').value) || null,
      department_id: isOther ? null : Number(department) || null,
      department_text: isOther ? $('pfDeptText').value : null,
      indefinite: isIndefinite,
      end_date: isIndefinite ? null : $('pfEnd').value,
      number: $('pfNumber').value,
      work: $('pfWork').value,
      supervisors: supervisors.map(({id, name}) => id ? {id} : {name}),
    };
  }

  // The number of changes that failed, for PersonForms.openEdit
  async function save(before) {
    if (JSON.stringify(profileBody()) === before) return 0;
    try {
      await PersonState.request(`/api/users/${userId}/profile`, PersonState.jsonRequest('PUT', profileBody()));
      PersonProfile.forget();
      await PersonState.options.profileSaved?.();  // People: table, Profiles and Supervision
      return 0;
    } catch (error) {
      PersonForms.errorBox('profile').textContent = error.message;
      return 1;
    }
  }

  async function open(user, focus) {
    let data = null;
    try {
      data = await PersonProfile.load(user.id);
    } catch (error) {
      $('pdErr').textContent = error.message;
      return;
    }
    if (!data) return;
    userId = user.id;
    options = {...data.options, supervisors: data.options.supervisors.filter(person => person.id !== user.id)};
    supervisors = (data.profile?.supervisors || []).map(({id, name}) => ({id, name}));
    let before = '';
    PersonForms.openEdit({
      title: `Edit profile ${PersonState.nameOf(user)}`,
      hint: HINT,
      fields: fieldsHtml(data),
      save: () => save(before),
      focus: focus === 'pfEnd' && data.profile?.indefinite ? 'pfIndef' : focus,
    });
    listen();
    renderSupervisors();
    before = JSON.stringify(profileBody());
  }

  return {open};
})();
