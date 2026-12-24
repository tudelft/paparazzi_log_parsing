// Save in the 3D model dialog: the model file, the part files, the axes and the parts at once, or removing the model.
// From model-editor-*.js: ModelEditorDialog, ModelEditorPanel, ModelEditorParts, ModelEditorState, ModelEditorValues.
window.ModelEditorSaving = (() => {
  const $ = id => document.getElementById(id);
  const {showError} = ModelEditorDialog;
  const {CURVE_ADVICE, areAcross, isGoodCurve, parseCurve} = ModelEditorValues;

  const running = new Map();  // the saves under way, by aircraft id

  const curveOf = part => part.curveText == null ? part.curve : parseCurve(part.curveText);
  const isBadCurve = part => !!part.curve && !isGoodCurve(curveOf(part));
  const isBadPivot = part => !!part.pivotText;
  const isIncomplete = ({actuator, min, max}) => !actuator || min == null || max == null || min === max;

  // Shows what has to be changed first, and gives whether there is something
  function showProblem({template, axes, parts}) {
    if (template && !areAcross(...axes.split(','))) {
      showError('Choose different axes for the nose and up.');
      return true;
    }
    const checks = [
      [isBadCurve, CURVE_ADVICE],
      [isBadPivot, 'give its pivot x, y and z, or none of them.'],
      [isIncomplete, 'choose its actuator and different lowest and highest values.'],
    ];
    const [isBad, advice] = checks.find(([check]) => parts.some(check)) || [];
    if (!isBad) return false;
    const index = parts.findIndex(isBad);
    showError(`${ModelEditorParts.nameOf(parts[index])}: ${advice}`);
    ModelEditorPanel.focusPart(index);
    return true;
  }

  async function send(url, request, errorText) {
    const response = await fetch(url, request).catch(() => {
      throw new Error(`${errorText}: no connection. Try again.`);
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || `${errorText} (${response.status}).`);
    return answer;
  }

  // The part files go along as part:<key>; the part itself then has that key as its upload
  function formData({file, axes, parts}) {
    const form = new FormData();
    if (file) form.append('file', file);
    form.append('axes', axes);
    const sentParts = parts.map(({key, upload, url, format, curveText, pivotText, typedLimits, ...part}) => {
      if (!upload) return part;
      form.append(`part:${key}`, upload);
      return {...part, upload: key};
    });
    form.append('parts', JSON.stringify(sentParts));
    return form;
  }

  // Gives the saved model, null when it is removed
  async function sendModel(editor) {
    const url = `/api/drones/${editor.aircraft.id}/model`;
    if (!editor.template) {
      await send(url, {method: 'DELETE'}, 'Could not remove');
      return null;
    }
    const answer = await send(url, {method: 'POST', body: formData(editor)}, 'Could not save');
    return answer.model;
  }

  function setSaving(editor, isSaving) {
    editor.isSaving = isSaving;
    if (ModelEditorState.current === editor) $('meSave').disabled = isSaving;
  }

  // The dialog can be closed meanwhile, and opened for another aircraft: that one stays as it is
  function showFailure(editor, error) {
    if (ModelEditorState.current === editor) showError(error.message);
    else alert(`The 3D model of ${editor.aircraft.name} was not saved. ${error.message}`);
  }

  async function sendAndTell(editor) {
    let model = null;
    setSaving(editor, true);
    try {
      model = await sendModel(editor);
    } catch (error) {
      showFailure(editor, error);
      return;
    } finally {
      setSaving(editor, false);
    }
    if (ModelEditorState.current === editor) $('meDialog').close();
    editor.saved?.(model);
  }

  async function save() {
    const editor = ModelEditorState.current;
    showError('');
    if (showProblem(editor)) return;
    if (!editor.template && !editor.isRemoved) {
      $('meDialog').close();
      return;
    }
    const {id} = editor.aircraft;
    running.set(id, sendAndTell(editor));
    await running.get(id);
    running.delete(id);
  }

  // When a save of this aircraft that is still under way is done
  const done = aircraft => running.get(aircraft.id);

  return {done, save};
})();
