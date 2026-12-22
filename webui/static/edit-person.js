// Edit person for the pages without People: loads person-*.js. From edit-*.js: EditServer.
window.EditPerson = (() => {
  const {read, script} = EditServer;
  // Edit person (administrators): the tabbed dialog of person-*.js, loaded when first needed (People loads it
  // itself). On the person page: Save reloads the page, Remove user goes to People, Merge to the account kept.
  // Its files in order (as in people.html): the browser fetches them together and runs them one after the other.
  const PERSON_FILES = ['style', 'state', 'autofill', 'forms', 'account', 'account-edit', 'profile', 'profile-edit',
    'aliases', 'keys', 'panel', 'more-menu', 'sign-in', 'merge', 'sso-move', 'dialog'];
  let personLoading = null;
  // The global that person-<part>.js gives: sso-move is PersonSsoMove
  const personGlobal = part => 'Person' + part.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join('');
  // Only the missing ones, so that another try after a failure does not add a dialog twice
  async function loadPersonFiles() {
    if (!window.QualificationManager) await script('/qualifications.js');
    const missing = PERSON_FILES.filter(part => !window[personGlobal(part)]);
    await Promise.all(missing.map(part => script(`/person-${part}.js`)));
  }
  function loadPersonDialog() {
    personLoading ||= loadPersonFiles().finally(() => { personLoading = null; });
    return personLoading;
  }
  async function openPerson(id, opts) {
    await loadPersonDialog();
    const [meData, list] = await Promise.all([read('/api/me'), read('/api/admin/people')]);
    let people = list;
    PersonDialog.open(id, {people: () => people, me: () => meData.user, profileOn: !!meData.person_profile, mailOn: !!meData.email,
      page: true, reload: async () => { people = await read('/api/admin/people'); await opts.saved?.(); }, closed: opts.closed});
  }
  // The person page's admin tabs (Account, Profile, Qualifications, API keys, Aliases): the tabs of the Edit person
  // dialog shown in a card of the page (PersonDialog.attach and .show). Returns {tabs(), pending(), show(tab, target)}, or null
  // when this user may not see them; saved() runs after a change (the page reads its data again).
  async function personPage(id, {more, notices, saved}) {
    await loadPersonDialog();
    const [meData, list] = await Promise.all([read('/api/me'), read('/api/admin/people')]);
    let people = list;
    if (!PersonDialog.attach(id, {people: () => people, me: () => meData.user, profileOn: !!meData.person_profile,
      mailOn: !!meData.email, page: true, more, notices,
      reload: async () => { people = await read('/api/admin/people'); }, changed: saved})) return null;
    return {tabs: () => PersonDialog.tabs(id), pending: () => PersonDialog.pending(id), show: PersonDialog.show};
  }
  return {openPerson, personPage, loadPersonDialog};
})();
