// The preparation in Plan flight: the server checks the location, time and team after every change, and the dialog
// shows the weather, the checks, the flight area with its buffer on a map and how the location is booked. It is stored
// with the team on the server.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-map.js: AgendaMap. From agenda-preparation.js: AgendaPreparation. From agenda-plan.js: AgendaPlan.
// From agenda-plan-lists.js, agenda-plan-choice.js: AgendaPlanLists, AgendaPlanChoice.
// From uas_zones.js: UasZones. From area_editor.js: openAreaEditor.
window.AgendaPlanCheck = (() => {
  const {state, inAgendaZone, jsonRequest} = AgendaState;
  const {localTime, moment, span} = AgendaDates;
  const TYPING_MS = 300;
  const HOUR_MS = 3600e3;
  const HIGHEST_M = 1000;
  const form = $('planForm');
  let timer = null;
  let lastRequest = 0;  // only the latest answer is shown, also when an earlier one arrives later
  let checkedPlaceId = null;
  let ownArea = null;  // the team's own flight area, [[lat, lon], …]; null: the location's
  let shownArea = null;  // the area on the map: the team's own or the location's
  let map = null;
  let layers = null;

  const height = () => form.height_m.value ? Number(form.height_m.value) : null;

  // ---- Opening

  // team: the one to change, if any
  function start(team) {
    ownArea = team?.own_area ? team.preparation.area.area : null;
    checkedPlaceId = null;
    hideProviders();
    $('planNotamLink').innerHTML = AgendaPreparation.notamText(state.operations.notam_url);
    $('planJoinHint').hidden = true;
  }

  // With the dialog open: the map needs its size
  async function showMap() {
    try {
      await AgendaMap.load();
      if (!map) createMap();
    } catch {
      $('planAreaVerdict').textContent = 'The map could not be loaded.';
    }
    refresh(true);
  }

  function createMap() {
    map = AgendaMap.create('planMap');
    layers = L.layerGroup().addTo(map);
    UasZones.attach(map);
    map.on(L.Draw.Event.CREATED, event => {
      const corners = event.layer.getLatLngs()[0];
      setArea(corners.map(point => [Number(point.lat.toFixed(7)), Number(point.lng.toFixed(7))]));
    });
  }

  // ---- The team's own flight area

  function setArea(points) {
    ownArea = points;
    refresh(true);
  }

  // Draw or type it in the window-filling editor
  function editArea() {
    if (!map) return;
    const place = AgendaPlan.place();
    openAreaEditor({
      title: 'Flight area · ' + place.name,
      points: ownArea || shownArea,
      boundary: place.shape,
      onSave: setArea,
    });
  }

  // ---- How the location is booked elsewhere

  function hideProviders() {
    $('planBlocks').hidden = true;
    AgendaProviders.all.forEach(provider => provider.reset());
  }

  function mailNoteHtml(place, booking, startTime) {
    const at = booking.provider ? ' at ' + esc(booking.provider) : '';
    const note = `${esc(place.name)} is booked${at}: saving mails the request to `
      + `<strong>${esc(booking.mail_to)}</strong>.`;
    if (booking.lead_hours === null || booking.lead_hours === undefined) return note;
    const deadline = localTime(new Date(new Date(startTime).getTime() - booking.lead_hours * HOUR_MS));
    const late = ' <strong>That deadline has passed</strong>: the request still goes, but ask them directly as well.';
    return `${note} Book at least ${booking.lead_hours} h ahead, before <strong>${esc(moment(deadline))}</strong>.`
      + (deadline < inAgendaZone(new Date()) ? late : '');
  }

  // A new slot at a location booked by mail: who is asked, and the deadline (the slot start minus its hours ahead)
  function paintMailNote(place, startTime) {
    const {booking} = place;
    const isByMail = !!booking && !AgendaPlan.current().slot && !AgendaProviders.of(booking);
    $('planBooking').hidden = !isByMail;
    if (isByMail) $('planBooking').innerHTML = mailNoteHtml(place, booking, startTime);
  }

  // The picker of the location's booking provider, for a new slot; joining one keeps what is booked.
  function showPicker(place, body) {
    const provider = AgendaProviders.of(place.booking);
    if (provider && !AgendaPlan.current().slot) {
      provider.pick(place, body, {el: $('planBlocks'), form, onTime: () => refresh()});
      return;
    }
    hideProviders();
  }

  // ---- The answer

  function paintWeather(weather, when) {
    const fetched = weather.fetched_at ? ' · ' + new Date(weather.fetched_at).toTimeString().slice(0, 5) : '';
    $('planWeatherWhen').textContent = `forecast for ${when}${fetched}`;
    $('planWeather').innerHTML = AgendaPreparation.weatherHtml(weather);
  }

  function paintChecks(checks, when) {
    const day = when.split(' ').slice(0, 3).join(' ');  // "Tue 7 Jan"
    $('planChecksWhen').textContent = 'on ' + day;
    $('planChecks').innerHTML = AgendaPreparation.checksHtml(checks);
  }

  const linkHtml = (action, label) =>
    `<a href="#" class="op-act" onclick="AgendaPlanCheck.${action}; return false">${label}</a>`;

  function areaLinksHtml(area, place) {
    if (!map) return '';
    const change = ' ' + linkHtml('editArea()', area.area ? 'Change the area…' : 'Draw or enter an area…');
    if (!ownArea || !place.flight_area) return change;
    return `${change} · ${linkHtml('setArea(null)', "Use the location's area")}`;
  }

  function paintArea(area, zones, place) {
    shownArea = area.area || null;
    if (map) AgendaMap.draw(map, layers, place.shape, area);
    $('planBufferLabel').textContent = area.buffer_m ? `Buffer ${Math.round(area.buffer_m)} m` : 'Buffer';
    $('planAreaVerdict').innerHTML = AgendaPreparation.areaText(area, place) + areaLinksHtml(area, place)
      + AgendaPreparation.zonesHtml(area.area && zones);
  }

  // A new slot that overlaps someone's slot at the location
  function paintJoinHint(slots) {
    const other = AgendaPlan.current().slot ? null : slots[0];
    $('planJoinHint').hidden = !other;
    if (!other) return;
    $('planJoinHint').innerHTML = `${esc(other.person)}'s slot at this location, `
      + `${esc(span(other.start, other.end))}, overlaps this time. `
      + `<a href="#" onclick="AgendaPlan.joinOther(${other.id}); return false">Join that slot</a> `
      + 'instead of booking a second one.';
  }

  // ---- Checking

  function request(times) {
    const {slot} = AgendaPlan.current();
    const {crew, drones} = AgendaPlanLists.chosen;
    return {
      place_id: slot ? slot.place_id : Number(form.place_id.value),
      ...times,
      pic_id: Number(form.pic_id.value),
      crew,
      drones,
      ignore_id: slot ? slot.id : null,
      height_m: height(),
      flight_area: ownArea,
    };
  }

  function paintPlace(place) {
    const {max_height_m: maximum} = place;
    form.height_m.max = maximum || HIGHEST_M;
    form.height_m.placeholder = maximum ? `${maximum} (the maximum here)` : 'required for the buffer';
  }

  async function check() {
    const body = request(AgendaPlan.times());
    if (!body.place_id || !body.start || !body.end) return;
    const place = AgendaPlan.place();
    AgendaPlanChoice.paint();  // the location and the day decide the defaults and the valid authorisations
    if (checkedPlaceId && checkedPlaceId !== place.id) ownArea = body.flight_area = null;  // another location: its area
    checkedPlaceId = place.id;
    paintPlace(place);
    paintMailNote(place, body.start);
    showPicker(place, body);
    const number = ++lastRequest;
    try {
      const answer = await api('/api/operations/prepare', jsonRequest('POST', body));
      if (number !== lastRequest) return;
      const when = span(body.start, body.end);
      paintWeather(answer.weather, when);
      paintChecks(answer.checks, when);
      paintArea(answer.area, answer.zones, place);
      paintJoinHint(answer.slots);
      $('planError').textContent = '';
    } catch (error) {
      if (number === lastRequest) $('planError').textContent = error.message;
    }
  }

  // now: at once, not after a pause in the typing
  function refresh(now) {
    clearTimeout(timer);
    timer = setTimeout(check, now ? 0 : TYPING_MS);
  }

  return {start, showMap, refresh, editArea, setArea, height, ownArea: () => ownArea};
})();
