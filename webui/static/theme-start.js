// Draws the header and footer of the page: at once with what the browser remembers, and again when /api/me is there.
// From theme-base.js: isSignInPage(), whenParsed(), loadThemeScript(). From theme-remembered.js: Remembered.
// Also SiteBrand, SiteNav, HeaderActions, SiteFooter, ViewAsBar and FilterPanel, each in the file of that name.
(() => {
  const PREFLIGHT_DELAY_MS = 1500;  // after the page's own dialogs (e.g. an email link)
  let version = null;  // webui_version of /api/me; the answer can come just before the first drawing below

  window.logout = async function () {
    Remembered.forgetAtSignOut();
    await fetch('/logout', {method: 'POST'});
    location.href = '/login';
  };

  // The user's flights without a pre-flight inspection: asked when they open the site
  async function askPreflight(userId) {
    try {
      if (!window.Preflight) await loadThemeScript('/preflight.js');
      await window.Preflight.visit(userId);
    } catch (error) {}
  }

  function shouldAskPreflight(me) {
    const isAsked = new URLSearchParams(location.search).has('preflight');
    return !me.viewing_as_by && me.logbook !== false && !isAsked;
  }

  async function loadMe() {
    const response = await fetch('/api/me');
    if (response.status === 401) {
      Remembered.forgetWhenSignedOut();
      return;
    }
    if (!response.ok) throw new Error(`Could not load account and Web UI version (${response.status})`);
    const me = await response.json();
    version = me.webui_version;
    whenParsed(() => SiteFooter.paint(version));
    whenParsed(() => ViewAsBar.paint(me.viewing_as_by, me.user));
    if (shouldAskPreflight(me)) whenParsed(() => setTimeout(() => askPreflight(me.user?.id), PREFLIGHT_DELAY_MS));
    Remembered.save(me);
    whenParsed(FilterPanel.updateVisibility);
    HeaderActions.paintUpload();
    SiteNav.paint();
  }

  whenParsed(() => {
    SiteBrand.paint();
    SiteNav.paint();
    if (isSignInPage()) return;
    HeaderActions.paint();
    SiteFooter.paint(version);
  });

  if (!isSignInPage()) {
    loadMe().catch(error => console.warn('Could not load account and Web UI version:', error));
  }
})();
