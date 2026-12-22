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
  let qualificationManager = null;
  function selectPersonTab(tab) {
    PD.selectedTab = tab;
    PD.ctx.tabChanged?.(tab);
    renderPersonPanel();
  }
  $('personTabs').addEventListener('keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = PD.personTabs(PD.people.users.find(u => u.id === PD.selectedPerson));
    const index = tabs.indexOf(PD.selectedTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    selectPersonTab(tabs[next]);
    $('tab-' + PD.selectedTab).focus();
  });
  $('personDialog').addEventListener('close', () => {
    $('setupBox').hidden = true;
    PD.closeMenus();
    if (PD.selectedPerson) { PD.selectedPerson = null; PD.ctx.closed?.(); }
  });
  // Read views; clicking a value the administrator may change opens its Edit dialog (account, profile or aliases) at that field.
  const editRow = (key, label, value) => `<span class="mute edit-key" data-edit-field="${key}" title="Click to change">${label}</span><span class="edit-val" data-edit-field="${key}" title="Click to change">${value || '<span class="mute">—</span>'}</span>`;
  const plainRow = (label, value) => `<span class="mute">${label}</span><span>${value || '<span class="mute">—</span>'}</span>`;
  function clickToEdit(e) {
    const value = e.target.closest('[data-edit-field]');
    if (!value || !value.closest('#personContent, .pd-embedded') || e.target.closest('a, button')) return;
    PD.openEditPerson(value.dataset.editField);
  }
  $('personDialog').addEventListener('click', clickToEdit);

  // On the person page (PersonDialog.embed) the tab renders into a pane of the page, under a heading with its Edit
  // button; ⋯ sits in the page header. Otherwise into the dialog.
  const content = () => PD.ctx.target || $('personContent');
  const TAB_TITLES = {details: 'Account', profile: 'Profile', aliases: 'Aliases'};
  function renderPersonPanel() {
    const generation = ++PD.panelGeneration;
    const admin = !!PD.me?.is_admin;
    const user = admin ? PD.people.users.find(u => u.id === PD.selectedPerson) : null;  // only administrators get the dialog
    if (PD.ctx.target) {
      if (!user) { PD.ctx.target.textContent = ''; return; }
      PD.paintPersonMore(user);
      if (!PD.personTabs(user).includes(PD.selectedTab)) PD.selectedTab = 'details';
      renderTab(user, generation);
      if (TAB_TITLES[PD.selectedTab]) PD.ctx.target.insertAdjacentHTML('afterbegin', `<div class="tab-head"><h2>${TAB_TITLES[PD.selectedTab]}</h2>
        <button type="button" class="sec" onclick="PD.openEditPerson()">${PD.EDIT_LABELS[PD.editPart()]}</button></div>`);
      return;
    }
    if (!user) { if ($('personDialog').open) $('personDialog').close(); return; }
    if (!$('personDialog').open) { $('personDialog').showModal(); $('pdErr').textContent = ''; }
    const id = user.id, name = user.display_name || user.username;
    $('personHeading').innerHTML = esc(name) + (PD.ctx.page ? '' : ` <a class="pilot-link" href="/people/${id}" title="Pilot page: flights, licences, projects">Pilot page ↗</a>`);
    $('personIdentity').textContent = `@${user.username}${user.is_external ? ' · External' : ''}`;
    $('personTabs').hidden = false;
    PD.paintPersonMore(user);
    if (!PD.personTabs(user).includes(PD.selectedTab)) PD.selectedTab = 'details';
    $('tab-profile').hidden = !PD.personTabs(user).includes('profile');
    $('editPerson').textContent = PD.EDIT_LABELS[PD.editPart()];
    for (const tab of PD.personTabs(user)) {
      $('tab-' + tab).setAttribute('aria-selected', String(PD.selectedTab === tab));
      $('tab-' + tab).tabIndex = PD.selectedTab === tab ? 0 : -1;
    }
    $('personContent').setAttribute('aria-labelledby', 'tab-' + PD.selectedTab);
    renderTab(user, generation);
  }
  function renderTab(user, generation) {
    const id = user.id, name = user.display_name || user.username;
    if (PD.selectedTab === 'qualifications') {
      content().innerHTML = '<div id="personQualifications">Loading qualifications...</div>';
      qualificationManager = new QualificationManager($('personQualifications'), id, true, () => {
        if (generation === PD.panelGeneration) return PD.load();
      });
      qualificationManager.editing = true;  // each qualification has its own actions; Add qualification for this person
      qualificationManager.name = name;  // the add dialog says for whom
      qualificationManager.load();
    } else if (PD.selectedTab === 'profile') {
      content().innerHTML = `<div id="personProfile" role="status">Loading profile...</div>
        <details class="account-help"><summary>Help</summary><p>The profile is what the person fills in after signing in. What an administrator fills in for them (Edit profile, or a click on a value), the person checks at their next sign-in.</p></details>`;
      PD.loadPersonProfile(id).then(d => {
        if (generation === PD.panelGeneration) $('personProfile').innerHTML = PD.profileDetailsHTML(d);
      }).catch(error => { if (generation === PD.panelGeneration) $('personProfile').textContent = error.message; });
    } else if (PD.selectedTab === 'aliases') {
      content().innerHTML = `<p class="mute">Aliases link PIC/PAC/GCS names in logs to this person. Unique display names match automatically; usernames match only if explicitly added as aliases. Review existing aliases if a short name is ambiguous.</p>
        <div class="edit-val" data-edit-field="aliases" title="Click to change">${(user.aliases || []).map(alias => `<span class="chip">${esc(alias)}</span>`).join('') || '<span class="mute">No aliases.</span>'}</div>`;
    } else if (PD.selectedTab === 'api') {
      content().innerHTML = `<div class="tab-head"><h3>API keys</h3>
        <details><summary>Help</summary><p>Full key secrets are shown only when created and cannot be retrieved. Only key details are listed here. Tick a key to narrow its scopes or revoke it; revoking stops scripts using it immediately. Users create keys on My account.</p></details></div>
        <div id="personApiKeys" role="status">Loading API keys...</div>
        <div id="keyBar" class="sel-bar" hidden role="region" aria-label="Ticked keys"><strong id="keySelCount"></strong>
          <button type="button" id="keyNarrow">Narrow scopes…</button><button type="button" id="keyRevoke">Revoke…</button>
          <button type="button" class="x" onclick="PD.clearKeys()">Clear</button></div>`;
      PD.loadPersonKeys(id, generation);
    } else {
      const project = PD.people.projects.find(p => p.id === user.default_project_id);
      const signIn = PD.activeAccountLabel(user) || (user.is_external ? 'External, no sign-in' : !user.is_active ? 'Account disabled' : user.provider === 'saml' ? 'TU Delft SSO' : user.password_ended ? 'Password sign-in ended' : 'No local password set');
      content().innerHTML = `<div class="kv">
        ${editRow('handle', 'Username', esc(user.username))}
        ${editRow('display_name', 'Display name', esc(user.display_name || ''))}
        ${editRow('email', 'Email', esc(user.email || ''))}
        ${editRow('default_project', 'Default project', esc(project?.name || 'No default'))}
        ${editRow('operator', 'Flies for', esc(PD.operatorLabelById(user.operator_id)))}
        ${editRow('is_admin', 'Access', user.is_admin ? 'Administrator' : user.is_external ? 'External crew' : 'Standard account')}
        ${PD.people.module_roles?.length && !user.is_external ? editRow('module_roles', 'Admin roles', esc((user.module_roles || []).join(', '))) : ''}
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

  window.PersonDialog = {
    open(id, options = {}) {
      PD.ctx = options;
      PD.people = PD.ctx.people?.() || PD.people;
      PD.me = PD.ctx.me?.() || PD.me;
      PD.profileOn = !!PD.ctx.profileOn;
      PD.mailOn = !!PD.ctx.mailOn;
      if (PD.selectedPerson !== id) { PD.personProfile = null; PD.keyTicks.clear(); $('setupBox').hidden = true; }
      PD.selectedPerson = id;
      PD.selectedTab = options.tab || 'details';
      renderPersonPanel();
    },
    // The person page (administrators): attach(id, ctx) once, with ctx as for open() plus more (the page header: ⋯
    // moves there) and notices (the setup link and errors go there); then show(tab, target) renders a tab into a card
    // of the page, under a heading with its Edit button.
    attach(id, options = {}) {
      PD.ctx = options;
      PD.people = PD.ctx.people?.() || PD.people;
      PD.me = PD.ctx.me?.() || PD.me;
      PD.profileOn = !!PD.ctx.profileOn;
      PD.mailOn = !!PD.ctx.mailOn;
      PD.selectedPerson = id;
      PD.ctx.more?.append($('pdMoreWrap'));
      PD.ctx.notices?.append($('pdErr'), $('setupBox'));
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !$('pdMoreMenu').hidden) { PD.closeMenus(); $('pdMoreBtn').focus(); }
      });
      const user = PD.me?.is_admin && PD.people.users.find(u => u.id === id);
      if (user) PD.paintPersonMore(user);
      return !!user;
    },
    show(tab, target) {
      if (PD.ctx.target !== target) { target.classList.add('pd-embedded'); target.addEventListener('click', clickToEdit); }
      PD.ctx.target = target;
      PD.selectedTab = tab;
      renderPersonPanel();
    },
    // The tabs this person has (details, profile, qualifications, api, aliases) and their pending qualifications.
    tabs(id) { return PD.personTabs(PD.people.users.find(u => u.id === id)); },
    pending(id) { return (PD.people.users.find(u => u.id === id)?.qualifications?.items || []).filter(q => q.status === 'pending').length; },
    // The ⋯ of a row on People: the same actions as Edit person's ⋯ ([[label, run, danger]]), with options as for
    // open() plus edit(id), which opens Edit person (where a new setup link shows).
    more(id, options = {}) {
      PD.ctx = options;
      PD.people = PD.ctx.people?.() || PD.people;
      PD.me = PD.ctx.me?.() || PD.me;
      PD.mailOn = !!PD.ctx.mailOn;
      const user = PD.people.users.find(u => u.id === id);
      return user ? PD.personMore(user, true) : [];
    },
    close() { if ($('personDialog').open) $('personDialog').close(); },
    current: () => $('personDialog').open ? {id: PD.selectedPerson, tab: PD.selectedTab} : null,
    showSetup: PD.showSetup,
    noAutofill: PD.noAutofill,
  };
  Object.assign(PD, {editRow, plainRow, renderPersonPanel, selectPersonTab});
})();
