// The menus of the Training page: Manage ▾ above the list and ⋯ of a training (training-detail.js). They close on a
// choice, a click elsewhere or Escape.
// From training-state.js: $. From the theme: closeMenus.
window.TrainingMenu = (() => {
  function bind(button, menu, {focusesFirst = false} = {}) {
    button.onclick = event => {
      event.stopPropagation();
      const isOpening = menu.hidden;
      closeMenus();
      menu.hidden = !isOpening;
      button.setAttribute('aria-expanded', String(isOpening));
      if (isOpening && focusesFirst) menu.querySelector('a, button')?.focus();
    };
    menu.onclick = event => {
      if (event.target.closest('.ext-item')) closeMenus();
    };
  }

  document.addEventListener('click', event => {
    if (!event.target.closest('.menu-wrap')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenus();
  });
  bind($('manageBtn'), $('manageMenu'));

  return {bind};
})();
