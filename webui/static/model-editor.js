// The 3D model of an aircraft (Edit aircraft → Edit model…): upload the model file (GLB, STL or OBJ), set its nose
// and up axes, and its moving parts: named objects of the file or extra part files (in the file's coordinates), each
// moved by an actuator. Tilt: the angle follows the actuator through min, neutral and max (the airframe's servo limits
// as a start); spin: rotors turn faster with the command. A large preview (rotate, pan, zoom) shows the result; the
// sliders of a part and a flight of the aircraft (Test with) move the parts. A part can move with another (an aileron on
// a tilting wing) and tilt along a curve of points. ⋯ loads or downloads all of it as a description file (JSON), which
// can also be dropped with the model and its part files. Everything is saved at once on Save.
//   ModelEditor.open(drone, {saved(model)})   drone: {id, name, model} from /api/drones; saved(null) after Remove
window.ModelEditor = (() => {
  const BASE = 'https://unpkg.com/three@0.147.0/';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const AXES = ['+x', '-x', '+y', '-y', '+z', '-z'];
  const axisLabel = a => a.replace('local', 'part ').replace('-', '−').toUpperCase().replace('PART ', 'part ');
  const num = v => v === '' || v == null || !Number.isFinite(+v) ? null : +v;
  const fmt = v => v == null ? '' : String(+(+v).toPrecision(6));
  document.head.insertAdjacentHTML('beforeend', `<style>
  #meDialog { width:min(1180px, calc(100% - 24px)); max-height:92vh; }
  #meDialog [hidden] { display:none !important; }
  #meDialog .me-grid { display:grid; grid-template-columns:minmax(0, 1.45fr) minmax(330px, 1fr); gap:14px; }
  @media (max-width: 820px) { #meDialog .me-grid { grid-template-columns:minmax(0, 1fr); } }
  #meDialog .me-view { position:relative; height:min(62vh, 560px); min-height:300px; border:1px solid var(--line); border-radius:8px; overflow:hidden; background:var(--bg); }
  #meDialog .me-view canvas { display:block; width:100%; height:100%; }
  #meDialog .me-view.picking canvas { cursor:crosshair; }
  #meDialog .me-hint { position:absolute; left:8px; bottom:8px; font-size:12px; color:var(--mute); background:var(--card); border:1px solid var(--line); border-radius:6px; padding:2px 8px; pointer-events:none; }
  #meDialog .me-empty { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; color:var(--mute); text-align:center; padding:20px; }
  #meDialog .me-view.drop { outline:2px dashed var(--acc); outline-offset:-6px; }
  #meDialog .me-test { display:flex; gap:8px; align-items:center; margin-top:8px; font-size:13px; }
  #meDialog .me-test input[type=range] { flex:1; min-width:0; }
  #meDialog .me-test select { max-width:230px; }
  #meDialog .me-side { display:flex; flex-direction:column; gap:10px; min-width:0; max-height:min(62vh, 560px); min-height:300px; }
  #meDialog .me-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; font-size:13px; }
  #meDialog .me-file { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
  #meDialog .me-head { display:flex; align-items:center; gap:8px; margin-top:4px; }
  #meDialog .me-head h3 { font-size:14px; margin:0; flex:1; }
  #meDialog .me-parts { flex:1; overflow:auto; display:flex; flex-direction:column; gap:8px; padding-right:2px; }
  #meDialog .me-part { border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:grid; gap:6px; font-size:12px; color:var(--mute); }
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
  #meDialog .me-none { color:var(--mute); font-size:13px; }
  #meDialog .menu-wrap { position:relative; }
  #meDialog .menu-pop { right:0; left:auto; max-height:260px; overflow:auto; }
  #meDialog .dialog-error:empty { display:none; }
  #meDialog .dialog-error { color:var(--err); font-size:12px; margin:0; }
</style>`);

  let st = null;  // the open editor: drone, file, parts, three.js view
  function mount() {
    if ($('meDialog')) return;
    document.body.insertAdjacentHTML('beforeend', `
  <dialog class="entry-dialog" id="meDialog" aria-labelledby="meTitle">
    <div class="dialog-header"><h2 id="meTitle"></h2><button type="button" id="meClose">Close</button></div>
    <div class="me-grid">
      <div>
        <div class="me-view" id="meView">
          <div class="me-empty" id="meEmpty"><span>Drop a .glb, .stl or .obj file here (at most 10 MB), with its description and part files if you have them</span><button type="button" class="primary" id="meUploadEmpty">Upload model…</button></div>
          <span class="me-hint" id="meHint">Drag to rotate · right-drag to pan · scroll to zoom · the red arrow is the nose</span>
        </div>
        <div class="me-test" id="meTest" hidden>
          <label for="meFlight">Test with</label><select id="meFlight"><option value="">a flight…</option></select>
          <button type="button" class="sec" id="mePlay" disabled aria-label="Play" title="Play the flight's actuators">▶</button>
          <input type="range" id="meScrub" min="0" max="0" value="0" disabled aria-label="Time in the flight">
          <span class="mute" id="meTime"></span>
        </div>
      </div>
      <div class="me-side">
        <div class="me-row"><span class="me-file" id="meFile"></span>
          <button type="button" class="sec" id="meUpload" title="A .glb, .stl or .obj file, at most 10 MB">Upload…</button>
          <button type="button" class="sec" id="meRemove" title="Remove the model and its parts (on Save)">Remove</button>
          <span class="menu-wrap"><button type="button" class="sec" id="meMore" aria-haspopup="menu" aria-expanded="false" aria-label="More" title="More">⋯</button>
            <div class="menu-pop" id="meMoreMenu" role="menu" hidden>
              <button type="button" class="ext-item" role="menuitem" id="meLoadDesc" title="A description file (JSON) of the axes and moving parts; select its part files with it">Load description…</button>
              <button type="button" class="ext-item" role="menuitem" id="meSaveDesc" title="The axes and moving parts as a description file (JSON)">Download description</button></div></span></div>
        <div class="me-row" id="meAxes">Nose <select id="meNose" aria-label="Axis of the file the nose points along"></select>
          Up <select id="meUp" aria-label="Axis of the file pointing up"></select>
          <span class="mute" title="Most CAD files: nose +X, up +Z; glTF (GLB): nose +Z, up +Y">ⓘ</span></div>
        <div class="me-head"><h3>Moving parts</h3>
          <span class="menu-wrap"><button type="button" class="sec" id="meAdd" aria-haspopup="menu" aria-expanded="false">Add part ▾</button>
            <div class="menu-pop" id="meAddMenu" role="menu" hidden></div></span></div>
        <div class="me-parts" id="meParts"></div>
      </div>
    </div>
    <p class="dialog-error" id="meError" role="alert"></p>
    <div class="row" style="margin-top:12px"><button type="button" class="primary" id="meSave">Save</button> <button type="button" class="sec" id="meCancel">Cancel</button></div>
    <input type="file" id="meFileInput" accept=".glb,.stl,.obj,.json" multiple hidden><input type="file" id="mePartInput" accept=".glb,.stl,.obj" hidden>
    <input type="file" id="meDescInput" accept=".json,.glb,.stl,.obj" multiple hidden>
  </dialog>`);
    $('meNose').innerHTML = $('meUp').innerHTML = AXES.map(a => `<option value="${a}">${axisLabel(a)}</option>`).join('');
    $('meClose').onclick = $('meCancel').onclick = () => $('meDialog').close();
    $('meDialog').addEventListener('keydown', e => { if (e.key === 'Escape' && !e.target.closest('.menu-pop')) { e.preventDefault(); $('meDialog').close(); } });
    $('meDialog').addEventListener('close', () => { stopView(); st = null; });
    $('meUpload').onclick = $('meUploadEmpty').onclick = () => $('meFileInput').click();
    $('meFileInput').onchange = () => { const f = [...$('meFileInput').files]; $('meFileInput').value = ''; if (f.length) dropped(f); };
    $('meDescInput').onchange = () => { const f = [...$('meDescInput').files]; $('meDescInput').value = ''; if (f.length) dropped(f, true); };
    $('meLoadDesc').onclick = () => { $('meMoreMenu').hidden = true; $('meDescInput').click(); };
    $('meSaveDesc').onclick = () => { $('meMoreMenu').hidden = true; downloadDescription(); };
    $('meMore').onclick = e => {
      e.stopPropagation();
      const open = $('meMoreMenu').hidden;
      $('meMoreMenu').hidden = !open; $('meAddMenu').hidden = true;
      $('meMore').setAttribute('aria-expanded', String(open));
    };
    $('mePartInput').onchange = () => { const f = $('mePartInput').files[0]; $('mePartInput').value = ''; if (f) addPartFile(f); };
    $('meRemove').onclick = () => { st.removed = true; st.file = null; st.template = null; st.parts = []; render(); rebuild(); };
    $('meNose').onchange = $('meUp').onchange = () => {
      if ($('meNose').value.at(-1) === $('meUp').value.at(-1)) { $('meError').textContent = 'Choose different axes for the nose and up.'; return; }
      $('meError').textContent = '';
      st.axes = `${$('meNose').value},${$('meUp').value}`;
      rebuild();
    };
    $('meAdd').onclick = e => {
      e.stopPropagation();
      const open = $('meAddMenu').hidden;
      $('meAddMenu').hidden = !open;
      $('meAdd').setAttribute('aria-expanded', String(open));
    };
    $('meDialog').addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) $('meAddMenu').hidden = $('meMoreMenu').hidden = true; });
    $('meAddMenu').onclick = e => {
      const b = e.target.closest('[data-node], [data-file]');
      if (!b) return;
      $('meAddMenu').hidden = true;
      if (b.dataset.file != null) $('mePartInput').click();
      else addPart({node: b.dataset.node});
    };
    const view = $('meView');
    view.addEventListener('dragover', e => { e.preventDefault(); view.classList.add('drop'); });
    view.addEventListener('dragleave', () => view.classList.remove('drop'));
    view.addEventListener('drop', e => { e.preventDefault(); view.classList.remove('drop'); const f = [...e.dataTransfer.files]; if (f.length) dropped(f); });
    $('meParts').addEventListener('input', partInput);
    $('meParts').addEventListener('change', partInput);
    $('meParts').addEventListener('click', partClick);
    $('meParts').addEventListener('focusin', e => focusPart(e.target.closest('.me-part')));
    $('meParts').addEventListener('pointerover', e => { const c = e.target.closest('.me-part'); if (c) highlight(+c.dataset.i); });
    $('meParts').addEventListener('pointerleave', () => highlight(st?.focus ?? null));
    $('meFlight').onchange = loadFlight;
    $('mePlay').onclick = () => { st.playing = !st.playing; $('mePlay').textContent = st.playing ? '❚❚' : '▶'; st.playStart = null; };
    $('meScrub').oninput = () => { st.playing = false; $('mePlay').textContent = '▶'; st.test = {}; showFlightTime(); };
    $('meSave').onclick = save;
  }

  // ---- model file and parts ----
  async function readFile(f) {
    const format = Model3d.formatOf(f.name);
    if (!format) throw new Error(`${f.name}: choose a .glb, .stl or .obj file.`);
    if (f.size > 10 << 20) throw new Error(`${f.name} is larger than 10 MB.`);
    return {format, template: await Model3d.parse(await f.arrayBuffer(), format)};
  }
  async function setMain(f) {
    try {
      const {format, template} = await readFile(f);
      Object.assign(st, {file: f, format, template, removed: false, name: f.name, axes: Model3d.defaultAxes(format)});
      const names = new Set(Model3d.names(template));
      const keep = st.parts.map(p => !p.node || names.has(p.node)), at = keep.map((k, i) => keep.slice(0, i).filter(Boolean).length);
      st.parts = st.parts.filter((p, i) => keep[i]).map(p => ({...p, on: p.on != null && keep[p.on] ? at[p.on] : null}));  // objects of the old file that are gone
      $('meError').textContent = '';
    } catch (error) { $('meError').textContent = error.message || `${f.name} could not be read as a 3D model.`; return false; }
    render(); rebuild(true);
    return true;
  }
  async function addPartFile(f) {
    try {
      const {format, template} = await readFile(f);
      const key = 'k' + (++st.keys);
      st.local.set(key, template);
      addPart({key, upload: f, file_name: f.name, format});
    } catch (error) { $('meError').textContent = error.message || `${f.name} could not be read as a 3D model.`; }
  }
  const partName = p => p.node || p.file_name || 'part file';
  // A new part: its actuator guessed from its name and the airframe's servos, spin for a rotor (around up), else tilt
  // (around the wing's axis), with the servo limits (else the tested flight's range, else 0–1) and ±25°.
  function addPart(p) {
    const name = partName(p).toLowerCase().replace(/\.(glb|stl|obj)$/, '');
    const guess = st.servos.find(s => s.name.toLowerCase() === name)
      || st.servos.find(s => name.includes(s.name.toLowerCase()) || s.name.toLowerCase().includes(name));
    const spin = /prop|rotor|blade/.test(name);
    const [nose, up] = st.axes.split(',');
    const right = {xy: 'z', yx: 'z', xz: 'y', zx: 'y', yz: 'x', zy: 'x'}[nose[1] + up[1]];
    const part = {...p, actuator: guess?.name || '', motion: spin ? 'spin' : 'tilt', axis: spin ? up : '+' + right, pivot: null,
      min: null, neutral: null, max: null, angle_min: -25, angle_max: 25, curve: null, on: null};
    fillLimits(part);
    st.parts.push(part);
    st.focus = st.parts.length - 1;
    render(); rebuild();
  }
  function fillLimits(part) {
    const servo = st.servos.find(s => s.name === part.actuator), seen = st.ranges[part.actuator];
    const from = servo && servo.min != null && servo.max != null ? servo : seen || {min: 0, max: 1};
    part.min = from.min; part.max = from.max;
    part.neutral = from.neutral ?? (part.motion === 'spin' ? null : (from.min + from.max) / 2);
  }

  // ---- the side panel ----
  function render() {
    const has = !!st.template;
    $('meEmpty').hidden = has;
    $('meHint').hidden = !has;
    $('meFile').textContent = has ? st.name : 'No model';
    $('meFile').title = has ? st.name : '';
    $('meRemove').hidden = !has;
    $('meSaveDesc').hidden = !has;
    $('meAxes').hidden = !has;
    $('meAdd').disabled = !has;
    $('meTest').hidden = !has || !st.flights.length;
    if (has) { const [n, u] = st.axes.split(','); $('meNose').value = n; $('meUp').value = u; }
    const names = has ? Model3d.names(st.template) : [];
    $('meAddMenu').innerHTML = names.map(n => `<button type="button" class="ext-item" role="menuitem" data-node="${esc(n)}">${esc(n)}</button>`).join('')
      + `<button type="button" class="ext-item" role="menuitem" data-file title="A separate .glb, .stl or .obj file in the same coordinates as the model">Part file…</button>`;
    $('meParts').innerHTML = !has ? '' : st.parts.map(card).join('')
      || `<p class="me-none">No moving parts. Add a named object of the file${names.length ? '' : ' (this file has none: STL files have no parts)'}, or a part file, and choose the actuator that moves it.</p>`;
    $('meParts').insertAdjacentHTML('beforeend', `<datalist id="meActuators">${actuatorNames().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`);
    focusPart(null, st.focus);
  }
  function actuatorNames() {
    return [...new Set([...st.servos.map(s => s.name), ...Object.keys(st.ranges)])];
  }
  // The parts this part can move with: not itself, nor one that (through others) moves with it.
  function hosts(i) {
    const out = [];
    st.parts.forEach((q, j) => {
      let k = j, n = 0;
      while (k != null && k !== i && n++ < st.parts.length) k = st.parts[k].on;
      if (k !== i) out.push(j);
    });
    return out;
  }
  const curveText = c => (c || []).map(([v, a]) => `${fmt(v)}:${fmt(a)}`).join(', ');
  // "value:angle, …" as [[value, angle], …] by value; null when not 2 or more points, each value once.
  function parseCurve(text) {
    const points = text.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).map(x => x.split(':').map(num));
    if (points.length < 2 || points.some(pt => pt.length !== 2 || pt.includes(null))) return null;
    points.sort((a, b) => a[0] - b[0]);
    return points.some((pt, k) => k && pt[0] === points[k - 1][0]) ? null : points;
  }
  function card(p, i) {
    const spin = p.motion === 'spin', curve = !spin && p.curve != null;
    const lo = curve && p.curve.length ? p.curve[0][0] : Math.min(p.min ?? 0, p.max ?? 1);
    const hi = curve && p.curve.length ? p.curve.at(-1)[0] : Math.max(p.min ?? 0, p.max ?? 1);
    const axes = [...AXES, ...(p.node ? AXES.map(a => 'local' + a) : [])];
    const v = st.test[i] ?? (spin ? lo : p.neutral ?? (lo + hi) / 2);
    const on = st.parts.length > 1 ? `<div class="me-line">Moves with <select class="on" data-k="on" title="The part it is attached to: it moves along with it (an aileron on a tilting wing)">
        <option value="">— the aircraft —</option>${hosts(i).map(j => `<option value="${j}"${p.on === j ? ' selected' : ''}>${esc(partName(st.parts[j]))}${st.parts.filter(q => partName(q) === partName(st.parts[j])).length > 1 ? ` (${j + 1})` : ''}</option>`).join('')}</select></div>` : '';
    return `<div class="me-part${st.focus === i ? ' on' : ''}" data-i="${i}">
      <div class="me-title"><b title="${esc(partName(p))}">${esc(partName(p))}</b><span>${p.node ? 'object' : 'file'}</span>
        <button type="button" class="sec" data-remove title="Remove this part" aria-label="Remove ${esc(partName(p))}">×</button></div>
      <div class="me-line">Actuator <input class="act" data-k="actuator" list="meActuators" value="${esc(p.actuator)}" placeholder="name in the log" title="The actuator (servo name in the log) that moves it">
        <select data-k="motion" aria-label="Motion"><option value="tilt"${spin ? '' : ' selected'}>Tilt</option><option value="spin"${spin ? ' selected' : ''}>Spin</option></select>
        ${spin ? '' : `<select data-k="shape" aria-label="Angle by value" title="Linear: through the lowest, neutral and highest value; Curve: straight between points of value and angle"><option value="linear">Linear</option><option value="curve"${curve ? ' selected' : ''}>Curve</option></select>`}</div>
      ${on}
      <div class="me-line">Axis <select data-k="axis" title="The axis it turns around: of the file, or the part's own (as set in the file)">${axes.map(a => `<option value="${a}"${a === p.axis ? ' selected' : ''}>${axisLabel(a)}</option>`).join('')}</select>
        Pivot ${[0, 1, 2].map(k => `<input class="n" data-pivot="${k}" value="${fmt(p.pivot?.[k])}" placeholder="${'xyz'[k]}" aria-label="Pivot ${'xyz'[k]}" title="The point it turns around, in the file's coordinates; empty: ${p.node ? "the object's origin" : 'the middle of the part'}">`).join('')}
        <button type="button" class="sec" data-pick title="Click on the model to set the pivot" aria-label="Pick the pivot on the model">⌖</button></div>
      ${curve ? `<div class="me-line">Curve <input class="curve" data-k="curve" value="${esc(p.curveText ?? curveText(p.curve))}" placeholder="value:angle, value:angle, …" aria-label="Curve: value and angle points" title="Points of actuator value and angle (degrees), e.g. 1000:-30, 1500:0, 2000:45; straight between them, the end angles beyond"></div>` : `<div class="me-line">Value <input class="n" data-k="min" value="${fmt(p.min)}" aria-label="Lowest value" title="Lowest actuator value${spin ? ' (stopped)' : ''}">
        ${spin ? '' : `<input class="n" data-k="neutral" value="${fmt(p.neutral)}" aria-label="Neutral value" title="Value at rest (0°)">`}
        <input class="n" data-k="max" value="${fmt(p.max)}" aria-label="Highest value" title="Highest actuator value${spin ? ' (full speed)' : ''}">
        <span>${spin ? 'stopped … full speed' : 'lowest · neutral · highest'}</span></div>
      ${spin ? '' : `<div class="me-line">Angle <input class="n" data-k="angle_min" value="${fmt(p.angle_min)}" aria-label="Angle at the lowest value" title="Angle at the lowest value (degrees; the sign sets the direction)">° at lowest · 0° at neutral ·
        <input class="n" data-k="angle_max" value="${fmt(p.angle_max)}" aria-label="Angle at the highest value" title="Angle at the highest value (degrees)">° at highest</div>`}`}
      <div class="me-line">Test <input type="range" data-test min="${lo}" max="${hi}" step="${(hi - lo) / 200 || .01}" value="${v}" aria-label="Test value"><span class="mono">${fmt(+(+v).toFixed(3))}</span></div>
    </div>`;
  }
  function partInput(e) {
    const c = e.target.closest('.me-part');
    if (!c) return;
    const i = +c.dataset.i, p = st.parts[i], t = e.target;
    if (t.dataset.test != null) { st.test[i] = +t.value; t.nextElementSibling.textContent = fmt(+(+t.value).toFixed(3)); return; }
    if (t.dataset.pivot != null) {
      const v = [0, 1, 2].map(k => num(c.querySelector(`[data-pivot="${k}"]`).value));
      p.pivot = v.every(x => x != null) ? v : null;
    } else if (t.dataset.k === 'actuator') {
      p.actuator = t.value.trim();
      if (e.type === 'change' && (st.servos.some(s => s.name === p.actuator) || st.ranges[p.actuator])) { fillLimits(p); delete st.test[i]; render(); }
    } else if (t.dataset.k === 'on') {
      p.on = t.value === '' ? null : +t.value;
    } else if (t.dataset.k === 'shape') {
      p.curve = t.value === 'curve' ? [[p.min ?? 0, p.angle_min ?? 0], ...(p.neutral != null && p.neutral !== p.min && p.neutral !== p.max ? [[p.neutral, 0]] : []),
        [p.max ?? 1, p.angle_max ?? 0]].sort((a, b) => a[0] - b[0]) : null;
      delete p.curveText; delete st.test[i]; render();
    } else if (t.dataset.k === 'curve') {
      p.curveText = t.value;
      const c = parseCurve(t.value);
      t.setCustomValidity(c ? '' : 'Give 2 or more points value:angle, each value once.');
      if (c) { p.curve = c; p.min = c[0][0]; p.max = c.at(-1)[0]; }
      if (e.type === 'change' && c) { delete p.curveText; delete st.test[i]; render(); }
    } else if (t.dataset.k === 'motion' || t.dataset.k === 'axis') {
      p[t.dataset.k] = t.value;
      if (t.dataset.k === 'motion') { p.neutral = t.value === 'spin' ? null : (p.min + p.max) / 2; p.curve = null; delete st.test[i]; render(); }
    } else if (t.dataset.k) {
      p[t.dataset.k] = num(t.value);
      if (e.type === 'change') { delete st.test[i]; render(); }
    }
    if (e.type === 'change' || t.dataset.pivot != null || t.tagName === 'SELECT') rebuild();
  }
  function partClick(e) {
    const c = e.target.closest('.me-part');
    if (!c) return;
    const i = +c.dataset.i;
    if (e.target.closest('[data-remove]')) {
      st.parts.splice(i, 1);
      for (const q of st.parts) q.on = q.on === i ? null : q.on > i ? q.on - 1 : q.on;
      st.test = {}; st.focus = null; render(); rebuild();
    } else if (e.target.closest('[data-pick]')) {
      st.picking = st.picking === i ? null : i;
      $('meView').classList.toggle('picking', st.picking != null);
      $('meHint').textContent = st.picking != null ? `Click on the model where ${partName(st.parts[i])} turns` : HINT;
    }
  }
  const HINT = 'Drag to rotate · right-drag to pan · scroll to zoom · the red arrow is the nose';
  function focusPart(c, i = c ? +c.dataset.i : st?.focus) {
    if (!st) return;
    st.focus = Number.isInteger(i) && st.parts[i] ? i : null;
    for (const el of $('meParts').querySelectorAll('.me-part')) el.classList.toggle('on', +el.dataset.i === st.focus);
    highlight(st.focus);
  }

  // ---- the preview ----
  async function startView() {
    await Model3d.prepare();
    if (!THREE.OrbitControls) await new Promise((ok, fail) => document.head.append(Object.assign(document.createElement('script'),
      {src: BASE + 'examples/js/controls/OrbitControls.js', onload: ok, onerror: fail})));
    if (!st) return;
    const view = $('meView'), renderer = new THREE.WebGLRenderer({antialias: true});
    renderer.setPixelRatio(devicePixelRatio || 1);
    view.prepend(renderer.domElement);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, .01, 100);
    scene.background = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#f6f8fa');
    const light = Model3d.lights(renderer, scene);  // as in the flight's 3D view, the sun high on the right
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.ShadowMaterial({opacity: .25}));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -1.6; floor.receiveShadow = true; scene.add(floor);
    const grid = new THREE.GridHelper(6, 12, 0x8c959f, 0xd0d7de); grid.position.y = -1.6; scene.add(grid);
    scene.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1.5), .9, 0xcf222e, .28, .18));
    camera.position.set(3.4, 2.2, 3.6);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);
    const box = new THREE.Box3Helper(new THREE.Box3(), 0x1f6feb), pivot = new THREE.Mesh(new THREE.SphereGeometry(.035, 16, 12),
      new THREE.MeshBasicMaterial({color: 0xcf222e, depthTest: false}));
    const axisLine = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), .6, 0xcf222e, .12, .07);
    for (const o of [box, pivot, axisLine]) { o.visible = false; o.renderOrder = 2; scene.add(o); }
    st.view = {renderer, scene, camera, controls, box, pivot, axisLine, light, model: null};
    const resize = () => {
      const w = view.clientWidth, h = view.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    };
    st.view.resize = new ResizeObserver(resize); st.view.resize.observe(view); resize();
    renderer.domElement.addEventListener('click', pick);
    const frame = now => {
      if (!st?.view) return;
      st.view.frame = requestAnimationFrame(frame);
      controls.update();
      playFlight(now);
      const m = st.view.model;
      if (m) { Model3d.pose(m, st.flightSample?.actuators, now / 1000, st.test); markPart(); }
      renderer.render(scene, camera);
    };
    st.view.frame = requestAnimationFrame(frame);
    rebuild();
  }
  function stopView() {
    if (!st?.view) return;
    cancelAnimationFrame(st.view.frame);
    st.view.resize.disconnect();
    st.view.light.dispose();
    st.view.renderer.dispose();
    st.view.renderer.domElement.remove();
    st.view = null;
  }
  const partOf = p => p.key ? st.local.get(p.key) : Model3d.loaded(p);
  function rebuild() {
    const v = st?.view;
    if (!v) return;
    if (v.model) v.scene.remove(v.model);
    v.model = st.template ? Model3d.instance(st.template, {axes: st.axes, parts: st.parts}, 1, null, true, partOf) : null;
    if (v.model) {
      v.model.traverse(o => { o.castShadow = o.isMesh; });
      v.scene.add(v.model);
    }
    v.light.set('sun');  // also for the model's new materials
    v.light.aim(new THREE.Vector3(0, -1.6, 0), 2.2, 2);
    highlight(st.focus);
  }
  // The part under the pointer or in focus: a blue box around it, its pivot and axis in red.
  function highlight(i) {
    if (!st?.view) return;
    st.view.marked = Number.isInteger(i) ? i : null;
    markPart();
  }
  function markPart() {
    const v = st.view, m = v.model?.userData.moving.find(x => x.index === v.marked);
    v.box.visible = v.pivot.visible = v.axisLine.visible = !!m;
    if (!m) return;
    v.model.updateMatrixWorld(true);
    v.box.box.setFromObject(m.node);
    m.hinge.getWorldPosition(v.pivot.position);
    v.axisLine.position.copy(v.pivot.position);
    const parentQ = m.hinge.parent.getWorldQuaternion(new THREE.Quaternion());
    v.axisLine.setDirection(m.axis.clone().applyQuaternion(parentQ).normalize());
  }
  function pick(e) {
    if (st.picking == null || !st.view.model) return;
    const r = e.currentTarget.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), st.view.camera);
    const hit = ray.intersectObject(st.view.model, true).find(h => h.object.isMesh);
    if (!hit) return;
    const p = st.parts[st.picking], at = st.view.model.userData.root.worldToLocal(hit.point.clone());
    p.pivot = at.toArray().map(x => +x.toPrecision(6));
    st.focus = st.picking;
    st.picking = null;
    $('meView').classList.remove('picking');
    $('meHint').textContent = HINT;
    render(); rebuild();
  }

  // ---- Test with a flight: its actuators move the parts (real time with ▶) ----
  async function loadFlight() {
    st.flight = null; st.flightSample = null; st.playing = false;
    $('mePlay').textContent = '▶';
    $('mePlay').disabled = $('meScrub').disabled = true;
    $('meTime').textContent = '';
    const id = $('meFlight').value;
    if (!id) return;
    $('meTime').textContent = 'Loading…';
    const d = await fetch(`/api/flights/${id}/detail`).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!st || $('meFlight').value !== id) return;
    const path = (d?.path || []).filter(p => p.actuators && Number.isFinite(p.time_s));
    if (!path.length) { $('meTime').textContent = 'No actuators logged'; return; }
    for (const p of path) for (const [name, v] of Object.entries(p.actuators)) {
      if (!Number.isFinite(v)) continue;
      const r = st.ranges[name] ||= {min: v, max: v};
      r.min = Math.min(r.min, v); r.max = Math.max(r.max, v);
    }
    st.flight = path;
    $('meScrub').max = path.length - 1;
    const takeoff = path.findIndex(p => p.time_s >= (d.takeoff_time_s ?? -Infinity));
    $('meScrub').value = Math.max(0, takeoff);
    $('mePlay').disabled = $('meScrub').disabled = false;
    st.test = {};
    render();
    showFlightTime();
  }
  function showFlightTime() {
    const p = st.flight?.[+$('meScrub').value];
    st.flightSample = p || null;
    for (const c of $('meParts').querySelectorAll('.me-part')) {  // the test sliders show the flight's values
      const v = p?.actuators?.[st.parts[+c.dataset.i]?.actuator], range = c.querySelector('[data-test]');
      if (!Number.isFinite(v) || !range) continue;
      range.value = v;
      range.nextElementSibling.textContent = fmt(+v.toFixed(3));
    }
    $('meTime').textContent = p ? `${Math.floor(p.time_s / 60)}:${String(Math.floor(p.time_s % 60)).padStart(2, '0')}` : '';
  }
  function playFlight(now) {
    if (!st.playing || !st.flight) return;
    const i = +$('meScrub').value, p = st.flight[i];
    st.playStart ??= {now, t: p.time_s};
    const t = st.playStart.t + (now - st.playStart.now) / 1000;
    let j = i;
    while (j < st.flight.length - 1 && st.flight[j + 1].time_s <= t) j++;
    if (j === st.flight.length - 1) { st.playing = false; $('mePlay').textContent = '▶'; }
    if (j !== i) { $('meScrub').value = j; st.test = {}; showFlightTime(); }
  }

  // ---- Description file: the axes and moving parts as JSON (part files by name) ----
  const DESC_KEYS = ['actuator', 'motion', 'axis', 'pivot', 'min', 'neutral', 'max', 'angle_min', 'angle_max', 'curve', 'on'];
  function downloadDescription() {
    const desc = {model: st.name, axes: st.axes, parts: st.parts.map(p => Object.fromEntries([
      p.node ? ['node', p.node] : ['file_name', p.file_name], ...DESC_KEYS.map(k => [k, p[k] ?? null])]))};
    const a = Object.assign(document.createElement('a'), {download: `${(st.name || 'model').replace(/\.[^.]*$/, '')}.json`,
      href: URL.createObjectURL(new Blob([JSON.stringify(desc, null, 2) + '\n'], {type: 'application/json'}))});
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  // Files dropped or chosen together: a model, a description and its part files (by name). descOnly: Load description.
  async function dropped(files, descOnly = false) {
    $('meError').textContent = '';
    const json = files.find(f => /\.json$/i.test(f.name)), models = files.filter(f => Model3d.formatOf(f.name));
    let desc = null;
    if (json) {
      try { desc = JSON.parse(await json.text()); } catch { desc = null; }
      if (!Array.isArray(desc?.parts)) { $('meError').textContent = `${json.name} is not a description of a 3D model.`; return; }
    } else if (descOnly) { $('meError').textContent = 'Choose a description file (.json), with its part files.'; return; }
    const partFiles = new Set((desc?.parts || []).map(p => p.file_name).filter(Boolean));
    const main = descOnly ? null : models.find(f => !partFiles.has(f.name)) || (desc ? null : models[0]);
    if (main && !await setMain(main)) return;
    if (!desc) return;
    if (!st.template) { $('meError').textContent = 'Upload the model with its description.'; return; }
    applyDescription(desc, models.filter(f => f !== main));
  }
  async function applyDescription(desc, files) {
    const names = new Set(Model3d.names(st.template)), missing = [], map = new Map(), parts = [];
    for (const [i, d] of desc.parts.entries()) {
      if (!d || typeof d !== 'object') continue;
      let part = null;
      if (typeof d.node === 'string' && names.has(d.node)) part = {node: d.node};
      else if (typeof d.file_name === 'string' && d.file_name) {
        const f = files.find(x => x.name === d.file_name), had = st.parts.find(q => q.file_name === d.file_name && (q.file || q.key));
        if (f) {
          try {
            const {format, template} = await readFile(f), key = 'k' + (++st.keys);
            st.local.set(key, template);
            part = {key, upload: f, file_name: f.name, format};
          } catch (error) { missing.push(`${d.file_name} (${error.message})`); continue; }
        } else if (had) part = {file: had.file, url: had.url, format: had.format, key: had.key, upload: had.upload, file_name: had.file_name};
      }
      if (!part) { missing.push(d.node || d.file_name || `part ${i + 1}`); continue; }
      for (const k of DESC_KEYS) part[k] = d[k] ?? null;
      part.motion = part.motion === 'spin' ? 'spin' : 'tilt';
      if (!/^(local)?[+-][xyz]$/.test(part.axis || '')) part.axis = '+x';
      if (part.curve != null && (!Array.isArray(part.curve) || !(part.curve = parseCurve(part.curve.map(pt => Array.isArray(pt) ? pt.join(':') : '').join(','))))) part.curve = null;
      if (part.curve) { part.min = part.curve[0][0]; part.max = part.curve.at(-1)[0]; }
      map.set(i, parts.length);
      parts.push(part);
    }
    for (const p of parts) p.on = map.has(p.on) ? map.get(p.on) : null;
    parts.forEach((p, i) => { let k = p.on, n = 0; while (k != null && n++ <= parts.length) { if (k === i) { p.on = null; break; } k = parts[k].on; } });
    st.parts = parts;
    const [n, u] = String(desc.axes || '').split(',');
    if (AXES.includes(n) && AXES.includes(u) && n[1] !== u[1]) st.axes = `${n},${u}`;
    st.test = {}; st.focus = null;
    if (missing.length) $('meError').textContent = `Not in the model or not chosen with the description, left out: ${missing.join(', ')}.`;
    render(); rebuild();
  }

  // ---- Save: the model file, the part files and the parts at once ----
  async function save() {
    $('meError').textContent = '';
    if (st.template && st.axes[1] === st.axes[4]) { $('meError').textContent = 'Choose different axes for the nose and up.'; return; }
    const badCurve = st.parts.findIndex(p => p.curve && (p.curveText != null && !parseCurve(p.curveText)));
    if (badCurve >= 0) { $('meError').textContent = `${partName(st.parts[badCurve])}: give its curve 2 or more points value:angle, each value once.`; focusPart(null, badCurve); return; }
    const bad = st.parts.findIndex(p => !p.actuator || p.min == null || p.max == null || p.min === p.max);
    if (bad >= 0) { $('meError').textContent = `${partName(st.parts[bad])}: choose its actuator and different lowest and highest values.`; focusPart(null, bad); return; }
    $('meSave').disabled = true;
    try {
      let model = null;
      if (st.removed && !st.template) {
        const r = await fetch(`/api/drones/${st.drone.id}/model`, {method: 'DELETE'});
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Could not remove (${r.status}).`);
      } else if (st.template) {
        const form = new FormData();
        if (st.file) form.append('file', st.file);
        form.append('axes', st.axes);
        form.append('parts', JSON.stringify(st.parts.map(p => {
          const {key, upload, url, format, curveText, ...keep} = p;
          if (upload) { form.append('part:' + key, upload); keep.upload = key; }
          return keep;
        })));
        const r = await fetch(`/api/drones/${st.drone.id}/model`, {method: 'POST', body: form});
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `Could not save (${r.status}).`);
        model = data.model;
      } else { $('meDialog').close(); return; }
      const saved = st.opts.saved;
      $('meDialog').close();
      saved?.(model);
    } catch (error) { $('meError').textContent = error.message; }
    finally { $('meSave').disabled = false; }
  }

  async function open(drone, opts = {}) {
    mount();
    const m = drone.model;
    st = {drone, opts, file: null, format: m?.format, template: null, name: m?.name || '', axes: m?.axes || '+z,+y', removed: false,
      parts: (m?.parts || []).map(p => ({...p})), local: new Map(), keys: 0, test: {}, servos: [], flights: [], ranges: {},
      focus: null, picking: null, flight: null, flightSample: null, playing: false};
    const mine = st;
    $('meTitle').textContent = `3D model of ${drone.name}`;
    $('meError').textContent = '';
    $('meFlight').innerHTML = '<option value="">a flight…</option>';
    render();
    $('meDialog').showModal();
    const [template, info] = await Promise.all([m ? Model3d.load(m) : null,
      fetch(`/api/drones/${drone.id}/actuators`).then(r => r.ok ? r.json() : {}).catch(() => ({}))]);
    if (st !== mine) return;
    st.template = template;
    if (m && !template) $('meError').textContent = 'The saved model could not be loaded; upload it again.';
    st.servos = info.servos || [];
    st.flights = info.flights || [];
    $('meFlight').innerHTML = '<option value="">a flight…</option>' + st.flights.map(f =>
      `<option value="${f.id}">${esc(f.takeoff_utc && window.Times ? Times.dateTime(f.takeoff_utc) : f.takeoff_utc || 'Flight ' + f.id)}</option>`).join('');
    render();
    startView();
  }
  return {open};
})();
