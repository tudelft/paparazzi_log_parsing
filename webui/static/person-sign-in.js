// How a person signs in, from the ⋯ menu: the link to choose a password, and removing the password, the TU Delft
// sign-in or the whole person.
// From person-*.js: PersonState, PersonForms.
window.PersonSignIn = (() => {
  const $ = id => document.getElementById(id);

  // ---- The setup link

  function setupHint(username, hasPassword, expiresAt, mailedTo) {
    const until = Times.dateTime(expiresAt, {label: true});
    let hint = `${username} can open this link once, until ${until}, and choose a `;
    hint += hasPassword ? 'new password. The current password keeps working until then.' : 'password.';
    if (mailedTo) return `${hint} It is being emailed to ${mailedTo}.`;
    return hasPassword ? hint : `${hint} Send them the link.`;
  }

  function showSetup(url, username, hasPassword, expiresAt, mailedTo) {
    $('setupHint').textContent = setupHint(username, hasPassword, expiresAt, mailedTo);
    $('setupUrl').value = url;
    $('copied').textContent = '';
    $('setupBox').hidden = false;
    $('setupUrl').focus();
    $('setupUrl').select();
  }

  async function copySetupLink() {
    try {
      await navigator.clipboard.writeText($('setupUrl').value);
      $('copied').textContent = 'Copied.';
    } catch {
      $('copied').textContent = 'Select the link and copy it.';
    }
  }

  async function newSetupLink(id) {
    const user = PersonState.find(id);
    const body = {send_email: !!PersonState.options.mailOn};
    const {data, error} = await PersonState.answer(`/api/admin/users/${id}/setup-link`,
      PersonState.jsonRequest('POST', body), 'failed');
    $('pdErr').textContent = error;
    if (error) return;
    showSetup(data.setup_url, user?.username || 'This user', !!user?.has_password, data.expires_at, data.mailed_to);
  }

  // ---- Remove

  // DELETE url after a question; then done()
  function askRemove(title, question, url, done) {
    PersonForms.ask(title, question, title, async errorBox => {
      if (!await PersonState.send('DELETE', url, null, errorBox)) return false;
      await done();
      return true;
    });
  }

  const boldHtml = name => `<b>${esc(name)}</b>`;

  function askRemovePassword(id) {
    const user = PersonState.find(id);
    const question = `Remove password sign-in for ${boldHtml(user.username)}? The profile and all linked information are
      kept. Unused password links stop working. The person is signed out in every browser; API keys keep working.`;
    askRemove('Remove password', question, `/api/admin/users/${id}/password`, async () => {
      $('setupBox').hidden = true;
      $('setupUrl').value = '';
      await PersonState.reload();
    });
  }

  function askRemoveSso(id) {
    const user = PersonState.find(id);
    const question = `Remove the TU Delft sign-in of ${boldHtml(PersonState.nameOf(user))}? The account and everything
      linked to it stay; it becomes a local account whose name and email can be edited. Use Set password… for a normal
      login. The saved TU Delft data is removed. A later TU Delft sign-in with the same email address links this account
      again, so change the email if that should not happen. The person is signed out in every browser; API keys keep
      working.`;
    askRemove('Remove TU Delft sign-in', question, `/api/admin/users/${id}/sso`, PersonState.reload);
  }

  function askRemoveUser(id) {
    const user = PersonState.find(id);
    const question = `Remove ${boldHtml(PersonState.nameOf(user))}? They can no longer sign in. Logs they uploaded are
      kept.`;
    askRemove('Remove user', question, `/api/admin/users/${id}`, async () => {
      if (PersonState.options.page) {
        location.replace('/people');  // the person's own page is gone
        return;
      }
      PersonState.select(null);
      await PersonState.reload();
    });
  }

  return {askRemovePassword, askRemoveSso, askRemoveUser, copySetupLink, newSetupLink, showSetup};
})();
