// The Aliases tab of Edit person and its Edit aliases dialog: the names in logs that link to this person.
// From person-*.js: PersonState, PersonForms.
window.PersonAliases = (() => {
  const $ = id => document.getElementById(id);
  const NONE_HTML = '<span class="mute">No aliases.</span>';
  const HINT = 'Names in logs (PIC, PAC, GCS) that link to this person. Unique display names match without an alias.';

  const FIELDS_HTML = `
    <div class="alias-chips" id="aliasChips"></div>
    <div class="alias-add">
      <input id="aliasNew" maxlength="80" placeholder="Name as written in logs" aria-label="New alias">
      <button type="button" class="sec" id="aliasAdd">Add</button></div>
    <span class="field-error" data-error="aliases"></span>`;

  function renderTab(target, user) {
    const chips = (user.aliases || []).map(alias => `<span class="chip">${esc(alias)}</span>`).join('');
    target.innerHTML = `<p class="mute">Aliases link PIC/PAC/GCS names in logs to this person. Unique display names
        match automatically; usernames match only if explicitly added as aliases. Review existing
        aliases if a short name is ambiguous.</p>
      <div class="edit-val" data-edit-field="aliases" title="Click to change">${chips || NONE_HTML}</div>`;
  }

  const chipHtml = (alias, index) => `<span class="chip alias-chip">${esc(alias)}<button type="button"
    data-drop="${index}" aria-label="Remove ${esc(alias)}" title="Remove">✕</button></span>`;

  // ✕ removes one, the field and Add (or Enter) add one; Save adds and removes only the differences
  function openEdit(user) {
    const saved = user.aliases || [], aliases = [...saved];

    function render() {
      $('aliasChips').innerHTML = aliases.map(chipHtml).join('') || NONE_HTML;
    }
    function add() {
      const alias = $('aliasNew').value.trim();
      if (alias && !aliases.includes(alias)) aliases.push(alias);
      $('aliasNew').value = '';
      render();
    }
    function drop(event) {
      const button = event.target.closest('[data-drop]');
      if (!button) return;
      aliases.splice(Number(button.dataset.drop), 1);
      render();
    }
    function save() {
      add();
      const removed = saved.filter(alias => !aliases.includes(alias));
      const added = aliases.filter(alias => !saved.includes(alias));
      return PersonForms.sendAll([
        ...removed.map(alias => ['aliases', 'DELETE', '/api/admin/aliases', {alias}]),
        ...added.map(alias => ['aliases', 'POST', '/api/admin/aliases', {user_id: user.id, alias}]),
      ]);
    }

    PersonForms.openEdit({
      title: `Edit aliases ${PersonState.nameOf(user)}`,
      hint: HINT,
      fields: FIELDS_HTML,
      save,
      focus: 'aliasNew',
    });
    $('aliasChips').onclick = drop;
    $('aliasAdd').onclick = () => {
      add();
      $('aliasNew').focus();
    };
    $('aliasNew').onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();  // no Save
      add();
    };
    render();
  }

  return {openEdit, renderTab};
})();
