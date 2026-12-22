// What this browser remembers of the last /api/me (localStorage), so the menu and the first data requests of a page do
// not wait for it: who is an administrator, which parts of the site are on, the menu entries of modules.
// theme-start.js keeps it up to date.
window.Remembered = (() => {
  const ADMIN = 'logdbAdmin';
  const TRAINING = 'logdbTraining';
  const DOCUMENTS = 'logdbDocuments';
  const SAFETY = 'logdbSafety';
  const UPLOAD = 'logdbCanUpload';
  const MODULE_NAV = 'logdbModuleNav';  // menu entries of optional modules (LOGDB_MODULES)
  const LOGBOOK = 'logdbLogbook';  // '0': nothing in this user's logbook yet (no log or paper record in their projects)

  // localStorage can be blocked: then nothing is remembered and every page starts with the defaults
  function get(key) {
    try {
      return localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (error) {}
  }

  function forget(keys) {
    try {
      keys.forEach(key => localStorage.removeItem(key));
    } catch (error) {}
  }

  function moduleNav() {
    try {
      const items = JSON.parse(get(MODULE_NAV) || '[]');
      if (!Array.isArray(items)) return [];
      return items.filter(item => item && typeof item.href === 'string' && item.href.startsWith('/'));
    } catch (error) {
      return [];
    }
  }

  // me: the answer of /api/me
  function save(me) {
    const flag = isOn => isOn ? '1' : '0';
    set(ADMIN, flag(me.user && me.user.is_admin));
    set(TRAINING, flag(me.training));
    set(DOCUMENTS, flag(me.documents));
    set(SAFETY, flag(me.safety));
    set(MODULE_NAV, JSON.stringify(me.module_nav || []));
    set(UPLOAD, flag(me.can_upload !== false));
    set(LOGBOOK, flag(me.logbook !== false));
  }

  return {
    isAdmin: () => get(ADMIN) === '1',
    hasTraining: () => get(TRAINING) === '1',
    hasDocuments: () => get(DOCUMENTS) === '1',
    hasSafety: () => get(SAFETY) === '1',
    // unknown (not signed in yet): the full menu, and Upload
    canUpload: () => get(UPLOAD) !== '0',
    hasLogbook: () => get(LOGBOOK) !== '0',
    moduleNav,
    save,
    forgetAtSignOut: () => forget([ADMIN, TRAINING, UPLOAD, MODULE_NAV, LOGBOOK]),
    forgetWhenSignedOut: () => forget([ADMIN, TRAINING, DOCUMENTS, SAFETY, MODULE_NAV, LOGBOOK]),
  };
})();
