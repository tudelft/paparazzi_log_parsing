// Numbers and times as text.
const fmtDur = s => s == null ? '' : `${Math.floor(s/60)}m ${String(Math.round(s%60)).padStart(2,'0')}s`;
const fmtDist = m => m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
// Times in the zone in use (browser local, or UTC when picked in the name menu); bare dates stay as written.
const fmtDate = t => Times.date(t);
const fmtHm = t => Times.time(t);
const fmtTime = t => Times.dateTime(t, {seconds: true});
