// The Edit file dialog of the file manager (attachments.js): category, description, media sync options
// (attachment-edit-media.js) and links (attachment-edit-links.js). Made once per page, it serves the manager that
// opened it.
window.AttachmentEdit = (() => {
  const {byId, option, sendJson} = AttachmentBase;
  let manager = null, file = null;  // of the open dialog

  const MEDIA_HTML = `<fieldset id="afMedia" class="af-media" hidden>
      <legend>Media sync</legend>
      <div class="af-pair">
        <label class="field">Taken<select id="afOrigin">
          <option value="onboard">Onboard</option>
          <option value="ground">From the ground</option>
        </select></label>
        <label class="field" id="afProjectionBox">Picture<select id="afProjection">
          <option value="auto">From the file</option>
          <option value="flat">Flat</option>
          <option value="equirect">360° (equirectangular)</option>
        </select></label>
      </div>
      <details id="afPlaceBox" hidden>
        <summary class="mute">Where it was taken: pick it on the map</summary>
        <div id="afPlaceMap" class="af-place-map"></div>
        <button type="button" id="afPlaceClear">Clear the point</button>
      </details>
      <div class="af-media-row">
        <span class="mute af-note" id="afMediaNote"></span>
        <button type="button" id="afSync" hidden>Sync…</button>
      </div>
    </fieldset>`;
  const LINKS_HTML = `<h3 class="af-sub">Linked to</h3>
  <ul id="afLinks" class="af-links"></ul>
  <details class="af-more" id="afLinkMore">
    <summary class="mute">Link to more flights / logs</summary>
    <form id="afLinkFind" class="search-row">
      <input id="afLinkQuery" type="search" required aria-label="Find flights / logs to link"
        placeholder="Aircraft, 2026-10-21, log filename or ID">
      <button type="submit">Search</button>
    </form>
    <div id="afLinkResults" class="af-results"></div>
  </details>`;
  const DIALOG_HTML = `<dialog class="entry-dialog af-dialog" id="afEdit" aria-labelledby="afEditTitle">
  <div class="dialog-header">
    <h2 id="afEditTitle">Edit file</h2>
    <button type="button" id="afEditClose" aria-label="Close Edit file">Close</button>
  </div>
  <p class="mute af-note" id="afEditName"></p>
  <p class="dialog-error" id="afEditError" role="alert"></p>
  <form id="afEditForm">
    <label class="field">Category<select id="afEditCategory"></select></label>
    <label class="field">Description<textarea id="afEditDescription" maxlength="1000" rows="2"></textarea></label>
    ${MEDIA_HTML}
    <p class="mute af-note" id="afInsv" hidden></p>
    <div class="af-actions">
      <details class="af-help">
        <summary class="mute">Help</summary>
        <p>The file is stored once and shared by all its links: a change shows on every flight / log it is linked to.
          Only links you can access are listed; removing the last link deletes the stored file.</p>
      </details>
      <button type="submit" id="afEditSave">Save</button>
    </div>
  </form>
  ${LINKS_HTML}
</dialog>`;

  function prepare() {
    if (byId('afEdit')) return;
    document.body.insertAdjacentHTML('beforeend', DIALOG_HTML);
    byId('afEditClose').onclick = () => byId('afEdit').close();
    byId('afEditForm').onsubmit = save;
    byId('afLinkFind').onsubmit = AttachmentEditLinks.search;
  }

  // The configured categories, and the file's own when it is no longer one of them
  function categoryOptions() {
    const options = manager.categories.map(name => option(name, name));
    const isListed = !file.category || manager.categories.includes(file.category);
    if (!isListed) options.push(option(file.category, `${file.category} (no longer listed)`));
    return [option('', 'Uncategorised'), ...options];
  }

  function open(forManager, forFile) {
    prepare();
    manager = forManager;
    file = forFile;
    byId('afEditName').textContent = file.filename;
    byId('afEditError').textContent = '';
    byId('afEditCategory').replaceChildren(...categoryOptions());
    byId('afEditCategory').value = file.category || '';
    byId('afEditDescription').value = file.description || '';
    AttachmentEditMedia.show(file);
    AttachmentEditLinks.show(manager, file);
    byId('afEdit').showModal();
  }

  async function sendChanges() {
    const url = `/api/attachments/${file.id}`;
    const body = {description: byId('afEditDescription').value};
    const category = byId('afEditCategory').value;
    if (category !== (file.category || '')) body.category = category || null;
    await sendJson('PATCH', url, body);
    const mediaChanges = AttachmentEditMedia.changes(file);
    if (Object.keys(mediaChanges).length) {
      await sendJson('PUT', `${url}/sync`, mediaChanges);
      document.dispatchEvent(new Event('mediachanged'));
    }
  }
  async function save(event) {
    event.preventDefault();
    const button = byId('afEditSave');
    if (button.disabled) return;
    button.disabled = true;  // one Save at a time
    try {
      await sendChanges();
      byId('afEdit').close();
      button.disabled = false;
      await manager.reload();
    } catch (error) {
      byId('afEditError').textContent = error.message;
      button.disabled = false;
    }
  }

  return {open, prepare};
})();
