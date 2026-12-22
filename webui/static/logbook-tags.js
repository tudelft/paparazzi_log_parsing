// Tags… of the ticked entries: the dialog has all tags they have; Apply adds the new ones to every entry and removes
// the ones taken away with ✕.
// From logbook-state.js: LogbookState, $. From logbook-selection.js: LogbookSelection. From logbook-records.js:
// LogbookRecords. From logbook-page.js: LogbookPage. From the theme: tagInput, tagCatalog.
window.LogbookTags = (() => {
  const state = LogbookState;
  let field = null;
  let tagsBefore = [];

  const isSame = (a, b) => a.toLowerCase() === b.toLowerCase();
  const isIn = (tags, tag) => tags.some(other => isSame(other, tag));

  function open() {
    const entries = LogbookSelection.flights();
    tagsBefore = state.unique(entries.flatMap(flight => flight.tags || [])).sort((a, b) => a.localeCompare(b));
    field = tagInput($('tagsField'), {values: tagsBefore});
    $('tagsTitle').textContent = `Tags of ${state.counted(entries.length, 'ticked entry', 'ticked entries')}`;
    $('tagsError').textContent = '';
    $('tagsDialog').showModal();
    $('tagsField').querySelector('input').focus();
  }

  async function save() {
    const tagsNow = field.values;
    const added = tagsNow.filter(tag => !isIn(tagsBefore, tag));
    const removed = tagsBefore.filter(tag => !isIn(tagsNow, tag));
    const catalog = await tagCatalog(true);
    const removedIds = removed.map(tag => catalog.find(known => isSame(known.name, tag))?.id).filter(id => id != null);
    if (!added.length && !removedIds.length) {
      $('tagsDialog').close();
      return;
    }
    const changes = {tags_add: added, tags_remove: removedIds};
    if (!await LogbookRecords.update([...state.selected], changes, $('tagsError'))) return;
    $('tagsDialog').close();
    tagCatalog(true);
    state.showMessage('Saved.');
    LogbookPage.load();
  }

  return {open, save};
})();
