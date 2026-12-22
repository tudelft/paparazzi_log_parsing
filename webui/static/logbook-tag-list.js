// Manage ▾ → Tags… (administrators): every tag with its number of entries and Hidden by default; ⋯ renames, merges or
// deletes one.
// From logbook-state.js: LogbookState, $. From logbook-page.js: LogbookPage. From the theme: esc, closeMenus,
// tagCatalog, tagChips.
window.LogbookTagList = (() => {
  let tags = [];
  let chosen = null;  // the tag of the ⋯ dialog

  const send = (method, url, body, errorBox) => LogbookState.sendJson(method, '/api/admin/tags/' + url, body, errorBox);

  // ---- The list

  const rowHtml = tag => `<tr><td>${tagChips([tag.name], tag.hidden ? [tag.name] : [])}</td><td>${tag.entries}</td>
    <td><input type="checkbox" data-hide="${tag.id}"${tag.hidden ? ' checked' : ''}
      aria-label="Hide ${esc(tag.name)} by default"></td>
    <td style="text-align:right"><button type="button" class="sec" data-act="${tag.id}"
      aria-label="More for ${esc(tag.name)}" title="Rename, merge or delete">⋯</button></td></tr>`;

  function listHtml() {
    if (!tags.length) {
      return '<p class="mute">No tags yet. Tag entries with Tags… in the selection bar or Edit flight.</p>';
    }
    return `<table class="tag-list"><thead><tr><th>Tag</th><th>Entries</th>
      <th title="Left out of the logbook and totals until Flight filters asks for the tag">Hidden by default</th>
      <th></th></tr></thead><tbody>${tags.map(rowHtml).join('')}</tbody></table>`;
  }

  async function open() {
    closeMenus();
    tags = await tagCatalog(true);
    $('tagList').innerHTML = listHtml();
    $('tagListError').textContent = '';
    if (!$('tagListDialog').open) $('tagListDialog').showModal();
  }

  async function showChanged() {
    await open();
    LogbookPage.load();
  }

  // ---- One tag

  function openTag(id) {
    chosen = tags.find(tag => tag.id === id);
    const others = tags.filter(tag => tag.id !== id);
    $('tagActTitle').textContent = `Tag “${chosen.name}”`;
    $('tagActName').value = chosen.name;
    $('tagActInto').innerHTML = others.map(tag => `<option value="${tag.id}">${esc(tag.name)}</option>`).join('');
    $('tagActInto').disabled = !others.length;
    $('tagActError').textContent = '';
    $('tagActDialog').showModal();
  }

  async function change(method, url, body) {
    if (!await send(method, url, body, $('tagActError'))) return;
    $('tagActDialog').close();
    await showChanged();
  }

  const rename = () => change('PUT', chosen.id, {name: $('tagActName').value});

  function merge() {
    const into = $('tagActInto');
    if (!into.value) return;
    const target = into.selectedOptions[0].text;
    const question = `Merge “${chosen.name}” into “${target}”? Its ${chosen.entries} entries get that tag.`;
    if (confirm(question)) change('POST', `${chosen.id}/merge`, {into: Number(into.value)});
  }

  function remove() {
    const question = `Delete the tag “${chosen.name}”? It is removed from its ${chosen.entries} entries.`;
    if (confirm(question)) change('DELETE', chosen.id, null);
  }

  $('tagList').addEventListener('change', async event => {
    const id = event.target.dataset.hide;
    if (id && await send('PUT', id, {hidden: event.target.checked}, $('tagListError'))) showChanged();
  });
  $('tagList').addEventListener('click', event => {
    const button = event.target.closest('[data-act]');
    if (button) openTag(Number(button.dataset.act));
  });

  return {merge, open, remove, rename};
})();
