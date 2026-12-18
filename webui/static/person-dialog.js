// The Edit person dialog (administrators) of People (the Edit button of a row, ?person=<id>&ptab=<tab>); on the person
// page (detail.html, through EditDialogs.personPage) its tabs are page tabs instead (attach and show below). Tabs Details (account), Profile,
// Qualifications, API keys and Aliases; the Edit button follows the tab (Edit account, Edit profile, Edit aliases; a
// click on a value opens it at that field); ⋯ has the rare account actions. The server checks every change.
//   PersonDialog.open(id, ctx)   ctx: {tab, people(), me(), profileOn, mailOn, reload() (after a change: the page reads
//     its data again; people() then has the new state), tabChanged(tab), select(id) (the dialog shows another person, or none),
//     closed(), profileSaved(), page (true on the person's own page: no Pilot page link; Remove user and Merge leave it)}
//   PersonDialog.attach(id, ctx) (ctx as for open, plus more, notices and changed()), .show(tab, target), .tabs(id), .pending(id)
//   PersonDialog.close(), .current() ({id, tab} while open), .showSetup(...) (Add user), .noAutofill(form)
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let ctx = {}, people = {users: []}, me = null, profileOn = false, mailOn = false;
  let selectedPerson = null, selectedTab = 'details', qualificationManager = null, panelGeneration = 0;
  const personTabs = user => ['details', ...(profileOn && !user?.is_external ? ['profile'] : []), 'qualifications', 'api', 'aliases'];
  const activeAccountLabel = u => {
    if (!u.is_active || u.is_external) return '';
    const ways = [u.has_sso ? 'TU Delft SSO' : '', u.has_password && !u.password_ended ? 'Local' : ''].filter(Boolean);
    return ways.length ? 'Active · ' + ways.join(' + ') : '';
  };
  const today = () => Times.today();
  // After a change: the page reads its data again, then the open person is shown with it.
  async function load() {
    await ctx.reload?.();
    people = ctx.people?.() || people;
    me = ctx.me?.() || me;
    if ($('personDialog').open || ctx.target) renderPersonPanel();
    await ctx.changed?.();  // the person page: its header and tab labels follow
  }
  function goTo(id) { selectedPerson = id; selectedTab = 'details'; ctx.select?.(id); }
  async function adminApi(url, options) {
    const r = await fetch(url, options);
    if (r.status === 401) { location.href = '/login'; throw new Error('Please sign in again.'); }
    const data = await r.json().catch(() => { throw new Error(`Invalid server response (${r.status}). Reload before retrying.`); });
    if (!r.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  // A change through the API: the error goes to out; true when it worked (the caller reloads).
  async function call(method, url, body, out) {
    try {
      await adminApi(url, {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
      out.textContent = '';
      return true;
    } catch (error) { out.textContent = error.message; return false; }
  }
  // One small dialog for the ⋯ actions; OK runs the action (true closes it).
  function actDialog(title, body, okLabel, run) {
    $('pdActTitle').textContent = title;
    $('pdActBody').innerHTML = body;
    $('pdActError').textContent = '';
    $('pdActOk').textContent = okLabel;
    $('pdActForm').onsubmit = async event => {
      event.preventDefault();
      $('pdActOk').disabled = true;
      try { if (await run($('pdActError'))) $('pdActDialog').close(); } finally { $('pdActOk').disabled = false; }
    };
    $('pdActDialog').showModal();
    $('pdActBody').querySelector('input, select')?.focus();
  }
  // ⋯: a small menu that closes on a click elsewhere or Escape.
  const closeMenus = () => { $('pdMoreMenu').hidden = true; $('pdMoreBtn').setAttribute('aria-expanded', 'false'); };

  const style = document.createElement('style');
  style.textContent = `
    #setupBox { border-color:var(--acc); margin:0 0 10px; }
    #setupUrl { width:100%; margin-top:8px; }
    label.field { display:flex; flex-direction:column; gap:2px; font-size:12px; color:var(--mute); }
    label.field input { font-size:14px; color:var(--txt); }
    .alias-chips { display:flex; flex-wrap:wrap; gap:6px; margin:4px 0 10px; }
    .alias-chip { display:inline-flex; align-items:center; gap:4px; }
    .alias-chip button { border:0; background:none; padding:0 2px; color:var(--mute); cursor:pointer; font-size:11px; }
    .alias-chip button:hover { color:var(--err); }
    .alias-add { display:flex; gap:6px; } .alias-add input { flex:1; }
    #personDialog { width:min(760px, calc(100% - 32px)); }
    .panel-actions { display:flex; gap:6px; align-items:center; }
    .pilot-link { font-size:13px; font-weight:400; margin-left:8px; }
    .tab-head { display:flex; align-items:center; gap:10px; margin:0 0 8px; }
    .tab-head h3 { margin:0; font-size:14px; }
    .tab-head details { margin-left:auto; }
    #personContent .kv { margin-bottom:10px; grid-template-columns:minmax(0,11em) minmax(0,1fr); }  /* account and profile labels line up */
    .edit-val, .edit-key { cursor:pointer; border-radius:4px; }
    .edit-val:hover, .edit-key:hover { background:var(--hover); box-shadow:0 0 0 3px var(--hover); }
    .edit-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px; }
    .edit-grid .wide, .edit-grid div.field { grid-column:1 / -1; }
    .edit-grid div.field { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--mute); }
    .edit-grid div.field label { font-size:14px; color:var(--txt); }
    #pdEditDialog { width:min(640px, calc(100% - 32px)); }
    #pdEditDialog textarea, #profileForm textarea { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px; resize:vertical; }
    .field-error { color:var(--err); font-size:12px; }
    .field-error:empty, .dialog-error:empty { display:none; }
    .person-header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; }
    #personHeading { font-size:20px; margin:0; }
    #personIdentity { color:var(--mute); margin:4px 0 12px; }
    .account-help { margin:10px 0; }
    .edit-grid input[readonly] { background:transparent; border-style:dashed; color:var(--mute); cursor:default; }  /* from TU Delft */
    dialog input[type=search] { -webkit-appearance:none; appearance:none; }  /* text fields made search fields (noAutofill) */
    dialog input[type=search]::-webkit-search-cancel-button { display:none; }
    .sso-kv { grid-template-columns:minmax(0,14em) minmax(0,1fr); font-size:13px; }
    .sso-kv > span { overflow-wrap:anywhere; } .sso-kv > span.mute { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    table.merge-plan { width:100%; border-collapse:collapse; font-size:13px; }
    table.merge-plan td { padding:3px 4px; border-bottom:1px solid var(--line); }
    table.merge-plan td:last-child { text-align:right; }
    #personContent { padding-top:16px; }
    .panel-row { display:flex; gap:8px; flex-wrap:wrap; align-items:end; margin:12px 0; }
    #personDialog button.sec { background:var(--sec); color:var(--txt); }
    #personDialog .menu-wrap, #pdMoreWrap { position:relative; }
    .pd-embedded .kv { grid-template-columns:minmax(0,11em) minmax(0,1fr); }
    .pd-embedded .tab-head h2 { margin:0; }
    .pd-embedded .tab-head h2 + button { margin-left:auto; }
    .pd-embedded [data-review="approve"], .pd-embedded [data-open-upload] { background:var(--btn); color:#fff; }  /* as on People */`;
  document.head.append(style);
  const holder = document.createElement('div');
  holder.innerHTML = `
  <dialog id="personDialog" class="entry-dialog" aria-labelledby="personHeading">
    <div id="personPanel">
      <div class="person-header">
        <h2 id="personHeading"></h2>
        <span class="panel-actions">
          <button type="button" class="sec" id="editPerson" onclick="PD.openEditPerson()">Edit account</button>
          <span class="menu-wrap" id="pdMoreWrap" hidden><button type="button" class="sec" id="pdMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>
            <div class="menu-pop" id="pdMoreMenu" role="menu" hidden></div></span>
          <button type="button" class="sec" id="closePerson" aria-label="Close" title="Close" onclick="this.closest('dialog').close()">Close</button></span>
      </div>
      <p id="personIdentity"></p>
      <p id="pdErr" class="dialog-error" role="alert"></p>
      <div id="setupBox" hidden>
        <strong id="setupHint"></strong>
        <input id="setupUrl" readonly>
        <div style="margin-top:8px"><button type="button" class="sec" onclick="PD.copySetup()">Copy link</button> <span id="copied" class="mute"></span></div>
      </div>
      <div class="seg-tabs" role="tablist" aria-label="Person" id="personTabs" hidden>
        <button type="button" role="tab" id="tab-details" aria-controls="personContent" onclick="PD.selectPersonTab('details')">Details</button>
        <button type="button" role="tab" id="tab-profile" aria-controls="personContent" onclick="PD.selectPersonTab('profile')" hidden>Profile</button>
        <button type="button" role="tab" id="tab-qualifications" aria-controls="personContent" onclick="PD.selectPersonTab('qualifications')">Qualifications</button>
        <button type="button" role="tab" id="tab-api" aria-controls="personContent" onclick="PD.selectPersonTab('api')">API keys</button>
        <button type="button" role="tab" id="tab-aliases" aria-controls="personContent" onclick="PD.selectPersonTab('aliases')">Aliases</button>
      </div>
      <div id="personContent" role="tabpanel"></div>
    </div>
  </dialog>
    <dialog class="entry-dialog" id="pdEditDialog" aria-labelledby="pdEditTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="pdEditTitle"></h2><button type="button" onclick="this.closest('dialog').close()">Close</button></div>
    <form id="pdEditForm" class="dialog-fields">
      <p class="mute" id="pdEditWhat" style="margin:0"></p>
      <div id="pdEditFields"></div>
      <p class="dialog-error" id="pdEditError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="pdEditSave">Save</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
    <dialog class="entry-dialog" id="mergeDialog" aria-labelledby="mergeTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="mergeTitle">Merge into…</h2><button type="button" onclick="this.closest('dialog').close()" aria-label="Close Merge">Close</button></div>
    <p class="mute" id="mergeIntro"></p>
    <p id="mergeError" class="dialog-error" role="alert"></p>
    <form class="dialog-fields" onsubmit="event.preventDefault();PD.mergeUser()">
      <label class="field">Keep account<select id="mergeInto" required onchange="PD.mergePreview()"></select></label>
      <table class="merge-plan" id="mergePlan" hidden></table>
      <div class="row"><button type="submit" class="primary" id="mergeButton" disabled>Merge</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
    <dialog class="entry-dialog" id="ssoDialog" aria-labelledby="ssoTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="ssoTitle">Move TU Delft sign-in</h2><button type="button" onclick="this.closest('dialog').close()" aria-label="Close Move TU Delft sign-in">Close</button></div>
    <p class="mute" id="ssoIntro"></p>
    <p id="ssoError" class="dialog-error" role="alert"></p>
    <form class="dialog-fields" onsubmit="event.preventDefault();PD.moveSso()">
      <label class="field">Move to<select id="ssoTo" onchange="document.getElementById('ssoNew').hidden = this.value !== 'new'"></select></label>
      <div class="dialog-fields" id="ssoNew" hidden>
        <label class="field">Username of the new account<input id="ssoHandle" maxlength="40" autocomplete="off"></label>
        <label class="field">Display name<input id="ssoDisplayName" maxlength="80" autocomplete="off"></label>
      </div>
      <label id="ssoEmailRow"><input type="checkbox" id="ssoEmail"> <span id="ssoEmailText"></span></label>
      <label id="ssoNameRow"><input type="checkbox" id="ssoName"> <span id="ssoNameText"></span></label>
      <div class="row"><button type="submit" class="primary">Move sign-in</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
  <dialog class="entry-dialog" id="pdActDialog" aria-labelledby="pdActTitle" style="width:min(460px,calc(100% - 32px))" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="pdActTitle"></h2><button type="button" onclick="this.closest('dialog').close()">Close</button></div>
    <form id="pdActForm" class="dialog-fields">
      <div id="pdActBody"></div>
      <p class="dialog-error" id="pdActError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="pdActOk">OK</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
  </dialog>`;
  document.body.append(...holder.children);
  $('pdMoreBtn').onclick = e => {
    e.stopPropagation();
    const open = $('pdMoreMenu').hidden;
    closeMenus();
    $('pdMoreMenu').hidden = !open;
    $('pdMoreBtn').setAttribute('aria-expanded', String(open));
    if (open) $('pdMoreMenu').querySelector('button:not([hidden]), a')?.focus();
  };
  $('pdMoreMenu').addEventListener('click', e => { if (e.target.closest('.ext-item')) closeMenus(); });
  document.addEventListener('click', e => { if (!e.target.closest('#pdMoreWrap')) closeMenus(); });
  $('personDialog').addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('pdMoreMenu').hidden) { e.preventDefault(); closeMenus(); $('pdMoreBtn').focus(); }
  });

  function selectPersonTab(tab) {
    selectedTab = tab;
    ctx.tabChanged?.(tab);
    renderPersonPanel();
  }
  $('personTabs').addEventListener('keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = personTabs(people.users.find(u => u.id === selectedPerson));
    const index = tabs.indexOf(selectedTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    selectPersonTab(tabs[next]);
    $('tab-' + selectedTab).focus();
  });
  $('personDialog').addEventListener('close', () => {
    $('setupBox').hidden = true;
    closeMenus();
    if (selectedPerson) { selectedPerson = null; ctx.closed?.(); }
  });
  // Read views; clicking a value the administrator may change opens its Edit dialog (account, profile or aliases) at that field.
  const editRow = (key, label, value) => `<span class="mute edit-key" data-edit-field="${key}" title="Click to change">${label}</span><span class="edit-val" data-edit-field="${key}" title="Click to change">${value || '<span class="mute">—</span>'}</span>`;
  const plainRow = (label, value) => `<span class="mute">${label}</span><span>${value || '<span class="mute">—</span>'}</span>`;
  function clickToEdit(e) {
    const value = e.target.closest('[data-edit-field]');
    if (!value || !value.closest('#personContent, .pd-embedded') || e.target.closest('a, button')) return;
    openEditPerson(value.dataset.editField);
  }
  $('personDialog').addEventListener('click', clickToEdit);
  // The person's profile (GET /api/users/<id>/profile), loaded for the Profile tab and Edit profile.
  let personProfile = null;
  async function loadPersonProfile(id) {
    if (!profileOn) return null;
    if (personProfile?.id !== id) personProfile = {id, data: await adminApi(`/api/users/${id}/profile`)};
    return personProfile.data;
  }
  function profileDetailsHTML(d) {
    const p = d.profile;
    const todo = (d.missing || []).filter(m => m !== 'profile').map(m => m === 'work' ? 'research / work' : m.replace('_', ' '));
    const state = !p ? 'Not filled in yet.' : todo.length ? 'Still to fill in: ' + todo.join(', ') + '.' : '';
    const sups = (p?.supervisors || []).map(s => s.id ? `<a href="/people/${s.id}">${esc(s.name)}</a>` : `${esc(s.name)} <span class="mute">(external)</span>`).join(' · ');
    const ended = p && !p.indefinite && p.end_date && p.end_date < today();
    return `${state ? `<p class="mute" style="margin:0 0 6px">${esc(state)} The person completes it at their next sign-in.</p>` : ''}
      <div class="kv">
      ${editRow('pfRole', 'Role', esc(p?.role || ''))}
      ${editRow('pfDept', 'Department', p?.department ? esc(p.department) + (p.department_group ? ` <span class="mute">(${esc(p.department_group)})</span>` : '') : '')}
      ${editRow('pfWork', 'Research / work', p?.work ? `<span style="white-space:pre-line">${esc(p.work)}</span>` : '')}
      ${editRow('pfSupInput', 'Supervisors', sups)}
      ${editRow('pfEnd', 'Expected end', p ? (p.indefinite ? 'Indefinite' : esc(p.end_date || '') + (ended ? ' <span class="mute">(passed)</span>' : '')) : '')}
      ${editRow('pfNumber', 'Student / employee no.', esc(p?.number || ''))}
      ${plainRow('Last confirmed', `<span class="mute">${esc(Times.date(p?.updated_at)) || '—'}</span>`)}
      </div>`;
  }
  // On the person page (PersonDialog.embed) the tab renders into a pane of the page, under a heading with its Edit
  // button; ⋯ sits in the page header. Otherwise into the dialog.
  const content = () => ctx.target || $('personContent');
  const TAB_TITLES = {details: 'Account', profile: 'Profile', aliases: 'Aliases'};
  function renderPersonPanel() {
    const generation = ++panelGeneration;
    const admin = !!me?.is_admin;
    const user = admin ? people.users.find(u => u.id === selectedPerson) : null;  // only administrators get the dialog
    if (ctx.target) {
      if (!user) { ctx.target.textContent = ''; return; }
      paintPersonMore(user);
      if (!personTabs(user).includes(selectedTab)) selectedTab = 'details';
      renderTab(user, generation);
      if (TAB_TITLES[selectedTab]) ctx.target.insertAdjacentHTML('afterbegin', `<div class="tab-head"><h2>${TAB_TITLES[selectedTab]}</h2>
        <button type="button" class="sec" onclick="PD.openEditPerson()">${EDIT_LABELS[editPart()]}</button></div>`);
      return;
    }
    if (!user) { if ($('personDialog').open) $('personDialog').close(); return; }
    if (!$('personDialog').open) { $('personDialog').showModal(); $('pdErr').textContent = ''; }
    const id = user.id, name = user.display_name || user.username;
    $('personHeading').innerHTML = esc(name) + (ctx.page ? '' : ` <a class="pilot-link" href="/people/${id}" title="Pilot page: flights, licences, projects">Pilot page ↗</a>`);
    $('personIdentity').textContent = `@${user.username}${user.is_external ? ' · External' : ''}`;
    $('personTabs').hidden = false;
    paintPersonMore(user);
    if (!personTabs(user).includes(selectedTab)) selectedTab = 'details';
    $('tab-profile').hidden = !personTabs(user).includes('profile');
    $('editPerson').textContent = EDIT_LABELS[editPart()];
    for (const tab of personTabs(user)) {
      $('tab-' + tab).setAttribute('aria-selected', String(selectedTab === tab));
      $('tab-' + tab).tabIndex = selectedTab === tab ? 0 : -1;
    }
    $('personContent').setAttribute('aria-labelledby', 'tab-' + selectedTab);
    renderTab(user, generation);
  }
  function renderTab(user, generation) {
    const id = user.id, name = user.display_name || user.username;
    if (selectedTab === 'qualifications') {
      content().innerHTML = '<div id="personQualifications">Loading qualifications...</div>';
      qualificationManager = new QualificationManager($('personQualifications'), id, true, () => {
        if (generation === panelGeneration) return load();
      });
      qualificationManager.editing = true;  // each qualification has its own actions; Add qualification for this person
      qualificationManager.name = name;  // the add dialog says for whom
      qualificationManager.load();
    } else if (selectedTab === 'profile') {
      content().innerHTML = `<div id="personProfile" role="status">Loading profile...</div>
        <details class="account-help"><summary>Help</summary><p>The profile is what the person fills in after signing in. What an administrator fills in for them (Edit profile, or a click on a value), the person checks at their next sign-in.</p></details>`;
      loadPersonProfile(id).then(d => {
        if (generation === panelGeneration) $('personProfile').innerHTML = profileDetailsHTML(d);
      }).catch(error => { if (generation === panelGeneration) $('personProfile').textContent = error.message; });
    } else if (selectedTab === 'aliases') {
      content().innerHTML = `<p class="mute">Aliases link PIC/PAC/GCS names in logs to this person. Unique display names match automatically; usernames match only if explicitly added as aliases. Review existing aliases if a short name is ambiguous.</p>
        <div class="edit-val" data-edit-field="aliases" title="Click to change">${(user.aliases || []).map(alias => `<span class="chip">${esc(alias)}</span>`).join('') || '<span class="mute">No aliases.</span>'}</div>`;
    } else if (selectedTab === 'api') {
      content().innerHTML = `<div class="tab-head"><h3>API keys</h3>
        <details><summary>Help</summary><p>Full key secrets are shown only when created and cannot be retrieved. Only key details are listed here. Tick a key to narrow its scopes or revoke it; revoking stops scripts using it immediately. Users create keys on My account.</p></details></div>
        <div id="personApiKeys" role="status">Loading API keys...</div>
        <div id="keyBar" class="sel-bar" hidden role="region" aria-label="Ticked keys"><strong id="keySelCount"></strong>
          <button type="button" id="keyNarrow">Narrow scopes…</button><button type="button" id="keyRevoke">Revoke…</button>
          <button type="button" class="x" onclick="PD.clearKeys()">Clear</button></div>`;
      loadPersonKeys(id, generation);
    } else {
      const project = people.projects.find(p => p.id === user.default_project_id);
      const signIn = activeAccountLabel(user) || (user.is_external ? 'External, no sign-in' : !user.is_active ? 'Account disabled' : user.provider === 'saml' ? 'TU Delft SSO' : user.password_ended ? 'Password sign-in ended' : 'No local password set');
      content().innerHTML = `<div class="kv">
        ${editRow('handle', 'Username', esc(user.username))}
        ${editRow('display_name', 'Display name', esc(user.display_name || ''))}
        ${editRow('email', 'Email', esc(user.email || ''))}
        ${editRow('default_project', 'Default project', esc(project?.name || 'No default'))}
        ${editRow('operator', 'Flies for', esc(operatorLabelById(user.operator_id)))}
        ${editRow('is_admin', 'Access', user.is_admin ? 'Administrator' : user.is_external ? 'External crew' : 'Standard account')}
        ${people.module_roles?.length && !user.is_external ? editRow('module_roles', 'Admin roles', esc((user.module_roles || []).join(', '))) : ''}
        ${plainRow('Sign-in', esc(signIn))}
        ${plainRow('Last sign-in', user.last_login ? esc(Times.dateTime(user.last_login, {seconds: true, label: true})) : 'Never')}
        ${user.is_external ? '' : plainRow('Password', user.provider === 'saml' ? 'Managed by identity provider'
          : (user.has_password ? 'Chosen' : 'Not set') + (!user.password_until ? '' : user.password_ended ? ` · ended ${esc(user.password_until)}` : ` · valid until ${esc(user.password_until)}`))}
        ${user.has_sso && user.provider !== 'saml' ? plainRow('TU Delft sign-in', 'Linked') : ''}
        </div>
        ${user.has_sso ? `<details class="account-help" id="ssoData" ontoggle="if (this.open) PD.loadPersonSso(${user.id}, ${generation})"><summary>TU Delft SSO data</summary><div id="ssoDataBody" role="status">Loading...</div></details>` : ''}
        <details class="account-help"><summary>Help</summary>
        <p>With a TU Delft sign-in, the display name and email follow TU Delft's at every sign-in (the old name stays an alias) and cannot be edited here once they have signed in since (before that, a wrong value can still be corrected). TU Delft SSO data lists everything TU Delft sent at the last sign-in.</p>
        <p>The username is only the local sign-in name, not an automatic log match. Unique display names and explicit aliases match logs. Previous unambiguous display names remain aliases; username changes do not add aliases. Existing records and SSO links stay attached.</p>
        <p>Active means an enabled TU Delft SSO account or a local account with a password. It does not describe recent activity or qualifications. Local accounts without a password cannot sign in until a password is set.</p>
        <p>Password valid until (Edit account) ends the password sign-in after that day, for example for a guest. TU Delft SSO keeps working, and the profile, flights and API keys stay. Clear or move the date to allow it again.</p>
        <p>Administrators have access to all projects, accounts and private qualification evidence. External people are crew of another operator: flights stay linked, but they cannot sign in or access projects.</p>
        <p>⋯ has the rare actions: set or reset the password, remove it, move a TU Delft sign-in matched to the wrong person or remove it (the account becomes a local one), merge two accounts of one person (flights, records, uploads, projects, qualifications and API keys move to the account you keep; this account's names become aliases) and remove the person (uploaded logs are kept). Merges and moves are recorded in the audit log.</p></details>`;
    }
  }
  // ⋯ of the open person (administrators): password, sign-in, merge and remove; [[label, run, danger]]. Also the ⋯ of
  // a row on People (PersonDialog.more): the setup link shows in the Edit person dialog, so that one opens it first.
  function personMore(user, fromRow) {
    const items = [];
    if (me?.is_admin) {
      const id = user.id;
      const setup = () => { if (fromRow) ctx.edit?.(id); newSetupLink(id); };
      if (!user.is_external && ['local', 'log'].includes(user.provider)) items.push([user.has_password ? 'Reset password…' : 'Set password…', setup]);
      if (user.provider === 'local' && user.has_password) items.push(['Remove password…', () => removePassword(id), true]);
      if (user.has_sso) items.push(['Move TU Delft sign-in…', () => openSsoMove(id)]);
      if (user.has_sso) items.push(['Remove TU Delft sign-in…', () => removeSso(id), true]);
      if (id !== me.id) items.push(['Merge into…', () => openMerge(id)], ['Remove user…', () => removeUser(id), true]);
    }
    return items;
  }
  function paintPersonMore(user) {
    const items = personMore(user);
    $('pdMoreMenu').innerHTML = items.map(([label, , danger], i) =>
      `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${label}</button>`).join('');
    $('pdMoreMenu').onclick = e => { const b = e.target.closest('[data-more]'); if (b) { closeMenus(); items[+b.dataset.more][1](); } };
    $('pdMoreWrap').hidden = !items.length;
  }
  // The Edit dialog: fields, then Save sends what changed; an error stays at its field and keeps the dialog open.
  // Password managers (LastPass, 1Password, Bitwarden, Dashlane) take a Username field for a sign-in form and fill in
  // the administrator's own login; these dialogs edit other people, so they are told to leave the fields alone. LastPass
  // ignores its own data-lpignore marker, but skips search fields: plain text fields become type=search (same look).
  function noAutofill(root) {
    root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])').forEach(input => {
      if (input.type === 'text') input.type = 'search';
      input.autocomplete = 'off';
      for (const [k, v] of [['data-lpignore', 'true'], ['data-1p-ignore', ''], ['data-bwignore', ''], ['data-form-type', 'other']])
        input.setAttribute(k, v);
    });
  }
  // LastPass still fills in the administrator's own username (it goes by the label, whatever the markers and type).
  // What a person types or pastes is a trusted input event, a password manager's fill is not: a field nobody typed in
  // goes back to the value the dialog opened with (its value attribute), on screen and before Save.
  let autofillTimer = 0;
  function undoAutofill(root) {
    const fields = [...root.querySelectorAll('input[type=search], input[type=email], input[type=text]')];
    fields.forEach(input => input.addEventListener('input', event => { if (event.isTrusted) input.dataset.typed = '1'; }));
    const undo = () => fields.forEach(input => {
      if (!input.dataset.typed && input.value !== input.defaultValue) input.value = input.defaultValue;
    });
    clearInterval(autofillTimer);
    autofillTimer = setInterval(() => { if ($('pdEditDialog').open) undo(); else clearInterval(autofillTimer); }, 200);
    return undo;
  }
  function editDialog(title, what, fields, save, focus) {
    $('pdEditTitle').textContent = title;
    $('pdEditWhat').textContent = what;
    $('pdEditFields').innerHTML = fields;
    noAutofill($('pdEditFields'));
    const undo = undoAutofill($('pdEditFields'));
    $('pdEditError').textContent = '';
    $('pdEditForm').onsubmit = async event => {
      event.preventDefault();
      undo();
      $('pdEditFields').querySelectorAll('[data-error]').forEach(el => { el.textContent = ''; });
      $('pdEditError').textContent = '';
      $('pdEditSave').disabled = true;
      try {
        const failed = await save(key => $('pdEditFields').querySelector(`[data-error="${key}"]`) || $('pdEditError'));
        if (failed) { $('pdEditError').textContent = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; await load(); return; }
        $('pdEditDialog').close();
        await load();
      } finally { $('pdEditSave').disabled = false; }
    };
    $('pdEditDialog').showModal();
    const target = focus && $('pdEditFields').querySelector(`[name="${focus}"], #${focus}`);
    (target || $('pdEditFields').querySelector('input, select, textarea'))?.focus();
  }
  const field = (key, label, control, wide) => `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>`;
  const val = name => $('pdEditFields').querySelector(`[name=${name}]`);
  // Edit the open person (administrators), one small dialog per part, chosen by the tab (or by the value clicked):
  // Edit account (Details, Qualifications, API keys), Edit profile (Profile) and Edit aliases (Aliases). Save sends only
  // what changed, each part to its own endpoint as before (account, operator, admin/external, profile, aliases).
  const editPart = focus => focus ? (focus === 'aliases' ? 'aliases' : focus.startsWith('pf') ? 'profile' : 'account')
    : selectedTab === 'profile' ? 'profile' : selectedTab === 'aliases' ? 'aliases' : 'account';
  const EDIT_LABELS = {account: 'Edit account', profile: 'Edit profile', aliases: 'Edit aliases'};
  async function openEditPerson(focus) {
    const user = people.users.find(u => u.id === selectedPerson);
    if (!user || !me?.is_admin) return;
    const part = editPart(focus), name = user.display_name || user.username;
    if (part === 'aliases') return editAliases(user, name);
    if (part === 'profile') return editProfile(user, name, focus);
    const self = user.id === me.id;
    const projects = '<option value="">No default</option>' + people.projects.filter(p => !p.archived || p.id === user.default_project_id).map(p => `<option value="${p.id}"${p.id === user.default_project_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    // the username field is name="handle" (and Add user's #newHandle): password managers take a field named username
    // for a sign-in field and fill in the administrator's own login
    editDialog(`Edit account ${name}`, `@${user.username}`, `<div class="edit-grid">
      ${field('username', 'Username', `<input name="handle" required maxlength="40" autocomplete="off" value="${esc(user.username)}">`)}
      ${field('display_name', 'Display name' + (user.sso_synced ? ' (from TU Delft)' : ''), `<input name="display_name" maxlength="80" value="${esc(user.display_name || '')}"${user.sso_synced ? ' readonly title="From TU Delft: it follows their name at every sign-in"' : ''}>`)}
      ${field('email', 'Email' + (!user.email ? ' (optional)' : user.sso_synced ? ' (from TU Delft)' : ''), `<input name="email" type="email" maxlength="120" value="${esc(user.email || '')}"${user.email ? ' required' : ''}${user.sso_synced && user.email ? ' readonly title="From TU Delft: it follows their address at every sign-in"' : ''}
        ${user.email ? '' : 'title="Accounts made before email became required may have none; once set it can be changed, not removed"'}>`)}
      ${field('default_project', 'Default project', `<select name="default_project">${projects}</select>`)}
      ${user.is_external || user.provider === 'saml' ? '' : field('password_until', 'Password valid until (optional)', `<input name="password_until" type="date" value="${esc(user.password_until || '')}" title="Last day the password signs in. TU Delft SSO is not affected. Empty: no end date.">`)}
      ${field('operator', 'Flies for', `<select name="operator" title="Their flights are under this operator unless the flight, its project or its location says otherwise">${operatorOptions(user.operator_id)}</select>`)}
      <div class="field" data-field="access">Access
        ${user.is_external ? '' : `<label><input type="checkbox" name="is_admin"${user.is_admin ? ' checked' : ''}${self ? ' disabled title="Ask another administrator to remove your admin rights."' : ''}> Administrator <span class="mute">(all projects, accounts and private qualification evidence)</span></label>`}
        ${self || user.is_admin ? '' : `<label><input type="checkbox" name="is_external"${user.is_external ? ' checked' : ''}> External <span class="mute">(crew of another operator: cannot sign in, loses project access; flights stay linked)</span></label>`}
        <span class="field-error" data-error="access"></span></div>
      ${people.module_roles?.length && !user.is_external ? `<div class="field" data-field="module_roles">Admin roles
        ${people.module_roles.map((r, i) => `<label><input type="checkbox" name="role_${esc(r.scope)}"${i ? '' : ' id="module_roles"'}${(user.module_roles || []).includes(r.scope) ? ' checked' : ''}> ${esc(r.scope)} <span class="mute">(manages the admin parts of the ${esc(r.module)} module; being Administrator gives no role)</span></label>`).join('')}
        <span class="field-error" data-error="module_roles"></span></div>` : ''}
    </div>`, async out => {
      let failed = 0;
      const account = [['handle', 'username'], ['display_name', 'display_name'], ['email', 'email']]
        .some(([f, k]) => val(f).value.trim() !== (user[k] || ''))
        || String(user.default_project_id ?? '') !== val('default_project').value;
      if (account && !await call('PUT', `/api/admin/users/${user.id}/profile`, {username: val('handle').value, display_name: val('display_name').value,
        email: val('email').value, default_project_id: val('default_project').value || null}, out('username'))) failed++;
      if (val('password_until') && val('password_until').value !== (user.password_until || '')
          && !await call('PUT', `/api/admin/users/${user.id}`, {password_until: val('password_until').value || null}, out('password_until'))) failed++;
      if (String(user.operator_id ?? '') !== val('operator').value
          && !await call('PUT', `/api/admin/users/${user.id}/operator`, {operator_id: val('operator').value ? +val('operator').value : null}, out('operator'))) failed++;
      if (val('is_admin') && val('is_admin').checked !== !!user.is_admin
          && !await call('PUT', `/api/admin/users/${user.id}/admin`, {is_admin: val('is_admin').checked}, out('access'))) failed++;
      if (val('is_external') && val('is_external').checked !== !!user.is_external
          && !await call('PUT', `/api/admin/users/${user.id}/external`, {is_external: val('is_external').checked}, out('access'))) failed++;
      for (const r of (user.is_external ? [] : people.module_roles || [])) {
        const box = val(`role_${r.scope}`), had = (user.module_roles || []).includes(r.scope);
        if (box && box.checked !== had && !await call(box.checked ? 'POST' : 'DELETE', box.checked ? '/api/admin/module-scopes'
            : `/api/admin/module-scopes/${user.id}/${encodeURIComponent(r.scope)}`, box.checked ? {user_id: user.id, scope: r.scope} : undefined,
            out('module_roles'))) failed++;
      }
      if (account && self) me = await adminApi('/api/me').then(x => x.user);
      return failed;
    }, focus === 'is_admin' ? (user.is_external ? 'is_external' : 'is_admin') : focus);
    const operator = val('operator');
    operator.onchange = () => pickNewOperator(operator, people.operators, () => { operator.innerHTML = operatorOptions(user.operator_id); }, String(user.operator_id ?? ''));
  }
  async function editProfile(user, name, focus) {
    let d = null;
    try { d = await loadPersonProfile(user.id); } catch (error) { $('pdErr').textContent = error.message; return; }
    if (!d) return;
    profileEdit = {id: user.id, sups: (d.profile?.supervisors || []).map(s => ({id: s.id, name: s.name})),
      options: {...d.options, supervisors: d.options.supervisors.filter(s => s.id !== user.id)}};
    let before = '';
    editDialog(`Edit profile ${name}`, 'Fields may stay empty, but what is filled in must be valid. The person checks the profile at their next sign-in.',
      profileFormHTML(d), async out => {
        if (JSON.stringify(profileBody()) === before) return 0;
        try { await savePersonProfile(); return 0; } catch (error) { out('profile').textContent = error.message; return 1; }
      }, focus === 'pfEnd' && d.profile?.indefinite ? 'pfIndef' : focus);
    renderProfileSups();
    before = JSON.stringify(profileBody());
  }
  // Aliases as chips: ✕ removes one, the field and Add (or Enter) add one; Save adds and removes only the differences.
  function editAliases(user, name) {
    const was = user.aliases || [], list = [...was];
    editDialog(`Edit aliases ${name}`, 'Names in logs (PIC, PAC, GCS) that link to this person. Unique display names match without an alias.', `
      <div class="alias-chips" id="aliasChips"></div>
      <div class="alias-add"><input id="aliasNew" maxlength="80" placeholder="Name as written in logs" aria-label="New alias">
        <button type="button" class="sec" id="aliasAdd">Add</button></div><span class="field-error" data-error="aliases"></span>`, async out => {
      add();
      let failed = 0;
      for (const alias of was.filter(a => !list.includes(a))) if (!await call('DELETE', '/api/admin/aliases', {alias}, out('aliases'))) failed++;
      for (const alias of list.filter(a => !was.includes(a))) if (!await call('POST', '/api/admin/aliases', {user_id: user.id, alias}, out('aliases'))) failed++;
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

  const keyTicks = new Set();
  // Everything TU Delft sent at the person's last sign-in (administrators; GET /api/admin/users/<id>/sso).
  async function loadPersonSso(id, generation) {
    const body = $('ssoDataBody');
    try {
      const d = await adminApi(`/api/admin/users/${id}/sso`);
      if (generation !== panelGeneration) return;
      const when = d.received_at ? esc(Times.dateTime(d.received_at, {seconds: true, label: true})) : '';
      body.innerHTML = !d.attributes ? '<p class="mute">Nothing yet: saved from the next TU Delft sign-in.</p>'
        : `<p class="mute">Received ${when}</p><div class="kv sso-kv">${Object.entries(d.attributes).map(([name, values]) =>
            `<span class="mute" title="${esc(name)}">${esc(name)}</span><span>${values.map(esc).join('<br>') || '<span class="mute">empty</span>'}</span>`).join('')}</div>`;
    } catch (error) {
      if (generation === panelGeneration) body.textContent = error.message;
    }
  }
  async function loadPersonKeys(id, generation) {
    try {
      const keys = await adminApi(`/api/admin/users/${id}/keys`);
      if (generation !== panelGeneration) return;
      for (const k of [...keyTicks]) if (!keys.some(key => key.id === k)) keyTicks.delete(k);
      const stamp = value => value ? esc(Times.dateTime(value, {seconds: true, label: true})) : 'Never';
      $('personApiKeys').innerHTML = keys.length ? `<div class="scroll"><table>
        <thead><tr><th class="chk"></th><th>Name</th><th>Scopes</th><th>Prefix</th><th>Created</th><th>Last used</th></tr></thead>
        <tbody>${keys.map(key => `<tr><td class="chk"><input type="checkbox" aria-label="Select key ${esc(key.name)}" data-key="${key.id}"${keyTicks.has(key.id) ? ' checked' : ''}></td>
          <td>${esc(key.name)}</td><td>${esc(key.scopes ? key.scopes.join(' ') : 'full (old)')}</td><td><code>${esc(key.prefix)}…</code></td>
          <td>${stamp(key.created_at)}</td><td>${stamp(key.last_used_at)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="mute">No API keys.</p>';
      const paint = () => {
        const ticked = keys.filter(k => keyTicks.has(k.id));
        $('keyBar').hidden = !ticked.length;
        $('keySelCount').textContent = `${ticked.length} selected`;
        const one = ticked.length === 1 ? ticked[0] : null;
        $('keyNarrow').disabled = !(one && (!one.scopes || one.scopes.length > 1));
        $('keyNarrow').title = ticked.length !== 1 ? 'Tick one key to narrow its scopes' : $('keyNarrow').disabled ? 'This key has only one scope left' : '';
        $('keyNarrow').onclick = () => one && narrowPersonKey(id, one.id, one.scopes);
        $('keyRevoke').onclick = () => revokePersonKeys(id, ticked);
      };
      $('personApiKeys').onchange = e => { const box = e.target.closest('[data-key]'); if (!box) return; box.checked ? keyTicks.add(+box.dataset.key) : keyTicks.delete(+box.dataset.key); paint(); };
      paint();
    } catch (error) {
      if (generation === panelGeneration) $('personApiKeys').textContent = `Could not load API keys: ${error.message}`;
    }
  }

  const KEY_SCOPES = ['read', 'logs:upload', 'logs:edit', 'documents:upload', 'documents:manage', 'admin'];
  const ADMIN_KEY_SCOPES = ['documents:upload', 'documents:manage', 'admin'];
  // Take scopes away from someone's key; it never gets one back. An old full key (scopes null) has everything the
  // person may do except managing documents (scopes.old_full).
  function narrowPersonKey(id, keyId, current) {
    const admin = !!people.users.find(u => u.id === id)?.is_admin;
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
        await adminApi(`/api/admin/users/${id}/keys/${keyId}`, {method:'PUT', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({scopes: chosen})});
        $('pdErr').textContent = '';
        if (selectedPerson === id && selectedTab === 'api') renderPersonPanel();
      } catch (error) { $('pdErr').textContent = error.message; }
    });
    dialog.showModal();
  }

  function revokePersonKeys(id, keys) {
    actDialog(keys.length === 1 ? 'Revoke API key' : `Revoke ${keys.length} API keys`, `<p style="margin:0">Revoke ${keys.map(k => `<b>${esc(k.name)}</b>`).join(', ')}?
      Scripts using ${keys.length === 1 ? 'it' : 'them'} stop working immediately. This cannot be undone.</p>`, 'Revoke', async out => {
      for (const key of keys) if (!await call('DELETE', `/api/admin/users/${id}/keys/${key.id}`, null, out)) return false;
      keyTicks.clear();
      if (selectedPerson === id && selectedTab === 'api') renderPersonPanel();
      return true;
    });
  }
  // The form of Edit profile (administrators), saved with the person's own rules.
  let profileEdit = null;
  function profileFormHTML(d) {
    const p = d.profile || {}, o = profileEdit.options;
    const todo = (d.missing || []).filter(m => m !== 'profile').map(m => m === 'work' ? 'research / work' : m.replace('_', ' '));
    const groups = [...new Set(o.departments.map(x => x.grp || ''))];
    const depts = groups.map(grp => {
      const items = o.departments.filter(x => (x.grp || '') === grp)
        .map(x => `<option value="${x.id}"${x.id === p.department_id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
      return grp ? `<optgroup label="${esc(grp)}">${items}</optgroup>` : items;
    }).join('');
    const state = !d.profile ? 'not filled in yet' : todo.length ? 'still to fill in: ' + todo.join(', ') : '';
    return `${state ? `<p class="mute" style="margin:0">Profile ${esc(state)}</p>` : ''}
      <div class="edit-grid" id="profileForm">
      <label class="field">Role<select id="pfRole"><option value="">Choose…</option>${o.roles.map(r =>
        `<option value="${r.id}"${r.id === p.role_id ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
      <label class="field">Department / section<select id="pfDept" onchange="document.getElementById('pfDeptText').hidden=this.value!=='other'">
        <option value="">Choose…</option>${depts}<option value="other"${!p.department_id && p.department_text ? ' selected' : ''}>Other… (type it)</option></select>
        <input id="pfDeptText" maxlength="120" value="${esc(p.department_text || '')}" placeholder="Department or section"${!p.department_id && p.department_text ? '' : ' hidden'}></label>
      <label class="field">Expected end<input type="date" id="pfEnd" value="${esc(p.end_date || '')}"${p.indefinite ? ' disabled' : ''}></label>
      <label class="field">&nbsp;<span><input type="checkbox" id="pfIndef"${p.indefinite ? ' checked' : ''} onchange="document.getElementById('pfEnd').disabled=this.checked"> Indefinite</span></label>
      <label class="field">Student / employee no.<input id="pfNumber" maxlength="40" autocomplete="off" value="${esc(p.number || '')}"></label>
      <label class="field wide">Research / work<textarea id="pfWork" rows="3" maxlength="1000">${esc(p.work || '')}</textarea></label>
      <div class="field wide">Supervisors <span id="pfSups"></span>
        <span class="panel-row" style="margin:4px 0 0"><input id="pfSupInput" list="pfSupList" maxlength="120" placeholder="Type a name and pick it from the list"
          onchange="PD.addProfileSup()" onkeydown="if(event.key==='Enter'){event.preventDefault();PD.addProfileSup()}">
        <button type="button" class="sec" onclick="PD.addProfileSup(true)" title="Add the typed name as a supervisor without an account here">Add external</button></span>
        <datalist id="pfSupList">${o.supervisors.map(s => datalistOption(s.name)).join('')}</datalist></div>
      <span class="field-error wide" data-error="profile"></span></div>`;
  }
  function renderProfileSups() {
    $('pfSups').innerHTML = profileEdit.sups.map((s, i) => `<span class="chip">${s.id ? '' : 'External: '}${esc(s.name)}<button type="button"
      aria-label="Remove ${esc(s.name)}" onclick="PD.dropSup(${i})">×</button></span>`).join('') || '<span class="mute">none</span>';
  }
  function addProfileSup(external) {
    const input = $('pfSupInput'), text = input.value.trim();
    if (!text) return;
    if (external) {
      if (!profileEdit.sups.some(s => !s.id && s.name.toLowerCase() === text.toLowerCase())) profileEdit.sups.push({name: text});
    } else {
      const hit = profileEdit.options.supervisors.find(s => s.name.toLowerCase() === text.toLowerCase());
      if (!hit) return;
      if (!profileEdit.sups.some(s => s.id === hit.id)) profileEdit.sups.push({id: hit.id, name: hit.name});
    }
    input.value = '';
    renderProfileSups();
  }
  function profileBody() {
    const dept = $('pfDept').value;
    return {role_id: +$('pfRole').value || null, department_id: dept && dept !== 'other' ? +dept : null,
      department_text: dept === 'other' ? $('pfDeptText').value : null, indefinite: $('pfIndef').checked,
      end_date: $('pfIndef').checked ? null : $('pfEnd').value, number: $('pfNumber').value, work: $('pfWork').value,
      supervisors: profileEdit.sups.map(s => s.id ? {id: s.id} : {name: s.name})};
  }
  async function savePersonProfile() {
    await adminApi(`/api/users/${profileEdit.id}/profile`, {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(profileBody())});  // an error is shown in the Edit dialog
    personProfile = null;  // read again for the Profile tab
    await ctx.profileSaved?.();  // People: table, Profiles and Supervision
  }

  // Profile options (roles and departments of the person profile), admins in Edit mode.
  function showSetup(url, username, hasPassword, expiresAt, mailedTo) {
    const until = Times.dateTime(expiresAt, {label: true});
    $('setupHint').textContent = (hasPassword
      ? username + ' can open this link once, until ' + until + ', and choose a new password. The current password keeps working until then.'
      : username + ' can open this link once, until ' + until + ', and choose a password.')
      + (mailedTo ? ' It is being emailed to ' + mailedTo + '.' : hasPassword ? '' : ' Send them the link.');
    $('setupUrl').value = url;
    $('copied').textContent = '';
    $('setupBox').hidden = false;
    $('setupUrl').focus();
    $('setupUrl').select();
  }
  async function copySetup() {
    try { await navigator.clipboard.writeText($('setupUrl').value); $('copied').textContent = 'Copied.'; }
    catch { $('copied').textContent = 'Select the link and copy it.'; }
  }
  async function newSetupLink(id) {
    const u = people.users.find(x => x.id === id);
    const r = await fetch('/api/admin/users/' + id + '/setup-link', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({send_email: mailOn})});
    if (!r.ok) { $('pdErr').textContent = ((await r.json().catch(() => ({}))).error) || 'failed'; return; }
    const data = await r.json();
    $('pdErr').textContent = '';
    showSetup(data.setup_url, u ? u.username : 'This user', !!(u && u.has_password), data.expires_at, data.mailed_to);
  }
  function removePassword(id) {
    const u = people.users.find(x => x.id === id);
    actDialog('Remove password', `<p style="margin:0">Remove password sign-in for <b>${esc(u ? u.username : 'this user')}</b>? The profile and all linked information are kept. Unused password links stop working. Existing sessions and API keys are not revoked.</p>`,
      'Remove password', async out => {
        if (!await call('DELETE', '/api/admin/users/' + id + '/password', null, out)) return false;
        $('setupBox').hidden = true;
        $('setupUrl').value = '';
        await load();
        return true;
      });
  }
  function removeSso(id) {
    const u = people.users.find(x => x.id === id);
    actDialog('Remove TU Delft sign-in', `<p style="margin:0">Remove the TU Delft sign-in of <b>${esc(u ? (u.display_name || u.username) : 'this user')}</b>? The account and everything linked to it stay; it becomes a local account whose name and email can be edited. Use Set password… for a normal login. The saved TU Delft data is removed. A later TU Delft sign-in with the same email address links this account again, so change the email if that should not happen. Existing sessions and API keys are not revoked.</p>`,
      'Remove TU Delft sign-in', async out => {
        if (!await call('DELETE', '/api/admin/users/' + id + '/sso', null, out)) return false;
        await load();
        return true;
      });
  }
  function removeUser(id) {
    const u = people.users.find(x => x.id === id);
    actDialog('Remove user', `<p style="margin:0">Remove <b>${esc(u ? (u.display_name || u.username) : 'this user')}</b>? They can no longer sign in. Logs they uploaded are kept.</p>`,
      'Remove user', async out => {
        if (!await call('DELETE', '/api/admin/users/' + id, null, out)) return false;
        if (ctx.page) { location.replace('/people'); return true; }  // its page is gone
        goTo(null);
        await load();
        return true;
      });
  }

  // Merging two accounts of one person and moving a wrongly matched TU Delft sign-in (TECHNICAL.md, "Accounts").
  const personLabel = u => `${u.display_name || u.username} · ${u.is_external ? 'external' : u.provider === 'saml' ? 'TU Delft' : u.has_sso ? 'local + TU Delft' : 'local'} · ${u.username}`;
  let mergeSource = null, ssoSource = null;
  function openMerge(id) {
    mergeSource = people.users.find(u => u.id === id);
    $('mergeTitle').textContent = `Merge ${mergeSource.display_name || mergeSource.username} into…`;
    $('mergeIntro').textContent = `Everything of ${mergeSource.display_name || mergeSource.username} moves to the account you pick; this account is then removed and its names are kept as aliases. The merge is recorded in the audit log and cannot be undone.`;
    const others = people.users.filter(u => u.id !== id).sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username));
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
    if (ctx.page) { location.replace(`/people/${into}`); return; }  // this account is gone: the one kept
    goTo(into);
    load();
  }
  function openSsoMove(id) {
    ssoSource = people.users.find(u => u.id === id);
    const name = ssoSource.display_name || ssoSource.username;
    $('ssoIntro').textContent = `The TU Delft sign-in now on ${name} moves to the account you pick, so the next TU Delft login goes there. ${name} keeps its records${ssoSource.has_password ? ' and its password' : ' but cannot sign in until it gets a password'}.`;
    const others = people.users.filter(u => u.id !== id && !u.has_sso && !u.is_external && u.is_active)
      .sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username));
    $('ssoTo').innerHTML = '<option value="new">A new account</option>' + others.map(u => `<option value="${u.id}">${esc(personLabel(u))}</option>`).join('');
    $('ssoNew').hidden = false;
    $('ssoHandle').value = ''; $('ssoDisplayName').value = '';
    $('ssoEmailRow').hidden = !ssoSource.email; $('ssoEmail').checked = false;
    $('ssoEmailText').textContent = `Also move the e-mail ${ssoSource.email || ''}`;
    $('ssoNameRow').hidden = !ssoSource.display_name; $('ssoName').checked = false;
    $('ssoNameText').textContent = `Also move the display name ${ssoSource.display_name || ''}`;
    $('ssoError').textContent = '';
    $('ssoDialog').showModal();
  }
  async function moveSso() {
    const to = $('ssoTo').value;
    const body = {to: to === 'new' ? null : +to, username: $('ssoHandle').value.trim(), display_name: $('ssoDisplayName').value.trim(),
      clear_email: $('ssoEmail').checked, clear_display_name: $('ssoName').checked};
    if (to === 'new' && !body.username) { $('ssoError').textContent = 'Enter a username for the new account.'; return; }
    const r = await fetch(`/api/admin/users/${ssoSource.id}/sso-move`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('ssoError').textContent = d.error || 'Could not move the sign-in.'; return; }
    $('ssoDialog').close();
    if (!ctx.page) goTo(d.user_id);  // the list shows the account that has the sign-in now; its page stays
    load();
  }

  // The operator a person flies for (#63): their flights default to it.
  const operatorOptions = selected => '<option value="">Our own operator</option>' + (people.operators || []).map(o =>
    `<option value="${o.id}"${o.id === selected ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('') + NEW_OPERATOR_OPTION;
  const operatorLabelById = id => { const o = (people.operators || []).find(x => x.id === id); return o ? operatorLabel(o) : 'Our own operator'; };

  ['pdEditForm', 'pdActForm'].forEach(id => noAutofill($(id)));
  document.querySelectorAll('#mergeDialog form, #ssoDialog form').forEach(noAutofill);
  window.PD = {selectPersonTab, openEditPerson, copySetup, newSetupLink, removePassword, openSsoMove, removeSso, openMerge,
    removeUser, loadPersonSso, mergePreview, mergeUser, moveSso, addProfileSup,
    clearKeys() { keyTicks.clear(); renderPersonPanel(); },
    dropSup(i) { profileEdit.sups.splice(i, 1); renderProfileSups(); }};
  window.PersonDialog = {
    open(id, options = {}) {
      ctx = options;
      people = ctx.people?.() || people;
      me = ctx.me?.() || me;
      profileOn = !!ctx.profileOn;
      mailOn = !!ctx.mailOn;
      if (selectedPerson !== id) { personProfile = null; keyTicks.clear(); $('setupBox').hidden = true; }
      selectedPerson = id;
      selectedTab = options.tab || 'details';
      renderPersonPanel();
    },
    // The person page (administrators): attach(id, ctx) once, with ctx as for open() plus more (the page header: ⋯
    // moves there) and notices (the setup link and errors go there); then show(tab, target) renders a tab into a card
    // of the page, under a heading with its Edit button.
    attach(id, options = {}) {
      ctx = options;
      people = ctx.people?.() || people;
      me = ctx.me?.() || me;
      profileOn = !!ctx.profileOn;
      mailOn = !!ctx.mailOn;
      selectedPerson = id;
      ctx.more?.append($('pdMoreWrap'));
      ctx.notices?.append($('pdErr'), $('setupBox'));
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !$('pdMoreMenu').hidden) { closeMenus(); $('pdMoreBtn').focus(); }
      });
      const user = me?.is_admin && people.users.find(u => u.id === id);
      if (user) paintPersonMore(user);
      return !!user;
    },
    show(tab, target) {
      if (ctx.target !== target) { target.classList.add('pd-embedded'); target.addEventListener('click', clickToEdit); }
      ctx.target = target;
      selectedTab = tab;
      renderPersonPanel();
    },
    // The tabs this person has (details, profile, qualifications, api, aliases) and their pending qualifications.
    tabs(id) { return personTabs(people.users.find(u => u.id === id)); },
    pending(id) { return (people.users.find(u => u.id === id)?.qualifications?.items || []).filter(q => q.status === 'pending').length; },
    // The ⋯ of a row on People: the same actions as Edit person's ⋯ ([[label, run, danger]]), with options as for
    // open() plus edit(id), which opens Edit person (where a new setup link shows).
    more(id, options = {}) {
      ctx = options;
      people = ctx.people?.() || people;
      me = ctx.me?.() || me;
      mailOn = !!ctx.mailOn;
      const user = people.users.find(u => u.id === id);
      return user ? personMore(user, true) : [];
    },
    close() { if ($('personDialog').open) $('personDialog').close(); },
    current: () => $('personDialog').open ? {id: selectedPerson, tab: selectedTab} : null,
    showSetup,
    noAutofill,
  };
})();
