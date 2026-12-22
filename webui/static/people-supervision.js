// The Supervision tab: per supervisor the people they supervise. Administrators see everyone, a supervisor their own
// people. Its search, Include ended and folded supervisors are in the URL as p_*.
// From people-state.js: PeopleState, $. From people-profiles.js: PeopleProfiles. From people-page.js: PeoplePage.
// From the theme: esc.
window.PeopleSupervision = (() => {
  const state = PeopleState;
  const SHOWN_PROJECTS = 3;
  const END_NOTES = {ended: ' (ended)', soon: ' (within 3 months)'};

  const urlValue = name => state.urlParam('p_' + name);
  const isEndedShown = () => urlValue('ended') === '1';
  const foldedKeys = () => new Set(urlValue('fold').split(',').filter(Boolean));

  function saveValue(name, value) {
    state.saveInUrl({['p_' + name]: value, p_page: ''}, false);  // p_page: in old links
  }

  // ---- The groups: {key, id (null: external), name, people: [profile entry with its end status]}

  // External supervisors have no account: they are known by name
  const keyOf = supervisor => supervisor.id ? 'u' + supervisor.id : 'x' + supervisor.name.toLowerCase();

  const byRoleAndEnd = (a, b) => PeopleProfiles.byRole(a.profile?.role, b.profile?.role)
    || PeopleProfiles.byEndDesc(a.profile, b.profile)
    || a.name.localeCompare(b.name);

  function groups() {
    const byKey = new Map();
    for (const entry of state.profiles) {
      const status = PeopleProfiles.endStatus(entry);  // an incomplete profile can have ended too
      if (status === 'ended' && !isEndedShown()) continue;
      for (const supervisor of entry.profile?.supervisors || []) {
        if (!state.isAdmin() && supervisor.id !== state.me.id) continue;
        const key = keyOf(supervisor);
        if (!byKey.has(key)) byKey.set(key, {key, id: supervisor.id, name: supervisor.name, people: []});
        byKey.get(key).people.push({...entry, status});
      }
    }
    const all = [...byKey.values()];
    for (const group of all) group.people.sort(byRoleAndEnd);
    return all.sort((a, b) => (!a.id - !b.id) || a.name.localeCompare(b.name));  // external ones last
  }

  function matches(group, person, text) {
    const projects = person.projects.map(project => project.name);
    const values = [group.name, person.name, person.profile?.work || '', ...projects];
    return values.join(' ').toLowerCase().includes(text);
  }

  function matchingGroups() {
    const text = urlValue('sq').toLowerCase();
    return groups()
      .map(group => ({...group, people: group.people.filter(person => matches(group, person, text))}))
      .filter(group => group.people.length);
  }

  // ---- The rows

  function supervisorRowHtml(group, isFolded) {
    const own = group.id && PeopleProfiles.profileOf(group)?.profile;
    const place = group.id ? [own?.role, own?.department].filter(Boolean).map(esc).join(' · ') : 'External supervisor';
    const name = group.id ? `<a href="/people/${group.id}">${esc(group.name)}</a>` : esc(group.name);
    const count = state.counted(group.people.length, 'person', 'people');
    return `<tr class="sup" data-fold="${esc(group.key)}" aria-expanded="${!isFolded}"
      title="Click to ${isFolded ? 'show' : 'fold'} the people of ${esc(group.name)}">
      <td colspan="5"><span class="fold" aria-hidden="true">${isFolded ? '▸' : '▾'}</span>
        <span class="sup-name">${name}</span>
        <span class="mute"> · ${place ? place + ' · ' : ''}${count}</span></td></tr>`;
  }

  // "Mar 2027"; what is no date as it is
  function monthText(day) {
    const date = new Date(day + 'T00:00:00Z');
    if (isNaN(date)) return day;
    return date.toLocaleDateString('en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'});
  }

  function endCellHtml({profile, status}) {
    const day = profile.end_date || '';
    const text = profile.indefinite ? 'Indefinite' : esc(monthText(day));
    return `<td class="${status ? 'end-' + status : ''}" title="${esc(day)}${END_NOTES[status] || ''}">${text}</td>`;
  }

  function projectsCellHtml(projects) {
    const chips = projects.slice(0, SHOWN_PROJECTS)
      .map(project => `<a class="chip" href="/projects/${project.id}">${esc(project.name)}</a>`);
    if (projects.length > SHOWN_PROJECTS) {
      chips.push(`<span class="mute">+${projects.length - SHOWN_PROJECTS} more</span>`);
    }
    const names = projects.map(project => project.name).join(', ');
    return `<td class="projects" title="${esc(names)}">${chips.join('') || '<span class="mute">—</span>'}</td>`;
  }

  function personRowHtml(person) {
    const role = esc(person.profile.role || '');
    const work = esc(person.profile.work || '');
    const title = [person.name, person.profile.work].filter(Boolean).join(': ');
    return `<tr class="member">
      <td title="${esc(title)}"><a href="/people/${person.id}">${esc(person.name)}</a></td>
      <td title="${role}">${role}</td>
      ${endCellHtml(person)}
      <td title="${work}">${work}</td>
      ${projectsCellHtml(person.projects)}</tr>`;
  }

  function groupHtml(group, isFolded) {
    return supervisorRowHtml(group, isFolded) + (isFolded ? '' : group.people.map(personRowHtml).join(''));
  }

  // ---- Drawing

  function render() {
    const shown = matchingGroups();
    const folded = foldedKeys();
    const people = new Set(shown.flatMap(group => group.people.map(person => person.id)));
    const counts = [state.counted(shown.length, 'supervisor'), state.counted(people.size, 'person', 'people')];
    $('supervisionCount').textContent = counts.join(' · ');
    $('supervisionGroups').innerHTML = shown.map(group => groupHtml(group, folded.has(group.key))).join('')
      || '<tr><td colspan="5" class="mute">No matching people.</td></tr>';
  }

  // Only this table: drawing the whole page per keystroke is slow
  function search(text) {
    saveValue('sq', text);
    render();
  }

  // Also the number on the tab
  function showEnded(isChecked) {
    saveValue('ended', isChecked ? '1' : '');
    PeoplePage.render();
  }

  $('supervisionGroups').onclick = event => {
    const row = event.target.closest('tr.sup');
    if (!row || event.target.closest('a')) return;
    const folded = foldedKeys();
    const key = row.dataset.fold;
    if (!folded.delete(key)) folded.add(key);
    saveValue('fold', [...folded].join(','));
    render();
  };

  return {groups, render, search, showEnded};
})();
