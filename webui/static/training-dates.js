// Dates and small texts of a pass.
// "11 Nov 2026" and "5 days ago" for a pass; the exact time goes in the tooltip.
function day(t) { return t ? Times.format(t, {day: 'numeric', month: 'short', year: 'numeric'}) : ''; }
function ago(t) {
  const d = Math.floor((Date.now() - new Date(t)) / 864e5);
  if (!(d >= 0)) return '';
  if (d === 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 60) return d + ' days ago';
  if (d < 730) return Math.round(d / 30.4) + ' months ago';
  return Math.round(d / 365.25) + ' years ago';
}
function attemptsText(n) { return n === 1 ? 'first attempt' : n + ' attempts'; }
function dayOnly(d) { return d ? day(d + 'T00:00') : ''; }
function nextDay(d) { const t = new Date(d + 'T00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); }
