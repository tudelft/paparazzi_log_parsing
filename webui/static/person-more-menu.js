(function () {
  const $ = id => document.getElementById(id);
  // ⋯: a small menu that closes on a click elsewhere or Escape.
  const closeMenus = () => { $('pdMoreMenu').hidden = true; $('pdMoreBtn').setAttribute('aria-expanded', 'false'); };

  $('pdMoreBtn').onclick = e => {
    e.stopPropagation();
    const open = $('pdMoreMenu').hidden;
    closeMenus();
    $('pdMoreMenu').hidden = !open;
    $('pdMoreBtn').setAttribute('aria-expanded', String(open));
    if (open) $('pdMoreMenu').querySelector('button:not([hidden]), a')?.focus();
  };
  $('pdMoreMenu').addEventListener('click', e => { if (e.target.closest('.ext-item')) closeMenus(); });
  document.addEventListener('click', e => { if (!e.target.closest('#pdMoreWrap')) closeMenus(); });
  $('personDialog').addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('pdMoreMenu').hidden) { e.preventDefault(); closeMenus(); $('pdMoreBtn').focus(); }
  });

  // ⋯ of the open person (administrators): password, sign-in, merge and remove; [[label, run, danger]]. Also the ⋯ of
  // a row on People (PersonDialog.more): the setup link shows in the Edit person dialog, so that one opens it first.
  function personMore(user, fromRow) {
    const items = [];
    if (PD.me?.is_admin) {
      const id = user.id;
      const setup = () => { if (fromRow) PD.ctx.edit?.(id); PD.newSetupLink(id); };
      if (!user.is_external && ['local', 'log'].includes(user.provider)) items.push([user.has_password ? 'Reset password…' : 'Set password…', setup]);
      if (user.provider === 'local' && user.has_password) items.push(['Remove password…', () => PD.removePassword(id), true]);
      if (user.has_sso) items.push(['Move TU Delft sign-in…', () => PD.openSsoMove(id)]);
      if (user.has_sso) items.push(['Remove TU Delft sign-in…', () => PD.removeSso(id), true]);
      if (id !== PD.me.id) items.push(['Merge into…', () => PD.openMerge(id)], ['Remove user…', () => PD.removeUser(id), true]);
    }
    return items;
  }
  function paintPersonMore(user) {
    const items = personMore(user);
    $('pdMoreMenu').innerHTML = items.map(([label, , danger], i) =>
      `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${label}</button>`).join('');
    $('pdMoreMenu').onclick = e => { const b = e.target.closest('[data-more]'); if (b) { closeMenus(); items[+b.dataset.more][1](); } };
    $('pdMoreWrap').hidden = !items.length;
  }
  Object.assign(PD, {closeMenus, paintPersonMore, personMore});
})();
