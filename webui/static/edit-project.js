// The Edit project dialog and its rare actions. From edit-*.js: EditServer, EditFrame.
window.EditProject = (() => {
  const $ = id => document.getElementById(id);
  const {read, call, me} = EditServer;
  const {editDialog, actDialog, field, val, done} = EditFrame;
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
  return {openProject, projectMore};
})();
