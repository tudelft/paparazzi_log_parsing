// The Details tab of Edit person: the account and what TU Delft sent at the last sign-in. Edit account is in
// person-account-edit.js.
// From person-*.js: PersonState, PersonForms.
// From theme.js: operatorLabel().
window.PersonAccount = (() => {
  const $ = id => document.getElementById(id);
  const {editRowHtml, plainRowHtml} = PersonForms;
  const stamp = time => esc(Times.dateTime(time, {seconds: true, label: true}));

  const HELP_HTML = `<details class="account-help"><summary>Help</summary>
    <p>With a TU Delft sign-in, the display name and email follow TU Delft's at every sign-in (the old name stays an
      alias) and cannot be edited here once they have signed in since (before that, a wrong value can still be
      corrected). TU Delft SSO data lists everything TU Delft sent at the last sign-in.</p>
    <p>The username is only the local sign-in name, not an automatic log match. Unique display names and explicit
      aliases match logs. Previous unambiguous display names remain aliases; username changes do not add aliases.
      Existing records and SSO links stay attached.</p>
    <p>Active means an enabled TU Delft SSO account or a local account with a password. It does not describe recent
      activity or qualifications. Local accounts without a password cannot sign in until a password is set.</p>
    <p>Password valid until (Edit account) ends the password sign-in after that day, for example for a guest. TU Delft
      SSO keeps working, and the profile, flights and API keys stay. Clear or move the date to allow it again.</p>
    <p>Administrators have access to all projects, accounts and private qualification evidence. External people are crew
      of another operator: flights stay linked, but they cannot sign in or access projects.</p>
    <p>⋯ has the rare actions: set or reset the password, remove it, move a TU Delft sign-in matched to the wrong person
      or remove it (the account becomes a local one), merge two accounts of one person (flights, records, uploads,
      projects, qualifications and API keys move to the account you keep; this account's names become aliases) and
      remove the person (uploaded logs are kept). Merges and moves are recorded in the audit log.</p></details>`;

  // ---- Texts

  function signInText(user) {
    if (user.is_external) return 'External, no sign-in';
    if (!user.is_active) return 'Account disabled';
    const ways = [];
    if (user.has_sso) ways.push('TU Delft SSO');
    if (user.has_password && !user.password_ended) ways.push('Local');
    if (ways.length) return `Active · ${ways.join(' + ')}`;
    if (user.provider === 'saml') return 'TU Delft SSO';
    return user.password_ended ? 'Password sign-in ended' : 'No local password set';
  }

  function passwordText(user) {
    if (user.provider === 'saml') return 'Managed by identity provider';
    const text = user.has_password ? 'Chosen' : 'Not set';
    if (!user.password_until) return text;
    return `${text} · ${user.password_ended ? 'ended' : 'valid until'} ${user.password_until}`;
  }

  function accessText(user) {
    if (user.is_admin) return 'Administrator';
    return user.is_external ? 'External crew' : 'Standard account';
  }

  function operatorText(user) {
    const operator = (PersonState.people.operators || []).find(item => item.id === user.operator_id);
    return operator ? operatorLabel(operator) : 'Our own operator';
  }

  // ---- The tab

  function tabHtml(user) {
    const {people} = PersonState;
    const project = people.projects.find(item => item.id === user.default_project_id);
    const hasRoles = people.module_roles?.length && !user.is_external;
    return `<div class="kv">
      ${editRowHtml('handle', 'Username', esc(user.username))}
      ${editRowHtml('display_name', 'Display name', esc(user.display_name || ''))}
      ${editRowHtml('email', 'Email', esc(user.email || ''))}
      ${editRowHtml('default_project', 'Default project', esc(project?.name || 'No default'))}
      ${editRowHtml('operator', 'Flies for', esc(operatorText(user)))}
      ${editRowHtml('is_admin', 'Access', accessText(user))}
      ${hasRoles ? editRowHtml('module_roles', 'Admin roles', esc((user.module_roles || []).join(', '))) : ''}
      ${plainRowHtml('Sign-in', esc(signInText(user)))}
      ${plainRowHtml('Last sign-in', user.last_login ? stamp(user.last_login) : 'Never')}
      ${user.is_external ? '' : plainRowHtml('Password', esc(passwordText(user)))}
      ${user.has_sso && user.provider !== 'saml' ? plainRowHtml('TU Delft sign-in', 'Linked') : ''}
      </div>
      ${user.has_sso ? `<details class="account-help" id="ssoData"><summary>TU Delft SSO data</summary>
        <div id="ssoDataBody" role="status">Loading...</div></details>` : ''}
      ${HELP_HTML}`;
  }

  // isCurrent(): false once the panel shows something else
  function renderTab(target, user, isCurrent) {
    target.innerHTML = tabHtml(user);
    $('ssoData')?.addEventListener('toggle', event => {
      if (event.currentTarget.open) loadSsoData(user.id, isCurrent);
    });
  }

  // ---- Everything TU Delft sent at the person's last sign-in (administrators)

  function ssoRowHtml([name, values]) {
    const valuesHtml = values.map(esc).join('<br>') || '<span class="mute">empty</span>';
    return `<span class="mute" title="${esc(name)}">${esc(name)}</span><span>${valuesHtml}</span>`;
  }

  function ssoHtml(data) {
    if (!data.attributes) return '<p class="mute">Nothing yet: saved from the next TU Delft sign-in.</p>';
    return `<p class="mute">Received ${data.received_at ? stamp(data.received_at) : ''}</p>
      <div class="kv sso-kv">${Object.entries(data.attributes).map(ssoRowHtml).join('')}</div>`;
  }

  async function loadSsoData(id, isCurrent) {
    const body = $('ssoDataBody');
    try {
      const data = await PersonState.request(`/api/admin/users/${id}/sso`);
      if (isCurrent()) body.innerHTML = ssoHtml(data);
    } catch (error) {
      if (isCurrent()) body.textContent = error.message;
    }
  }

  return {renderTab};
})();
