// Edit <item> dialogs, shared by the list pages (Projects, Aircraft, Locations: the Edit button of a row) and the item
// page (detail.html: Edit <item>). One dialog per kind with the fields this user may change and its rare actions
// (Delete…, ⋯); the server checks every change. Usage:
//   EditDialogs.open(kind, id, {saved(), deleted(), focus})   kind: 'project', 'aircraft', 'location' or 'person'
// ('person': the Edit person dialog of person-dialog.js, for the person page)
// saved() runs after a change was saved (also after a partial failure: the dialog then stays open with what was
// typed), deleted() after the item was deleted (the list reloads; the item page goes to the list), closed() when the
// dialog closes. EditDialogs.open('location', null, {shape, saved(id), closed()}) names a new location drawn on the map.
// EditDialogs.may(kind, item, me) says whether the Edit button shows (the same rules as the server).
// Locations: modules add fields through the page hooks locations.fields/open/values/save/sync/save_error, rare
// actions through locations.more(place, ctx) and the flight area through locations.area (TECHNICAL.md, Modules).
(function () {
  const $ = id => document.getElementById(id);
  const escKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.close(); } };
  document.head.insertAdjacentHTML('beforeend', `<style>
  .row-edit { text-align:right; white-space:nowrap; }
  .row-edit button { font-size:12px; padding:1px 8px; }
  .row-edit [data-row-more] { padding:1px 6px; }
  #edDialog [hidden] { display:none !important; }
  #edDialog { width:min(640px, calc(100% - 32px)); }
  #edDialog .dialog-header .menu-wrap { margin-left:auto; position:relative; }
  #edDialog .dialog-header .menu-wrap + button { margin-left:6px; }
  #edDialog .dialog-header .menu-pop { right:0; left:auto; }
  #edDialog .edit-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px; }
  #edDialog .edit-grid.two { grid-template-columns:repeat(auto-fit, minmax(min(100%,240px), 1fr)); }
  #edDialog .edit-grid .wide { grid-column:1 / -1; }
  #edDialog div.field { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--mute); }
  #edDialog .boundary-row { display:flex; align-items:center; gap:8px; font-size:14px; color:var(--txt); }
  #edDialog .boundary-row button { margin-left:auto; }
  #edDialog .boundary-row button + button { margin-left:0; }
  #edDialog .boundary-row .model-name { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  #edDialog label.field textarea { font-size:14px; color:var(--txt); }
  #edDialog textarea { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px; resize:vertical; color:var(--txt); background:var(--field, var(--card)); }
  #edDialog h4 { margin:12px 0 4px; }
  #edDialog .periods { display:flex; flex-direction:column; gap:4px; min-width:280px; }
  #edDialog .period { display:flex; gap:4px; align-items:center; flex-wrap:wrap; }
  #edDialog .period input[type=date] { width:132px; }
  #edDialog .period select { max-width:140px; }
  #edDialog .member-rows { max-height:280px; overflow:auto; border:1px solid var(--line); border-radius:6px; }
  #edDialog .member-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,220px) 30px; gap:8px; align-items:center; padding:4px 8px; border-top:1px solid var(--line); }
  #edDialog .member-row:first-child { border-top:0; }
  #edDialog .member-row.removed > span { text-decoration:line-through; color:var(--mute); }
  #edDialog .member-row button { padding:0 8px; }
  #edDialog .member-add { display:flex; gap:8px; align-items:center; margin-top:8px; }
  #edDialog .member-add input { flex:1; }
  #edDialog .member-matches { margin-top:4px; display:flex; flex-wrap:wrap; gap:4px; }
  #edDialog .member-matches button { font-size:12px; padding:2px 8px; }
  #edDialog .model-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; color:var(--txt); font-size:14px; }
  #edDialog .model-row > select { min-width:0; max-width:220px; }
  #edDialog .field-error, #edAct .dialog-error { color:var(--err); font-size:12px; }
  #edDialog .field-error:empty, #edDialog .dialog-error:empty, #edAct .dialog-error:empty { display:none; }
</style>`);

  async function read(url) {
    const r = await fetch(url);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Could not load (${r.status}).`);
    return data;
  }
  // A change through the API: the error goes to out; true when it worked.
  async function call(method, url, body, out) {
    try {
      const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status}).`);
      if (out) out.textContent = '';
      return true;
    } catch (error) { if (out) out.textContent = error.message; return false; }
  }
  let mePromise = null;
  const me = () => (mePromise = mePromise || read('/api/me').then(d => d.user || {}));

  // ---- the two dialogs: Edit <item> and a small one for its rare actions ----
  function mount() {
    if ($('edDialog')) return;
    document.body.insertAdjacentHTML('beforeend', `
  <dialog class="entry-dialog" id="edDialog" aria-labelledby="edTitle">
    <div class="dialog-header"><h2 id="edTitle"></h2>
      <span class="menu-wrap" id="edMoreWrap" hidden><button type="button" class="sec" id="edMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>
        <div class="menu-pop" id="edMoreMenu" role="menu" hidden></div></span>
      <button type="button" id="edClose">Close</button></div>
    <form id="edForm" class="dialog-fields" novalidate>
      <p class="mute" id="edWhat" style="margin:0"></p>
      <div id="edFields"></div>
      <p class="dialog-error" id="edError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="edSave">Save</button> <button type="button" class="sec" id="edCancel">Cancel</button>
        <button type="button" class="danger" id="edDelete" hidden style="margin-left:auto">Delete…</button></div>
    </form>
  </dialog>
  <dialog class="entry-dialog" id="edAct" aria-labelledby="edActTitle" style="width:min(460px,calc(100% - 32px))">
    <div class="dialog-header"><h2 id="edActTitle"></h2><button type="button" id="edActClose">Close</button></div>
    <form id="edActForm" class="dialog-fields">
      <div id="edActBody"></div>
      <p class="dialog-error" id="edActError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="edActOk">OK</button> <button type="button" class="sec" id="edActCancel">Cancel</button></div>
    </form>
  </dialog>
  <datalist id="edPeopleNames"></datalist><datalist id="edManagerNames"></datalist>`);
    for (const d of ['edDialog', 'edAct']) $(d).addEventListener('keydown', escKey);
    $('edClose').onclick = $('edCancel').onclick = () => $('edDialog').close();
    $('edActClose').onclick = $('edActCancel').onclick = () => $('edAct').close();
    $('edMoreBtn').onclick = e => {
      e.stopPropagation();
      const open = $('edMoreMenu').hidden;
      $('edMoreMenu').hidden = !open;
      $('edMoreBtn').setAttribute('aria-expanded', String(open));
      if (open) $('edMoreMenu').querySelector('button')?.focus();
    };
    const closeMore = () => { $('edMoreMenu').hidden = true; $('edMoreBtn').setAttribute('aria-expanded', 'false'); };
    $('edDialog').addEventListener('click', e => { if (!e.target.closest('#edMoreWrap')) closeMore(); });
    $('edDialog').addEventListener('close', closeMore);
  }
  // The dialog: title, a line under it, the fields; save(out) returns the number of failed changes (out(key): the
  // error element of a field). more: [[label, run, danger]] in ⋯; remove: Delete… at the end of the buttons.
  function editDialog({title, what = '', fields, save, focus, remove, more = [], after, closed}) {
    mount();
    $('edDialog').onclose = closed || null;
    $('edDelete').hidden = !remove;
    $('edDelete').onclick = () => { $('edDialog').close(); remove(); };
    $('edMoreWrap').hidden = !more.length;
    $('edMoreMenu').innerHTML = more.map(([label, , danger], i) =>
      `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${esc(label)}</button>`).join('');
    $('edMoreMenu').onclick = e => {
      const b = e.target.closest('[data-more]');
      if (!b) return;
      $('edDialog').close();
      more[+b.dataset.more][1]();
    };
    $('edTitle').textContent = title;
    $('edWhat').textContent = what;
    $('edWhat').hidden = !what;
    $('edFields').innerHTML = fields;
    $('edError').textContent = '';
    $('edDialog').style.width = '';
    $('edForm').onsubmit = async event => {
      event.preventDefault();
      if (!$('edForm').reportValidity()) return;
      $('edFields').querySelectorAll('[data-error]').forEach(el => { el.textContent = ''; });
      $('edError').textContent = '';
      $('edSave').disabled = true;
      try {
        const failed = await save(key => $('edFields').querySelector(`[data-error="${key}"]`) || $('edError'));
        if (failed) { $('edError').textContent ||= `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; return; }
        $('edDialog').close();
      } finally { $('edSave').disabled = false; }
    };
    if (after) after();
    if (!$('edDialog').open) $('edDialog').showModal();
    const target = focus && $('edFields').querySelector(`[name="${focus}"], #${CSS.escape(focus)}`);
    (target || $('edFields').querySelector('input, select, textarea'))?.focus();
  }
  // A rare action: a small dialog; OK runs run(out) and closes when it returns true.
  function actDialog(title, body, okLabel, run, danger) {
    mount();
    $('edActTitle').textContent = title;
    $('edActBody').innerHTML = body;
    $('edActError').textContent = '';
    $('edActOk').textContent = okLabel;
    $('edActOk').className = danger ? 'danger' : 'primary';
    $('edActForm').onsubmit = async event => {
      event.preventDefault();
      $('edActOk').disabled = true;
      try { if (await run($('edActError'))) $('edAct').close(); } finally { $('edActOk').disabled = false; }
    };
    $('edAct').showModal();
    $('edActBody').querySelector('input, select')?.focus();
  }
  const field = (key, label, control, wide) =>
    `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>`;
  const val = name => $('edFields').querySelector(`[name=${name}]`);
  const done = (opts, key) => { try { opts[key]?.(); } catch (e) { console.error(e); } };

  // ---- Edit project: admins: name, description, operator, category, default location and members, Delete… and
  // (⋯) Archive/Unarchive; managers: the default location and the members (only administrators appoint managers).
  // The flight defaults (operator, category, default location) fold away under Flight defaults ▸, open when one is set
  // (many projects have no flights: GitHub teams, courses, operations) ----
  const ACCESS = [['view', 'See'], ['add', 'See, upload'], ['edit', 'See, upload, edit'], ['full', 'See, upload, edit, delete'],
    ['manager', 'Manager']];
  const ACCESS_HELP = 'Edit: change comments, crew and other details of the flights, logs and paper records of this project. Delete: also delete them. Manager: also manages the members and decides on aircraft requests of this project, and edits the details of its aircraft (only administrators appoint managers).';
  const ORIGIN_HELP = 'Flights of this project without GPS take off and land here in the logbook, and their local position (motion capture, simulation) is drawn on the map from the centre of this location, without rotation. A flight can choose another location (Edit flight).';
  // Archive project… / Unarchive project (administrators): the ⋯ of Edit project and of a row on Projects
  function projectMore(p, opts) {
    if (p.archived) return [['Unarchive project', async () => {
      if (await call('PUT', `/api/admin/projects/${p.id}`, {archived: false})) done(opts, 'saved');
    }]];
    return [['Archive project…', () => actDialog('Archive project', `<p style="margin:0">Archive <b>${esc(p.name)}</b>? It keeps its flights, logs and members, and stays on its page and under Archived on Projects, but is no longer offered when choosing a project. Unarchive it there at any time.</p>`,
      'Archive project', async out => {
        if (!await call('PUT', `/api/admin/projects/${p.id}`, {archived: true}, out)) return false;
        done(opts, 'saved');
        return true;
      })]];
  }
  async function openProject(id, opts) {
    const user = await me(), admin = !!user.is_admin;
    let projects, places = [], users, operators, authorisations, origin = null;
    if (admin) {
      const [p, people] = await Promise.all([read('/api/admin/projects'), read('/api/admin/people')]);
      ({projects, places = []} = p);
      users = people.users;
    } else {
      projects = await read('/api/projects');
      users = (await read('/api/people')).map(u => ({...u, is_active: true}));
    }
    ({operators} = await read('/api/operators'));
    ({authorisations} = await read('/api/authorisations'));
    const p = projects.find(x => x.id === id && (admin || x.can_manage));
    if (!p) throw new Error('You cannot edit this project.');
    // a manager sets the project's default location from the locations they may see (admins: every location)
    if (!admin) origin = await read(`/api/projects/${p.id}/track-origin`);
    const originField = (choices, value) => field('origin', 'Default location (no GPS)', `<select name="origin" title="${esc(ORIGIN_HELP)}"><option value="">None</option>${choices.map(l =>
      `<option value="${l.id}"${l.id === value ? ' selected' : ''}>${esc(l.name)}${l.indoor ? ' (indoor)' : ''}</option>`).join('')}</select>`);
    const rows = (p.members || []).map(m => ({user_id: m.user_id, name: m.display_name || m.username, role: m.role, was: m.role}));
    const operatorOptions = () => `<option value="">No preference: the location's, else our own</option>${operators.map(o =>
      `<option value="${o.id}"${o.id === p.operator_id ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('')}${NEW_OPERATOR_OPTION}`;
    function paintRows() {
      $('memberRows').innerHTML = rows.map((r, i) => {
        const locked = !admin && r.was === 'manager';  // only admins change a manager
        const options = ACCESS.filter(([k]) => admin || k !== 'manager' || r.was === 'manager')
          .map(([k, label]) => `<option value="${k}"${k === r.role ? ' selected' : ''}>${label}</option>`).join('');
        return `<div class="member-row${r.role ? '' : ' removed'}"><span title="${esc(r.name)}">${esc(r.name)}${r.was ? '' : ' <span class="mute">(new)</span>'}</span>
          ${r.role ? `<select data-i="${i}" aria-label="Access of ${esc(r.name)}"${locked ? ' disabled title="Only administrators change a manager"' : ''}>${options}</select>` : '<span class="mute">removed</span>'}
          ${locked ? '<span></span>' : `<button type="button" class="sec" data-x="${i}" aria-label="${r.role ? 'Remove' : 'Keep'} ${esc(r.name)}" title="${r.role ? 'Remove from the project' : 'Undo'}">${r.role ? '×' : '↺'}</button>`}</div>`;
      }).join('') || '<p class="mute" style="margin:6px 8px">No members yet.</p>';
    }
    function paintMatches() {
      const q = $('memberSearch').value.trim().toLocaleLowerCase();
      const have = new Set(rows.map(r => r.user_id));
      const matches = q ? users.filter(u => !u.is_external && u.is_active && !have.has(u.id)
        && [u.display_name, u.username, ...(u.aliases || [])].filter(Boolean).some(v => v.toLocaleLowerCase().includes(q))).slice(0, 12) : [];
      $('memberMatches').innerHTML = matches.map(u => `<button type="button" class="sec" data-add="${u.id}">+ ${esc(u.display_name || u.username)}</button>`).join('')
        || (q ? '<span class="mute">No eligible people match.</span>' : '');
    }
    const defaultsSet = admin ? !!(p.operator_id || categoryValue(p) || p.track_origin_place_id) : origin.place_id != null;
    const defaults = inner => `<details class="flight-defaults"${defaultsSet ? ' open' : ''}><summary>Flight defaults</summary>
      <div class="edit-grid two">${inner}</div></details>`;
    editDialog({
      title: `Edit project ${p.name}`,
      what: admin ? '' : 'You manage this project: you change its default location and members (only administrators appoint managers).',
      fields: `${admin ? `<div class="edit-grid two">
        ${field('name', 'Name', `<input name="name" required maxlength="80" value="${esc(p.name)}">`, true)}
        ${field('description', 'Description', `<input name="description" maxlength="300" value="${esc(p.description || '')}" placeholder="What the project is, e.g. course, operations, GitHub access">`, true)}
      </div>
      ${defaults(`${field('operator', 'Operator of its flights', `<select name="operator">${operatorOptions()}</select>`)}
        ${field('category', 'Category of its flights', `<select name="category"><option value="">No preference: the location's, else OPEN</option>${categoryOptions(authorisations, categoryValue(p))}</select>`)}
        ${originField(places, p.track_origin_place_id)}`)}` : defaults(originField(origin.places, origin.place_id))}
      <h4>Members</h4>
      <div class="member-rows" id="memberRows"></div>
      <div class="member-add"><input type="search" id="memberSearch" placeholder="Add a member: search name, username or alias" autocomplete="off"></div>
      <div class="member-matches" id="memberMatches"></div>
      <p class="mute" style="font-size:12px;margin:4px 0 0">${esc(ACCESS_HELP)}</p>
      <span class="field-error" data-error="members"></span>`,
      focus: opts.focus === 'members' ? 'memberSearch' : opts.focus,
      more: admin ? projectMore(p, opts) : [],
      remove: admin && (() => actDialog('Delete project', `<p style="margin:0">Delete <b>${esc(p.name)}</b>? Its logs stay, but they no longer belong to a project. Its members lose this access.</p>`,
        'Delete project', async out => {
          if (!await call('DELETE', `/api/admin/projects/${p.id}`, null, out)) return false;
          done(opts, 'deleted');
          return true;
        }, true)),
      async save(out) {
        let failed = 0;
        if (admin) {
          const body = {};
          if (val('name').value.trim() !== p.name) body.name = val('name').value.trim();
          if (val('description').value.trim() !== (p.description || '')) body.description = val('description').value.trim();
          if (String(p.operator_id ?? '') !== val('operator').value) body.operator_id = val('operator').value ? +val('operator').value : null;
          if (categoryValue(p) !== val('category').value) Object.assign(body, categoryChoice(val('category').value));
          if (String(p.track_origin_place_id ?? '') !== val('origin').value) body.track_origin_place_id = val('origin').value ? +val('origin').value : null;
          if (Object.keys(body).length && !await call('PUT', `/api/admin/projects/${p.id}`, body, out('name'))) failed++;
        } else if (String(origin.place_id ?? '') !== val('origin').value
                   && !await call('PUT', `/api/projects/${p.id}/track-origin`, {place_id: val('origin').value ? +val('origin').value : null}, out('origin'))) failed++;
        for (const r of rows.filter(r => r.role !== r.was)) {
          if (await call('PUT', `/api/projects/${p.id}/members`, {user_id: r.user_id, role: r.role || ''}, out('members'))) r.was = r.role;
          else failed++;
        }
        for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].role && !rows[i].was) rows.splice(i, 1);
        if (failed) paintRows();
        done(opts, 'saved');
        return failed;
      },
      after() {
        paintRows();
        $('memberRows').onchange = e => { const s = e.target.closest('[data-i]'); if (s) rows[+s.dataset.i].role = s.value; };
        $('memberRows').onclick = e => {
          const b = e.target.closest('[data-x]');
          if (!b) return;
          const r = rows[+b.dataset.x];
          if (!r.was) rows.splice(+b.dataset.x, 1); else r.role = r.role ? '' : r.was;
          paintRows();
        };
        $('memberSearch').oninput = paintMatches;
        $('memberMatches').onclick = e => {
          const b = e.target.closest('[data-add]');
          if (!b) return;
          const u = users.find(x => x.id === +b.dataset.add);
          rows.push({user_id: u.id, name: u.display_name || u.username, role: 'view', was: ''});
          $('memberSearch').value = '';
          paintRows(); paintMatches();
          $('memberSearch').focus();
        };
        if (admin) {
          const operator = val('operator');
          operator.onchange = () => pickNewOperator(operator, operators, () => { operator.innerHTML = operatorOptions(); }, String(p.operator_id ?? ''));
        }
      },
    });
  }

  // ---- Edit aircraft: the fields this user may change (administrators: all; project managers and its manager: the
  // details); ⋯ (administrators): mark an alias as shared, stop matching a board, discard or restore, delete ----
  const MODEL_3D = {quad: 'Multirotor (quad)', plane: 'Fixed-wing (plane)'};
  // The 3D model of Edit aircraft: built-in, Auto, or the aircraft's uploaded model (GLB, STL or OBJ), whose file, axes
  // and moving parts are set in its own dialog (Edit model…, model-editor.js), saved there.
  function modelField(d) {
    return `<div class="field wide" data-field="model_3d"><span>3D model</span>
      <div class="model-row">
        <select name="model_3d" title="The aircraft drawn in a flight's 3D view (Path &amp; charts); Auto guesses it per flight from the airspeed">${[['', 'Auto (per flight)'], ...Object.entries(MODEL_3D)].map(([v, label]) => `<option value="${v}"${(d.model_3d || '') === v ? ' selected' : ''}>${label}</option>`).join('')}
          <option value="custom"${d.model_3d === 'custom' ? ' selected' : ''}${d.model ? '' : ' hidden disabled'}>Uploaded: ${esc(d.model?.name || '')}</option></select>
        <button type="button" class="sec" id="edModelEdit" title="Upload the aircraft's own model (.glb, .stl or .obj), set its axes and the parts its actuators move">${d.model ? 'Edit model…' : 'Upload model…'}</button>
        ${(d.model?.parts || []).length ? `<span class="mute">${d.model.parts.length} moving part${d.model.parts.length === 1 ? '' : 's'}</span>` : ''}
      </div>
      <span class="field-error" data-error="model_3d"></span></div>`;
  }
  const loadScript = src => new Promise((ok, fail) => document.head.append(Object.assign(document.createElement('script'), {src, onload: ok, onerror: fail})));
  let people = [];
  function loadPeople() {
    return fetch('/api/people').then(r => r.ok ? r.json() : []).then(list => {
      people = list;
      $('edPeopleNames').innerHTML = people.map(p => datalistOption(p.display_name, p.username)).join('');
      const staff = people.filter(p => !p.is_external);
      const shared = n => staff.filter(p => p.display_name.toLowerCase() === n.toLowerCase()).length > 1;
      $('edManagerNames').innerHTML = staff.map(p => shared(p.display_name)  // a shared name is picked by username
        ? datalistOption(p.username, p.display_name)
        : datalistOption(p.display_name, p.username)).join('');
    }).catch(() => {});
  }
  // Typed a username or another spelling of a registered name: write it as that user's display name.
  function matchPerson(input) {
    const v = input.value.trim().toLowerCase();
    const hit = v && (people.find(p => !p.is_external && p.username.toLowerCase() === v)
      || people.find(p => !p.is_external && p.display_name.toLowerCase() === v) || people.find(p => p.display_name.toLowerCase() === v));
    input.value = hit ? hit.display_name : input.value.trim();
  }
  // The manager box links the account whose display name or username was typed or picked; other text is refused.
  function matchManager(input) {
    const v = input.value.trim().toLowerCase();
    const hits = v ? people.filter(p => !p.is_external && (p.display_name.toLowerCase() === v || p.username.toLowerCase() === v)) : [];
    input.dataset.pid = hits.length === 1 ? hits[0].id : '';
    input.setCustomValidity(v && hits.length !== 1 ? 'Pick a registered person from the list.' : '');
  }
  const statusOptions = selected => '<option value="">—</option>' + ['Ready', 'Maintenance', 'Development', 'Discard'].map(s =>
    `<option${s === selected ? ' selected' : ''}>${s}</option>`).join('');
  // Edit aircraft's ⋯ (administrators), also the ⋯ of a row on Aircraft (EditDialogs.more): [[label, run, danger]]
  function aircraftMore(d, admin, opts) {
    const name = `<b>${esc(d.name)}</b>${d.unique_id ? ` (${esc(d.unique_id)})` : ''}`;
    const flights = (d.log_count || 0) + (d.record_count || 0);
    const changed = (out, ok) => { if (ok) done(opts, 'saved'); return ok; };
    const discard = out => call('PUT', '/api/drones/' + d.id, {status: 'Discard'}, out).then(ok => changed(out, ok));
    return !admin ? [] : [
      ...((d.aliases || []).length ? [['Mark an alias as shared…', () => actDialog('Mark an alias as shared', `<label class="field">Alias<select name="alias">${d.aliases.map(a => `<option>${esc(a)}</option>`).join('')}</select></label>
        <p class="mute" style="margin:0">A shared name does not identify one aircraft: its alias and automatic aircraft links are removed. Explicit per-log assignments stay.</p>`, 'Mark as shared',
        out => call('POST', '/api/admin/ambiguous-drone-names', {name: $('edActBody').querySelector('[name=alias]').value}, out).then(ok => changed(out, ok)))]] : []),
      ...((d.boards || []).length ? [['Stop matching a board…', () => actDialog('Stop matching a board', `<label class="field">Autopilot board<select name="board">${d.boards.map(b => `<option>${esc(b.mcu_uid)}</option>`).join('')}</select></label>
        <p class="mute" style="margin:0">Logs linked only by this board become unlinked. The board can be allowed again under Shared names.</p>`, 'Stop matching',
        out => call('DELETE', '/api/admin/drone-boards', {mcu_uid: $('edActBody').querySelector('[name=board]').value}, out).then(ok => changed(out, ok)))]] : []),
      d.status === 'Discard'
        ? ['Restore aircraft…', () => actDialog('Restore aircraft', `<label class="field">New status of ${name}<select name="status">${['Ready', 'Maintenance', 'Development'].map(s => `<option>${s}</option>`).join('')}</select></label>`, 'Restore',
          out => call('PUT', '/api/drones/' + d.id, {status: $('edActBody').querySelector('[name=status]').value}, out).then(ok => changed(out, ok)))]
        : ['Discard aircraft…', () => actDialog('Discard aircraft', `<p style="margin:0">Discard ${name}? It is hidden from the aircraft list (tick Discarded to see it) and no longer offered for new links. Its flights stay.</p>`, 'Discard', discard)],
      ['Delete aircraft…', () => flights
        ? actDialog('Delete aircraft', `<p style="margin:0">${name} has <b>${flights} linked flight${flights === 1 ? '' : 's'}</b>, so it cannot be deleted. ${d.status === 'Discard' ? 'It is already discarded: it stays on record with its flights.' : 'Discard it instead: it stays on record with its flights.'}</p>`,
          d.status === 'Discard' ? 'Close' : 'Discard instead', d.status === 'Discard' ? async () => true : discard)
        : actDialog('Delete aircraft', `<p style="margin:0">Delete ${name}? It has no flights. A copy with its aliases, boards and projects is kept in the Audit log.</p>
          <label class="field">Reason (optional)<input name="reason" maxlength="1000" placeholder="Aircraft deleted (no flights)"></label>`, 'Delete',
          async out => {
            if (!await call('DELETE', '/api/admin/drones/' + d.id, {reason: $('edActBody').querySelector('[name=reason]').value}, out)) return false;
            done(opts, 'deleted');
            return true;
          }, true), true],
    ];
  }
  async function openAircraft(id, opts, typed) {
    mount();
    const [user, data] = await Promise.all([me(), read('/api/drones'), people.length ? null : loadPeople()]);
    const admin = !!user.is_admin;
    const d = data.drones.find(x => x.id === id);
    if (!d || !(admin || d.can_edit)) throw new Error('You cannot edit this aircraft.');
    const details = true;  // admins and who may edit the details (d.can_edit)
    const may = {name: admin, unique_id: admin, status: details, manager: details, current_user: details, comments: details,
      model_3d: details, aliases: admin, periods: admin};
    const f = (key, label, control, wide) => may[key] ? field(key, label, control, wide) : '';
    const projectOptions = selected => '<option value="">No project</option>' + (data.projects || []).filter(p => !p.archived || p.id === selected).map(p =>
      `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    const periodRow = p => `<div class="period">
      <select class="p-proj" aria-label="Project">${projectOptions(p.project_id)}</select>
      <input type="date" class="p-from" value="${esc(p.start_date || '')}" aria-label="From" title="From — leave empty on the first period for all earlier flights">
      <input type="date" class="p-until" value="${esc(p.end_date || '')}" aria-label="Until" title="Until — leave empty if this is the current project">
      <button type="button" class="sec" title="Remove this period" aria-label="Remove this period" data-remove-period>×</button></div>`;
    const readPeriods = box => [...box.querySelectorAll('.period')].map(row => ({
      project_id: row.querySelector('.p-proj').value ? +row.querySelector('.p-proj').value : null,
      start_date: row.querySelector('.p-from').value || null,
      end_date: row.querySelector('.p-until').value || null,
    })).filter(p => p.project_id || p.start_date || p.end_date);
    const periods = (d.projects || []).length ? d.projects : [{project_id: d.default_project_id, start_date: (d.bought_on || '').slice(0, 10), end_date: ''}];
    const snapshot = () => {
      const out = {};
      for (const key of ['name', 'unique_id', 'status', 'manager', 'current_user', 'comments', 'model_3d']) if (val(key)) out[key] = val(key).value.trim();
      if (val('aliases')) out.aliases = [...new Set(val('aliases').value.split('\n').map(a => a.trim()).filter(Boolean))];
      if ($('editPeriods')) out.periods = JSON.stringify(readPeriods($('editPeriods')));
      return out;
    };
    let start = null, modelSaved = false;
    const more = aircraftMore(d, admin, opts);
    editDialog({
      title: `Edit aircraft ${d.name}`,
      what: `${d.unique_id || 'No serial'} · ${d.log_count} log${d.log_count === 1 ? '' : 's'}`,
      fields: `<div class="edit-grid">
        ${f('name', 'Name', `<input name="name" value="${esc(d.name)}" required maxlength="80" title="Renaming keeps the old name as an alias, so existing logs still match">`)}
        ${f('unique_id', 'Serial', `<input name="unique_id" value="${esc(d.unique_id || '')}" required maxlength="40">`)}
        ${f('status', 'Status', `<select name="status">${statusOptions(d.status)}</select>`)}
        ${f('manager', 'Manager', `<input name="manager" value="${esc(d.manager || '')}" data-pid="${d.manager_id || ''}" list="edManagerNames" maxlength="80" autocomplete="off"${d.manager_id ? ' required' : ''} title="The responsible person: pick a registered person">`)}
        ${f('current_user', 'Current user', `<input name="current_user" value="${esc(d.current_user || '')}" list="edPeopleNames" maxlength="80" autocomplete="off">`)}
        ${f('comments', 'Comments', `<textarea name="comments" maxlength="400" rows="2">${esc(d.comments || '')}</textarea>`, true)}
        ${may.model_3d ? modelField(d) : ''}
        ${f('aliases', 'Aliases (names in logs, one per line)', `<textarea name="aliases" rows="3">${esc((d.aliases || []).join('\n'))}</textarea>`, true)}
        ${may.periods ? `<div class="field wide" data-field="periods"><span>Project history (From empty on the first period: all earlier flights; Until empty: current)</span>
          <div class="periods" id="editPeriods">${periods.map(periodRow).join('')}</div>
          <div><button type="button" class="sec" id="addPeriod">Add period</button></div>
          <span class="field-error" data-error="periods"></span></div>` : ''}
      </div>`,
      focus: opts.focus === 'periods' ? null : opts.focus,
      more,
      after() {
        if (val('model_3d')) $('edModelEdit').onclick = async () => {
          try {
            if (!window.Model3d) await loadScript('/model3d.js');
            if (!window.ModelEditor) await loadScript('/model-editor.js');
          } catch { $('edFields').querySelector('[data-error="model_3d"]').textContent = 'The 3D model editor could not be loaded.'; return; }
          ModelEditor.open(d, {saved(saved) {  // saved there: the choice here follows (a new file makes it the 3D model)
            const custom = val('model_3d').querySelector('[value=custom]'), was = d.model;
            d.model = saved;
            custom.hidden = custom.disabled = !saved;
            custom.textContent = `Uploaded: ${saved?.name || ''}`;
            if (!saved && val('model_3d').value === 'custom') val('model_3d').value = '';
            else if (saved && (!was || was.url !== saved.url)) val('model_3d').value = 'custom';
            start.model_3d = val('model_3d').value;
            $('edModelEdit').textContent = saved ? 'Edit model…' : 'Upload model…';
            // the page shows the new model once this dialog closes (Save reloads it anyway)
            if (!modelSaved) $('edDialog').addEventListener('close', () => done(opts, 'saved'), {once: true});
            modelSaved = true;
          }});
        };
        val('manager')?.addEventListener('input', e => matchManager(e.target));
        val('current_user')?.addEventListener('change', e => matchPerson(e.target));
        if ($('editPeriods')) {
          $('addPeriod').onclick = () => $('editPeriods').insertAdjacentHTML('beforeend', periodRow({}));
          $('editPeriods').onclick = e => { if (e.target.closest('[data-remove-period]')) e.target.closest('.period').remove(); };
        }
        start = snapshot();
        if (typed) {  // after a partial failure: what was typed, over the saved state
          for (const [key, value] of Object.entries(typed.values)) {
            const el = val(key);
            if (el) el.value = key === 'aliases' ? value.join('\n') : value;
          }
          for (const [key, text] of typed.errors) { const el = $('edFields').querySelector(`[data-error="${key}"]`); if (el) el.textContent = text; }
          $('edError').textContent = typed.message;
        }
        if (opts.focus === 'periods') $('editPeriods')?.querySelector('select')?.focus();
      },
      async save(out) {
        const now = snapshot();
        const isChanged = key => JSON.stringify(now[key]) !== JSON.stringify(start[key]);
        let failed = 0;
        const body = {};
        for (const key of ['name', 'unique_id', 'status', 'current_user', 'comments', 'model_3d']) if (key in now && isChanged(key)) body[key] = now[key];
        if ('manager' in now && isChanged('manager')) {
          body.manager = now.manager;
          body.manager_id = val('manager').dataset.pid ? +val('manager').dataset.pid : null;
        }
        if (Object.keys(body).length && !await call('PUT', '/api/drones/' + d.id, body, out(Object.keys(body)[0]))) failed++;
        if ('aliases' in now && isChanged('aliases')) {
          const was = new Set(start.aliases), is = new Set(now.aliases);
          for (const alias of start.aliases.filter(a => !is.has(a)))
            if (!await call('DELETE', '/api/admin/drone-aliases', {alias}, out('aliases'))) failed++;
          for (const alias of now.aliases.filter(a => !was.has(a)))
            if (!await call('POST', '/api/admin/drone-aliases', {drone_id: d.id, alias}, out('aliases'))) failed++;
        }
        if ('periods' in now && isChanged('periods')
            && !await call('PUT', `/api/admin/drones/${d.id}/projects`, {periods: JSON.parse(now.periods)}, out('periods'))) failed++;
        done(opts, 'saved');
        if (failed) {  // keep what was typed; the saved parts are the new starting point
          const errors = [...$('edFields').querySelectorAll('[data-error]')].map(el => [el.dataset.error, el.textContent]);
          const message = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`;
          await openAircraft(id, {...opts, focus: null}, {values: now, errors, message});
        }
        return failed;
      },
    });
  }

  // ---- Edit location (administrators): name, country, operator, category, indoors and modules' fields (e.g. the
  // agenda's booking settings) and its boundary (Edit boundary…, with a module also its flight area); ⋯: modules' items and
  // Delete location. A row on Locations has its own ⋯ with Edit boundary… and the same items (EditDialogs.more) ----
  let areaEditorLoad = null;
  const script = src => new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.async = false; s.onload = ok; s.onerror = () => fail(new Error('Could not load ' + src));
    document.head.append(s);
  });
  const style = href => { if (!document.querySelector(`link[href="${href}"]`)) document.head.insertAdjacentHTML('beforeend', `<link rel="stylesheet" href="${href}">`); };
  // The window-filling boundary editor (area_editor.js) needs Leaflet and Leaflet.draw: loaded when first used.
  function areaEditor() {
    if (window.openAreaEditor && window.L?.Draw) return Promise.resolve();
    style('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
    style('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.css');
    return areaEditorLoad = areaEditorLoad || (async () => {
      if (!window.L) await script('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
      if (!window.L.Draw) await script('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.js');
      if (!window.openAreaEditor) await script('/area_editor.js');
    })();
  }
  // What modules' location hooks read: whether Outdoor operations are on, and the location in the dialog.
  const placeContext = {operations: false, place: null};
  window.syncFields = () => Modules.call('locations.sync');  // modules' fields call it when they change
  // A location's boundary editor (with a module also its flight area) and its rare actions: the dialog's ⋯ and the ⋯
  // of a row on Locations (EditDialogs.more). Both need what Edit location reads (placeContext for modules' hooks).
  const hasArea = p => !!Modules.first('locations.area', p);
  const boundaryLabel = p => hasArea(p) ? 'Edit boundary and flight area…' : 'Edit boundary…';
  async function editBoundary(p, opts) {
    const withArea = hasArea(p);
    try { await areaEditor(); } catch (e) { actDialog('Edit boundary', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true); return; }
    openAreaEditor({title: (withArea ? 'Boundary and flight area · ' : 'Boundary · ') + p.name, boundary: p.shape,
      points: p.flight_area, editBoundary: true, editArea: withArea, areaRequired: false,
      onSave: async (area, shape) => {
        const ok = await call('PUT', '/api/admin/places/' + p.id, withArea ? {shape, flight_area: area} : {shape}, null);
        if (!ok) actDialog('Edit boundary', '<p style="margin:0">Could not save the boundary.</p>', 'Close', async () => true);
        else done(opts, 'saved');
      }});
  }
  // [[label, run, danger]]; withBoundary: also Edit boundary… (the dialog shows it as a field instead)
  function locationMore(p, opts, withBoundary) {
    const ctx = {reload: () => done(opts, 'saved'), confirm: actDialog, place: p};
    return [
      ...(withBoundary ? [[boundaryLabel(p), () => editBoundary(p, opts)]] : []),
      ...Modules.call('locations.more', p, ctx).flat().filter(Boolean),
      ['Delete location…', () => actDialog('Delete location', `<p style="margin:0">Delete <b>${esc(p.name)}</b>? Takeoffs and landings inside it no longer show its name; the flights stay.</p>`,
        'Delete location', async out => {
          if (!await call('DELETE', '/api/admin/places/' + p.id, null, out)) return false;
          done(opts, 'deleted');
          return true;
        }, true), true],
    ];
  }
  // A location model's outline seen from above: [[east, north], ...] in metres (up axis turned up, scaled, not yet
  // turned by its heading), the convex hull of its shapes' corners (at most ~20000 per shape).
  function modelFootprint(template, up, scale) {
    const model = template.clone(true), root = new THREE.Group(), axis = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]}[up[1]];
    model.quaternion.setFromUnitVectors(new THREE.Vector3(...axis).multiplyScalar(up[0] === '-' ? -1 : 1), new THREE.Vector3(0, 1, 0));
    root.add(model);
    root.updateMatrixWorld(true);
    const points = [], v = new THREE.Vector3();
    model.traverse(o => {
      const pos = o.isMesh && o.geometry?.attributes?.position;
      if (!pos) return;
      for (let i = 0, step = Math.max(1, Math.floor(pos.count / 20000)); i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        points.push([v.x * scale, -v.z * scale]);
      }
    });
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = list => list.reduce((h, q) => {
      while (h.length > 1 && cross(h.at(-2), h.at(-1), q) <= 0) h.pop();
      h.push(q);
      return h;
    }, []);
    const lower = half(points), upper = half([...points].reverse());
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
  }
  const km = m => m >= 1000 ? `${+(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
  const shapeText = sh => !sh ? '' : sh.type === 'circle' ? `Circle · ${km(sh.radius_m)} radius`
    : sh.type === 'polygon' ? `Polygon · ${sh.points.length} corners` : '';
  async function openLocation(id, opts) {
    const [user, data, ops, auths] = await Promise.all([me(), read('/api/places'), read('/api/operators'), read('/api/authorisations')]);
    if (!user.is_admin) throw new Error('Only administrators edit locations.');
    const isNew = id == null;  // a new location: its shape was drawn on the Locations map
    const p = isNew ? {shape: opts.shape} : data.places.find(x => x.id === id);
    if (!p) throw new Error('No such location.');
    Object.assign(placeContext, {operations: !!data.operations, place: p});
    const operators = ops.operators || [], authorisations = auths.authorisations || [];
    const country = p.country || '', category = categoryValue(p);
    let was = null;
    const values = () => ({name: $('placeName').value.trim(), indoor: $('placeIndoor').checked,
      operator_id: $('placeOperator').value ? +$('placeOperator').value : null, country: $('placeCountrySet').value || null,
      category: $('placeCategory').value, ...Object.assign({}, ...Modules.call('locations.values'))});
    const more = isNew ? [] : [...locationMore(p, opts, false).slice(0, -1),
      ...(p.model ? [['Remove 3D model…', () => actDialog('Remove 3D model', `<p style="margin:0">Remove the 3D model <b>${esc(p.model.name || '')}</b> of ${esc(p.name)}? Flights here are drawn without it.</p>`,
        'Remove', async out => {
          if (!await call('DELETE', `/api/admin/places/${p.id}/model`, null, out)) return false;
          done(opts, 'saved');
          return true;
        }, true), true]] : []),
      ...locationMore(p, opts, false).slice(-1)];
    const model = {file: null, place: p.model ? {...p.model} : null};
    const placeNum = (key, label, unit, step, tip) => `<label class="field" title="${esc(tip)}">${label}<input type="number" id="pm_${key}" step="${step}" value="${model.place ? model.place[key] : ''}"${unit ? ` aria-label="${label} (${unit})"` : ''}></label>`;
    const placement = () => model.place && {up: $('pm_up').value, ...Object.fromEntries(['heading_deg', 'east_m', 'north_m', 'height_m', 'scale']
      .map(k => [k, +$('pm_' + k).value]))};
    window.edPlaceModel = input => {
      const f = input.files[0];
      if (!f) return;
      model.file = f;
      if (!model.place) model.place = {up: /\.glb$/i.test(f.name) ? '+y' : '+z', heading_deg: 0, east_m: 0, north_m: 0, height_m: 0, scale: 1};
      $('placeModelName').textContent = f.name;
      $('placeModelName').title = f.name;
      for (const [k, v] of Object.entries(model.place)) if ($('pm_' + k) && $('pm_' + k).value === '') $('pm_' + k).value = v;
      $('placeModelPlace').hidden = $('placeModelMap').hidden = false;
    };
    // Place on map…: the model's outline from above (its shapes' convex hull, with the up axis and scale typed here) on
    // the map; Done puts the position and heading into the fields, saved with the dialog.
    window.edPlaceModelMap = async () => {
      const error = msg => { $('edError').textContent = msg; };
      error('');
      let footprint;
      try {
        await areaEditor();
        if (!window.Model3d) await script('/model3d.js');
        await Model3d.three();
        const template = model.file ? await Model3d.parse(await model.file.arrayBuffer(), Model3d.formatOf(model.file.name)) : await Model3d.load(p.model);
        if (!template) throw new Error('The 3D model could not be read.');
        footprint = modelFootprint(template, $('pm_up').value, +$('pm_scale').value || 1);
      } catch (e) { error(e.message || 'The 3D model could not be read.'); return; }
      const sh = p.shape, centre = p.model ? [p.model.lat, p.model.lon] : sh.type === 'circle' ? sh.center
        : [0, 1].map(i => (Math.min(...sh.points.map(q => q[i])) + Math.max(...sh.points.map(q => q[i]))) / 2);
      const [lat, lon] = centre;
      openModelPlacer({title: `Place 3D model · ${p.name}`, centre, boundary: sh, footprint,
        aerial: lat > 50.7 && lat < 53.7 && lon > 3.2 && lon < 7.3,  // the aerial photo: the Netherlands only
        place: Object.fromEntries(['east_m', 'north_m', 'heading_deg'].map(k => [k, +$('pm_' + k).value || 0])),
        onSave: place => { for (const [k, v] of Object.entries(place)) $('pm_' + k).value = v; }});
    };
    window.edBoundary = () => { $('edDialog').close(); editBoundary(p, opts); };
    editDialog({
      title: isNew ? 'New location' : `Edit location ${p.name}`,
      fields: `<div style="display:grid;grid-template-columns:minmax(0,1fr);gap:10px">
        <label class="field">Name<input id="placeName" maxlength="80" required value="${esc(p.name || '')}"></label>
        <label class="field">Country<select id="placeCountrySet"><option value="">—</option>${(data.countries || []).map(([code, name]) =>
          `<option value="${code}"${code === country ? ' selected' : ''}>${esc(code)} · ${esc(name)}</option>`).join('')}</select></label>
        <label class="field" title="A site that runs its own operation, such as a test centre: flights here are under that operator unless set otherwise">Operator<select id="placeOperator"><option value="">No preference: the project's, else our own</option>${operators.map(o =>
          `<option value="${o.id}"${o.id === p.operator_id ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('')}</select></label>
        <label class="field" title="The rules flights here are flown under, e.g. SPECIFIC with the authorisation a site needs, unless the flight or its project says otherwise">Category<select id="placeCategory"><option value="">No preference: the project's, else OPEN</option>${categoryOptions(authorisations, category)}</select></label>
        ${isNew ? '' : `<div class="field">Boundary<span class="boundary-row"><span>${esc(shapeText(p.shape))}</span>
          <button type="button" class="sec" onclick="edBoundary()" title="Unsaved changes in this dialog are not kept">${esc(boundaryLabel(p))}</button></span></div>`}
        ${isNew ? '' : `<div class="field" title="Drawn in the 3D view of the flights here, around the centre of the location (GLB, STL or OBJ, at most 10 MB; in metres)">3D model<span class="boundary-row"><span id="placeModelName" class="model-name" title="${esc(p.model?.name || '')}">${esc(p.model?.name || 'None')}</span>
          <button type="button" class="sec" onclick="document.getElementById('placeModelFile').click()">${p.model ? 'Replace…' : 'Upload…'}</button>
          <button type="button" class="sec" id="placeModelMap" onclick="edPlaceModelMap()"${p.model ? '' : ' hidden'} title="Move and turn the model's outline on the map or aerial photo">Place on map…</button>
          <input type="file" id="placeModelFile" accept=".glb,.stl,.obj" hidden onchange="edPlaceModel(this)"></span></div>
        <div id="placeModelPlace" style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px"${p.model ? '' : ' hidden'}>
          <label class="field" title="The axis of the model that points up: +Y in glTF (GLB), mostly +Z in CAD and Gazebo">Up<select id="pm_up">${['+y', '+z', '-y', '-z', '+x', '-x'].map(a =>
            `<option${a === (model.place?.up || '+y') ? ' selected' : ''}>${a}</option>`).join('')}</select></label>
          ${placeNum('heading_deg', 'Heading °', 'degrees', 'any', 'Turned clockwise seen from above; 0: the model\'s +X points east')}
          ${placeNum('east_m', 'East m', 'metres', 'any', 'Moved east of the centre of the location')}
          ${placeNum('north_m', 'North m', 'metres', 'any', 'Moved north of the centre of the location')}
          ${placeNum('height_m', 'Up m', 'metres', 'any', 'Raised above the ground (the height of the first recorded position)')}
          ${placeNum('scale', 'Scale', '', 'any', 'Of the model\'s units to metres: 1 for metres, 0.001 for millimetres')}
        </div>`}
        <label><input type="checkbox" id="placeIndoor"${p.indoor ? ' checked' : ''} onchange="syncFields()"> Indoors <span class="mute">(flights here count as indoor)</span></label>
        ${Modules.html('locations.fields')}
      </div>`,
      focus: opts.focus || 'placeName',
      more,
      closed: () => done(opts, 'closed'),
      after() {
        Modules.call('locations.open', p, isNew ? {kind: 'new'} : {kind: 'rename', id});
        window.syncFields();
        was = values();
      },
      // a new location with everything; an existing one with only what changed (nothing sent when unchanged)
      async save(out) {
        const v = values();
        if (!v.name) { out('name').textContent = 'A name is required.'; return 1; }
        const body = {};
        for (const k of ['name', 'indoor', 'operator_id', 'country']) if (isNew || v[k] !== was[k]) body[k] = v[k];
        if (isNew || v.category !== was.category) Object.assign(body, categoryChoice(v.category));
        Object.assign(body, ...Modules.call('locations.save', v, was, isNew));  // what modules' fields changed
        const where = !isNew && placement();
        if (where && (model.file || Object.keys(where).some(k => where[k] !== p.model?.[k]))) {  // the 3D model first
          const form = new FormData();
          if (model.file) form.append('file', model.file);
          form.append('placement', JSON.stringify(where));
          const r = await fetch(`/api/admin/places/${id}/model`, {method: 'POST', body: form});
          if (!r.ok) { $('edError').textContent = (await r.json().catch(() => ({}))).error || 'Could not save the 3D model.'; return 1; }
          if (!Object.keys(body).length) { try { opts.saved?.(); } catch (e) { console.error(e); } return 0; }
        }
        if (!Object.keys(body).length) return 0;
        if (isNew) body.shape = p.shape;
        const r = await fetch(isNew ? '/api/admin/places' : '/api/admin/places/' + id,
          {method: isNew ? 'POST' : 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
        if (!r.ok) {
          const error = (await r.json().catch(() => ({}))).error || 'Could not save.';
          $('edError').textContent = error;
          Modules.call('locations.save_error', error);
          return 1;
        }
        const created = isNew ? (await r.json().catch(() => ({}))).id : undefined;
        try { opts.saved?.(created); } catch (e) { console.error(e); }
        return 0;
      },
    });
  }

  // Edit person (administrators): the tabbed dialog of person-*.js, loaded when first needed (People loads it
  // itself). On the person page: Save reloads the page, Remove user goes to People, Merge to the account kept.
  // Its files in order (as in people.html): the browser fetches them together and runs them one after the other.
  const PERSON_FILES = ['style', 'state', 'autofill', 'forms', 'account', 'account-edit', 'profile', 'profile-edit',
    'aliases', 'keys', 'panel', 'more-menu', 'sign-in', 'merge', 'sso-move', 'dialog'];
  let personLoading = null;
  // The global that person-<part>.js gives: sso-move is PersonSsoMove
  const personGlobal = part => 'Person' + part.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join('');
  // Only the missing ones, so that another try after a failure does not add a dialog twice
  async function loadPersonFiles() {
    if (!window.QualificationManager) await script('/qualifications.js');
    const missing = PERSON_FILES.filter(part => !window[personGlobal(part)]);
    await Promise.all(missing.map(part => script(`/person-${part}.js`)));
  }
  function loadPersonDialog() {
    personLoading ||= loadPersonFiles().finally(() => { personLoading = null; });
    return personLoading;
  }
  async function openPerson(id, opts) {
    await loadPersonDialog();
    const [meData, list] = await Promise.all([read('/api/me'), read('/api/admin/people')]);
    let people = list;
    PersonDialog.open(id, {people: () => people, me: () => meData.user, profileOn: !!meData.person_profile, mailOn: !!meData.email,
      page: true, reload: async () => { people = await read('/api/admin/people'); await opts.saved?.(); }, closed: opts.closed});
  }
  // The person page's admin tabs (Account, Profile, Qualifications, API keys, Aliases): the tabs of the Edit person
  // dialog shown in a card of the page (PersonDialog.attach and .show). Returns {tabs(), pending(), show(tab, target)}, or null
  // when this user may not see them; saved() runs after a change (the page reads its data again).
  async function personPage(id, {more, notices, saved}) {
    await loadPersonDialog();
    const [meData, list] = await Promise.all([read('/api/me'), read('/api/admin/people')]);
    let people = list;
    if (!PersonDialog.attach(id, {people: () => people, me: () => meData.user, profileOn: !!meData.person_profile,
      mailOn: !!meData.email, page: true, more, notices,
      reload: async () => { people = await read('/api/admin/people'); }, changed: saved})) return null;
    return {tabs: () => PersonDialog.tabs(id), pending: () => PersonDialog.pending(id), show: PersonDialog.show};
  }
  const OPEN = {project: openProject, aircraft: openAircraft, location: openLocation, person: openPerson};
  // The items of a row's ⋯ (EditDialogs.more): [[label, run, danger]]
  const MORE = {
    async project(id, opts) {
      const user = await me();
      if (!user.is_admin) return [];
      const p = (await read('/api/admin/projects')).projects.find(x => x.id === id);
      if (!p) throw new Error('No such project.');
      return projectMore(p, opts);
    },
    async location(id, opts) {
      const data = await read('/api/places');
      const p = data.places.find(x => x.id === id);
      if (!p) throw new Error('No such location.');
      Object.assign(placeContext, {operations: !!data.operations, place: p});
      return locationMore(p, opts, true);
    },
    async aircraft(id, opts) {
      const [user, data] = await Promise.all([me(), read('/api/drones')]);
      const d = data.drones.find(x => x.id === id);
      if (!d) throw new Error('No such aircraft.');
      return aircraftMore(d, !!user.is_admin, opts);
    },
    async person(id, opts) {
      await loadPersonDialog();
      return PersonDialog.more(id, opts);
    },
  };
  let rowMenuButton = null;
  function closeRowMenu() {
    $('edRowMenu')?.remove();
    rowMenuButton?.setAttribute('aria-expanded', 'false');
    rowMenuButton = null;
  }
  document.addEventListener('click', e => { if (rowMenuButton && !e.target.closest('#edRowMenu') && e.target !== rowMenuButton) closeRowMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && rowMenuButton) { rowMenuButton.focus(); closeRowMenu(); } });
  window.addEventListener('scroll', closeRowMenu, true);
  window.EditDialogs = {
    // Who sees Edit <item> (the server checks again): projects: administrators and its managers; aircraft:
    // administrators and who may edit its details; locations: administrators.
    may(kind, item, user) {
      const admin = !!user?.is_admin;
      return kind === 'project' ? admin || !!item.can_manage || item.role === 'manager'
        : kind === 'aircraft' ? admin || !!item.can_edit : kind === 'location' || kind === 'person' ? admin : false;
    },
    personPage,
    async open(kind, id, opts = {}) {
      try { await OPEN[kind](id, opts); } catch (e) {
        actDialog('Edit', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true);
      }
    },
    place: placeContext,
    // The ⋯ of a list row (Projects, Locations, Aircraft, People): the rare actions of the item's Edit dialog (Locations also
    // Edit boundary…) in a small menu under the button; a second click closes it. opts as for open(); for a person
    // also the options of PersonDialog.open (People passes them).
    async more(kind, id, button, opts = {}) {
      const again = rowMenuButton === button;
      closeRowMenu();
      if (again) return;
      try {
        const items = await MORE[kind](id, opts);
        // after the click has reached the page's own handlers, which close every menu-pop (closeMenus)
        await new Promise(resolve => setTimeout(resolve));
        if (!items.length) return;
        const r = button.getBoundingClientRect();
        document.body.insertAdjacentHTML('beforeend', `<div class="menu-pop" id="edRowMenu" role="menu" style="position:fixed;top:${r.bottom + 4}px;right:${document.documentElement.clientWidth - r.right}px">
          ${items.map(([label, , danger], i) => `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${esc(label)}</button>`).join('')}</div>`);
        button.setAttribute('aria-expanded', 'true');
        const menu = $('edRowMenu');
        menu.onclick = e => { const b = e.target.closest('[data-more]'); if (b) { closeRowMenu(); items[+b.dataset.more][1](); } };
        menu.querySelector('button')?.focus();
        rowMenuButton = button;
      } catch (e) { actDialog('Edit', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true); }
    },
    // The small Edit button of a list row (last column): a cell, empty without edit rights; more: also its ⋯.
    rowButton: (may, label, more) => `<td class="row-edit">${may ? `<button type="button" class="sec small" data-row-edit title="${esc(label)}">Edit</button>` : ''}${more
      ? ` <button type="button" class="sec small" data-row-more aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>` : ''}</td>`,
  };
})();
