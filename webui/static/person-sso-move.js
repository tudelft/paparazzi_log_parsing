// Move TU Delft sign-in: a sign-in that was matched to the wrong person goes to another or a new account
// (TECHNICAL.md, "Accounts").
// From person-*.js: PersonState, PersonForms, PersonAutofill, PersonMerge.accountOption.
window.PersonSsoMove = (() => {
  const $ = id => document.getElementById(id);
  let source = null;  // the account that has the sign-in now

  document.body.insertAdjacentHTML('beforeend', `
    <dialog class="entry-dialog" id="ssoDialog" aria-labelledby="ssoTitle" ${PersonForms.ESCAPE_CLOSES}>
      <div class="dialog-header"><h2 id="ssoTitle">Move TU Delft sign-in</h2>
        <button type="button" onclick="this.closest('dialog').close()"
          aria-label="Close Move TU Delft sign-in">Close</button></div>
      <p class="mute" id="ssoIntro"></p>
      <p id="ssoError" class="dialog-error" role="alert"></p>
      <form class="dialog-fields" id="ssoForm">
        <label class="field">Move to<select id="ssoTo"></select></label>
        <div class="dialog-fields" id="ssoNew" hidden>
          <label class="field">Username of the new account
            <input id="ssoHandle" maxlength="40" autocomplete="off"></label>
          <label class="field">Display name<input id="ssoDisplayName" maxlength="80" autocomplete="off"></label>
        </div>
        <label id="ssoEmailRow"><input type="checkbox" id="ssoEmail"> <span id="ssoEmailText"></span></label>
        <label id="ssoNameRow"><input type="checkbox" id="ssoName"> <span id="ssoNameText"></span></label>
        <div class="row"><button type="submit" class="primary">Move sign-in</button>
          <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
      </form>
    </dialog>`);
  PersonAutofill.off($('ssoForm'));

  const canReceive = user => user.id !== source.id && !user.has_sso && !user.is_external && user.is_active;

  // "Also move the …": hidden when the account has none
  function resetAlso(what, label, value) {
    $(`sso${what}Row`).hidden = !value;
    $(`sso${what}`).checked = false;
    $(`sso${what}Text`).textContent = `Also move the ${label} ${value || ''}`;
  }

  function open(id) {
    source = PersonState.find(id);
    const name = PersonState.nameOf(source);
    const others = PersonState.people.users.filter(canReceive).sort(PersonState.byName);
    $('ssoIntro').textContent = `The TU Delft sign-in now on ${name} moves to the account you pick, so the next TU `
      + `Delft login goes there. ${name} is signed out in every browser and keeps its records`
      + (source.has_password ? ' and its password.' : ' but cannot sign in until it gets a password.');
    $('ssoTo').innerHTML = '<option value="new">A new account</option>'
      + others.map(PersonMerge.accountOption).join('');
    $('ssoNew').hidden = false;
    $('ssoHandle').value = '';
    $('ssoDisplayName').value = '';
    resetAlso('Email', 'e-mail', source.email);
    resetAlso('Name', 'display name', source.display_name);
    $('ssoError').textContent = '';
    $('ssoDialog').showModal();
  }

  async function move(event) {
    event.preventDefault();
    const target = $('ssoTo').value, isNew = target === 'new';
    const body = {
      to: isNew ? null : Number(target),
      username: $('ssoHandle').value.trim(),
      display_name: $('ssoDisplayName').value.trim(),
      clear_email: $('ssoEmail').checked,
      clear_display_name: $('ssoName').checked,
    };
    if (isNew && !body.username) {
      $('ssoError').textContent = 'Enter a username for the new account.';
      return;
    }
    const {data, error} = await PersonState.answer(`/api/admin/users/${source.id}/sso-move`,
      PersonState.jsonRequest('POST', body), 'Could not move the sign-in.');
    if (error) {
      $('ssoError').textContent = error;
      return;
    }
    $('ssoDialog').close();
    // People shows the account that has the sign-in now; the person's own page stays
    if (!PersonState.options.page) PersonState.select(data.user_id);
    PersonState.reload();
  }

  $('ssoTo').onchange = () => { $('ssoNew').hidden = $('ssoTo').value !== 'new'; };
  $('ssoForm').onsubmit = move;

  return {open};
})();
