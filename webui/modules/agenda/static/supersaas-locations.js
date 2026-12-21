// SuperSaaS in Edit location (modules/agenda, page hook locations.booking_provider of locations.js): the settings of a
// location booked there, Test, the fields and form in brief, the map and the bookers. Uses the fields of the Edit
// location dialog (placeBooking...) and esc of theme.js.
window.SuperSaasSettings = (() => {
  const $ = id => document.getElementById(id);
  let placeId = null;  // the location in Edit location (none while adding one)
  document.head.insertAdjacentHTML('beforeend', `<style>
  .ss .ss2 { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
  .ss details summary { cursor:pointer; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ss .chip { font-size:12px; border:1px solid var(--line); border-radius:9px; padding:0 6px; white-space:nowrap; }
  .ss .chip button { background:none; color:var(--mute); padding:0 0 0 3px; font-size:12px; }
</style>`);

  const fields = `
          <div id="placeSS" class="ss" style="display:grid;gap:6px">
            <label class="field" id="ssPageField" title="The address of their schedule page, e.g. https://www.supersaas.com/schedule/Account/Schedule">Schedule page<input id="ssPage" maxlength="300" placeholder="https://www.supersaas.com/schedule/…"></label>
            <div class="ss2"><label class="field" title="The shared SuperSaaS login the checksum belongs to">Login<input id="ssLogin" maxlength="200" autocomplete="off"></label>
              <label class="field" title="The checksum (MD5) from the location. Kept on the server and never shown again.">Checksum<input id="ssChecksum" type="password" maxlength="32" autocomplete="new-password"></label></div>
            <div class="ss2"><label class="field" title="Put on every booking the logbook makes, at most 50 characters. Tags: {reference} (the slot's number, S123; the logbook finds its bookings by it) and {booker} (who planned the slot)">Name on booking<input id="ssName" maxlength="50" placeholder="MAVLab {reference}"></label>
              <label class="field" title="Put on every booking the logbook makes">Mobile<input id="ssMobile" maxlength="31"></label></div>
            <div style="display:flex;align-items:center;gap:6px;font-size:13px"><span id="ssTestOut" class="mute">Test the settings before saving.</span>
              <label id="ssIdField" hidden style="display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:12px" title="The schedule's number (rp_id in the page source when logged in), when the logbook cannot read it itself">Schedule no. <input id="ssScheduleId" inputmode="numeric" maxlength="9" style="width:6em;padding:1px 4px"></label>
              <button type="button" class="sec" style="padding:0 8px;font-size:12px;margin-left:auto" onclick="SuperSaasSettings.testSS()">Test</button></div>
            <details><summary title="One per line, in the order Plan flight tries them: name: lowest-highest m, ★ (usual) or rarely (hidden unless asked for), a note. E.g. Testveld 8: 80-100 m ★ Taxitrack">Fields <span class="mute" id="ssFieldsBrief"></span></summary>
              <textarea id="ssFields" oninput="SuperSaasSettings.briefs()" rows="6" maxlength="3000" style="font-size:12px;width:100%" placeholder="Testveld 8: 80-100 m ★ Taxitrack"></textarea>
              <label style="font-size:12px" title="How long one block of their schedule lasts">Blocks of <input id="ssMinutes" type="number" min="15" max="720" style="width:5em;padding:1px 4px"> min</label></details>
            <details><summary title="Their booking form, answered the same way on every booking. One question per line: number (as in their form) | your words | the answer they get = how we show it. E.g. 1 | Pilot known | Ja = Yes">Their form <span class="mute" id="ssFormBrief"></span></summary>
              <textarea id="ssForm" oninput="SuperSaasSettings.briefs()" rows="6" maxlength="5000" style="font-size:12px;width:100%" placeholder="7 | Drone type | VTOL"></textarea></details>
            <details><summary title="An image of the fields, shown with Map in Plan flight">Map <span class="mute" id="ssMapBrief"></span></summary>
              <input type="file" id="ssMap" accept="image/png,image/jpeg,image/webp" style="font-size:12px" onchange="SuperSaasSettings.pickMap(this)"> <a href="#" id="ssMapRemove" style="font-size:12px" onclick="SuperSaasSettings.removeMap(); return false">Remove</a></details>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px"><span class="mute" title="Mailed when the logbook cannot book a planned flight there, and see Book there (SuperSaaS logged in). Administrators always.">Bookers</span>
              <span id="ssBookers" class="op-chips"></span><select id="ssAddBooker" style="font-size:12px;padding:1px 4px" onchange="SuperSaasSettings.addBooker(this)"></select></div>
          </div>`;

  function open(place, id) {
    placeId = id;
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
    if (window.EditDialogs?.place.operations) paintBookers();
  }
  function sync(ssOn) {
    $('placeSS').hidden = !ssOn;
    // the schedule page takes the place of Booked at
    if (ssOn !== ($('ssPageField').parentElement.id === 'placeBookingCommon'))
      ssOn ? $('placeBookingCommon').prepend($('ssPageField')) : $('placeSS').prepend($('ssPageField'));
    if (!$('placeSS').hidden) { ssBriefs(); paintBookers(); }
  }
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
    if (file.size > 2e6) { $('edError').textContent = 'The map is at most 2 MB.'; input.value = ''; return; }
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
    $('ssBookers').innerHTML = ssBookers.map(id => `<span class="chip">${esc(name(id))}<button type="button" aria-label="Remove ${esc(name(id))}" onclick="SuperSaasSettings.removeBooker(${id})">×</button></span>`).join(' ');
    $('ssAddBooker').innerHTML = '<option value="">+ Add…</option>' + ssPeople.filter(p => !ssBookers.includes(p.id)).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  }
  function addBooker(sel) { if (sel.value) ssBookers.push(+sel.value); paintBookers(); }

  const showScheduleNumber = error => { if (/Schedule no\./.test(error)) $('ssIdField').hidden = false; };
  Modules.on('locations.save_error', showScheduleNumber);
  const provider = {
    mode: 'supersaas', option: 'SuperSaaS (books automatically)', details: 'SuperSaaS, books automatically',
    help: 'SuperSaaS: the logbook books the blocks ticked in Plan flight there itself once the plan is approved, and'
      + ' cancels them again',
    fields, open, sync, values: ssValues, keys: [...SS_KEYS, 'bookers'],
  };
  Modules.on('locations.booking_provider', () => provider);
  return {
    testSS, briefs: ssBriefs, pickMap: pickSSMap, addBooker,
    removeMap() { ssMap = null; $('ssMapBrief').textContent = '· removed when saved'; },
    removeBooker(id) { ssBookers = ssBookers.filter(x => x !== id); paintBookers(); },
  };
})();
