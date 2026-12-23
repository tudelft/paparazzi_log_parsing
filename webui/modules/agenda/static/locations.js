// The agenda at locations (modules/agenda), with Outdoor operations (LOGDB_OPERATIONS). In the Edit location dialog
// (page hooks of edit-location.js): Bookable for outdoor operations, the maximum height and External booking, by mail
// or a booking provider (page hook locations.booking_provider; TECHNICAL.md, Booking providers). On the location page
// (page hooks of detail.html): their rows in the details, and the default flight area with its 1:1 ground risk buffer
// on the map; it is drawn with Edit location → Edit boundary and flight area.
(() => {
  const TURF = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js';
  const $ = id => document.getElementById(id);
  const isMissing = value => value === null || value === undefined;
  const providers = () => Modules.call('locations.booking_provider').filter(Boolean);
  const providerOf = mode => providers().find(provider => provider.mode === mode);
  // The server has Outdoor operations on (in the Edit location dialog)
  const hasOperations = () => !!window.EditDialogs?.place.operations;

  // ---- Fields of the Edit location dialog (syncFields: of that dialog)

  const TITLES = {
    bookable: 'Off by default: only bookable outdoor locations can be chosen in Plan flight (Agenda, Outdoor '
      + 'operations)',
    mode: 'By mail: a slot planned here mails your mailbox to book it (and when teams join or leave, the time changes '
      + 'or it is cancelled); an administrator then enters the booking number.',
    lead: 'The deadline is this many hours before the slot; a reminder goes 12 h before it',
    tags: 'Every mail also ends with a Request details block (type, location, date, times, deadline, teams, booking '
      + 'number, reference S&lt;id&gt;) for mail flows',
    height: 'The highest a flight here may go. Plan flight starts from it; the ground risk buffer (1:1) is as wide as '
      + 'the planned height. The default flight area is drawn with Edit boundary and flight area (above).',
  };

  const BOOKABLE_HTML = `
        <label id="placeBookableField" hidden title="${TITLES.bookable}">
          <input type="checkbox" id="placeBookable" onchange="syncFields()"> Bookable for outdoor operations</label>`;

  const MAIL_HTML = `
          <div id="placeBookingMail" style="display:grid;gap:8px">
            <label class="field" title="Several addresses separated by commas">Mail to
              <input id="placeBookingTo" maxlength="300" placeholder="e.g. ops@example.org"></label>
            <label class="field">Mail
              <textarea id="placeBookingText" rows="4" maxlength="5000"
                placeholder="e.g. Please book {place} on {date} from {start} to {end} for {teams}."></textarea></label>
            <span class="mute" style="font-size:12px" title="${TITLES.tags}">Tags: {place} {provider} {date} {start}
              {end} {book_by} {teams} {booker} {reference} {request} · Markup: **bold**, "- " bullets</span>
          </div>`;

  const COMMON_HTML = `
          <div style="display:grid;grid-template-columns:1fr 9em;gap:8px" id="placeBookingCommon">
            <label class="field" id="placeBookingProviderField">Booked at
              <input id="placeBookingProvider" maxlength="80" placeholder="e.g. Test centre"></label>
            <label class="field" title="${TITLES.lead}" style="grid-column:2">Hours ahead
              <input id="placeBookingLead" type="number" min="0" max="720" placeholder="none"></label>
          </div>`;

  const HEIGHT_HTML = `
        <label class="field" id="placeHeightField" hidden title="${TITLES.height}">
          Maximum height for outdoor operations (m)
          <input type="number" id="placeMaxHeight" min="1" max="1000" placeholder="not set"
            style="width:10em"></label>`;

  function modeHtml() {
    const help = providers().map(provider => ' ' + esc(provider.help)).join('');
    const options = providers().map(provider => `<option value="${provider.mode}">${esc(provider.option)}</option>`);
    return `
          <label class="field" title="${TITLES.mode}${help}">Booked
            <select id="placeBookingMode" onchange="syncFields()">
              <option value="none">Only in our agenda</option>
              <option value="mail">By mail</option>
              ${options.join('')}
            </select></label>`;
  }

  const bookingHtml = () => `
        <div id="placeBookingField" hidden>${EditFrame.foldHtml('External booking', '', `
          <div style="display:grid;gap:8px">
            ${modeHtml()}${COMMON_HTML}${MAIL_HTML}
            ${providers().map(provider => provider.fields).join('')}
          </div>`)}</div>`;

  Modules.on('locations.fields', () => BOOKABLE_HTML + bookingHtml() + HEIGHT_HTML);

  // mode.id: the location's id, none while adding one
  Modules.on('locations.open', (place, mode) => {
    $('placeBookable').checked = !!place.bookable;
    $('placeMaxHeight').value = place.max_height_m || '';
    $('placeBookingMode').value = place.booking_mode || 'none';
    $('placeBookingProvider').value = place.booking_provider || '';
    $('placeBookingLead').value = place.booking_lead_hours ?? '';
    $('placeBookingTo').value = place.booking_mail_to || '';
    $('placeBookingText').value = place.booking_mail_text || '';
    providers().forEach(provider => provider.open(place, mode.id));
  });

  // Never bookable indoors
  Modules.on('locations.sync', () => {
    const mode = $('placeBookingMode').value;
    const modeText = $('placeBookingMode').selectedOptions[0]?.text || '';
    $('placeBookingField').querySelector('[data-fold-note]').textContent = `· ${modeText}`;
    const mayBook = hasOperations() && !$('placeIndoor').checked;
    const isBookable = mayBook && $('placeBookable').checked;
    $('placeBookableField').hidden = !mayBook;
    $('placeHeightField').hidden = $('placeBookingField').hidden = !isBookable;
    $('placeBookingMail').hidden = mode !== 'mail';
    $('placeBookingProviderField').hidden = !!providerOf(mode);  // it fills in Booked at itself
    $('placeBookingCommon').hidden = mode === 'none';
    $('edDialog').style.width = `min(${isBookable ? 600 : 420}px,calc(100% - 32px))`;
    providers().forEach(provider => provider.sync(provider.mode === mode));
  });

  // ---- Saving

  const BOOKING_KEYS = [
    'booking_mode',
    'booking_provider',
    'booking_lead_hours',
    'booking_mail_to',
    'booking_mail_text',
  ];

  Modules.on('locations.values', () => {
    if (!hasOperations()) return {};
    const mode = $('placeBookingMode').value;
    const height = $('placeMaxHeight').value;
    const leadHours = $('placeBookingLead').value;
    return {
      bookable: !$('placeIndoor').checked && $('placeBookable').checked,
      max_height_m: height ? Number(height) : null,
      booking_mode: mode,
      booking_provider: $('placeBookingProvider').value.trim(),
      booking_lead_hours: leadHours === '' ? null : Number(leadHours),
      booking_mail_to: $('placeBookingTo').value.trim(),
      booking_mail_text: $('placeBookingText').value,
      ...providerOf(mode)?.values(),
    };
  });

  // What to send: only what changed; a new location is saved with only Bookable
  Modules.on('locations.save', (values, before, isNew) => {
    if (!hasOperations()) return {};
    if (isNew) return values.bookable ? {bookable: true} : {};
    const body = {};
    if (values.bookable !== before.bookable) body.bookable = values.bookable;
    if (values.max_height_m !== before.max_height_m) body.max_height_m = values.max_height_m;
    const keys = [...BOOKING_KEYS, ...(providerOf(values.booking_mode)?.keys || [])];
    const isChanged = key => JSON.stringify(values[key]) !== JSON.stringify(before[key]);
    if (!keys.some(isChanged)) return body;
    for (const key of keys) {
      if (key in values) body[key] = values[key];
    }
    return body;
  });

  // ---- The flight area on the location page's map

  let turfLoad = null;  // the promise, once asked for

  // Bolder when it crosses the boundary (the server says whether it stays inside)
  function bufferLayer({flight_area: area, max_height_m: distanceM, flight_area_inside: isInside}) {
    const ring = [...area, area[0]].map(([lat, lon]) => [lon, lat]);
    const buffer = turf.buffer(turf.polygon([ring]), distanceM, {units: 'meters', steps: 16});
    const points = buffer.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]);
    const style = isInside ? {weight: 2, fillOpacity: .06} : {weight: 4, fillOpacity: .18};
    return L.polygon(points, {color: '#cf222e', dashArray: '6 4', interactive: false, ...style});
  }

  async function drawBuffer(place, layer) {
    turfLoad = turfLoad || window.loadThemeScript(TURF);
    try {
      await turfLoad;
      bufferLayer(place).addTo(layer);
    } catch {
      // without Turf there is no buffer outline
    }
  }

  Modules.on('locations.map', (place, layer) => {
    if (!place?.flight_area || !place.operations) return;
    L.polygon(place.flight_area, {color: '#1a7f37', weight: 2, fillOpacity: .25, interactive: false}).addTo(layer);
    if (place.max_height_m) drawBuffer(place, layer);
  });

  // ---- Editing the flight area

  Modules.on('locations.area', place => hasOperations() && place.bookable);

  async function removeArea(place, errorElement, reload) {
    const response = await fetch('/api/admin/places/' + place.id, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({flight_area: null}),
    });
    if (!response.ok) {
      const answer = await response.json().catch(() => ({}));
      errorElement.textContent = answer.error || 'Could not remove the flight area.';
      return false;
    }
    reload();
    return true;
  }

  // Edit location → ⋯ and a Locations row's ⋯. page: {confirm(title, body, ok, run, danger), reload()}
  Modules.on('locations.more', (place, page) => {
    if (!hasOperations() || !place.flight_area) return [];
    const question = `<p style="margin:0">Remove the default flight area of <b>${esc(place.name)}</b>? Plans keep the
      area they were made with.</p>`;
    const ask = () => page.confirm('Remove flight area', question, 'Remove',
      errorElement => removeArea(place, errorElement, page.reload), true);
    return [['Remove flight area…', ask, true]];
  });

  // ---- The location page's details

  function bookingText(place) {
    const provider = providerOf(place.booking_mode);
    if (!provider && place.booking_mode !== 'mail') return 'Only in our agenda';
    const at = place.booking_provider ? ' · at ' + place.booking_provider : '';
    const ahead = isMissing(place.booking_lead_hours) ? '' : ` · ${place.booking_lead_hours} h ahead`;
    if (provider) return provider.details + at + ahead;
    return `By mail${at}${ahead}${place.booking_mail_to ? ' · to ' + place.booking_mail_to : ''}`;
  }

  function areaHtml(place, isAdmin) {
    if (!place.flight_area) {
      return isAdmin ? '<span class="mute">None: Edit location → Edit boundary and flight area</span>' : '';
    }
    if (!place.max_height_m) return 'Drawn · set the maximum height for the buffer';
    const verdict = place.flight_area_inside
      ? '<span style="color:var(--ok);font-weight:600">✓ inside the location</span>'
      : '<span style="color:var(--err);font-weight:600">! crosses the boundary</span>';
    return `Drawn · ground risk buffer 1:1: ${place.max_height_m} m ${verdict}`;
  }

  // row(label, html): one row, left out when empty
  Modules.on('locations.details', (place, row, isAdmin) => {
    if (!place.operations) return '';
    const bookable = place.indoor ? '' : row('Outdoor operations', place.bookable ? 'Bookable' : 'Not bookable');
    if (!place.bookable) return bookable;
    return bookable
      + row('Maximum height', place.max_height_m ? place.max_height_m + ' m' : '')
      + row('External booking', esc(bookingText(place)))
      + row('Flight area', areaHtml(place, isAdmin));
  });
})();
