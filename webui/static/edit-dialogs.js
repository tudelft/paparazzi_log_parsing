// Edit <item> dialogs, shared by the list pages (Projects, Aircraft, Locations, People: the Edit button and ⋯ of a
// row) and the item page (detail.html: Edit <item>). One dialog per kind with the fields this user may change and its
// rare actions (Delete…, ⋯); the server checks every change. This file is what the pages call. Before it a page loads:
//   style; server (requests), frame (the dialogs), row-menu (⋯ of a row)
//   and for the kinds it edits:
//   project: project-members, project
//   aircraft: aircraft-people, aircraft-model, aircraft-periods, aircraft-actions, aircraft
//   location: location-outline, location-actions, location-model, location
//   person: person (the dialog itself is person-*.js)
// Options of open and more:
//   saved(): after a change was saved (also after a partial failure: the dialog then stays open with what was typed)
//   deleted(): after the item was deleted (the list reloads; the item page goes to the list)
//   closed(): when the dialog closes
//   focus: the field to start at
// Locations: modules add fields through the page hooks locations.fields/open/values/save/sync/save_error, rare
// actions through locations.more(place, ctx) and the flight area through locations.area (TECHNICAL.md, Modules).
window.EditDialogs = (() => {
  // Each has open(id, options) and actions(id, options): a promise of the items of ⋯, [[label, run, isDanger]]
  const KINDS = {
    project: () => window.EditProject,
    aircraft: () => window.EditAircraft,
    location: () => window.EditLocation,
    person: () => window.EditPerson,
  };

  const tellError = error => EditFrame.tell('Edit', error.message);

  // Who sees Edit <item>, as the server checks again: administrators, a project's managers and who may edit the
  // details of an aircraft
  function may(kind, item, user) {
    if (user?.is_admin) return kind in KINDS;
    if (kind === 'project') return !!item.can_manage || item.role === 'manager';
    return kind === 'aircraft' && !!item.can_edit;
  }

  // open('location', null, {shape, saved(id), closed()}) names a new location drawn on the map
  async function open(kind, id, options = {}) {
    try {
      await KINDS[kind]().open(id, options);
    } catch (error) {
      tellError(error);
    }
  }

  // The ⋯ of a list row: the rare actions of the item's Edit dialog (a location also has Edit boundary…). For a
  // person the options are also those of PersonDialog.open (People passes them).
  async function more(kind, id, button, options = {}) {
    try {
      await EditRowMenu.toggle(button, () => KINDS[kind]().actions(id, options));
    } catch (error) {
      tellError(error);
    }
  }

  // The last cell of a list row: Edit, and ⋯ when hasMore; empty without edit rights
  function rowButton(mayEdit, label, hasMore) {
    const edit = `<button type="button" class="sec small" data-row-edit title="${esc(label)}">Edit</button>`;
    const menu = ` <button type="button" class="sec small" data-row-more aria-haspopup="menu" aria-expanded="false"
      aria-label="More actions" title="Rare actions">⋯</button>`;
    return `<td class="row-edit">${mayEdit ? edit : ''}${hasMore ? menu : ''}</td>`;
  }

  return {
    may, more, open, rowButton,
    personPage: (id, options) => EditPerson.attach(id, options),  // the person page's admin tabs
    place: window.EditLocationActions?.context,  // for modules' location hooks
  };
})();
