// The page of a person, for administrators: the tabs of the Edit person dialog as tabs of the page
// (EditDialogs.personPage, person-dialog.js). Account, Profile, Qualifications (pending submissions, evidence and
// their actions), API keys and Aliases, each in one card with its own Edit button; ⋯ in the header has the rare
// account actions. Nobody else gets them: /api/admin/people is for administrators, and the server checks every change.
// From detail-state.js: DetailState, $. From edit-dialogs.js: EditDialogs. From detail-info.js and detail-tabs.js
// (later): DetailInfo, DetailTabs.
window.DetailPersonTabs = (() => {
  const state = DetailState;

  const TABS = {  // tab of the page: its tab in the dialog and its label
    account: {dialogTab: 'details', label: 'Account'},
    profile: {dialogTab: 'profile', label: 'Profile'},
    qualifications: {dialogTab: 'qualifications', label: 'Qualifications'},
    api: {dialogTab: 'api', label: 'API keys'},
    aliases: {dialogTab: 'aliases', label: 'Aliases'},
  };

  let dialog = null;  // the dialog on this page: {tabs, pending, show}
  let shownTab = '';

  const isAvailable = () => !!dialog;

  // onSaved(): after a change of the person
  async function add(onSaved) {
    if (state.kind !== 'people' || !state.data.all) return;
    const options = {more: $('personMore'), notices: $('personNotices'), saved: onSaved};
    try {
      dialog = await EditDialogs.personPage(state.itemId, options);
    } catch (error) {
      console.error('person tabs', error);
    }
    if (!dialog) return;
    const pane = document.createElement('section');
    pane.className = 'card off-tab';
    pane.id = 'personPane';
    $('moduleCards').before(pane);
    DetailInfo.draw();  // the Overview's Account details are now the Account tab
    DetailTabs.draw();
  }

  function labelHtml(tab) {
    const pendingCount = dialog.pending();
    if (tab !== 'qualifications' || !pendingCount) return TABS[tab].label;
    return `${TABS[tab].label} <span class="tab-pending">· ${pendingCount} pending</span>`;
  }

  // As [key, HTML of the label]
  function tabs() {
    if (!dialog) return [];
    const available = dialog.tabs();
    return Object.keys(TABS)
      .filter(tab => available.includes(TABS[tab].dialogTab))
      .map(tab => [tab, labelHtml(tab)]);
  }

  // Shows the tab in the card, when it is one of these
  function show(tab) {
    const pane = $('personPane');
    if (!pane) return;
    if (!TABS[tab]) {
      shownTab = '';
      return;
    }
    pane.dataset.pane = tab;
    if (shownTab === tab) return;
    shownTab = tab;
    dialog.show(TABS[tab].dialogTab, pane);
  }

  return {add, isAvailable, show, tabs};
})();
