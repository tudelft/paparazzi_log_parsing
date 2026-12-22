// Edit person (administrators): the tabbed dialog of person-*.js, loaded when first needed (People loads it itself).
// On the person page: Save reloads the page, Remove user goes to People, Merge to the account kept.
// From edit-server.js: EditServer.
window.EditPerson = (() => {
  // The person-*.js files in order, as in people.html: the browser fetches them together and runs them one by one.
  const PARTS = ['style', 'state', 'autofill', 'forms', 'account', 'account-edit', 'profile', 'profile-edit',
    'aliases', 'keys', 'panel', 'more-menu', 'sign-in', 'merge', 'sso-move', 'dialog'];
  // The qualification-*.js files, which /qualifications.js joins
  const QUALIFICATION_PARTS = ['qr', 'row', 'covers', 'evidence', 'upload', 'admin'];
  let loading = null;

  const capitalised = word => word[0].toUpperCase() + word.slice(1);
  // The global that <prefix>-<part>.js gives: person-sso-move.js gives PersonSsoMove
  const globalOf = (prefix, part) => capitalised(prefix) + part.split('-').map(capitalised).join('');

  // Only the missing ones, so that another try after a failure does not add a dialog twice
  async function loadMissing() {
    const missing = (prefix, parts) => parts.filter(part => !window[globalOf(prefix, part)])
      .map(part => `/${prefix}-${part}.js`);
    await Promise.all(missing('qualification', QUALIFICATION_PARTS).map(EditServer.loadScript));
    if (!window.QualificationManager) await EditServer.loadScript('/qualifications.js');
    await Promise.all(missing('person', PARTS).map(EditServer.loadScript));
  }

  function load() {
    loading ||= loadMissing().finally(() => { loading = null; });
    return loading;
  }

  // What PersonDialog needs on the person page; readAgain() renews its people
  async function pageOptions() {
    await load();
    const [meData, list] = await Promise.all([EditServer.read('/api/me'), EditServer.read('/api/admin/people')]);
    let people = list;
    const options = {
      people: () => people,
      me: () => meData.user,
      profileOn: !!meData.person_profile,
      mailOn: !!meData.email,
      page: true,
    };
    const readAgain = async () => { people = await EditServer.read('/api/admin/people'); };
    return {options, readAgain};
  }

  async function open(id, {saved, closed}) {
    const {options, readAgain} = await pageOptions();
    const reload = async () => {
      await readAgain();
      await saved?.();
    };
    PersonDialog.open(id, {...options, reload, closed});
  }

  async function actions(id, options) {
    await load();
    return PersonDialog.more(id, options);
  }

  // The person page's admin tabs (Account, Profile, Qualifications, API keys, Aliases): the tabs of the dialog in a
  // card of the page. Gives {tabs(), pending(), show(tab, target)}, or null when this user may not see them; saved()
  // runs after a change (the page reads its data again).
  async function attach(id, {more, notices, saved}) {
    const {options, readAgain} = await pageOptions();
    const isAttached = PersonDialog.attach(id, {...options, more, notices, reload: readAgain, changed: saved});
    if (!isAttached) return null;
    return {
      tabs: () => PersonDialog.tabs(id),
      pending: () => PersonDialog.pending(id),
      show: PersonDialog.show,
    };
  }

  return {actions, attach, open};
})();
