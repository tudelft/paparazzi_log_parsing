// The dialog of the text at the top (administrators): Manage ▾ → Edit text at the top…, or a click on the text.
// From documents-state.js: DocumentsState, $.
window.DocumentsIntro = (() => {
  const state = DocumentsState;
  const dialog = $('introDialog');
  const textBox = $('introForm').intro;

  function open() {
    textBox.value = state.data.intro || '';
    $('introError').textContent = '';
    dialog.showModal();
    textBox.focus();
  }

  $('introForm').onsubmit = async event => {
    event.preventDefault();
    const intro = textBox.value;
    const isUnchanged = intro === (state.data.intro || '');
    if (isUnchanged || await state.sendAndReload('/api/admin/documents/intro', 'PUT', {intro}, $('introError'))) {
      dialog.close();
    }
  };

  $('intro').onclick = () => {
    const isSelecting = getSelection().toString();
    if (state.isAdmin() && !isSelecting) open();
  };

  return {open};
})();
