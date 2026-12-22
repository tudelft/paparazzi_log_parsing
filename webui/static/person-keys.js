(function () {
  const $ = id => document.getElementById(id);

  async function loadPersonKeys(id, generation) {
    try {
      const keys = await PD.adminApi(`/api/admin/users/${id}/keys`);
      if (generation !== PD.panelGeneration) return;
      for (const k of [...PD.keyTicks]) if (!keys.some(key => key.id === k)) PD.keyTicks.delete(k);
      const stamp = value => value ? esc(Times.dateTime(value, {seconds: true, label: true})) : 'Never';
      $('personApiKeys').innerHTML = keys.length ? `<div class="scroll"><table>
        <thead><tr><th class="chk"></th><th>Name</th><th>Scopes</th><th>Prefix</th><th>Created</th><th>Last used</th></tr></thead>
        <tbody>${keys.map(key => `<tr><td class="chk"><input type="checkbox" aria-label="Select key ${esc(key.name)}" data-key="${key.id}"${PD.keyTicks.has(key.id) ? ' checked' : ''}></td>
          <td>${esc(key.name)}</td><td>${esc(key.scopes ? key.scopes.join(' ') : 'full (old)')}</td><td><code>${esc(key.prefix)}…</code></td>
          <td>${stamp(key.created_at)}</td><td>${stamp(key.last_used_at)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="mute">No API keys.</p>';
      const paint = () => {
        const ticked = keys.filter(k => PD.keyTicks.has(k.id));
        $('keyBar').hidden = !ticked.length;
        $('keySelCount').textContent = `${ticked.length} selected`;
        const one = ticked.length === 1 ? ticked[0] : null;
        $('keyNarrow').disabled = !(one && (!one.scopes || one.scopes.length > 1));
        $('keyNarrow').title = ticked.length !== 1 ? 'Tick one key to narrow its scopes' : $('keyNarrow').disabled ? 'This key has only one scope left' : '';
        $('keyNarrow').onclick = () => one && narrowPersonKey(id, one.id, one.scopes);
        $('keyRevoke').onclick = () => revokePersonKeys(id, ticked);
      };
      $('personApiKeys').onchange = e => { const box = e.target.closest('[data-key]'); if (!box) return; box.checked ? PD.keyTicks.add(+box.dataset.key) : PD.keyTicks.delete(+box.dataset.key); paint(); };
      paint();
    } catch (error) {
      if (generation === PD.panelGeneration) $('personApiKeys').textContent = `Could not load API keys: ${error.message}`;
    }
  }

  const KEY_SCOPES = ['read', 'logs:upload', 'logs:edit', 'documents:upload', 'documents:manage', 'admin'];
  const ADMIN_KEY_SCOPES = ['documents:upload', 'documents:manage', 'admin'];
  // Take scopes away from someone's key; it never gets one back. An old full key (scopes null) has everything the
  // person may do except managing documents (scopes.old_full).
  function narrowPersonKey(id, keyId, current) {
    const admin = !!PD.people.users.find(u => u.id === id)?.is_admin;
    const names = KEY_SCOPES.filter(name => admin || !ADMIN_KEY_SCOPES.includes(name));
    const has = current || names.filter(name => !name.startsWith('documents:'));
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `<form method="dialog"><h3>Narrow API key</h3>
      <p class="mute">Untick what the key no longer needs. A key never gets a scope back; the person creates a new key for that.</p>
      <div>${names.map(name => `<label><input type="checkbox" value="${name}"${has.includes(name) ? ' checked' : ' disabled'}> ${name}</label>`).join(' ')}</div>
      <p class="dialog-error" style="color:var(--err)"></p>
      <button type="submit" value="save">Save</button> <button type="submit" value="cancel" class="sec">Cancel</button></form>`;
    document.body.appendChild(dialog);
    dialog.addEventListener('close', async () => {
      const chosen = [...dialog.querySelectorAll('input:checked')].map(box => box.value);
      dialog.remove();
      if (dialog.returnValue !== 'save') return;
      try {
        await PD.adminApi(`/api/admin/users/${id}/keys/${keyId}`, {method:'PUT', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({scopes: chosen})});
        $('pdErr').textContent = '';
        if (PD.selectedPerson === id && PD.selectedTab === 'api') PD.renderPersonPanel();
      } catch (error) { $('pdErr').textContent = error.message; }
    });
    dialog.showModal();
  }

  function revokePersonKeys(id, keys) {
    PD.actDialog(keys.length === 1 ? 'Revoke API key' : `Revoke ${keys.length} API keys`, `<p style="margin:0">Revoke ${keys.map(k => `<b>${esc(k.name)}</b>`).join(', ')}?
      Scripts using ${keys.length === 1 ? 'it' : 'them'} stop working immediately. This cannot be undone.</p>`, 'Revoke', async out => {
      for (const key of keys) if (!await PD.call('DELETE', `/api/admin/users/${id}/keys/${key.id}`, null, out)) return false;
      PD.keyTicks.clear();
      if (PD.selectedPerson === id && PD.selectedTab === 'api') PD.renderPersonPanel();
      return true;
    });
  }
  PD.clearKeys = () => { PD.keyTicks.clear(); PD.renderPersonPanel(); };
  Object.assign(PD, {loadPersonKeys});
})();
