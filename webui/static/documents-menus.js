// One small confirmation dialog for rare and destructive actions; run returns true to close it.
// Manage ▾ and a group's ⋯: small menus that close on a click elsewhere or Escape.
document.addEventListener('click', e => {
  const button = e.target.closest('#manageBtn, [data-group-more]');
  if (button) {
    const pop = button.nextElementSibling, open = pop.hidden;
    closeMenus();
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) pop.querySelector('button, a')?.focus();
    return;
  }
  if (e.target.closest('.menu-pop .ext-item') || !e.target.closest('.menu-wrap')) closeMenus();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = [...document.querySelectorAll('.menu-pop')].find(pop => !pop.hidden);
  if (open) { closeMenus(); open.previousElementSibling.focus(); }
});
