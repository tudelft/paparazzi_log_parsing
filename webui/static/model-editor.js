// The 3D model of an aircraft (Edit aircraft → Edit model…): the model file (GLB, STL or OBJ), its nose and up axes,
// and its moving parts: objects of that file or extra part files, each moved by an actuator. A preview shows the
// result; the Test sliders or a flight move the parts. Nothing is saved before Save, which sends everything at once.
//   ModelEditor.open(drone, {saved(model)})   drone: {id, name, model} from /api/drones; saved(null) after Remove
// The server sends this file after its parts, model-editor-*.js, as one script: MODEL_EDITOR_PARTS in logbook/pages.py.
// From theme-base.js: closeMenus(). From model3d.js: Model3d.
window.ModelEditor = (() => {
  const $ = id => document.getElementById(id);
  const {showError} = ModelEditorDialog;
  const CLOSE_QUESTION = 'Close without saving the changes to the 3D model?';
  const UNREADABLE = 'The saved model could not be loaded. Close and open this dialog to try again, or upload it again.';
  const NO_PREVIEW = 'The preview could not be loaded: no connection. Close and open this dialog to try again.';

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
      event.stopPropagation();
      view.classList.add('drop');
    });
    view.addEventListener('dragleave', () => view.classList.remove('drop'));
    view.addEventListener('drop', event => {
      event.preventDefault();
      view.classList.remove('drop');
      const files = [...event.dataTransfer.files];
      if (files.length) ModelEditorFiles.take(files);
    });
    refuseDropsBeside();
  }

  // Beside the preview files cannot be dropped; the page behind it would open its Upload dialog for them
  function refuseDropsBeside() {
    const dialog = $('meDialog');
    const hasFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
    dialog.addEventListener('dragover', event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    });
    dialog.addEventListener('drop', event => {
      if (hasFiles(event)) event.preventDefault();
    });
  }

  function bindMenu(button, menu) {
    button.onclick = event => {
      event.stopPropagation();
      const isOpening = menu.hidden;
      closeMenus();
      menu.hidden = !isOpening;
      button.setAttribute('aria-expanded', String(!menu.hidden));
    };
  }

  function bindMenus() {
    const addMenu = $('meAddMenu');
    bindMenu($('meAdd'), addMenu);
    bindMenu($('meMore'), $('meMoreMenu'));
    $('meDialog').addEventListener('click', event => {
      if (!event.target.closest('.menu-wrap')) closeMenus();
    });
    addMenu.onclick = event => {
      const item = event.target.closest('[data-node], [data-file]');
      if (!item) return;
      closeMenus();
      if (item.dataset.file != null) $('mePartInput').click();
      else ModelEditorParts.add({node: item.dataset.node});
    };
    $('meLoadDesc').onclick = () => {
      closeMenus();
      $('meDescInput').click();
    };
    $('meSaveDesc').onclick = () => {
      closeMenus();
      ModelEditorDescription.download();
    };
  }

  function removeModel() {
    showError('');
    ModelEditorView.stopPicking();
    Object.assign(ModelEditorState.current, {isRemoved: true, isUnreadable: false, file: null, template: null,
      parts: []});
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
  }

  function setAxes() {
    const nose = $('meNose').value;
    const up = $('meUp').value;
    ModelEditorState.current.axes = `${nose},${up}`;
    if (!ModelEditorValues.areAcross(nose, up)) {
      showError('Choose different axes for the nose and up.');
      return;
    }
    showError('');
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

  // Asks first when there are changes; not while they are being saved
  function close() {
    const editor = ModelEditorState.current;
    if (!editor.isSaving && ModelEditorState.isChanged(editor) && !confirm(CLOSE_QUESTION)) return;
    $('meDialog').close();
  }

  // Closes the open menu, else the dialog
  function onEscape() {
    const menu = $('meDialog').querySelector('.menu-pop:not([hidden])');
    if (!menu) {
      close();
      return;
    }
    closeMenus();
    menu.previousElementSibling.focus();
  }

  function bindDialog() {
    const dialog = $('meDialog');
    $('meClose').onclick = $('meCancel').onclick = close;
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onEscape();
    });
    dialog.addEventListener('cancel', event => {  // the back button of a phone; file inputs have this event as well
      if (event.target !== dialog) return;
      event.preventDefault();
      close();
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
    let editor = ModelEditorState.open(aircraft, saved);
    $('meTitle').textContent = `3D model of ${aircraft.name}`;
    $('meSave').disabled = false;
    showError('');
    ModelEditorFlight.showFlights([]);
    ModelEditorPanel.render();
    $('meDialog').showModal();
    if (ModelEditorSaving.done(aircraft)) {  // closed during Save, and opened again: its model is about to change
      await ModelEditorSaving.done(aircraft);
      if (ModelEditorState.current !== editor) return;
      editor = ModelEditorState.open(aircraft, saved);
    }
    const {model} = aircraft;
    const [template, {servos = [], flights = []}] = await Promise.all([model ? Model3d.load(model) : null,
      fetchActuators(aircraft)]);
    if (ModelEditorState.current !== editor) return;
    const isUnreadable = !!model && !template;
    if (isUnreadable) showError(UNREADABLE);
    Object.assign(editor, {template, servos, flights, isUnreadable});
    ModelEditorFlight.showFlights(flights);
    ModelEditorPanel.render();
    try {
      await ModelEditorView.start(editor);
    } catch {
      if (ModelEditorState.current === editor) showError(NO_PREVIEW);
    }
  }

  return {open};
})();
