const $ = id => document.getElementById(id);
let me = null, flags = {}, data = null, place = null;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + 's'}`;
function hm(seconds) {
  const m = Math.round((seconds || 0) / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
function mmss(seconds) {
  const s = Math.round(seconds || 0);
  return s >= 3600 ? hm(s) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
