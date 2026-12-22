// Fit the header to the window: when the menu would have to scroll (it hides items such as Directory), first make the
// header compact (shorter site name, icon-only filter/Download/Upload), and if that is not enough give the menu its own
// row. Before that the name menu shrinks to an icon, and on phones (still too wide) the menu items move closer together. Measured, not fixed breakpoints, because the menu depends on the features that are on and on the user.
function fitHeader() {
  const header = document.querySelector('body > header');
  if (!header) return;
  const fits = () => {
    const nav = document.getElementById('nav');
    // and, once the menu has its own row, the rest (site name, buttons, name menu) on one row above it
    const rest = [...header.children].filter(el => el !== nav && el.offsetWidth && !el.classList.contains('sr-only'))
      .map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
    return (!nav || nav.scrollWidth <= nav.clientWidth + 1) && header.scrollWidth <= header.clientWidth + 1
      && (!rest.length || Math.max(...rest) - Math.min(...rest) < 12);
  };
  let queued = false;
  function fit() {
    queued = false;
    header.classList.remove('header-compact', 'header-icon', 'header-wrap', 'header-tight');
    if (fits()) return;
    header.classList.add('header-compact');
    if (fits()) return;
    header.classList.add('header-icon');  // the name menu as an icon: one row still saves height (landscape phones)
    if (fits()) return;
    header.classList.add('header-wrap');
    if (!fits()) header.classList.add('header-tight');  // phones: the menu items closer together
  }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(fit); } };
  window.addEventListener('resize', later);
  // the menu, buttons and user name arrive after /api/me; watch for them (not for our own class changes)
  new MutationObserver(later).observe(header, {childList: true, subtree: true, characterData: true});
  if (document.fonts) document.fonts.ready.then(later);
  later();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitHeader);
else fitHeader();
