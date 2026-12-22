// The Edit aircraft dialog and its rare actions. From edit-*.js: EditServer, EditFrame.
window.EditAircraft = (() => {
  const $ = id => document.getElementById(id);
  const {read, call, me} = EditServer;
  const {mount, editDialog, actDialog, field, val, done} = EditFrame;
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
  return {openAircraft, aircraftMore};
})();
