// Editing the messages at the top of the Home page (administrators): the welcome message and the notices, in dialogs
// on Home itself (UI rule). MessagesEdit.welcome(), .addNotice(), .notice(id), .deleteNotice(id) and .all() open them; `changed` runs
// after every save or delete, so the page can show the messages again. The rules and the text markup are in
// accounts/welcome.py; the server checks administrator access.
window.MessagesEdit = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const json = (method, body) => ({method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  async function call(url, opts) {
    const r = await fetch(url, opts);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `${r.status} ${r.statusText}`);
    return d;
  }
  const api = {changed: () => {}};
  let el = null, notices = {notices: [], roles: [], profiles: false}, editing = null, welcomeWas = '';
  const $ = id => document.getElementById(id);
  const close = dialog => `<button type="button" class="sec" onclick="this.closest('dialog').close()">${dialog}</button>`;
  // The dialogs, added to the page the first time one is opened
  function dialogs() {
    if (el) return;
    el = document.createElement('div');
    el.innerHTML = `<style>
        .me-dialog textarea { width:100%; min-height:160px; resize:vertical; box-sizing:border-box; font:inherit; padding:7px 8px;
          border:1px solid var(--fieldline); border-radius:6px; background:var(--field); color:var(--txt); }
        .me-dialog input:not([type=checkbox]):not([type=radio]) { width:100%; box-sizing:border-box; font:inherit; padding:6px 8px;
          border:1px solid var(--fieldline); border-radius:6px; background:var(--field); color:var(--txt); }
        .me-dialog .hint { margin:0; font-size:12px; color:var(--mute); }
        .me-dialog .dialog-error { margin:0; } .me-dialog .dialog-error:empty { display:none; }
        .me-dialog label.check, .me-dialog .radio label, .me-dialog .roles label { display:flex; gap:6px; align-items:center; font-size:13px; color:var(--txt); }
        .me-dialog .radio, .me-dialog .roles { display:flex; flex-wrap:wrap; gap:4px 14px; margin-top:4px; }
        .me-dialog .row2 { display:grid; grid-template-columns:1fr 1fr; gap:10px; align-items:end; }
        .me-dialog .actions { display:flex; gap:8px; align-items:center; }
        .me-dialog .actions .left { margin-right:auto; }
        .me-dialog button.danger { background:none; color:var(--err); border:1px solid var(--err); }
        .me-list { list-style:none; margin:0; padding:0; }
        .me-list li { display:flex; align-items:center; gap:8px; padding:6px 0; border-top:1px solid var(--line); min-width:0; }
        .me-list li:first-child { border-top:0; }
        .me-list .t { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .me-list .chip { font-size:11px; border-radius:9px; padding:1px 7px; background:var(--chip); color:var(--mute); white-space:nowrap; }
        .me-list .chip.warn { background:var(--warnbg); color:var(--warn); }
      </style>
      <dialog class="entry-dialog me-dialog" id="meWelcome" aria-labelledby="meWelcomeTitle" style="width:min(600px,calc(100% - 32px))">
        <div class="dialog-header"><h2 id="meWelcomeTitle">Edit welcome message</h2>${close('Close')}</div>
        <form id="meWelcomeForm" novalidate>
          <p class="hint">Shown at the top of everyone's Home page until they hide it. Leave the message empty for no welcome message. <span id="meSeen"></span></p>
          <label class="field">Title<input id="meWTitle" maxlength="120" placeholder="Welcome"></label>
          <label class="field">Message<textarea id="meWBody" maxlength="10000"></textarea></label>
          <p class="hint" title="The tags are filled in for each person from their account and profile (- when unknown). The role is the role in their profile.">Tags: <span id="meTags"></span> · Markup: "# " headings, **bold**, "- " bullets, two leading spaces indent, an empty line starts a paragraph, https://… and /pages become links · Per role, each on its own line: {if role: PhD Student, Staff} … {else} … {end}</p>
          <label class="check"><input type="checkbox" id="meWAgain"> Show it again to everyone who has already hidden it</label>
          <p class="dialog-error" id="meWErr" role="alert"></p>
          <div class="actions"><button type="submit" class="primary" id="meWSave">Save</button>${close('Cancel')}</div>
        </form>
      </dialog>
      <dialog class="entry-dialog me-dialog" id="meNotice" aria-labelledby="meNoticeTitle" style="width:min(600px,calc(100% - 32px))">
        <div class="dialog-header"><h2 id="meNoticeTitle">Add notice</h2>${close('Close')}</div>
        <form id="meNoticeForm" novalidate>
          <label class="field">Title<input id="meNTitle" maxlength="120" required></label>
          <label class="field">Text<textarea id="meNBody" maxlength="10000" required></textarea></label>
          <p class="hint">Written like the welcome message (tags, **bold**, "- " bullets, links, {if role: …} blocks).
            Changing the title or text shows it again to who closed it.</p>
          <div class="field" style="font-size:12px;color:var(--mute)">For
            <div class="radio"><label><input type="radio" name="aud" value="all" checked> Everyone</label>
              <label><input type="radio" name="aud" value="roles"> Only these profile roles</label></div>
            <div class="roles" id="meNRoles" hidden></div>
            <p class="hint" id="meNNoProfiles" hidden>Person profiles are off: only notices for everyone are shown.</p></div>
          <div class="row2">
            <label class="field">Show until (optional, inclusive)<input type="date" id="meNUntil"></label>
            <label class="check" title="No ✕: it stays until its date or until it is deleted"><input type="checkbox" id="meNFixed"> Can't be closed</label>
          </div>
          <p class="dialog-error" id="meNErr" role="alert"></p>
          <div class="actions"><button type="submit" class="primary" id="meNSave">Save</button>${close('Cancel')}
            <button type="button" class="danger left" id="meNDelete" hidden style="order:-1">Delete…</button></div>
        </form>
      </dialog>
      <dialog class="entry-dialog me-dialog" id="meAsk" aria-labelledby="meAskTitle" style="width:min(420px,calc(100% - 32px))">
        <div class="dialog-header"><h2 id="meAskTitle">Delete notice</h2>${close('Close')}</div>
        <p id="meAskText" style="margin:0"></p>
        <p class="dialog-error" id="meAskErr" role="alert"></p>
        <div class="actions" style="margin-top:12px"><button type="button" class="danger" id="meAskOk">Delete notice</button>${close('Cancel')}</div>
      </dialog>
      <dialog class="entry-dialog me-dialog" id="meAll" aria-labelledby="meAllTitle" style="width:min(600px,calc(100% - 32px))">
        <div class="dialog-header"><h2 id="meAllTitle">All notices</h2>${close('Close')}</div>
        <p class="hint" style="margin:0 0 8px">Every notice, also those for other roles and those that have ended. Click one to change or delete it.</p>
        <ul class="me-list" id="meAllList"></ul>
        <p class="dialog-error" id="meAllErr" role="alert"></p>
        <div class="actions" style="margin-top:12px"><button type="button" class="primary" id="meAllAdd">Add notice</button></div>
      </dialog>`;
    document.body.append(el);
    $('meWelcomeForm').onsubmit = saveWelcome;
    $('meNoticeForm').onsubmit = saveNotice;
    $('meNoticeForm').addEventListener('change', syncAudience);
    $('meNDelete').onclick = askDelete;
    $('meAllAdd').onclick = () => { $('meAll').close(); openNotice(null); };
    $('meAllList').onclick = e => {
      const row = e.target.closest('[data-notice]');
      if (!row) return;
      $('meAll').close();
      openNotice(notices.notices.find(n => n.id === +row.dataset.notice));
    };
  }

  // ---- The welcome message ----
  api.welcome = async () => {
    dialogs();
    const d = await call('/api/welcome');
    $('meWTitle').value = d.message?.title || '';
    $('meWBody').value = d.text || '';
    $('meTags').textContent = (d.tags || []).join(' ');
    $('meSeen').textContent = d.message ? `Hidden by ${d.seen} ${d.seen === 1 ? 'person' : 'people'} so far.` : '';
    $('meWAgain').checked = false;
    $('meWErr').textContent = '';
    welcomeWas = $('meWTitle').value + '\n' + $('meWBody').value;
    $('meWelcome').showModal();
    $('meWBody').focus();
  };
  async function saveWelcome(e) {
    e.preventDefault();
    if ($('meWTitle').value + '\n' + $('meWBody').value === welcomeWas && !$('meWAgain').checked) { $('meWelcome').close(); return; }
    $('meWSave').disabled = true;
    try {
      await call('/api/admin/welcome', json('PUT', {title: $('meWTitle').value, body: $('meWBody').value, show_again: $('meWAgain').checked}));
      $('meWelcome').close();
      api.changed();
    } catch (err) { $('meWErr').textContent = err.message; }
    finally { $('meWSave').disabled = false; }
  }

  // ---- Notices ----
  const loadNotices = async () => { notices = await call('/api/admin/notices'); return notices; };
  function syncAudience() { $('meNRoles').hidden = $('meNoticeForm').aud.value !== 'roles'; }
  function openNotice(n) {
    dialogs();
    editing = n ? n.id : null;
    $('meNoticeTitle').textContent = n ? 'Edit notice' : 'Add notice';
    $('meNTitle').value = n ? n.title : '';
    $('meNBody').value = n ? n.body : '';
    $('meNoticeForm').aud.value = n ? n.audience : 'all';
    $('meNRoles').innerHTML = notices.roles.map(r => `<label><input type="checkbox" value="${r.id}"${n && n.role_ids.includes(r.id) ? ' checked' : ''}> ${esc(r.name)}</label>`).join('');
    $('meNNoProfiles').hidden = !!notices.profiles;
    $('meNUntil').value = n?.until || '';
    $('meNFixed').checked = !!(n && !n.closable);
    $('meNErr').textContent = '';
    $('meNDelete').hidden = !n;
    syncAudience();
    $('meNotice').showModal();
    $('meNTitle').focus();
  }
  api.addNotice = async () => { dialogs(); await loadNotices(); openNotice(null); };
  api.notice = async id => {
    dialogs();
    await loadNotices();
    const n = notices.notices.find(x => x.id === id);
    if (!n) throw new Error('This notice no longer exists.');
    openNotice(n);
  };
  async function saveNotice(e) {
    e.preventDefault();
    $('meNSave').disabled = true;
    const body = {title: $('meNTitle').value, body: $('meNBody').value, audience: $('meNoticeForm').aud.value,
      role_ids: [...$('meNRoles').querySelectorAll('input:checked')].map(i => +i.value), until: $('meNUntil').value || null,
      closable: !$('meNFixed').checked};
    try {
      await call(editing ? `/api/admin/notices/${editing}` : '/api/admin/notices', json(editing ? 'PUT' : 'POST', body));
      $('meNotice').close();
      api.changed();
    } catch (err) { $('meNErr').textContent = err.message; }
    finally { $('meNSave').disabled = false; }
  }
  function askDelete() {
    const n = notices.notices.find(x => x.id === editing);
    if (!n) return;
    $('meNotice').close();
    $('meAskText').textContent = `Delete the notice "${n.title}"? It disappears from everyone's Home page.`;
    $('meAskErr').textContent = '';
    $('meAskOk').onclick = async () => {
      try { await call(`/api/admin/notices/${n.id}`, {method: 'DELETE'}); $('meAsk').close(); api.changed(); }
      catch (err) { $('meAskErr').textContent = err.message; }
    };
    $('meAsk').showModal();
  }
  api.deleteNotice = async id => {
    dialogs();
    await loadNotices();
    editing = id;
    askDelete();
  };
  // Every notice: also those for other roles and those that have ended (not on the admin's own Home)
  api.all = async () => {
    dialogs();
    await loadNotices();
    $('meAllErr').textContent = '';
    $('meAllList').innerHTML = notices.notices.map(n => {
      const who = n.audience === 'all' ? 'Everyone' : n.roles.join(', ');
      const tip = [`For ${who}`, n.until ? `until ${n.until}` : 'no end date', n.closable ? `closed by ${n.dismissed}` : "can't be closed",
        `added ${Times.date(n.created_at)}${n.created_by ? ' by ' + n.created_by : ''}`,
        n.updated_at ? `changed ${Times.date(n.updated_at)}${n.updated_by ? ' by ' + n.updated_by : ''}` : ''].filter(Boolean).join(' · ');
      return `<li data-notice="${n.id}" title="${esc(tip)}" style="cursor:pointer"><span class="t"><a href="#" onclick="return false">${esc(n.title)}</a> <span class="mute" style="font-size:12px">· ${esc(who)}</span></span>
        ${n.expired ? '<span class="chip">ended</span>' : n.until ? `<span class="chip">until ${esc(n.until)}</span>` : ''}
        ${n.closable ? `<span class="chip" title="Active accounts that closed this version">${n.dismissed} closed</span>` : '<span class="chip warn">can\'t be closed</span>'}</li>`;
    }).join('') || '<li class="mute">No notices.</li>';
    $('meAll').showModal();
  };
  return api;
})();
