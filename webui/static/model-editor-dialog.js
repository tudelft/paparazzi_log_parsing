// The 3D model dialog itself: its HTML and styles, and the line for errors.
// From model-editor-values.js: ModelEditorValues.
window.ModelEditorDialog = (() => {
  const $ = id => document.getElementById(id);
  const {AXES, axisLabel} = ModelEditorValues;

  const STYLES = `<style>
  #meDialog { width:min(1180px, calc(100% - 24px)); max-height:92vh; }
  #meDialog [hidden] { display:none !important; }
  #meDialog .me-grid { display:grid; grid-template-columns:minmax(0, 1.45fr) minmax(330px, 1fr); gap:14px; }
  @media (max-width: 820px) { #meDialog .me-grid { grid-template-columns:minmax(0, 1fr); } }

  #meDialog .me-view { position:relative; height:min(62vh, 560px); min-height:300px; border:1px solid var(--line);
    border-radius:8px; overflow:hidden; background:var(--bg); }
  #meDialog .me-view canvas { display:block; width:100%; height:100%; }
  #meDialog .me-view.picking canvas { cursor:crosshair; }
  #meDialog .me-view.drop { outline:2px dashed var(--acc); outline-offset:-6px; }
  #meDialog .me-hint { position:absolute; left:8px; bottom:8px; font-size:12px; color:var(--mute);
    background:var(--card); border:1px solid var(--line); border-radius:6px; padding:2px 8px; pointer-events:none; }
  #meDialog .me-empty { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center;
    justify-content:center; gap:10px; color:var(--mute); text-align:center; padding:20px; }

  #meDialog .me-test { display:flex; gap:8px; align-items:center; margin-top:8px; font-size:13px; }
  #meDialog .me-test input[type=range] { flex:1; min-width:0; }
  #meDialog .me-test select { max-width:230px; }

  #meDialog .me-side { display:flex; flex-direction:column; gap:10px; min-width:0; max-height:min(62vh, 560px);
    min-height:300px; }
  #meDialog .me-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; font-size:13px; }
  #meDialog .me-file { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    font-weight:600; }
  #meDialog .me-head { display:flex; align-items:center; gap:8px; margin-top:4px; }
  #meDialog .me-head h3 { font-size:14px; margin:0; flex:1; }
  #meDialog .me-parts { flex:1; overflow:auto; display:flex; flex-direction:column; gap:8px; padding-right:2px; }
  #meDialog .me-none { color:var(--mute); font-size:13px; }

  #meDialog .me-part { border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:grid; gap:6px;
    font-size:12px; color:var(--mute); }
  #meDialog .me-part.on { border-color:var(--acc); box-shadow:0 0 0 1px var(--acc) inset; }
  #meDialog .me-part .me-title { display:flex; align-items:center; gap:6px; color:var(--txt); font-size:13px; }
  #meDialog .me-part .me-title b { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #meDialog .me-part .me-line { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  #meDialog .me-part input, #meDialog .me-part select { font-size:12px; padding:2px 6px; min-width:0; }
  #meDialog .me-part input.n { width:64px; }
  #meDialog .me-part input.act { width:150px; }
  #meDialog .me-part input.curve { flex:1; min-width:160px; }
  #meDialog .me-part select.on { max-width:200px; }
  #meDialog .me-part input[type=range] { flex:1; min-width:80px; padding:0; }
  #meDialog .me-part button { font-size:12px; padding:1px 8px; }

  #meDialog .menu-wrap { position:relative; }
  #meDialog .menu-pop { right:0; left:auto; max-height:260px; overflow:auto; }
  #meDialog .dialog-error:empty { display:none; }
  #meDialog .dialog-error { color:var(--err); font-size:12px; margin:0; }
</style>`;

  const VIEW_HINT = 'Drag to rotate · right-drag to pan · scroll to zoom · the red arrow is the nose';
  const EMPTY_TEXT = 'Drop a .glb, .stl or .obj file here (at most 10 MB), with its description and part files if you '
    + 'have them';
  const LOAD_HELP = 'A description file (JSON) of the axes and moving parts; select its part files with it';
  const SAVE_HELP = 'The axes and moving parts as a description file (JSON)';
  const AXES_HELP = 'Most CAD files: nose +X, up +Z; glTF (GLB): nose +Z, up +Y';

  const axisOptions = AXES.map(axis => `<option value="${axis}">${axisLabel(axis)}</option>`).join('');

  const PREVIEW_HTML = `<div>
      <div class="me-view" id="meView">
        <div class="me-empty" id="meEmpty">
          <span>${EMPTY_TEXT}</span>
          <button type="button" class="primary" id="meUploadEmpty">Upload model…</button>
        </div>
        <span class="me-hint" id="meHint">${VIEW_HINT}</span>
      </div>
      <div class="me-test" id="meTest" hidden>
        <label for="meFlight">Test with</label>
        <select id="meFlight"></select>
        <button type="button" class="sec" id="mePlay" disabled aria-label="Play"
          title="Play the flight's actuators">▶</button>
        <input type="range" id="meScrub" min="0" max="0" value="0" disabled aria-label="Time in the flight">
        <span class="mute" id="meTime"></span>
      </div>
    </div>`;

  const FILE_HTML = `<div class="me-row">
      <span class="me-file" id="meFile"></span>
      <button type="button" class="sec" id="meUpload" title="A .glb, .stl or .obj file, at most 10 MB">Upload…</button>
      <button type="button" class="sec" id="meRemove"
        title="Remove the model and its parts (on Save)">Remove</button>
      <span class="menu-wrap">
        <button type="button" class="sec" id="meMore" aria-haspopup="menu" aria-expanded="false" aria-label="More"
          title="More">⋯</button>
        <div class="menu-pop" id="meMoreMenu" role="menu" hidden>
          <button type="button" class="ext-item" role="menuitem" id="meLoadDesc"
            title="${LOAD_HELP}">Load description…</button>
          <button type="button" class="ext-item" role="menuitem" id="meSaveDesc"
            title="${SAVE_HELP}">Download description</button>
        </div>
      </span>
    </div>`;

  const AXES_HTML = `<div class="me-row" id="meAxes">
      Nose <select id="meNose" aria-label="Axis of the file the nose points along">${axisOptions}</select>
      Up <select id="meUp" aria-label="Axis of the file pointing up">${axisOptions}</select>
      <span class="mute" title="${AXES_HELP}">ⓘ</span>
    </div>`;

  const PARTS_HTML = `<div class="me-head">
      <h3>Moving parts</h3>
      <span class="menu-wrap">
        <button type="button" class="sec" id="meAdd" aria-haspopup="menu" aria-expanded="false">Add part ▾</button>
        <div class="menu-pop" id="meAddMenu" role="menu" hidden></div>
      </span>
    </div>
    <div class="me-parts" id="meParts"></div>`;

  const DIALOG_HTML = `<dialog class="entry-dialog" id="meDialog" aria-labelledby="meTitle">
    <div class="dialog-header">
      <h2 id="meTitle"></h2>
      <button type="button" id="meClose">Close</button>
    </div>
    <div class="me-grid">
      ${PREVIEW_HTML}
      <div class="me-side">${FILE_HTML}${AXES_HTML}${PARTS_HTML}</div>
    </div>
    <p class="dialog-error" id="meError" role="alert"></p>
    <div class="row" style="margin-top:12px">
      <button type="button" class="primary" id="meSave">Save</button>
      <button type="button" class="sec" id="meCancel">Cancel</button>
    </div>
    <input type="file" id="meFileInput" accept=".glb,.stl,.obj,.json" multiple hidden>
    <input type="file" id="mePartInput" accept=".glb,.stl,.obj" hidden>
    <input type="file" id="meDescInput" accept=".json,.glb,.stl,.obj" multiple hidden>
  </dialog>`;

  function build() {
    document.head.insertAdjacentHTML('beforeend', STYLES);
    document.body.insertAdjacentHTML('beforeend', DIALOG_HTML);
  }

  // An empty text takes the error away
  function showError(text) {
    $('meError').textContent = text;
  }

  return {VIEW_HINT, build, showError};
})();
