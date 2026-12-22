(function () {
  const $ = id => document.getElementById(id);
  const activeAccountLabel = u => {
    if (!u.is_active || u.is_external) return '';
    const ways = [u.has_sso ? 'TU Delft SSO' : '', u.has_password && !u.password_ended ? 'Local' : ''].filter(Boolean);
    return ways.length ? 'Active · ' + ways.join(' + ') : '';
  };

  // Edit the open person (administrators), one small dialog per part, chosen by the tab (or by the value clicked):
  // Edit account (Details, Qualifications, API keys), Edit profile (Profile) and Edit aliases (Aliases). Save sends only
  // what changed, each part to its own endpoint as before (account, operator, admin/external, profile, aliases).
  const editPart = focus => focus ? (focus === 'aliases' ? 'aliases' : focus.startsWith('pf') ? 'profile' : 'account')
    : PD.selectedTab === 'profile' ? 'profile' : PD.selectedTab === 'aliases' ? 'aliases' : 'account';
  const EDIT_LABELS = {account: 'Edit account', profile: 'Edit profile', aliases: 'Edit aliases'};
  async function openEditPerson(focus) {
    const user = PD.people.users.find(u => u.id === PD.selectedPerson);
    if (!user || !PD.me?.is_admin) return;
    const part = editPart(focus), name = user.display_name || user.username;
    if (part === 'aliases') return PD.editAliases(user, name);
    if (part === 'profile') return PD.editProfile(user, name, focus);
    const self = user.id === PD.me.id;
    const projects = '<option value="">No default</option>' + PD.people.projects.filter(p => !p.archived || p.id === user.default_project_id).map(p => `<option value="${p.id}"${p.id === user.default_project_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    // the username field is name="handle" (and Add user's #newHandle): password managers take a field named username
    // for a sign-in field and fill in the administrator's own login
    PD.editDialog(`Edit account ${name}`, `@${user.username}`, `<div class="edit-grid">
      ${PD.field('username', 'Username', `<input name="handle" required maxlength="40" autocomplete="off" value="${esc(user.username)}">`)}
      ${PD.field('display_name', 'Display name' + (user.sso_synced ? ' (from TU Delft)' : ''), `<input name="display_name" maxlength="80" value="${esc(user.display_name || '')}"${user.sso_synced ? ' readonly title="From TU Delft: it follows their name at every sign-in"' : ''}>`)}
      ${PD.field('email', 'Email' + (!user.email ? ' (optional)' : user.sso_synced ? ' (from TU Delft)' : ''), `<input name="email" type="email" maxlength="120" value="${esc(user.email || '')}"${user.email ? ' required' : ''}${user.sso_synced && user.email ? ' readonly title="From TU Delft: it follows their address at every sign-in"' : ''}
        ${user.email ? '' : 'title="Accounts made before email became required may have none; once set it can be changed, not removed"'}>`)}
      ${PD.field('default_project', 'Default project', `<select name="default_project">${projects}</select>`)}
      ${user.is_external || user.provider === 'saml' ? '' : PD.field('password_until', 'Password valid until (optional)', `<input name="password_until" type="date" value="${esc(user.password_until || '')}" title="Last day the password signs in. TU Delft SSO is not affected. Empty: no end date.">`)}
      ${PD.field('operator', 'Flies for', `<select name="operator" title="Their flights are under this operator unless the flight, its project or its location says otherwise">${operatorOptions(user.operator_id)}</select>`)}
      <div class="field" data-field="access">Access
        ${user.is_external ? '' : `<label><input type="checkbox" name="is_admin"${user.is_admin ? ' checked' : ''}${self ? ' disabled title="Ask another administrator to remove your admin rights."' : ''}> Administrator <span class="mute">(all projects, accounts and private qualification evidence)</span></label>`}
        ${self || user.is_admin ? '' : `<label><input type="checkbox" name="is_external"${user.is_external ? ' checked' : ''}> External <span class="mute">(crew of another operator: cannot sign in, loses project access; flights stay linked)</span></label>`}
        <span class="field-error" data-error="access"></span></div>
      ${PD.people.module_roles?.length && !user.is_external ? `<div class="field" data-field="module_roles">Admin roles
        ${PD.people.module_roles.map((r, i) => `<label><input type="checkbox" name="role_${esc(r.scope)}"${i ? '' : ' id="module_roles"'}${(user.module_roles || []).includes(r.scope) ? ' checked' : ''}> ${esc(r.scope)} <span class="mute">(manages the admin parts of the ${esc(r.module)} module; being Administrator gives no role)</span></label>`).join('')}
        <span class="field-error" data-error="module_roles"></span></div>` : ''}
    </div>`, async out => {
      let failed = 0;
      const account = [['handle', 'username'], ['display_name', 'display_name'], ['email', 'email']]
        .some(([f, k]) => PD.val(f).value.trim() !== (user[k] || ''))
        || String(user.default_project_id ?? '') !== PD.val('default_project').value;
      if (account && !await PD.call('PUT', `/api/admin/users/${user.id}/profile`, {username: PD.val('handle').value, display_name: PD.val('display_name').value,
        email: PD.val('email').value, default_project_id: PD.val('default_project').value || null}, out('username'))) failed++;
      if (PD.val('password_until') && PD.val('password_until').value !== (user.password_until || '')
          && !await PD.call('PUT', `/api/admin/users/${user.id}`, {password_until: PD.val('password_until').value || null}, out('password_until'))) failed++;
      if (String(user.operator_id ?? '') !== PD.val('operator').value
          && !await PD.call('PUT', `/api/admin/users/${user.id}/operator`, {operator_id: PD.val('operator').value ? +PD.val('operator').value : null}, out('operator'))) failed++;
      if (PD.val('is_admin') && PD.val('is_admin').checked !== !!user.is_admin
          && !await PD.call('PUT', `/api/admin/users/${user.id}/admin`, {is_admin: PD.val('is_admin').checked}, out('access'))) failed++;
      if (PD.val('is_external') && PD.val('is_external').checked !== !!user.is_external
          && !await PD.call('PUT', `/api/admin/users/${user.id}/external`, {is_external: PD.val('is_external').checked}, out('access'))) failed++;
      for (const r of (user.is_external ? [] : PD.people.module_roles || [])) {
        const box = PD.val(`role_${r.scope}`), had = (user.module_roles || []).includes(r.scope);
        if (box && box.checked !== had && !await PD.call(box.checked ? 'POST' : 'DELETE', box.checked ? '/api/admin/module-scopes'
            : `/api/admin/module-scopes/${user.id}/${encodeURIComponent(r.scope)}`, box.checked ? {user_id: user.id, scope: r.scope} : undefined,
            out('module_roles'))) failed++;
      }
      if (account && self) PD.me = await PD.adminApi('/api/me').then(x => x.user);
      return failed;
    }, focus === 'is_admin' ? (user.is_external ? 'is_external' : 'is_admin') : focus);
    const operator = PD.val('operator');
    operator.onchange = () => pickNewOperator(operator, PD.people.operators, () => { operator.innerHTML = operatorOptions(user.operator_id); }, String(user.operator_id ?? ''));
  }

  // Everything TU Delft sent at the person's last sign-in (administrators; GET /api/admin/users/<id>/sso).
  async function loadPersonSso(id, generation) {
    const body = $('ssoDataBody');
    try {
      const d = await PD.adminApi(`/api/admin/users/${id}/sso`);
      if (generation !== PD.panelGeneration) return;
      const when = d.received_at ? esc(Times.dateTime(d.received_at, {seconds: true, label: true})) : '';
      body.innerHTML = !d.attributes ? '<p class="mute">Nothing yet: saved from the next TU Delft sign-in.</p>'
        : `<p class="mute">Received ${when}</p><div class="kv sso-kv">${Object.entries(d.attributes).map(([name, values]) =>
            `<span class="mute" title="${esc(name)}">${esc(name)}</span><span>${values.map(esc).join('<br>') || '<span class="mute">empty</span>'}</span>`).join('')}</div>`;
    } catch (error) {
      if (generation === PD.panelGeneration) body.textContent = error.message;
    }
  }

  // The operator a person flies for (#63): their flights default to it.
  const operatorOptions = selected => '<option value="">Our own operator</option>' + (PD.people.operators || []).map(o =>
    `<option value="${o.id}"${o.id === selected ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('') + NEW_OPERATOR_OPTION;
  const operatorLabelById = id => { const o = (PD.people.operators || []).find(x => x.id === id); return o ? operatorLabel(o) : 'Our own operator'; };
  Object.assign(PD, {EDIT_LABELS, activeAccountLabel, editPart, loadPersonSso, openEditPerson, operatorLabelById});
})();
