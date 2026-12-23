// The messages at the top of the Home page: the welcome message, administrators' notices and those of modules
// (data.messages: id, kind, version, title, html, dismissible, until, actions; the server builds and escapes html).
// Dismissing is per message and version; a new version shows again. A notice that cannot be closed has no ✕.
// Administrators edit them in dialogs on this page (messages-edit.js).
// From home-state.js: HomeState, $. From the theme: api, closeMenus, esc. From messages-edit.js: MessagesEdit.
window.HomeMessages = (() => {
  const state = HomeState;

  const WAVE = '<span class="wave" aria-hidden="true">👋</span>';
  const NOTICE_TAG = ' <span class="tag" title="This notice stays until it ends or an administrator removes it">'
    + 'Notice</span>';
  const GOT_IT = '<div class="msg-actions"><button type="button" class="sec dismiss" title="Hide the welcome message">'
    + 'Got it, hide this message</button></div>';

  // ---- Drawing

  function headHtml(message) {
    const title = esc(message.title);
    const until = message.until
      ? `<span class="until" title="Shown up to and including this day">until ${esc(message.until)}</span>`
      : '';
    const wave = message.kind === 'welcome' ? WAVE : '';
    const tag = message.dismissible ? '' : NOTICE_TAG;
    return `<h3>${wave}<span class="ellipsis" title="${title}">${title}</span>${tag}${until}</h3>`;
  }

  function actionsHtml(actions) {
    if (!actions?.length) return '';
    const links = actions.map(action =>
      `<a class="btn${action.primary ? '' : ' sec'}" href="${esc(action.href)}">${esc(action.label)}</a>`);
    return `<div class="msg-actions start">${links.join('')}</div>`;
  }

  // The id of a notice in its message id ("notice-3"); null for the welcome message
  const noticeId = ({id}) => (id.startsWith('notice-') ? Number(id.slice('notice-'.length)) : null);

  // data-me: the function of MessagesEdit
  function editItemsHtml(message) {
    const notice = noticeId(message);
    if (message.kind === 'welcome') {
      return `
        <button type="button" class="ext-item" role="menuitem" data-me="welcome">Edit welcome message…</button>`;
    }
    return `
      <button type="button" class="ext-item" role="menuitem" data-me="notice"
        data-notice="${notice}">Edit notice…</button>
      <button type="button" class="ext-item danger-item" role="menuitem" data-me="deleteNotice"
        data-notice="${notice}">Delete notice…</button>`;
  }

  function moreMenuHtml(message) {
    return `<span class="menu-wrap msg-more">
      <button type="button" aria-haspopup="menu" aria-expanded="false"
        aria-label="More actions for ${esc(message.title)}" title="Edit (administrators)">⋯</button>
      <div class="menu-pop" role="menu" hidden>${editItemsHtml(message)}</div></span>`;
  }

  // The message of a module cannot be edited here
  const canEdit = ({kind}) => !!state.me?.is_admin && kind !== 'module';

  function closeHtml({title}) {
    return `<button type="button" class="close" aria-label="Dismiss ${esc(title)}" title="Dismiss">✕</button>`;
  }

  function messageHtml(message) {
    const {id, kind, version, html, dismissible: canDismiss} = message;
    return `<section class="card msg ${esc(kind)}${canDismiss ? '' : ' fixed'}" data-id="${esc(id)}"
        data-version="${version}">
      ${headHtml(message)}
      <div class="body">${html}</div>
      ${canDismiss && kind === 'welcome' ? GOT_IT : ''}
      ${actionsHtml(message.actions)}
      ${canEdit(message) ? moreMenuHtml(message) : ''}
      ${canDismiss ? closeHtml(message) : ''}</section>`;
  }

  function paint() {
    $('messages').innerHTML = (state.data.messages || []).map(messageHtml).join('');
  }

  // ---- The ⋯ menus

  function toggleMenu(button) {
    const menu = button.nextElementSibling;
    const isOpening = menu.hidden;
    closeMenus();
    menu.hidden = !isOpening;
    button.setAttribute('aria-expanded', String(isOpening));
  }

  // An item of ⋯ or of Manage ▾
  async function runMenuItem(item) {
    closeMenus();
    const id = item.dataset.notice ? Number(item.dataset.notice) : undefined;
    try {
      await MessagesEdit[item.dataset.me](id);
      state.showError('messages', '');
    } catch (error) {
      state.showError('messages', `Could not open the message: ${error.message}`);
    }
  }

  document.addEventListener('click', ({target}) => {
    const button = target.closest('.msg-more > button');
    if (button) {
      toggleMenu(button);
      return;
    }
    const item = target.closest('[data-me]');
    if (item) runMenuItem(item);
  });

  // ---- Changes

  // After an administrator's change: the messages again, as this administrator sees them
  MessagesEdit.changed = async () => {
    try {
      state.data.messages = (await api('/api/home/messages')).messages;
      paint();
      state.showError('messages', '');
    } catch (error) {
      state.showError('messages', `Could not load the messages again (reload the page): ${error.message}`);
    }
  };

  async function dismiss(button) {
    const card = button.closest('.msg');
    const {id, version} = card.dataset;
    button.disabled = true;
    try {
      await state.sendJson('POST', '/api/home/messages/dismiss', {id, version: Number(version)});
      state.data.messages = state.data.messages.filter(message => message.id !== id);
      card.remove();
      state.showError('messages', '');
    } catch (error) {
      state.showError('messages', `Could not hide the message: ${error.message}`);
      button.disabled = false;
    }
  }

  $('messages').addEventListener('click', ({target}) => {
    const button = target.closest('.close, .dismiss');
    if (button) dismiss(button);
  });

  return {paint};
})();
