// The Categories table: who may choose each category, and which qualification its PIC needs. Administrators click a row
// to change it.
// From projects-state.js: ProjectsState, $. From projects-dialog.js: ProjectsDialog. From projects-types.js:
// ProjectsTypes. From the theme: CATEGORY_LABELS, esc.
window.ProjectsCategories = (() => {
  const state = ProjectsState;

  const PIC_CHECKED = ['open', 'specific', 'luc'];  // as categories.PIC_CHECKED

  // ---- The table

  function rowHtml([key, label]) {
    const isOpen = key === 'open';  // everyone may choose it; its rule is only for the PIC
    const rule = state.categoryRules[key];
    const hint = isOpen ? 'Click to change what the PIC needs' : 'Click to change who may choose it';
    const attributes = state.isAdmin() ? ` data-key="${key}" title="${hint}" style="cursor:pointer"` : '';
    return `<tr${attributes}>
      <td><span class="cat">${esc(label)}</span>${isOpen ? ' <span class="mute">default</span>' : ''}</td>
      <td>${ProjectsTypes.whoHtml(isOpen ? [] : rule)}</td>
      <td>${PIC_CHECKED.includes(key) ? ProjectsTypes.picHtml(rule) : '<span class="mute">—</span>'}</td>
    </tr>`;
  }

  function render() {
    if (!state.hasAuthorisations || !state.hasOperators) {  // the qualification types come with the operators
      $('categoryRows').innerHTML = '<tr><td colspan="3" class="mute">Could not be loaded.</td></tr>';
      return;
    }
    $('categoryRows').innerHTML = Object.entries(CATEGORY_LABELS).map(rowHtml).join('');
  }

  $('categoryRows').onclick = event => {
    const row = event.target.closest('tr[data-key]');  // only for administrators
    if (row) open(row.dataset.key);
  };

  // ---- The dialog

  const MARKED = 'Flights whose PIC had none of these on the day of the flight are marked (check).';

  // What the dialog says about OPEN and about the other categories
  function dialogTexts(key) {
    const rule = state.categoryRules[key];
    if (key === 'open') {
      return {
        title: 'PIC qualification for OPEN',
        intro: `Everyone may choose OPEN. ${MARKED}`,
        fieldsHtml: ProjectsTypes.ticksHtml(rule, 'PIC needs one of',
          'valid on the day of the flight; none ticked: not checked'),
      };
    }
    const intro = 'In Plan flight and Edit flight (administrators always may). '
      + 'Each authorisation of this category also needs this.';
    return {
      title: `Who may choose ${CATEGORY_LABELS[key]}`,
      intro: PIC_CHECKED.includes(key) ? `${intro} ${MARKED}` : intro,
      fieldsHtml: ProjectsTypes.ticksHtml(rule),
    };
  }

  function open(key) {
    const rule = state.categoryRules[key];
    async function save(errorOf) {
      const types = ProjectsTypes.ticked();
      if (ProjectsTypes.isSame(types, rule)) return true;
      const url = `/api/admin/categories/${key}`;
      return state.send('PUT', url, {qualification_types: types}, errorOf('qualification_types'));
    }
    ProjectsDialog.open({...dialogTexts(key), save});
  }

  return {render};
})();
