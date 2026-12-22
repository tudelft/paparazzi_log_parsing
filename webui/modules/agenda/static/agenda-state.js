const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const local = d => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HOUR = 40;
let me, monday, tab = 'all', data = {things: [], bookings: []}, editing = null, editingItem = null, ops = null, slotFromUrl = 0;
let gridFirst = null;  // the first hour of the painted week, to keep the time at the top when the hours change
const isOps = t => !!t && t.kind === 'operations';
// The agenda's times are local wall-clock times in the server's time zone (LOGDB_TIME_ZONE, data.time_zone), whatever
// the browser's zone is: inTz gives a moment as YYYY-MM-DDTHH:MM there.
const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
function inTz(moment) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: data.time_zone || browserTz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}).formatToParts(new Date(moment)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
const json = (method, body) => ({method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
function mondayOf(d) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - (m.getDay() + 6) % 7);
  return m;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
// Views: days shown from `monday` (the first shown day). Work week and Week start on a Monday, Day and 3 days on any
// day; ‹ › move by a week or by the days shown. Kept in the URL and in this browser; Day by default on a phone.
const VIEWS = {day: 1, '3d': 3, work: 5, week: 7};
const narrow = () => matchMedia('(max-width:700px)').matches;
const defaultView = () => narrow() ? 'day' : 'work';
let view = 'work';
const nDays = () => VIEWS[view];
function firstOf(d) { return view === 'work' || view === 'week' ? mondayOf(d) : new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function setView(v) {
  if (!VIEWS[v] || v === view) return;
  const shown = [...Array(nDays())].map((_, i) => isoDate(addDays(monday, i)));
  const anchor = shown.includes(isoDate(new Date())) ? new Date() : monday;  // keep today in view, else the first day
  view = v;
  try { localStorage.setItem('agenda.view', v); } catch (e) {}
  monday = firstOf(anchor);
  window.viewState.save(true);
  load();
}
const admin = () => !!me?.is_admin;
