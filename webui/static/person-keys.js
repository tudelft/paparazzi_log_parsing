// The API keys tab of Edit person: the person's keys; tick them to narrow the scopes of one or to revoke them.
// From person-*.js: PersonState, PersonForms; from person-panel.js: PersonPanel.
window.PersonKeys = (() => {
  const $ = id => document.getElementById(id);
  const SCOPES = ['read', 'logs:upload', 'logs:edit', 'documents:upload', 'documents:manage', 'admin'];
  const ADMIN_SCOPES = ['documents:upload', 'documents:manage', 'admin'];
  const ticked = new Set();  // ids of keys; kept when the tab is shown again

  const TAB_HTML = `<div class="tab-head"><h3>API keys</h3>
      <details><summary>Help</summary><p>Full key secrets are shown only when created and cannot be retrieved. Only key
        details are listed here. Tick a key to narrow its scopes or revoke it; revoking stops scripts using it
        immediately. Users create keys on My account.</p></details></div>
    <div id="personApiKeys" role="status">Loading API keys...</div>
    <div id="keyBar" class="sel-bar" hidden role="region" aria-label="Ticked keys"><strong id="keySelCount"></strong>
      <button type="button" id="keyNarrow">Narrow scopes…</button><button type="button" id="keyRevoke">Revoke…</button>
      <button type="button" class="x" id="keyClear">Clear</button></div>`;

  // ---- The list

  const stamp = time => time ? esc(Times.dateTime(time, {seconds: true, label: true})) : 'Never';

  const rowHtml = key => `<tr>
    <td class="chk"><input type="checkbox" aria-label="Select key ${esc(key.name)}"
      data-key="${key.id}"${ticked.has(key.id) ? ' checked' : ''}></td>
    <td>${esc(key.name)}</td>
    <td>${esc(key.scopes ? key.scopes.join(' ') : 'full (old)')}</td>
    <td><code>${esc(key.prefix)}…</code></td>
    <td>${stamp(key.created_at)}</td>
    <td>${stamp(key.last_used_at)}</td></tr>`;

  const tableHtml = keys => `<div class="scroll"><table>
    <thead><tr><th class="chk"></th><th>Name</th><th>Scopes</th><th>Prefix</th><th>Created</th>
      <th>Last used</th></tr></thead>
    <tbody>${keys.map(rowHtml).join('')}</tbody></table></div>`;

  // isCurrent(): false once the panel shows something else
  async function renderTab(target, user, isCurrent) {
    target.innerHTML = TAB_HTML;
    $('keyClear').onclick = () => {
      ticked.clear();
      PersonPanel.render();
    };
    try {
      const keys = await PersonState.request(`/api/admin/users/${user.id}/keys`);
      if (isCurrent()) renderKeys(user, keys);
    } catch (error) {
      if (isCurrent()) $('personApiKeys').textContent = `Could not load API keys: ${error.message}`;
    }
  }

  function renderKeys(user, keys) {
    for (const id of [...ticked]) {
      if (!keys.some(key => key.id === id)) ticked.delete(id);
    }
    $('personApiKeys').innerHTML = keys.length ? tableHtml(keys) : '<p class="mute">No API keys.</p>';
    $('personApiKeys').onchange = event => {
      const box = event.target.closest('[data-key]');
      if (!box) return;
      if (box.checked) ticked.add(Number(box.dataset.key));
      else ticked.delete(Number(box.dataset.key));
      renderBar(user, keys);
    };
    renderBar(user, keys);
  }

  function narrowHint(selected) {
    if (selected.length !== 1) return 'Tick one key to narrow its scopes';
    return selected[0].scopes?.length <= 1 ? 'This key has only one scope left' : '';
  }

  function renderBar(user, keys) {
    const selected = keys.filter(key => ticked.has(key.id));
    const hint = narrowHint(selected);
    $('keyBar').hidden = !selected.length;
    $('keySelCount').textContent = `${selected.length} selected`;
    $('keyNarrow').disabled = !!hint;
    $('keyNarrow').title = hint;
    $('keyNarrow').onclick = () => openNarrow(user, selected[0]);
    $('keyRevoke').onclick = () => askRevoke(user, selected);
  }

  function showAgain(user) {
    if (PersonState.personId === user.id && PersonState.tab === 'api') PersonPanel.render();
  }

  // ---- Narrow: take scopes away from someone's key; it never gets one back

  // An old full key (scopes null) has everything the person may do except managing documents (scopes.old_full)
  function scopeBoxesHtml(user, key) {
    const names = SCOPES.filter(name => user.is_admin || !ADMIN_SCOPES.includes(name));
    const current = key.scopes || names.filter(name => !name.startsWith('documents:'));
    return names.map(name => `<label><input type="checkbox" value="${name}"${
      current.includes(name) ? ' checked' : ' disabled'}> ${name}</label>`).join(' ');
  }

  function openNarrow(user, key) {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `<form method="dialog"><h3>Narrow API key</h3>
      <p class="mute">Untick what the key no longer needs. A key never gets a scope back; the person creates a new key
        for that.</p>
      <div>${scopeBoxesHtml(user, key)}</div>
      <p class="dialog-error" style="color:var(--err)"></p>
      <button type="submit" value="save">Save</button>
      <button type="submit" value="cancel" class="sec">Cancel</button></form>`;
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      const scopes = [...dialog.querySelectorAll('input:checked')].map(box => box.value);
      dialog.remove();
      if (dialog.returnValue === 'save') narrow(user, key, scopes);
    });
    dialog.showModal();
  }

  async function narrow(user, key, scopes) {
    const url = `/api/admin/users/${user.id}/keys/${key.id}`;
    if (await PersonState.send('PUT', url, {scopes}, $('pdErr'))) showAgain(user);
  }

  // ---- Revoke

  function askRevoke(user, keys) {
    const isOne = keys.length === 1;
    const names = keys.map(key => `<b>${esc(key.name)}</b>`).join(', ');
    const question = `Revoke ${names}? Scripts using ${isOne ? 'it' : 'them'} stop working immediately.
      This cannot be undone.`;
    PersonForms.ask(isOne ? 'Revoke API key' : `Revoke ${keys.length} API keys`, question, 'Revoke', async errorBox => {
      for (const key of keys) {
        const url = `/api/admin/users/${user.id}/keys/${key.id}`;
        if (!await PersonState.send('DELETE', url, null, errorBox)) return false;
      }
      ticked.clear();
      showAgain(user);
      return true;
    });
  }

  return {forgetTicks: () => ticked.clear(), renderTab};
})();
