// The Training page: loading, the URL and the start. Loaded last.
function show() {
  $('err').textContent = '';
  if (!selected) { lastResult = null; quizStep = 0; practice = false; }
  $('listCard').hidden = !!selected;
  $('detailCard').hidden = !selected;
  if (!selected) return renderList();
  loadDetail();
}
async function load() {
  const d = await api('/api/trainings');
  trainings = d.trainings || [];
  types = d.types || [];
  renderList();
}
window.viewState.setup(p => {
  query = p.get('q') || '';
  selected = window.viewState.integer(p.get('id'), 0, 1);
  quizStep = selected ? window.viewState.integer(p.get('qi'), 0, 0) : 0;
  passUser = selected ? window.viewState.integer(p.get('pass_user'), 0, 1) : 0;
  editTab = passUser ? 'passes' : ['questions', 'passes'].includes(p.get('tab')) ? p.get('tab') : 'training';
  editQ = selected ? window.viewState.integer(p.get('question'), 0, 1) : 0;
  extendOnLoad = !!selected && p.get('extend') === '1';
  readOnLoad = selected ? window.viewState.integer(p.get('read'), 0, 1) : 0;
}, p => {
  if (!extendOnLoad) p.delete('extend');
  window.viewState.set(p, 'q', query);
  window.viewState.set(p, 'id', selected || '', '');
  window.viewState.set(p, 'qi', selected && quizStep ? quizStep : '', '');
  window.viewState.set(p, 'pass_user', selected && passUser ? passUser : '', '');
  window.viewState.set(p, 'tab', selected && editTab !== 'training' ? editTab : '', '');
  window.viewState.set(p, 'question', selected && editQ > 0 ? editQ : '', '');
  window.viewState.set(p, 'read', selected && (readingPage || readOnLoad) ? readingPage || readOnLoad : '', '');
}, show);
function syncAdminButtons() {
  const on = !!(me && me.is_admin);
  $('addBtn').hidden = $('manageWrap').hidden = $('adminListHelp').hidden = !on;
}
fetch('/api/me').then(r => r.json()).then(async d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  syncAdminButtons();
  $('search').value = query;
  await load();
  show();
  if (me.is_admin) loadApprovals();
}).catch(e => { $('err').textContent = e.message; });
window.addEventListener('beforeunload', event => { if (detailsDirty || questionDirty) { event.preventDefault(); event.returnValue = ''; } });
