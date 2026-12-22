$('logStatus').onchange = () => { logOffset = 0; window.viewState.save(true); refresh(); };
let logSearchTimer;
$('logSearch').oninput = () => {
  clearTimeout(logSearchTimer);
  onlyLog = null;
  history.replaceState(history.state, '', location.pathname + location.search);
  logOffset = 0;
  window.viewState.save();
  logSearchTimer = setTimeout(refresh, 250);
};
window.addEventListener('flightfilterschange', () => window.viewState.save(true));
let lastPoll = Date.now();
setInterval(() => {
  if (document.hidden || document.querySelector('.detail:hover') || document.querySelector('dialog[open]')) return;
  if (!working && Date.now() - lastPoll < 30000) return;  // nothing parsing: every 30 s is enough
  lastPoll = Date.now();
  refresh();
}, 3000);
fetch('/api/me').then(r => r.json()).then(async d => {
  me = d.user;
  syncEditUi();
  $('who').textContent = me.display_name + (me.is_admin ? ' (admin)' : '');
  projects = await fetch('/api/projects').then(r => r.json());
  fillProjects();
  refresh();
});

// Logs uploaded with the header's Upload logs dialog (upload.js) appear here
window.addEventListener('logsuploaded', () => refresh());

window.viewState.setup((p, extra) => {
  LOG_PAGE = window.viewState.rowSize(p.get('size'));
  logOffset = (window.viewState.integer(p.get('page'),1)-1) * LOG_PAGE;
  $('logSearch').value = p.get('q') || '';
  $('logStatus').value = ['all','errors','unfinished','failures','outdated','date_unknown'].includes(p.get('status')) ? p.get('status') : 'all';
  onlyLog = window.viewState.integer(p.get('log'), /^#log\d+$/.test(location.hash) ? +location.hash.slice(4) : null);
  expanded.clear(); (extra.expanded || []).forEach(id => expanded.add(id));
  if (onlyLog) expanded.add(onlyLog);
}, p => {
  const set = window.viewState.set;
  set(p,'page',Math.floor(logOffset/LOG_PAGE)+1,1); set(p,'size',LOG_PAGE,20);
  set(p,'q',$('logSearch').value); set(p,'status',$('logStatus').value,'all');
  set(p,'log',onlyLog || '');
  return {expanded:[...expanded]};
}, refresh, {usesFilters: true});
