// The table columns. Role and Department for everyone (`shared`); the other profile columns only for viewers who see profiles (admins: everyone; a supervisor: the people
// they supervise), Number only for admins, Current licences and Sign-in only for admins (who check who may fly; others
// see licences on the pilot page). `on`: shown by default; `phone`: kept on a narrow screen. `w`: relative width before
// fitColumns (theme.js) measures the rows; `grow`: long text that gets the width the other columns (sized to their content) leave.
const PEOPLE_COLUMNS = [
  {key: 'name', label: 'Name', on: true, phone: true, w: 20},
  {key: 'role', label: 'Role', on: true, shared: true, w: 13},
  {key: 'dept', label: 'Department', on: true, shared: true, w: 15},
  {key: 'licences', label: 'Current licences', on: true, admin: true, w: 20, nosort: true},
  {key: 'flights', label: 'Flights', on: true, phone: true, num: true, w: 7, title: 'Flights as PIC, within the flight filters'},
  {key: 'hours', label: 'Hours', on: true, num: true, w: 7, title: 'Flight hours as PIC, within the flight filters'},
  {key: 'last', label: 'Last flight', on: true, phone: true, w: 10, title: 'Last flight as PIC, within the flight filters'},
  {key: 'work', label: 'Research / work', profile: true, grow: 2, w: 22, title: 'What the person works on: projects, research, what for'},
  {key: 'sup', label: 'Supervisors', profile: true, grow: 1, w: 16},
  {key: 'end', label: 'Expected end', profile: true, w: 18},
  {key: 'number', label: 'Number', profile: true, admin: true, w: 10, title: 'Student / employee number'},
  {key: 'confirmed', label: 'Confirmed', profile: true, w: 10, title: 'When the person last confirmed the profile'},
  {key: 'account', label: 'Sign-in', on: true, admin: true, w: 13},
  {key: 'login', label: 'Last sign-in', on: true, admin: true, w: 11, title: 'When the person last signed in (password or TU Delft)'}];
PEOPLE_COLUMNS.forEach(c => { c.sort = c.nosort ? null : c.key; });
// The columns this viewer may get; which are shown is a per-browser preference (Columns), like on Aircraft.
const showsRoles = () => profileOn && profileList.some(x => !x.self || me?.is_admin);
const peopleColumns = () => PEOPLE_COLUMNS.filter(c => (!c.shared || profileOn) && (!c.profile || showsRoles()) && (!c.admin || me?.is_admin));
const COLUMNS_KEY = 'people.columns';
let columnChoice = {};
try { columnChoice = JSON.parse(localStorage.getItem(COLUMNS_KEY) || '{}') || {}; } catch (e) {}
const columnOn = c => c.key === 'name' || (columnChoice[c.key] ?? !!c.on);
const narrow = window.matchMedia('(max-width:600px)');
narrow.addEventListener('change', () => renderDirectory());
// What is drawn: the chosen columns, and on a phone only the essentials.
function drawnColumns() {
  return peopleColumns().filter(c => columnOn(c) && (!narrow.matches || c.phone));
}
function saveColumns() {
  const off = peopleColumns().filter(c => !columnOn(c)).length;
  $('colButton').textContent = off ? `Columns (${peopleColumns().length - off} of ${peopleColumns().length})` : 'Columns';
  try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(columnChoice)); } catch (e) {}
}
function fillColumns() {
  $('colForm').innerHTML = peopleColumns().map(c => `<label${c.title ? ` title="${esc(c.title)}"` : ''}><input type="checkbox" value="${c.key}"${columnOn(c) ? ' checked' : ''}${c.key === 'name' ? ' disabled' : ''}> ${esc(c.label)}</label>`).join('')
    + '<div class="col-actions"><button type="button" class="sec" id="colAll">Default</button><button type="button" class="sec" id="colClose">Close</button></div>';
}
$('colButton').onclick = () => {
  const open = $('colForm').hidden;
  if (open) fillColumns();
  $('colForm').hidden = !open;
  $('colButton').setAttribute('aria-expanded', String(open));
};
$('colForm').onchange = e => { columnChoice[e.target.value] = e.target.checked; saveColumns(); renderDirectory(); };
$('colForm').onclick = e => {
  if (e.target.id === 'colAll') { columnChoice = {}; saveColumns(); fillColumns(); renderDirectory(); }
  if (e.target.id === 'colClose') $('colButton').click();
};
document.addEventListener('click', e => { if (!$('colForm').hidden && !e.target.closest('#colMenu')) $('colButton').click(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('colForm').hidden) { $('colButton').click(); $('colButton').focus(); } });
