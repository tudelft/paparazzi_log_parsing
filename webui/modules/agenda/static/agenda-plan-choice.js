// Operator and category of a team's flights in Plan flight. Empty is the default, named in the list. Choices that need
// a qualification you lack are disabled; the server also checks the PIC.
// From agenda-state.js: $. From agenda-dates.js: AgendaDates. From agenda-plan.js: AgendaPlan.
// From agenda-plan-lists.js: AgendaPlanLists. From the theme: operatorLabel, CATEGORY_LABELS, categoryOptions,
// categoryValue, categoryChoice.
window.AgendaPlanChoice = (() => {
  const form = $('planForm');
  let choices = null;  // {operators, authorisations, mayCategory}, read once

  async function load() {
    if (choices) return;
    const [operators, authorisations] = await Promise.all([api('/api/operators'), api('/api/authorisations')]);
    choices = {
      operators: operators.operators,
      authorisations: authorisations.authorisations,
      mayCategory: authorisations.may_choose_categories || {},
    };
  }

  const isValidOn = (authorisation, day) => (authorisation.valid_from || '') <= day
    && day <= (authorisation.valid_until || '9999');
  const authorisationOf = owner => choices.authorisations.find(entry => entry.id === owner.authorisation_id);

  // ---- The defaults: from the first project, else the location (the one that is not our own operator / not OPEN
  // wins), else our own operator and OPEN

  function defaultOperator(project, place) {
    const own = choices.operators.find(operator => operator.own);
    const nameOf = id => {
      const operator = choices.operators.find(entry => entry.id === id);
      return operator ? operatorLabel(operator) : '?';
    };
    const isOwn = id => !!own && id === own.id;
    const placeWins = isOwn(project.operator_id) && place.operator_id && !isOwn(place.operator_id);
    if (project.operator_id && !placeWins) return `${nameOf(project.operator_id)} (from ${project.name})`;
    if (place.operator_id) return `${nameOf(place.operator_id)} (from ${place.name})`;
    return own ? operatorLabel(own) : 'our own operator';
  }

  function categoryText(owner) {
    const name = owner.category === 'national' ? 'National rules' : CATEGORY_LABELS[owner.category];
    const authorisation = authorisationOf(owner);
    return name + (authorisation ? ' · ' + authorisation.name : '');
  }

  function defaultCategory(project, place, day) {
    const hasCategory = owner => {
      const authorisation = authorisationOf(owner);
      return !!owner.category && (!authorisation || isValidOn(authorisation, day));
    };
    const placeWins = project.category === 'open' && hasCategory(place) && place.category !== 'open';
    if (hasCategory(project) && !placeWins) return `${categoryText(project)} (from ${project.name})`;
    if (hasCategory(place)) return `${categoryText(place)} (from ${place.name})`;
    return 'OPEN';
  }

  // ---- The two lists

  function operatorOption(operator, chosenId) {
    const isBlocked = operator.may_choose === false && String(operator.id) !== chosenId;
    const note = isBlocked ? ' (qualification needed)' : '';
    const label = esc(operatorLabel(operator)) + note;
    return `<option value="${operator.id}"${isBlocked ? ' disabled' : ''}>${label}</option>`;
  }

  // What is chosen stays chosen; the first time after start() it is the team's choice.
  function chosenValues() {
    if (form.operator_id.dataset.ready) return [form.operator_id.value, form.category.value];
    const {team} = AgendaPlan.current();
    return team ? [String(team.operator_id || ''), categoryValue(team)] : ['', ''];
  }

  // Again after every change of the project, location or day: these decide the defaults and the valid authorisations.
  function paint() {
    if (!choices) return;
    const [operatorId, category] = chosenValues();
    const project = AgendaPlanLists.firstProject();
    const place = AgendaPlan.place() || {};
    const day = AgendaDates.dayOf(AgendaPlan.times().start);
    form.operator_id.innerHTML = `<option value="">Default: ${esc(defaultOperator(project, place))}</option>`
      + choices.operators.map(operator => operatorOption(operator, operatorId)).join('');
    const usable = choices.authorisations.filter(authorisation =>
      'auth:' + authorisation.id === category || isValidOn(authorisation, day));
    form.category.innerHTML = `<option value="">Default: ${esc(defaultCategory(project, place, day))}</option>`
      + categoryOptions(usable, category, choices.mayCategory);
    form.operator_id.value = operatorId;
    form.category.value = category;
    form.operator_id.dataset.ready = '1';
  }

  function start() {
    delete form.operator_id.dataset.ready;
  }

  const values = () => ({
    operator_id: form.operator_id.value ? Number(form.operator_id.value) : null,
    ...categoryChoice(form.category.value),
  });

  return {load, start, paint, values};
})();
