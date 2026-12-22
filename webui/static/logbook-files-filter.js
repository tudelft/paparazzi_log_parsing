// The files of the entries (GET /api/logbook/files, loaded next to the logbook): their names are searched, and
// Files ▾ keeps the entries with files, or with files of one category. While it is on it shows as a chip with ✕.
// Its value, also in the URL: '' (all entries), 'any' or 'cat:<category>'; 'cat:' is files without a category.
// From logbook-state.js: LogbookState, $. From logbook-search.js: LogbookSearch. From logbook-list.js: LogbookList.
// From the theme: esc, closeMenus.
window.LogbookFilesFilter = (() => {
  const state = LogbookState;
  const CATEGORY = 'cat:';
  const FIRST_CHOICES = [['', 'All entries'], ['any', 'With files']];

  // By flight id and by paper record id: lists of [name, category]
  let files = {flights: {}, paper: {}, categories: []};
  let choices = FIRST_CHOICES;  // [value, label]
  let wanted = '';  // the value in the URL, until the categories are loaded

  const value = () => $('filesFilter').value;
  const isChoice = wantedValue => choices.some(([choice]) => choice === wantedValue);
  const categoryOf = file => file[1] || '';

  // The files of an entry; of all recordings when it was merged from several
  function filesOf(flight) {
    if (flight.manual_id) return files.paper[flight.manual_id] || [];
    const all = state.recordingIds(flight).flatMap(id => files.flights[id] || []);
    return [...new Map(all.map(file => [file[0], file])).values()];
  }

  const namesOf = flight => filesOf(flight).map(file => file[0]);

  function matches(flight) {
    const filter = value();
    if (!filter) return true;
    const own = filesOf(flight);
    if (filter === 'any') return own.length > 0;
    return own.some(file => categoryOf(file) === filter.slice(CATEGORY.length));
  }

  // ---- The menu and the chip

  function chipLabel(filter) {
    if (filter === 'any') return 'Files: any';
    if (filter.startsWith(CATEGORY)) return `Files: ${filter.slice(CATEGORY.length) || 'uncategorised'}`;
    return '';
  }

  const choiceHtml = ([choice, label]) => `<button type="button" class="ext-item" role="menuitemradio"
    aria-checked="${choice === value()}" data-files="${esc(choice)}">${esc(label)}</button>`;

  function paint() {
    const filter = value();
    $('filesBtn').classList.toggle('active', !!filter);
    $('filesChip').hidden = !filter;
    $('filesChipLabel').textContent = chipLabel(filter) + ' ▾';
    $('filesMenu').innerHTML = choices.map(choiceHtml).join('');
  }

  function choose(filter) {
    $('filesFilter').value = filter;
    closeMenus();
    paint();
    state.startOver();
    LogbookList.render();
  }

  // ---- Loading

  function choicesFrom(categories) {
    const used = new Set([...Object.values(files.flights), ...Object.values(files.paper)].flat().map(categoryOf));
    const others = [...used].filter(name => name && !categories.includes(name)).sort();
    return [
      ...FIRST_CHOICES,
      ...[...categories, ...others].map(name => [CATEGORY + name, 'With ' + name]),
      ...(used.has('') ? [[CATEGORY, 'With uncategorised files']] : []),
    ];
  }

  async function load() {
    try {
      const response = await fetch('/api/logbook/files');
      if (!response.ok) return;
      files = await response.json();
      LogbookSearch.forget();
    } catch (error) {
      return;
    }
    const filter = value() || wanted;
    choices = choicesFrom(files.categories);
    $('filesFilter').value = isChoice(filter) ? filter : '';
    wanted = '';
    paint();
    if (state.flights.length) LogbookList.render();
  }

  // ---- The URL

  const urlValue = () => value() || wanted;

  function restore(filter) {
    wanted = filter;
    $('filesFilter').value = isChoice(filter) ? filter : '';
    paint();
  }

  document.addEventListener('attachmentsuploaded', load);  // the general Upload added files

  return {choose, load, matches, namesOf, restore, urlValue, value};
})();
