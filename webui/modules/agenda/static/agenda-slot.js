let slotOpen = null, slotPrep = null;
async function openSlot(id) {
  let slot;
  try { slot = await api('/api/operations/' + id); } catch (e) { $('err').textContent = e.message; return; }
  slotOpen = slot;
  // Opening a slot looks at the location again: when its booking changed, the agenda behind it is drawn again
  const card = data.bookings.find(b => b.id === id);
  if (card && card.operation && slot.external && card.operation.external_status !== slot.external.status) load();
  $('slotTitle').innerHTML = `${esc(slot.place)} · ${esc(span(slot.start, slot.end))} <small class="mute" style="font-weight:400" title="The slot's reference: in its booking mails and on its bookings at the location">S${slot.id}</small>`;
  const label = {approved: 'Booked', pending: 'Waiting for approval', rejected: 'Not approved'};
  const x = slot.external, utc = t => t ? span(inTz(t), inTz(t)).split('–')[0] : '';
  const extHTML = x && providerOf(x) ? providerOf(x).slotHTML(slot) : x ? `<dl class="op-ext"><dt>${esc(x.provider || 'External booking')}</dt><dd><span class="op-st ${x.status === 'booked' ? 'approved' : 'pending'}">${x.status === 'booked' ? 'Booked' : 'Requested'}</span>
      ${x.status === 'booked' ? `${esc(x.ref)} · entered by ${esc(x.booked_by || '?')}` : 'not booked yet'}
      ${x.can_set ? ` <button type="button" class="sec" style="padding:1px 8px;font-size:12px" onclick="setBookingNumber()">${x.status === 'booked' ? 'Edit…' : 'Enter booking number…'}</button>` : ''}</dd>
    <dt>Requested</dt><dd>${esc(utc(x.requested_at))}, mailed to ${esc(x.mail_to)}${x.book_by ? ' · book by ' + esc(span(x.book_by, x.book_by).split('–')[0]) : ''}${x.reminded_at ? ' · reminder mailed ' + esc(utc(x.reminded_at)) : ''}</dd></dl>` : '';
  $('slotBody').innerHTML = extHTML + `<table class="op-teams"><tr><th>PIC</th><th>Project</th><th>Crew</th><th>Aircraft</th><th></th><th></th></tr>${slot.teams.map(t => `
    <tr><td><strong>${esc(t.pic)}</strong>${t.goal ? `<div class="mute" style="font-size:12px">${esc(t.goal)}</div>` : ''}${t.choice ? `<div class="mute" style="font-size:12px" title="Operator and category chosen for its flights">${esc(t.choice)}</div>` : ''}
      <div class="op-flights">${t.flights.length ? 'Flights: ' + t.flights.map(f => `<a href="/flight/${f.flight_id}" title="${esc(flightTip(f))}">${esc(flightTime(f))}</a>${t.can_link ? `<button type="button" title="Not this team's flight" aria-label="Unlink flight ${f.flight_id}" onclick="linkFlight(${t.id}, ${f.flight_id}, 'unlink')">✕</button>` : ''}`).join(' ') : 'No flights linked yet'}</div></td><td>${esc(t.projects.map(p => p.name).join(', ') || '–')}</td>
      <td>${esc(t.crew.map(c => c.name).join(', ') || '–')}</td><td>${esc(t.drones.map(d => d.name).join(', ') || '–')}</td>
      <td><span class="op-st ${t.status}" title="${esc(t.review_note || '')}">${label[t.status]}</span></td>
      <td class="acts"><button type="button" class="sec" onclick="toggleSlotPrep(${t.id})" aria-expanded="${slotPrep === t.id}">Preparation ${slotPrep === t.id ? '▾' : '▸'}</button>
        ${t.can_decide ? `<button type="button" onclick="decideTeam(${t.id}, 'approve')">Approve</button> <button type="button" class="danger" onclick="decideTeam(${t.id}, 'reject')">Reject</button>` : ''}
        ${t.can_edit ? `<button type="button" class="sec" onclick="openPlan(null, null, slotOpen, slotOpen.teams.find(x => x.id === ${t.id}))">Edit</button> <button type="button" class="danger" onclick="leaveTeam(${t.id})" title="${t.pic_id === me.id ? 'Take your team out of this slot' : `Take ${esc(t.pic)}'s team out of this slot`}">${t.pic_id === me.id ? 'Leave…' : 'Remove…'}</button>` : ''}</td></tr>
    ${slotPrep === t.id ? `<tr class="op-prep"><td colspan="6"><div class="op-cols"><div>
      <section class="op-sec"><h3>Flight area and ground risk buffer <small>1:1</small></h3><div class="op-map" id="prepMap"></div>
        <p style="margin:4px 0 0;font-size:13px">${t.preparation.area ? (t.preparation.area.height_m ? `Maximum height ${t.preparation.area.height_m} m · ${t.preparation.area.own_area ? 'own flight area' : "the location's flight area"}. ` : '') + areaText(t.preparation.area, slot.geometry) + zonesText(t.preparation.area.area && t.preparation.zones) : 'Planned before flight areas were kept.'}</p></section>
</div><div>
      <section class="op-sec"><h3>Weather <small>as planned ${esc((t.preparation.prepared_at || '').replace('T', ' ').slice(0, 16))} UTC</small></h3>${weatherHTML(t.preparation.weather)}</section>
      <section class="op-sec"><h3>Checks</h3>${checksHTML(t.preparation.checks)}</section>
      <section class="op-sec"><h3>Airspace and NOTAMs</h3>${t.preparation.notam && t.preparation.notam.checked ? '✓ Checked' : '! Not checked'}${t.preparation.notam && t.preparation.notam.reference ? ' · ' + esc(t.preparation.notam.reference) : ''}</section>
      </div></div></td></tr>` : ''}`).join('')}</table>`;
  const linkable = slot.teams.filter(t => t.can_link && t.status !== 'rejected');
  if (slot.other_flights.length) $('slotBody').insertAdjacentHTML('beforeend', `<h3 style="margin:12px 0 4px;font-size:14px">Other flights here</h3>
    <p class="mute" style="margin:0 0 4px;font-size:12px">At ${esc(slot.place)} during the slot, but not by a team's PIC, crew or aircraft.</p>
    <table class="op-teams">${slot.other_flights.map(f => `<tr><td><a href="/flight/${f.flight_id}">${esc(flightTime(f))}</a></td><td>${esc(f.aircraft || '–')}</td><td>${esc(f.pic || '–')}</td>
      <td class="acts">${linkable.map(t => `<button type="button" class="sec" onclick="linkFlight(${t.id}, ${f.flight_id}, 'link')">Link to ${esc(t.pic)}</button>`).join(' ')}</td></tr>`).join('')}</table>`);
  $('slotActions').innerHTML = (slot.can_join ? '<button type="button" class="primary" onclick="openPlan(null, null, slotOpen)">Join this slot…</button> ' : '')
    + (slot.can_move ? '<button type="button" class="sec" onclick="moveSlot()">Change time…</button> ' : '')
    + (slot.can_cancel ? '<button type="button" class="danger" onclick="cancelSlot()">Cancel slot…</button> ' : '')
    + `<button type="button" class="sec" onclick="$('slotDialog').close()">Close</button>`;
  $('slotError').textContent = '';
  if (!$('slotDialog').open) $('slotDialog').showModal();
  if (x && x.trying) setTimeout(() => { if ($('slotDialog').open && slotOpen && slotOpen.id === id) openSlot(id); }, 6000);
  const shown = slotPrep && slot.teams.find(t => t.id === slotPrep);
  if (shown) needMap().then(() => { const m = newMap('prepMap'); UasZones.attach(m); drawArea(m, L.layerGroup().addTo(m), slot.geometry.shape, shown.preparation.area); }).catch(() => {});
}
// A flight in the slot: its local takeoff time (and date when another day), linked by hand or matched.
function flightTime(f) {
  if (!f.takeoff_local) return 'Flight ' + f.flight_id;
  const t = f.takeoff_local.slice(11);
  return f.takeoff_local.slice(0, 10) === slotOpen.start.slice(0, 10) ? t : `${f.takeoff_local.slice(0, 10)} ${t}`;
}
const flightTip = f => [`Flight ${f.flight_id}`, f.takeoff_utc ? 'takeoff ' + f.takeoff_utc.slice(11, 19) + 'Z' : '', f.aircraft, f.pic ? 'PIC ' + f.pic : '', f.automatic ? 'matched by place, time and crew or aircraft' : 'linked by hand'].filter(Boolean).join(' · ');
