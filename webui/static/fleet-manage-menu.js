// Manage ▾: a small menu that closes on a click elsewhere or Escape.
function menu(button, pop) {
  button.onclick = e => {
    e.stopPropagation();
    const open = pop.hidden;
    closeMenus();
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) pop.querySelector('button, a')?.focus();
  };
  pop.onclick = e => { if (e.target.closest('.ext-item')) closeMenus(); };
}
menu($('manageBtn'), $('manageMenu'));
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) closeMenus(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('manageMenu').hidden) { closeMenus(); $('manageBtn').focus(); }
});
