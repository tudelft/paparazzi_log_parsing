async function load() {
  if (me && me.is_admin) {
    // the three admin reads at the same time (one after the other they add up)
    const [r, rest] = await Promise.all([fetch('/api/admin/people'),
      Promise.all([adminApi('/api/admin/qualification-types'), aqLoad()]).catch(error => error)]);
    if (!r.ok) { $('err').textContent = 'Could not load people.'; return; }
    people = await r.json();
    if (rest instanceof Error) { $('err').textContent = rest.message; return; }
    qualificationTypes = rest[0].types;
    pendingQualifications = rest[1];
  } else {
    const d = await fetch('/api/people-directory').then(r => r.json());
    people = {users: d.users || [], unlinked: [], projects: []};
  }
  render();
  loadPicFlights();
}

// The admin sections (Unlinked crew names, Approval queue, Qualification types) are tabs next to People, one on
// screen at a time; the tab is kept in the URL (?tab=) so Back returns to it.
let pageTab = new URLSearchParams(location.search).get('tab') || 'people';
// The table's search, filters, sort, page and the open person (with its tab) are in the URL as well.
// An old link to the Edit person dialog from the person page (?edit_person=<id>) opens that page, where Edit person is.
if (+new URLSearchParams(location.search).get('edit_person')) location.replace(`/people/${+new URLSearchParams(location.search).get('edit_person')}`);
function paintPageTabs(open) {
  const sections = [['people', 'People', $('peopleCard')], ['supervision', 'Supervision', $('supervisionSection'), supervisionGroups().length],
    ['unlinked', 'Unlinked crew names', $('unlinkedCard'), open],
    ['approvals', 'Approval queue', $('approvalSection'), pendingQualifications.filter(s => !aqHeld.has(s.id)).length],
    ['types', 'Qualification types', $('typesSection')], ['profile-options', 'Profile options', $('profileOptionsSection')]].filter(([, , el]) => el === $('peopleCard') || !el.hidden);
  // a tab that is not there (yet: the data is still loading) shows People, but stays asked for in the URL
  const current = sections.some(t => t[0] === pageTab) ? pageTab : 'people';
  window.pageTabs($('pageTabs'), sections.map(([key, label, , count]) => [key, label, count]), current, key => {
    pageTab = key;
    const url = new URL(location.href);
    if (key === 'people') url.searchParams.delete('tab'); else url.searchParams.set('tab', key);
    history.pushState(history.state, '', url);
    render();
  });
  if (sections.length > 1) for (const [key, , el] of sections) el.hidden = key !== current;
  window.tabsHead($('pageTabs'), sections.find(t => t[0] === current)[2]);
}
window.addEventListener('popstate', () => {
  const p = new URLSearchParams(location.search);
  pageTab = p.get('tab') || 'people';
  aqKind = AQ_KINDS.includes(p.get('kind')) ? p.get('kind') : '';
  aqQuery = p.get('q') || ''; aqOpen = +p.get('open') || 0;
  ahReadUrl(p);
  readPersonUrl(p);
  render();
});
// No Edit mode (UI rule, TECHNICAL.md#ui-rule): the list is the same for everyone; a row opens the person page.
// Administrators get the Edit person dialog (tabs per part of the person, each with its own Edit, ⋯ for the rare
// account actions), Add user and Manage ▾, and the admin page tabs (always shown to them). The server checks every change as before.
function render() {
  const admin = !!(me && me.is_admin);
  // the tab stays while it is open (the last decision does not jump to People)
  $('approvalSection').hidden = !admin;  // also with nothing waiting: Decided shows the history
  $('typesSection').hidden = !admin;
  $('profileOptionsSection').hidden = !admin || !profileOn;
  // Supervision: admins see everyone, a supervisor the people they supervise (their profiles are People columns)
  $('supervisionSection').hidden = !supervisionGroups().length;
  if (!$('supervisionSection').hidden) renderSupervision();
  const open = admin ? people.unlinked.length : 0;
  $('addUserBtn').hidden = !admin;
  $('manageWrap').hidden = !admin && !showsRoles();  // a supervisor: only Download profiles
  document.querySelectorAll('#manageMenu .admin-item').forEach(el => { el.hidden = !admin; });
  $('manageDownload').hidden = !showsRoles();
  $('manageProfileImport').hidden = !admin || !profileOn;
  paintDirFilters();
  $('unlinkedCard').hidden = !open;
  $('showExternalLabel').hidden = !people.users.some(u => u.is_external);
  paintPageTabs(open);
  if (selectedPerson && me && !admin) { location.replace(`/people/${selectedPerson}`); return; }  // ?person=<id>: its page
  $('peopleHint').textContent = admin
    ? 'Click a row for the person page; Edit in the row (or Edit person on that page) opens the person: Details (account), Profile, Qualifications, API keys and Aliases. The Edit button follows the tab: Edit account, Edit profile or Edit aliases (a click on a value opens it there too); ⋯ has password, sign-in, merge and remove. Users submit their own evidence on My account. Removing a user keeps their uploaded logs. Flights, hours and last flight are as PIC within the flight filters. Columns adds profile fields (research / work, supervisors, expected end, number, last confirmed); Everyone is listed; Filters → Only with flights hides people without logs, paper records or qualifications. Incomplete: people who still have to fill in (part of) their profile, asked at their next sign-in.'
    : showsRoles() ? 'Flights, hours and last flight are as PIC within the shared flight filters. You see the full profiles of the people you supervise (Columns adds their supervisors, expected end and GitHub; Manage ▾ downloads them). Click a person for their pilot page.'
    : 'Flights, hours and last flight are as PIC within the shared flight filters. Click a person for their pilot page.';
  if (admin) {
    $('newProject').innerHTML = '<option value="">No default</option>' + (people.projects || []).filter(p => !p.archived).map(p =>
      `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    for (const key of [...unlinkedTicks]) if (!people.unlinked[+key]) unlinkedTicks.delete(key);
    $('unlinked').innerHTML = people.unlinked.map((e, i) => `<tr><td class="chk"><input type="checkbox" aria-label="Select ${esc(e.name)}"
      ${unlinkedTicks.has(String(i)) ? 'checked' : ''} onchange="tickUnlinked('${i}', this.checked)"></td><td>${esc(e.name)}</td><td>${e.count}×</td></tr>`).join('')
      || '<tr><td colspan="3" class="mute">Everything is linked.</td></tr>';
    paintUnlinkedBar();
    renderQueue();
    renderTypes();
  }
  renderDirectory();
  syncPersonDialog();
}
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  profileOn = !!d.person_profile;
  mailOn = !!d.email;
  $('newSendMailBox').hidden = !mailOn;
  if (profileOn && me.is_admin) loadProfileOptions();
  if (profileOn) loadProfileList();
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  load();
});
window.addEventListener('flightfilterschange', renderFlightViews);
