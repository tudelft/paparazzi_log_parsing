// The menus Files ▾, Missing ▾, Manage ▾ and ⋯ of an open entry, and the clicks on a "date unknown" chip and on Re-parse of an
// open log. Manage ▾ holds the rarer tools and shows only those the account may use.
// From logbook-state.js: LogbookState, $. From logbook-action-dialog.js: LogbookActionDialog. From
// logbook-files-filter.js: LogbookFilesFilter. From logbook-missing.js: LogbookMissing. From logbook-page.js: LogbookPage. From the theme: closeMenus.
window.LogbookMenus = (() => {
  const state = LogbookState;
  const EDITOR_ROLES = ['edit', 'full', 'manager'];

  // ---- Manage ▾

  function update() {
    const isAdmin = !!state.me?.is_admin;
    const isEditor = isAdmin || state.projects.some(project => EDITOR_ROLES.includes(project.role));
    $('hiddenFilter').hidden = !isAdmin;
    $('manageTags').hidden = !isAdmin;
    $('addHistorical').hidden = !isEditor;
    $('addHistorical').textContent = isAdmin ? 'Import CSV…' : 'Add paper record…';
    $('reviewLink').hidden = !isEditor;
    $('manageWrap').hidden = !isEditor;
    $('hiddenChip').hidden = !state.isHiddenOnly();
  }

  function setHiddenOnly(isOn) {
    $('hiddenRecords').checked = isOn;
    closeMenus();
    state.startOver();
    update();
    LogbookPage.load();
  }

  // ---- Clicks

  function toggle(menu, button) {
    const isOpening = menu.hidden;
    closeMenus();
    menu.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
    return isOpening;
  }

  // Files ▾ and Missing ▾: the current choice gets the focus
  function toggleFilter(menu, button) {
    if (toggle(menu, button)) menu.querySelector('[aria-checked="true"]')?.focus();
  }

  // The log leaves the list once it has flights
  async function reparse(button) {
    button.disabled = true;
    const response = await fetch(`/api/logs/${button.dataset.reparseLog}/reparse`, {method: 'POST'});
    button.textContent = response.ok ? 'Queued for re-parsing' : 'Could not re-parse';
  }

  // What a click on an element that matches the selector does; the first match counts
  const CLICKS = [
    ['[data-set-date]', chip => {
      closeMenus();
      LogbookActionDialog.openDate(chip.dataset.setDate);
    }],
    ['[data-reparse-log]', reparse],
    ['#filesBtn, #filesChipLabel', button => toggleFilter($('filesMenu'), button)],
    ['[data-files]', choice => LogbookFilesFilter.choose(choice.dataset.files)],
    ['#missingBtn, #missingChipLabel', button => toggleFilter($('missingMenu'), button)],
    ['[data-missing]', choice => LogbookMissing.choose(choice.dataset.missing)],
    ['#manageBtn', button => toggle($('manageMenu'), button)],
    ['[data-more]', button => toggle(button.nextElementSibling, button)],  // its menu: logbook-entry-menu.js
    ['#manageMenu, #filesMenu, #missingMenu', () => {}],
  ];

  document.addEventListener('click', event => {
    for (const [selector, run] of CLICKS) {
      const element = event.target.closest(selector);
      if (!element) continue;
      run(element);
      return;
    }
    closeMenus();
  });

  // The button of the menu that is open
  function openMenuButton() {
    if (!$('manageMenu').hidden) return $('manageBtn');
    if (!$('filesMenu').hidden) return $('filesChip').hidden ? $('filesBtn') : $('filesChipLabel');
    if (!$('missingMenu').hidden) return $('missingChip').hidden ? $('missingBtn') : $('missingChipLabel');
    return document.querySelector('.row-more > .lb-menu:not([hidden])')?.previousElementSibling;
  }

  document.addEventListener('keydown', event => {
    const button = event.key === 'Escape' && openMenuButton();
    if (!button) return;
    closeMenus();
    button.focus();
  });
  window.addEventListener('resize', closeMenus);

  return {setHiddenOnly, update};
})();
