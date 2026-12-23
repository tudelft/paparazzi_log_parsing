// Manage ▾ of the Home page (administrators): opens on a click, closes on a click elsewhere or Escape. Its items are
// run by home-messages.js. From home-state.js: $.
(() => {
  function setOpen(isOpen) {
    $('manageMenu').hidden = !isOpen;
    $('manageBtn').setAttribute('aria-expanded', String(isOpen));
  }

  $('manageBtn').onclick = event => {
    event.stopPropagation();
    setOpen($('manageMenu').hidden);
  };

  document.addEventListener('click', ({target}) => {
    if (!target.closest('#manageWrap')) setOpen(false);
  });

  // Also closes the ⋯ menus of the messages
  document.addEventListener('keydown', ({key}) => {
    if (key !== 'Escape') return;
    setOpen(false);
    for (const menu of document.querySelectorAll('.msg-more .menu-pop')) menu.hidden = true;
  });
})();
