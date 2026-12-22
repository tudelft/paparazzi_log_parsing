// Fits the header to the window: when the menu would have to scroll (which hides items such as Directory) the header
// gets one class after the other until everything fits. Measured, not fixed breakpoints, because the menu depends on
// the features that are on and on the user.
// From theme-base.js: whenParsed().
whenParsed(() => {
  const STEPS = [
    'header-compact',  // shorter site name, icon-only filter, Download and Upload
    'header-icon',  // the name menu as an icon: one row still saves height (landscape phones)
    'header-wrap',  // the menu on its own row
    'header-tight',  // phones: the menu items closer together
  ];
  const SAME_ROW_PX = 12;
  const header = document.querySelector('body > header');
  if (!header) return;

  // Everything but the menu (site name, buttons, name menu) on one row
  function isRestOnOneRow(nav) {
    const middles = [...header.children]
      .filter(element => element !== nav && element.offsetWidth && !element.classList.contains('sr-only'))
      .map(element => element.getBoundingClientRect())
      .map(box => box.top + box.height / 2);
    return !middles.length || Math.max(...middles) - Math.min(...middles) < SAME_ROW_PX;
  }

  function isFitting() {
    const nav = document.getElementById('nav');
    const isWide = element => element.scrollWidth > element.clientWidth + 1;
    return (!nav || !isWide(nav)) && !isWide(header) && isRestOnOneRow(nav);
  }

  let isQueued = false;

  function fit() {
    isQueued = false;
    header.classList.remove(...STEPS);
    for (const step of STEPS) {
      if (isFitting()) return;
      header.classList.add(step);
    }
  }

  function fitLater() {
    if (isQueued) return;
    isQueued = true;
    requestAnimationFrame(fit);
  }

  window.addEventListener('resize', fitLater);
  // the menu, buttons and user name arrive after /api/me; watch for them (not for our own class changes)
  new MutationObserver(fitLater).observe(header, {childList: true, subtree: true, characterData: true});
  if (document.fonts) document.fonts.ready.then(fitLater);
  fitLater();
});
