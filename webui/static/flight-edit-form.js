// The fields of the Edit flight dialog: their choices, the values they start with, and what the user changed.
// From flight-*.js: D, flightId, me, projects, people, fmtTime(), FlightChanges, FlightPlace, LogInfo, Overview.
// From theme.js: the operator, category and LMRA texts, categoryOptions(), categoryValue(), pickNewOperator(),
// tagInput().
window.EditForm = (() => {
  const CREW = {pic: 'PIC', pac: 'PAC', gcs: 'GCS operator'};
  const fields = $('editFields');
  const choices = {aircraft: null, operators: null, authorisations: null, mayCategory: {}};  // loaded once
  let allowed = {};  // field: whether the user may change it
  let start = {};  // field: its value when the dialog opened, as text
  let tags = null;  // the tag input, when the user may change the tags

  // ---- Choices from the server, only for the fields the user may change

  async function loadAircraft() {
    const response = await fetch(`/api/flights/${flightId}/aircraft-choices`);
    choices.aircraft = response.ok ? (await response.json()).drones : [];
  }

  async function loadOperators() {
    const response = await fetch('/api/operators');
    choices.operators = (await response.json()).operators;
  }

  async function loadAuthorisations() {
    const response = await fetch('/api/authorisations');
    const answer = await response.json();
    choices.authorisations = answer.authorisations;
    choices.mayCategory = answer.may_choose_categories;
  }

  async function loadChoices() {
    if (allowed.aircraft && !choices.aircraft) await loadAircraft();
    if (allowed.operator && !choices.operators) await loadOperators();
    if (allowed.category && !choices.authorisations) await loadAuthorisations();
  }

  // ---- Start values

  // The person set by hand; '' when the crew member comes from the log or the booking
  function chosenPerson(entry, role) {
    const user = entry[role + '_user'];
    return user?.source === 'edit' || user?.source === 'alias' ? String(user.id) : '';
  }

  // A configuration number, 'none' (set by hand to none) or 'checklist' (not set by hand)
  function configurationStart({named, source} = {}) {
    if (source !== 'hand') return 'checklist';
    return named ? String(named.id) : 'none';
  }

  function startValues(entry) {
    const isConfirmed = entry.preflight === 'confirmed';
    return {
      aircraft: String(entry.drone_id ?? ''),
      goal: entry.goal && entry.goal !== entry.goal_logged ? entry.goal : '',
      date: LogInfo.of(D.log_id)?.date_override || (entry.takeoff_utc || '').slice(0, 10),
      pic: chosenPerson(entry, 'pic'),
      pac: chosenPerson(entry, 'pac'),
      gcs: chosenPerson(entry, 'gcs'),
      project: String(entry.project_id ?? ''),
      operator: entry.operator_source === 'flight' ? String(entry.operator_id ?? '') : '',
      category: entry.category_source === 'flight' ? categoryValue(entry) : '',
      verdict: entry.verdict_override || '',
      comment: entry.comment || '',
      preflight: isConfirmed ? '1' : '',
      special: isConfirmed ? entry.preflight_special || '' : '',
      tags: (entry.tags || []).join('\n'),
      location: String(D.location?.place_id ?? ''),
      configuration: configurationStart(D.configuration),
    };
  }

  // ---- HTML of the fields

  // '' for a field the user may not change; control() gives its input
  function fieldHtml(key, label, control, isWide = false) {
    if (!allowed[key]) return '';
    return `<label class="field${isWide ? ' wide' : ''}">${label}${control()}`
      + `<span class="field-error" data-error="${key}"></span></label>`;
  }

  function rowHtml(...cells) {
    const shown = cells.join('');
    return shown ? `<div class="edit-row">${shown}</div>` : '';
  }

  // options: [[value, label]]
  function optionsHtml(options, selected) {
    return options.map(([value, label]) =>
      `<option value="${esc(value)}"${String(value) === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }

  function selectHtml(key, options, title = '') {
    return `<select name="${key}"${title ? ` title="${esc(title)}"` : ''}>${optionsHtml(options, start[key])}</select>`;
  }

  function textareaHtml(key, maxLength, rows, attributes = '') {
    return `<textarea class="comment" name="${key}" maxlength="${maxLength}" rows="${rows}" ${attributes}>`
      + `${esc(start[key])}</textarea>`;
  }

  function aircraftHtml(entry) {
    const logged = entry.aircraft_logged ? `: ${entry.aircraft_logged}` : '';
    const label = drone => [drone.name, drone.unique_id, drone.status === 'Discard' && 'Discard']
      .filter((part, i) => i === 0 || part).join(' · ');
    const drones = choices.aircraft
      .filter(drone => drone.status !== 'Discard' || String(drone.id) === start.aircraft)
      .map(drone => [drone.id, label(drone)]);
    return selectHtml('aircraft', [['', `Automatic (by the logged name${logged})`], ...drones]);
  }

  function goalHtml(entry) {
    return `<input name="goal" maxlength="300" value="${esc(start.goal)}" `
      + `placeholder="${esc(entry.goal_logged || 'From the log: none')}" title="Empty: the goal from the log">`;
  }

  function dateTitle(entry) {
    if (LogInfo.of(D.log_id)?.date_override) return 'Set by hand; empty: back to the log';
    return entry.date_ok ? 'The log has a calendar date; change it only when it is wrong'
      : 'This log has no usable calendar date';
  }

  function dateHtml(entry) {
    return `<input type="date" name="date" value="${esc(start.date)}" title="${dateTitle(entry)}">`;
  }

  function verdictHtml(entry) {
    const {flight, ground} = Overview.VERDICTS;
    const automatic = (Overview.VERDICTS[entry.verdict_auto] || 'unknown').toLowerCase();
    return selectHtml('verdict', [['', `Automatic (${automatic})`], ['flight', flight], ['ground', ground]]);
  }

  function preflightHtml() {
    return selectHtml('preflight', [['', 'Not recorded'], ['1', 'Completed']],
      'Confirm that the pre-flight inspection was completed (the log has no checklist)');
  }

  // Who the crew member is when none is set by hand
  function loggedPerson(entry, role) {
    const user = entry[role + '_user'];
    if (entry[role]) return `From the log: ${entry[role]}`;
    if (!user || chosenPerson(entry, role)) return 'From the log: none';
    const from = user.source === 'booking' ? 'From the booking' : 'From the log';
    return `${from}: ${user.display_name}${user.source === 'uploader' ? ' (uploader)' : ''}`;
  }

  function personHtml(entry, role) {
    const everyone = people.map(person => [person.id, person.display_name]);
    return selectHtml(role, [['', loggedPerson(entry, role)], ...everyone]);
  }

  function projectHtml(entry) {
    const canChoose = project => project.id === entry.project_id
      || !project.archived && me && (me.is_admin || project.can_add);
    return selectHtml('project', [['', 'No project'],
      ...projects.filter(canChoose).map(project => [project.id, project.name])]);
  }

  // The empty choice of operator and category says what the flight gets without an exception
  function defaultOperator(entry) {
    if (entry.operator_source === 'flight' || !entry.operator_name) {
      return 'Default (slot, PIC, project, location, own)';
    }
    const label = operatorLabel({name: entry.operator_name, registration: entry.operator_registration});
    return `Default: ${label} (${OPERATOR_SOURCE[entry.operator_source]})`;
  }

  function defaultCategory(entry) {
    if (entry.category_source === 'flight' || !entry.category) return 'Default (slot, project, location, OPEN)';
    return `Default: ${categoryText(entry)} (${CATEGORY_SOURCE[entry.category_source]})`;
  }

  // Disabled when it needs a qualification the user lacks (the server also checks the PIC)
  function operatorOptionHtml(operator) {
    const isSelected = String(operator.id) === start.operator;
    const isBlocked = operator.may_choose === false && !isSelected;
    return `<option value="${operator.id}"${isSelected ? ' selected' : ''}${isBlocked ? ' disabled' : ''}>`
      + `${esc(operatorLabel(operator))}${isBlocked ? ' (qualification needed)' : ''}</option>`;
  }

  function operatorOptionsHtml(entry) {
    return optionsHtml([['', defaultOperator(entry)]], start.operator)
      + choices.operators.map(operatorOptionHtml).join('')
      + NEW_OPERATOR_OPTION;
  }

  function categoryHtml(entry) {
    return `<select name="category"><option value="">${esc(defaultCategory(entry))}</option>`
      + categoryOptions(choices.authorisations, start.category, choices.mayCategory) + '</select>';
  }

  function locationHtml() {
    const places = D.location.places.map(place => [place.id, place.name + (place.indoor ? ' (indoor)' : '')]);
    return selectHtml('location', [['', FlightPlace.defaultText()], ...places], FlightPlace.HELP);
  }

  function configurationHtml() {
    const {named, source, unknown, choices: configurations} = D.configuration;
    const label = ({name, description}) => description ? `${name}: ${description}` : name;
    const answer = unknown || (named ? label(named) : 'none');
    const automatic = `Automatic (from the checklist${source === 'hand' ? '' : `: ${answer}`})`;
    return selectHtml('configuration', [['checklist', automatic],
      ...configurations.map(configuration => [configuration.id, label(configuration)]), ['none', 'Not set']],
      'From the Configuration tab of the aircraft, where one flight can also have other values');
  }

  function specialHtml() {
    return textareaHtml('special', 1000, 2, `title="${esc(PREFLIGHT_SPECIAL_HELP)}" placeholder="Nothing special"`);
  }

  function fieldsHtml(entry) {
    return [
      rowHtml(
        fieldHtml('aircraft', 'Fleet aircraft', () => aircraftHtml(entry)),
        fieldHtml('goal', 'Flight goal', () => goalHtml(entry)),
      ),
      rowHtml(
        fieldHtml('date', 'Date (UTC)', () => dateHtml(entry)),
        fieldHtml('verdict', 'Classification', () => verdictHtml(entry)),
        fieldHtml('preflight', 'Pre-flight inspection', preflightHtml),
      ),
      rowHtml(...Object.entries(CREW).map(([role, label]) => fieldHtml(role, label, () => personHtml(entry, role)))),
      rowHtml(
        fieldHtml('project', 'Project', () => projectHtml(entry)),
        fieldHtml('operator', 'Operator', () => `<select name="operator">${operatorOptionsHtml(entry)}</select>`),
        fieldHtml('category', 'Category', () => categoryHtml(entry)),
      ),
      rowHtml(
        fieldHtml('location', 'Location', locationHtml, true),
        fieldHtml('configuration', 'Configuration', configurationHtml, true),
      ),
      rowHtml(fieldHtml('tags', 'Tags', () => '<div id="editTags"></div>', true)),
      rowHtml(fieldHtml('special', LMRA_LABEL, specialHtml, true)),
      rowHtml(fieldHtml('comment', 'Comment', () => textareaHtml('comment', 4000, 3), true)),
    ].join('');
  }

  // ---- The dialog

  const inputOf = key => fields.querySelector(`[name=${key}]`);

  // "New operator…" in the list adds one
  function bindOperator(entry) {
    const select = inputOf('operator');
    if (!select) return;
    const refill = () => { select.innerHTML = operatorOptionsHtml(entry); };
    select.onchange = () => pickNewOperator(select, choices.operators, refill, start.operator);
  }

  // allowedFields: {field: whether the user may change it}; focus: the field to start at, or none
  async function open(allowedFields, focus) {
    const {entry} = D;
    allowed = allowedFields;
    await loadChoices();
    start = startValues(entry);
    const allRecordings = FlightChanges.recordings().length > 1 ? ' · saved on all its recordings' : '';
    $('editTitle').textContent = `Edit flight ${flightId}`;
    $('editWhat').textContent = `${entry.aircraft || 'Flight'} · ${fmtTime(entry.takeoff_utc)}${allRecordings}`;
    fields.innerHTML = fieldsHtml(entry);
    tags = allowed.tags ? tagInput($('editTags'), {values: entry.tags || []}) : null;
    bindOperator(entry);
    $('editError').textContent = '';
    $('editDialog').showModal();
    (focus && inputOf(focus) || fields.querySelector('select, input, textarea'))?.focus();
  }

  // As text; the tags one per line
  function value(key) {
    if (key === 'tags') return tags ? tags.values.join('\n') : start.tags;
    return (inputOf(key)?.value ?? start[key]).trim();
  }

  function changedFields() {
    return Object.keys(start).filter(key => allowed[key] && value(key).trim() !== start[key].trim());
  }

  // Where the error of a field goes
  function errorBox(key) {
    return fields.querySelector(`[data-error="${key}"]`) || $('editError');
  }

  function clearErrors() {
    for (const box of fields.querySelectorAll('[data-error]')) box.textContent = '';
    $('editError').textContent = '';
  }

  return {CREW, changedFields, clearErrors, errorBox, open, value};
})();
