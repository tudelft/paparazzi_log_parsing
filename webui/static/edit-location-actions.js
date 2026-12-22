// The boundary editor and the rare actions of a location (administrators), for the ⋯ of Edit location and of a row on
// Locations: modules' items (page hook locations.more) and Delete location; a row also has Edit boundary….
// From edit-*.js: EditServer, EditFrame.
window.EditLocationActions = (() => {
  const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
  const LEAFLET_DRAW = 'https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw';

  // What modules' location hooks read: whether Outdoor operations are on, and the location that is edited
  const context = {operations: false, place: null};

  // data: the answer of /api/places
  function setContext(data, place) {
    context.operations = !!data.operations;
    context.place = place;
  }

  // ---- The window-filling boundary editor (area_editor.js) needs Leaflet and Leaflet.draw: loaded when first used

  let mapEditorLoading = null;

  async function loadMapScripts() {
    if (!window.L) await EditServer.loadScript(LEAFLET + '.js');
    if (!window.L.Draw) await EditServer.loadScript(LEAFLET_DRAW + '.js');
    if (!window.openAreaEditor) await EditServer.loadScript('/area_editor.js');
  }

  async function loadMapEditor() {
    if (window.openAreaEditor && window.L?.Draw) return;
    EditServer.loadStyle(LEAFLET + '.css');
    EditServer.loadStyle(LEAFLET_DRAW + '.css');
    mapEditorLoading ||= loadMapScripts();
    try {
      await mapEditorLoading;
    } catch (error) {
      mapEditorLoading = null;  // the next use tries again
      throw error;
    }
  }

  // With a module also the flight area
  const hasArea = place => !!Modules.first('locations.area', place);
  const boundaryLabel = place => hasArea(place) ? 'Edit boundary and flight area…' : 'Edit boundary…';

  async function editBoundary(place, options) {
    const withArea = hasArea(place);
    try {
      await loadMapEditor();
    } catch (error) {
      EditFrame.tell('Edit boundary', error.message);
      return;
    }
    openAreaEditor({
      title: `${withArea ? 'Boundary and flight area' : 'Boundary'} · ${place.name}`,
      boundary: place.shape,
      points: place.flight_area,
      editBoundary: true,
      editArea: withArea,
      areaRequired: false,
      onSave: async (area, shape) => {
        const body = withArea ? {shape, flight_area: area} : {shape};
        const url = '/api/admin/places/' + place.id;
        const isSaved = await EditFrame.sendAndNotify(options, 'saved', 'PUT', url, body);
        if (!isSaved) EditFrame.tell('Edit boundary', 'Could not save the boundary.');
      },
    });
  }

  // ---- The items of ⋯: [[label, run, isDanger]]

  function askDelete(place, options) {
    EditFrame.act('Delete location', `<p style="margin:0">Delete <b>${esc(place.name)}</b>? Takeoffs and landings inside
      it no longer show its name; the flights stay.</p>`,
      'Delete location',
      out => EditFrame.sendAndNotify(options, 'deleted', 'DELETE', '/api/admin/places/' + place.id, null, out),
      true);
  }

  function askRemoveModel(place, options) {
    const url = `/api/admin/places/${place.id}/model`;
    EditFrame.act('Remove 3D model', `<p style="margin:0">Remove the 3D model <b>${esc(place.model.name || '')}</b> of
      ${esc(place.name)}? Flights here are drawn without it.</p>`,
      'Remove',
      out => EditFrame.sendAndNotify(options, 'saved', 'DELETE', url, null, out),
      true);
  }

  function moduleItems(place, options) {
    const reload = () => EditFrame.notify(options, 'saved');
    return Modules.call('locations.more', place, {reload, confirm: EditFrame.act, place}).flat().filter(Boolean);
  }

  const deleteItem = (place, options) => ['Delete location…', () => askDelete(place, options), true];

  // In the dialog, where the boundary is a field
  function forDialog(place, options) {
    const items = moduleItems(place, options);
    if (place.model) items.push(['Remove 3D model…', () => askRemoveModel(place, options), true]);
    return [...items, deleteItem(place, options)];
  }

  async function forRow(id, options) {
    const data = await EditServer.read('/api/places');
    const place = data.places.find(other => other.id === id);
    if (!place) throw new Error('No such location.');
    setContext(data, place);
    return [
      [boundaryLabel(place), () => editBoundary(place, options)],
      ...moduleItems(place, options),
      deleteItem(place, options),
    ];
  }

  return {boundaryLabel, context, editBoundary, forDialog, forRow, loadMapEditor, setContext};
})();
