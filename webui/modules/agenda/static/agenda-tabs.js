function colourOf(b) {  // the item's colour; options show as tags with their own colour
  return item(b.thing_id).colour || 'var(--acc)';
}
// Items with a tab: open ones the person may see (an item that needs a qualification to see it has no tab without it;
// a link to it still says which qualification and training); admins also see closed items.
const visibleThings = () => data.things.filter(t => (t.active && t.can_view) || admin());
// With one item there are no tabs (the agenda is that item's), except for admins, who change items from the tabs.
const single = () => !admin() && visibleThings().length === 1 && visibleThings()[0].can_view;
function paintTabs() {
  const visible = visibleThings();
  if (single()) {
    tab = String(visible[0].id);
    $('tabs').hidden = true;
    $('agendaTitle').textContent = visible[0].name;
    return;
  }
  $('agendaTitle').textContent = 'Agenda';
  const from = isoDate(monday) + 'T00:00', to = isoDate(addDays(monday, nDays())) + 'T00:00';  // the days shown
  const count = id => data.bookings.filter(b => (id == null || b.thing_id === id) && b.start < to && b.end > from).length;
  window.pageTabs($('tabs'), [['all', 'All', count(null)],
    ...visible.map(t => [String(t.id), (t.colour ? `<i class="tab-dot" style="--c:${esc(t.colour)}"></i>` : '') + esc(t.name) + (t.active ? '' : ' (inactive)'),
      t.can_view ? count(t.id) : null])], tab, choose);
  $('tabs').hidden = false;
  if (admin()) {
    bindTabOrder();
    const t = current();
    if (t) $('tabs').insertAdjacentHTML('beforeend', `<span class="tabs-end"><button type="button" class="sec" onclick="openItem(${t.id})">Edit item</button>
      ${isOps(t) ? '' : `<span class="menu-wrap"><button type="button" class="sec" id="itemMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(t.name)}" title="Rare actions">⋯</button>
        <div class="menu-pop" role="menu" hidden><button type="button" class="ext-item danger-item" role="menuitem" onclick="removeItem(${t.id})">Delete item…</button></div></span>`}</span>`);
  }
}
function paintAbout() {
  const t = current();
  const parts = [];
  if (!t) {
    if (!data.things.length) parts.push(admin() ? 'No bookable items yet: add one with ⋯ → Add bookable item….' : 'Nothing can be booked yet.');
  } else {
    if (t.description) parts.push(esc(t.description));
    if (isOps(t)) {
      parts.push('A booking is a slot at a location; click a slot to see its teams or join it.');
      parts.push(...bookingProviders.map(p => p.about()).filter(Boolean));
      if (ops && !ops.rule) parts.push(`To plan an outdoor flight you need a current qualification: ${esc(ops.rules.map(r => r.name).join(' or '))}.`);
      else if (ops && ops.rule === 'approval') parts.push('Your flight plans need approval by an administrator or approver.');
    }
    if (t.type_id && !t.can_book && t.active)
      parts.push(`To book it you need the qualification “${esc(t.type_name)}”: <a href="${t.training_id ? '/training?id=' + t.training_id : '/training'}">go to the training</a>.`);
    if (t.needs_approval) parts.push(t.can_approve ? 'Bookings need approval: you approve or reject requests, and your own bookings are approved at once.'
      : 'Bookings need approval by an administrator or approver; your request keeps its time until then.');
  }
  $('about').innerHTML = parts.join(' · ');
  const legend = [];  // the item colours are dots on the tabs (paintTabs)
  $('legend').innerHTML = legend.map(([c, label]) => `<span><i style="--c:${esc(c)}"></i>${esc(label)}</span>`).join('');
}
// Administrators may book any open item (for themselves only with the qualification; the server checks that).
const canBookItem = t => t.can_book || !!(me && me.is_admin && t.active);
function bookable() { const t = current(); return t ? canBookItem(t) : data.things.some(canBookItem); }
// Admins drag the item tabs to order them.
function bindTabOrder() {
  const tabs = [...$('tabs').querySelectorAll('[role=tab]')].filter(b => b.dataset.tab !== 'all');
  let dragged = null;
  tabs.forEach(b => {
    b.draggable = true;
    b.title = 'Drag to change the order';
    b.ondragstart = e => { dragged = b; e.dataTransfer.effectAllowed = 'move'; };
    b.ondragover = e => { if (dragged && dragged !== b) { e.preventDefault(); b.classList.add('drop'); } };
    b.ondragleave = () => b.classList.remove('drop');
    b.ondrop = async e => {
      e.preventDefault();
      b.classList.remove('drop');
      if (!dragged || dragged === b) return;
      const ids = tabs.map(x => +x.dataset.tab).filter(id => id !== +dragged.dataset.tab);
      ids.splice(ids.indexOf(+b.dataset.tab), 0, +dragged.dataset.tab);
      const missing = data.things.map(t => t.id).filter(id => !ids.includes(id));
      try { await api('/api/admin/booking-things-order', json('PUT', {ids: [...ids, ...missing]})); load(); }
      catch (err) { $('err').textContent = err.message; }
    };
  });
}
