// Durations, distances, sizes and dates as text.
const fmtHours = s => {
  const t = Math.max(0, Math.round(s || 0));
  return `${Math.floor(t / 3600)}h ${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}m`;
};
const fmtDur = s => s == null ? '' : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
const fmtDist = m => m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
const fmtSize = b => b == null ? '' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} kB`;
const fmtDate = t => Times.date(t);
const fmtTime = t => Times.dateTime(t);
const kv = (k, v) => v == null || v === '' ? '' : `<span>${esc(k)}</span><span>${v}</span>`;
