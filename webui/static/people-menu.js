// Manage ▾ and ⋯: small menus that close on a click elsewhere or Escape.
for (const [b, p] of [['manageBtn', 'manageMenu']]) {
  $(b).onclick = e => {
    e.stopPropagation();
    const open = $(p).hidden;
    closeMenus();
    $(p).hidden = !open;
    $(b).setAttribute('aria-expanded', String(open));
    if (open) $(p).querySelector('button:not([hidden]), a')?.focus();
  };
  $(p).addEventListener('click', e => { if (e.target.closest('.ext-item')) closeMenus(); });
}
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) closeMenus(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = !$('manageMenu').hidden ? 'manageBtn' : null;
  if (open) { closeMenus(); $(open).focus(); }
});
