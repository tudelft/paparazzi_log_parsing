// The Documents tab of an aircraft: its own files, such as the manual, insurance and registration.
// From edit-*.js: EditFrame, EditServer. From theme.js: esc(), Times, fileLink(), fmtBytes().
// From aircraft-log-entry.js: LogEntry.
window.AircraftDocuments = (() => {
  let pane = null;
  let page = null;  // {id, changed()} of the aircraft page
  let answer = null;  // {documents, can_edit}

  // ---- The table

  function validHtml({valid_until: until}) {
    if (!until) return '';
    if (until >= LogEntry.today()) return esc(until);
    return `<span class="issue-tag err" title="No longer valid">${esc(until)}</span>`;
  }

  function rowHtml(item) {
    const {title, filename, view, download} = item;
    const link = fileLink({name: esc(title), filename, view, download, viewable: Boolean(view)});
    const button = answer.can_edit
      ? `<button type="button" class="sec" data-document="${item.id}">Edit</button>` : '';
    return `<tr><td title="${esc(title)}">${link}</td><td>${validHtml(item)}</td>
      <td class="log-by mute" title="${esc(filename)} (${fmtBytes(item.size_bytes)})">${esc(filename)}</td>
      <td class="log-by" title="Added by ${esc(item.by || 'unknown')}">${esc(Times.date(item.uploaded_at))}</td>
      <td class="row-edit">${button}</td></tr>`;
  }

  function render() {
    if (!answer) return;
    const {documents, can_edit: canEdit} = answer;
    const add = canEdit
      ? '<button type="button" class="primary" data-add style="margin-left:auto">Add document</button>' : '';
    pane.innerHTML = `<div class="bar" style="margin-bottom:8px"><h2 style="margin:0">Documents</h2>
        <span class="mute">${documents.length}</span>${add}</div>
      <table class="aircraft-table">
        <colgroup><col><col style="width:120px"><col class="log-by" style="width:28%">
          <col class="log-by" style="width:110px"><col style="width:64px"></colgroup>
        <thead><tr><th>Document</th><th>Valid until</th><th class="log-by">File</th><th class="log-by">Added</th>
          <th></th></tr></thead>
        <tbody>${documents.map(rowHtml).join('')
          || '<tr><td colspan="5" class="mute">No documents yet: the manual, insurance or registration.</td></tr>'}
        </tbody></table>`;
  }

  // ---- Dialogs

  function askDelete(item) {
    EditFrame.act('Delete document', `<p style="margin:0">Delete <b>${esc(item.title)}</b> and its file?</p>`, 'Delete',
      async errorElement => {
        const isDeleted = await EditServer.send('DELETE', `/api/drone-documents/${item.id}`, null, errorElement);
        if (isDeleted) page.changed();
        return isDeleted;
      }, true);
  }

  // item: the document to edit; without it a new one
  function openDialog(item) {
    const url = item ? `/api/drone-documents/${item.id}` : `/api/drones/${page.id}/documents`;
    EditFrame.open({
      title: item ? 'Edit document' : 'Add document',
      fields: `<div class="edit-grid">
        ${EditFrame.fieldHtml('title', 'Title', `<input name="title" required maxlength="160"
          value="${esc(item?.title || '')}">`)}
        ${EditFrame.fieldHtml('valid_until', 'Valid until (optional)', `<input type="date" name="valid_until"
          value="${esc(item?.valid_until || '')}">`)}
        ${EditFrame.fieldHtml('file', item ? `Replace ${esc(item.filename)} (optional)` : 'File',
          `<input type="file" name="file"${item ? '' : ' required'}>`, true)}</div>`,
      remove: item ? () => askDelete(item) : null,
      async save(errorAt) {
        const form = new FormData(document.getElementById('edForm'));
        const isSaved = await EditServer.sendForm(item ? 'PUT' : 'POST', url, form, errorAt('form'));
        if (isSaved) page.changed();
        return isSaved ? 0 : 1;
      },
    });
  }

  function onClick(event) {
    const edit = event.target.closest('[data-document]');
    if (edit) openDialog(answer.documents.find(item => item.id === Number(edit.dataset.document)));
    else if (event.target.closest('[data-add]')) openDialog();
  }

  // ---- For the page

  function setup(element, aircraftPage) {
    pane = element;
    page = aircraftPage;
    pane.onclick = onClick;
  }

  async function load() {
    answer = await EditServer.read(`/api/drones/${page.id}/documents`);
    render();
  }

  function tab() {
    if (!answer || !(answer.documents.length || answer.can_edit)) return null;
    return ['Documents', answer.documents.length || undefined];
  }

  return {load, render, setup, tab};
})();
