// The Edit project dialog. Administrators: name, description, operator, category, default location and members,
// Delete… and (⋯) Archive or Unarchive; managers: the default location and the members (only administrators appoint
// managers).
// The flight defaults (operator, category, default location) fold away, open when one is set: many projects have no
// flights (GitHub teams, courses, operations).
// From edit-*.js: EditServer, EditFrame, EditProjectMembers.
window.EditProject = (() => {
  const {control, fieldHtml} = EditFrame;
  const ORIGIN_HELP = 'Flights of this project without GPS take off and land here in the logbook, and their local '
    + 'position (motion capture, simulation) is drawn on the map from the centre of this location, without rotation. '
    + 'A flight can choose another location (Edit flight).';
  const MANAGER_NOTE = 'You manage this project: you change its default location and members (only administrators '
    + 'appoint managers).';

  // ---- Rare actions

  const adminUrl = project => `/api/admin/projects/${project.id}`;

  function askArchive(project, options) {
    EditFrame.act('Archive project', `<p style="margin:0">Archive <b>${esc(project.name)}</b>? It keeps its flights,
      logs and members, and stays on its page and under Archived on Projects, but is no longer offered when choosing a
      project. Unarchive it there at any time.</p>`,
      'Archive project',
      out => EditFrame.sendAndNotify(options, 'saved', 'PUT', adminUrl(project), {archived: true}, out));
  }

  function askDelete(project, options) {
    EditFrame.act('Delete project', `<p style="margin:0">Delete <b>${esc(project.name)}</b>? Its logs stay, but they no
      longer belong to a project. Its members lose this access.</p>`,
      'Delete project',
      out => EditFrame.sendAndNotify(options, 'deleted', 'DELETE', adminUrl(project), null, out),
      true);
  }

  const unarchive = (project, options) =>
    EditFrame.sendAndNotify(options, 'saved', 'PUT', adminUrl(project), {archived: false});

  function actionsOf(project, options) {
    if (project.archived) return [['Unarchive project', () => unarchive(project, options)]];
    return [['Archive project…', () => askArchive(project, options)]];
  }

  async function actions(id, options) {
    const user = await EditServer.user();
    if (!user.is_admin) return [];
    const {projects} = await EditServer.read('/api/admin/projects');
    const project = projects.find(other => other.id === id);
    if (!project) throw new Error('No such project.');
    return actionsOf(project, options);
  }

  // ---- What the dialog shows

  // Every project, the locations and who can be a member, for an administrator
  async function readAsAdmin() {
    const [{projects, places = []}, {users}] = await Promise.all([
      EditServer.read('/api/admin/projects'),
      EditServer.read('/api/admin/people'),
    ]);
    return {projects, places, users};
  }

  async function readAsManager() {
    const projects = await EditServer.read('/api/projects');
    const people = await EditServer.read('/api/people');
    return {projects, users: people.map(user => ({...user, is_active: true}))};
  }

  async function readAll(id) {
    const user = await EditServer.user();
    const isAdmin = !!user.is_admin;
    const {projects, places, users} = isAdmin ? await readAsAdmin() : await readAsManager();
    const {operators} = await EditServer.read('/api/operators');
    const {authorisations} = await EditServer.read('/api/authorisations');
    const project = projects.find(other => other.id === id && (isAdmin || other.can_manage));
    if (!project) throw new Error('You cannot edit this project.');
    // a manager chooses from the locations they may see, an administrator from all
    const origin = isAdmin ? {places, place_id: project.track_origin_place_id}
      : await EditServer.read(`/api/projects/${project.id}/track-origin`);
    return {project, isAdmin, users, operators, authorisations, origin};
  }

  // ---- The fields

  const optionHtml = (value, label, isSelected) =>
    `<option value="${value}"${isSelected ? ' selected' : ''}>${label}</option>`;

  function originField({origin}) {
    const options = origin.places.map(place =>
      optionHtml(place.id, esc(place.name) + (place.indoor ? ' (indoor)' : ''), place.id === origin.place_id));
    return fieldHtml('origin', 'Default location (no GPS)', `<select name="origin" title="${esc(ORIGIN_HELP)}">
      <option value="">None</option>${options.join('')}</select>`);
  }

  function operatorOptions({operators, project}) {
    const options = operators.map(operator =>
      optionHtml(operator.id, esc(operatorLabel(operator)), operator.id === project.operator_id));
    return `<option value="">No preference: the location's, else our own</option>${options.join('')}`
      + NEW_OPERATOR_OPTION;
  }

  const operatorField = data =>
    fieldHtml('operator', 'Operator of its flights', `<select name="operator">${operatorOptions(data)}</select>`);

  const categoryField = ({authorisations, project}) =>
    fieldHtml('category', 'Category of its flights', `<select name="category">
      <option value="">No preference: the location's, else OPEN</option>
      ${categoryOptions(authorisations, categoryValue(project))}</select>`);

  function hasDefaults({project, isAdmin, origin}) {
    if (!isAdmin) return origin.place_id != null;
    return !!(project.operator_id || categoryValue(project) || project.track_origin_place_id);
  }

  const defaultsHtml = data => `<details class="flight-defaults"${hasDefaults(data) ? ' open' : ''}>
    <summary>Flight defaults</summary>
    <div class="edit-grid two">
      ${data.isAdmin ? operatorField(data) + categoryField(data) : ''}
      ${originField(data)}
    </div></details>`;

  const nameFields = project => `<div class="edit-grid two">
    ${fieldHtml('name', 'Name', `<input name="name" required maxlength="80" value="${esc(project.name)}">`, true)}
    ${fieldHtml('description', 'Description', `<input name="description" maxlength="300"
      value="${esc(project.description || '')}"
      placeholder="What the project is, e.g. course, operations, GitHub access">`, true)}
    </div>`;

  // ---- Save

  const idOrNull = value => value ? Number(value) : null;

  // Only what changed
  function changedFields(project) {
    const body = {};
    const name = control('name').value.trim();
    const description = control('description').value.trim();
    const operator = control('operator').value;
    const category = control('category').value;
    const origin = control('origin').value;
    if (name !== project.name) body.name = name;
    if (description !== (project.description || '')) body.description = description;
    if (operator !== String(project.operator_id ?? '')) body.operator_id = idOrNull(operator);
    if (category !== categoryValue(project)) Object.assign(body, categoryChoice(category));
    if (origin !== String(project.track_origin_place_id ?? '')) body.track_origin_place_id = idOrNull(origin);
    return body;
  }

  // True unless a change failed
  async function saveFields({project, isAdmin, origin}, errorAt) {
    if (isAdmin) {
      const body = changedFields(project);
      return !Object.keys(body).length || EditServer.send('PUT', adminUrl(project), body, errorAt('name'));
    }
    const place = control('origin').value;
    if (place === String(origin.place_id ?? '')) return true;
    const url = `/api/projects/${project.id}/track-origin`;
    return EditServer.send('PUT', url, {place_id: idOrNull(place)}, errorAt('origin'));
  }

  // New operator… in the list opens a dialog of its own (theme.js)
  function attachOperator(data) {
    const select = control('operator');
    const refill = () => { select.innerHTML = operatorOptions(data); };
    const saved = String(data.project.operator_id ?? '');
    select.onchange = () => pickNewOperator(select, data.operators, refill, saved);
  }

  async function open(id, options) {
    const data = await readAll(id);
    const {project, isAdmin} = data;
    const members = EditProjectMembers.create(data);
    EditFrame.open({
      title: `Edit project ${project.name}`,
      what: isAdmin ? '' : MANAGER_NOTE,
      fields: (isAdmin ? nameFields(project) : '') + defaultsHtml(data) + EditProjectMembers.FIELDS,
      focus: options.focus === 'members' ? 'memberSearch' : options.focus,
      actions: isAdmin ? actionsOf(project, options) : [],
      remove: isAdmin && (() => askDelete(project, options)),
      attach() {
        members.attach();
        if (isAdmin) attachOperator(data);
      },
      async save(errorAt) {
        const areFieldsSaved = await saveFields(data, errorAt);
        const failed = (areFieldsSaved ? 0 : 1) + await members.save(errorAt('members'));
        if (failed) members.paint();
        EditFrame.notify(options, 'saved');
        return failed;
      },
    });
  }

  return {actions, open};
})();
