// Add project and Manage ▾ → Import CSV… (administrators).
// From projects-state.js: ProjectsState, $. From projects-page.js, once the page runs: ProjectsPage. From the theme:
// actDialog.
window.ProjectsAdd = (() => {
  const state = ProjectsState;

  // ---- Add project

  const ADD_FIELDS = `<label class="field">Name<input name="name" required maxlength="80" autocomplete="off"></label>`;

  async function add(errorElement) {
    const name = $('actBody').querySelector('[name=name]').value.trim();
    const knownIds = new Set(state.projects.map(project => project.id));
    if (!await state.send('POST', '/api/admin/projects', {name}, errorElement)) return false;
    await ProjectsPage.load();
    const created = state.projects.find(project => !knownIds.has(project.id));
    if (created) setTimeout(() => ProjectsPage.editProject(created.id, 'members'));  // once this dialog is closed
    return true;
  }

  function openNew() {
    actDialog('Add project', ADD_FIELDS, 'Add project', add);
  }

  // ---- Import CSV

  const IMPORT_FIELDS = `
    <p style="margin:0">Columns: <code>project,person,role</code>, one row per member. Roles: <code>view</code>,
      <code>add</code> (view/upload; default), <code>edit</code>, <code>full</code> (also delete),
      <code>manager</code> (full, plus managing members and aircraft requests). People are matched by unique display
      name or alias. <a href="/api/admin/projects/template">CSV template</a></p>
    <p style="margin:0"><strong>Reimport replaces all members of each included project</strong>: members not listed lose
      access. Omitted projects are unchanged. A blank person leaves the project without members. Any invalid row rejects
      the entire import.</p>
    <label class="field">CSV file<input name="csv" type="file" accept=".csv,text/csv" required></label>`;

  async function importCsv(errorElement) {
    const data = new FormData();
    data.append('file', $('actBody').querySelector('[name=csv]').files[0]);
    try {
      const response = await fetch('/api/admin/projects/import', {method: 'POST', body: data});
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error || 'Import failed');
      state.showError('');
      await ProjectsPage.load();
      return true;
    } catch (error) {
      errorElement.textContent = error.message;
      return false;
    }
  }

  function openImport() {
    actDialog('Import projects from CSV', IMPORT_FIELDS, 'Import and replace members', importCsv, true);
  }

  return {openImport, openNew};
})();
