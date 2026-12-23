// The details of a person on the Overview of their page: projects, aircraft they are responsible for, qualifications
// and, for the person, the account.
// From detail-format.js: DetailFormat. From detail-links.js: DetailLinks. From detail-person-tabs.js: DetailPersonTabs.
// From the theme: esc, inTypeGroups, Times.
window.DetailInfoPerson = (() => {
  const {chipLink, chipSection, countHtml, infoRow} = DetailFormat;

  function projectsHtml(projects) {
    const chips = projects.map(project => chipLink(`/projects/${project.id}`, esc(project.name)));
    return `<h3 class="detail-label">Projects ${countHtml(projects.length)}</h3>
      <div class="detail-chips">${chips.join('') || '<span class="mute">None</span>'}</div>`;
  }

  function aircraftChip(aircraft) {
    const {unique_id: serial, status} = aircraft;
    const title = [serial, status].filter(Boolean).join(' · ') || 'No serial or status';
    const html = esc(aircraft.name)
      + (serial ? ` <span class="mute">${esc(serial)}</span>` : '')
      + (status ? ` <span class="mute">· ${esc(status)}</span>` : '');
    return chipLink(`/aircraft/${aircraft.id}`, html, title);
  }

  // The aircraft this person is the responsible person of (issue 225)
  const responsibleHtml = aircraft =>
    aircraft.length ? chipSection('Responsible for', aircraft.map(aircraftChip)) : '';

  // ---- Qualifications

  const DOWNLOAD_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">'
    + '<path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" stroke-width="1.6"'
    + ' stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const evidenceUrl = qualification => `/api/qualification-submissions/${qualification.id}/evidence`;

  function qualificationTitle(qualification) {
    const {number, valid_from: from, valid_until: until} = qualification;
    return [
      number ? `Number ${number}` : '',
      from ? `Valid from ${from}` : '',
      until ? `${qualification.expired ? 'Expired on' : 'Valid until'} ${until}` : '',
      qualification.internal ? 'Internal' : '',
    ].filter(Boolean).join(' · ');
  }

  // The name opens the evidence: in a new tab when a browser can show it, else as a download
  function qualificationName(qualification) {
    const name = esc(qualification.category);
    const url = evidenceUrl(qualification);
    if (!qualification.has_evidence) return `<span>${name}</span>`;
    if (!qualification.viewable) return `<a href="${url}" title="Download">${name}</a>`;
    return `<a href="${url}/view" target="_blank" rel="noopener" title="View in a new tab">${name}</a>`;
  }

  function downloadLink(qualification) {
    if (!qualification.has_evidence || !qualification.viewable) return '';
    return `<a class="qual-dl" href="${evidenceUrl(qualification)}" title="Download"`
      + ` aria-label="Download ${esc(qualification.category)}">${DOWNLOAD_ICON}</a>`;
  }

  function qualificationChip(qualification) {
    const {number} = qualification;
    const download = downloadLink(qualification);
    const className = `chip qual-chip${qualification.expired ? ' expired' : ''}${download ? '' : ' plain'}`;
    return `<span class="${className}" title="${esc(qualificationTitle(qualification))}">`
      + qualificationName(qualification)
      + (number ? `<span class="qual-number">${esc(number)}</span>` : '')
      + `${download}</span>`;
  }

  const chipsHtml = qualifications =>
    `<div class="detail-chips">${qualifications.map(qualificationChip).join('')}</div>`;

  // With type groups (People → Qualification types) one line per group: its name, then its chips
  function groupedChipsHtml(qualifications) {
    if (!qualifications.some(qualification => (qualification.grp || '').trim())) return chipsHtml(qualifications);
    const groupName = name => `<span class="chip-group-name">${esc(name)}</span>`;
    return `<div class="chip-groups">${window.inTypeGroups(qualifications, groupName, chipsHtml)}</div>`;
  }

  // qualifications: {items}, missing for who may not see them
  function qualificationsHtml(qualifications) {
    if (!qualifications) return '';
    const approved = qualifications.items.filter(qualification => qualification.status === 'approved');
    const current = approved.filter(qualification => !qualification.expired);
    const past = approved.filter(qualification => qualification.expired);
    const none = text => `<div class="detail-chips"><span class="mute">${text}</span></div>`;
    return `<h3 class="detail-label">Current qualifications ${countHtml(current.length)}</h3>
      ${current.length ? groupedChipsHtml(current) : none('None approved.')}
      <details><summary>Past qualifications ${countHtml(past.length)}</summary>
        ${past.length ? groupedChipsHtml(past) : none('None')}</details>`;
  }

  // ---- The account, for the person; administrators have it on the Account tab

  function accountHtml(person) {
    if (DetailPersonTabs.isAvailable() || !person.self) return '';
    const otherNames = (person.names || person.aliases || []).filter(name => name !== person.name);
    const email = esc(person.email);
    const project = person.default_project;
    const rows = [
      infoRow('Username', esc(person.username)),
      infoRow('Email', person.email ? `<a href="mailto:${email}">${email}</a>` : ''),
      infoRow('Other names / aliases', esc(otherNames.join(', '))),
      infoRow('Default project', project ? DetailLinks.item('projects', project.id, project.name) : ''),
      infoRow('Account created', esc(Times.date(person.created_at))),
      infoRow('Last sign-in', esc(Times.dateTime(person.last_login))),
    ];
    return `<details><summary>Account details</summary>
      <div class="kv account-info">${rows.join('')}</div></details>`;
  }

  const html = person => projectsHtml(person.projects || [])
    + responsibleHtml(person.responsible_for || [])
    + qualificationsHtml(person.qualifications)
    + accountHtml(person);

  return {html};
})();
