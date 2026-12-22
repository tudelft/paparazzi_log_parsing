// The Edit person dialog itself: its heading, tabs and the tab shown. On the person page (PersonState.options.target)
// only the tab, in a card of that page under a heading with its Edit button; ⋯ then sits in the page header.
// From person-*.js: PersonState, PersonAccount, PersonAccountEdit, PersonProfile, PersonProfileEdit, PersonAliases,
// PersonKeys; later files: PersonMoreMenu, PersonSignIn. From qualifications.js: QualificationManager.
window.PersonPanel = (() => {
  const $ = id => document.getElementById(id);

  // What the Edit button opens; Qualifications and API keys have no fields of their own, there it is the account
  const editors = {
    account: {label: 'Edit account', open: PersonAccountEdit.open},
    profile: {label: 'Edit profile', open: PersonProfileEdit.open},
    aliases: {label: 'Edit aliases', open: PersonAliases.openEdit},
  };
  // title: the heading on the person page (Qualifications and API keys have their own)
  const tabs = {
    details: {name: 'Details', title: 'Account', editor: editors.account, render: PersonAccount.renderTab},
    profile: {name: 'Profile', title: 'Profile', editor: editors.profile, render: PersonProfile.renderTab},
    qualifications: {name: 'Qualifications', editor: editors.account, render: renderQualifications},
    api: {name: 'API keys', editor: editors.account, render: PersonKeys.renderTab},
    aliases: {name: 'Aliases', title: 'Aliases', editor: editors.aliases, render: PersonAliases.renderTab},
  };

  const tabButtonHtml = ([key, tab]) => `<button type="button" role="tab" id="tab-${key}" data-tab="${key}"
    aria-controls="personContent"${key === 'profile' ? ' hidden' : ''}>${tab.name}</button>`;

  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="personDialog" class="entry-dialog" aria-labelledby="personHeading">
      <div id="personPanel">
        <div class="person-header">
          <h2 id="personHeading"></h2>
          <span class="panel-actions">
            <button type="button" class="sec" id="editPerson">Edit account</button>
            <span class="menu-wrap" id="pdMoreWrap" hidden>
              <button type="button" class="sec" id="pdMoreBtn" aria-haspopup="menu" aria-expanded="false"
                aria-label="More actions" title="Rare actions">⋯</button>
              <div class="menu-pop" id="pdMoreMenu" role="menu" hidden></div></span>
            <button type="button" class="sec" id="closePerson" aria-label="Close" title="Close">Close</button></span>
        </div>
        <p id="personIdentity"></p>
        <p id="pdErr" class="dialog-error" role="alert"></p>
        <div id="setupBox" hidden>
          <strong id="setupHint"></strong>
          <input id="setupUrl" readonly>
          <div style="margin-top:8px"><button type="button" class="sec" id="copySetup">Copy link</button>
            <span id="copied" class="mute"></span></div>
        </div>
        <div class="seg-tabs" role="tablist" aria-label="Person" id="personTabs" hidden>
          ${Object.entries(tabs).map(tabButtonHtml).join('')}
        </div>
        <div id="personContent" role="tabpanel"></div>
      </div>
    </dialog>`);

  // ---- Show

  function render() {
    const paint = ++PersonState.paints;
    const isCurrent = () => paint === PersonState.paints;
    const user = PersonState.me?.is_admin ? PersonState.shown() : null;  // only administrators get the dialog
    if (PersonState.options.target) renderInPage(user, isCurrent);
    else renderInDialog(user, isCurrent);
  }

  function renderInPage(user, isCurrent) {
    const {target} = PersonState.options;
    if (!user) {
      target.textContent = '';
      return;
    }
    PersonMoreMenu.render(user);
    const tab = shownTab(user);
    tab.render(target, user, isCurrent);
    if (!tab.title) return;
    target.insertAdjacentHTML('afterbegin', `<div class="tab-head"><h2>${tab.title}</h2>
      <button type="button" class="sec">${tab.editor.label}</button></div>`);
    target.querySelector('.tab-head button').onclick = () => openEdit();
  }

  function renderInDialog(user, isCurrent) {
    const dialog = $('personDialog');
    if (!user) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) {
      dialog.showModal();
      $('pdErr').textContent = '';
    }
    const pilotLink = ` <a class="pilot-link" href="/people/${user.id}"
      title="Pilot page: flights, licences, projects">Pilot page ↗</a>`;
    $('personHeading').innerHTML = esc(PersonState.nameOf(user)) + (PersonState.options.page ? '' : pilotLink);
    $('personIdentity').textContent = `@${user.username}${user.is_external ? ' · External' : ''}`;
    PersonMoreMenu.render(user);
    const tab = shownTab(user);
    $('editPerson').textContent = tab.editor.label;
    renderTabButtons(user);
    tab.render($('personContent'), user, isCurrent);
  }

  // Details when this person does not have the tab
  function shownTab(user) {
    if (!PersonState.tabsOf(user).includes(PersonState.tab)) PersonState.tab = 'details';
    return tabs[PersonState.tab];
  }

  function renderTabButtons(user) {
    const keys = PersonState.tabsOf(user);
    $('personTabs').hidden = false;
    $('tab-profile').hidden = !keys.includes('profile');
    for (const key of keys) {
      const isShown = key === PersonState.tab;
      $(`tab-${key}`).setAttribute('aria-selected', String(isShown));
      $(`tab-${key}`).tabIndex = isShown ? 0 : -1;
    }
    $('personContent').setAttribute('aria-labelledby', `tab-${PersonState.tab}`);
  }

  function renderQualifications(target, user, isCurrent) {
    target.innerHTML = '<div id="personQualifications">Loading qualifications...</div>';
    const reload = () => isCurrent() ? PersonState.reload() : undefined;
    const manager = new QualificationManager($('personQualifications'), user.id, true, reload);
    manager.editing = true;  // each qualification has its own actions; Add qualification for this person
    manager.name = PersonState.nameOf(user);  // the add dialog says for whom
    manager.load();
  }

  // ---- Edit: the dialog of the shown tab, or of the value clicked (the key of its row), at that field

  function editorOf(field) {
    if (!field) return tabs[PersonState.tab].editor;
    if (field === 'aliases') return editors.aliases;
    return field.startsWith('pf') ? editors.profile : editors.account;
  }

  function openEdit(field) {
    const user = PersonState.shown();
    if (user && PersonState.me?.is_admin) editorOf(field).open(user, field);
  }

  function editClicked(event) {
    const value = event.target.closest('[data-edit-field]');
    if (!value?.closest('#personContent, .pd-embedded') || event.target.closest('a, button')) return;
    openEdit(value.dataset.editField);
  }

  // ---- Tabs

  function selectTab(key) {
    PersonState.tab = key;
    PersonState.options.tabChanged?.(key);
    render();
  }

  function nextTab(pressed) {
    const keys = PersonState.tabsOf(PersonState.shown()), index = keys.indexOf(PersonState.tab);
    const targets = {Home: 0, End: keys.length - 1, ArrowRight: index + 1, ArrowLeft: index - 1 + keys.length};
    return keys[targets[pressed] % keys.length];
  }

  $('personTabs').addEventListener('click', event => {
    const button = event.target.closest('[data-tab]');
    if (button) selectTab(button.dataset.tab);
  });
  $('personTabs').addEventListener('keydown', event => {
    const key = nextTab(event.key);
    if (!key) return;
    event.preventDefault();
    selectTab(key);
    $(`tab-${PersonState.tab}`).focus();
  });

  $('editPerson').onclick = () => openEdit();
  $('closePerson').onclick = () => $('personDialog').close();
  $('copySetup').onclick = () => PersonSignIn.copySetupLink();
  $('personDialog').addEventListener('click', editClicked);
  $('personDialog').addEventListener('close', () => {
    $('setupBox').hidden = true;
    PersonMoreMenu.close();
    if (!PersonState.personId) return;
    PersonState.personId = null;
    PersonState.options.closed?.();
  });

  return {editClicked, render};
})();
