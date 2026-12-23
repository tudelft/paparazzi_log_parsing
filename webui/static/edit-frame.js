// The two dialogs of edit-*.js, added to the page when first needed: Edit <item> (open) and a small one for its rare
// actions (act). Modules' fields read their ids (edDialog, edError).
// From edit-server.js: EditServer. Not theme.js's actDialog: that dialog may belong to the page.
window.EditFrame = (() => {
  const $ = id => document.getElementById(id);

  const ITEM_DIALOG = `
  <dialog class="entry-dialog" id="edDialog" aria-labelledby="edTitle">
    <div class="dialog-header"><h2 id="edTitle"></h2>
      <span class="menu-wrap" id="edMoreWrap" hidden>
        <button type="button" class="sec" id="edMoreBtn" aria-haspopup="menu" aria-expanded="false"
          aria-label="More actions" title="Rare actions">⋯</button>
        <div class="menu-pop" id="edMoreMenu" role="menu" hidden></div></span>
      <button type="button" id="edClose">Close</button></div>
    <form id="edForm" class="dialog-fields" novalidate>
      <p class="mute" id="edWhat" style="margin:0"></p>
      <div id="edFields"></div>
      <p class="dialog-error" id="edError" role="alert"></p>
      <div class="row">
        <button type="submit" class="primary" id="edSave">Save</button>
        <button type="button" class="sec" id="edCancel">Cancel</button>
        <button type="button" class="danger" id="edDelete" hidden style="margin-left:auto">Delete…</button></div>
    </form>
  </dialog>`;
  const ACTION_DIALOG = `
  <dialog class="entry-dialog" id="edAct" aria-labelledby="edActTitle" style="width:min(460px,calc(100% - 32px))">
    <div class="dialog-header"><h2 id="edActTitle"></h2><button type="button" id="edActClose">Close</button></div>
    <form id="edActForm" class="dialog-fields">
      <div id="edActBody"></div>
      <p class="dialog-error" id="edActError" role="alert"></p>
      <div class="row">
        <button type="submit" class="primary" id="edActOk">OK</button>
        <button type="button" class="sec" id="edActCancel">Cancel</button></div>
    </form>
  </dialog>`;
  // The names offered in Edit aircraft (edit-aircraft-people.js)
  const NAME_LISTS = '<datalist id="edPeopleNames"></datalist><datalist id="edManagerNames"></datalist>';

  // ---- The dialogs on the page

  function closeOnEscape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.currentTarget.close();
  }

  function closeMenu() {
    $('edMoreMenu').hidden = true;
    $('edMoreBtn').setAttribute('aria-expanded', 'false');
  }

  function toggleMenu(event) {
    event.stopPropagation();
    const isOpening = $('edMoreMenu').hidden;
    $('edMoreMenu').hidden = !isOpening;
    $('edMoreBtn').setAttribute('aria-expanded', String(isOpening));
    if (isOpening) $('edMoreMenu').querySelector('button')?.focus();
  }

  function addToPage() {
    if ($('edDialog')) return;
    document.body.insertAdjacentHTML('beforeend', ITEM_DIALOG + ACTION_DIALOG + NAME_LISTS);
    $('edDialog').addEventListener('keydown', closeOnEscape);
    $('edAct').addEventListener('keydown', closeOnEscape);
    $('edClose').onclick = $('edCancel').onclick = () => $('edDialog').close();
    $('edActClose').onclick = $('edActCancel').onclick = () => $('edAct').close();
    $('edMoreBtn').onclick = toggleMenu;
    // The browser cannot show what is wrong with a field that is folded away
    $('edForm').addEventListener('invalid', event => unfoldAround(event.target), true);
    $('edDialog').addEventListener('click', event => {
      if (!event.target.closest('#edMoreWrap')) closeMenu();
    });
    $('edDialog').addEventListener('close', closeMenu);
  }

  // ---- The rare actions in a ⋯ menu: [[label, run, isDanger]]

  const menuItemHtml = ([label, , isDanger], index) => `<button type="button" role="menuitem" data-more="${index}"
    class="ext-item${isDanger ? ' danger-item' : ''}">${esc(label)}</button>`;
  const menuHtml = actions => actions.map(menuItemHtml).join('');

  // A click in the menu: closes what it is in, then runs the action
  function runClicked(event, actions, close) {
    const item = event.target.closest('[data-more]');
    if (!item) return;
    close();
    const [, run] = actions[Number(item.dataset.more)];
    run();
  }

  // ---- Edit <item>

  // The error element of a field; the dialog's own when the field has none
  const errorAt = key => $('edFields').querySelector(`[data-error="${key}"]`) || $('edError');

  function clearErrors() {
    for (const element of $('edFields').querySelectorAll('[data-error]')) element.textContent = '';
    $('edError').textContent = '';
  }

  // ---- Folded fields

  // Optional or long fields, folded until clicked; note: what is in them, shown while folded
  const foldHtml = (label, note, fields) => `<details class="fold wide">
    <summary>${label} <span class="mute" data-fold-note>${esc(note)}</span></summary>${fields}</details>`;

  function unfoldAround(element) {
    const fold = element?.closest('details.fold');
    if (fold) fold.open = true;
  }

  function unfoldErrors() {
    for (const element of $('edFields').querySelectorAll('[data-error]:not(:empty)')) unfoldAround(element);
  }

  // ---- Save

  const failedText = count => `${count} change${count > 1 ? 's were' : ' was'} not saved; see above.`;

  async function submit(event, save) {
    event.preventDefault();
    if (!$('edForm').reportValidity()) return;
    clearErrors();
    $('edSave').disabled = true;
    try {
      const failed = await save(errorAt);
      if (failed) {
        $('edError').textContent ||= failedText(failed);
        unfoldErrors();
      } else {
        $('edDialog').close();
      }
    } finally {
      $('edSave').disabled = false;
    }
  }

  function setMenu(actions) {
    $('edMoreWrap').hidden = !actions.length;
    $('edMoreMenu').innerHTML = menuHtml(actions);
    $('edMoreMenu').onclick = event => runClicked(event, actions, () => $('edDialog').close());
  }

  function setDelete(remove) {
    $('edDelete').hidden = !remove;
    $('edDelete').onclick = () => {
      $('edDialog').close();
      remove();
    };
  }

  // focus: the name or id of a field; otherwise the first one
  function focusField(focus) {
    const field = focus && $('edFields').querySelector(`[name="${focus}"], #${CSS.escape(focus)}`);
    unfoldAround(field);
    (field || $('edFields').querySelector('input, select, textarea'))?.focus();
  }

  // title; what: a line under it; fields: HTML; focus: the field to start at
  // save(errorAt): saves, gives the number of changes that failed; errorAt(key) is the error element of a field
  // actions: the items of ⋯; remove(): for a Delete… button
  // attach(): after the fields are on the page; closed(): when the dialog closes
  function open({title, what = '', fields, save, focus, remove, actions = [], attach, closed}) {
    addToPage();
    $('edDialog').onclose = closed || null;
    setDelete(remove);
    setMenu(actions);
    $('edTitle').textContent = title;
    $('edWhat').textContent = what;
    $('edWhat').hidden = !what;
    $('edFields').innerHTML = fields;
    $('edError').textContent = '';
    $('edDialog').style.width = '';  // modules' fields may set it
    $('edForm').onsubmit = event => submit(event, save);
    attach?.();
    unfoldErrors();
    if (!$('edDialog').open) $('edDialog').showModal();
    focusField(focus);
  }

  const fieldHtml = (key, label, control, isWide) => `<label class="field${isWide ? ' wide' : ''}">${label}${control}
    <span class="field-error" data-error="${key}"></span></label>`;

  // A control in the dialog by its name
  const control = name => $('edFields').querySelector(`[name=${name}]`);

  // ---- A rare action

  // OK runs run(errorElement) and closes the dialog when that gives true.
  function act(title, body, okLabel, run, isDanger) {
    addToPage();
    $('edActTitle').textContent = title;
    $('edActBody').innerHTML = body;
    $('edActError').textContent = '';
    $('edActOk').textContent = okLabel;
    $('edActOk').className = isDanger ? 'danger' : 'primary';
    $('edActForm').onsubmit = async event => {
      event.preventDefault();
      $('edActOk').disabled = true;
      try {
        if (await run($('edActError'))) $('edAct').close();
      } finally {
        $('edActOk').disabled = false;
      }
    };
    $('edAct').showModal();
    $('edActBody').querySelector('input, select')?.focus();
  }

  const actionControl = name => $('edActBody').querySelector(`[name=${name}]`);

  // Only a message
  const tell = (title, message) => act(title, `<p style="margin:0">${esc(message)}</p>`, 'Close', async () => true);

  // ---- The page that opened the dialog

  // Calls saved, deleted or closed of its options; an error there does not stop the dialog
  function notify(options, name, ...values) {
    try {
      options[name]?.(...values);
    } catch (error) {
      console.error(error);
    }
  }

  // One change, after which the page is told (saved or deleted); true when it worked
  async function sendAndNotify(options, name, method, url, body, errorElement) {
    const isDone = await EditServer.send(method, url, body, errorElement);
    if (isDone) notify(options, name);
    return isDone;
  }

  return {
    act, actionControl, addToPage, control, failedText, fieldHtml, foldHtml, menuHtml, notify, open, runClicked,
    sendAndNotify, tell, unfoldAround,
  };
})();
