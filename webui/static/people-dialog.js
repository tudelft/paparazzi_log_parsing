// The Edit person dialog on the People page: which person is open (?person=<id>&ptab=<tab> in the URL, so Back returns
// to the same view), and the clicks on the rows of the table.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From people-profiles.js: PeopleProfiles.
// From person-dialog.js: PersonDialog. From edit-dialogs.js: EditDialogs.
window.PeopleDialog = (() => {
  const state = PeopleState;
  const TABS = ['profile', 'qualifications', 'api', 'aliases'];  // besides Details

  function readUrl(params) {
    const tab = params.get('ptab');
    state.personId = Number(params.get('person')) || null;
    state.personTab = TABS.includes(tab) ? tab : 'details';
  }

  function saveUrl(isNewStep) {
    const hasOtherTab = state.personId && state.personTab !== 'details';
    state.saveInUrl({person: state.personId, ptab: hasOtherTab ? state.personTab : ''}, isNewStep);
  }

  function select(id, tab = 'details') {
    state.personId = id;
    state.personTab = tab;
    // E.g. Edit in the Approval queue: the person opens on People; Back returns to the queue
    PeoplePage.showPeopleTab();
    saveUrl(true);
    PeoplePage.render();
  }

  // ---- The dialog follows the person and tab chosen (also after Back); it reads the list again after each change

  const pageOptions = () => ({
    people: () => state.people,
    me: () => state.me,
    profileOn: state.profileOn,
    mailOn: state.mailOn,
    reload: PeoplePage.load,
  });

  function changeTab(tab) {
    state.personTab = tab;
    saveUrl(false);
  }

  function changePerson(id) {
    state.personId = id;
    state.personTab = 'details';
    saveUrl(false);
  }

  function closed() {
    if (!state.personId) return;
    state.personId = null;
    saveUrl(true);
    PeoplePage.render();
  }

  function sync() {
    const open = PersonDialog.current();
    if (!state.isAdmin() || !state.personId) {
      if (open) PersonDialog.close();
      return;
    }
    if (open && open.id === state.personId && open.tab === state.personTab) return;
    PersonDialog.open(state.personId, {
      tab: state.personTab,
      ...pageOptions(),
      tabChanged: changeTab,
      select: changePerson,
      closed,
      profileSaved: PeopleProfiles.load,
    });
  }

  // ---- The rows: a click opens the person page for everyone (as on Projects); for administrators Edit opens the
  // dialog over the list, and ⋯ has its rare actions

  function openPage(id, isNewWindow) {
    if (isNewWindow) window.open(`/people/${id}`, '_blank');
    else location.href = `/people/${id}`;
  }

  $('directoryPeople').addEventListener('click', event => {
    const row = event.target.closest('tr[data-id]');
    if (!row) return;
    const id = Number(row.dataset.id);
    if (event.target.closest('[data-row-edit]')) {
      select(id);
      return;
    }
    const moreButton = event.target.closest('[data-row-more]');
    if (moreButton) {
      EditDialogs.more('person', id, moreButton, {...pageOptions(), edit: personId => select(personId)});
      return;
    }
    if (event.target.closest('a, button, input, select')) return;
    openPage(id, event.metaKey || event.ctrlKey);
  });

  // Password managers fill in the administrator's own login: the page's dialogs are told to leave their fields alone
  PersonDialog.noAutofill($('addUser'));
  document.querySelectorAll('dialog form.dialog-fields').forEach(PersonDialog.noAutofill);

  return {readUrl, saveUrl, select, sync};
})();
