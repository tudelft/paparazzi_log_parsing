// The breakdown cards on the Overview: flights and hours per aircraft, project, location and crew member, the most
// hours first. A card shows five rows, all with Show all.
// From detail-state.js: DetailState, $. From detail-format.js: DetailFormat. From detail-links.js: DetailLinks.
// From the theme: esc.
window.DetailBreakdowns = (() => {
  const state = DetailState;
  const FIRST_ROWS = 5;

  // ---- What a flight counts for: {key, name, html}, or null for none; isNone: the row of flights without one

  function aircraftOf(flight) {
    const name = flight.aircraft || '';
    return {
      key: flight.drone_id != null ? `fleet ${flight.drone_id}` : `name ${name.toLowerCase()}`,
      name: name || 'Unknown',
      html: DetailLinks.aircraft(flight),
    };
  }

  const projectOf = flight => ({
    key: flight.project_id ?? 'none',
    isNone: flight.project_id == null,
    name: flight.project_name || 'No project',
    html: DetailLinks.project(flight),
  });

  function placeOf(flight) {
    const {takeoff_place_id: id, takeoff_place: name} = flight;
    return {
      key: id ?? 'none',
      isNone: id == null,
      name: name || 'Unnamed location',
      html: id != null ? DetailLinks.item('locations', id, name) : '<span class="mute">Unnamed location</span>',
    };
  }

  function personOf(flight, role) {
    const user = flight[`${role}_user`];
    const rawName = (flight[role] || '').trim();
    if (!user && !rawName) return null;
    return {
      key: user ? `user ${user.id}` : `name ${rawName.toLowerCase()}`,
      name: user ? user.display_name : rawName,
      html: DetailLinks.person(flight, role),
    };
  }

  // ---- The cards

  const CARDS = [
    {title: 'Aircraft', nameLabel: 'Aircraft', groupOf: aircraftOf, isShown: () => state.kind !== 'aircraft'},
    {title: 'Projects', nameLabel: 'Project', groupOf: projectOf, isShown: () => state.kind !== 'projects'},
    {title: 'Locations', nameLabel: 'Location', help: 'By takeoff location.', groupOf: placeOf,
      isShown: () => state.kind !== 'locations'},
    {title: 'PIC', nameLabel: 'PIC', help: 'Pilot in command.', groupOf: flight => personOf(flight, 'pic'),
      isShown: () => state.kind !== 'people'},
    {title: 'PAC', nameLabel: 'PAC', help: 'Payload / co-pilot.', groupOf: flight => personOf(flight, 'pac'),
      isShown: () => state.kind !== 'people'},
  ];

  const byHours = (a, b) => b.seconds - a.seconds || b.flights - a.flights || a.name.localeCompare(b.name);

  // The groups of the flights: {name, html, flights, seconds}
  function groupsOf(flights, groupOf) {
    const groups = new Map();
    for (const flight of flights) {
      const found = groupOf(flight);
      if (!found) continue;
      if (!groups.has(found.key)) groups.set(found.key, {...found, flights: 0, seconds: 0});
      const group = groups.get(found.key);
      group.flights += flight.flight_count || 1;
      group.seconds += flight.duration_s || 0;
    }
    return [...groups.values()].sort(byHours);
  }

  function rowHtml(group, index, isOpen) {
    const extra = index >= FIRST_ROWS ? ` class="extra-row"${isOpen ? '' : ' hidden'}` : '';
    return `<tr${extra}><td>${group.html}</td><td class="num">${group.flights}</td>`
      + `<td class="num">${DetailFormat.hours(group.seconds)}</td></tr>`;
  }

  const buttonText = (isOpen, count) => isOpen ? 'Show fewer' : `Show all ${count}`;

  function buttonHtml(title, isOpen, count) {
    if (count <= FIRST_ROWS) return '';
    return `<button type="button" class="show-all" data-breakdown="${title}" aria-expanded="${isOpen}">`
      + `${buttonText(isOpen, count)}</button>`;
  }

  function cardHtml(card, flights) {
    const {title, nameLabel, help} = card;
    const groups = groupsOf(flights, card.groupOf);
    const count = groups.filter(group => !group.isNone).length;
    const isOpen = state.openBreakdowns.has(title);
    const rows = groups.map((group, index) => rowHtml(group, index, isOpen)).join('');
    const helpHtml = help ? `<details class="help-text"><summary>Help</summary><p>${help}</p></details>` : '';
    return `<section class="card breakdown"><h2>${title} ${DetailFormat.countHtml(count)}</h2>${helpHtml}
      <table>
        <thead><tr><th>${nameLabel}</th><th class="num">Flights</th><th class="num">Hours</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="3" class="mute">No flights.</td></tr>'}</tbody>
      </table>${buttonHtml(title, isOpen, groups.length)}</section>`;
  }

  function draw(flights) {
    $('breakdowns').innerHTML = CARDS.filter(card => card.isShown()).map(card => cardHtml(card, flights)).join('');
  }

  // ---- Show all / Show fewer

  function toggle(button) {
    const title = button.dataset.breakdown;
    const card = button.closest('.breakdown');
    const isOpen = !state.openBreakdowns.has(title);
    if (isOpen) state.openBreakdowns.add(title);
    else state.openBreakdowns.delete(title);
    card.querySelectorAll('tr.extra-row').forEach(row => { row.hidden = !isOpen; });
    button.setAttribute('aria-expanded', String(isOpen));
    button.textContent = buttonText(isOpen, card.querySelectorAll('tbody tr').length);
    state.saveUrl();
  }

  $('breakdowns').addEventListener('click', event => {
    const button = event.target.closest('[data-breakdown]');
    if (button) toggle(button);
  });

  return {draw};
})();
