async function load() {
  const r = await fetch('/api/documents');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  data = d;
  paint();
}
window.viewState.setup(p => { tab = p.get('tab') || 'all'; query = (p.get('q') || '').trim().toLowerCase(); }, p => {
  window.viewState.set(p, 'tab', tab === 'all' ? '' : tab, '');
  window.viewState.set(p, 'q', query, '');
}, () => { if (data) paint(); });
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  return load();
}).catch(e => { $('err').textContent = e.message; });
