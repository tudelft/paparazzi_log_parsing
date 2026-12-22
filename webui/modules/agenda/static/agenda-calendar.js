// The Subscribe dialog of the Agenda page: links to show the agenda in a calendar app, private to this person, one for
// all items and one per item.
// From agenda-state.js: AgendaState, $.
window.AgendaCalendar = (() => {
  const URL_PATH = '/api/bookings/calendar';
  // What the two rare actions ask, before they change the link
  const QUESTIONS = {
    replace: {
      title: 'Replace link',
      text: 'Replace your link? Calendars that use the old one stop updating.',
      ok: 'Replace',
    },
    turnOff: {
      title: 'Turn off link',
      text: 'Turn off your calendar link? Calendars that use it stop updating.',
      ok: 'Turn off',
    },
  };

  // ---- Requests; each gives the link's token, null without a link

  const read = async () => (await api(URL_PATH)).token;
  const make = async () => (await api(URL_PATH, {method: 'POST'})).token;

  async function turnOff() {
    await api(URL_PATH, {method: 'DELETE'});
    return null;
  }

  // ---- The dialog

  async function show(request) {
    $('calendarError').textContent = '';
    let token;
    try {
      token = await request();
    } catch (error) {
      $('calendarError').textContent = error.message;
      return;
    }
    $('calendarLinks').innerHTML = token ? linksHtml(token) : '<p>You have no calendar link yet.</p>';
    $('calendarActions').innerHTML = token
      ? `<button type="button" class="sec" onclick="AgendaCalendar.confirm('replace')">Replace link…</button>
         <button type="button" class="danger" onclick="AgendaCalendar.confirm('turnOff')">Turn off…</button>`
      : '<button type="button" onclick="AgendaCalendar.makeLink()">Make my link</button>';
    if (!$('calendarDialog').open) $('calendarDialog').showModal();
  }

  function linksHtml(token) {
    const things = AgendaState.state.data.things.filter(thing => thing.active && thing.can_view);
    const feeds = [{id: 'all', name: 'All items'}, ...things];
    return `<table style="width:100%;border-collapse:collapse">
      ${feeds.map(feed => linkHtml(feed.name, `${location.origin}/calendar/${token}/${feed.id}.ics`)).join('')}
    </table>`;
  }

  const linkHtml = (name, url) => `<tr>
    <td style="padding:4px 8px 4px 0;white-space:nowrap">${esc(name)}</td>
    <td style="width:100%"><input readonly value="${esc(url)}" style="width:100%" onfocus="this.select()"
      aria-label="Calendar link for ${esc(name)}"></td>
    <td style="padding-left:6px">
      <button type="button" class="sec" onclick="AgendaCalendar.copy(this)">Copy</button></td>
  </tr>`;

  async function copy(button) {
    await navigator.clipboard.writeText(button.closest('tr').querySelector('input').value);
    button.textContent = 'Copied';
  }

  // action: replace, turnOff
  function confirm(action) {
    const {title, text, ok} = QUESTIONS[action];
    actDialog(title, `<p style="margin:0">${text}</p>`, ok, async () => {
      await show(action === 'replace' ? make : turnOff);
      return true;  // an error shows in the dialog behind this one
    });
  }

  return {open: () => show(read), makeLink: () => show(make), confirm, copy};
})();
