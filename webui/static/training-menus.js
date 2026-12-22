// The Manage ▾ menu and the ⋯ menu of a training.
// ⋯ of the training: closes on a click elsewhere or Escape.
function bindMore() {
  const b = $('moreBtn'), pop = $('moreMenu');
  if (!b) return;
  b.onclick = e => { e.stopPropagation(); const open = pop.hidden; closeMenus(); pop.hidden = !open; b.setAttribute('aria-expanded', String(open)); if (open) pop.querySelector('a, button')?.focus(); };
  pop.onclick = e => { if (e.target.closest('.ext-item')) closeMenus(); };
}
$('manageBtn').onclick = e => { e.stopPropagation(); const open = $('manageMenu').hidden; closeMenus(); $('manageMenu').hidden = !open; $('manageBtn').setAttribute('aria-expanded', String(open)); };
$('manageMenu').onclick = e => { if (e.target.closest('.ext-item')) closeMenus(); };
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) closeMenus(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
