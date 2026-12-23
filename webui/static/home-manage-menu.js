// Manage ▾ of the Home page (administrators): opens on a click, closes on a click elsewhere or Escape. Its items are
// run by home-messages.js. From home-state.js: $. From the theme: closeMenus.
(() => {
  $('manageBtn').onclick = event => {
    event.stopPropagation();
    const isOpening = $('manageMenu').hidden;
    closeMenus();
    $('manageMenu').hidden = !isOpening;
    $('manageBtn').setAttribute('aria-expanded', String(isOpening));
  };

  // Also the ⋯ menus of the messages
  document.addEventListener('click', ({target}) => {
    if (!target.closest('.menu-wrap')) closeMenus();
  });

  document.addEventListener('keydown', ({key}) => {
    if (key === 'Escape') closeMenus();
  });
})();
