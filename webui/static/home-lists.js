// Trainings and documents are asked for once (theme.js starts them next to /api/home) and shared by the cards.
let trainingsAnswer = null, documentsAnswer = null;
const trainingsData = () => trainingsAnswer || (trainingsAnswer = api('/api/trainings'));
const documentsData = () => documentsAnswer || (documentsAnswer = api('/api/documents'));
const shortDay = d => { if (!d) return ''; const [y, m, day] = Times.date(d).split('-'); return `${+day} ${MONTHS[m - 1]}${y !== Times.today().slice(0, 4) ? ' ' + y : ''}`; };
const daysUntil = d => Math.round((Date.parse(d.slice(0, 10) + 'T12:00:00Z') - Date.parse(Times.today() + 'T12:00:00Z')) / 864e5);
const li = (main, sub, end) => `<li><span class="grow"><div class="ellipsis">${main}</div>${sub ? `<div class="d ellipsis">${sub}</div>` : ''}</span>${end ? `<span class="end-val">${end}</span>` : ''}</li>`;
const untilText = d => { if (!d) return 'no expiry'; const n = daysUntil(d);
  return n < 0 ? `<span class="bad">expired ${shortDay(d)}</span>` : n <= 60 ? `<span class="soon">until ${shortDay(d)}</span>` : `until ${shortDay(d)}`; };
// Your qualifications: the current approved ones (from /api/documents, as Documents → My qualifications), the one
// that ends first on top.
const cardOn = key => !(data.cards?.off || DEFAULT_CARDS.off).includes(key);
async function paintQualifications() {
  const quals = flags.documents && cardOn('qualifications') ? ((await documentsData().catch(() => null))?.qualifications || []) : [];
  const sorted = [...quals].sort((a, b) => (a.valid_until || '9999').localeCompare(b.valid_until || '9999'));
  $('qualificationsCard').hidden = !sorted.length;
  $('qualificationsList').innerHTML = sorted.slice(0, 5).map(q => li(q.view ? `<a href="${esc(q.view)}" target="_blank" rel="noopener">${esc(q.type)}</a>` : esc(q.type),
    q.number ? 'No. ' + esc(q.number) : '', untilText(q.valid_until))).join('')
    + (sorted.length > 5 ? li(`<a href="/account?tab=qualifications">${sorted.length - 5} more</a>`) : '');
  layout();
}
// Training: what is still to do, waiting for approval or expiring soon, then the latest passes.
async function paintTraining() {
  const all = flags.training ? ((await trainingsData().catch(() => null))?.trainings || []).filter(t => t.active) : [];
  const expires = t => t.passed_at && t.valid_days ? new Date(Date.parse(t.passed_at) + t.valid_days * 864e5).toISOString().slice(0, 10) : null;
  const rank = t => !t.passed_at && !t.awaiting_approval ? 0 : t.awaiting_approval ? 1 : expires(t) && daysUntil(expires(t)) <= 60 ? 2 : 3;
  const items = all.map(t => ({t, r: rank(t)})).sort((a, b) => a.r - b.r || (b.t.passed_at || '').localeCompare(a.t.passed_at || ''));
  $('trainingCard').hidden = !items.length;
  $('trainingList').innerHTML = items.slice(0, 5).map(({t, r}) => li(`<a href="/training?id=${t.id}">${esc(t.name)}</a>`,
    r === 0 ? (t.expired_pass ? 'Your pass expired: take it again' : esc(t.type_name ? 'Gives ' + t.type_name : 'Not done yet'))
      : r === 1 ? 'Waiting for approval' : `Passed ${shortDay(t.passed_at)}`,
    r === 0 ? '<span class="chip">To do</span>' : r === 1 ? '' : expires(t) ? untilText(expires(t)) : '✓')).join('');
  layout();
}
// Your aircraft (/api/home): the ones the user is responsible for, then the ones flown as PIC most recently.
function paintAircraft() {
  const list = data.aircraft || [];
  $('aircraftCard').hidden = !list.length;
  $('aircraftList').innerHTML = list.map(a => li(`<a href="/aircraft/${a.id}">${esc(a.name)}</a>`,
    [a.responsible ? 'You are responsible' : '', a.last_flown ? 'flown ' + shortDay(a.last_flown) : ''].filter(Boolean).join(' · '),
    a.status ? `<span class="chip">${esc(a.status)}</span>` : '')).join('');
}
// Your projects (/api/home): your role, members and flights per project; for a manager the aircraft requests waiting.
const ROLES = {view: 'View', add: 'Upload', edit: 'Edit', full: 'Full', manager: 'Manager'};
function paintProjects() {
  const list = data.projects || [];
  $('projectsCard').hidden = !list.length;
  $('projectsCount').textContent = list.length > 1 ? list.length : '';
  $('projectsList').innerHTML = list.map(p => li(`<a href="/projects/${p.id}">${esc(p.name)}</a> <span class="chip">${esc(ROLES[p.role] || p.role)}</span>`,
    [plural(p.members, 'member'), p.requests ? `<a href="/aircraft">${plural(p.requests, 'aircraft request')}</a>` : ''].filter(Boolean).join(' · '),
    p.flights ? `<span title="Last flight ${esc(p.last_day || '')}">${plural(p.flights, 'flight')}${p.last_day ? ' · last ' + shortDay(p.last_day) : ''}</span>` : '')).join('');
}
// Documents: the latest uploads you may see (off by default).
async function paintDocuments() {
  const docs = flags.documents && cardOn('documents')
    ? ((await documentsData().catch(() => null))?.documents || []) : [];
  const latest = [...docs].sort((a, b) => (b.uploaded_at || '').localeCompare(a.uploaded_at || '')).slice(0, 5);
  $('documentsCard').hidden = !latest.length;
  $('documentsList').innerHTML = latest.map(d => li(`<a href="${esc(d.viewable ? d.view : d.download)}" target="_blank" rel="noopener">${esc(d.title)}</a>`,
    esc(d.description || ''), shortDay(d.uploaded_at))).join('');
  layout();
}
