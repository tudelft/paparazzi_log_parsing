// Edit <item> dialogs, shared by the list pages (Projects, Aircraft, Locations: the Edit button of a row) and the item
// page (detail.html: Edit <item>). One dialog per kind with the fields this user may change and its rare actions
// (Delete…, ⋯); the server checks every change. Usage:
//   EditDialogs.open(kind, id, {saved(), deleted(), focus})   kind: 'project', 'aircraft', 'location' or 'person'
// ('person': the Edit person dialog of person-dialog.js, for the person page)
// saved() runs after a change was saved (also after a partial failure: the dialog then stays open with what was
// typed), deleted() after the item was deleted (the list reloads; the item page goes to the list), closed() when the
// dialog closes. EditDialogs.open('location', null, {shape, saved(id), closed()}) names a new location drawn on the map.
// EditDialogs.may(kind, item, me) says whether the Edit button shows (the same rules as the server).
// Locations: modules add fields through the page hooks locations.fields/open/values/save/sync/save_error, rare
// actions through locations.more(place, ctx) and the flight area through locations.area (TECHNICAL.md, Modules).
(function () {
  const $ = id => document.getElementById(id);
  const {read, me} = EditServer;
  const {actDialog} = EditFrame;
  const {openProject, projectMore} = window.EditProject || {};
  const {openAircraft, aircraftMore} = window.EditAircraft || {};
  const {openLocation, locationMore, placeContext} = window.EditLocation || {};
  const {openPerson, personPage, loadPersonDialog} = window.EditPerson || {};
  const OPEN = {project: openProject, aircraft: openAircraft, location: openLocation, person: openPerson};
  // The items of a row's ⋯ (EditDialogs.more): [[label, run, danger]]
  const MORE = {
    async project(id, opts) {
      const user = await me();
      if (!user.is_admin) return [];
      const p = (await read('/api/admin/projects')).projects.find(x => x.id === id);
      if (!p) throw new Error('No such project.');
      return projectMore(p, opts);
    },
    async location(id, opts) {
      const data = await read('/api/places');
      const p = data.places.find(x => x.id === id);
      if (!p) throw new Error('No such location.');
      Object.assign(placeContext, {operations: !!data.operations, place: p});
      return locationMore(p, opts, true);
    },
    async aircraft(id, opts) {
      const [user, data] = await Promise.all([me(), read('/api/drones')]);
      const d = data.drones.find(x => x.id === id);
      if (!d) throw new Error('No such aircraft.');
      return aircraftMore(d, !!user.is_admin, opts);
    },
    async person(id, opts) {
      await loadPersonDialog();
      return PersonDialog.more(id, opts);
    },
  };
  let rowMenuButton = null;
  function closeRowMenu() {
    $('edRowMenu')?.remove();
    rowMenuButton?.setAttribute('aria-expanded', 'false');
    rowMenuButton = null;
  }
  document.addEventListener('click', e => { if (rowMenuButton && !e.target.closest('#edRowMenu') && e.target !== rowMenuButton) closeRowMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && rowMenuButton) { rowMenuButton.focus(); closeRowMenu(); } });
  window.addEventListener('scroll', closeRowMenu, true);
  window.EditDialogs = {
    // Who sees Edit <item> (the server checks again): projects: administrators and its managers; aircraft:
    // administrators and who may edit its details; locations: administrators.
    may(kind, item, user) {
      const admin = !!user?.is_admin;
      return kind === 'project' ? admin || !!item.can_manage || item.role === 'manager'
        : kind === 'aircraft' ? admin || !!item.can_edit : kind === 'location' || kind === 'person' ? admin : false;
    },
    personPage,
    async open(kind, id, opts = {}) {
      try { await OPEN[kind](id, opts); } catch (e) {
        actDialog('Edit', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true);
      }
    },
    place: placeContext,
    // The ⋯ of a list row (Projects, Locations, Aircraft, People): the rare actions of the item's Edit dialog (Locations also
    // Edit boundary…) in a small menu under the button; a second click closes it. opts as for open(); for a person
    // also the options of PersonDialog.open (People passes them).
    async more(kind, id, button, opts = {}) {
      const again = rowMenuButton === button;
      closeRowMenu();
      if (again) return;
      try {
        const items = await MORE[kind](id, opts);
        // after the click has reached the page's own handlers, which close every menu-pop (closeMenus)
        await new Promise(resolve => setTimeout(resolve));
        if (!items.length) return;
        const r = button.getBoundingClientRect();
        document.body.insertAdjacentHTML('beforeend', `<div class="menu-pop" id="edRowMenu" role="menu" style="position:fixed;top:${r.bottom + 4}px;right:${document.documentElement.clientWidth - r.right}px">
          ${items.map(([label, , danger], i) => `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${esc(label)}</button>`).join('')}</div>`);
        button.setAttribute('aria-expanded', 'true');
        const menu = $('edRowMenu');
        menu.onclick = e => { const b = e.target.closest('[data-more]'); if (b) { closeRowMenu(); items[+b.dataset.more][1](); } };
        menu.querySelector('button')?.focus();
        rowMenuButton = button;
      } catch (e) { actDialog('Edit', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true); }
    },
    // The small Edit button of a list row (last column): a cell, empty without edit rights; more: also its ⋯.
    rowButton: (may, label, more) => `<td class="row-edit">${may ? `<button type="button" class="sec small" data-row-edit title="${esc(label)}">Edit</button>` : ''}${more
      ? ` <button type="button" class="sec small" data-row-more aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>` : ''}</td>`,
  };
})();
