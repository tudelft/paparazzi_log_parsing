// External crew, under the operators (administrators): the operator each external person flies for. A click on a person
// sets it.
// From projects-state.js: ProjectsState, $. From projects-dialog.js: ProjectsDialog. From the theme: esc,
// operatorLabel.
window.ProjectsCrew = (() => {
  const state = ProjectsState;

  const INTRO = 'External crew: their flights count under this operator unless the flight, project or location says '
    + 'otherwise.';

  const nameOf = person => person.display_name || person.username;

  function rowHtml(person) {
    const operator = state.operators.find(item => item.id === person.operator_id);
    return `<tr data-id="${person.id}" title="Click to set the operator">
      <td><a href="/people/${person.id}">${esc(nameOf(person))}</a></td>
      <td>${operator ? esc(operatorLabel(operator)) : '<span class="warn">Not set</span>'}</td>
    </tr>`;
  }

  function render() {
    const crew = state.people.filter(person => person.is_external && person.is_active);
    const unsetCount = crew.filter(person => !person.operator_id).length;
    $('crewOperators').hidden = !state.isAdmin() || !state.hasOperators || !crew.length;
    $('crewCount').textContent = `· ${crew.length}${unsetCount ? ` (${unsetCount} not set)` : ''}`;
    $('crewRows').innerHTML = crew.map(rowHtml).join('');
  }

  function open(id) {
    const person = state.people.find(item => item.id === id);
    if (!person) return;
    const options = state.operators.map(operator =>
      ProjectsDialog.optionHtml(operator.id, esc(operatorLabel(operator)), person.operator_id));
    const selectHtml = `<select name="operator"><option value="">Not set (check)</option>${options.join('')}</select>`;
    async function save(errorOf) {
      const chosen = ProjectsDialog.control('operator').value;
      if (String(person.operator_id ?? '') === chosen) return true;
      const body = {operator_id: Number(chosen) || null};
      return state.send('PUT', `/api/admin/users/${person.id}/operator`, body, errorOf('operator'));
    }
    ProjectsDialog.open({
      title: `Operator of ${nameOf(person)}`,
      intro: INTRO,
      fieldsHtml: ProjectsDialog.fieldHtml('operator', 'Flies for', selectHtml),
      save,
    });
  }

  ProjectsDialog.onRowClick($('crewRows'), open);

  return {render};
})();
