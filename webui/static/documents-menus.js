// Manage ▾ and the ⋯ of a group (administrators): small menus that close on a choice, a click elsewhere or Escape.
// From the theme: closeMenus.
(() => {
  // The menu stands right after its button
  function toggle(button) {
    const menu = button.nextElementSibling;
    const isOpening = menu.hidden;
    closeMenus();
    menu.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
    if (isOpening) menu.querySelector('button, a')?.focus();
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('#manageBtn, [data-group-more]');
    if (button) {
      toggle(button);
      return;
    }
    const isChoice = event.target.closest('.menu-pop .ext-item');
    if (isChoice || !event.target.closest('.menu-wrap')) closeMenus();
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const openMenu = [...document.querySelectorAll('.menu-pop')].find(menu => !menu.hidden);
    if (!openMenu) return;
    closeMenus();
    openMenu.previousElementSibling.focus();
  });
})();
