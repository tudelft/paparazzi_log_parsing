// Roles sort in the order of Profile options (dragged there), not alphabetically; unknown roles after, by name.
let roleOrder = [];
const roleRank = role => { const i = roleOrder.findIndex(r => r.toLowerCase() === String(role || '').toLowerCase()); return i < 0 ? roleOrder.length : i; };
const byRole = (a, b) => roleRank(a) - roleRank(b) || String(a || '').localeCompare(String(b || ''));
// within a role: the furthest expected end first (Indefinite furthest, no date last)
const endKey = p => p?.indefinite ? '9999' : p?.end_date || '';
const byEndDesc = (a, b) => endKey(b).localeCompare(endKey(a));
let profileIndex = {list: null, byId: null};  // profileList by person, rebuilt when the list is loaded again
const profileOf = u => {
  if (profileIndex.list !== profileList) profileIndex = {list: profileList, byId: new Map(profileList.map(p => [p.id, p]))};
  return profileIndex.byId.get(u.id);
};
// Role and department: of the profile when the viewer sees it, else from the directory (everyone gets those two).
const roleOf = u => (profileOf(u)?.profile || u).role || '', deptOf = u => (profileOf(u)?.profile || u).department || '';
// The value a profile column sorts and exports by ('' without a profile).
function profileValue(key, u) {
  if (key === 'role') return roleOf(u);
  if (key === 'dept') return deptOf(u);
  const p = profileOf(u)?.profile;
  if (!p) return '';
  return {sup: supervisorText(p), end: p.indefinite ? '9999' : p.end_date, number: p.number, work: p.work,
    confirmed: p.updated_at}[key] || '';
}
// Profiles (profiles.py): the profile columns of the People table and the Supervision tab (its view state in the URL as p_*).
const today = () => Times.today();
const soonDay = () => { const d = new Date(); d.setMonth(d.getMonth() + 3); return Times.date(d); };
async function loadProfileList() {
  try { const d = await adminApi('/api/profiles'); profileList = d.people; roleOrder = d.roles || []; } catch (error) { profileList = []; }
  const q = new URLSearchParams(location.search);
  $('supervisionSearch').value = q.get('p_sq') || ''; $('supervisionEnded').checked = q.get('p_ended') === '1';
  render();
}
// By the end date alone: 'ended', 'soon' (within 3 months) or ''; also for profiles that miss other fields.
function endStatus(x) {
  const p = x.profile;
  if (!p || p.indefinite || !p.end_date) return '';
  return p.end_date < today() ? 'ended' : p.end_date <= soonDay() ? 'soon' : '';
}
function profileStatus(x) {
  const p = x.profile;
  if (x.missing.length && !(x.missing.length === 1 && x.missing[0] === 'end_date' && p && p.end_date)) return 'missing';
  return endStatus(x);
}
const flightsText = t => t && t.count ? `${t.count} flights · ${(t.seconds / 3600).toFixed(1)} h` : '—';
const supervisorText = p => (p?.supervisors || []).map(s => s.name + (s.id ? '' : ' (ext.)')).join(', ');
