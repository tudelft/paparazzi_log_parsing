// The profile of a person on their page (accounts/profiles.py), shown only to the person, administrators and the
// person's supervisors: one line under the name, the rest in a popover (more ▾).
// From detail-state.js: DetailState, $. From the theme: esc, Times.
window.DetailProfile = (() => {
  const state = DetailState;
  const MAX_STUDENTS = 5;
  const MONTH_MS = 2629800000;
  const SEPARATOR = '<span class="sep">·</span>';

  // ---- Its parts as HTML. profile: the person's profile, {} when not filled in yet

  const muted = html => `<span class="m">${html}</span>`;
  const personLink = person => `<a href="/people/${person.id}">${esc(person.name)}</a>`;

  // Who can see the profile
  function audienceText(isSelf, name) {
    const readers = isSelf
      ? 'Visible to you, admins and your supervisors'
      : `Visible to ${name}, admins and ${name}'s supervisors`;
    return `${readers} (supervisors without the number). Role and department also show on People.`;
  }

  function supervisorsHtml(profile) {
    return (profile.supervisors || [])
      .map(person => person.id ? personLink(person) : `${esc(person.name)} ${muted('(external)')}`)
      .join(', ');
  }

  function hasEnded(student) {
    const {profile} = student;
    return profile && !profile.indefinite && profile.end_date && profile.end_date < Times.today();
  }

  // Until the expected end, in words
  function untilText(endDate) {
    const today = Times.today();
    if (endDate < today) return 'passed';
    const months = Math.round((new Date(endDate) - new Date(today)) / MONTH_MS);
    if (months < 1) return 'this month';
    if (months < 24) return `in ${months} months`;
    return `in ${Math.floor(months / 12)} years`;
  }

  // ---- The line

  function endHtml(profile) {
    if (profile.indefinite) return '<span> Indefinite</span>';
    const passed = profile.end_date < Times.today() ? ` ${muted('(passed)')}` : '';
    return `<span>${muted('until')} ${esc(profile.end_date)}${passed}</span>`;
  }

  // The first line of research / work, cut off with an ellipsis; the whole text on hover and in the popover
  const workHtml = work => `<span class="work" title="${esc(work)}">${esc(work.split('\n')[0])}</span>`;

  function supervisesHtml(students) {
    const who = students.length === 1 ? personLink(students[0]) : `${students.length} people`;
    return `<span>${muted('supervises')} ${who}</span>`;
  }

  function lineParts(answer, students) {
    const {profile} = answer;
    if (!profile) return [muted('Profile not filled in yet')];
    const supervisors = supervisorsHtml(profile);
    return [
      `<b>${esc(profile.role || 'No role')}</b>`,
      esc(profile.department || ''),
      profile.work ? workHtml(profile.work) : '',
      supervisors ? `<span>${muted('supervised by')} ${supervisors}</span>` : '',
      endHtml(profile),
      students.length ? supervisesHtml(students) : '',
    ].filter(Boolean);
  }

  const lineHtml = (answer, students, audience) => lineParts(answer, students).join(SEPARATOR)
    + `${SEPARATOR}<button type="button" class="more" id="profileMore" aria-expanded="false"`
    + ' aria-controls="profilePop">more ▾</button>'
    + `<span class="m" title="${esc(audience)}">🔒</span>`;

  // ---- The popover

  const row = (label, html) => html ? `${muted(label)}<span>${html}</span>` : '';

  function studentHtml(student) {
    const {profile} = student;
    const end = profile && (profile.indefinite ? 'Indefinite' : `until ${profile.end_date}`);
    const about = [profile?.role, end, ...(student.projects || []).map(project => project.name)]
      .filter(Boolean)
      .map(text => `<span class="nw">${esc(text)}</span>`);
    return `${personLink(student)} ${muted(`· ${about.join(' · ')}`)}`;
  }

  function studentsHtml(students, endedCount) {
    const extraCount = students.length - MAX_STUDENTS;
    const lines = students.slice(0, MAX_STUDENTS).map(studentHtml);
    if (extraCount > 0) lines.push(`<a href="/people?tab=supervision">and ${extraCount} more</a>`);
    if (endedCount) lines.push(muted(`${endedCount} ended`));
    return lines.join('<br>');
  }

  // `number` is only in the answer for who may see it
  function profileRows(profile, isSelf, name) {
    const group = profile.department_group ? ` ${muted(`(${esc(profile.department_group)})`)}` : '';
    const end = profile.indefinite
      ? 'Indefinite'
      : `${esc(profile.end_date)} ${muted(`(${untilText(profile.end_date)})`)}`;
    const numberReaders = muted(`(${isSelf ? 'you' : esc(name)} and admins only)`);
    return row('Research / work', profile.work ? `<span style="white-space:pre-line">${esc(profile.work)}</span>` : '')
      + row('Department', esc(profile.department) + group)
      + row('Expected end', end)
      + ('number' in profile ? row('Number', `${esc(profile.number)} ${numberReaders}`) : '');
  }

  // What the person still has to fill in; `missing` has the keys of the fields
  function missingText(missing = []) {
    return missing
      .filter(key => key !== 'profile')
      .map(key => key === 'work' ? 'research / work' : key.replace('_', ' '))
      .join(', ');
  }

  function popoverHtml(answer, students, audience, name) {
    const {profile, self: isSelf} = answer;
    const endedCount = (answer.students || []).length - students.length;
    const projects = (answer.projects || [])
      .map(project => `<a href="/projects/${project.id}">${esc(project.name)}</a>`);
    const missing = missingText(answer.missing);
    return `<h3>Profile <span class="m" title="${esc(audience)}">🔒</span>`
      + `${isSelf ? '<a href="/profile">Edit</a>' : ''}</h3><div class="kv">`
      + (profile ? profileRows(profile, isSelf, name) : row('Profile', muted('not filled in yet')))
      + row('Projects', projects.join(', '))
      + row('Supervises', studentsHtml(students, endedCount))
      + row('Still to fill in', missing ? muted(esc(missing)) : '')
      + row('Last confirmed', esc(Times.date(profile?.updated_at)))
      + `</div><p class="m">${esc(audience)}</p>`;
  }

  // ---- Opening and closing the popover

  const isOpen = () => !$('profilePop').hidden;

  function placeUnderButton(popover, button) {
    const box = button.getBoundingClientRect();
    const right = document.documentElement.clientWidth - popover.offsetWidth - 16;
    popover.style.top = `${box.bottom + scrollY + 6}px`;
    popover.style.left = `${Math.max(16, Math.min(box.left + scrollX - 20, right))}px`;
  }

  function setOpen(isOpening) {
    const popover = $('profilePop');
    const button = $('profileMore');
    popover.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
    button.textContent = isOpening ? 'more ▴' : 'more ▾';
    if (isOpening) placeUnderButton(popover, button);
  }

  document.addEventListener('click', event => {
    if (isOpen() && !$('profilePop').contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    setOpen(false);
    $('profileMore').focus();
  });
  window.addEventListener('resize', () => {
    if (isOpen()) setOpen(true);  // puts it under the button again
  });

  // ---- Loading

  function draw(answer) {
    const name = $('name').textContent || 'this person';
    const audience = audienceText(answer.self, name);
    const students = (answer.students || []).filter(student => !hasEnded(student));
    $('profileLine').innerHTML = lineHtml(answer, students, audience);
    $('profilePop').innerHTML = popoverHtml(answer, students, audience, name);
    $('profileLine').hidden = false;
    $('profileMore').onclick = event => {
      event.stopPropagation();
      setOpen(!isOpen());
    };
    setOpen(isOpen());  // the new button follows a popover that is open
  }

  let hasProfile = false;  // this page has a profile

  // Profiles are on (LOGDB_PERSON_PROFILE), from /api/me
  function setAvailable(isAvailable) {
    hasProfile = isAvailable && state.kind === 'people';
  }

  // When the account and the person are both known, and again after a change of the person
  async function load() {
    if (!hasProfile) return;
    const response = await fetch(`/api/users/${state.itemId}/profile`);
    if (!response.ok) return;
    const answer = await response.json();
    if (answer.profile || answer.self || state.data.all) draw(answer);
  }

  return {load, setAvailable};
})();
