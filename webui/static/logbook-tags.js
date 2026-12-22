// Tags… of the ticked entries.
// Tags… for the ticked entries (#368): the union of their tags; Apply adds the new ones to all and removes the ✕ ones
let tagsField = null, tagsBefore = [];
function openTags() {
  tagsBefore = [...new Set(pickedFlights().flatMap(f => f.tags || []))].sort((a, b) => a.localeCompare(b));
  tagsField = tagInput($('tagsField'), {values: tagsBefore});
  const n = pickedFlights().length;
  $('tagsTitle').textContent = `Tags of ${n} ticked ${n === 1 ? 'entry' : 'entries'}`;
  $('tagsError').textContent = '';
  $('tagsDialog').showModal();
  $('tagsField').querySelector('input').focus();
}
async function applyTags() {
  const now = tagsField.values, low = s => s.toLowerCase();
  const add = now.filter(t => !tagsBefore.some(b => low(b) === low(t)));
  const catalog = await tagCatalog(true);
  const remove = tagsBefore.filter(b => !now.some(t => low(t) === low(b)))
    .map(b => catalog.find(t => low(t.name) === low(b))?.id).filter(id => id != null);
  if (!add.length && !remove.length) { $('tagsDialog').close(); return; }
  if (!await updateRecords([...selected], {tags_add: add, tags_remove: remove}, $('tagsError'))) return;
  $('tagsDialog').close();
  tagCatalog(true);
  $('bulkMsg').textContent = 'Saved.';
  loadFlights();
}
