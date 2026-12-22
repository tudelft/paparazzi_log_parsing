// The Files and Manage menus.
// Manage ▾: the rarer tools, only for those who may use them (paper records and review need edit rights in a
// project; hidden records are an admin's).
function syncEditUi() {
  const editor = !!(me && (me.is_admin || projects.some(p => ['edit', 'full', 'manager'].includes(p.role))));
  $('hiddenFilter').hidden = !me?.is_admin;
  $('manageTags').hidden = !me?.is_admin;
  $('addHistorical').hidden = !editor;
  $('addHistorical').textContent = me?.is_admin ? 'Import CSV…' : 'Add paper record…';
  $('reviewLink').hidden = !editor;
  $('manageWrap').hidden = !editor && !me?.is_admin;
  $('hiddenChip').hidden = !$('hiddenRecords').checked;
}
function setHiddenOnly(on) {
  $('hiddenRecords').checked = on;
  closeMenus();
  selected.clear(); page = 0; window.viewState.save(true); syncEditUi(); loadFlights();
}
document.addEventListener('click', e => {
  const dateChip = e.target.closest('[data-set-date]');
  if (dateChip) { e.stopPropagation(); closeMenus(); setDateDialog(dateChip.dataset.setDate); return; }
  const reparse = e.target.closest('[data-reparse-log]');
  if (reparse) {  // a log without flights: parse it again; it leaves this list once it has flights
    reparse.disabled = true;
    fetch(`/api/logs/${reparse.dataset.reparseLog}/reparse`, {method: 'POST'}).then(r => {
      reparse.textContent = r.ok ? 'Queued for re-parsing' : 'Could not re-parse';
    });
    return;
  }
  const filesOpen = e.target.closest('#filesBtn, #filesChipLabel');
  if (filesOpen) {
    const open = $('filesMenu').hidden;
    closeMenus();
    $('filesMenu').hidden = !open;
    filesOpen.setAttribute('aria-expanded', String(open));
    if (open) $('filesMenu').querySelector('[aria-checked="true"]')?.focus();
    return;
  }
  const choice = e.target.closest('[data-files]');
  if (choice) { setFiles(choice.dataset.files); return; }
  if (e.target.closest('#manageBtn')) {
    const open = $('manageMenu').hidden;
    closeMenus();
    $('manageMenu').hidden = !open;
    $('manageBtn').setAttribute('aria-expanded', String(open));
    return;
  }
  if (!e.target.closest('#manageMenu, #filesMenu')) closeMenus();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || ($('manageMenu').hidden && $('filesMenu').hidden)) return;
  const back = (!$('manageMenu').hidden && $('manageBtn'))
    || (!$('filesMenu').hidden && ($('filesChip').hidden ? $('filesBtn') : $('filesChipLabel')));
  closeMenus();
  back?.focus();
});
addEventListener('resize', closeMenus);
