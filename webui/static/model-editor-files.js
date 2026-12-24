// The files given to the 3D model dialog, chosen or dropped: a model, its description (JSON) and part files.
// From model3d.js: Model3d. From model-editor-*.js: ModelEditorDescription, ModelEditorDialog, ModelEditorPanel,
// ModelEditorParts, ModelEditorState, ModelEditorView.
window.ModelEditorFiles = (() => {
  const MAX_BYTES = 10 << 20;
  const {showError} = ModelEditorDialog;

  async function read(file) {
    const format = Model3d.formatOf(file.name);
    if (!format) throw new Error(`${file.name}: choose a .glb, .stl or .obj file.`);
    if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 10 MB.`);
    return {format, template: await Model3d.parse(await file.arrayBuffer(), format)};
  }

  // While a file is read, the dialog can be closed and opened for another aircraft
  const isClosed = editor => ModelEditorState.current !== editor;

  // The fields of a part for this file
  async function readPart(editor, file) {
    const {format, template} = await read(file);
    const key = `k${++editor.lastKey}`;
    editor.partTemplates.set(key, template);
    return {key, upload: file, file_name: file.name, format};
  }

  function showReadError(editor, error) {
    if (!isClosed(editor)) showError(error.message);
  }

  // Gives whether the file could be read. Parts that are objects of the old file and not of this one are left out
  async function setModel(editor, file) {
    try {
      const {format, template} = await read(file);
      if (isClosed(editor)) return false;
      const objectNames = new Set(Model3d.names(template));
      ModelEditorView.stopPicking();  // the numbers of the parts change
      Object.assign(editor, {file, template, isRemoved: false, isUnreadable: false, name: file.name,
        axes: Model3d.defaultAxes(format)});
      editor.parts = ModelEditorParts.filter(editor.parts, part => !part.node || objectNames.has(part.node));
      showError('');
    } catch (error) {
      showReadError(editor, error);
      return false;
    }
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
    return true;
  }

  async function addPart(file) {
    const editor = ModelEditorState.current;
    showError('');
    try {
      const part = await readPart(editor, file);
      if (!isClosed(editor)) ModelEditorParts.add(part);
    } catch (error) {
      showReadError(editor, error);
    }
  }

  // Files chosen or dropped together. isDescriptionOnly: from Load description…, for the model that is there
  async function take(files, isDescriptionOnly = false) {
    const editor = ModelEditorState.current;
    showError('');
    const descriptionFile = files.find(file => /\.json$/i.test(file.name));
    if (isDescriptionOnly && !descriptionFile) {
      showError('Choose a description file (.json), with its part files.');
      return;
    }
    const models = files.filter(file => Model3d.formatOf(file.name));
    if (!descriptionFile && !models.length) {
      showError(`${files[0].name}: choose a .glb, .stl or .obj file.`);
      return;
    }
    const description = descriptionFile && await ModelEditorDescription.read(editor, descriptionFile);
    if (isClosed(editor) || (descriptionFile && !description)) return;
    const partFiles = new Set((description?.parts || []).map(part => part.file_name).filter(Boolean));
    const model = isDescriptionOnly ? null : models.find(file => !partFiles.has(file.name));
    if (model && !await setModel(editor, model)) return;
    if (!description) return;
    if (!editor.template) {
      showError('Upload the model with its description.');
      return;
    }
    ModelEditorDescription.apply(editor, description, models.filter(file => file !== model));
  }

  return {addPart, isClosed, readPart, take};
})();
