// The side panel of the 3D model dialog: file name, axes, Add part ▾ and the cards of the moving parts.
// From model3d.js: Model3d. From model-editor-*.js: ModelEditorPartCard, ModelEditorState, ModelEditorView.
window.ModelEditorPanel = (() => {
  const $ = id => document.getElementById(id);
  const PART_FILE_HELP = 'A separate .glb, .stl or .obj file in the same coordinates as the model';

  function addMenuHtml(objectNames) {
    const items = objectNames.map(name => `<button type="button" class="ext-item" role="menuitem"
        data-node="${esc(name)}">${esc(name)}</button>`);
    return `${items.join('')}<button type="button" class="ext-item" role="menuitem" data-file
        title="${PART_FILE_HELP}">Part file…</button>`;
  }

  function noPartsHtml(objectNames) {
    const why = objectNames.length ? '' : ' (this file has none: STL files have no parts)';
    return `<p class="me-none">No moving parts. Add a named object of the file${why}, or a part file, and choose the
      actuator that moves it.</p>`;
  }

  // The names that the Actuator fields suggest
  function actuatorsHtml({servos, ranges}) {
    const names = new Set([...servos.map(servo => servo.name), ...Object.keys(ranges)]);
    const options = [...names].map(name => `<option value="${esc(name)}">`);
    return `<datalist id="meActuators">${options.join('')}</datalist>`;
  }

  function partsHtml(editor, objectNames) {
    if (!editor.template) return '';
    return editor.parts.map(ModelEditorPartCard.html).join('') || noPartsHtml(objectNames);
  }

  function showFile({name, axes, flights, isUnreadable}, hasModel) {
    const hasFile = hasModel || isUnreadable;
    $('meEmpty').hidden = hasModel;
    $('meFile').textContent = hasFile ? name : 'No model';
    $('meFile').title = hasFile ? name : '';
    $('meRemove').hidden = !hasFile;
    for (const id of ['meHint', 'meSaveDesc', 'meAxes']) $(id).hidden = !hasModel;
    $('meAdd').disabled = !hasModel;
    $('meTest').hidden = !hasModel || !flights.length;
    if (hasModel) [$('meNose').value, $('meUp').value] = axes.split(',');
  }

  function render() {
    const editor = ModelEditorState.current;
    const objectNames = Model3d.names(editor.template);
    showFile(editor, !!editor.template);
    $('meAddMenu').innerHTML = addMenuHtml(objectNames);
    $('meParts').innerHTML = partsHtml(editor, objectNames) + actuatorsHtml(editor);
    focusPart(editor.focusedPart);
  }

  // A list also gets its new choices, such as the parts it can be attached to
  function fillField(field, {innerHTML, value}) {
    if (field.tagName === 'SELECT' && field.innerHTML !== innerHTML) field.innerHTML = innerHTML;
    field.value = value;
  }

  // The fields keep their elements, so that the focus, or a click on another part, is not lost. Gives false when the
  // card has other fields now
  function refillCard(card, newCard) {
    const [elements, newElements] = [card, newCard].map(part => [...part.querySelectorAll('input, select, .mono')]);
    const isSame = (element, index) => element.dataset.k === newElements[index]?.dataset.k;
    if (elements.length !== newElements.length || !elements.every(isSame)) return false;
    elements.forEach((element, index) => {
      const {min, max, step, value, textContent} = newElements[index];
      if (element.matches('.mono')) element.textContent = textContent;
      else if (element.type === 'range') Object.assign(element, {min, max, step, value});
      else fillField(element, newElements[index]);
    });
    return true;
  }

  // The card of one part, after a change in it
  function renderPart(index) {
    const editor = ModelEditorState.current;
    const card = $('meParts').querySelector(`.me-part[data-i="${index}"]`);
    const holder = document.createElement('div');
    holder.innerHTML = ModelEditorPartCard.html(editor.parts[index], index);
    const newCard = holder.firstElementChild;
    if (refillCard(card, newCard)) return;
    const focusedField = card.contains(document.activeElement) && document.activeElement.dataset.k;
    card.replaceWith(newCard);
    if (focusedField) newCard.querySelector(`[data-k="${focusedField}"]`)?.focus();
    focusPart(editor.focusedPart);
  }

  const renderParts = () => ModelEditorState.current.parts.forEach((part, index) => renderPart(index));

  // Marks its card, and the part in the preview; null for none
  function focusPart(index) {
    const editor = ModelEditorState.current;
    if (!editor) return;
    editor.focusedPart = editor.parts[index] ? index : null;
    for (const card of $('meParts').querySelectorAll('.me-part')) {
      card.classList.toggle('on', +card.dataset.i === editor.focusedPart);
    }
    ModelEditorView.highlight(editor.focusedPart);
  }

  return {focusPart, render, renderPart, renderParts};
})();
