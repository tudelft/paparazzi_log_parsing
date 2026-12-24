// The 3D model in the Edit aircraft dialog: built-in, Auto, or the aircraft's uploaded model (GLB, STL or OBJ). The
// file, axes and moving parts of that model are set in its own dialog (Edit model…, model-editor.js), saved there.
// From edit-*.js: EditServer, EditFrame.
window.EditAircraftModel = (() => {
  const $ = id => document.getElementById(id);
  const {control} = EditFrame;
  const CHOICES = [['', 'Auto (per flight)'], ['quad', 'Multirotor (quad)'], ['plane', 'Fixed-wing (plane)']];

  const CHOICE_HELP = "The aircraft drawn in a flight's 3D view (Path & charts); Auto guesses it per flight from the "
    + 'airspeed';
  const EDIT_HELP = "Upload the aircraft's own model (.glb, .stl or .obj), set its axes and the parts its actuators "
    + 'move';

  const buttonText = model => model ? 'Edit model…' : 'Upload model…';

  const uploadedLabel = model => `Uploaded: ${model?.name || ''}`;

  function optionsHtml(aircraft) {
    const chosen = aircraft.model_3d || '';
    const selected = value => chosen === value ? ' selected' : '';
    const builtIn = CHOICES.map(([value, label]) => `<option value="${value}"${selected(value)}>${label}</option>`);
    const hidden = aircraft.model ? '' : ' hidden disabled';
    const uploadedText = uploadedLabel(aircraft.model);
    return `${builtIn.join('')}<option value="custom"${selected('custom')}${hidden}>${esc(uploadedText)}</option>`;
  }

  function partsHtml(count) {
    return count ? `<span class="mute">${count} moving part${count === 1 ? '' : 's'}</span>` : '';
  }

  const fieldHtml = aircraft => `<div class="field wide" data-field="model_3d"><span>3D model</span>
    <div class="model-row">
      <select name="model_3d" title="${esc(CHOICE_HELP)}">${optionsHtml(aircraft)}</select>
      <button type="button" class="sec" id="edModelEdit"
        title="${esc(EDIT_HELP)}">${buttonText(aircraft.model)}</button>
      ${partsHtml((aircraft.model?.parts || []).length)}
    </div>
    <span class="field-error" data-error="model_3d"></span></div>`;

  async function loadEditor() {
    if (!window.Model3d) await EditServer.loadScript('/model3d.js');
    if (!window.ModelEditor) await EditServer.loadScript('/model-editor.js');
  }

  // The choice after the model was saved in its own dialog: a new file makes it the 3D model
  function showSaved(select, aircraft, model) {
    const previous = aircraft.model;
    const option = select.querySelector('[value=custom]');
    const isNewFile = model && previous?.url !== model.url;
    aircraft.model = model;
    option.hidden = option.disabled = !model;
    option.textContent = uploadedLabel(model);
    if (!model && select.value === 'custom') select.value = '';
    if (isNewFile) select.value = 'custom';
    $('edModelEdit').textContent = buttonText(model);
  }

  // saved(value): the model was saved in its own dialog, with the choice that belongs to it
  // closed(): the dialog closes after that, so that the page shows the new model
  function attach(aircraft, {saved, closed}) {
    let isSaved = false;
    const select = control('model_3d');

    function modelSaved(model) {
      if (!select.isConnected || !$('edDialog').open) {  // closed meanwhile, or open for another aircraft
        aircraft.model = model;
        closed();
        return;
      }
      showSaved(select, aircraft, model);
      saved(select.value);
      if (!isSaved) $('edDialog').addEventListener('close', closed, {once: true});
      isSaved = true;
    }

    $('edModelEdit').onclick = async () => {
      try {
        await loadEditor();
      } catch {
        const error = $('edFields').querySelector('[data-error="model_3d"]');
        error.textContent = 'The 3D model editor could not be loaded.';
        return;
      }
      ModelEditor.open(aircraft, {saved: modelSaved});
    };
  }

  return {attach, fieldHtml};
})();
