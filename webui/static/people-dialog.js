let selectedPerson = null, selectedTab = 'details';  // the person in the Edit person dialog (person-dialog.js) and its tab
// The person in the Edit person dialog (?person=<id>&ptab=<tab> in the URL, so Back returns to the same view).
function personUrl(push) {
  const url = new URL(location.href);
  if (selectedPerson) url.searchParams.set('person', selectedPerson); else url.searchParams.delete('person');
  if (selectedPerson && selectedTab !== 'details') url.searchParams.set('ptab', selectedTab); else url.searchParams.delete('ptab');
  if (url.href !== location.href) history[push ? 'pushState' : 'replaceState'](history.state, '', url);
}
function selectPerson(id, tab = 'details') {
  selectedPerson = id;
  selectedTab = tab;
  if (pageTab !== 'people') {  // e.g. Edit in the Approval queue: the person opens on People; Back returns to the queue
    pageTab = 'people';
    const url = new URL(location.href);
    url.searchParams.delete('tab');
    history.pushState(history.state, '', url);
  }
  personUrl(true);
  render();
}
// A row opens the person page for everyone (as on Projects); the Edit button of a row (administrators) opens the Edit
// person dialog over this list, as Edit person does on the person page; its ⋯ the rare actions of Edit person's ⋯.
$('directoryPeople').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  if (e.target.closest('[data-row-edit]')) { selectPerson(+tr.dataset.id); return; }
  const more = e.target.closest('[data-row-more]');
  if (more) { EditDialogs.more('person', +tr.dataset.id, more, {...personOptions(), edit: id => selectPerson(id)}); return; }
  if (e.target.closest('a, button, input, select')) return;
  if (e.metaKey || e.ctrlKey) window.open(`/people/${tr.dataset.id}`, '_blank'); else location.href = `/people/${tr.dataset.id}`;
});
// The dialog follows selectedPerson and selectedTab (also after Back); it re-reads the list after each change.
// Password managers fill in the administrator's own login: People's dialogs are told to leave their fields alone.
PersonDialog.noAutofill($('addUser'));
document.querySelectorAll('dialog form.dialog-fields').forEach(PersonDialog.noAutofill);
const personOptions = () => ({people: () => people, me: () => me, profileOn, mailOn, reload: load});
function syncPersonDialog() {
  const now = PersonDialog.current();
  if (!me?.is_admin || !selectedPerson) { if (now) PersonDialog.close(); return; }
  if (now && now.id === selectedPerson && now.tab === selectedTab) return;
  PersonDialog.open(selectedPerson, {tab: selectedTab, ...personOptions(),
    tabChanged: tab => { selectedTab = tab; personUrl(false); },
    select: id => { selectedPerson = id; selectedTab = 'details'; personUrl(false); },
    closed: () => { if (selectedPerson) { selectedPerson = null; personUrl(true); render(); } },
    profileSaved: loadProfileList});
}
