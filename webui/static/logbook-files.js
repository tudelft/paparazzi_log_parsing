// The Files filter and the names of the files, for the search.
// Files of the flights and paper records (GET /api/logbook/files, loaded next to the logbook): their names are
// searched, and the Files filter keeps entries with files (of one category). An entry merged from several recordings
// has the files of all of them.
let files = {flights: {}, paper: {}, categories: []}, wantedFiles = '';
const filesOf = f => f.manual_id ? (files.paper[f.manual_id] || [])
  : [...new Map([f.flight_id, ...(f.sources || []).map(s => s.flight_id)].filter(id => id != null)
    .flatMap(id => files.flights[id] || []).map(file => [file[0], file])).values()];
// Files ▾: All, With files, or files of one category; while on it shows as a chip with ✕. The value (and the
// URL parameter "files") is as before: '' all, 'any', or 'cat:<category>'.
let filesChoices = [['', 'All entries'], ['any', 'With files']];
const filesLabel = v => v === 'any' ? 'Files: any' : v.startsWith('cat:') ? `Files: ${v.slice(4) || 'uncategorised'}` : '';
function syncFiles() {
  const v = $('filesFilter').value;
  $('filesBtn').classList.toggle('active', !!v);
  $('filesChip').hidden = !v;
  $('filesChipLabel').textContent = filesLabel(v) + ' ▾';
  $('filesMenu').innerHTML = filesChoices.map(([value, label]) =>
    `<button type="button" class="ext-item" role="menuitemradio" aria-checked="${value === v}" data-files="${esc(value)}">${esc(label)}</button>`).join('');
}
function setFiles(value) {
  $('filesFilter').value = value;
  closeMenus();
  syncFiles();
  selected.clear(); page = 0; window.viewState.save(true); render();
}
function filesMatch(f) {
  const want = $('filesFilter').value;
  if (!want) return true;
  const mine = filesOf(f);
  return want === 'any' ? mine.length > 0 : mine.some(file => (file[1] || '') === want.slice(4));
}
async function loadLogbookFiles() {
  try {
    const r = await fetch('/api/logbook/files');
    if (!r.ok) return;
    files = await r.json();
    textCache = new WeakMap();
  } catch (e) { return; }
  const want = $('filesFilter').value || wantedFiles;
  const used = new Set(Object.values(files.flights).concat(Object.values(files.paper)).flat().map(file => file[1] || ''));
  const names = [...files.categories, ...[...used].filter(name => name && !files.categories.includes(name)).sort()];
  filesChoices = [['', 'All entries'], ['any', 'With files'],
    ...names.map(name => ['cat:' + name, 'With ' + name]), ...(used.has('') ? [['cat:', 'With uncategorised files']] : [])];
  $('filesFilter').value = filesChoices.some(([value]) => value === want) ? want : '';
  wantedFiles = '';
  syncFiles();
  if (flights.length) render();
}
