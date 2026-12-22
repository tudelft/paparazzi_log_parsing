(function () {
  const $ = id => document.getElementById(id);
  // Merging two accounts of one person and moving a wrongly matched TU Delft sign-in (TECHNICAL.md, "Accounts").
  const personLabel = u => `${u.display_name || u.username} · ${u.is_external ? 'external' : u.provider === 'saml' ? 'TU Delft' : u.has_sso ? 'local + TU Delft' : 'local'} · ${u.username}`;
  let mergeSource = null;
  function openMerge(id) {
    mergeSource = PD.people.users.find(u => u.id === id);
    $('mergeTitle').textContent = `Merge ${mergeSource.display_name || mergeSource.username} into…`;
    $('mergeIntro').textContent = `Everything of ${mergeSource.display_name || mergeSource.username} moves to the account you pick; this account is then removed and its names are kept as aliases. The merge is recorded in the audit log and cannot be undone.`;
    const others = PD.people.users.filter(u => u.id !== id).sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username));
    $('mergeInto').innerHTML = '<option value="">Choose the account to keep</option>' + others.map(u => `<option value="${u.id}">${esc(personLabel(u))}</option>`).join('');
    $('mergePlan').hidden = true; $('mergeButton').disabled = true; $('mergeError').textContent = '';
    $('mergeDialog').showModal();
  }
  async function mergePreview() {
    $('mergePlan').hidden = true; $('mergeButton').disabled = true; $('mergeError').textContent = '';
    if (!$('mergeInto').value) return;
    const r = await fetch(`/api/admin/users/${mergeSource.id}/merge?into=${$('mergeInto').value}`);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('mergeError').textContent = d.error || 'Could not prepare the merge.'; return; }
    const projects = d.projects.map(p => p.kept_role ? `${p.name} (already a member)` : p.name).join(', ');
    const rows = [['Flights as PIC / PAC / GCS', `${d.crew.pic} / ${d.crew.pac} / ${d.crew.gcs}`], ['Paper records', d.paper_records],
      ['Uploaded logs', d.uploads], ['Projects', projects || 'None'], ['Qualifications and evidence', d.qualifications],
      ['API keys', d.api_keys], ['Names kept as aliases', d.aliases.join(', ') || 'None'], ['Sign-in after the merge', d.sign_in]];
    if (d.source_admin && !d.target_admin) rows.push(['Admin rights', `${d.target.name} keeps its own (not admin)`]);
    $('mergePlan').innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(String(v))}</td></tr>`).join('');
    $('mergePlan').hidden = false;
    $('mergeButton').textContent = `Merge and remove ${d.source.name}`;
    $('mergeButton').disabled = false;
  }
  async function mergeUser() {
    const into = +$('mergeInto').value;
    const r = await fetch(`/api/admin/users/${mergeSource.id}/merge`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({into})});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('mergeError').textContent = d.error || 'Merge failed.'; return; }
    $('mergeDialog').close();
    if (PD.ctx.page) { location.replace(`/people/${into}`); return; }  // this account is gone: the one kept
    PD.goTo(into);
    PD.load();
  }
  Object.assign(PD, {mergePreview, mergeUser, openMerge, personLabel});
})();
