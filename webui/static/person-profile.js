// The Profile tab of Edit person: what the person filled in after signing in. Edit profile is in
// person-profile-edit.js.
// From person-*.js: PersonState, PersonForms.
window.PersonProfile = (() => {
  const $ = id => document.getElementById(id);
  const {editRowHtml, plainRowHtml} = PersonForms;
  let loaded = null;  // {id, data} of the last person read

  const TAB_HTML = `<div id="personProfile" role="status">Loading profile...</div>
    <details class="account-help"><summary>Help</summary><p>The profile is what the person fills in after signing in.
      What an administrator fills in for them (Edit profile, or a click on a value), the person checks at their next
      sign-in.</p></details>`;

  // GET /api/users/<id>/profile; null when person profiles are off
  async function load(id) {
    if (!PersonState.options.profileOn) return null;
    if (loaded?.id !== id) loaded = {id, data: await PersonState.request(`/api/users/${id}/profile`)};
    return loaded.data;
  }

  // Read again next time
  function forget() {
    loaded = null;
  }

  // The fields still to fill in, as text
  function missingText(data) {
    const names = (data.missing || []).filter(name => name !== 'profile');
    return names.map(name => name === 'work' ? 'research / work' : name.replace('_', ' ')).join(', ');
  }

  // ---- The values

  function stateText(data) {
    if (!data.profile) return 'Not filled in yet.';
    const missing = missingText(data);
    return missing && `Still to fill in: ${missing}.`;
  }

  function departmentHtml(profile) {
    if (!profile.department) return '';
    const group = profile.department_group;
    return esc(profile.department) + (group ? ` <span class="mute">(${esc(group)})</span>` : '');
  }

  function supervisorHtml(supervisor) {
    if (supervisor.id) return `<a href="/people/${supervisor.id}">${esc(supervisor.name)}</a>`;
    return `${esc(supervisor.name)} <span class="mute">(external)</span>`;
  }

  function endHtml(profile) {
    if (profile.indefinite) return 'Indefinite';
    const passed = profile.end_date && profile.end_date < Times.today();
    return esc(profile.end_date || '') + (passed ? ' <span class="mute">(passed)</span>' : '');
  }

  function detailsHtml(data) {
    const profile = data.profile || {};
    const state = stateText(data);
    const work = profile.work ? `<span style="white-space:pre-line">${esc(profile.work)}</span>` : '';
    const confirmed = `<span class="mute">${esc(Times.date(profile.updated_at)) || '—'}</span>`;
    return `${state ? `<p class="mute" style="margin:0 0 6px">${esc(state)}
        The person completes it at their next sign-in.</p>` : ''}
      <div class="kv">
      ${editRowHtml('pfRole', 'Role', esc(profile.role || ''))}
      ${editRowHtml('pfDept', 'Department', departmentHtml(profile))}
      ${editRowHtml('pfWork', 'Research / work', work)}
      ${editRowHtml('pfSupInput', 'Supervisors', (profile.supervisors || []).map(supervisorHtml).join(' · '))}
      ${editRowHtml('pfEnd', 'Expected end', data.profile ? endHtml(profile) : '')}
      ${editRowHtml('pfNumber', 'Student / employee no.', esc(profile.number || ''))}
      ${plainRowHtml('Last confirmed', confirmed)}
      </div>`;
  }

  // isCurrent(): false once the panel shows something else
  async function renderTab(target, user, isCurrent) {
    target.innerHTML = TAB_HTML;
    try {
      const data = await load(user.id);
      if (isCurrent()) $('personProfile').innerHTML = detailsHtml(data);
    } catch (error) {
      if (isCurrent()) $('personProfile').textContent = error.message;
    }
  }

  return {forget, load, missingText, renderTab};
})();
