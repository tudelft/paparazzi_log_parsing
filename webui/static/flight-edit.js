// Edit flight, the dialogs for one action and the ⋯ menu.

// Changes (no Edit mode): the page reads the same for everyone. "Edit flight" (only for who may change something) opens
// one dialog with every field the user may change: the entry's can_edit_* flags, the date from the log's own flag.
// Clicking such a value on the page opens the same dialog at that field. The server checks every change again.
// Re-parse and Delete are in the ⋯ menu next to it.
const sourceIds = e => [...new Set((e.sources || []).map(s => s.flight_id))];
const recordKeys = e => sourceIds(e).map(id => `log:${id}`);
const VERDICT_LABEL = {flight: 'Flight', uncertain: 'Uncertain', ground: 'Not a flight'};
let logInfo = {};  // log id -> GET /api/logs/<id> (set date, may set the date or delete, status) of this flight's logs
async function loadLogInfo() {
  const ids = [...new Set((D.entry.sources || []).map(s => s.log_id))];
  const got = await Promise.all(ids.map(id => fetch('/api/logs/' + id).then(r => r.ok ? r.json() : null).catch(() => null)));
  logInfo = Object.fromEntries(ids.map((id, i) => [id, got[i]]).filter(([, v]) => v));
  if (canDate()) renderSummary();
  paintEditButton(); paintMore();
}
const canDate = () => !!logInfo[D.log_id]?.can_edit_date;
const canReparse = () => !!(me?.is_admin || D.entry.can_edit_project);
// What the user may change; each key is a field of the Edit flight dialog.
function editable(e = D.entry) {
  return {aircraft: !!e.can_edit_comment, goal: !!e.can_edit_comment, date: canDate(), pic: !!e.can_edit_crew,
    pac: !!e.can_edit_crew, gcs: !!e.can_edit_crew, project: !!e.can_edit_project, operator: !!e.can_edit_crew,
    category: !!e.can_edit_crew, verdict: !!e.can_edit_crew && !e.manual_id, comment: !!e.can_edit_comment,
    preflight: !!e.can_edit_comment && (e.preflight == null || e.preflight === 'confirmed'),
    special: !!e.can_edit_comment && (e.preflight == null || e.preflight === 'confirmed'), tags: !!e.can_edit_comment,
    location: !!e.can_edit_comment && !!D?.location};
}
const mayEdit = key => !!D && editable()[key];
function paintEditButton() { $('editFlight').hidden = !Object.values(editable()).some(Boolean); }
// A value the user may change: clicking it (not its link) opens Edit flight at that field.
const editVal = (key, html) => mayEdit(key) ? `<span class="edit-val" data-edit-field="${key}" title="Click to change">${html}</span>` : html;

