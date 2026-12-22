async function addUser(ev) {
  ev.preventDefault();
  try {
  const username = $('newHandle').value.trim();
  const r = await fetch('/api/admin/users', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username, display_name: $('newName').value.trim(), email: $('newEmail').value.trim(),
      default_project_id: $('newProject').value ? +$('newProject').value : null,
      send_email: mailOn && $('newSendMail').checked})});
  if (!r.ok) { $('addUserError').textContent = ((await r.json().catch(() => ({}))).error) || 'Could not add user'; return; }
  const data = await r.json();
  $('err').textContent = '';
  $('addUser').reset();
  $('addUserError').textContent = '';
  $('addUserDialog').close();
  selectedPerson = data.id;
  selectedTab = 'details';
  personUrl(true);
  await load();
  PersonDialog.showSetup(data.setup_url, data.username || username, false, data.expires_at, data.mailed_to);
  } catch (error) { $('addUserError').textContent = 'Could not add user: ' + error.message; }
}
