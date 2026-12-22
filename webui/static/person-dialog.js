// The Edit person dialog (administrators) of People: the Edit button of a row, ?person=<id>&ptab=<tab>. On the person
// page (detail.html, through EditDialogs.personPage) its tabs are page tabs instead: attach and show. The server checks
// every change. This file is what the pages call; the dialog is in the other person-*.js files, loaded before it:
//   style; state (person, tab, requests), autofill; forms (the small dialogs)
//   account, account-edit, profile, profile-edit, aliases, keys: the tabs and their Edit dialogs
//   panel (heading, tabs, Edit button), more-menu (⋯), sign-in, merge, sso-move: the actions of ⋯
// Options of open, attach and more:
//   people(), me(), profileOn, mailOn
//   tab: the tab to open
//   reload(): after a change the page reads its data again; people() then has the new state
//   tabChanged(tab), closed(), profileSaved()
//   select(id): the dialog shows another person, or none (null)
//   page: true on the person's own page: no Pilot page link; Remove user and Merge leave it
window.PersonDialog = (() => {
  const $ = id => document.getElementById(id);

  // ---- The dialog on People

  function open(id, options = {}) {
    PersonState.usePage(options);
    if (PersonState.personId !== id) {
      PersonProfile.forget();
      PersonKeys.forgetTicks();
      $('setupBox').hidden = true;
    }
    PersonState.personId = id;
    PersonState.tab = options.tab || 'details';
    PersonPanel.render();
  }

  function close() {
    if ($('personDialog').open) $('personDialog').close();
  }

  // What is open; null: nothing
  const current = () => $('personDialog').open ? {id: PersonState.personId, tab: PersonState.tab} : null;

  // The ⋯ of a row: [[label, run, isDanger]]; also needs the option edit(id), which opens Edit person (where a new
  // setup link shows)
  function more(id, options = {}) {
    PersonState.usePage(options);
    const user = PersonState.find(id);
    return user ? PersonMoreMenu.actions(user, true) : [];
  }

  // ---- The person page: attach once, then show a tab in a card of the page

  // Extra options: more (the page header, where ⋯ goes), notices (where the setup link and errors go) and changed()
  // (after a change). True when the tabs can be shown.
  function attach(id, options = {}) {
    PersonState.usePage(options);
    PersonState.personId = id;
    options.more?.append($('pdMoreWrap'));
    options.notices?.append($('pdErr'), $('setupBox'));
    document.addEventListener('keydown', PersonMoreMenu.closeOnEscape);
    const user = PersonState.me?.is_admin && PersonState.shown();
    if (user) PersonMoreMenu.render(user);
    return !!user;
  }

  function show(tab, target) {
    if (PersonState.options.target !== target) {
      target.classList.add('pd-embedded');
      target.addEventListener('click', PersonPanel.editClicked);
    }
    PersonState.options.target = target;
    PersonState.tab = tab;
    PersonPanel.render();
  }

  // The tabs this person has (details, profile, qualifications, api, aliases) and the number of pending qualifications
  const tabs = id => PersonState.tabsOf(PersonState.find(id));
  const pending = id =>
    (PersonState.find(id)?.qualifications?.items || []).filter(item => item.status === 'pending').length;

  return {
    attach, close, current, more, open, pending, show, tabs,
    noAutofill: PersonAutofill.off,  // the other forms of People
    showSetup: PersonSignIn.showSetup,  // Add user
  };
})();
