// A person's profile (accounts/profiles.py) as label/value pairs for a .kv grid.
// From theme-base.js: esc(). From theme-times.js: Times.
(() => {
  const mute = html => `<span class="mute">${html}</span>`;
  const NONE = mute('none');

  function supervisorHtml({id, name}) {
    return id ? `<a href="/people/${id}">${esc(name)}</a>` : `${esc(name)} ${mute('(external)')}`;
  }

  function endHtml({indefinite, end_date: endDate}) {
    if (indefinite) return 'Indefinite';
    const isPassed = endDate && endDate < Times.today();
    return esc(endDate) + (isPassed ? ' ' + mute('(passed)') : '');
  }

  window.profileHTML = function (profile) {
    if (!profile) return mute('Not filled in yet.') + '<span></span>';
    const group = profile.department_group ? ' ' + mute(`(${esc(profile.department_group)})`) : '';
    const work = profile.work ? `<span style="white-space:pre-line">${esc(profile.work)}</span>` : NONE;
    const rows = [
      ['Role', esc(profile.role) || NONE],
      ['Department', esc(profile.department) + group],
      ['Research / work', work],
      ['Supervisors', (profile.supervisors || []).map(supervisorHtml).join(' · ') || NONE],
      ['Expected end', endHtml(profile)],
    ];
    // only there when the viewer may see it
    if ('number' in profile) rows.push(['Student / employee no.', esc(profile.number)]);
    rows.push(['Last confirmed', mute(esc(Times.date(profile.updated_at)))]);
    return rows.map(([label, value]) => `${mute(label)}<span>${value}</span>`).join('');
  };
})();
