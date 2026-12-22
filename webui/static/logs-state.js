const $ = id => document.getElementById(id);
const downloadLabel = window.logLabel;  // theme.js
const fmtDur = s => s == null ? '' : s >= 3600 ? `${Math.floor(s/3600)}h ${String(Math.floor(s%3600/60)).padStart(2,'0')}m`
  : `${Math.floor(s/60)}m ${String(Math.round(s%60)).padStart(2,'0')}s`;
const fmtDist = m => m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
const fmtSize = b => b > 1e9 ? (b/1e9).toFixed(2)+' GB' : (b/1e6).toFixed(1)+' MB';
let expanded = new Set(), me = null, projects = [];
let LOG_PAGE = 20;
let logOffset = 0, logTotal = 0;
if (/^#log\d+$/.test(location.hash)) expanded.add(+location.hash.slice(4));

// Any API call answered with 401 means the session expired
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
let onlyLog = /^#log\d+$/.test(location.hash) ? +location.hash.slice(4) : null;  // a deep link opens that one log
function showLog(id) { onlyLog = id; expanded.add(id); logOffset = 0; window.viewState.save(true); refresh(); }
function showAllLogs() { onlyLog = null; history.replaceState(history.state, '', location.pathname + location.search); logOffset = 0; window.viewState.save(true); refresh(); }
function fillProjects() {}
function filterStatus(value) { $('logStatus').value = value; logOffset = 0; window.viewState.save(true); refresh(); }
