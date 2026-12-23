// The profile line of a person page.
// The person profile (profiles.py), shown only to the person, admins and the person's supervisors: one line under
// the name, the rest in a popover ("more").
let profileOn = false;
async function loadProfile() {
  if (!profileOn) return;
  profileOn = false;
  const r = await fetch(`/api/users/${ITEM_ID}/profile`);
  if (!r.ok) return;
  const d = await r.json();
  if (!d.profile && !d.self && !me.is_admin) return;
  const p = d.profile || {}, today = Times.today();
  const name = $('name').textContent || 'this person';
  const who = (d.self ? 'Visible to you, admins and your supervisors' : `Visible to ${name}, admins and ${name}'s supervisors`)
    + ' (supervisors without the number). Role and department also show on People.';
  const sep = '<span class="sep">·</span>';
  const personLink = s => `<a href="/people/${s.id}">${esc(s.name)}</a>`;
  const sups = (p.supervisors || []).map(s => s.id ? personLink(s) : `${esc(s.name)} <span class="m">(external)</span>`).join(', ');
  const ended = s => s.profile && !s.profile.indefinite && s.profile.end_date && s.profile.end_date < today;
  const current = (d.students || []).filter(s => !ended(s)), endedCount = (d.students || []).length - current.length;
  const until = end => {
    const months = Math.round((new Date(end) - new Date(today)) / 2629800000);
    return end < today ? 'passed' : months < 1 ? 'this month' : months < 24 ? `in ${months} months` : `in ${Math.floor(months / 12)} years`;
  };
  const todo = (d.missing || []).filter(m => m !== 'profile').map(m => m === 'work' ? 'research / work' : m.replace('_', ' '));
  const parts = !d.profile ? ['<span class="m">Profile not filled in yet</span>'] : [
    `<b>${esc(p.role || 'No role')}</b>`, esc(p.department || ''),
    // a short research / work: its first line, cut off with an ellipsis; the whole text on hover and under "more"
    p.work ? `<span class="work" title="${esc(p.work)}">${esc(p.work.split('\n')[0])}</span>` : '',
    sups ? `<span><span class="m">supervised by</span> ${sups}</span>` : '',
    `<span><span class="m">${p.indefinite ? '' : 'until'}</span> ${p.indefinite ? 'Indefinite' : esc(p.end_date) + (p.end_date < today ? ' <span class="m">(passed)</span>' : '')}</span>`,
    current.length ? `<span><span class="m">supervises</span> ${current.length === 1 ? personLink(current[0]) : current.length + ' people'}</span>` : '',
  ].filter(Boolean);
  $('profileLine').innerHTML = parts.join(sep) + `${sep}<button type="button" class="more" id="profileMore" aria-expanded="false" aria-controls="profilePop">more ▾</button>`
    + `<span class="m" title="${esc(who)}">🔒</span>`;
  const MAX_STUDENTS = 5;
  const studentRow = s => `${personLink(s)} <span class="m">· ${[s.profile?.role, s.profile ? (s.profile.indefinite ? 'Indefinite' : 'until ' + s.profile.end_date) : '',
    ...(s.projects || []).map(x => x.name)].filter(Boolean).map(v => `<span class="nw">${esc(v)}</span>`).join(' · ')}</span>`;
  const kv = (k, v) => v ? `<span class="m">${k}</span><span>${v}</span>` : '';
  $('profilePop').innerHTML = `<h3>Profile <span class="m" title="${esc(who)}">🔒</span>${d.self ? '<a href="/profile">Edit</a>' : ''}</h3><div class="kv">`
    + (d.profile ? kv('Research / work', p.work ? `<span style="white-space:pre-line">${esc(p.work)}</span>` : '')
      + kv('Department', esc(p.department) + (p.department_group ? ` <span class="m">(${esc(p.department_group)})</span>` : ''))
      + kv('Expected end', p.indefinite ? 'Indefinite' : `${esc(p.end_date)} <span class="m">(${until(p.end_date)})</span>`)
      + ('number' in p ? kv('Number', `${esc(p.number)} <span class="m">(${d.self ? 'you' : esc(name)} and admins only)</span>`) : '')
      : kv('Profile', '<span class="m">not filled in yet</span>'))
    + kv('Projects', (d.projects || []).map(x => `<a href="/projects/${x.id}">${esc(x.name)}</a>`).join(', '))
    + kv('Supervises', current.slice(0, MAX_STUDENTS).map(studentRow).join('<br>')
      + (current.length > MAX_STUDENTS ? `<br><a href="/people?tab=supervision">and ${current.length - MAX_STUDENTS} more</a>` : '')
      + (endedCount ? `${current.length ? '<br>' : ''}<span class="m">${endedCount} ended</span>` : ''))
    + kv('Still to fill in', todo.length ? `<span class="m">${esc(todo.join(', '))}</span>` : '')
    + kv('Last confirmed', esc(fmtDate(p.updated_at)))
    + `</div><p class="m">${esc(who)}</p>`;
  $('profileLine').hidden = false;
  $('profileMore').onclick = e => { e.stopPropagation(); toggleProfilePop(); };
}
function toggleProfilePop(open = $('profilePop').hidden) {
  const pop = $('profilePop'), more = $('profileMore');
  pop.hidden = !open;
  more.setAttribute('aria-expanded', String(open));
  more.textContent = open ? 'more ▴' : 'more ▾';
  if (!open) return;
  const r = more.getBoundingClientRect();
  pop.style.top = `${r.bottom + scrollY + 6}px`;
  pop.style.left = `${Math.max(16, Math.min(r.left + scrollX - 20, document.documentElement.clientWidth - pop.offsetWidth - 16))}px`;
}
document.addEventListener('click', e => { if (!$('profilePop').hidden && !$('profilePop').contains(e.target)) toggleProfilePop(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('profilePop').hidden) { toggleProfilePop(false); $('profileMore').focus(); } });
window.addEventListener('resize', () => { if (!$('profilePop').hidden) toggleProfilePop(true); });
