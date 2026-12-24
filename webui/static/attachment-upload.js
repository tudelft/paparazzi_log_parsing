// The Upload files dialog of the file manager (attachments.js): made once per page, it serves the manager that opened
// it. Files go one at a time; what was not sent after a cancel or an error stays chosen. From the theme: Times, esc.
window.AttachmentUpload = (() => {
  const {byId, option, sizeText} = AttachmentBase;
  const {state} = AttachmentSending;
  const MAX_TARGETS = 100;
  let manager = null;
  let picked = [];               // the chosen files
  let isCategoryChosen = false;  // by the user: no more suggestions

  const TARGETS_HTML = `<fieldset id="afSelection">
    <label class="field" for="afScope">Upload to</label>
    <select id="afScope"></select>
    <p class="mute af-note" id="afScopeNote"></p>
    <div id="afExtra"></div>
    <p class="mute af-note" id="afNoTarget" hidden>You have read-only access here.
      Add a flight / log where you have full access.</p>
    <details class="af-more" id="afMore">
      <summary class="mute">Add other flights / logs</summary>
      <form id="afFind" class="search-row">
        <input id="afFindQuery" type="search" required aria-label="Find flights / logs"
          placeholder="Aircraft, 2026-10-21, log filename or ID">
        <button type="submit">Search</button>
      </form>
      <div id="afFindResults" class="af-results"></div>
    </details>
  </fieldset>`;
  const HELP_HTML = `<details class="af-help">
      <summary class="mute">Help</summary>
      <p id="afLimit"></p>
      <p>A file with the name of a current file there replaces it; the old one stays under "Show earlier versions".
        A file that is already stored is linked, not stored again. Files can also be dropped on the file list.</p>
      <p><strong>Sharing:</strong> everyone with access to any linked flight / log can download the file.</p>
    </details>`;
  const DIALOG_HTML = `<dialog class="entry-dialog af-dialog" id="afUpload" aria-labelledby="afUploadTitle">
  <div class="dialog-header">
    <h2 id="afUploadTitle">Upload files</h2>
    <button type="button" id="afUploadClose" aria-label="Close Upload files">Close</button>
  </div>
  <div class="af-drop" id="afDrop" role="button" tabindex="0">
    <input id="afFiles" type="file" multiple hidden>
    <strong>Drop files here</strong> <span class="mute">or</span> <span class="af-pick">choose files</span>
  </div>
  <ul class="af-chips" id="afPicked" aria-label="Chosen files"></ul>
  <fieldset id="afUploadFields">
    <div class="af-pair">
      <label class="field">Category<select id="afCategory"></select></label>
      <label class="field">Description (optional)<textarea id="afDescription"
        maxlength="1000" rows="1"></textarea></label>
    </div>
  </fieldset>
  ${TARGETS_HTML}
  <progress id="afProgress" hidden max="100" value="0" aria-label="File upload progress"></progress>
  <p id="afStatus" class="af-status" role="status" aria-live="polite"></p>
  <div class="af-actions">
    ${HELP_HTML}
    <span class="af-buttons">
      <button type="button" id="afCancel" hidden>Cancel upload</button>
      <button type="button" id="afSubmit" disabled>Upload</button>
      <button type="button" id="afDone" hidden>Done</button>
    </span>
  </div>
</dialog>`;

  // ---- The dialog

  function prepare() {
    if (byId('afUpload')) return;
    document.body.insertAdjacentHTML('beforeend', DIALOG_HTML);
    const dialog = byId('afUpload');
    byId('afUploadClose').onclick = () => {
      if (!state.isBusy) dialog.close();
    };
    dialog.addEventListener('cancel', event => {
      if (state.isBusy) event.preventDefault();
    });
    byId('afSubmit').onclick = uploadAll;
    byId('afCancel').onclick = AttachmentSending.cancel;
    byId('afDone').onclick = () => dialog.close();
    byId('afCategory').onchange = () => { isCategoryChosen = true; };
    AttachmentUploadTargets.prepare();
    prepareDropZone(dialog);
  }
  function prepareDropZone(dialog) {
    const zone = byId('afDrop'), input = byId('afFiles');
    zone.onclick = () => {
      if (!state.isBusy) input.click();
    };
    zone.onkeydown = event => {
      if (!['Enter', ' '].includes(event.key) || state.isBusy) return;
      event.preventDefault();
      input.click();
    };
    input.onchange = () => setPicked([...input.files]);
    const pickDropped = files => {
      if (!state.isBusy) setPicked(files);
    };
    AttachmentBase.onDrop(dialog, pickDropped, zone);
  }

  function open(forManager, files = []) {
    prepare();
    if (state.isBusy) {
      byId('afUpload').showModal();
      return;
    }
    manager = forManager;
    AttachmentUploadTargets.reset(manager.data);
    byId('afCategory').replaceChildren(option('', 'Uncategorised'),
      ...manager.categories.map(name => option(name, name)));
    byId('afDescription').value = '';
    byId('afFiles').value = '';
    byId('afStatus').textContent = '';
    state.isFinished = false;
    state.isCancelled = false;
    isCategoryChosen = false;
    setPicked(files);
    byId('afLimit').textContent = `At most ${sizeText(manager.data.max_bytes)} per file. Files upload one at a time: ` +
      'keep this dialog open until they are done; a large file resumes after a lost connection.';
    byId('afUpload').showModal();
  }

  // Which buttons show and work now
  function update() {
    const {isBusy, isFinished} = state;
    byId('afUploadFields').disabled = isBusy;
    byId('afSubmit').disabled = isBusy || !AttachmentUploadTargets.chosen().length || !picked.length;
    byId('afSubmit').hidden = isBusy || (isFinished && !picked.length);
    byId('afCancel').hidden = !isBusy;
    byId('afDone').hidden = isBusy || !isFinished || picked.length > 0;
  }

  // ---- The chosen files

  const pickedHtml = (file, index) => `<li><span title="${esc(file.name)}">${esc(file.name)}</span>
      <span class="mute af-size">${sizeText(file.size)}</span>
      <button type="button" class="af-x" data-unpick="${index}"
        aria-label="Remove ${esc(file.name)}" title="Remove">×</button></li>`;

  function setPicked(files) {
    picked = files;
    if (files.length) state.isFinished = false;
    byId('afPicked').innerHTML = files.map(pickedHtml).join('');
    for (const button of byId('afPicked').querySelectorAll('[data-unpick]')) {
      button.onclick = () => {
        if (!state.isBusy) setPicked(picked.filter((file, index) => index !== +button.dataset.unpick));
      };
    }
    byId('afDrop').classList.toggle('af-has', files.length > 0);
    if (!isCategoryChosen) {
      const names = files.map(file => file.name);
      byId('afCategory').value = AttachmentCategory.suggest(names, manager.categories);
    }
    update();
  }

  // ---- Uploading

  function problemOf(files, targets, maxBytes) {
    if (!targets.length || targets.length > MAX_TARGETS) return `Select between 1 and ${MAX_TARGETS} entries.`;
    if (files.some(file => !file.size || file.size > maxBytes)) {
      return `Files must be nonempty and at most ${sizeText(maxBytes)} each.`;
    }
    return '';
  }
  // A file with the name of a current one on a chosen flight/log replaces it there; the old file stays as an earlier
  // version. Only the files of this page are known here.
  function confirmReplacing(files, storedFiles, targets) {
    const chosen = new Set(targets.map(AttachmentTargets.key));
    const isCurrentThere = file => file.links.some(link => !link.superseded && chosen.has(AttachmentTargets.key(link)));
    const current = storedFiles.filter(isCurrentThere);
    const sameName = file => current.filter(old => old.filename.toLowerCase() === file.name.toLowerCase());
    const replaced = files.flatMap(sameName)
      .map(old => `${old.filename} uploaded on ${Times.date(old.uploaded_at)}`);
    if (!replaced.length) return true;
    return confirm(`This replaces:\n${replaced.join('\n')}\n\nThe old file stays available under` +
      ' "Show earlier versions". Identical files are linked, not stored again.');
  }
  function setBusy(isBusy) {
    state.isBusy = isBusy;
    byId('afSelection').disabled = isBusy;
    byId('afProgress').hidden = !isBusy;
    byId('afUploadClose').disabled = isBusy;
    update();
  }

  // Sends the files; gives those not sent and what to say about it
  async function sendAll(files, targets) {
    const status = byId('afStatus'), progress = byId('afProgress');
    const left = [...files];
    let savedCount = 0, linkedCount = 0;
    try {
      for (const file of files) {
        if (state.isCancelled) throw AttachmentSending.cancelledError();
        progress.value = 0;
        status.textContent = `Uploading ${file.name}...`;
        const metadata = {category: byId('afCategory').value, description: byId('afDescription').value};
        const answer = await AttachmentSending.send(file, targets, metadata, {progress, status});
        if (answer.duplicate) linkedCount++;
        else savedCount++;
        left.shift();
      }
    } catch (error) {
      const reason = error.cancelled ? AttachmentSending.cancelledText(left.length) : error.message;
      return {left, text: `${savedCount + linkedCount} file(s) saved. ${reason}`};
    }
    return {left, text: AttachmentSending.savedText(savedCount, linkedCount)};
  }

  async function uploadAll() {
    const usedManager = manager, files = picked, targets = AttachmentUploadTargets.chosen();
    const status = byId('afStatus');
    const problem = problemOf(files, targets, usedManager.data.max_bytes);
    if (problem) {
      status.textContent = problem;
      return;
    }
    if (!confirmReplacing(files, usedManager.data.files, targets)) return;
    state.isCancelled = false;
    setBusy(true);
    const {left, text} = await sendAll(files, targets);
    if (!left.length) byId('afFiles').value = '';
    status.textContent = text;
    state.isFinished = true;
    setBusy(false);
    setPicked(left);
    try {
      await usedManager.reload();
    } catch (error) {
      status.textContent += ` Unable to refresh: ${error.message}`;
    }
  }

  return {open, prepare, update};
})();
