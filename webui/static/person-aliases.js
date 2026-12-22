(function () {
  const $ = id => document.getElementById(id);
  // Aliases as chips: ✕ removes one, the field and Add (or Enter) add one; Save adds and removes only the differences.
  function editAliases(user, name) {
    const was = user.aliases || [], list = [...was];
    PD.editDialog(`Edit aliases ${name}`, 'Names in logs (PIC, PAC, GCS) that link to this person. Unique display names match without an alias.', `
      <div class="alias-chips" id="aliasChips"></div>
      <div class="alias-add"><input id="aliasNew" maxlength="80" placeholder="Name as written in logs" aria-label="New alias">
        <button type="button" class="sec" id="aliasAdd">Add</button></div><span class="field-error" data-error="aliases"></span>`, async out => {
      add();
      let failed = 0;
      for (const alias of was.filter(a => !list.includes(a))) if (!await PD.call('DELETE', '/api/admin/aliases', {alias}, out('aliases'))) failed++;
      for (const alias of list.filter(a => !was.includes(a))) if (!await PD.call('POST', '/api/admin/aliases', {user_id: user.id, alias}, out('aliases'))) failed++;
      return failed;
    }, 'aliasNew');
    const paint = () => {
      $('aliasChips').innerHTML = list.map((a, i) => `<span class="chip alias-chip">${esc(a)}<button type="button" data-drop="${i}" aria-label="Remove ${esc(a)}" title="Remove">✕</button></span>`).join('')
        || '<span class="mute">No aliases.</span>';
    };
    const add = () => {
      const a = $('aliasNew').value.trim();
      if (a && !list.includes(a)) list.push(a);
      $('aliasNew').value = '';
      paint();
    };
    $('aliasChips').onclick = e => { const b = e.target.closest('[data-drop]'); if (b) { list.splice(+b.dataset.drop, 1); paint(); } };
    $('aliasAdd').onclick = () => { add(); $('aliasNew').focus(); };
    $('aliasNew').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    paint();
  }
  Object.assign(PD, {editAliases});
})();
