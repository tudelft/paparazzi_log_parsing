// The 3D model of an aircraft (Edit aircraft → Edit model…): the model file (GLB, STL or OBJ), its nose and up axes,
// and its moving parts: objects of that file or extra part files, each moved by an actuator. A preview shows the
// result; the Test sliders or a flight move the parts. Nothing is saved before Save, which sends everything at once.
//   ModelEditor.open(drone, {saved(model)})   drone: {id, name, model} from /api/drones; saved(null) after Remove
// The server sends this file after its parts, model-editor-*.js, as one script: MODEL_EDITOR_PARTS in logbook/pages.py.
// It needs model3d.js (Model3d).
window.ModelEditor = (() => {
  const $ = id => document.getElementById(id);
  const {showError} = ModelEditorDialog;

  // ---- The buttons and fields of the dialog, once, when it is made

  // The input stays empty, so that the same files can be chosen again
  function onFiles(input, take) {
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      if (files.length) take(files);
    };
  }

  function bindFiles() {
    const view = $('meView');
    $('meUpload').onclick = $('meUploadEmpty').onclick = () => $('meFileInput').click();
    onFiles($('meFileInput'), ModelEditorFiles.take);
    onFiles($('mePartInput'), ([file]) => ModelEditorFiles.addPart(file));
    onFiles($('meDescInput'), files => ModelEditorFiles.take(files, true));
    view.addEventListener('dragover', event => {
      event.preventDefault();
      view.classList.add('drop');
    });
    view.addEventListener('dragleave', () => view.classList.remove('drop'));
    view.addEventListener('drop', event => {
      event.preventDefault();
      view.classList.remove('drop');
      const files = [...event.dataTransfer.files];
      if (files.length) ModelEditorFiles.take(files);
    });
  }

  function bindMenu(button, menu, otherMenu) {
    button.onclick = event => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      if (otherMenu) otherMenu.hidden = true;
      button.setAttribute('aria-expanded', String(!menu.hidden));
    };
  }

  function bindMenus() {
    const addMenu = $('meAddMenu');
    const moreMenu = $('meMoreMenu');
    bindMenu($('meAdd'), addMenu);
    bindMenu($('meMore'), moreMenu, addMenu);
    $('meDialog').addEventListener('click', event => {
      if (!event.target.closest('.menu-wrap')) addMenu.hidden = moreMenu.hidden = true;
    });
    addMenu.onclick = event => {
      const item = event.target.closest('[data-node], [data-file]');
      if (!item) return;
      addMenu.hidden = true;
      if (item.dataset.file != null) $('mePartInput').click();
      else ModelEditorParts.add({node: item.dataset.node});
    };
    $('meLoadDesc').onclick = () => {
      moreMenu.hidden = true;
      $('meDescInput').click();
    };
    $('meSaveDesc').onclick = () => {
      moreMenu.hidden = true;
      ModelEditorDescription.download();
    };
  }

  function removeModel() {
    Object.assign(ModelEditorState.current, {isRemoved: true, file: null, template: null, parts: []});
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
  }

  function setAxes() {
    const nose = $('meNose').value;
    const up = $('meUp').value;
    if (!ModelEditorValues.areAcross(nose, up)) {
      showError('Choose different axes for the nose and up.');
      return;
    }
    showError('');
    ModelEditorState.current.axes = `${nose},${up}`;
    ModelEditorView.rebuild();
  }

  function bindParts() {
    const parts = $('meParts');
    const partNumber = event => event.target.closest('.me-part')?.dataset.i;
    parts.addEventListener('input', ModelEditorPartFields.onInput);
    parts.addEventListener('change', ModelEditorPartFields.onInput);
    parts.addEventListener('click', ModelEditorPartFields.onClick);
    parts.addEventListener('focusin', event => {
      const number = partNumber(event) ?? ModelEditorState.current?.focusedPart;
      ModelEditorPanel.focusPart(number == null ? null : +number);
    });
    parts.addEventListener('pointerover', event => {
      const number = partNumber(event);
      if (number != null) ModelEditorView.highlight(+number);
    });
    parts.addEventListener('pointerleave', () => {
      ModelEditorView.highlight(ModelEditorState.current?.focusedPart ?? null);
    });
  }

  function bindDialog() {
    const dialog = $('meDialog');
    $('meClose').onclick = $('meCancel').onclick = () => dialog.close();
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.target.closest('.menu-pop')) return;
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      ModelEditorView.stop();
      ModelEditorState.close();
    });
    $('meRemove').onclick = removeModel;
    $('meNose').onchange = $('meUp').onchange = setAxes;
    $('meFlight').onchange = ModelEditorFlight.load;
    $('mePlay').onclick = ModelEditorFlight.togglePlay;
    $('meScrub').oninput = ModelEditorFlight.scrub;
    $('meSave').onclick = ModelEditorSaving.save;
  }

  function build() {
    ModelEditorDialog.build();
    bindDialog();
    bindFiles();
    bindMenus();
    bindParts();
  }

  // ----

  // The airframe's servos, for the limits of the parts, and the flights to test with
  function fetchActuators(aircraft) {
    return fetch(`/api/drones/${aircraft.id}/actuators`)
      .then(response => response.ok ? response.json() : {})
      .catch(() => ({}));
  }

  async function open(aircraft, {saved} = {}) {
    if (!$('meDialog')) build();
    const {model} = aircraft;
    const editor = ModelEditorState.open(aircraft, saved);
    $('meTitle').textContent = `3D model of ${aircraft.name}`;
    showError('');
    ModelEditorFlight.showFlights([]);
    ModelEditorPanel.render();
    $('meDialog').showModal();
    const [template, {servos = [], flights = []}] = await Promise.all([model ? Model3d.load(model) : null,
      fetchActuators(aircraft)]);
    if (ModelEditorState.current !== editor) return;
    if (model && !template) showError('The saved model could not be loaded; upload it again.');
    Object.assign(editor, {template, servos, flights});
    ModelEditorFlight.showFlights(flights);
    ModelEditorPanel.render();
    ModelEditorView.start();
  }

  return {open};
})();
