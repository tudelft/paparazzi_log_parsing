(function () {
  const $ = id => document.getElementById(id);
  // Profile options (roles and departments of the person profile), admins in Edit mode.
  function showSetup(url, username, hasPassword, expiresAt, mailedTo) {
    const until = Times.dateTime(expiresAt, {label: true});
    $('setupHint').textContent = (hasPassword
      ? username + ' can open this link once, until ' + until + ', and choose a new password. The current password keeps working until then.'
      : username + ' can open this link once, until ' + until + ', and choose a password.')
      + (mailedTo ? ' It is being emailed to ' + mailedTo + '.' : hasPassword ? '' : ' Send them the link.');
    $('setupUrl').value = url;
    $('copied').textContent = '';
    $('setupBox').hidden = false;
    $('setupUrl').focus();
    $('setupUrl').select();
  }
  async function copySetup() {
    try { await navigator.clipboard.writeText($('setupUrl').value); $('copied').textContent = 'Copied.'; }
    catch { $('copied').textContent = 'Select the link and copy it.'; }
  }
  async function newSetupLink(id) {
    const u = PD.people.users.find(x => x.id === id);
    const r = await fetch('/api/admin/users/' + id + '/setup-link', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({send_email: PD.mailOn})});
    if (!r.ok) { $('pdErr').textContent = ((await r.json().catch(() => ({}))).error) || 'failed'; return; }
    const data = await r.json();
    $('pdErr').textContent = '';
    showSetup(data.setup_url, u ? u.username : 'This user', !!(u && u.has_password), data.expires_at, data.mailed_to);
  }
  function removePassword(id) {
    const u = PD.people.users.find(x => x.id === id);
    PD.actDialog('Remove password', `<p style="margin:0">Remove password sign-in for <b>${esc(u ? u.username : 'this user')}</b>? The profile and all linked information are kept. Unused password links stop working. Existing sessions and API keys are not revoked.</p>`,
      'Remove password', async out => {
        if (!await PD.call('DELETE', '/api/admin/users/' + id + '/password', null, out)) return false;
        $('setupBox').hidden = true;
        $('setupUrl').value = '';
        await PD.load();
        return true;
      });
  }
  function removeSso(id) {
    const u = PD.people.users.find(x => x.id === id);
    PD.actDialog('Remove TU Delft sign-in', `<p style="margin:0">Remove the TU Delft sign-in of <b>${esc(u ? (u.display_name || u.username) : 'this user')}</b>? The account and everything linked to it stay; it becomes a local account whose name and email can be edited. Use Set password… for a normal login. The saved TU Delft data is removed. A later TU Delft sign-in with the same email address links this account again, so change the email if that should not happen. Existing sessions and API keys are not revoked.</p>`,
      'Remove TU Delft sign-in', async out => {
        if (!await PD.call('DELETE', '/api/admin/users/' + id + '/sso', null, out)) return false;
        await PD.load();
        return true;
      });
  }
  function removeUser(id) {
    const u = PD.people.users.find(x => x.id === id);
    PD.actDialog('Remove user', `<p style="margin:0">Remove <b>${esc(u ? (u.display_name || u.username) : 'this user')}</b>? They can no longer sign in. Logs they uploaded are kept.</p>`,
      'Remove user', async out => {
        if (!await PD.call('DELETE', '/api/admin/users/' + id, null, out)) return false;
        if (PD.ctx.page) { location.replace('/people'); return true; }  // its page is gone
        PD.goTo(null);
        await PD.load();
        return true;
      });
  }
  Object.assign(PD, {copySetup, newSetupLink, removePassword, removeSso, removeUser, showSetup});
})();
