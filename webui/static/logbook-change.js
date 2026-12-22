// Change… of the ticked entries: project, crew, location and pre-flight inspection; what stays on Keep is not changed.
// For logs without flights only the project (administrators).
// From logbook-state.js: LogbookState, $. From logbook-selection.js: LogbookSelection. From logbook-records.js:
// LogbookRecords. From logbook-page.js: LogbookPage. From the theme: esc.
window.LogbookChange = (() => {
  const state = LogbookState;
  const KEEP = '__keep__';
  const KEEP_OPTION = `<option value="${KEEP}">Keep</option>`;
  const CREW = {bulkPic: 'pic_user_id', bulkPac: 'pac_user_id', bulkGcs: 'gcs_user_id'};
  const FLIGHT_FIELDS = [...Object.keys(CREW), 'bulkPlace', 'bulkPreflight'];
  const FIELDS = ['bulkProject', ...FLIGHT_FIELDS];
  let places = null;  // those this person may choose, asked for when the dialog opens for the first time

  const isForLogs = () => LogbookSelection.logs().length > 0 && !LogbookSelection.flights().length;
  const isKept = id => $(id).value === KEEP;
  const idIn = id => $(id).value ? Number($(id).value) : null;

  const optionsHtml = (noneLabel, items, label) => KEEP_OPTION + `<option value="">${noneLabel}</option>`
    + items.map(item => `<option value="${item.id}">${esc(label(item))}</option>`).join('');

  // People and projects, once they are loaded
  function fillMenus() {
    const canAddTo = project => !project.archived && (state.me?.is_admin || project.can_add);
    const crewOptions = optionsHtml('From log / none', state.people, person => person.display_name);
    for (const id of Object.keys(CREW)) $(id).innerHTML = crewOptions;
    $('bulkProject').innerHTML = optionsHtml('No project', state.projects.filter(canAddTo), project => project.name);
  }

  async function loadPlaces() {
    places = [];
    const response = await fetch('/api/flights/location-choices');
    if (response.ok) places = (await response.json()).places;
    const chosen = $('bulkPlace').value;
    const label = place => place.name + (place.indoor ? ' (indoor)' : '');
    $('bulkPlace').innerHTML = optionsHtml('From GPS / project default', places, label);
    $('bulkPlace').value = chosen || KEEP;
  }

  function keepAll() {
    for (const id of FIELDS) $(id).value = KEEP;
  }

  function open() {
    const isLogs = isForLogs();
    const logs = state.counted(LogbookSelection.logs().length, 'ticked log', 'ticked logs');
    const entries = state.counted(LogbookSelection.flights().length, 'ticked entry', 'ticked entries');
    $('bulkWhat').textContent = isLogs
      ? `${logs} without flights: only the project applies.`
      : `${entries}; fields left on Keep stay as they are.`;
    for (const id of FLIGHT_FIELDS) $(id).closest('label').style.display = isLogs ? 'none' : '';
    $('bulkError').textContent = '';
    keepAll();
    $('bulkDialog').showModal();
    if (!places && !isLogs) loadPlaces();
  }

  function showSaved() {
    $('bulkDialog').close();
    state.showMessage('Saved.');
    LogbookPage.load();
  }

  async function saveLogs() {
    if (isKept('bulkProject')) {
      $('bulkError').textContent = 'Choose a project.';
      return;
    }
    const project = {project_id: idIn('bulkProject')};
    for (const log of LogbookSelection.logs()) {
      const url = `/api/logs/${log.id}/project`;
      if (!await state.sendJson('PUT', url, project, $('bulkError'), 'Could not save the project')) return;
    }
    showSaved();
  }

  function chosenChanges() {
    const changes = {};
    for (const [id, field] of Object.entries(CREW)) {
      if (!isKept(id)) changes[field] = idIn(id);
    }
    if (!isKept('bulkPreflight')) changes.preflight = $('bulkPreflight').value === '1';
    if (!isKept('bulkPlace')) changes.place_id = idIn('bulkPlace');
    if (!isKept('bulkProject')) changes.project_id = idIn('bulkProject');
    return changes;
  }

  async function saveEntries() {
    const keys = [...state.selected];
    if (!keys.length) {
      $('bulkError').textContent = 'Tick the flights you want to change.';
      return;
    }
    const changes = chosenChanges();
    if (!Object.keys(changes).length) {
      $('bulkError').textContent = 'Choose a project, PIC, PAC, GCS, location or pre-flight inspection.';
      return;
    }
    if (!await LogbookRecords.update(keys, changes, $('bulkError'))) return;
    keepAll();
    showSaved();
  }

  const save = () => isForLogs() ? saveLogs() : saveEntries();

  return {fillMenus, open, save};
})();
