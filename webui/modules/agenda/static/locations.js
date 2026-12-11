// The agenda on the Locations page (modules/agenda, page hooks of locations.html), with Outdoor operations
// (LOGDB_OPERATIONS): in Edit location Bookable for outdoor operations, the maximum height and External booking (by mail
// or SuperSaaS); their rows in the details; the default flight area with its 1:1 ground risk buffer on the map, drawn
// with ⋯ → Edit boundary and flight area and removed with ⋯ → Remove flight area. Uses the page's map, placeData,
// selectedPlace, showAll() and loadPlaces().
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const $ = id => document.getElementById(id);
  const operations = () => !!placeData.operations;  // the page's (top-level let: shared by name, not on window)
  let placeId = null;  // the location in Edit location (none while adding one)
  document.head.insertAdjacentHTML('beforeend', `<style>
  .ss .ss2 { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
  .ss details summary { cursor:pointer; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ss .chip { font-size:12px; border:1px solid var(--line); border-radius:9px; padding:0 6px; white-space:nowrap; }
  .ss .chip button { background:none; color:var(--mute); padding:0 0 0 3px; font-size:12px; }
</style>`);

  Modules.on('locations.fields', () => `
        <label id="placeBookableField" hidden title="Off by default: only bookable outdoor locations can be chosen in Plan flight (Agenda, Outdoor operations)"><input type="checkbox" id="placeBookable" onchange="syncFields()"> Bookable for outdoor operations</label>
        <fieldset id="placeBookingField" hidden style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;display:grid;gap:8px;margin:0">
          <legend style="font-size:12px;color:var(--mute)">External booking</legend>
          <label class="field" title="By mail: a slot planned here mails your mailbox to book it (and when teams join or leave, the time changes or it is cancelled); an administrator then enters the booking number. SuperSaaS: the logbook books the blocks ticked in Plan flight there itself once the plan is approved, and cancels them again">Booked<select id="placeBookingMode" onchange="syncFields()"><option value="none">Only in our agenda</option><option value="mail">By mail</option><option value="supersaas">SuperSaaS (books automatically)</option></select></label>
          <div style="display:grid;grid-template-columns:1fr 9em;gap:8px" id="placeBookingCommon">
            <label class="field" id="placeBookingProviderField">Booked at<input id="placeBookingProvider" maxlength="80" placeholder="e.g. Unmanned Valley"></label>
            <label class="field" title="The deadline is this many hours before the slot; a reminder goes 12 h before it" style="grid-column:2">Hours ahead<input id="placeBookingLead" type="number" min="0" max="720" placeholder="none"></label></div>
          <div id="placeBookingMail" style="display:grid;gap:8px">
            <label class="field" title="Several addresses separated by commas">Mail to<input id="placeBookingTo" maxlength="300" placeholder="e.g. ops@example.org"></label>
            <label class="field">Mail<textarea id="placeBookingText" rows="4" maxlength="5000" placeholder="e.g. Please book {place} on {date} from {start} to {end} for {teams}."></textarea></label>
            <span class="mute" style="font-size:12px" title="Every mail also ends with a Request details block (type, location, date, times, deadline, teams, booking number, reference S&lt;id&gt;) for mail flows">Tags: {place} {provider} {date} {start} {end} {book_by} {teams} {booker} {reference} {request} · Markup: **bold**, "- " bullets</span>
          </div>
          <div id="placeSS" class="ss" style="display:grid;gap:6px">
            <label class="field" id="ssPageField" title="The address of their schedule page, e.g. https://www.supersaas.com/schedule/Account/Schedule">Schedule page<input id="ssPage" maxlength="300" placeholder="https://www.supersaas.com/schedule/…"></label>
            <div class="ss2"><label class="field" title="The shared SuperSaaS login the checksum belongs to">Login<input id="ssLogin" maxlength="200" autocomplete="off"></label>
              <label class="field" title="The checksum (MD5) from the location. Kept on the server and never shown again.">Checksum<input id="ssChecksum" type="password" maxlength="32" autocomplete="new-password"></label></div>
            <div class="ss2"><label class="field" title="Put on every booking the logbook makes, at most 50 characters. Tags: {reference} (the slot's number, S123; the logbook finds its bookings by it) and {booker} (who planned the slot)">Name on booking<input id="ssName" maxlength="50" placeholder="MAVLab {reference}"></label>
              <label class="field" title="Put on every booking the logbook makes">Mobile<input id="ssMobile" maxlength="31"></label></div>
            <div style="display:flex;align-items:center;gap:6px;font-size:13px"><span id="ssTestOut" class="mute">Test the settings before saving.</span>
              <label id="ssIdField" hidden style="display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:12px" title="The schedule's number (rp_id in the page source when logged in), when the logbook cannot read it itself">Schedule no. <input id="ssScheduleId" inputmode="numeric" maxlength="9" style="width:6em;padding:1px 4px"></label>
              <button type="button" class="sec" style="padding:0 8px;font-size:12px;margin-left:auto" onclick="AgendaPlaces.testSS()">Test</button></div>
            <details><summary title="One per line, in the order Plan flight tries them: name: lowest-highest m, ★ (usual) or rarely (hidden unless asked for), a note. E.g. Testveld 8: 80-100 m ★ Taxitrack">Fields <span class="mute" id="ssFieldsBrief"></span></summary>
              <textarea id="ssFields" oninput="AgendaPlaces.briefs()" rows="6" maxlength="3000" style="font-size:12px;width:100%" placeholder="Testveld 8: 80-100 m ★ Taxitrack"></textarea>
              <label style="font-size:12px" title="How long one block of their schedule lasts">Blocks of <input id="ssMinutes" type="number" min="15" max="720" style="width:5em;padding:1px 4px"> min</label></details>
            <details><summary title="Their booking form, answered the same way on every booking. One question per line: number (as in their form) | your words | the answer they get = how we show it. E.g. 1 | Pilot known | Ja = Yes">Their form <span class="mute" id="ssFormBrief"></span></summary>
              <textarea id="ssForm" oninput="AgendaPlaces.briefs()" rows="6" maxlength="5000" style="font-size:12px;width:100%" placeholder="7 | Drone type | VTOL"></textarea></details>
            <details><summary title="An image of the fields, shown with Map in Plan flight">Map <span class="mute" id="ssMapBrief"></span></summary>
              <input type="file" id="ssMap" accept="image/png,image/jpeg,image/webp" style="font-size:12px" onchange="AgendaPlaces.pickMap(this)"> <a href="#" id="ssMapRemove" style="font-size:12px" onclick="AgendaPlaces.removeMap(); return false">Remove</a></details>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px"><span class="mute" title="Mailed when the logbook cannot book a planned flight there, and see Book there (SuperSaaS logged in). Administrators always.">Bookers</span>
              <span id="ssBookers" class="op-chips"></span><select id="ssAddBooker" style="font-size:12px;padding:1px 4px" onchange="AgendaPlaces.addBooker(this)"></select></div>
          </div></fieldset>
        <label class="field" id="placeHeightField" hidden title="The highest a flight here may go. Plan flight starts from it; the ground risk buffer (1:1) is as wide as the planned height. The default flight area is drawn with ⋯ → Edit boundary and flight area.">Maximum height for outdoor operations (m)<input type="number" id="placeMaxHeight" min="1" max="1000" placeholder="not set" style="width:10em"></label>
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
    const ss = place.supersaas || {};
    $('ssPage').value = ss.page || ''; $('ssLogin').value = ss.login || ''; $('ssChecksum').value = '';
    $('ssChecksum').placeholder = ss.checksum_set ? 'saved · type to replace' : '32 characters from the location';
    $('ssName').value = ss.name || 'MAVLab {reference}'; $('ssMobile').value = ss.mobile || '';
    $('ssFields').value = ss.fields || ''; $('ssForm').value = ss.form || ''; $('ssMinutes').value = ss.block_minutes || 120;
    $('ssMap').value = ''; ssMap = undefined; $('ssMapBrief').textContent = ss.has_map ? '· uploaded' : '· none';
    $('ssMapRemove').hidden = !ss.has_map;
    ssBookers = [...(ss.bookers || [])];
    $('ssScheduleId').value = ''; $('ssIdField').hidden = true;
    $('ssTestOut').textContent = ss.schedule_id ? `Schedule ${ss.schedule_id}.` : 'Test the settings before saving.';
    $('ssTestOut').className = 'mute';
    if (operations()) paintBookers();
  });
  Modules.on('locations.values', () => operations() ? {
    bookable: !$('placeIndoor').checked && $('placeBookable').checked,
    max_height_m: $('placeMaxHeight').value ? +$('placeMaxHeight').value : null,
    booking_mode: $('placeBookingMode').value, booking_provider: $('placeBookingProvider').value.trim(),
    booking_lead_hours: $('placeBookingLead').value === '' ? null : +$('placeBookingLead').value,
    booking_mail_to: $('placeBookingTo').value.trim(), booking_mail_text: $('placeBookingText').value,
    ...($('placeBookingMode').value === 'supersaas' ? ssValues() : {})} : {});
  Modules.on('locations.save', (v, was, isNew) => {
    if (!operations()) return {};
    const body = {};
    if (isNew ? v.bookable : v.bookable !== was.bookable) body.bookable = v.bookable;
    if (!isNew && v.max_height_m !== was.max_height_m) body.max_height_m = v.max_height_m;
    const bookingKeys = ['booking_mode', 'booking_provider', 'booking_lead_hours', 'booking_mail_to', 'booking_mail_text', ...(v.booking_mode === 'supersaas' ? [...SS_KEYS, 'bookers'] : [])];
    if (!isNew && bookingKeys.some(k => JSON.stringify(v[k]) !== JSON.stringify(was[k])))
      for (const k of bookingKeys) if (k in v) body[k] = v[k];
    return body;
  });
  Modules.on('locations.sync', () => sync());
  Modules.on('locations.save_error', error => { if (/Schedule no\./.test(error)) $('ssIdField').hidden = false; });

  // SuperSaaS: the settings as PUT /api/admin/places takes them (the checksum and map only when given).
  let ssMap, ssBookers = [], ssPeople = null;
  function ssValues() {
    const page = $('ssPage').value.trim(), account = (page.match(/\/schedule\/([^/]+)\//) || [])[1];
    return {booking_provider: $('placeBookingProvider').value.trim() || (account ? decodeURIComponent(account).replace(/_/g, ' ') : ''),
      supersaas_page: page, supersaas_login: $('ssLogin').value.trim(), supersaas_name: $('ssName').value.trim(),
      supersaas_mobile: $('ssMobile').value.trim(), supersaas_fields: $('ssFields').value, supersaas_form: $('ssForm').value,
      supersaas_block_minutes: +$('ssMinutes').value || 120, bookers: [...ssBookers].sort((a, b) => a - b),
      ...($('ssChecksum').value.trim() ? {supersaas_checksum: $('ssChecksum').value.trim()} : {}),
      ...(ssMap !== undefined ? {supersaas_map: ssMap} : {}),
      ...(/^\d+$/.test($('ssScheduleId').value.trim()) ? {supersaas_schedule_id: +$('ssScheduleId').value.trim()} : {})};
  }
  const SS_KEYS = ['supersaas_page', 'supersaas_login', 'supersaas_name', 'supersaas_mobile', 'supersaas_fields', 'supersaas_form', 'supersaas_block_minutes', 'supersaas_checksum', 'supersaas_map', 'supersaas_schedule_id'];
  async function testSS() {
    const out = $('ssTestOut');
    out.className = 'mute'; out.textContent = 'Testing…';
    const r = await fetch(`/api/admin/places/${placeId}/supersaas/test`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(ssValues())});
    const d = await r.json().catch(() => ({error: 'No answer.'}));
    if (!r.ok || d.error) {
      out.style.color = 'var(--err)'; out.textContent = '✗ ' + (d.error || 'Could not test.');
      if (/Schedule no\./.test(d.error || '')) $('ssIdField').hidden = false;
      return;
    }
    const have = new Set($('ssFields').value.split('\n').map(l => fieldKey(l.split(':')[0])).filter(Boolean));
    const missing = d.fields.filter(f => !have.has(fieldKey(f)));
    if (missing.length) $('ssFields').value = ($('ssFields').value.trim() ? $('ssFields').value.trim() + '\n' : '') + missing.map(f => f + ':').join('\n');
    out.style.color = '';
    out.innerHTML = `<span style="color:var(--ok)" title="Schedule ${d.schedule_id}">✓ Connected</span> · ${d.fields.length} free fields · ${d.blocks.length} blocks${d.blocks.length ? ' from ' + d.blocks[0] : ''} · ${d.bookings} booking${d.bookings === 1 ? '' : 's'}`
      + (missing.length ? ` · <span title="${esc(missing.join(', '))}">${missing.length} field${missing.length > 1 ? 's' : ''} added below</span>` : '');
    ssBriefs();
  }
  const fieldKey = n => { const m = (n || '').match(/(\d+)\s*$/); return m ? String(+m[1]) : (n || '').trim().toLowerCase(); };
  function ssBriefs() {
    const lines = $('ssFields').value.split('\n').filter(l => l.trim());
    const usual = lines.filter(l => /★|\busual\b/i.test(l)).map(l => fieldKey(l.split(':')[0]));
    $('ssFieldsBrief').textContent = lines.length ? `· ${lines.length}${usual.length ? ' · ★ ' + usual.join(', ') : ''}` : '· none yet: Test fills them in';
    const answers = $('ssForm').value.split('\n').filter(l => l.trim()).map(l => { const v = (l.split('|')[2] || '').split('='); return (v[1] || v[0]).trim(); });
    const common = answers.length ? answers.reduce((a, x, _, all) => all.filter(y => y === x).length > all.filter(y => y === a).length ? x : a, answers[0]) : '';
    const many = answers.filter(x => x === common).length > 2;
    $('ssFormBrief').textContent = answers.length ? '· ' + answers.filter(x => !many || x !== common).join(' · ') + (many ? ' · rest ' + common : '') : '· none';
  }
  function pickSSMap(input) {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 2e6) { $('nameError').textContent = 'The map is at most 2 MB.'; input.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { ssMap = reader.result; $('ssMapBrief').textContent = '· ' + file.name; };
    reader.readAsDataURL(file);
  }
  async function paintBookers() {
    if (!ssPeople) {
      ssPeople = [];
      try { const r = await fetch('/api/operations/options'); if (r.ok) ssPeople = (await r.json()).people || []; } catch (e) { /* no list */ }
    }
    const name = id => (ssPeople.find(p => p.id === id) || {name: '#' + id}).name;
    $('ssBookers').innerHTML = ssBookers.map(id => `<span class="chip">${esc(name(id))}<button type="button" aria-label="Remove ${esc(name(id))}" onclick="AgendaPlaces.removeBooker(${id})">×</button></span>`).join(' ');
    $('ssAddBooker').innerHTML = '<option value="">+ Add…</option>' + ssPeople.filter(p => !ssBookers.includes(p.id)).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  }
  function addBooker(sel) { if (sel.value) ssBookers.push(+sel.value); paintBookers(); }
  // Bookable for outdoor operations: only when the server has them on (LOGDB_OPERATIONS), and never indoors.
  function sync() {
    $('placeBookableField').hidden = !operations() || $('placeIndoor').checked;
    $('placeHeightField').hidden = $('placeBookingField').hidden = $('placeBookableField').hidden || !$('placeBookable').checked;
    $('placeBookingMail').hidden = $('placeBookingMode').value !== 'mail';
    $('placeSS').hidden = $('placeBookingMode').value !== 'supersaas';
    $('placeBookingProviderField').hidden = $('placeBookingMode').value === 'supersaas';
    $('placeBookingCommon').hidden = $('placeBookingMode').value === 'none';
    $('nameForm').style.width = $('placeBookingField').hidden ? 'min(420px,calc(100% - 32px))' : 'min(600px,calc(100% - 32px))';
    const ssOn = $('placeBookingMode').value === 'supersaas';  // the schedule page takes the place of Booked at
    if (ssOn !== ($('ssPageField').parentElement.id === 'placeBookingCommon'))
      ssOn ? $('placeBookingCommon').prepend($('ssPageField')) : $('placeSS').prepend($('ssPageField'));
    if (!$('placeSS').hidden) { ssBriefs(); paintBookers(); }
  }

  // Outdoor operations: the selected location's default flight area with its 1:1 ground risk buffer (Turf draws the
  // buffer outline; the server says whether it stays inside). Admins draw it with ⋯ → Edit boundary and flight area.
  let areaLayers = null, turfLoad = null;
  function paintFlightArea(p) {
    if (!map) return;
    if (!areaLayers) areaLayers = L.layerGroup().addTo(map);
    areaLayers.clearLayers();
    if (!p || !p.flight_area || !operations() || showAll()) return;
    L.polygon(p.flight_area, {color: '#1a7f37', weight: 2, fillOpacity: .25, interactive: false}).addTo(areaLayers);
    if (!p.max_height_m) return;
    turfLoad = turfLoad || new Promise((ok, fail) => { const s = document.createElement('script');
      s.src = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js'; s.onload = ok; s.onerror = fail; document.head.append(s); });
    turfLoad.then(() => {
      if (selectedPlace !== p.id) return;
      const ring = [...p.flight_area.map(([lat, lon]) => [lon, lat]), [p.flight_area[0][1], p.flight_area[0][0]]];
      const b = turf.buffer(turf.polygon([ring]), p.max_height_m, {units: 'meters', steps: 16});
      L.polygon(b.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]), {color: '#cf222e',
        weight: p.flight_area_inside ? 2 : 4, fillOpacity: p.flight_area_inside ? .06 : .18, dashArray: '6 4', interactive: false})  // bolder: crosses the boundary
        .addTo(areaLayers);
    }).catch(() => {});
  }

  async function saveFlightArea(id, area) {
    try {
      const r = await fetch('/api/admin/places/' + id, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({flight_area: area})});
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not save the flight area.');
      $('mapMsg').textContent = '';
      await loadPlaces();
    } catch (e) { $('err').textContent = e.message; }
  }
  function removeFlightArea(id) {
    const p = placeData.places.find(x => x.id === id);
    $('actTitle').textContent = 'Remove flight area';
    $('actBody').innerHTML = `<p style="margin:0">Remove the default flight area of <b>${esc(p.name)}</b>? Plans keep the area they were made with.</p>`;
    $('actError').textContent = '';
    $('actOk').textContent = 'Remove';
    $('actOk').onclick = async () => { $('actDialog').close(); await saveFlightArea(id, null); };
    $('actDialog').showModal();
  }

  Modules.on('locations.area', p => operations() && p.bookable);
  Modules.on('locations.panel', p => {
    paintFlightArea(p);
    if (!p) return;
    if (!$('areaRemoveItem')) $('areaDrawItem').insertAdjacentHTML('afterend',
      '<button type="button" class="ext-item danger-item" role="menuitem" id="areaRemoveItem" onclick="AgendaPlaces.removeFlightArea(selectedPlace)">Remove flight area…</button>');
    $('areaDrawItem').textContent = operations() && p.bookable ? 'Edit boundary and flight area…' : 'Edit boundary…';
    $('areaRemoveItem').hidden = !(operations() && p.flight_area);
  });
  Modules.on('locations.details', (p, row, plainRow, admin) => !operations() ? '' : `
    ${!p.indoor ? row('placeBookable', 'Outdoor operations', p.bookable ? 'Bookable' : 'Not bookable') : ''}
    ${p.bookable ? row('placeMaxHeight', 'Maximum height', p.max_height_m ? p.max_height_m + ' m' : '') : ''}
    ${p.bookable ? row('placeBookingMode', 'External booking', p.booking_mode === 'supersaas'
      ? esc(`SuperSaaS, books automatically${p.booking_provider ? ' · at ' + p.booking_provider : ''}${p.booking_lead_hours != null ? ` · ${p.booking_lead_hours} h ahead` : ''}`)
      : p.booking_mode === 'mail'
      ? esc(`By mail${p.booking_provider ? ' · at ' + p.booking_provider : ''}${p.booking_lead_hours != null ? ` · ${p.booking_lead_hours} h ahead` : ''}${p.booking_mail_to ? ' · to ' + p.booking_mail_to : ''}`)
      : 'Only in our agenda') : ''}
    ${p.bookable ? plainRow('Flight area', !p.flight_area ? (admin ? '<span class="mute">None: ⋯ → Edit boundary and flight area</span>' : '')
      : 'Drawn' + (p.max_height_m ? ` · ground risk buffer 1:1: ${p.max_height_m} m ${p.flight_area_inside ? '<span style="color:var(--ok);font-weight:600">✓ inside the location</span>' : '<span style="color:var(--err);font-weight:600">! crosses the boundary</span>'}` : ' · set the maximum height for the buffer')) : ''}
`);

  window.AgendaPlaces = {testSS, briefs: ssBriefs, pickMap: pickSSMap, addBooker, removeFlightArea,
    removeMap() { ssMap = null; $('ssMapBrief').textContent = '· removed when saved'; },
    removeBooker(id) { ssBookers = ssBookers.filter(x => x !== id); paintBookers(); }};
})();
