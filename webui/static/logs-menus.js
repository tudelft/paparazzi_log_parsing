// The menus Manage ▾ and ⋯ of an opened log. The header has its own menus (theme-menu.js).
// From logs-state.js: LogsState, $. From logs-date-suggestions.js: LogsDateSuggestions. From the theme: closeMenus.
window.LogsMenus = (() => {
  const GAP_PX = 6;  // between a button and its menu

  // Manage ▾ has the re-parse tools and the date suggestions, for administrators
  function update() {
    const isAdmin = LogsState.isAdmin();
    $('manageWrap').hidden = !isAdmin;
    if (isAdmin) LogsDateSuggestions.count();
  }

  // In the scroll box of the table, which would cut the menu off: fixed on the screen, above the button when there is
  // no room below it
  function placeOutsideTable(menu, button) {
    const box = button.getBoundingClientRect();
    const top = box.bottom + GAP_PX;
    Object.assign(menu.style, {position: 'fixed', left: 'auto', right: `${innerWidth - box.right}px`, top: `${top}px`});
    const {height} = menu.getBoundingClientRect();
    const topAbove = box.top - GAP_PX - height;
    if (top + height > innerHeight && topAbove > 0) menu.style.top = `${topAbove}px`;
  }

  function toggle(menu, button) {
    const isOpening = menu.hidden;
    closeMenus();
    menu.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
    if (isOpening && menu.closest('.scroll')) placeOutsideTable(menu, button);
  }

  // Before the other handlers (capture)
  document.addEventListener('click', event => {
    const button = event.target.closest('[aria-haspopup=menu]');
    const menu = button?.nextElementSibling;
    if (menu?.classList.contains('menu-pop')) {
      event.stopPropagation();
      toggle(menu, button);
      return;
    }
    const isInMenu = event.target.closest('.menu-pop') && !event.target.closest('.ext-item');
    if (!isInMenu) closeMenus();
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenus();
  });

  // A menu that is fixed on the screen would stay behind
  window.addEventListener('scroll', () => {
    if (document.querySelector('.scroll .menu-pop:not([hidden])')) closeMenus();
  }, true);

  return {update};
})();
