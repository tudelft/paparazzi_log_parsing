// The ⋯ of a list row: the rare actions of the item in a small menu under the button. A second click on the button, a
// click elsewhere, Escape or scrolling closes it.
// From edit-frame.js: EditFrame.
window.EditRowMenu = (() => {
  const $ = id => document.getElementById(id);
  let openButton = null;  // the ⋯ whose menu is open

  function close() {
    $('edRowMenu')?.remove();
    openButton?.setAttribute('aria-expanded', 'false');
    openButton = null;
  }

  function menuHtml(button, actions) {
    const box = button.getBoundingClientRect();
    const right = document.documentElement.clientWidth - box.right;
    return `<div class="menu-pop" id="edRowMenu" role="menu"
      style="position:fixed;top:${box.bottom + 4}px;right:${right}px">${EditFrame.menuHtml(actions)}</div>`;
  }

  // readActions(): a promise of [[label, run, isDanger]]
  async function toggle(button, readActions) {
    const isClosing = openButton === button;
    close();
    if (isClosing) return;
    const actions = await readActions();
    // after the click has reached the page's own handlers, which close every menu-pop (closeMenus)
    await new Promise(resolve => setTimeout(resolve));
    if (!actions.length) return;
    document.body.insertAdjacentHTML('beforeend', menuHtml(button, actions));
    button.setAttribute('aria-expanded', 'true');
    const menu = $('edRowMenu');
    menu.onclick = event => EditFrame.runClicked(event, actions, close);
    menu.querySelector('button')?.focus();
    openButton = button;
  }

  document.addEventListener('click', event => {
    if (openButton && !event.target.closest('#edRowMenu') && event.target !== openButton) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !openButton) return;
    openButton.focus();
    close();
  });
  window.addEventListener('scroll', close, true);

  return {toggle};
})();
