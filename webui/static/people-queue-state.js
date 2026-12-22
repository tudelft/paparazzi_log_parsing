const aqParams = new URLSearchParams(location.search);
const aqAskedKind = aqParams.get('kind') || '';  // also a kind of the server's list, known once that is read
let aqKind = AQ_KINDS.includes(aqAskedKind) ? aqAskedKind : '';
let aqQuery = aqParams.get('q') || '', aqOpen = +aqParams.get('open') || 0;
const aqSelection = new Set(), aqHeld = new Map(), aqErrors = new Map();
let aqTimer = null, aqFocus = 0, aqRejecting = null;
// Decided (the history): view, period, page and opened row ("q12" a submission, "e4" an extension, "b3" a booking) in the URL
let aqView = '', ahPeriod = '90d', ahPage = 0, ahSize = 20, ahOpen = '', ahData = null, ahSeq = 0, ahTimer = null;
function ahReadUrl(p) {
  aqView = p.get('view') === 'decided' ? 'decided' : '';
  ahPeriod = ['year', 'all'].includes(p.get('period')) ? p.get('period') : '90d';
  ahPage = Math.max(0, (parseInt(p.get('page'), 10) || 1) - 1);
  ahSize = window.viewState.rowSize(p.get('hsize'));
  ahOpen = /^[a-z]\d+$/.test(p.get('open') || '') ? p.get('open') : '';
}
ahReadUrl(aqParams);
function aqVisible() {
  const q = aqQuery.trim().toLowerCase();
  return pendingQualifications.filter(s => !aqHeld.has(s.id)
    && (!aqKind || aqKind === aqKindOf(s))
    && (!q || [s.person, s.category, s.training, s.number, s.briefed_by, s.description, s.note, s.project, s.goal, s.detail, s.role, s.department, s.supervisors, s.work].some(v => v && v.toLowerCase().includes(q))));
}
function aqUrl(push) {
  const url = new URL(location.href), decided = aqView === 'decided';
  for (const [k, v] of [['view', aqView], ['kind', aqKind], ['q', aqQuery.trim()], ['open', decided ? ahOpen : aqOpen || ''],
    ['period', decided && ahPeriod !== '90d' ? ahPeriod : ''], ['page', decided && ahPage ? ahPage + 1 : ''],
    ['hsize', decided && ahSize !== 20 ? ahSize : '']]) {
    if (v) url.searchParams.set(k, v); else url.searchParams.delete(k);
  }
  if (url.href !== location.href) history[push ? 'pushState' : 'replaceState'](history.state, '', url);
}
function aqSetKind(k) { aqKind = k; ahPage = 0; ahOpen = ''; aqUrl(true); renderQueue(); }
function aqSearch(v) {
  aqQuery = v; ahPage = 0;
  clearTimeout(ahTimer);  // wait for a pause in typing (the history is searched on the server; an open item reloads its evidence)
  ahTimer = setTimeout(() => { aqUrl(false); renderQueue(); }, aqView === 'decided' ? 300 : 150);
}
function aqSetView(v) {
  if (v === 'decided' && AQ_SERVED.has(aqKind)) aqKind = '';  // no history for these kinds
  aqView = v; aqOpen = 0; ahOpen = ''; ahPage = 0; aqUrl(true); renderQueue();
}
function ahSetPeriod(v) { ahPeriod = v; ahPage = 0; ahOpen = ''; aqUrl(true); renderQueue(); }
function ahToggle(key) { ahOpen = ahOpen === key ? '' : key; aqUrl(true); renderQueue(); }
