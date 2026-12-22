// One small confirmation dialog (instead of confirm()); run returns true to close it.
// Manage ▾ and the open item's ⋯: small menus that close on a click elsewhere or Escape.
document.addEventListener('click', e => {
  const pick = e.target.closest('#viewSeg [data-view]');
  if (pick) { setView(pick.dataset.view); return; }
  const button = e.target.closest('#moreBtn, #itemMoreBtn');
  if (button) {
    const pop = button.nextElementSibling, open = pop.hidden;
    closeMenus();
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) pop.querySelector('button')?.focus();
    return;
  }
  if (e.target.closest('.menu-pop .ext-item') || !e.target.closest('.menu-wrap')) closeMenus();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = [...document.querySelectorAll('.menu-pop')].find(pop => !pop.hidden);
  if (open) { closeMenus(); open.previousElementSibling.focus(); }
});
const item = id => data.things.find(t => t.id === id);
const current = () => tab === 'all' ? null : item(+tab);
function moveWeek(n) {  // n: -1 earlier, 1 later (a week, or the days shown), 0 today
  monday = n ? addDays(monday, n * (view === 'work' ? 7 : nDays())) : firstOf(new Date());
  window.viewState.save(true);
  load();
}
function choose(key) {
  const t = key === 'all' ? null : item(+key);
  if (t && !t.can_view) return lock(t, 'see the agenda of');
  tab = key;
  window.viewState.save(true);
  paint();
}
function lock(t, verb) {
  $('lockTitle').textContent = (t.type_name || 'Qualification') + ' required';
  $('lockText').textContent = `To ${verb} ${t.name} you need the qualification “${t.type_name}”. Pass the training that grants it, or ask an administrator.`;
  $('lockLink').href = t.training_id ? '/training?id=' + t.training_id : '/training';
  $('lockLink').hidden = false;
  $('lockDialog').showModal();
}
function closeLock() {
  $('lockDialog').close();
  if (tab !== 'all' && !(current() && current().can_view)) { tab = 'all'; window.viewState.save(); paint(); }
}
async function load() {
  $('err').textContent = '';
  const last = addDays(monday, nDays() - 1);
  try {  // a work week also loads its weekend, for the hint
    data = await api(`/api/bookings?from=${isoDate(monday)}&to=${isoDate(view === 'work' ? addDays(monday, 6) : last)}`);
    if (data.things.some(isOps) && !ops) ops = await api('/api/operations/options').catch(() => null);
  } catch (e) { $('err').textContent = e.message; return; }
  $('range').textContent = nDays() === 1 ? `${DAY[(monday.getDay() + 6) % 7]} ${monday.getDate()} ${MONTH[monday.getMonth()]} ${monday.getFullYear()}`
    : `${monday.getDate()} ${MONTH[monday.getMonth()]} – ${last.getDate()} ${MONTH[last.getMonth()]} ${last.getFullYear()}`;
  $('range').title = `Times are ${data.time_zone || browserTz}` + (data.time_zone && data.time_zone !== browserTz ? ` (your computer uses ${browserTz})` : '');
  const t = current();
  if (tab !== 'all' && (!t || !t.can_view)) {
    if (t) lock(t, 'see the agenda of');
    tab = 'all';
    window.viewState.save();
  }
  paint(true);
  // A slot still being booked elsewhere: look again in a minute (the booking is made in the background)
  clearTimeout(load.again);
  if (data.bookings.some(b => b.operation && b.operation.external_status === 'requested'))
    load.again = setTimeout(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(); else load.again = setTimeout(load, 60000); }, 60000);
  if (slotFromUrl) { const id = slotFromUrl; slotFromUrl = 0; window.viewState.save(); openSlot(id); }
}
window.viewState.setup(p => {
  let saved = null;
  try { saved = localStorage.getItem('agenda.view'); } catch (e) {}
  view = VIEWS[p.get('view')] ? p.get('view') : VIEWS[saved] ? saved : defaultView();
  const raw = p.get('week');
  const d = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(raw + 'T00:00') : new Date();
  monday = firstOf(isNaN(d) ? new Date() : d);
  tab = /^\d+$/.test(p.get('item') || '') ? p.get('item') : 'all';
  slotFromUrl = /^\d+$/.test(p.get('slot') || '') ? +p.get('slot') : 0;
  bookingProviders.forEach(provider => provider.readUrl(p));
}, p => {
  if (!slotFromUrl) p.delete('slot');
  window.viewState.set(p, 'week', isoDate(monday) === isoDate(firstOf(new Date())) ? '' : isoDate(monday), '');
  window.viewState.set(p, 'view', view, defaultView());
  window.viewState.set(p, 'item', tab === 'all' ? '' : tab, '');
  bookingProviders.forEach(provider => provider.writeUrl(p));
}, load);

fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  load();
}).catch(e => { $('err').textContent = e.message; });
