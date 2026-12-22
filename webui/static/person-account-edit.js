// Edit account: name, email, default project, operator, access and module roles of a person. Save sends only what
// changed, each part to its own endpoint.
// From person-*.js: PersonState, PersonForms.
// From theme.js: operatorLabel(), pickNewOperator(), NEW_OPERATOR_OPTION.
window.PersonAccountEdit = (() => {
  const {control, fieldHtml} = PersonForms;
  const EMAIL_MISSING = 'Accounts made before email became required may have none; '
    + 'once set it can be changed, not removed';
  const PASSWORD_UNTIL = 'Last day the password signs in. TU Delft SSO is not affected. Empty: no end date.';
  const FLIES_FOR = 'Their flights are under this operator '
    + 'unless the flight, its project or its location says otherwise';

  const isSelf = user => user.id === PersonState.me.id;
  const hasRole = (user, scope) => (user.module_roles || []).includes(scope);
  const rolesFor = user => user.is_external ? [] : PersonState.people.module_roles || [];

  // ---- The fields

  const optionHtml = (value, label, isSelected) =>
    `<option value="${value}"${isSelected ? ' selected' : ''}>${esc(label)}</option>`;

  function projectOptions(user) {
    return '<option value="">No default</option>' + PersonState.people.projects
      .filter(project => !project.archived || project.id === user.default_project_id)
      .map(project => optionHtml(project.id, project.name, project.id === user.default_project_id)).join('');
  }

  function operatorOptions(user) {
    return '<option value="">Our own operator</option>' + (PersonState.people.operators || [])
      .map(operator => optionHtml(operator.id, operatorLabel(operator), operator.id === user.operator_id)).join('')
      + NEW_OPERATOR_OPTION;
  }

  function nameHtml(user) {
    const readonly = user.sso_synced ? ' readonly title="From TU Delft: it follows their name at every sign-in"' : '';
    return fieldHtml('display_name', 'Display name' + (user.sso_synced ? ' (from TU Delft)' : ''),
      `<input name="display_name" maxlength="80" value="${esc(user.display_name || '')}"${readonly}>`);
  }

  function emailHtml(user) {
    let label = 'Email (optional)', attributes = `title="${EMAIL_MISSING}"`;
    if (user.email) {
      label = user.sso_synced ? 'Email (from TU Delft)' : 'Email';
      attributes = 'required';
      if (user.sso_synced) attributes += ' readonly title="From TU Delft: it follows their address at every sign-in"';
    }
    return fieldHtml('email', label,
      `<input name="email" type="email" maxlength="120" value="${esc(user.email || '')}" ${attributes}>`);
  }

  function passwordUntilHtml(user) {
    if (user.is_external || user.provider === 'saml') return '';
    return fieldHtml('password_until', 'Password valid until (optional)',
      `<input name="password_until" type="date" value="${esc(user.password_until || '')}" title="${PASSWORD_UNTIL}">`);
  }

  function adminBoxHtml(user) {
    if (user.is_external) return '';
    const own = isSelf(user) ? ' disabled title="Ask another administrator to remove your admin rights."' : '';
    return `<label><input type="checkbox" name="is_admin"${user.is_admin ? ' checked' : ''}${own}> Administrator
      <span class="mute">(all projects, accounts and private qualification evidence)</span></label>`;
  }

  function externalBoxHtml(user) {
    if (isSelf(user) || user.is_admin) return '';
    return `<label><input type="checkbox" name="is_external"${user.is_external ? ' checked' : ''}> External
      <span class="mute">(crew of another operator: cannot sign in, loses project access; flights stay
        linked)</span></label>`;
  }

  // The first box has the id that a click on Admin roles focuses
  function roleBoxHtml(user, role, index) {
    const id = index ? '' : ' id="module_roles"', checked = hasRole(user, role.scope) ? ' checked' : '';
    return `<label><input type="checkbox" name="role_${esc(role.scope)}"${id}${checked}> ${esc(role.scope)}
      <span class="mute">(manages the admin parts of the ${esc(role.module)} module; being Administrator gives no
        role)</span></label>`;
  }

  function rolesHtml(user) {
    const roles = rolesFor(user);
    if (!roles.length) return '';
    return `<div class="field" data-field="module_roles">Admin roles
      ${roles.map((role, index) => roleBoxHtml(user, role, index)).join('')}
      <span class="field-error" data-error="module_roles"></span></div>`;
  }

  // The username field is name="handle" (and Add user's #newHandle): password managers take a field named username for
  // a sign-in field and fill in the administrator's own login
  const fieldsHtml = user => `<div class="edit-grid">
    ${fieldHtml('username', 'Username',
      `<input name="handle" required maxlength="40" autocomplete="off" value="${esc(user.username)}">`)}
    ${nameHtml(user)}
    ${emailHtml(user)}
    ${fieldHtml('default_project', 'Default project',
      `<select name="default_project">${projectOptions(user)}</select>`)}
    ${passwordUntilHtml(user)}
    ${fieldHtml('operator', 'Flies for',
      `<select name="operator" title="${FLIES_FOR}">${operatorOptions(user)}</select>`)}
    <div class="field" data-field="access">Access
      ${adminBoxHtml(user)}
      ${externalBoxHtml(user)}
      <span class="field-error" data-error="access"></span></div>
    ${rolesHtml(user)}
    </div>`;

  // ---- Save

  const valueOf = name => control(name).value;
  const isChanged = (name, saved) => !!control(name) && valueOf(name) !== String(saved ?? '');
  const isToggled = (name, saved) => !!control(name) && control(name).checked !== !!saved;

  function accountChanged(user) {
    const texts = [['handle', user.username], ['display_name', user.display_name], ['email', user.email]];
    return texts.some(([name, saved]) => valueOf(name).trim() !== (saved || ''))
      || isChanged('default_project', user.default_project_id);
  }

  const accountBody = () => ({
    username: valueOf('handle'),
    display_name: valueOf('display_name'),
    email: valueOf('email'),
    default_project_id: valueOf('default_project') || null,
  });

  function roleRequest(user, scope) {
    if (control(`role_${scope}`).checked) {
      return ['module_roles', 'POST', '/api/admin/module-scopes', {user_id: user.id, scope}];
    }
    return ['module_roles', 'DELETE', `/api/admin/module-scopes/${user.id}/${encodeURIComponent(scope)}`];
  }

  // What changed, for PersonForms.sendAll
  function requests(user) {
    const url = `/api/admin/users/${user.id}`, list = [];
    if (accountChanged(user)) list.push(['username', 'PUT', `${url}/profile`, accountBody()]);
    if (isChanged('password_until', user.password_until)) {
      list.push(['password_until', 'PUT', url, {password_until: valueOf('password_until') || null}]);
    }
    if (isChanged('operator', user.operator_id)) {
      list.push(['operator', 'PUT', `${url}/operator`, {operator_id: Number(valueOf('operator')) || null}]);
    }
    if (isToggled('is_admin', user.is_admin)) {
      list.push(['access', 'PUT', `${url}/admin`, {is_admin: control('is_admin').checked}]);
    }
    if (isToggled('is_external', user.is_external)) {
      list.push(['access', 'PUT', `${url}/external`, {is_external: control('is_external').checked}]);
    }
    for (const {scope} of rolesFor(user)) {
      if (isToggled(`role_${scope}`, hasRole(user, scope))) list.push(roleRequest(user, scope));
    }
    return list;
  }

  async function save(user) {
    const ownAccount = isSelf(user) && accountChanged(user);
    const failed = await PersonForms.sendAll(requests(user));
    if (ownAccount) PersonState.me = (await PersonState.request('/api/me')).user;
    return failed;
  }

  function open(user, focus) {
    PersonForms.openEdit({
      title: `Edit account ${PersonState.nameOf(user)}`,
      hint: `@${user.username}`,
      fields: fieldsHtml(user),
      save: () => save(user),
      focus: focus === 'is_admin' && user.is_external ? 'is_external' : focus,
    });
    const operator = control('operator');
    const refill = () => { operator.innerHTML = operatorOptions(user); };
    operator.onchange = () =>
      pickNewOperator(operator, PersonState.people.operators, refill, String(user.operator_id ?? ''));
  }

  return {open};
})();
