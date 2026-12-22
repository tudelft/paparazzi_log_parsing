// Dates suggested for logs without a usable date (from a matching GCS log, the file or folder name, or neighbours):
// accepted in an opened log, or for many at once with Manage ▾ → Review date suggestions (administrators).
// From logs-state.js: LogsState, $. From logs-ask-dialog.js: LogsAskDialog. From logs-list.js: LogsList. From the
// theme: esc.
window.LogsDateSuggestions = (() => {
  const state = LogsState;
  const ALL_URL = '/api/admin/date-suggestions';

  // ---- In an opened log

  // isForFolder: also the dates of the other logs in its folder
  async function use(id, isForFolder) {
    const response = await state.sendJson('POST', `/api/logs/${id}/date/suggestion`, {folder: isForFolder});
    if (!response.ok) {
      LogsAskDialog.tell('Date suggestion', await state.refusal(response, 'Could not use the suggestion'));
      return;
    }
    state.openLogs.add(id);
    if (!$('acceptDateSuggestions').hidden) count();
    LogsList.refresh();
  }

  // ---- The dialog

  // The number in Manage ▾
  async function count() {
    const response = await fetch(ALL_URL);
    if (!response.ok) return;
    const {length} = (await response.json()).suggestions;
    $('acceptDateSuggestions').hidden = !length;
    $('acceptDateSuggestions').textContent = `Review date suggestions (${length})`;
  }

  // Folder -> its suggestions, each with the name of the file without the folder
  function byFolder(suggestions) {
    const folders = {};
    for (const suggestion of suggestions) {
      const path = (suggestion.log_name || '').replace(/\\/g, '/');
      const nameStart = path.lastIndexOf('/') + 1;
      const folder = path.slice(0, Math.max(0, nameStart - 1));
      (folders[folder] ||= []).push({...suggestion, file: path.slice(nameStart)});
    }
    return folders;
  }

  const suggestionHtml = suggestion => `<label title="${esc(suggestion.log_name)}: ${esc(suggestion.reason)}">
    <input type="checkbox" data-log="${suggestion.log_id}" checked>
    <span>${esc(suggestion.file)}</span>
    <strong>${esc(suggestion.date)}</strong>
    <span class="mute">${esc(suggestion.reason)}</span></label>`;

  function folderHtml(folder, suggestions) {
    const name = esc(folder || '(top level)');
    return `<h3 title="${name}">${name}</h3>${suggestions.map(suggestionHtml).join('')}`;
  }

  const checkboxes = () => [...$('suggestList').querySelectorAll('input[data-log]')];
  const ticked = () => checkboxes().filter(box => box.checked);

  function paintCount() {
    const {length} = ticked();
    $('suggestAccept').textContent = `Use ${length} selected date${length === 1 ? '' : 's'}`;
    $('suggestAccept').disabled = !length;
  }

  async function review() {
    const response = await fetch(ALL_URL);
    const suggestions = response.ok ? (await response.json()).suggestions : [];
    if (!suggestions.length) return;
    const folders = byFolder(suggestions);
    const names = Object.keys(folders).sort();
    $('suggestList').innerHTML = names.map(name => folderHtml(name, folders[name])).join('');
    $('suggestTitle').textContent = `Date suggestions (${suggestions.length})`;
    $('suggestAll').checked = true;
    $('suggestError').textContent = '';
    paintCount();
    $('suggestDialog').showModal();
  }

  async function useTicked() {
    const ids = ticked().map(box => Number(box.dataset.log));
    const response = await state.sendJson('POST', ALL_URL, {log_ids: ids});
    if (!response.ok) {
      $('suggestError').textContent = await state.refusal(response, 'Could not use the suggestions');
      return;
    }
    $('suggestDialog').close();
    count();
    LogsList.refresh();
  }

  $('acceptDateSuggestions').onclick = review;
  $('suggestAccept').onclick = useTicked;
  $('suggestList').onchange = paintCount;
  $('suggestAll').onchange = () => {
    for (const box of checkboxes()) box.checked = $('suggestAll').checked;
    paintCount();
  };

  return {count, use};
})();
