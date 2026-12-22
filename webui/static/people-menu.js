// The Manage ▾ menu of the People page: closes on a choice, a click elsewhere or Escape.
// From people-state.js: $. From the theme: closeMenus.
(() => {
  const button = $('manageBtn');
  const menu = $('manageMenu');

  button.onclick = event => {
    event.stopPropagation();
    const isOpening = menu.hidden;
    closeMenus();
    menu.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
    if (isOpening) menu.querySelector('button:not([hidden]), a')?.focus();
  };

  menu.addEventListener('click', event => {
    if (event.target.closest('.ext-item')) closeMenus();
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.menu-wrap')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden) return;
    closeMenus();
    button.focus();
  });
})();
