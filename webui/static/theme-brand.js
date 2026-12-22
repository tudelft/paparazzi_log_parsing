// The site logo (LOGDB_SITE_LOGO), else its name, at the left of the header and in the card of the sign-in pages.
// From theme-base.js: SITE, isSignInPage(). From theme-footer.js: SiteFooter.logoImage().
window.SiteBrand = (() => {
  // Leads to the Home page. The page's own <h1> stays for screen readers and for pages that change it.
  function paintHeader() {
    const header = document.querySelector('body > header');
    const heading = header && header.querySelector('h1');
    if (!heading || header.querySelector('.site-brand')) return;
    const link = document.createElement('a');
    link.className = 'site-brand';
    link.href = '/home';
    link.title = `${SITE.name} · Home`;
    link.append(logoOrName());
    heading.classList.add('sr-only');
    heading.before(link);
  }

  function logoOrName() {
    if (!SITE.logo) {
      const name = document.createElement('span');
      name.textContent = SITE.name;
      return name;
    }
    const image = SiteFooter.logoImage(SITE.logo.night);  // the header is dark in day and night mode
    image.alt = SITE.name;
    return image;
  }

  function paintSignInCard() {
    const heading = document.querySelector('[data-site-heading]');
    if (!heading) return;
    if (!SITE.logo) {
      heading.textContent = SITE.name;
      return;
    }
    const {logoImage} = SiteFooter;
    heading.replaceChildren(logoImage(SITE.logo.name, 'day'), logoImage(SITE.logo.night, 'night'));
    heading.classList.add('site-logo');
    heading.setAttribute('aria-label', SITE.name);
  }

  function paint() {
    paintHeader();
    paintSignInCard();
    for (const element of document.querySelectorAll('[data-site-name]')) element.textContent = SITE.name;
    if (isSignInPage() && !document.title.endsWith(SITE.name)) document.title += ' - ' + SITE.name;
  }

  return {paint};
})();
