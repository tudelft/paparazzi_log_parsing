// "Linked to" in the Edit file dialog (attachment-edit.js): the flights / logs of the file with Remove link, and a
// search to link it to more. From the theme: esc.
window.AttachmentEditLinks = (() => {
  const {api, byId, sendJson} = AttachmentBase;
  let manager = null, file = null;  // of the open dialog

  function linkHtml(link) {
    const removeButton = link.can_remove
      ? `<button type="button" data-unlink="${link.link_id}">Remove link</button>` : '';
    return `<li><a href="${esc(link.url)}" title="${esc(link.label)}">${esc(link.label)}</a>${removeButton}</li>`;
  }

  // Runs a change of the links, then closes the dialog and reads the list again
  async function change(button, usedManager, send) {
    button.disabled = true;
    try {
      await send();
      byId('afEdit').close();
      await usedManager.reload();
    } catch (error) {
      byId('afEditError').textContent = error.message;
      button.disabled = false;
    }
  }

  function remove(button) {
    const question = 'Remove this link? Other links stay intact. If this is the last link, the stored file is deleted.';
    if (!confirm(question)) return;
    const url = `/api/attachments/${file.id}/links/${button.dataset.unlink}`;
    change(button, manager, () => api(url, {method: 'DELETE'}));
  }

  function search(event) {
    event.preventDefault();
    const usedFile = file, usedManager = manager;
    const linked = new Set(usedFile.links.map(AttachmentTargets.key));
    const link = (target, button) => {
      if (linked.has(AttachmentTargets.key(target))) {
        byId('afEditError').textContent = 'This file is already linked there.';
        return;
      }
      const place = `${target.kind} ${target.label}`;
      if (!confirm(`Link this file to ${place}? Its project members will be able to download it.`)) return;
      change(button, usedManager, async () => {
        const targets = [AttachmentTargets.idOnly(target)];
        await sendJson('POST', `/api/attachments/${usedFile.id}/links`, {targets});
        usedManager.status.textContent = `${usedFile.filename} linked to ${place}. No extra copy was stored.`;
      });
    };
    AttachmentTargets.find(byId('afLinkQuery').value, byId('afLinkResults'), 'Link', link);
  }

  function show(forManager, forFile) {
    manager = forManager;
    file = forFile;
    byId('afLinks').innerHTML = file.links.map(linkHtml).join('');
    for (const button of byId('afLinks').querySelectorAll('[data-unlink]')) button.onclick = () => remove(button);
    byId('afLinkMore').hidden = !file.can_share;  // sharing further needs upload access to every current link
    byId('afLinkMore').open = false;
    byId('afLinkQuery').value = '';
    byId('afLinkResults').replaceChildren();
  }

  return {search, show};
})();
