(function () {
  const $ = id => document.getElementById(id);
  // The person's profile (GET /api/users/<id>/profile), loaded for the Profile tab and Edit profile.
  async function loadPersonProfile(id) {
    if (!PD.profileOn) return null;
    if (PD.personProfile?.id !== id) PD.personProfile = {id, data: await PD.adminApi(`/api/users/${id}/profile`)};
    return PD.personProfile.data;
  }
  function profileDetailsHTML(d) {
    const p = d.profile;
    const todo = (d.missing || []).filter(m => m !== 'profile').map(m => m === 'work' ? 'research / work' : m.replace('_', ' '));
    const state = !p ? 'Not filled in yet.' : todo.length ? 'Still to fill in: ' + todo.join(', ') + '.' : '';
    const sups = (p?.supervisors || []).map(s => s.id ? `<a href="/people/${s.id}">${esc(s.name)}</a>` : `${esc(s.name)} <span class="mute">(external)</span>`).join(' · ');
    const ended = p && !p.indefinite && p.end_date && p.end_date < PD.today();
    return `${state ? `<p class="mute" style="margin:0 0 6px">${esc(state)} The person completes it at their next sign-in.</p>` : ''}
      <div class="kv">
      ${PD.editRow('pfRole', 'Role', esc(p?.role || ''))}
      ${PD.editRow('pfDept', 'Department', p?.department ? esc(p.department) + (p.department_group ? ` <span class="mute">(${esc(p.department_group)})</span>` : '') : '')}
      ${PD.editRow('pfWork', 'Research / work', p?.work ? `<span style="white-space:pre-line">${esc(p.work)}</span>` : '')}
      ${PD.editRow('pfSupInput', 'Supervisors', sups)}
      ${PD.editRow('pfEnd', 'Expected end', p ? (p.indefinite ? 'Indefinite' : esc(p.end_date || '') + (ended ? ' <span class="mute">(passed)</span>' : '')) : '')}
      ${PD.editRow('pfNumber', 'Student / employee no.', esc(p?.number || ''))}
      ${PD.plainRow('Last confirmed', `<span class="mute">${esc(Times.date(p?.updated_at)) || '—'}</span>`)}
      </div>`;
  }

  async function editProfile(user, name, focus) {
    let d = null;
    try { d = await loadPersonProfile(user.id); } catch (error) { $('pdErr').textContent = error.message; return; }
    if (!d) return;
    PD.profileEdit = {id: user.id, sups: (d.profile?.supervisors || []).map(s => ({id: s.id, name: s.name})),
      options: {...d.options, supervisors: d.options.supervisors.filter(s => s.id !== user.id)}};
    let before = '';
    PD.editDialog(`Edit profile ${name}`, 'Fields may stay empty, but what is filled in must be valid. The person checks the profile at their next sign-in.',
      profileFormHTML(d), async out => {
        if (JSON.stringify(profileBody()) === before) return 0;
        try { await savePersonProfile(); return 0; } catch (error) { out('profile').textContent = error.message; return 1; }
      }, focus === 'pfEnd' && d.profile?.indefinite ? 'pfIndef' : focus);
    renderProfileSups();
    before = JSON.stringify(profileBody());
  }

  // The form of Edit profile (administrators), saved with the person's own rules.
  function profileFormHTML(d) {
    const p = d.profile || {}, o = PD.profileEdit.options;
    const todo = (d.missing || []).filter(m => m !== 'profile').map(m => m === 'work' ? 'research / work' : m.replace('_', ' '));
    const groups = [...new Set(o.departments.map(x => x.grp || ''))];
    const depts = groups.map(grp => {
      const items = o.departments.filter(x => (x.grp || '') === grp)
        .map(x => `<option value="${x.id}"${x.id === p.department_id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
      return grp ? `<optgroup label="${esc(grp)}">${items}</optgroup>` : items;
    }).join('');
    const state = !d.profile ? 'not filled in yet' : todo.length ? 'still to fill in: ' + todo.join(', ') : '';
    return `${state ? `<p class="mute" style="margin:0">Profile ${esc(state)}</p>` : ''}
      <div class="edit-grid" id="profileForm">
      <label class="field">Role<select id="pfRole"><option value="">Choose…</option>${o.roles.map(r =>
        `<option value="${r.id}"${r.id === p.role_id ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
      <label class="field">Department / section<select id="pfDept" onchange="document.getElementById('pfDeptText').hidden=this.value!=='other'">
        <option value="">Choose…</option>${depts}<option value="other"${!p.department_id && p.department_text ? ' selected' : ''}>Other… (type it)</option></select>
        <input id="pfDeptText" maxlength="120" value="${esc(p.department_text || '')}" placeholder="Department or section"${!p.department_id && p.department_text ? '' : ' hidden'}></label>
      <label class="field">Expected end<input type="date" id="pfEnd" value="${esc(p.end_date || '')}"${p.indefinite ? ' disabled' : ''}></label>
      <label class="field">&nbsp;<span><input type="checkbox" id="pfIndef"${p.indefinite ? ' checked' : ''} onchange="document.getElementById('pfEnd').disabled=this.checked"> Indefinite</span></label>
      <label class="field">Student / employee no.<input id="pfNumber" maxlength="40" autocomplete="off" value="${esc(p.number || '')}"></label>
      <label class="field wide">Research / work<textarea id="pfWork" rows="3" maxlength="1000">${esc(p.work || '')}</textarea></label>
      <div class="field wide">Supervisors <span id="pfSups"></span>
        <span class="panel-row" style="margin:4px 0 0"><input id="pfSupInput" list="pfSupList" maxlength="120" placeholder="Type a name and pick it from the list"
          onchange="PD.addProfileSup()" onkeydown="if(event.key==='Enter'){event.preventDefault();PD.addProfileSup()}">
        <button type="button" class="sec" onclick="PD.addProfileSup(true)" title="Add the typed name as a supervisor without an account here">Add external</button></span>
        <datalist id="pfSupList">${o.supervisors.map(s => datalistOption(s.name)).join('')}</datalist></div>
      <span class="field-error wide" data-error="profile"></span></div>`;
  }
  function renderProfileSups() {
    $('pfSups').innerHTML = PD.profileEdit.sups.map((s, i) => `<span class="chip">${s.id ? '' : 'External: '}${esc(s.name)}<button type="button"
      aria-label="Remove ${esc(s.name)}" onclick="PD.dropSup(${i})">×</button></span>`).join('') || '<span class="mute">none</span>';
  }
  function addProfileSup(external) {
    const input = $('pfSupInput'), text = input.value.trim();
    if (!text) return;
    if (external) {
      if (!PD.profileEdit.sups.some(s => !s.id && s.name.toLowerCase() === text.toLowerCase())) PD.profileEdit.sups.push({name: text});
    } else {
      const hit = PD.profileEdit.options.supervisors.find(s => s.name.toLowerCase() === text.toLowerCase());
      if (!hit) return;
      if (!PD.profileEdit.sups.some(s => s.id === hit.id)) PD.profileEdit.sups.push({id: hit.id, name: hit.name});
    }
    input.value = '';
    renderProfileSups();
  }
  function profileBody() {
    const dept = $('pfDept').value;
    return {role_id: +$('pfRole').value || null, department_id: dept && dept !== 'other' ? +dept : null,
      department_text: dept === 'other' ? $('pfDeptText').value : null, indefinite: $('pfIndef').checked,
      end_date: $('pfIndef').checked ? null : $('pfEnd').value, number: $('pfNumber').value, work: $('pfWork').value,
      supervisors: PD.profileEdit.sups.map(s => s.id ? {id: s.id} : {name: s.name})};
  }
  async function savePersonProfile() {
    await PD.adminApi(`/api/users/${PD.profileEdit.id}/profile`, {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(profileBody())});  // an error is shown in the Edit dialog
    PD.personProfile = null;  // read again for the Profile tab
    await PD.ctx.profileSaved?.();  // People: table, Profiles and Supervision
  }
  PD.dropSup = i => { PD.profileEdit.sups.splice(i, 1); renderProfileSups(); };
  Object.assign(PD, {addProfileSup, editProfile, loadPersonProfile, profileDetailsHTML, renderProfileSups});
})();
