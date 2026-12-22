// Calendar feed links (private to this person): all items, and one per item.
async function openCalendar(make) {
  $('calendarError').textContent = '';
  let d;
  try {
    d = make === 'new' ? await api('/api/bookings/calendar', {method: 'POST'})
      : make === 'off' ? (await api('/api/bookings/calendar', {method: 'DELETE'}), {token: null})
      : await api('/api/bookings/calendar');
  } catch (e) { $('calendarError').textContent = e.message; return; }
  const base = `${location.origin}/calendar/${d.token}/`;
  const feeds = [['all', 'All items'], ...data.things.filter(t => t.active && t.can_view).map(t => [t.id, t.name])];
  $('calendarLinks').innerHTML = d.token ? `<table style="width:100%;border-collapse:collapse">${feeds.map(([key, name]) =>
    `<tr><td style="padding:4px 8px 4px 0;white-space:nowrap">${esc(name)}</td><td style="width:100%"><input readonly value="${esc(base + key + '.ics')}"
      style="width:100%" onfocus="this.select()" aria-label="Calendar link for ${esc(name)}"></td>
      <td style="padding-left:6px"><button type="button" class="sec" onclick="navigator.clipboard.writeText(this.closest('tr').querySelector('input').value).then(() => { this.textContent = 'Copied'; })">Copy</button></td></tr>`).join('')}</table>`
    : '<p>You have no calendar link yet.</p>';
  $('calendarActions').innerHTML = d.token
    ? `<button type="button" class="sec" onclick="confirmCalendar('new')">Replace link…</button>
       <button type="button" class="danger" onclick="confirmCalendar('off')">Turn off…</button>`
    : '<button type="button" onclick="openCalendar(\'new\')">Make my link</button>';
  if (!$('calendarDialog').open) $('calendarDialog').showModal();
}
function confirmCalendar(make) {
  actDialog(make === 'new' ? 'Replace link' : 'Turn off link', `<p style="margin:0">${make === 'new'
    ? 'Replace your link? Calendars that use the old one stop updating.' : 'Turn off your calendar link? Calendars that use it stop updating.'}</p>`,
    make === 'new' ? 'Replace' : 'Turn off', async () => { await openCalendar(make); return true; });
}
