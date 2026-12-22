// A person profile (profiles.py) as label/value pairs of a .kv grid; the number only when the viewer may see it.
window.profileHTML = function (p) {
  if (!p) return '<span class="mute">Not filled in yet.</span><span></span>';
  const sups = (p.supervisors || []).map(s => s.id ? `<a href="/people/${s.id}">${esc(s.name)}</a>`
    : `${esc(s.name)} <span class="mute">(external)</span>`).join(' · ') || '<span class="mute">none</span>';
  const ended = !p.indefinite && p.end_date && p.end_date < Times.today();
  const rows = [
    ['Role', esc(p.role) || '<span class="mute">none</span>'],
    ['Department', esc(p.department) + (p.department_group ? ` <span class="mute">(${esc(p.department_group)})</span>` : '')],
    ['Research / work', p.work ? `<span style="white-space:pre-line">${esc(p.work)}</span>` : '<span class="mute">none</span>'],
    ['Supervisors', sups],
    ['Expected end', p.indefinite ? 'Indefinite' : esc(p.end_date) + (ended ? ' <span class="mute">(passed)</span>' : '')],
  ];
  if ('number' in p) rows.push(['Student / employee no.', esc(p.number)]);
  rows.push(['Last confirmed', `<span class="mute">${esc(Times.date(p.updated_at))}</span>`]);
  return rows.map(([k, v]) => `<span class="mute">${k}</span><span>${v}</span>`).join('');
};
