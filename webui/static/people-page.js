// The People page: loads the data, draws the parts and switches between the tabs. Loaded last.
// From people-state.js: PeopleState, $; the other people-*.js files draw their own part.
// From the theme: pageTabs, tabsHead.
// No Edit mode (UI rule, TECHNICAL.md#ui-rule): the list is the same for everyone and a row opens the person page.
// Administrators get the Edit person dialog, Add user, Manage ▾ and the other tabs. The server checks every change.
window.PeoplePage = (() => {
  const state = PeopleState;
  const HINTS = {
    admin: 'Click a row for the person page; Edit in the row (or Edit person on that page) opens the person: '
      + 'Details (account), Profile, Qualifications, API keys and Aliases. The Edit button follows the tab: '
      + 'Edit account, Edit profile or Edit aliases (a click on a value opens it there too); '
      + '⋯ has password, sign-in, merge and remove. Users submit their own evidence on My account. '
      + 'Removing a user keeps their uploaded logs. '
      + 'Flights, hours and last flight are as PIC within the flight filters. '
      + 'Columns adds profile fields (research / work, supervisors, expected end, number, last confirmed); '
      + 'Everyone is listed; Filters → Only with flights hides people without logs, paper records or qualifications. '
      + 'Incomplete: people who still have to fill in (part of) their profile, asked at their next sign-in.',
    supervisor: 'Flights, hours and last flight are as PIC within the shared flight filters. '
      + 'You see the full profiles of the people you supervise '
      + '(Columns adds their supervisors, expected end and GitHub; Manage ▾ downloads them). '
      + 'Click a person for their pilot page.',
    other: 'Flights, hours and last flight are as PIC within the shared flight filters. '
      + 'Click a person for their pilot page.',
  };
  let tab = state.urlParam('tab') || 'people';

  // ---- Loading

  // Gives the text of what failed ('' when all is loaded)
  async function loadForAdmin() {
    // At the same time: one after the other they add up. A failure of the last two still shows the people.
    const [response, rest] = await Promise.all([
      fetch('/api/admin/people'),
      Promise.all([state.request('/api/admin/qualification-types'), PeopleQueueState.load()]).catch(error => error),
    ]);
    if (!response.ok) return 'Could not load people.';
    state.people = await response.json();
    if (rest instanceof Error) return rest.message;
    const [{types}, pending] = rest;
    state.types = types;
    state.pending = pending;
    return '';
  }

  async function loadDirectory() {
    const data = await state.request('/api/people-directory');
    state.people = {users: data.users || [], unlinked: [], projects: []};
    return '';
  }

  async function load() {
    const failure = await (state.isAdmin() ? loadForAdmin() : loadDirectory())
      .catch(error => `Could not load people: ${error.message}`);
    state.showError('load', failure);
    if (failure) return;
    render();
    PeopleFlights.load();
  }

  // ---- The tabs: one part on screen at a time, kept in the URL (?tab=) so Back returns to it

  const TABS = [
    {key: 'people', label: 'People', partId: 'peopleCard'},
    {key: 'supervision', label: 'Supervision', partId: 'supervisionSection',
      count: () => PeopleSupervision.groups().length},
    {key: 'unlinked', label: 'Unlinked crew names', partId: 'unlinkedCard', count: () => state.people.unlinked.length},
    {key: 'approvals', label: 'Approval queue', partId: 'approvalSection',
      count: () => PeopleQueueState.waiting().length},
    {key: 'types', label: 'Qualification types', partId: 'typesSection'},
    {key: 'profile-options', label: 'Profile options', partId: 'profileOptionsSection'},
  ];

  function openTab(key) {
    tab = key;
    state.pushUrl(state.urlWith({tab: key === 'people' ? '' : key}));
  }

  function showPeopleTab() {
    if (tab !== 'people') openTab('people');
  }

  // The parts this viewer has are not hidden at this point (see render)
  function paintTabs() {
    const shown = TABS.filter(({key, partId}) => key === 'people' || !$(partId).hidden);
    // A tab that is not there (yet: the data is still loading) shows People, but stays asked for in the URL
    const current = shown.find(({key}) => key === tab) || TABS[0];
    const tabs = shown.map(({key, label, count}) => [key, label, count?.()]);
    window.pageTabs($('pageTabs'), tabs, current.key, key => {
      openTab(key);
      render();
    });
    if (shown.length > 1) {
      for (const {key, partId} of shown) $(partId).hidden = key !== current.key;
    }
    window.tabsHead($('pageTabs'), $(current.partId));
  }

  // ---- Drawing

  function showParts(isAdmin) {
    $('approvalSection').hidden = !isAdmin;  // also with nothing waiting: Decided shows the history
    $('typesSection').hidden = !isAdmin;
    $('profileOptionsSection').hidden = !isAdmin || !state.profileOn;
    $('supervisionSection').hidden = !PeopleSupervision.groups().length;
    $('unlinkedCard').hidden = !isAdmin || !state.people.unlinked.length;
    $('showExternalLabel').hidden = !state.people.users.some(user => user.is_external);
  }

  function showActions(isAdmin) {
    const canDownload = PeopleColumns.showsProfiles();
    $('addUserBtn').hidden = !isAdmin;
    $('manageWrap').hidden = !isAdmin && !canDownload;  // a supervisor: only Download profiles
    document.querySelectorAll('#manageMenu .admin-item').forEach(item => {
      item.hidden = !isAdmin;
    });
    $('manageDownload').hidden = !canDownload;
    $('manageProfileImport').hidden = !isAdmin || !state.profileOn;
  }

  function hintText(isAdmin) {
    if (isAdmin) return HINTS.admin;
    return PeopleColumns.showsProfiles() ? HINTS.supervisor : HINTS.other;
  }

  function render() {
    const isAdmin = state.isAdmin();
    showParts(isAdmin);
    if (!$('supervisionSection').hidden) PeopleSupervision.render();
    showActions(isAdmin);
    PeopleFilters.paint();
    paintTabs();
    if (state.personId && state.me && !isAdmin) {  // ?person=<id> of someone who cannot edit: the person page
      location.replace(`/people/${state.personId}`);
      return;
    }
    $('peopleHint').textContent = hintText(isAdmin);
    if (isAdmin) {
      PeopleAddUser.fillProjects();
      PeopleUnlinked.render();
      PeopleQueue.render();
      PeopleTypes.render();
    }
    PeopleTable.render();
    PeopleDialog.sync();
  }

  window.addEventListener('popstate', () => {
    const params = new URLSearchParams(location.search);
    tab = params.get('tab') || 'people';
    PeopleQueueState.readUrl(params);
    PeopleFilters.readUrl(params);
    render();
  });

  // ---- Start

  // An old link to the Edit person dialog from the person page: opens that page, where Edit person is now
  const oldPersonId = Number(state.urlParam('edit_person'));
  if (oldPersonId) location.replace(`/people/${oldPersonId}`);

  async function start() {
    let data;
    try {
      data = await state.request('/api/me');
    } catch (error) {
      state.showError('load', `Could not load your account: ${error.message}`);
      return;
    }
    state.me = data.user;
    state.profileOn = !!data.person_profile;
    state.mailOn = !!data.email;
    $('newSendMailBox').hidden = !state.mailOn;
    if (state.profileOn && state.me.is_admin) PeopleProfileOptions.load();
    if (state.profileOn) PeopleProfiles.load();
    $('who').textContent = state.me.display_name + (state.me.is_admin ? ' (admin)' : '');
    load();
  }

  return {load, render, showPeopleTab, start};
})();

PeoplePage.start();
