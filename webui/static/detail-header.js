// The header of the page of an item: the link to its list, the name with chips, Edit <item> for who may change it, and
// View as on the page of a person.
// From detail-state.js: DetailState, $. From edit-dialogs.js: EditDialogs. From the theme: esc.
window.DetailHeader = (() => {
  const state = DetailState;

  const KINDS = {
    people: {label: 'Person', list: '/people', listLabel: 'People'},
    aircraft: {label: 'Aircraft', list: '/aircraft', listLabel: 'Aircraft'},
    projects: {label: 'Project', list: '/projects', listLabel: 'Projects'},
    locations: {label: 'Location', list: '/locations', listLabel: 'Locations'},
  };

  const PROJECT_ROLES = {
    view: 'See logs',
    add: 'Add logs',
    edit: 'See, add and edit',
    full: 'See, add, edit and delete',
    manager: 'Manager',
  };

  // ---- Chips

  const chipHtml = (text, className = '') => `<span class="chip${className}">${esc(text)}</span>`;

  // How the person signs in (sign_in_label in app.py), not how the account was made; a deactivated one cannot
  function signInChip(person) {
    if (!person.is_active) return chipHtml('Deactivated');
    if (!person.sign_in) return '';
    const isPending = ['Not active yet', 'No sign-in yet'].includes(person.sign_in);
    return chipHtml(person.sign_in, isPending ? ' pending' : '');
  }

  function projectRoleChip(project) {
    if (!project.role) return '';
    return chipHtml(state.data.all ? 'Admin' : PROJECT_ROLES[project.role] || project.role);
  }

  function openIssuesChip({open_issues: count}) {
    if (!count) return '';
    return chipHtml(`${count} open issue${count > 1 ? 's' : ''}`, ' pending');
  }

  const CHIPS = {
    people: person => [person.is_admin ? chipHtml('Admin') : '', signInChip(person)],
    aircraft: aircraft => [
      aircraft.unique_id ? chipHtml(aircraft.unique_id) : '',
      aircraft.status ? chipHtml(aircraft.status) : '',
      openIssuesChip(aircraft),
    ],
    projects: project => [projectRoleChip(project), project.archived ? chipHtml('Archived') : ''],
    locations: place => [chipHtml(place.indoor ? 'Indoor' : 'Outdoor')],
  };

  // ---- Edit <item>

  // What the Edit dialog changes, '' for who may not. People: each admin tab has its own Edit button instead
  // (detail-person-tabs.js).
  function editableKind(item) {
    const isAdmin = !!state.data.all;
    if (state.kind === 'projects' && (isAdmin || item.role === 'manager')) return 'project';
    if (state.kind === 'aircraft' && (isAdmin || item.can_edit)) return 'aircraft';
    if (state.kind === 'locations' && isAdmin) return 'location';
    return '';
  }

  function drawEditButton(item, onSaved) {
    const button = $('editItemBtn');
    const kind = editableKind(item);
    button.hidden = !kind;
    if (!kind) return;
    button.textContent = `Edit ${kind}`;
    button.onclick = () => EditDialogs.open(kind, state.itemId, {
      saved: onSaved,
      deleted: () => location.replace(KINDS[state.kind].list),
    });
  }

  // ---- The header

  // onSaved(): after a change in the Edit dialog
  function draw(onSaved) {
    const {item, all: isAdmin} = state.data;
    const {label, list, listLabel} = KINDS[state.kind];
    document.title = `${item.name} · ${label}`;
    $('title').textContent = label;
    $('name').textContent = item.name;
    $('crumb').textContent = listLabel;
    $('crumb').href = list;
    $('chips').innerHTML = CHIPS[state.kind](item).filter(Boolean).join(' ');
    $('itemDescription').textContent = item.description || '';
    $('itemDescription').hidden = !item.description;
    $('scope').textContent = isAdmin ? '' : 'Only flights and log files you have access to are counted.';
    $('viewAsBtn').hidden = !(state.kind === 'people' && item.can_view_as);
    drawEditButton(item, onSaved);
  }

  $('viewAsBtn').onclick = async () => {
    $('viewAsBtn').disabled = true;
    const response = await fetch(`/api/view-as/${state.itemId}`, {method: 'POST'});
    if (response.ok) {
      location.href = '/';
      return;
    }
    $('viewAsBtn').disabled = false;
    const answer = await response.json().catch(() => ({}));
    $('err').textContent = answer.error || `Could not view as this person (${response.status}).`;
  };

  return {draw};
})();
