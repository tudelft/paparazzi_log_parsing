// Edit flight: one dialog with every field of the flight the user may change. The page has no edit mode; clicking such
// a value on the Overview opens the same dialog at that field. The server checks every change again.
// From flight-*.js: D, flightId, people, kv(), EditForm, FlightChanges, LogInfo.
// From theme.js: categoryChoice(), tagCatalog().
window.EditFlight = (() => {
  const CLICK_TO_CHANGE = 'title="Click to change"';

  // ---- What the user may change

  // Each key is a field of the dialog
  function allowedFields() {
    const {entry} = D;
    const canComment = !!entry.can_edit_comment;
    const canCrew = !!entry.can_edit_crew;
    // a checklist in the log cannot be changed
    const canPreflight = canComment && (entry.preflight == null || entry.preflight === 'confirmed');
    return {
      aircraft: canComment,
      goal: canComment,
      date: LogInfo.canEditDate(),
      pic: canCrew,
      pac: canCrew,
      gcs: canCrew,
      project: !!entry.can_edit_project,
      operator: canCrew,
      category: canCrew,
      verdict: canCrew && !entry.manual_id,
      comment: canComment,
      preflight: canPreflight,
      special: canPreflight,
      tags: canComment,
      location: canComment && !!D.location,
      configuration: canComment && !!D.configuration?.choices?.length,
    };
  }

  const mayEdit = key => !!D && allowedFields()[key];

  function renderButton() {
    $('editFlight').hidden = !Object.values(allowedFields()).some(Boolean);
  }

  // ---- Values on the page

  // A value that opens the dialog at its field, when the user may change it
  function valueHtml(key, html) {
    if (!mayEdit(key)) return html;
    return `<span class="edit-val" data-edit-field="${key}" ${CLICK_TO_CHANGE}>${html}</span>`;
  }

  // The same for a line of the summary, with its label; a missing value is left out for who may not change it
  function rowHtml(key, label, value) {
    if (!mayEdit(key)) return kv(label, value);
    return `<span class="mute edit-key" data-edit-field="${key}" ${CLICK_TO_CHANGE}>${label}</span>`
      + valueHtml(key, value || '<span class="mute">—</span>');
  }

  // ---- Opening

  const open = field => EditForm.open(allowedFields(), field);

  // ?edit=pic (the link in the reminder email) opens the dialog at that field, once the flight and the people are there
  function openAsked() {
    const url = new URL(location.href);
    const field = url.searchParams.get('edit');
    if (!field || !D || !people.length) return;
    url.searchParams.delete('edit');
    history.replaceState(history.state, '', url);
    if (mayEdit(field)) open(field);
  }

  // ---- Saving: one request per field (the crew together, and the inspection with its assessment)

  // send(errorBox, fallbackError) of a request for all recordings
  const toFlights = (path, body) => (box, error) => FlightChanges.sendForEach(path, body, box, error);
  const toUrl = (url, body) => (box, error) => FlightChanges.send(url, 'PUT', body, box, error);

  function toRecords(body) {
    const recordKeys = FlightChanges.recordings().map(number => `log:${number}`);
    return toUrl('/api/logbook/records', {record_keys: recordKeys, ...body});
  }

  const idOf = key => EditForm.value(key) ? Number(EditForm.value(key)) : null;

  function crewBody(roles) {
    const users = roles.map(role => [role + '_user_id', idOf(role)]);
    return {flight_ids: FlightChanges.recordings(), ...Object.fromEntries(users)};
  }

  function preflightBody() {
    return {completed: EditForm.value('preflight') === '1', special: EditForm.value('special')};
  }

  function configurationBody() {
    const chosen = EditForm.value('configuration');
    const byName = {checklist: 'checklist', none: null};
    return {flight_ids: [Number(flightId)], configuration_id: chosen in byName ? byName[chosen] : Number(chosen)};
  }

  // [fields, name in the error, send]; the aircraft last, as it decides the project and more
  function requests(changed) {
    const {value} = EditForm;
    const roles = Object.keys(EditForm.CREW);
    const changedRoles = roles.filter(role => changed.includes(role));
    return [
      [['goal'], 'goal', toFlights('goal', {goal: value('goal')})],
      [['comment'], 'comment', toFlights('comment', {comment: value('comment')})],
      [['tags'], 'tags', toFlights('tags', {tags: value('tags') ? value('tags').split('\n') : []})],
      [['location'], 'location', toFlights('location', {place_id: idOf('location')})],
      [['configuration'], 'configuration',
        toUrl(`/api/drones/${D.entry.drone_id}/flight-configurations`, configurationBody())],
      [roles, 'crew', toUrl('/api/flights/crew', crewBody(changedRoles))],
      [['project'], 'project', toFlights('project', {project_id: idOf('project')})],
      [['operator'], 'operator', toRecords({operator_id: idOf('operator')})],
      [['category'], 'category', toRecords(categoryChoice(value('category')))],
      [['verdict'], 'classification', toRecords({verdict: value('verdict') || null})],
      [['preflight', 'special'], 'pre-flight inspection', toFlights('preflight', preflightBody())],
      [['date'], 'date', toUrl(`/api/logs/${D.log_id}/date`, {date_override: value('date') || null})],
      [['aircraft'], 'aircraft', toUrl(`/api/flights/${flightId}/aircraft`, {drone_id: idOf('aircraft')})],
    ];
  }

  // The number of requests that failed; their errors are at the fields
  async function sendChanges(changed) {
    let failed = 0;
    for (const [fields, name, send] of requests(changed)) {
      const field = fields.find(key => changed.includes(key));
      if (!field) continue;
      if (!await send(EditForm.errorBox(field), `Could not save the ${name}`)) failed++;
    }
    return failed;
  }

  // Times or aircraft move, or the track without GPS is drawn elsewhere (its location, or its project's default)
  function needsNewPage(changed) {
    const fields = D.track_origin ? ['date', 'aircraft', 'location', 'project'] : ['date', 'aircraft'];
    return fields.some(field => changed.includes(field));
  }

  async function save(event) {
    event.preventDefault();
    const changed = EditForm.changedFields();
    EditForm.clearErrors();
    if (!changed.length) {
      $('editDialog').close();
      return;
    }
    if (changed.includes('special') && EditForm.value('preflight') !== '1') {
      EditForm.errorBox('special').textContent = 'Set the pre-flight inspection to Completed to save the LMRA.';
      return;
    }
    $('editSave').disabled = true;
    let failed;
    try {
      failed = await sendChanges(changed);
    } finally {
      $('editSave').disabled = false;
    }
    await finish(changed, failed);
  }

  async function finish(changed, failed) {
    if (failed) {
      $('editError').textContent = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`;
      await FlightChanges.reload();
      return;
    }
    if (changed.includes('tags')) tagCatalog(true);  // a new tag is in the list next time
    if (needsNewPage(changed)) {
      location.reload();
      return;
    }
    $('editDialog').close();
    await FlightChanges.reload();
  }

  $('editForm').onsubmit = save;
  $('editFlight').onclick = () => open();
  document.addEventListener('click', event => {
    const value = event.target.closest('[data-edit-field]');
    if (!value || !D || event.target.closest('a, button')) return;
    open(value.dataset.editField);
  });

  return {mayEdit, openAsked, renderButton, rowHtml, valueHtml};
})();
