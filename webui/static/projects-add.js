// Add project and Import CSV.
// ---- small dialogs: add, import, delete ----
function openAddProject() {
  actDialog('Add project', `<label class="field">Name<input name="name" required maxlength="80" autocomplete="off"></label>`, 'Add project', async out => {
    const name = $('actBody').querySelector('[name=name]').value.trim();
    const before = new Set(projects.map(p => p.id));
    if (!await call('POST', '/api/admin/projects', {name}, out)) return false;
    await load();
    const created = projects.find(p => !before.has(p.id));
    if (created) setTimeout(() => editProject(created.id, 'members'));
    return true;
  });
}
function openImport() {
  actDialog('Import projects from CSV', `<p style="margin:0">Columns: <code>project,person,role</code>, one row per member. Roles: <code>view</code>, <code>add</code> (view/upload; default), <code>edit</code>, <code>full</code> (also delete), <code>manager</code> (full, plus managing members and aircraft requests). People are matched by unique display name or alias. <a href="/api/admin/projects/template">CSV template</a></p>
    <p style="margin:0"><strong>Reimport replaces all members of each included project</strong>: members not listed lose access. Omitted projects are unchanged. A blank person leaves the project without members. Any invalid row rejects the entire import.</p>
    <label class="field">CSV file<input name="csv" type="file" accept=".csv,text/csv" required></label>`, 'Import and replace members', async out => {
    const data = new FormData();
    data.append('file', $('actBody').querySelector('[name=csv]').files[0]);
    try {
      const r = await fetch('/api/admin/projects/import', {method: 'POST', body: data});
      const result = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(result.error || 'Import failed');
      $('err').textContent = '';
      await load();
      return true;
    } catch (error) { out.textContent = error.message; return false; }
  }, true);
}
