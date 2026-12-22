// The Add user dialog (administrators): makes the account, opens it and shows its set-up link.
// From people-state.js: PeopleState, $. From people-dialog.js: PeopleDialog. From people-page.js: PeoplePage.
// From person-dialog.js: PersonDialog. From the theme: esc.
window.PeopleAddUser = (() => {
  const state = PeopleState;

  const open = () => $('addUserDialog').showModal();

  function projectOption(project) {
    return `<option value="${project.id}">${esc(project.name)}</option>`;
  }

  function fillProjects() {
    const projects = (state.people.projects || []).filter(project => !project.archived);
    $('newProject').innerHTML = '<option value="">No default</option>' + projects.map(projectOption).join('');
  }

  function post(username) {
    return fetch('/api/admin/users', state.jsonRequest('POST', {
      username,
      display_name: $('newName').value.trim(),
      email: $('newEmail').value.trim(),
      default_project_id: Number($('newProject').value) || null,
      send_email: state.mailOn && $('newSendMail').checked,
    }));
  }

  async function openNew(account, username) {
    $('err').textContent = '';
    $('addUser').reset();
    $('addUserError').textContent = '';
    $('addUserDialog').close();
    state.personId = account.id;
    state.personTab = 'details';
    PeopleDialog.saveUrl(true);
    await PeoplePage.load();
    const {setup_url: url, expires_at: expiresAt, mailed_to: mailedTo} = account;
    PersonDialog.showSetup(url, account.username || username, false, expiresAt, mailedTo);
  }

  async function submit(event) {
    event.preventDefault();
    const username = $('newHandle').value.trim();
    try {
      const response = await post(username);
      if (response.ok) {
        await openNew(await response.json(), username);
        return;
      }
      const data = await response.json().catch(() => ({}));
      $('addUserError').textContent = data.error || 'Could not add user';
    } catch (error) {
      $('addUserError').textContent = 'Could not add user: ' + error.message;
    }
  }

  return {fillProjects, open, submit};
})();
