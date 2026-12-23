// The Edit aircraft dialog. Administrators: every field; project managers and the aircraft's manager: the details
// (status, manager, current user, comments, 3D model).
// From edit-*.js: EditServer, EditFrame, EditAircraftPeople, EditAircraftModel, EditAircraftPeriods,
// EditAircraftActions.
window.EditAircraft = (() => {
  const $ = id => document.getElementById(id);
  const {control, fieldHtml} = EditFrame;
  const STATUSES = ['Ready', 'Maintenance', 'Development', 'Discard'];
  // The fields saved together, by their name; Manager goes with its account
  const PLAIN_FIELDS = ['name', 'unique_id', 'status', 'current_user', 'comments', 'model_3d'];

  async function readAll(id) {
    EditFrame.addToPage();  // the name lists are in it
    const [user, data] = await Promise.all([
      EditServer.user(),
      EditServer.read('/api/drones'),
      EditAircraftPeople.load(),
    ]);
    return {
      isAdmin: !!user.is_admin,
      projects: data.projects || [],
      aircraft: data.drones.find(other => other.id === id),
    };
  }

  async function actions(id, options) {
    const [user, data] = await Promise.all([EditServer.user(), EditServer.read('/api/drones')]);
    const aircraft = data.drones.find(other => other.id === id);
    if (!aircraft) throw new Error('No such aircraft.');
    return EditAircraftActions.list(aircraft, !!user.is_admin, options);
  }

  // ---- The fields

  function statusField(aircraft) {
    const options = STATUSES.map(status =>
      `<option${status === aircraft.status ? ' selected' : ''}>${status}</option>`);
    return fieldHtml('status', 'Status', `<select name="status">
      <option value="">—</option>${options.join('')}</select>`);
  }

  const identityFields = aircraft => `
    ${fieldHtml('name', 'Name', `<input name="name" value="${esc(aircraft.name)}" required maxlength="80"
      title="Renaming keeps the old name as an alias, so existing logs still match">`)}
    ${fieldHtml('unique_id', 'Serial', `<input name="unique_id" value="${esc(aircraft.unique_id || '')}" required
      maxlength="40">`)}`;

  const detailFields = aircraft => `
    ${statusField(aircraft)}
    ${fieldHtml('manager', 'Manager', `<input name="manager" value="${esc(aircraft.manager || '')}"
      data-pid="${aircraft.manager_id || ''}" list="edManagerNames" maxlength="80" autocomplete="off"
      ${aircraft.manager_id ? 'required' : ''} title="The responsible person: pick a registered person">`)}
    ${fieldHtml('current_user', 'Current user', `<input name="current_user"
      value="${esc(aircraft.current_user || '')}" list="edPeopleNames" maxlength="80" autocomplete="off">`)}
    ${fieldHtml('comments', 'Comments', `<textarea name="comments" maxlength="400"
      rows="2">${esc(aircraft.comments || '')}</textarea>`, true)}
    ${EditAircraftModel.fieldHtml(aircraft)}`;

  function aliasField({aliases}) {
    const names = aliases || [];
    const control = `<textarea name="aliases" rows="3">${esc(names.join('\n'))}</textarea>`;
    return EditFrame.foldHtml('Aliases', `· ${names.length || 'none'}`,
      fieldHtml('aliases', 'Names in logs, one per line', control, true));
  }

  const fieldsHtml = ({aircraft, isAdmin, projects}) => `<div class="edit-grid">
    ${isAdmin ? identityFields(aircraft) : ''}
    ${detailFields(aircraft)}
    ${isAdmin ? aliasField(aircraft) + EditAircraftPeriods.fieldHtml(aircraft, projects) : ''}
    </div>`;

  // ---- What is filled in

  // One alias per line, without empty lines and doubles
  function readAliases() {
    const lines = control('aliases').value.split('\n').map(line => line.trim());
    return [...new Set(lines.filter(Boolean))];
  }

  // {field: value} of the fields this user sees; the periods as JSON
  function values() {
    const now = {};
    for (const key of [...PLAIN_FIELDS, 'manager']) {
      if (control(key)) now[key] = control(key).value.trim();
    }
    if (control('aliases')) now.aliases = readAliases();
    if ($('editPeriods')) now.periods = JSON.stringify(EditAircraftPeriods.read());
    return now;
  }

  // The typed aliases with what the server changed during the save. A rename keeps the old name as an alias and removes
  // the new name from the aliases; without this the next Save would undo that.
  function mergedAliases(typed, saved) {
    const {oldAliases, values: {aliases}} = typed;
    const kept = aliases.filter(alias => saved.aliases.includes(alias) || !oldAliases.includes(alias));
    const added = saved.aliases.filter(alias => !oldAliases.includes(alias) && !aliases.includes(alias));
    return [...kept, ...added];
  }

  // After a partial failure: what was typed, over the saved state
  function putBack(typed, saved, projects) {
    for (const [key, value] of Object.entries(typed.values)) {
      const element = control(key);
      if (element) element.value = key === 'aliases' ? mergedAliases(typed, saved).join('\n') : value;
    }
    control('manager').dataset.pid = typed.managerId;  // the account of the typed name
    if (typed.values.periods) EditAircraftPeriods.write(JSON.parse(typed.values.periods), projects);
    for (const [key, text] of typed.errors) {
      const element = $('edFields').querySelector(`[data-error="${key}"]`);
      if (element) element.textContent = text;
    }
    $('edError').textContent = typed.message;
  }

  // ---- Save. Each part gives the number of changes that failed; before and now are values()

  const isChanged = (key, before, now) => key in now && JSON.stringify(now[key]) !== JSON.stringify(before[key]);

  async function saveFields(aircraft, before, now, errorAt) {
    const body = {};
    for (const key of PLAIN_FIELDS) {
      if (isChanged(key, before, now)) body[key] = now[key];
    }
    if (isChanged('manager', before, now)) {
      const accountId = control('manager').dataset.pid;
      body.manager = now.manager;
      body.manager_id = accountId ? Number(accountId) : null;
    }
    const [firstKey] = Object.keys(body);
    if (!firstKey) return 0;
    return await EditServer.send('PUT', '/api/drones/' + aircraft.id, body, errorAt(firstKey)) ? 0 : 1;
  }

  async function saveAliases(aircraft, before, now, errorAt) {
    if (!isChanged('aliases', before, now)) return 0;
    const url = '/api/admin/drone-aliases';
    const removed = before.aliases.filter(alias => !now.aliases.includes(alias));
    const added = now.aliases.filter(alias => !before.aliases.includes(alias));
    let failed = 0;
    for (const alias of removed) {
      if (!await EditServer.send('DELETE', url, {alias}, errorAt('aliases'))) failed++;
    }
    for (const alias of added) {
      if (!await EditServer.send('POST', url, {drone_id: aircraft.id, alias}, errorAt('aliases'))) failed++;
    }
    return failed;
  }

  async function savePeriods(aircraft, before, now, errorAt) {
    if (!isChanged('periods', before, now)) return 0;
    const body = {periods: JSON.parse(now.periods)};
    const url = `/api/admin/drones/${aircraft.id}/projects`;
    return await EditServer.send('PUT', url, body, errorAt('periods')) ? 0 : 1;
  }

  // Shows the dialog again with the saved state as the new starting point, and what was typed
  function reopen(id, options, before, now, failed) {
    const errorElements = [...$('edFields').querySelectorAll('[data-error]')];
    const typed = {
      values: now,
      oldAliases: before.aliases,
      managerId: control('manager').dataset.pid,
      errors: errorElements.map(element => [element.dataset.error, element.textContent]),
      message: EditFrame.failedText(failed),
    };
    return open(id, {...options, focus: null}, typed);
  }

  // ---- The dialog

  function whatText(aircraft) {
    const count = aircraft.log_count;
    return `${aircraft.unique_id || 'No serial'} · ${count} log${count === 1 ? '' : 's'}`;
  }

  // typed: only after a partial failure (reopen)
  async function open(id, options, typed) {
    const data = await readAll(id);
    const {aircraft, isAdmin, projects} = data;
    if (!aircraft || !(isAdmin || aircraft.can_edit)) throw new Error('You cannot edit this aircraft.');
    let before = null;  // the values when the dialog opened
    EditFrame.open({
      title: `Edit aircraft ${aircraft.name}`,
      what: whatText(aircraft),
      fields: fieldsHtml(data),
      focus: options.focus === 'periods' ? null : options.focus,
      actions: EditAircraftActions.list(aircraft, isAdmin, options),
      attach() {
        EditAircraftModel.attach(aircraft, {
          saved: value => { before.model_3d = value; },
          closed: () => EditFrame.notify(options, 'saved'),
        });
        EditAircraftPeople.attach();
        if (isAdmin) EditAircraftPeriods.attach(projects);
        before = values();
        if (typed) putBack(typed, before, projects);
        if (options.focus === 'periods') EditAircraftPeriods.focus();
      },
      async save(errorAt) {
        const now = values();
        const failed = await saveFields(aircraft, before, now, errorAt)
          + await saveAliases(aircraft, before, now, errorAt)
          + await savePeriods(aircraft, before, now, errorAt);
        EditFrame.notify(options, 'saved');
        if (failed) await reopen(id, options, before, now, failed);
        return failed;
      },
    });
  }

  return {actions, open};
})();
