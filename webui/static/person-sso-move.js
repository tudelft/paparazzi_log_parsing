(function () {
  const $ = id => document.getElementById(id);
  let ssoSource = null;
  function openSsoMove(id) {
    ssoSource = PD.people.users.find(u => u.id === id);
    const name = ssoSource.display_name || ssoSource.username;
    $('ssoIntro').textContent = `The TU Delft sign-in now on ${name} moves to the account you pick, so the next TU Delft login goes there. ${name} keeps its records${ssoSource.has_password ? ' and its password' : ' but cannot sign in until it gets a password'}.`;
    const others = PD.people.users.filter(u => u.id !== id && !u.has_sso && !u.is_external && u.is_active)
      .sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username));
    $('ssoTo').innerHTML = '<option value="new">A new account</option>' + others.map(u => `<option value="${u.id}">${esc(PD.personLabel(u))}</option>`).join('');
    $('ssoNew').hidden = false;
    $('ssoHandle').value = ''; $('ssoDisplayName').value = '';
    $('ssoEmailRow').hidden = !ssoSource.email; $('ssoEmail').checked = false;
    $('ssoEmailText').textContent = `Also move the e-mail ${ssoSource.email || ''}`;
    $('ssoNameRow').hidden = !ssoSource.display_name; $('ssoName').checked = false;
    $('ssoNameText').textContent = `Also move the display name ${ssoSource.display_name || ''}`;
    $('ssoError').textContent = '';
    $('ssoDialog').showModal();
  }
  async function moveSso() {
    const to = $('ssoTo').value;
    const body = {to: to === 'new' ? null : +to, username: $('ssoHandle').value.trim(), display_name: $('ssoDisplayName').value.trim(),
      clear_email: $('ssoEmail').checked, clear_display_name: $('ssoName').checked};
    if (to === 'new' && !body.username) { $('ssoError').textContent = 'Enter a username for the new account.'; return; }
    const r = await fetch(`/api/admin/users/${ssoSource.id}/sso-move`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('ssoError').textContent = d.error || 'Could not move the sign-in.'; return; }
    $('ssoDialog').close();
    if (!PD.ctx.page) PD.goTo(d.user_id);  // the list shows the account that has the sign-in now; its page stays
    PD.load();
  }
  Object.assign(PD, {moveSso, openSsoMove});
})();
