// Save in the 3D model dialog: the model file, the part files, the axes and the parts at once, or removing the model.
// From model-editor-*.js: ModelEditorDialog, ModelEditorPanel, ModelEditorParts, ModelEditorState, ModelEditorValues.
window.ModelEditorSaving = (() => {
  const $ = id => document.getElementById(id);
  const {showError} = ModelEditorDialog;
  const {areAcross, parseCurve} = ModelEditorValues;

  const isBadCurve = part => part.curve && part.curveText != null && !parseCurve(part.curveText);
  const isIncomplete = ({actuator, min, max}) => !actuator || min == null || max == null || min === max;

  // Shows what has to be changed first, and gives whether there is something
  function showProblem({template, axes, parts}) {
    if (template && !areAcross(...axes.split(','))) {
      showError('Choose different axes for the nose and up.');
      return true;
    }
    const badCurve = parts.findIndex(isBadCurve);
    const index = badCurve >= 0 ? badCurve : parts.findIndex(isIncomplete);
    if (index < 0) return false;
    const advice = badCurve >= 0 ? 'give its curve 2 or more points value:angle, each value once.'
      : 'choose its actuator and different lowest and highest values.';
    showError(`${ModelEditorParts.nameOf(parts[index])}: ${advice}`);
    ModelEditorPanel.focusPart(index);
    return true;
  }

  async function send(url, request, errorText) {
    const response = await fetch(url, request);
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || `${errorText} (${response.status}).`);
    return answer;
  }

  // The part files go along as part:<key>; the part itself then has that key as its upload
  function formData({file, axes, parts}) {
    const form = new FormData();
    if (file) form.append('file', file);
    form.append('axes', axes);
    const sentParts = parts.map(({key, upload, url, format, curveText, ...part}) => {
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

  async function save() {
    const editor = ModelEditorState.current;
    showError('');
    if (showProblem(editor)) return;
    if (!editor.template && !editor.isRemoved) {
      $('meDialog').close();
      return;
    }
    $('meSave').disabled = true;
    try {
      const model = await sendModel(editor);
      const {saved} = ModelEditorState.current;
      $('meDialog').close();
      saved?.(model);
    } catch (error) {
      showError(error.message);
    } finally {
      $('meSave').disabled = false;
    }
  }

  return {save};
})();
