// The agenda at locations (modules/agenda, page hooks of the Edit location dialog in edit-dialogs.js and of the location
// page, detail.html), with Outdoor operations (LOGDB_OPERATIONS): in Edit location Bookable for outdoor operations, the
// maximum height and External booking (by mail or a booking provider); their rows in the location page's
// details; the default flight area with its 1:1 ground risk buffer on its map, drawn with Edit location → Edit boundary and flight
// area and removed with ⋯ → Remove flight area.
(function () {
  const $ = id => document.getElementById(id);
  const operations = () => !!window.EditDialogs?.place.operations;  // in the Edit location dialog
  // Booking providers (page hook locations.booking_provider; TECHNICAL.md, Booking providers), and the one of a mode
  const bookingProviders = () => Modules.call('locations.booking_provider').filter(Boolean);
  const chosenProvider = (mode = $('placeBookingMode').value) => bookingProviders().find(p => p.mode === mode);
  let placeId = null;  // the location in Edit location (none while adding one)
  Modules.on('locations.fields', () => `
        <label id="placeBookableField" hidden title="Off by default: only bookable outdoor locations can be chosen in Plan flight (Agenda, Outdoor operations)"><input type="checkbox" id="placeBookable" onchange="syncFields()"> Bookable for outdoor operations</label>
        <fieldset id="placeBookingField" hidden style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;display:grid;gap:8px;margin:0">
          <legend style="font-size:12px;color:var(--mute)">External booking</legend>
          <label class="field" title="By mail: a slot planned here mails your mailbox to book it (and when teams join or leave, the time changes or it is cancelled); an administrator then enters the booking number.${bookingProviders().map(p => ' ' + esc(p.help)).join('')}">Booked<select id="placeBookingMode" onchange="syncFields()"><option value="none">Only in our agenda</option><option value="mail">By mail</option>${bookingProviders().map(p => `<option value="${p.mode}">${esc(p.option)}</option>`).join('')}</select></label>
          <div style="display:grid;grid-template-columns:1fr 9em;gap:8px" id="placeBookingCommon">
            <label class="field" id="placeBookingProviderField">Booked at<input id="placeBookingProvider" maxlength="80" placeholder="e.g. Unmanned Valley"></label>
            <label class="field" title="The deadline is this many hours before the slot; a reminder goes 12 h before it" style="grid-column:2">Hours ahead<input id="placeBookingLead" type="number" min="0" max="720" placeholder="none"></label></div>
          <div id="placeBookingMail" style="display:grid;gap:8px">
            <label class="field" title="Several addresses separated by commas">Mail to<input id="placeBookingTo" maxlength="300" placeholder="e.g. ops@example.org"></label>
            <label class="field">Mail<textarea id="placeBookingText" rows="4" maxlength="5000" placeholder="e.g. Please book {place} on {date} from {start} to {end} for {teams}."></textarea></label>
            <span class="mute" style="font-size:12px" title="Every mail also ends with a Request details block (type, location, date, times, deadline, teams, booking number, reference S&lt;id&gt;) for mail flows">Tags: {place} {provider} {date} {start} {end} {book_by} {teams} {booker} {reference} {request} · Markup: **bold**, "- " bullets</span>
          </div>
          ${bookingProviders().map(p => p.fields).join('')}</fieldset>
        <label class="field" id="placeHeightField" hidden title="The highest a flight here may go. Plan flight starts from it; the ground risk buffer (1:1) is as wide as the planned height. The default flight area is drawn with Edit boundary and flight area (above).">Maximum height for outdoor operations (m)<input type="number" id="placeMaxHeight" min="1" max="1000" placeholder="not set" style="width:10em"></label>
`);
  Modules.on('locations.open', (place, mode) => {
    placeId = mode.id;
    $('placeBookable').checked = !!place.bookable;
    $('placeMaxHeight').value = place.max_height_m || '';
    $('placeBookingMode').value = place.booking_mode || 'none';
    $('placeBookingProvider').value = place.booking_provider || '';
    $('placeBookingLead').value = place.booking_lead_hours ?? '';
    $('placeBookingTo').value = place.booking_mail_to || '';
    $('placeBookingText').value = place.booking_mail_text || '';
    bookingProviders().forEach(p => p.open(place, placeId));
  });
  Modules.on('locations.values', () => operations() ? {
    bookable: !$('placeIndoor').checked && $('placeBookable').checked,
    max_height_m: $('placeMaxHeight').value ? +$('placeMaxHeight').value : null,
    booking_mode: $('placeBookingMode').value, booking_provider: $('placeBookingProvider').value.trim(),
    booking_lead_hours: $('placeBookingLead').value === '' ? null : +$('placeBookingLead').value,
    booking_mail_to: $('placeBookingTo').value.trim(), booking_mail_text: $('placeBookingText').value,
    ...(chosenProvider() ? chosenProvider().values() : {})} : {});
  Modules.on('locations.save', (v, was, isNew) => {
    if (!operations()) return {};
    const body = {};
    if (isNew ? v.bookable : v.bookable !== was.bookable) body.bookable = v.bookable;
    if (!isNew && v.max_height_m !== was.max_height_m) body.max_height_m = v.max_height_m;
    const provider = chosenProvider(v.booking_mode);
    const bookingKeys = ['booking_mode', 'booking_provider', 'booking_lead_hours', 'booking_mail_to', 'booking_mail_text',
      ...(provider ? provider.keys : [])];
    if (!isNew && bookingKeys.some(k => JSON.stringify(v[k]) !== JSON.stringify(was[k])))
      for (const k of bookingKeys) if (k in v) body[k] = v[k];
    return body;
  });
  Modules.on('locations.sync', () => sync());
  // Bookable for outdoor operations: only when the server has them on (LOGDB_OPERATIONS), and never indoors.
  function sync() {
    $('placeBookableField').hidden = !operations() || $('placeIndoor').checked;
    $('placeHeightField').hidden = $('placeBookingField').hidden = $('placeBookableField').hidden || !$('placeBookable').checked;
    $('placeBookingMail').hidden = $('placeBookingMode').value !== 'mail';
    $('placeBookingProviderField').hidden = !!chosenProvider();  // it fills in Booked at itself
    $('placeBookingCommon').hidden = $('placeBookingMode').value === 'none';
    $('edDialog').style.width = $('placeBookingField').hidden ? 'min(420px,calc(100% - 32px))' : 'min(600px,calc(100% - 32px))';
    bookingProviders().forEach(p => p.sync(p.mode === $('placeBookingMode').value));
  }

  // Outdoor operations: the location page's map shows its default flight area with its 1:1 ground risk buffer (Turf
  // draws the buffer outline; the server says whether it stays inside). Admins draw it with Edit location → Edit boundary and flight area.
  let turfLoad = null;
  Modules.on('locations.map', (p, layer) => {
    if (!p || !p.flight_area || !p.operations) return;
    L.polygon(p.flight_area, {color: '#1a7f37', weight: 2, fillOpacity: .25, interactive: false}).addTo(layer);
    if (!p.max_height_m) return;
    turfLoad = turfLoad || new Promise((ok, fail) => { const s = document.createElement('script');
      s.src = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js'; s.onload = ok; s.onerror = fail; document.head.append(s); });
    turfLoad.then(() => {
      const ring = [...p.flight_area.map(([lat, lon]) => [lon, lat]), [p.flight_area[0][1], p.flight_area[0][0]]];
      const b = turf.buffer(turf.polygon([ring]), p.max_height_m, {units: 'meters', steps: 16});
      L.polygon(b.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]), {color: '#cf222e',
        weight: p.flight_area_inside ? 2 : 4, fillOpacity: p.flight_area_inside ? .06 : .18, dashArray: '6 4', interactive: false})  // bolder: crosses the boundary
        .addTo(layer);
    }).catch(() => {});
  });

  Modules.on('locations.area', p => operations() && p.bookable);
  // Edit location → ⋯ (and a Locations row's ⋯): Remove flight area (ctx: confirm(title, body, ok, run, danger), reload())
  Modules.on('locations.more', (p, ctx) => operations() && p.flight_area ? [['Remove flight area…', () => ctx.confirm('Remove flight area',
    `<p style="margin:0">Remove the default flight area of <b>${esc(p.name)}</b>? Plans keep the area they were made with.</p>`, 'Remove', async out => {
      const r = await fetch('/api/admin/places/' + p.id, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({flight_area: null})});
      if (!r.ok) { out.textContent = (await r.json().catch(() => ({}))).error || 'Could not remove the flight area.'; return false; }
      ctx.reload();
      return true;
    }, true), true]] : []);
  const whereAndWhen = p => (p.booking_provider ? ' · at ' + p.booking_provider : '')
    + (p.booking_lead_hours != null ? ` · ${p.booking_lead_hours} h ahead` : '');
  // The location page's details (row(label, value): one row, left out when empty)
  Modules.on('locations.details', (p, row, admin) => !p.operations ? '' : `
    ${!p.indoor ? row('Outdoor operations', p.bookable ? 'Bookable' : 'Not bookable') : ''}
    ${p.bookable ? row('Maximum height', p.max_height_m ? p.max_height_m + ' m' : '') : ''}
    ${p.bookable ? row('External booking', chosenProvider(p.booking_mode)
      ? esc(chosenProvider(p.booking_mode).details + whereAndWhen(p))
      : p.booking_mode === 'mail'
      ? esc(`By mail${whereAndWhen(p)}${p.booking_mail_to ? ' · to ' + p.booking_mail_to : ''}`)
      : 'Only in our agenda') : ''}
    ${p.bookable ? row('Flight area', !p.flight_area ? (admin ? '<span class="mute">None: Edit location → Edit boundary and flight area</span>' : '')
      : 'Drawn' + (p.max_height_m ? ` · ground risk buffer 1:1: ${p.max_height_m} m ${p.flight_area_inside ? '<span style="color:var(--ok);font-weight:600">✓ inside the location</span>' : '<span style="color:var(--err);font-weight:600">! crosses the boundary</span>'}` : ' · set the maximum height for the buffer')) : ''}
`);
})();
