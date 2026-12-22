// ---- Outdoor operations (LOGDB_OPERATIONS): Plan flight books a slot at a location for your team, Join adds your
// team to a slot, and the slot dialog lists its teams. The preparation (weather, checks, NOTAM check) is shown while
// planning and stored with the team on the server.
let plan = null, planTimer = null, planCrew = [], planProjects = [], planDrones = [], planDroneNames = {}, planArea = null, planMap = null, planLayers = null, planPlace = null, planSeq = 0;
// mode: plan (a new slot), join (a slot's teams + yours), edit (your team in a slot)
async function openPlan(start, end, slot, team, placeId) {
  if (!ops) try { ops = await api('/api/operations/options'); } catch (e) { $('err').textContent = e.message; return; }
  if (!planChoice) try {
    const [o, a] = await Promise.all([api('/api/operators'), api('/api/authorisations')]);
    planChoice = {operators: o.operators, authorisations: a.authorisations, mayCategory: a.may_choose_categories || {}};
  } catch (e) { $('err').textContent = e.message; return; }
  if (!slot && !ops.places.length) {
    $('err').textContent = admin() ? 'No location can be booked yet: tick Bookable for outdoor operations on a location in Locations.'
      : 'No location can be booked for outdoor operations yet.';
    return;
  }
  plan = {mode: team ? 'edit' : slot ? 'join' : 'plan', slot, team};
  const f = $('planForm');
  $('planTitle').textContent = team ? 'Edit your team' : slot ? 'Join slot' : 'Plan flight';
  $('planOk').textContent = team ? 'Save' : slot ? 'Join' : 'Book';
  $('planSlot').hidden = !slot;
  if (slot) $('planSlot').textContent = `${slot.place} · ${span(slot.start, slot.end)}`;
  $('planPlaceField').hidden = $('planTimes').hidden = !!slot;
  f.place_id.innerHTML = ops.places.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  if (placeId && ops.places.some(x => x.id === placeId)) f.place_id.value = placeId;
  if (!start) { const d = new Date(inTz(new Date())); d.setHours(d.getHours() + 24, 0, 0, 0); start = local(d); }
  if (!end) { const d = new Date(start); d.setHours(d.getHours() + 3); end = local(d); }
  f.start.value = start; f.end.value = end;
  f.pic_id.innerHTML = ops.people.map(x => `<option value="${x.id}">${esc(x.name)}${x.id === me.id ? ' (you)' : ''}</option>`).join('');
  f.pic_id.value = team ? team.pic_id : me.id;
  planProjects = team ? team.projects.map(p => p.id) : ops.last_project_id ? [ops.last_project_id] : ops.projects.length === 1 ? [ops.projects[0].id] : [];
  planProjectNames = Object.fromEntries((team ? team.projects : []).map(p => [p.id, p.name]));
  planDrones = team ? team.drones.map(d => d.id) : [];
  planDroneNames = Object.fromEntries((team ? team.drones : []).map(d => [d.id, d.name]));  // also discarded ones
  f.goal.value = team ? team.goal : '';
  f.height_m.value = team && team.height_m ? team.height_m : '';
  planArea = team && team.own_area ? team.preparation.area.area : null;
  planPlace = null;
  bookingProviders.forEach(p => p.reset());
  $('planBlocks').hidden = true;
  planCrew = team ? team.crew.map(c => c.id) : [];
  const notam = team ? team.preparation.notam || {} : {};
  f.notam_checked.checked = !!notam.checked;
  f.notam_reference.value = notam.reference || '';
  $('planNotamLink').innerHTML = notamLink(ops.notam_url);
  $('planRule').textContent = ops.rule === 'approval' ? 'Your flight plan needs approval by an administrator or approver; it holds the time meanwhile.'
    : ops.rule ? 'Weather, checks and the NOTAM check are saved with your booking.' : '';
  $('planJoinHint').hidden = true;
  $('planError').textContent = '';
  delete f.operator_id.dataset.ready;
  delete f.category.dataset.ready;
  paintCrew();
  paintProjects();
  paintDrones();
  $('planDialog').showModal();
  needMap().then(() => {
    if (!planMap) {
      planMap = newMap('planMap');
      planLayers = L.layerGroup().addTo(planMap);
      UasZones.attach(planMap);
      planMap.on(L.Draw.Event.CREATED, e => { planArea = e.layer.getLatLngs()[0].map(p => [+p.lat.toFixed(7), +p.lng.toFixed(7)]); prepare(true); });
    }
    prepare(true);
  }).catch(() => { $('planAreaVerdict').textContent = 'The map could not be loaded.'; prepare(true); });
}
// A location booked elsewhere (by mail): who is asked, and the deadline (the slot start minus its hours ahead).
function paintBookingNote(place, start) {
  const b = place.booking, el = $('planBooking'), joining = plan && plan.slot;
  el.hidden = !b || !!joining || !!providerOf(b);
  if (el.hidden) return;
  const due = b.lead_hours != null ? local(new Date(new Date(start).getTime() - b.lead_hours * 3600e3)) : null;
  const late = due && due < inTz(new Date());
  el.innerHTML = `${esc(place.name)} is booked${b.provider ? ' at ' + esc(b.provider) : ''}: saving mails the request to <strong>${esc(b.mail_to)}</strong>.`
    + (due ? ` Book at least ${b.lead_hours} h ahead, before <strong>${esc(span(due, due).split('–')[0])}</strong>.` : '')
    + (late ? ' <strong>That deadline has passed</strong>: the request still goes, but ask them directly as well.' : '');
}
// The picker of the location's booking provider (Plan flight for a new slot; joining one keeps its blocks).
function pickBlocks(place, body) {
  const provider = providerOf(place.booking);
  if (provider && !(plan && plan.slot)) {
    provider.pick(place, body, {el: $('planBlocks'), form: $('planForm'), onTime: () => prepare()});
    return;
  }
  $('planBlocks').hidden = true;
  bookingProviders.forEach(p => p.reset());
}
// Draw or type the team's own flight area in the window-filling editor (area_editor.js).
let planShown = null;  // the area the map shows: the team's own or the location's
function drawPlanArea() {
  if (!planMap) return;
  const slot = plan && plan.slot, place = slot ? slot.geometry : ops.places.find(x => x.id === +$('planForm').place_id.value);
  openAreaEditor({title: 'Flight area · ' + place.name, points: planArea || planShown, boundary: place.shape,
                  onSave: points => { planArea = points; prepare(true); }});
}
function prepare(now) {
  clearTimeout(planTimer);
  planTimer = setTimeout(async () => {
    const f = $('planForm'), slot = plan && plan.slot;
    const body = {place_id: slot ? slot.place_id : +f.place_id.value, start: slot ? slot.start : f.start.value,
      end: slot ? slot.end : f.end.value, pic_id: +f.pic_id.value, crew: planCrew,
      drones: planDrones, ignore_id: slot ? slot.id : null,
      height_m: f.height_m.value ? +f.height_m.value : null, flight_area: planArea};
    if (!body.place_id || !body.start || !body.end) return;
    const place = slot ? slot.geometry : ops.places.find(x => x.id === body.place_id);
    paintChoice();  // the location and the day decide the defaults and the valid authorisations
    if (planPlace && planPlace !== place.id) { planArea = body.flight_area = null; }  // another location: its own area
    planPlace = place.id;
    f.height_m.max = place.max_height_m || 1000;
    paintBookingNote(place, body.start);
    pickBlocks(place, body);
    f.height_m.placeholder = place.max_height_m ? `${place.max_height_m} (the maximum here)` : 'required for the buffer';
    const seq = ++planSeq;  // only the latest answer is shown, also when an earlier one arrives later
    try {
      const d = await api('/api/operations/prepare', json('POST', body));
      if (seq !== planSeq) return;
      const day = span(body.start, body.end);
      $('planWeatherWhen').textContent = `forecast for ${day}` + (d.weather.fetched_at ? ' · ' + new Date(d.weather.fetched_at).toTimeString().slice(0, 5) : '');
      $('planWeather').innerHTML = weatherHTML(d.weather);
      $('planChecksWhen').textContent = 'on ' + day.split(' ').slice(0, 3).join(' ');
      $('planChecks').innerHTML = checksHTML(d.checks);
      planShown = d.area.area || null;
      if (planMap) drawArea(planMap, planLayers, place.shape, d.area);
      $('planBufferLabel').textContent = d.area.buffer_m ? `Buffer ${Math.round(d.area.buffer_m)} m` : 'Buffer';
      $('planAreaVerdict').innerHTML = areaText(d.area, place) + (planMap ? ` <a href="#" class="op-act" onclick="drawPlanArea(); return false">${d.area.area ? 'Change the area…' : 'Draw or enter an area…'}</a>`
        + (planArea && place.flight_area ? ` · <a href="#" class="op-act" onclick="planArea = null; prepare(true); return false">Use the location's area</a>` : '') : '')
        + zonesText(d.area.area && d.zones);
      const other = !slot && d.slots[0];
      $('planJoinHint').hidden = !other;
      if (other) $('planJoinHint').innerHTML = `${esc(other.person)}'s slot at this location, ${esc(span(other.start, other.end))}, overlaps this time. <a href="#" onclick="joinFromPlan(${other.id}); return false">Join that slot</a> instead of booking a second one.`;
      $('planError').textContent = '';
    } catch (e) { if (seq === planSeq) $('planError').textContent = e.message; }
  }, now ? 0 : 300);
}
async function joinFromPlan(id) {
  $('planDialog').close();
  const slot = await api('/api/operations/' + id).catch(e => { $('err').textContent = e.message; });
  if (slot) openPlan(null, null, slot);
}
$('planForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target, {mode, slot, team} = plan;
  if (!planProjects.length) { $('planError').textContent = 'Choose one or more projects.'; return; }
  const body = {projects: planProjects, pic_id: +f.pic_id.value, crew: planCrew,
    drones: planDrones, goal: f.goal.value,
    height_m: f.height_m.value ? +f.height_m.value : null, flight_area: planArea,
    notam: {checked: f.notam_checked.checked, reference: f.notam_reference.value},
    operator_id: f.operator_id.value ? +f.operator_id.value : null, ...categoryChoice(f.category.value)};
  if (mode === 'plan') Object.assign(body, {place_id: +f.place_id.value, start: f.start.value, end: f.end.value});
  if (mode === 'plan') bookingProviders.forEach(p => Object.assign(body, p.planBody()));
  try {
    await api(mode === 'plan' ? '/api/operations' : mode === 'join' ? `/api/operations/${slot.id}/teams` : `/api/operations/teams/${team.id}`,
      json(mode === 'edit' ? 'PUT' : 'POST', body));
    $('planDialog').close();
    await load();
    if (slot) openSlot(slot.id);
  } catch (e) { $('planError').textContent = e.message; }
};
