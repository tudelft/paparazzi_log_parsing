// The list cards of the Home page: Your projects, Your aircraft (from /api/home), Your qualifications, Training and
// Documents (off by default, from their own requests).
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From home-cards.js: HomeCards.
// From the theme: esc.
window.HomeLists = (() => {
  const state = HomeState;
  const {DAY_MS, SOON_DAYS, daysUntil, plural, rowHtml, shortDay, untilHtml} = HomeFormat;

  const MAX_ROWS = 5;
  const ROLES = {view: 'View', add: 'Upload', edit: 'Edit', full: 'Full', manager: 'Manager'};

  const chip = text => `<span class="chip">${text}</span>`;
  const link = (url, text) => `<a href="${esc(url)}">${esc(text)}</a>`;
  const linkInNewTab = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  const joined = parts => parts.filter(Boolean).join(' · ');

  // Fills the card `name`; it is hidden without rows
  function paintCard(name, rows) {
    $(`${name}Card`).hidden = !rows.length;
    $(`${name}List`).innerHTML = rows.join('');
  }

  // Of /api/documents, asked for only when the card is on; [] when it is off or the request fails
  async function documentsList(field, card) {
    if (!state.flags.documents || !HomeCards.isOn(card)) return [];
    const answer = await state.documents().catch(() => null);
    return answer?.[field] || [];
  }

  // ---- Your projects: your role, members and flights; for a manager the aircraft requests waiting

  function flightsHtml({flights, last_day: lastDay}) {
    if (!flights) return '';
    const last = lastDay ? ' · last ' + shortDay(lastDay) : '';
    return `<span title="Last flight ${esc(lastDay || '')}">${plural(flights, 'flight')}${last}</span>`;
  }

  function projectHtml(project) {
    const role = chip(esc(ROLES[project.role] || project.role));
    const requests = project.requests && `<a href="/aircraft">${plural(project.requests, 'aircraft request')}</a>`;
    return rowHtml(
      `${link(`/projects/${project.id}`, project.name)} ${role}`,
      joined([plural(project.members, 'member'), requests]),
      flightsHtml(project),
    );
  }

  function paintProjects() {
    const projects = state.data.projects || [];
    $('projectsCount').textContent = projects.length > 1 ? projects.length : '';
    paintCard('projects', projects.map(projectHtml));
  }

  // ---- Your aircraft: those the user is responsible for, then those flown as PIC most recently

  function aircraftHtml({id, name, responsible: isResponsible, last_flown: lastFlown, status}) {
    const detail = joined([isResponsible && 'You are responsible', lastFlown && 'flown ' + shortDay(lastFlown)]);
    return rowHtml(link(`/aircraft/${id}`, name), detail, status && chip(esc(status)));
  }

  function paintAircraft() {
    paintCard('aircraft', (state.data.aircraft || []).map(aircraftHtml));
  }

  // ---- Your qualifications: the current approved ones (as Documents → My qualifications), the one that ends first
  // on top

  const NO_EXPIRY = '9999';  // after every date
  const endOf = qualification => qualification.valid_until || NO_EXPIRY;

  function qualificationHtml({type, view, number, valid_until: until}) {
    return rowHtml(view ? linkInNewTab(view, type) : esc(type), number ? 'No. ' + esc(number) : '', untilHtml(until));
  }

  async function paintQualifications() {
    const qualifications = await documentsList('qualifications', 'qualifications');
    const sorted = [...qualifications].sort((a, b) => endOf(a).localeCompare(endOf(b)));
    const rows = sorted.slice(0, MAX_ROWS).map(qualificationHtml);
    const more = sorted.length - MAX_ROWS;
    if (more > 0) rows.push(rowHtml(link('/account?tab=qualifications', `${more} more`)));
    paintCard('qualifications', rows);
    HomeCards.layout();
  }

  // ---- Training: what is still to do, waiting for approval or expiring soon, then the latest passes

  const TO_DO = 0;
  const WAITING = 1;
  const EXPIRING = 2;
  const PASSED = 3;

  // The day a pass ends; null without one
  function passEnd({passed_at: passed, valid_days: days}) {
    if (!passed || !days) return null;
    return new Date(Date.parse(passed) + days * DAY_MS).toISOString().slice(0, 10);
  }

  function stageOf(training) {
    if (training.awaiting_approval) return WAITING;
    if (!training.passed_at) return TO_DO;
    const end = passEnd(training);
    return end && daysUntil(end) <= SOON_DAYS ? EXPIRING : PASSED;
  }

  function trainingDetail(training, stage) {
    if (stage === WAITING) return 'Waiting for approval';
    if (stage !== TO_DO) return `Passed ${shortDay(training.passed_at)}`;
    if (training.expired_pass) return 'Your pass expired: take it again';
    return esc(training.type_name ? 'Gives ' + training.type_name : 'Not done yet');
  }

  function trainingEnd(training, stage) {
    if (stage === TO_DO) return chip('To do');
    if (stage === WAITING) return '';
    const end = passEnd(training);
    return end ? untilHtml(end) : '✓';
  }

  function trainingHtml({training, stage}) {
    const name = link(`/training?id=${training.id}`, training.name);
    return rowHtml(name, trainingDetail(training, stage), trainingEnd(training, stage));
  }

  const passedAt = ({training}) => training.passed_at || '';

  async function paintTraining() {
    const answer = state.flags.training ? await state.trainings().catch(() => null) : null;
    const items = (answer?.trainings || [])
      .filter(training => training.active)
      .map(training => ({training, stage: stageOf(training)}))
      .sort((a, b) => a.stage - b.stage || passedAt(b).localeCompare(passedAt(a)));
    paintCard('training', items.slice(0, MAX_ROWS).map(trainingHtml));
    HomeCards.layout();
  }

  // ---- Documents: the latest uploads the user may see

  const uploadedAt = file => file.uploaded_at || '';

  function documentHtml(file) {
    const url = file.viewable ? file.view : file.download;
    return rowHtml(linkInNewTab(url, file.title), esc(file.description || ''), shortDay(file.uploaded_at));
  }

  async function paintDocuments() {
    const files = await documentsList('documents', 'documents');
    const latest = [...files].sort((a, b) => uploadedAt(b).localeCompare(uploadedAt(a))).slice(0, MAX_ROWS);
    paintCard('documents', latest.map(documentHtml));
    HomeCards.layout();
  }

  return {paintAircraft, paintDocuments, paintProjects, paintQualifications, paintTraining};
})();
