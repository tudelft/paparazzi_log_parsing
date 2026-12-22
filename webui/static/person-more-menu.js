// The ⋯ menu of Edit person (administrators): password, TU Delft sign-in, merge and remove. It closes on a click
// elsewhere or Escape. A row on People has the same actions (PersonDialog.more).
// From person-*.js: PersonState, PersonPanel (its dialog); later files: PersonSignIn, PersonMerge, PersonSsoMove.
window.PersonMoreMenu = (() => {
  const $ = id => document.getElementById(id);
  const isOpen = () => !$('pdMoreMenu').hidden;

  // [[label, run, isDanger]]; isRow: the ⋯ of a row on People
  function actions(user, isRow) {
    const {me, options} = PersonState;
    if (!me?.is_admin) return [];
    const list = [];
    if (!user.is_external && ['local', 'log'].includes(user.provider)) {
      list.push([user.has_password ? 'Reset password…' : 'Set password…', () => {
        if (isRow) options.edit?.(user.id);  // the link shows in the Edit person dialog
        PersonSignIn.newSetupLink(user.id);
      }]);
    }
    if (user.provider === 'local' && user.has_password) {
      list.push(['Remove password…', () => PersonSignIn.askRemovePassword(user.id), true]);
    }
    if (user.has_sso) {
      list.push(['Move TU Delft sign-in…', () => PersonSsoMove.open(user.id)]);
      list.push(['Remove TU Delft sign-in…', () => PersonSignIn.askRemoveSso(user.id), true]);
    }
    if (user.id !== me.id) {
      list.push(['Merge into…', () => PersonMerge.open(user.id)]);
      list.push(['Remove user…', () => PersonSignIn.askRemoveUser(user.id), true]);
    }
    return list;
  }

  const itemHtml = ([label, , isDanger], index) => `<button type="button" role="menuitem" data-more="${index}"
    class="ext-item${isDanger ? ' danger-item' : ''}">${label}</button>`;

  function render(user) {
    const list = actions(user);
    $('pdMoreMenu').innerHTML = list.map(itemHtml).join('');
    $('pdMoreMenu').onclick = event => {
      const item = event.target.closest('[data-more]');
      if (!item) return;
      close();
      const [, run] = list[Number(item.dataset.more)];
      run();
    };
    $('pdMoreWrap').hidden = !list.length;
  }

  function close() {
    $('pdMoreMenu').hidden = true;
    $('pdMoreBtn').setAttribute('aria-expanded', 'false');
  }

  function open() {
    $('pdMoreMenu').hidden = false;
    $('pdMoreBtn').setAttribute('aria-expanded', 'true');
    $('pdMoreMenu').querySelector('button')?.focus();
  }

  // Escape closes the menu, not the dialog around it
  function closeOnEscape(event) {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault();
    close();
    $('pdMoreBtn').focus();
  }

  $('pdMoreBtn').onclick = event => {
    event.stopPropagation();
    if (isOpen()) close();
    else open();
  };
  document.addEventListener('click', event => {
    if (!event.target.closest('#pdMoreWrap')) close();
  });
  $('personDialog').addEventListener('keydown', closeOnEscape);

  return {actions, close, closeOnEscape, render};
})();
