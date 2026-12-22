// The item tabs of the Agenda page (administrators drag them to order them), the line about the open item, and the
// dialog that says which qualification an item needs.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-page.js: AgendaPage. From agenda-item.js: AgendaItem (the buttons).
window.AgendaTabs = (() => {
  const {state, isAdmin, isOperations, item, tabItem} = AgendaState;

  // Open items the person may see (an item that needs a qualification to see it has no tab without it; a link to it
  // still says which qualification and training); administrators also see closed items.
  const visibleItems = () => state.data.things.filter(thing => (thing.active && thing.can_view) || isAdmin());

  // ---- Tabs

  // The number of an item's bookings on the days shown; without an id: of all items
  function countBookings(id) {
    const from = AgendaDates.isoDate(state.firstDay) + 'T00:00';
    const to = AgendaDates.isoDate(AgendaState.dayShown(AgendaState.dayCount())) + 'T00:00';
    return state.data.bookings.filter(booking => (id === undefined || booking.thing_id === id)
      && booking.start < to && booking.end > from).length;
  }

  function tabLabel(thing) {
    const dot = thing.colour ? `<i class="tab-dot" style="--c:${esc(thing.colour)}"></i>` : '';
    return dot + esc(thing.name) + (thing.active ? '' : ' (inactive)');
  }

  const moreMenuHtml = thing => `
    <span class="menu-wrap">
      <button type="button" class="sec" id="itemMoreBtn" aria-haspopup="menu" aria-expanded="false"
        aria-label="More actions for ${esc(thing.name)}" title="Rare actions">⋯</button>
      <div class="menu-pop" role="menu" hidden>
        <button type="button" class="ext-item danger-item" role="menuitem"
          onclick="AgendaItem.remove(${thing.id})">Delete item…</button>
      </div>
    </span>`;

  const itemButtonsHtml = thing => `
    <span class="tabs-end">
      <button type="button" class="sec" onclick="AgendaItem.open(${thing.id})">Edit item</button>
      ${isOperations(thing) ? '' : moreMenuHtml(thing)}
    </span>`;

  // With one item there are no tabs (the agenda is that item's), except for administrators, who change items from them.
  function paintTabs() {
    const items = visibleItems();
    if (!isAdmin() && items.length === 1 && items[0].can_view) {
      state.tab = String(items[0].id);
      $('tabs').hidden = true;
      $('agendaTitle').textContent = items[0].name;
      return;
    }
    $('agendaTitle').textContent = 'Agenda';
    const itemTabs = items.map(thing =>
      [String(thing.id), tabLabel(thing), thing.can_view ? countBookings(thing.id) : null]);
    window.pageTabs($('tabs'), [['all', 'All', countBookings()], ...itemTabs], state.tab, choose);
    $('tabs').hidden = false;
    if (!isAdmin()) return;
    bindOrder();
    if (tabItem()) $('tabs').insertAdjacentHTML('beforeend', itemButtonsHtml(tabItem()).trim());
  }

  function choose(key) {
    const thing = key === 'all' ? null : item(Number(key));
    if (thing && !thing.can_view) {
      openLock(thing, 'see the agenda of');
      return;
    }
    state.tab = key;
    window.viewState.save(true);
    AgendaPage.paint();
  }

  // ---- Order of the tabs

  function bindOrder() {
    const tabs = [...$('tabs').querySelectorAll('[role=tab]')].filter(tab => tab.dataset.tab !== 'all');
    let dragged = null;
    for (const tab of tabs) {
      tab.draggable = true;
      tab.title = 'Drag to change the order';
      tab.ondragstart = event => {
        dragged = tab;
        event.dataTransfer.effectAllowed = 'move';
      };
      tab.ondragover = event => {
        if (!dragged || dragged === tab) return;
        event.preventDefault();
        tab.classList.add('drop');
      };
      tab.ondragleave = () => tab.classList.remove('drop');
      tab.ondrop = event => {
        event.preventDefault();
        tab.classList.remove('drop');
        if (dragged && dragged !== tab) saveOrder(tabs, dragged, tab);
      };
    }
  }

  async function saveOrder(tabs, dragged, before) {
    const idOf = tab => Number(tab.dataset.tab);
    const ids = tabs.map(idOf).filter(id => id !== idOf(dragged));
    ids.splice(ids.indexOf(idOf(before)), 0, idOf(dragged));
    const withoutTab = state.data.things.map(thing => thing.id).filter(id => !ids.includes(id));
    try {
      await api('/api/admin/booking-things-order', AgendaState.jsonRequest('PUT', {ids: [...ids, ...withoutTab]}));
      AgendaPage.load();
    } catch (error) {
      $('err').textContent = error.message;
    }
  }

  // ---- The line about the open item

  function operationsParts() {
    const options = state.operations;
    const parts = ['A booking is a slot at a location; click a slot to see its teams or join it.'];
    parts.push(...AgendaProviders.all.map(provider => provider.about()).filter(Boolean));
    if (options && !options.rule) {
      const names = options.rules.map(rule => rule.name).join(' or ');
      parts.push(`To plan an outdoor flight you need a current qualification: ${esc(names)}.`);
    } else if (options && options.rule === 'approval') {
      parts.push('Your flight plans need approval by an administrator or approver.');
    }
    return parts;
  }

  function approvalText(thing) {
    if (thing.can_approve) {
      return 'Bookings need approval: you approve or reject requests, and your own bookings are approved at once.';
    }
    return 'Bookings need approval by an administrator or approver; your request keeps its time until then.';
  }

  const trainingUrl = thing => thing.training_id ? '/training?id=' + thing.training_id : '/training';

  function itemParts(thing) {
    const parts = [];
    if (thing.description) parts.push(esc(thing.description));
    if (isOperations(thing)) parts.push(...operationsParts());
    if (thing.type_id && !thing.can_book && thing.active) {
      parts.push(`To book it you need the qualification “${esc(thing.type_name)}”: `
        + `<a href="${trainingUrl(thing)}">go to the training</a>.`);
    }
    if (thing.needs_approval) parts.push(approvalText(thing));
    return parts;
  }

  function noItemsText() {
    if (state.data.things.length) return '';
    if (isAdmin()) return 'No bookable items yet: add one with ⋯ → Add bookable item….';
    return 'Nothing can be booked yet.';
  }

  function paintAbout() {
    const thing = tabItem();
    $('about').innerHTML = thing ? itemParts(thing).join(' · ') : noItemsText();
  }

  // ---- The qualification an item needs. verb: "book", "see the agenda of"

  function openLock(thing, verb) {
    $('lockTitle').textContent = (thing.type_name || 'Qualification') + ' required';
    $('lockText').textContent = `To ${verb} ${thing.name} you need the qualification “${thing.type_name}”. `
      + 'Pass the training that grants it, or ask an administrator.';
    $('lockLink').href = trainingUrl(thing);
    $('lockLink').hidden = false;
    $('lockDialog').showModal();
  }

  function closeLock() {
    $('lockDialog').close();
    if (state.tab === 'all' || tabItem()?.can_view) return;
    state.tab = 'all';
    window.viewState.save();
    AgendaPage.paint();
  }

  return {paintTabs, paintAbout, openLock, closeLock};
})();
