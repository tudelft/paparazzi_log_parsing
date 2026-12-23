// The columns of the projects table: which are shown, how they sort and what their cells show.
// From projects-state.js: ProjectsState. From the theme: CATEGORY_LABELS, esc, operatorLabel, Times. From
// edit-dialogs.js: EditDialogs.
window.ProjectsColumns = (() => {
  const state = ProjectsState;

  // Project access, each level including the ones before it (role names as stored)
  const ACCESS_LABELS = {
    view: 'See',
    add: 'See, upload',
    edit: 'See, upload, edit',
    full: 'See, upload, edit, delete',
    manager: 'Manager',
  };
  const ACCESS_HELP = 'Edit: change comments, crew and other details of the flights, logs and paper records of this '
    + 'project. Delete: also delete them. Manager: also manages the members and decides on aircraft requests of this '
    + 'project, and edits the details of its aircraft (only administrators appoint managers).';
  const NONE = '<span class="mute">—</span>';

  // ---- Project, with its operator and category, when set, as small tags after the name

  function operatorText(project) {
    const operator = state.operators.find(item => item.id === project.operator_id);
    return operator ? operatorLabel(operator) : '';
  }

  function categoryText(project) {
    const labelOf = category => CATEGORY_LABELS[category] || category;
    if (!project.authorisation_id) return project.category ? labelOf(project.category) : '';
    const authorisation = state.authorisations.find(item => item.id === project.authorisation_id);
    return authorisation ? `${labelOf(authorisation.category)} · ${authorisation.name}` : 'Authorisation';
  }

  function tagHtml(what, text) {
    return text ? `<span class="name-tag" title="${esc(`${what}: ${text}`)}">${esc(text)}</span>` : '';
  }

  // The name is no separate target: a plain-looking link to the same page as the row (keyboard, open in new tab)
  function nameCell(project) {
    const {id, name, archived} = project;
    const tags = tagHtml('Archived', archived ? 'Archived' : '')
      + tagHtml('Operator', operatorText(project))
      + tagHtml('Category', categoryText(project));
    return `<td title="${esc(name)}"><a class="plain" href="/projects/${id}">${esc(name)}</a>${tags}</td>`;
  }

  function descriptionCell({description}) {
    return `<td title="${esc(description || '')}">${description ? esc(description) : NONE}</td>`;
  }

  // ---- Members: one list; administrators see the managers first, in bold

  const SHOWN_NAMES = 5;  // then +N; all of them on hover

  const nameOf = member => member.display_name || member.username;
  const memberNames = project => (project.members || []).map(nameOf);

  function membersCell(project) {
    const managers = state.isAdmin()
      ? (project.members || []).filter(member => member.role === 'manager').map(nameOf)
      : [];
    const names = [...managers, ...memberNames(project).filter(name => !managers.includes(name))];
    if (!names.length) return '<td title=""><span class="mute">Nobody yet</span></td>';
    const allText = names.map(name => managers.includes(name) ? `${name} (manager)` : name).join(', ');
    const shownHtml = names.slice(0, SHOWN_NAMES)
      .map(name => managers.includes(name) ? `<b>${esc(name)}</b>` : esc(name))
      .join(', ');
    const more = names.length - SHOWN_NAMES;
    return `<td title="${esc(allText)}">${shownHtml}${more > 0 ? ` <span class="mute">+${more}</span>` : ''}</td>`;
  }

  // ---- The other cells

  function roleCell({role}) {
    return `<td><span class="role" title="${esc(ACCESS_HELP)}">${esc(ACCESS_LABELS[role] || role)}</span></td>`;
  }

  function logsCell({log_count: count}) {
    return `<td class="num">${count || '<span class="mute">0</span>'}</td>`;
  }

  function lastLogCell({last_log_utc: time}) {
    if (!time) return `<td>${NONE}</td>`;
    const month = Times.format(time, {month: 'short', year: 'numeric'});
    return `<td title="${esc(Times.date(time))}">${esc(month)}</td>`;
  }

  // The Edit button on projects this person may edit, and ⋯ for administrators
  function editCell({name, can_manage: canManage}) {
    const isAdmin = state.isAdmin();
    return EditDialogs.rowButton(isAdmin || !!canManage, `Edit project ${name}`, isAdmin);
  }

  // ---- The columns

  // sortValue: a text (none sorts last) or a number; without it the column does not sort.
  // forOthers: not for administrators, who see the managers first in Members instead.
  // onPhone: kept on a phone. wideOnly: left out of a medium window too.
  const COLUMNS = [
    {key: 'name', label: 'Project', onPhone: true, cellHtml: nameCell, sortValue: project => project.name},
    {
      key: 'description',
      label: 'Description',
      cellHtml: descriptionCell,
      sortValue: project => project.description || '',
    },
    {
      key: 'members',
      label: 'Members',
      cellHtml: membersCell,
      sortValue: project => (project.members || []).length,
    },
    {
      key: 'role',
      label: 'Your role',
      forOthers: true,
      onPhone: true,
      cellHtml: roleCell,
      sortValue: project => Object.keys(ACCESS_LABELS).indexOf(project.role),
    },
    {
      key: 'logs',
      label: 'Logs',
      isNumber: true,
      onPhone: true,
      cellHtml: logsCell,
      sortValue: project => project.log_count || 0,
    },
    {
      key: 'last',
      label: 'Last log',
      wideOnly: true,
      cellHtml: lastLogCell,
      sortValue: project => Date.parse(project.last_log_utc || '') || 0,  // none sorts as the oldest
    },
    {key: 'edit', label: 'Edit', onPhone: true, cellHtml: editCell},
  ];

  const phone = window.matchMedia('(max-width:600px)');
  const mediumWindow = window.matchMedia('(max-width:900px)');

  // Those that fit the window and are for this person
  function shown() {
    return COLUMNS.filter(column => {
      if (column.forOthers && state.isAdmin()) return false;
      if (column.wideOnly && mediumWindow.matches) return false;
      return column.onPhone || !phone.matches;
    });
  }

  function onWidthChange(listener) {
    phone.addEventListener('change', listener);
    mediumWindow.addEventListener('change', listener);
  }

  const find = key => COLUMNS.find(column => column.key === key);

  return {find, memberNames, onWidthChange, shown};
})();