// One small confirmation dialog for the ⋯ actions.
function actionDialog(title, text, okLabel, run) {
  $('actTitle').textContent = title;
  $('actText').innerHTML = text;
  $('actError').textContent = '';
  $('actSave').textContent = okLabel;
  $('actForm').onsubmit = async event => {
    event.preventDefault();
    $('actSave').disabled = true;
    try { await run($('actError')); } finally { $('actSave').disabled = false; }
  };
  $('actDialog').showModal();
}
async function send(url, method, body, out, fallback) {
  const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
  if (!r.ok) { out.textContent = ((await r.json().catch(() => ({}))).error) || fallback; return false; }
  return true;
}
async function reloadEntry() {
  const d = await fetch(`/api/flights/${flightId}/detail`).then(r => r.json());
  D.entry = d.entry; D.previous_flight_id = d.previous_flight_id; D.next_flight_id = d.next_flight_id;
  renderSummary(); paintFlightNav(); paintEditButton(); paintMore();
}
const options = (list, selected) => list.map(([value, label]) =>
  `<option value="${esc(value)}"${String(value) === String(selected ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('');
let operators = null, authorisations = null, mayCategory = {}, aircraftChoices = null, editStart = {}, editTags = null;
// ?edit=pic (the link in the reminder email) opens Edit flight at that field, once the flight and the people are there.
function openAskedEdit() {
  const url = new URL(location.href), field = url.searchParams.get('edit');
  if (!field || !D || !people.length) return;
  url.searchParams.delete('edit');
  history.replaceState(history.state, '', url);
  if (mayEdit(field)) openEdit(field);
}

// The Edit flight dialog: only the fields the user may change, in a compact grid; Save sends what changed.
async function openEdit(focus) {
  const e = D.entry, may = editable(e);
  if (may.aircraft) aircraftChoices ||= await fetch(`/api/flights/${flightId}/aircraft-choices`).then(r => r.ok ? r.json() : {drones: []}).then(d => d.drones);
  if (may.operator) operators ||= await fetch('/api/operators').then(r => r.json()).then(d => d.operators);
  if (may.category && !authorisations) ({authorisations, may_choose_categories: mayCategory = {}} = await fetch('/api/authorisations').then(r => r.json()));
  const set = logInfo[D.log_id]?.date_override || '';
  const crewNow = role => { const u = e[role + '_user']; return u && (u.source === 'edit' || u.source === 'alias') ? u.id : ''; };
  const crewLogged = role => { const u = e[role + '_user'];
    return e[role] ? `From the log: ${e[role]}` : u && !crewNow(role) ? `${u.source === 'booking' ? 'From the booking' : 'From the log'}: ${u.display_name}${u.source === 'uploader' ? ' (uploader)' : ''}` : 'From the log: none'; };
  // the default (empty) says what the flight gets without an exception; choices that need a qualification the editor
  // lacks are disabled (the server also checks the PIC)
  const operatorDefault = e.operator_source !== 'flight' && e.operator_name
    ? `Default: ${operatorLabel({name: e.operator_name, registration: e.operator_registration})} (${OPERATOR_SOURCE[e.operator_source]})` : 'Default (slot, PIC, project, location, own)';
  const categoryDefault = e.category_source !== 'flight' && e.category
    ? `Default: ${categoryText(e)} (${CATEGORY_SOURCE[e.category_source]})` : 'Default (slot, project, location, OPEN)';
  const operatorOptions = selected => options([['', operatorDefault]], selected) + operators.map(o => {
    const blocked = o.may_choose === false && String(o.id) !== String(selected);
    return `<option value="${o.id}"${String(o.id) === String(selected) ? ' selected' : ''}${blocked ? ' disabled' : ''}>${esc(operatorLabel(o))}${blocked ? ' (qualification needed)' : ''}</option>`;
  }).join('') + NEW_OPERATOR_OPTION;
  const f = (key, label, control, wide) => may[key]
    ? `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>` : '';
  const row = (...cells) => { const shown = cells.filter(Boolean); return shown.length ? `<div class="edit-row">${shown.join('')}</div>` : ''; };
  editStart = {
    aircraft: String(e.drone_id ?? ''), goal: e.goal && e.goal !== e.goal_logged ? e.goal : '',
    date: set, pic: String(crewNow('pic')), pac: String(crewNow('pac')), gcs: String(crewNow('gcs')),
    project: String(e.project_id ?? ''), operator: String(e.operator_source === 'flight' ? e.operator_id ?? '' : ''),
    category: e.category_source === 'flight' ? categoryValue(e) : '', verdict: e.verdict_override || '', comment: e.comment || '',
    preflight: e.preflight === 'confirmed' ? '1' : '', special: e.preflight === 'confirmed' ? e.preflight_special || '' : '',
    tags: (e.tags || []).join('\n'), location: String(D.location?.place_id ?? '')};
  const projectList = projects.filter(p => p.id === e.project_id || (!p.archived && me && (me.is_admin || p.can_add))).map(p => [p.id, p.name]);
  $('editTitle').textContent = `Edit flight ${flightId}`;
  $('editWhat').textContent = `${e.aircraft || 'Flight'} · ${fmtTime(e.takeoff_utc)}${sourceIds(e).length > 1 ? ' · saved on all its recordings' : ''}`;
  $('editFields').innerHTML = [
    row(f('aircraft', 'Fleet aircraft', `<select name="aircraft">${may.aircraft ? options([['', `Automatic (by the logged name${e.aircraft_logged ? ': ' + e.aircraft_logged : ''})`],
        ...aircraftChoices.filter(d => d.status !== 'Discard' || String(d.id) === String(editStart.aircraft))
          .map(d => [d.id, d.name + (d.unique_id ? ' · ' + d.unique_id : '') + (d.status === 'Discard' ? ' · Discard' : '')])], editStart.aircraft) : ''}</select>`),
      f('goal', 'Flight goal', `<input name="goal" maxlength="300" value="${esc(editStart.goal)}" placeholder="${esc(e.goal_logged || 'From the log: none')}" title="Empty: the goal from the log">`)),
    row(f('date', 'Date (UTC)', `<input type="date" name="date" value="${esc(set || (e.takeoff_utc || '').slice(0, 10))}"
        title="${e.date_ok && !set ? 'The log has a calendar date; change it only when it is wrong' : set ? 'Set by hand; empty: back to the log' : 'This log has no usable calendar date'}">`),
      f('verdict', 'Classification', `<select name="verdict">${options([['', `Automatic (${(VERDICT_LABEL[e.verdict_auto] || 'unknown').toLowerCase()})`], ['flight', 'Flight'], ['ground', 'Not a flight']], editStart.verdict)}</select>`),
      f('preflight', 'Pre-flight inspection', `<select name="preflight" title="Confirm that the pre-flight inspection was completed (the log has no checklist)">${options([['', 'Not recorded'], ['1', 'Completed']], editStart.preflight)}</select>`)),
    row(...['pic', 'pac', 'gcs'].map(role => f(role, role === 'gcs' ? 'GCS operator' : role.toUpperCase(),
      `<select name="${role}">${options([['', crewLogged(role)], ...people.map(p => [p.id, p.display_name])], editStart[role])}</select>`))),
    row(f('project', 'Project', `<select name="project">${options([['', 'No project'], ...projectList], editStart.project)}</select>`),
      f('operator', 'Operator', `<select name="operator">${may.operator ? operatorOptions(editStart.operator) : ''}</select>`),
      f('category', 'Category', `<select name="category"><option value="">${esc(categoryDefault)}</option>${may.category ? categoryOptions(authorisations, editStart.category, mayCategory) : ''}</select>`)),
    row(f('location', 'Location', `<select name="location" title="${esc(LOCATION_HELP)}">${may.location
        ? options([['', locationDefault(e)], ...D.location.places.map(p => [p.id, p.name + (p.indoor ? ' (indoor)' : '')])], editStart.location) : ''}</select>`, true)),
    row(f('tags', 'Tags', '<div id="editTags"></div>', true)),
    row(f('special', LMRA_LABEL, `<textarea class="comment" name="special" maxlength="1000" rows="2" title="${esc(PREFLIGHT_SPECIAL_HELP)}" placeholder="Nothing special">${esc(editStart.special)}</textarea>`, true)),
    row(f('comment', 'Comment', `<textarea class="comment" name="comment" maxlength="4000" rows="3">${esc(editStart.comment)}</textarea>`, true)),
  ].join('');
  if (may.date && !set) editStart.date = $('editFields').querySelector('[name=date]').value;  // unchanged unless edited
  editTags = may.tags ? tagInput($('editTags'), {values: e.tags || []}) : null;
  const operatorSelect = $('editFields').querySelector('[name=operator]');
  if (operatorSelect) operatorSelect.onchange = () => pickNewOperator(operatorSelect, operators,
    () => { operatorSelect.innerHTML = operatorOptions(editStart.operator); }, editStart.operator);
  $('editError').textContent = '';
  $('editDialog').showModal();
  ($('editFields').querySelector(`[name=${focus}]`) || $('editFields').querySelector('select, input, textarea'))?.focus();
}
async function saveEdit(event) {
  event.preventDefault();
  const e = D.entry, value = key => key === 'tags' ? (editTags ? editTags.values.join('\n') : editStart.tags)
    : $('editFields').querySelector(`[name=${key}]`)?.value ?? editStart[key];
  const changed = Object.keys(editStart).filter(key => editable(e)[key] && value(key).trim() !== editStart[key].trim());
  for (const el of $('editFields').querySelectorAll('[data-error]')) el.textContent = '';
  $('editError').textContent = '';
  if (!changed.length) { $('editDialog').close(); return; }
  const id = key => value(key) ? +value(key) : null;
  const records = body => (out, fallback) => send('/api/logbook/records', 'PUT', {record_keys: recordKeys(e), ...body}, out, fallback);
  const each = (path, body) => async (out, fallback) => {
    for (const fid of sourceIds(e)) if (!await send(`/api/flights/${fid}/${path}`, 'PUT', body, out, fallback)) return false;
    return true;
  };
  const crew = {};
  for (const role of ['pic', 'pac', 'gcs']) if (changed.includes(role)) crew[role + '_user_id'] = id(role);
  // one request per field (the crew together); the aircraft last, as it decides the project and more
  const steps = [
    ['goal', each('goal', {goal: value('goal').trim()}), 'Could not save the goal'],
    ['comment', each('comment', {comment: value('comment').trim()}), 'Could not save the comment'],
    ['tags', each('tags', {tags: value('tags') ? value('tags').split('\n') : []}), 'Could not save the tags'],
    ['location', each('location', {place_id: id('location')}), 'Could not save the location'],
    [Object.keys(crew).length ? Object.keys(crew)[0].replace('_user_id', '') : null,
      (out, fallback) => send('/api/flights/crew', 'PUT', {flight_ids: sourceIds(e), ...crew}, out, fallback), 'Could not save the crew'],
    ['project', each('project', {project_id: id('project')}), 'Could not save the project'],
    ['operator', records({operator_id: id('operator')}), 'Could not save the operator'],
    ['category', records(categoryChoice(value('category'))), 'Could not save the category'],
    ['verdict', records({verdict: value('verdict') || null}), 'Could not save the classification'],
    [changed.includes('preflight') ? 'preflight' : 'special', each('preflight', {completed: value('preflight') === '1', special: value('special').trim()}),
      'Could not save the pre-flight inspection'],
    ['date', (out, fallback) => send(`/api/logs/${D.log_id}/date`, 'PUT', {date_override: value('date') || null}, out, fallback), 'Could not save the date'],
    ['aircraft', (out, fallback) => send(`/api/flights/${flightId}/aircraft`, 'PUT', {drone_id: id('aircraft')}, out, fallback), 'Could not save the aircraft'],
  ].filter(([key]) => key && changed.includes(key));
  if (changed.includes('special') && value('preflight') !== '1') {
    $('editFields').querySelector('[data-error="special"]').textContent = 'Set the pre-flight inspection to Completed to save the LMRA.';
    return;
  }
  $('editSave').disabled = true;
  let failed = 0;
  try {
    for (const [key, run, fallback] of steps) {
      const out = $('editFields').querySelector(`[data-error="${key}"]`) || $('editError');
      if (!await run(out, fallback)) failed++;
    }
  } finally { $('editSave').disabled = false; }
  if (failed) { $('editError').textContent = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; await reloadEntry(); return; }
  if (changed.includes('tags')) tagCatalog(true);  // a new tag is in the list next time
  // times or aircraft move, or the track without GPS is drawn elsewhere (its location, or its project's default)
  if (['date', 'aircraft', ...(D.track_origin ? ['location', 'project'] : [])].some(key => changed.includes(key))) { location.reload(); return; }
  $('editDialog').close();
  await reloadEntry();
}
$('editForm').onsubmit = saveEdit;
$('editFlight').onclick = () => openEdit();
document.addEventListener('click', event => {
  const value = event.target.closest('[data-edit-field]');
  if (!value || event.target.closest('a, button') || !D) return;
  openEdit(value.dataset.editField);
});

// ⋯ next to the downloads: Re-parse (who may change this flight) and Delete (who may delete the log) per recording.
function paintMore() {
  const sources = D.entry.sources || [], several = new Set(sources.map(s => s.log_id)).size > 1, seen = new Set(), items = [];
  for (const s of sources) {
    if (seen.has(s.log_id)) continue;
    seen.add(s.log_id);
    const what = several ? ' ' + (TYPE[s.log_type] || s.log_type) : ' log';
    if (canReparse()) items.push(`<button type="button" class="ext-item" role="menuitem" data-more="reparse" data-log="${s.log_id}" title="${esc(s.log_name)}">Re-parse${esc(what)}…</button>`);
    const kept = logInfo[s.log_id]?.kept_until;
    if (logInfo[s.log_id]?.can_delete) items.push(kept && !me?.is_admin
      ? `<button type="button" class="ext-item" role="menuitem" disabled title="Kept until ${esc(kept)}. Flight records are kept for the retention period (EU 2019/947: 3 years); an administrator can hide its flights in the Logbook, or delete it with a reason">Delete${esc(what)}…</button>`
      : `<button type="button" class="ext-item danger-item" role="menuitem" data-more="delete" data-log="${s.log_id}" title="${esc(s.log_name)}">Delete${esc(what)}…</button>`);
  }
  $('moreMenu').innerHTML = items.join('');
  $('moreWrap').hidden = !items.length;
}
function closeMore() { $('moreMenu').hidden = true; $('moreBtn').setAttribute('aria-expanded', 'false'); }
$('moreBtn').onclick = event => {
  event.stopPropagation();
  const open = $('moreMenu').hidden;
  $('moreMenu').hidden = !open;
  $('moreBtn').setAttribute('aria-expanded', String(open));
  if (open) {  // under the button, right-aligned with it (the tab row scrolls sideways, so the menu is outside it)
    const r = $('moreBtn').getBoundingClientRect(), menu = $('moreMenu');
    menu.style.top = `${r.bottom + scrollY + 6}px`;
    menu.style.left = `${Math.max(8, r.right + scrollX - menu.offsetWidth)}px`;
  }
  if (open) $('moreMenu').querySelector('button')?.focus();
};
document.addEventListener('click', event => { if (!event.target.closest('#moreWrap, #moreMenu')) closeMore(); });
addEventListener('resize', closeMore);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('moreMenu').hidden) { closeMore(); $('moreBtn').focus(); }
});
$('moreMenu').onclick = event => {
  const item = event.target.closest('[data-more]');
  if (!item) return;
  closeMore();
  const logId = +item.dataset.log, source = D.entry.sources.find(s => s.log_id === logId);
  const name = esc(source?.log_name || 'this log');
  if (item.dataset.more === 'reparse') {
    actionDialog('Re-parse log', `<p style="margin:0">Parse <b>${name}</b> again with the current parser. Its flights keep their numbers
      when their takeoff stays within a minute; changes made here stay. The page reloads when it is done.</p>`, 'Re-parse', async out => {
      if (!await send(`/api/logs/${logId}/reparse`, 'POST', null, out, 'Could not queue the log')) return;
      out.textContent = 'Queued; waiting for the parser…';
      for (let i = 0; i < 300; i++) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        const status = (await fetch('/api/logs/' + logId).then(r => r.ok ? r.json() : null).catch(() => null))?.status;
        if (status === 'done' || status === 'error') { location.reload(); return; }
      }
      out.textContent = 'Still parsing; reload the page later.';
    });
  } else {
    const kept = logInfo[logId]?.kept_until;  // within the retention period: only administrators, with a reason
    actionDialog('Delete log', `<p style="margin:0">Delete <b>${name}</b>, its files and the flights parsed from it? This cannot be undone.</p>`
      + (kept ? `<p>Its flights are kept until <b>${esc(kept)}</b> (retention period). Hiding them in the Logbook keeps the record;
        to delete it anyway, give the reason. It is kept with a copy of the log's details.</p>
        <label class="field">Reason<textarea id="deleteReason" class="comment" rows="2" maxlength="1000" required minlength="5"></textarea></label>` : ''), 'Delete', async out => {
      const body = kept ? {reason: $('deleteReason').value.trim()} : null;
      if (await send(`/api/logs/${logId}`, 'DELETE', body, out, 'Could not delete the log')) location.href = '/';
    });
  }
};
