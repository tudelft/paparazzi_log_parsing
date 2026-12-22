// Plan flight on the Agenda page (Outdoor operations, LOGDB_OPERATIONS): books a slot at a location for your team, adds
// your team to a slot (Join) or changes it. The preparation in the dialog is in agenda-plan-check.js.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-plan-lists.js, agenda-plan-choice.js, agenda-plan-check.js: AgendaPlanLists, AgendaPlanChoice,
// AgendaPlanCheck. From agenda-slot.js: AgendaSlot. From agenda-page.js: AgendaPage. From the theme: categoryChoice.
window.AgendaPlan = (() => {
  const {state, inAgendaZone, isAdmin, jsonRequest} = AgendaState;
  const {addHours, localTime, span} = AgendaDates;
  const HOURS_AHEAD = 24;
  const HOURS_LONG = 3;
  // Per mode: a new slot, your team in someone's slot, or a change of your team
  const TEXTS = {
    plan: {title: 'Plan flight', ok: 'Book'},
    join: {title: 'Join slot', ok: 'Join'},
    edit: {title: 'Edit your team', ok: 'Save'},
  };
  const form = $('planForm');
  let plan = null;  // {mode, slot, team}; slot: joined or changed; team: changed

  // ---- What the plan is about, also for the other agenda-plan-*.js files

  const current = () => plan;

  function place() {
    if (plan.slot) return plan.slot.geometry;
    return state.operations.places.find(entry => entry.id === Number(form.place_id.value));
  }

  const times = () => plan.slot
    ? {start: plan.slot.start, end: plan.slot.end}
    : {start: form.start.value, end: form.end.value};

  // ---- Opening

  // start and end: local times; placeId: the location. All optional
  const openNew = (start, end, placeId) => open({mode: 'plan'}, {start, end, placeId});
  const join = slot => open({mode: 'join', slot});
  const edit = (slot, team) => open({mode: 'edit', slot, team});

  async function open(next, {start, end, placeId} = {}) {
    try {
      if (!state.operations) state.operations = await api('/api/operations/options');
      await AgendaPlanChoice.load();
    } catch (error) {
      $('err').textContent = error.message;
      return;
    }
    if (!next.slot && !state.operations.places.length) {
      $('err').textContent = isAdmin()
        ? 'No location can be booked yet: tick Bookable for outdoor operations on a location in Locations.'
        : 'No location can be booked for outdoor operations yet.';
      return;
    }
    plan = next;
    paintHead();
    fillPlaceAndTimes(start, end, placeId);
    fillTeam(plan.team);
    AgendaPlanCheck.start(plan.team);
    AgendaPlanChoice.start();
    AgendaPlanLists.start(plan.team);
    AgendaPlanChoice.paint();
    $('planDialog').showModal();
    AgendaPlanCheck.showMap();
  }

  function ruleText() {
    const {rule} = state.operations;
    if (rule === 'approval') {
      return 'Your flight plan needs approval by an administrator or approver; it holds the time meanwhile.';
    }
    return rule ? 'Weather, checks and the NOTAM check are saved with your booking.' : '';
  }

  function paintHead() {
    const {mode, slot} = plan;
    $('planTitle').textContent = TEXTS[mode].title;
    $('planOk').textContent = TEXTS[mode].ok;
    $('planSlot').hidden = !slot;
    if (slot) $('planSlot').textContent = `${slot.place} · ${span(slot.start, slot.end)}`;
    $('planRule').textContent = ruleText();
    $('planError').textContent = '';
  }

  // By default this hour tomorrow, for three hours
  function fillPlaceAndTimes(start, end, placeId) {
    const {places} = state.operations;
    $('planPlaceField').hidden = $('planTimes').hidden = !!plan.slot;
    form.place_id.innerHTML = places.map(entry => `<option value="${entry.id}">${esc(entry.name)}</option>`).join('');
    if (placeId && places.some(entry => entry.id === placeId)) form.place_id.value = placeId;
    const from = start || defaultStart();
    form.start.value = from;
    form.end.value = end || localTime(addHours(new Date(from), HOURS_LONG));
  }

  function defaultStart() {
    const start = new Date(inAgendaZone(new Date()));
    start.setHours(start.getHours() + HOURS_AHEAD, 0, 0, 0);
    return localTime(start);
  }

  function fillTeam(team) {
    const {id: myId} = state.me;
    form.pic_id.innerHTML = state.operations.people.map(person =>
      `<option value="${person.id}">${esc(person.name)}${person.id === myId ? ' (you)' : ''}</option>`).join('');
    form.pic_id.value = team ? team.pic_id : myId;
    form.goal.value = team ? team.goal : '';
    form.height_m.value = team?.height_m || '';
    const notam = team?.preparation.notam || {};
    form.notam_checked.checked = !!notam.checked;
    form.notam_reference.value = notam.reference || '';
  }

  // "Join that slot" when the time overlaps someone's slot
  async function joinOther(id) {
    $('planDialog').close();
    try {
      join(await api('/api/operations/' + id));
    } catch (error) {
      $('err').textContent = error.message;
    }
  }

  // ---- Saving

  function teamValues() {
    const {projects, crew, drones} = AgendaPlanLists.chosen;
    return {
      projects,
      pic_id: Number(form.pic_id.value),
      crew,
      drones,
      goal: form.goal.value,
      height_m: AgendaPlanCheck.height(),
      flight_area: AgendaPlanCheck.ownArea(),
      notam: {checked: form.notam_checked.checked, reference: form.notam_reference.value},
      ...AgendaPlanChoice.values(),
    };
  }

  function slotValues() {
    const values = {place_id: Number(form.place_id.value), ...times()};
    return Object.assign(values, ...AgendaProviders.all.map(provider => provider.planBody()));
  }

  function send() {
    const {mode, slot, team} = plan;
    if (mode === 'plan') return api('/api/operations', jsonRequest('POST', {...teamValues(), ...slotValues()}));
    if (mode === 'join') return api(`/api/operations/${slot.id}/teams`, jsonRequest('POST', teamValues()));
    return api('/api/operations/teams/' + team.id, jsonRequest('PUT', teamValues()));
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const {slot} = plan;
    if (!AgendaPlanLists.chosen.projects.length) {
      $('planError').textContent = 'Choose one or more projects.';
      return;
    }
    try {
      await send();
      $('planDialog').close();
      await AgendaPage.load();
      if (slot) AgendaSlot.open(slot.id);
    } catch (error) {
      $('planError').textContent = error.message;
    }
  };

  return {current, place, times, openNew, join, edit, joinOther};
})();
