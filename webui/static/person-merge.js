// Merge into…: moves everything of one account to another account of the same person, after a preview
// (TECHNICAL.md, "Accounts").
// From person-*.js: PersonState, PersonForms, PersonAutofill.
window.PersonMerge = (() => {
  const $ = id => document.getElementById(id);
  let source = null;  // the account that goes away

  document.body.insertAdjacentHTML('beforeend', `
    <dialog class="entry-dialog" id="mergeDialog" aria-labelledby="mergeTitle" ${PersonForms.ESCAPE_CLOSES}>
      <div class="dialog-header"><h2 id="mergeTitle">Merge into…</h2>
        <button type="button" onclick="this.closest('dialog').close()" aria-label="Close Merge">Close</button></div>
      <p class="mute" id="mergeIntro"></p>
      <p id="mergeError" class="dialog-error" role="alert"></p>
      <form class="dialog-fields" id="mergeForm">
        <label class="field">Keep account<select id="mergeInto" required></select></label>
        <table class="merge-plan" id="mergePlan" hidden></table>
        <div class="row"><button type="submit" class="primary" id="mergeButton" disabled>Merge</button>
          <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
      </form>
    </dialog>`);
  PersonAutofill.off($('mergeForm'));

  function kindOf(user) {
    if (user.is_external) return 'external';
    if (user.provider === 'saml') return 'TU Delft';
    return user.has_sso ? 'local + TU Delft' : 'local';
  }

  // Also of the accounts in Move TU Delft sign-in (person-sso-move.js)
  const accountOption = user => {
    const label = `${PersonState.nameOf(user)} · ${kindOf(user)} · ${user.username}`;
    return `<option value="${user.id}">${esc(label)}</option>`;
  };

  function clearPlan() {
    $('mergePlan').hidden = true;
    $('mergeButton').disabled = true;
    $('mergeError').textContent = '';
  }

  function open(id) {
    source = PersonState.find(id);
    const name = PersonState.nameOf(source);
    const others = PersonState.people.users.filter(user => user.id !== id).sort(PersonState.byName);
    $('mergeTitle').textContent = `Merge ${name} into…`;
    $('mergeIntro').textContent = `Everything of ${name} moves to the account you pick; this account is then removed `
      + 'and its names are kept as aliases. The merge is recorded in the audit log and cannot be undone.';
    $('mergeInto').innerHTML = '<option value="">Choose the account to keep</option>'
      + others.map(accountOption).join('');
    clearPlan();
    $('mergeDialog').showModal();
  }

  // ---- What the merge moves

  const projectText = project => project.kept_role ? `${project.name} (already a member)` : project.name;

  function planRows(plan) {
    const {crew} = plan;
    const rows = [
      ['Flights as PIC / PAC / GCS', `${crew.pic} / ${crew.pac} / ${crew.gcs}`],
      ['Paper records', plan.paper_records],
      ['Uploaded logs', plan.uploads],
      ['Projects', plan.projects.map(projectText).join(', ') || 'None'],
      ['Qualifications and evidence', plan.qualifications],
      ['API keys', plan.api_keys],
      ['Names kept as aliases', plan.aliases.join(', ') || 'None'],
      ['Sign-in after the merge', plan.sign_in],
    ];
    if (plan.source_admin && !plan.target_admin) {
      rows.push(['Admin rights', `${plan.target.name} keeps its own (not admin)`]);
    }
    return rows;
  }

  async function preview() {
    clearPlan();
    const into = $('mergeInto').value;
    if (!into) return;
    const {data, error} = await PersonState.answer(`/api/admin/users/${source.id}/merge?into=${into}`, undefined,
      'Could not prepare the merge.');
    if (error) {
      $('mergeError').textContent = error;
      return;
    }
    $('mergePlan').innerHTML = planRows(data)
      .map(([label, value]) => `<tr><td>${esc(label)}</td><td>${esc(String(value))}</td></tr>`).join('');
    $('mergePlan').hidden = false;
    $('mergeButton').textContent = `Merge and remove ${data.source.name}`;
    $('mergeButton').disabled = false;
  }

  async function merge(event) {
    event.preventDefault();
    const into = Number($('mergeInto').value);
    const {error} = await PersonState.answer(`/api/admin/users/${source.id}/merge`,
      PersonState.jsonRequest('POST', {into}), 'Merge failed.');
    if (error) {
      $('mergeError').textContent = error;
      return;
    }
    $('mergeDialog').close();
    if (PersonState.options.page) {
      location.replace(`/people/${into}`);  // this account is gone: the one kept
      return;
    }
    PersonState.select(into);
    PersonState.reload();
  }

  $('mergeInto').onchange = preview;
  $('mergeForm').onsubmit = merge;

  return {accountOption, open};
})();
