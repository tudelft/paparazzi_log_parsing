// The Profile options tab (administrators): the roles and departments to choose from in a profile. The order of the
// rows is what Save stores; roles are sorted in that order everywhere on this page.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From the theme: esc.
window.PeopleProfileOptions = (() => {
  const NAME_LENGTH = 120;
  const HANDLE_CELL = `<td><button type="button" class="drag-handle" aria-label="Drag to reorder"
    title="Drag to reorder; Save keeps the order">↕</button></td>`;
  const REMOVE_CELL = `<td><button type="button" class="danger" aria-label="Remove"
    onclick="this.closest('tr').remove()">×</button></td>`;

  const showStatus = text => {
    $('profileOptionsStatus').textContent = text;
  };

  // ---- The rows

  const textCell = (name, value) =>
    `<td><input name="${name}" maxlength="${NAME_LENGTH}" value="${esc(value || '')}"></td>`;
  const checkCell = (name, isChecked) =>
    `<td><input type="checkbox" name="${name}"${isChecked ? ' checked' : ''}></td>`;

  // Without a role: a new one, which may be indefinite
  function roleRowHtml(role = {allow_indefinite: true}) {
    return `<tr data-id="${role.id || ''}">${HANDLE_CELL}
      ${textCell('name', role.name)}
      ${checkCell('can_supervise', role.can_supervise)}
      ${checkCell('needs_supervisor', role.needs_supervisor)}
      <td><input type="number" name="max_years" min="1" max="50" step="1" style="width:4.5em"
        value="${role.max_years ?? ''}" aria-label="Max years"></td>
      ${checkCell('allow_indefinite', role.allow_indefinite)}
      ${REMOVE_CELL}</tr>`;
  }

  function departmentRowHtml(department = {}) {
    return `<tr data-id="${department.id || ''}">${HANDLE_CELL}
      ${textCell('name', department.name)}
      ${textCell('grp', department.grp)}
      ${REMOVE_CELL}</tr>`;
  }

  function addRow(body, html) {
    body.insertAdjacentHTML('beforeend', html);
    body.lastElementChild.querySelector('input').focus();
  }

  const addRole = () => addRow($('roleRows'), roleRowHtml());
  const addDepartment = () => addRow($('deptRows'), departmentRowHtml());

  // ---- Loading and saving

  async function load() {
    try {
      const {options} = await PeopleState.request('/api/profile');
      $('roleRows').innerHTML = options.roles.map(role => roleRowHtml(role)).join('');
      $('deptRows').innerHTML = options.departments.map(department => departmentRowHtml(department)).join('');
    } catch (error) {
      showStatus(error.message);
    }
  }

  function rowValues(row) {
    const values = row.dataset.id ? {id: Number(row.dataset.id)} : {};
    for (const input of row.querySelectorAll('input')) {
      values[input.name] = input.type === 'checkbox' ? input.checked : input.value;
    }
    return values;
  }

  const tableValues = body => [...body.querySelectorAll('tr')].map(rowValues);

  async function save() {
    const body = {roles: tableValues($('roleRows')), departments: tableValues($('deptRows'))};
    showStatus('');
    try {
      await PeopleState.request('/api/admin/profile-options', PeopleState.jsonRequest('PUT', body));
      await load();
      PeoplePage.load();  // roles sort in the new order
      showStatus('Saved.');
    } catch (error) {
      showStatus(error.message);
    }
  }

  // ---- Import CSV: "name,group" lines (; as well, quotes allowed) become department rows

  function csvFields(line) {
    const fields = [];
    let field = '';
    let isQuoted = false;
    for (let i = 0; i < line.length; i++) {
      const character = line[i];
      if (isQuoted && character === '"' && line[i + 1] === '"') {  // "" in a quoted field: one quote
        field += '"';
        i++;
      } else if (character === '"') {
        isQuoted = !isQuoted;
      } else if (!isQuoted && (character === ',' || character === ';')) {
        fields.push(field.trim());
        field = '';
      } else {
        field += character;
      }
    }
    fields.push(field.trim());
    return fields;
  }

  const isHeader = name => /^(name|department|section)$/i.test(name);

  async function importDepartments(input) {
    const file = input.files[0];
    input.value = '';  // the same file can be chosen again
    if (!file) return;
    const lines = (await file.text()).split(/\r?\n/).map(csvFields);
    if (isHeader(lines[0][0])) lines.shift();
    const inputs = [...$('deptRows').querySelectorAll('input[name=name]')];
    const known = new Set(inputs.map(nameInput => nameInput.value.trim().toLowerCase()));
    const countBefore = known.size;
    for (const [name, group = ''] of lines) {
      if (!name || known.has(name.toLowerCase())) continue;
      known.add(name.toLowerCase());
      const department = {name: name.slice(0, NAME_LENGTH), grp: group.slice(0, NAME_LENGTH)};
      $('deptRows').insertAdjacentHTML('beforeend', departmentRowHtml(department));
    }
    const added = known.size - countBefore;
    showStatus(added ? `${added} added; Save to keep them.` : 'Nothing new in that file.');
  }

  // ---- Dragging a row by its handle

  function bindDrag(body) {
    let dragged = null;
    body.addEventListener('mousedown', event => {
      const row = event.target.closest('.drag-handle')?.closest('tr');
      if (row) row.draggable = true;
    });
    body.addEventListener('dragstart', event => {
      dragged = event.target.closest('tr');
      dragged.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
    });
    body.addEventListener('dragend', () => {
      if (!dragged) return;
      dragged.draggable = false;
      dragged.classList.remove('dragging');
      dragged = null;
    });
    body.addEventListener('dragover', event => {
      const row = event.target.closest('tr');
      if (!dragged || !row || row === dragged) return;
      event.preventDefault();
      const box = row.getBoundingClientRect();
      const isLowerHalf = event.clientY > box.top + box.height / 2;
      row.parentNode.insertBefore(dragged, isLowerHalf ? row.nextSibling : row);
    });
  }

  bindDrag($('roleRows'));
  bindDrag($('deptRows'));

  return {addDepartment, addRole, importDepartments, load, save};
})();
