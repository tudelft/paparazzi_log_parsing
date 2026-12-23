// The dialog of the text at the top (administrators): Manage ▾ → Edit text at the top…, or a click on the text.
// From documents-state.js: DocumentsState, $.
window.DocumentsIntro = (() => {
  const state = DocumentsState;
  const dialog = $('introDialog');
  const textBox = $('introForm').intro;

  function open() {
    textBox.value = state.data.intro || '';
    state.openDialog(dialog, save);
    textBox.focus();
  }

  async function save() {
    const intro = textBox.value;
    if (intro === (state.data.intro || '')) return '';
    return state.sendAndReload('/api/admin/documents/intro', 'PUT', {intro});
  }

  $('intro').onclick = () => {
    const isSelecting = getSelection().toString();
    if (state.isAdmin() && !isSelecting) open();
  };

  return {open};
})();
