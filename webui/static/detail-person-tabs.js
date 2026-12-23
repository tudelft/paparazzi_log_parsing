// The admin tabs of a person page.
// People, for administrators: the tabs of the Edit person dialog as tabs of the page (edit-dialogs.js →
// person-dialog.js): Account, Profile, Qualifications (pending submissions, evidence and their actions), API keys and
// Aliases, each in one card with its own Edit button; ⋯ in the header has the rare account actions. Nobody else gets
// them (/api/admin/people is for administrators; the server checks every change).
const PERSON_TABS = {account: ['details', 'Account'], profile: ['profile', 'Profile'],
  qualifications: ['qualifications', 'Qualifications'], api: ['api', 'API keys'], aliases: ['aliases', 'Aliases']};
let personAdmin = null, personShown = '';
async function personAdminTabs() {
  if (KIND !== 'people' || !D.all) return;
  personAdmin = await EditDialogs.personPage(ITEM_ID, {more: $('personMore'), notices: $('personNotices'), saved: loadItem})
    .catch(e => { console.error('person tabs', e); return null; });
  if (!personAdmin) return;
  const el = document.createElement('section');
  el.className = 'card off-tab'; el.id = 'personPane';
  $('moduleCards').before(el);
  renderInfo();  // the Overview's Account details are now the Account tab
  renderTabs();
}
function personTabList() {
  if (!personAdmin) return [];
  const have = personAdmin.tabs(), pending = personAdmin.pending();
  return Object.entries(PERSON_TABS).filter(([, [key]]) => have.includes(key)).map(([tab, [, label]]) =>
    [tab, tab === 'qualifications' && pending ? `${label} <span class="tab-pending">· ${pending} pending</span>` : label]);
}
function showPersonTab(cur) {
  const pane = $('personPane');
  if (!pane) return;
  if (!PERSON_TABS[cur]) { personShown = ''; return; }
  pane.dataset.pane = cur;
  if (personShown !== cur) { personShown = cur; personAdmin.show(PERSON_TABS[cur][0], pane); }
}
