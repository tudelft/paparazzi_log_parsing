// The menus of the header (Directory, name menu): a small panel under its button. It has a fixed position, so a
// scrolling header does not clip it, and closes on a click elsewhere, Escape or a choice.
window.HeaderMenu = (() => {
  const EDGE_PX = 8;
  let openMenu = null;  // {button, panel}

  function close() {
    if (!openMenu) return;
    openMenu.panel.hidden = true;
    openMenu.button.setAttribute('aria-expanded', 'false');
    openMenu = null;
  }

  // Under the button, kept on the screen
  function place(button, panel, alignRight) {
    const box = button.getBoundingClientRect();
    const lastLeft = document.documentElement.clientWidth - panel.offsetWidth - EDGE_PX;
    const left = alignRight ? box.right - panel.offsetWidth : Math.min(box.left, lastLeft);
    panel.style.top = `${box.bottom + 2}px`;
    panel.style.left = `${Math.max(EDGE_PX, left)}px`;
  }

  function open(button, panel, alignRight) {
    panel.hidden = false;
    place(button, panel, alignRight);
    button.setAttribute('aria-expanded', 'true');
    openMenu = {button, panel};
    panel.querySelector('a, button')?.focus();
  }

  // An empty, closed panel at the end of the page
  function createPanel(id) {
    const panel = document.createElement('div');
    panel.id = id;
    panel.className = 'menu-panel';
    panel.setAttribute('role', 'menu');
    panel.hidden = true;
    document.body.appendChild(panel);
    return panel;
  }

  function bind(button, panel, {alignRight = false} = {}) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = event => {
      event.stopPropagation();
      const wasOpen = openMenu?.panel === panel;
      close();
      if (!wasOpen) open(button, panel, alignRight);
    };
    panel.onclick = event => {
      if (event.target.closest('a, button')) close();
    };
  }

  document.addEventListener('click', event => {
    if (openMenu && !openMenu.panel.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !openMenu) return;
    const {button} = openMenu;
    close();
    button.focus();
  });
  window.addEventListener('resize', close);

  return {createPanel, bind};
})();
