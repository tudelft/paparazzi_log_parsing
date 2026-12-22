// The members in the Edit project dialog: their access, removing (undone with ↺ until Save) and adding by a search.
// From edit-*.js: EditServer.
window.EditProjectMembers = (() => {
  const $ = id => document.getElementById(id);
  const MAX_MATCHES = 12;
  const ACCESS = [['view', 'See'], ['add', 'See, upload'], ['edit', 'See, upload, edit'],
    ['full', 'See, upload, edit, delete'], ['manager', 'Manager']];
  const ACCESS_HELP = 'Edit: change comments, crew and other details of the flights, logs and paper records of this '
    + 'project. Delete: also delete them. Manager: also manages the members and decides on aircraft requests of this '
    + 'project, and edits the details of its aircraft (only administrators appoint managers).';

  const FIELDS = `<h4>Members</h4>
    <div class="member-rows" id="memberRows"></div>
    <div class="member-add"><input type="search" id="memberSearch" autocomplete="off"
      placeholder="Add a member: search name, username or alias"></div>
    <div class="member-matches" id="memberMatches"></div>
    <p class="mute" style="font-size:12px;margin:4px 0 0">${esc(ACCESS_HELP)}</p>
    <span class="field-error" data-error="members"></span>`;

  // ---- HTML of a row: {userId, name, role, savedRole}; role '' is removed, savedRole '' is new

  function accessHtml(row, index, isAdmin, isLocked) {
    if (!row.role) return '<span class="mute">removed</span>';
    const options = ACCESS
      .filter(([role]) => role !== 'manager' || isAdmin || row.savedRole === 'manager')
      .map(([role, label]) => `<option value="${role}"${role === row.role ? ' selected' : ''}>${label}</option>`);
    const locked = isLocked ? ' disabled title="Only administrators change a manager"' : '';
    return `<select data-i="${index}" aria-label="Access of ${esc(row.name)}"${locked}>${options.join('')}</select>`;
  }

  function removeHtml(row, index) {
    const [verb, title, sign] = row.role ? ['Remove', 'Remove from the project', '×'] : ['Keep', 'Undo', '↺'];
    return `<button type="button" class="sec" data-x="${index}" aria-label="${verb} ${esc(row.name)}"
      title="${title}">${sign}</button>`;
  }

  function rowHtml(row, index, isAdmin) {
    const isLocked = !isAdmin && row.savedRole === 'manager';  // only administrators change a manager
    const newMark = row.savedRole ? '' : ' <span class="mute">(new)</span>';
    return `<div class="member-row${row.role ? '' : ' removed'}">
      <span title="${esc(row.name)}">${esc(row.name)}${newMark}</span>
      ${accessHtml(row, index, isAdmin, isLocked)}
      ${isLocked ? '<span></span>' : removeHtml(row, index)}</div>`;
  }

  const nameOf = user => user.display_name || user.username;

  function isMatch(user, search) {
    const names = [user.display_name, user.username, ...(user.aliases || [])].filter(Boolean);
    return names.some(name => name.toLocaleLowerCase().includes(search));
  }

  // ---- The members of one project while its dialog is open

  // users: who can be added. Gives attach() (after FIELDS is on the page), paint() and save(errorElement): the number
  // of changes that failed.
  function create({project, users, isAdmin}) {
    let rows = (project.members || []).map(member => ({
      userId: member.user_id,
      name: nameOf(member),
      role: member.role,
      savedRole: member.role,
    }));

    function paint() {
      $('memberRows').innerHTML = rows.map((row, index) => rowHtml(row, index, isAdmin)).join('')
        || '<p class="mute" style="margin:6px 8px">No members yet.</p>';
    }

    function matches(search) {
      const present = new Set(rows.map(row => row.userId));
      const canAdd = user => !user.is_external && user.is_active && !present.has(user.id);
      return users.filter(user => canAdd(user) && isMatch(user, search)).slice(0, MAX_MATCHES);
    }

    function paintMatches() {
      const search = $('memberSearch').value.trim().toLocaleLowerCase();
      if (!search) {
        $('memberMatches').innerHTML = '';
        return;
      }
      const buttons = matches(search).map(user =>
        `<button type="button" class="sec" data-add="${user.id}">+ ${esc(nameOf(user))}</button>`);
      $('memberMatches').innerHTML = buttons.join('') || '<span class="mute">No eligible people match.</span>';
    }

    function changeAccess(event) {
      const select = event.target.closest('[data-i]');
      if (select) rows[Number(select.dataset.i)].role = select.value;
    }

    function removeOrKeep(event) {
      const button = event.target.closest('[data-x]');
      if (!button) return;
      const index = Number(button.dataset.x);
      const row = rows[index];
      if (!row.savedRole) rows.splice(index, 1);
      else row.role = row.role ? '' : row.savedRole;
      paint();
    }

    function add(event) {
      const button = event.target.closest('[data-add]');
      if (!button) return;
      const user = users.find(other => other.id === Number(button.dataset.add));
      rows.push({userId: user.id, name: nameOf(user), role: 'view', savedRole: ''});
      $('memberSearch').value = '';
      paint();
      paintMatches();
      $('memberSearch').focus();
    }

    function attach() {
      paint();
      $('memberRows').onchange = changeAccess;
      $('memberRows').onclick = removeOrKeep;
      $('memberSearch').oninput = paintMatches;
      $('memberMatches').onclick = add;
    }

    async function save(errorElement) {
      let failed = 0;
      for (const row of rows.filter(other => other.role !== other.savedRole)) {
        const body = {user_id: row.userId, role: row.role};
        const isSaved = await EditServer.send('PUT', `/api/projects/${project.id}/members`, body, errorElement);
        if (isSaved) row.savedRole = row.role;
        else failed++;
      }
      rows = rows.filter(row => row.role || row.savedRole);
      return failed;
    }

    return {attach, paint, save};
  }

  return {FIELDS, create};
})();
