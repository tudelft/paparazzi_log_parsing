// Admins: Manage ▾ with the re-parse tools and the date suggestions (when there are any).
function syncEditUi() {
  const admin = !!me?.is_admin;
  $('manageWrap').hidden = !admin;
  if (admin) countDateSuggestions();
}
document.addEventListener('click', e => {
  // only this page's menus (button + .menu-pop); the header's Directory menu is handled by theme.js
  const b = e.target.closest('[aria-haspopup=menu]');
  if (b && b.nextElementSibling?.classList.contains('menu-pop')) {
    e.stopPropagation();
    const pop = b.nextElementSibling, open = pop.hidden;
    closeMenus();
    pop.hidden = !open; b.setAttribute('aria-expanded', String(open));
    if (open && pop.closest('.scroll')) {  // in the table's scroll box, which would cut it off: fixed, above when no room
      const r = b.getBoundingClientRect();
      Object.assign(pop.style, {position: 'fixed', left: 'auto', right: (innerWidth - r.right) + 'px', top: (r.bottom + 6) + 'px'});
      const h = pop.getBoundingClientRect().height;
      if (r.bottom + 6 + h > innerHeight && r.top - 6 - h > 0) pop.style.top = (r.top - 6 - h) + 'px';
    }
    return;
  }
  if (!e.target.closest('.menu-pop') || e.target.closest('.ext-item')) closeMenus();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
addEventListener('scroll', () => { if (document.querySelector('.scroll .menu-pop:not([hidden])')) closeMenus(); }, true);
