// The Upload dialog itself: its HTML, opening and closing, and the ways to give it files.
// From upload-files.js, upload-recent.js, upload-sending.js, upload-status.js: UploadFiles, UploadRecent,
// UploadSending, UploadStatus. From the theme: tagInput(), HeaderActions.
window.UploadDialog = (() => {
  const TAGS_HELP = 'The flights of the logs you upload next get these tags (#368); a new name makes a new tag';
  const ZONE_HTML = `<div class="upload-zone" id="uploadZone">
      <strong>Drop log files, zips or folders here</strong>
      Paparazzi .data + .log, PX4 .ulg, ArduPilot .bin / .log, MAVLink .tlog, Betaflight/INDIFlight .bfl / .bbl.
      Photos, videos and documents are matched to your flights by when they were made.
      <div class="upload-buttons">
        <button type="button" class="primary" id="uploadPickFiles">Select files</button>
        <button type="button" id="uploadPickDir">Select folder</button>
      </div>
      <input id="uploadFiles" type="file" multiple hidden>
      <input id="uploadDir" type="file" webkitdirectory hidden>
    </div>`;
  const HELP_HTML = `<details><summary>Help</summary>
      <p>Paparazzi .data and .log files must come as a pair with the same name; the other formats are uploaded on
      their own. Zips and folders may mix all of those. If a folder is named after one fleet aircraft, logs in its
      dated subfolders attach to it. Files are accepted quickly; fingerprinting, duplicates and parsing run in the
      background, so you can close this dialog once the files are sent. For hundreds of logs, drop a zip or a folder:
      picking thousands of files one by one can freeze the browser.</p>
      <p>The project is set from the aircraft (then the uploader, GCS operator or PIC). All logs you can see are
      listed under Directory ▾ → Logs.</p>
    </details>`;
  const DIALOG_HTML = `<div class="upload-dialog" role="dialog" aria-modal="true" aria-labelledby="uploadTitle">
      <div class="dialog-header">
        <h2 id="uploadTitle">Upload</h2>
        <button type="button" id="uploadClose">Close</button>
      </div>
      <div class="upload-tags" title="${TAGS_HELP}">
        <span>Tags <span class="mute">(optional, for the logs you upload next)</span></span>
        <div id="uploadTags"></div>
      </div>
      ${ZONE_HTML}
      ${HELP_HTML}
      <div id="uploadBatch" hidden></div>
      <div id="uploadNotes"></div>
      <div class="upload-recent">
        <h3>Your recent uploads</h3>
        <div id="uploadRecent" class="mute">Loading…</div>
      </div>
    </div>`;
  const CLOSE_WARNING = 'Logs are still being sent. Close anyway? The upload stops if you leave the page.';

  let backdrop = null;  // with the dialog in it; made when it is first opened
  let tagField = null;
  const $ = id => document.getElementById(id);

  const isOpen = () => !!backdrop && !backdrop.hidden;
  const tags = () => tagField ? tagField.values : [];

  // Gives false when the user keeps it open
  function close() {
    if (UploadSending.isSending() && !confirm(CLOSE_WARNING)) return false;
    backdrop.hidden = true;
    UploadRecent.stop();
    return true;
  }

  // ---- Ways to give it files; onItems gets the {file, path} list of upload-files.js

  function bindInput(input, pathOf, onItems) {
    input.onchange = async () => {
      if (!input.files.length) return;
      const items = await UploadFiles.fromInput(input.files, pathOf);
      input.value = '';  // so the same files can be chosen again
      await onItems(items);
    };
  }

  async function pickFolder(onItems) {
    if (!window.showDirectoryPicker) {
      $('uploadDir').click();
      return;
    }
    try {
      const folder = await window.showDirectoryPicker();
      await onItems(await UploadFiles.fromFolder(folder));
    } catch (error) {
      if (error.name !== 'AbortError') UploadStatus.noteError('error', error.message || error);
    }
  }

  // The whole dialog and its backdrop take drops
  function bindDrop(onItems) {
    const markZone = isOver => event => {
      event.preventDefault();
      $('uploadZone').classList.toggle('over', isOver);
    };
    for (const type of ['dragenter', 'dragover']) backdrop.addEventListener(type, markZone(true));
    for (const type of ['dragleave', 'drop']) backdrop.addEventListener(type, markZone(false));
    backdrop.addEventListener('drop', async event => {
      event.stopPropagation();  // else the page takes it too (theme-header-actions.js)
      onItems(await UploadFiles.fromDrop(HeaderActions.takeDrop(event)));
    });
  }

  function build(onItems) {
    backdrop = document.createElement('div');
    backdrop.className = 'upload-back';
    backdrop.hidden = true;
    backdrop.innerHTML = DIALOG_HTML;
    document.body.appendChild(backdrop);
    if (window.tagInput) tagField = window.tagInput($('uploadTags'), {placeholder: 'e.g. sim-study-3'});

    $('uploadClose').onclick = close;
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && isOpen()) close();
    });
    $('uploadPickFiles').onclick = () => $('uploadFiles').click();
    $('uploadPickDir').onclick = () => pickFolder(onItems);
    bindInput($('uploadFiles'), file => file.name, onItems);
    bindInput($('uploadDir'), file => file.webkitRelativePath || file.name, onItems);
    bindDrop(onItems);
  }

  function open(onItems) {
    if (!backdrop) build(onItems);
    backdrop.hidden = false;
    UploadRecent.show();
  }

  return {close, isOpen, open, tags};
})();
