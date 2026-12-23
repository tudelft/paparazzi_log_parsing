// ---- Messages from the site (data.messages: id, kind, version, title, html, dismissible, until): the welcome
// message and admins' notices; html is built and escaped by the server. Dismissing is per message and version; a
// new version shows again. ✕ dismisses it (the welcome message also has a Got it button below); a notice that cannot
// be closed has none.
function paintMessages() {
  $('messages').innerHTML = (data.messages || []).map(m => `<section class="card msg ${esc(m.kind)}${m.dismissible ? '' : ' fixed'}" data-id="${esc(m.id)}" data-version="${m.version}">
      <h3>${m.kind === 'welcome' ? '<span class="wave" aria-hidden="true">👋</span>' : ''}<span class="ellipsis" title="${esc(m.title)}">${esc(m.title)}</span>${m.dismissible ? ''
        : ' <span class="tag" title="This notice stays until it ends or an administrator removes it">Notice</span>'}${m.until
        ? `<span class="until" title="Shown up to and including this day">until ${esc(m.until)}</span>` : ''}</h3><div class="body">${m.html}</div>
      ${m.dismissible && m.kind === 'welcome' ? '<div class="msg-actions"><button type="button" class="sec dismiss" title="Hide the welcome message">Got it, hide this message</button></div>' : ''}
      ${m.actions?.length ? `<div class="msg-actions start">${m.actions.map(a => `<a class="btn${a.primary ? '' : ' sec'}" href="${esc(a.href)}">${esc(a.label)}</a>`).join('')}</div>` : ''}
      ${me?.is_admin ? moreMenu(m) : ''}
      ${m.dismissible ? `<button type="button" class="close" aria-label="Dismiss ${esc(m.title)}" title="Dismiss">✕</button>` : ''}</section>`).join('');
}
// Administrators: ⋯ on each message to edit it (or delete a notice) in a dialog right here (messages-edit.js)
function moreMenu(m) {
  const notice = m.id.startsWith('notice-') ? +m.id.slice(7) : null;
  const items = notice ? `<button type="button" class="ext-item" role="menuitem" data-me="notice" data-notice="${notice}">Edit notice…</button>
      <button type="button" class="ext-item danger-item" role="menuitem" data-me="deleteNotice" data-notice="${notice}">Delete notice…</button>`
    : `<button type="button" class="ext-item" role="menuitem" data-me="welcome">Edit welcome message…</button>`;
  return `<span class="menu-wrap msg-more"><button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(m.title)}" title="Edit (administrators)">⋯</button>
    <div class="menu-pop" role="menu" hidden>${items}</div></span>`;
}
// The ⋯ menus of the messages, and the editing actions of ⋯ and Manage ▾
document.addEventListener('click', event => {
  const toggle = event.target.closest('.msg-more > button');
  for (const pop of document.querySelectorAll('.msg-more .menu-pop')) {
    if (toggle && pop.parentNode === toggle.parentNode) continue;
    pop.hidden = true; pop.previousElementSibling.setAttribute('aria-expanded', 'false');
  }
  if (toggle) {
    const pop = toggle.nextElementSibling;
    pop.hidden = !pop.hidden;
    toggle.setAttribute('aria-expanded', String(!pop.hidden));
    return;
  }
  const item = event.target.closest('[data-me]');
  if (!item) return;
  item.closest('.menu-pop').hidden = true;
  const id = item.dataset.notice ? +item.dataset.notice : undefined;
  MessagesEdit[item.dataset.me](id).catch(e => { $('err').textContent = e.message; });
});
// After a change: the messages again (this administrator's own view of them)
MessagesEdit.changed = async () => {
  try {
    data.messages = (await api('/api/home/messages')).messages;
    paintMessages();
  } catch (e) { $('err').textContent = e.message; }
};
$('messages').addEventListener('click', async event => {
  const button = event.target.closest('.close, .dismiss');
  if (!button) return;
  const card = button.closest('.msg');
  button.disabled = true;
  try {
    await api('/api/home/messages/dismiss', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({id: card.dataset.id, version: +card.dataset.version})});
    data.messages = data.messages.filter(m => m.id !== card.dataset.id);
    card.remove();
  } catch (e) { $('err').textContent = e.message; button.disabled = false; }
});
