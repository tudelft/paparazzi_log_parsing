// One line per qualification: name (opens the evidence), number and end date in muted text, a status chip and the
// actions; valid from, file name, submission and QR details in tooltips (the QR details also unfold on a click).
// Part of the qualifications panel (qualifications.js), which handles the data-* buttons.
// From qualification-qr.js: QualificationQr. From the theme: esc, fileLink, Times.
window.QualificationRow = (() => {
  const joined = (parts, separator) => parts.filter(Boolean).join(separator);

  function chipHtml(item) {
    let label = item.status;
    if (item.status === 'superseded') label = 'archived';
    if (item.status === 'approved' && item.expired) label = 'expired';
    const tones = {approved: 'ok', pending: 'warn', rejected: 'bad', expired: 'bad', revoked: 'bad'};
    const reason = item.revoke_reason || item.review_note;
    const title = reason ? ` title="${esc(reason)}"` : '';
    return `<span class="qual-chip ${tones[label] || ''}"${title}>${esc(label)}</span>`;
  }

  // ---- The tooltip of the row

  const timeText = value => Times.dateTime(value, {seconds: true, label: true});

  function reviewText(item) {
    if (!item.reviewed_at) return '';
    let verb = 'Reviewed';
    if (item.status === 'withdrawn') verb = 'Withdrawn';
    if (['approved', 'superseded', 'revoked'].includes(item.status)) verb = 'Approved';
    return `${verb} by ${item.reviewer || 'former user'} ${timeText(item.reviewed_at)}`;
  }

  function tipText(item) {
    return joined([
      item.number && `Number ${item.number}`,
      item.valid_from && `Valid from ${item.valid_from}`,
      item.valid_until && `Valid until ${item.valid_until}`,
      item.has_evidence && `File: ${item.filename || 'evidence'}`,
      `Submitted ${timeText(item.submitted_at)}`,
      reviewText(item),
      item.revoked_at && `Revoked by ${item.revoker || 'former user'} ${timeText(item.revoked_at)}`,
      item.revoked_at && `Reason: ${item.revoke_reason}`,
      item.review_note && `Reason: ${item.review_note}`,
      item.internal && 'Internal',
    ], '\n');
  }

  // ---- Name, number, end date and note

  function nameHtml(item) {
    const name = `<strong>${esc(item.category)}</strong>`;
    if (!item.has_evidence) return name;
    const url = `/api/qualification-submissions/${item.id}/evidence`;
    return fileLink({
      name,
      viewable: item.viewable,
      filename: item.filename || '',
      view: `${url}/view`,
      download: url,
    });
  }

  // Instead of evidence: what the record came from, such as a training (for an administrator with that person's pass)
  function noteHtml(item, isAdmin) {
    if (item.has_evidence || !item.note) return '';
    if (!item.training_id) return esc(item.note);
    const pass = isAdmin && item.training_user_id ? `&pass_user=${item.training_user_id}` : '';
    return `<a class="mute" href="/training?id=${item.training_id}${pass}">${esc(item.note)}</a>`;
  }

  function metaHtml(item, isAdmin) {
    const lacksNumber = item.requires_number && ['pending', 'approved'].includes(item.status);
    const meta = joined([
      item.number || (lacksNumber && 'number missing'),
      item.valid_until && `until ${item.valid_until}`,
    ], ' · ');
    const html = joined([esc(meta), noteHtml(item, isAdmin)], ' · ');
    return html || (item.has_evidence ? '' : 'no evidence');
  }

  // ---- Actions: Approve and Reject for a pending one; the rest in a small menu

  function adminActions(item) {
    const id = item.id;
    const actions = [`<button type="button" data-dates="${id}">Edit number and dates</button>`];
    if (item.status === 'approved') {
      actions.push(`<button type="button" class="danger" data-revoke="${id}">Revoke…</button>`);
    }
    if (item.has_evidence) {
      actions.push(`<button type="button" class="danger" data-delete="evidence"
        data-id="${id}">Delete evidence</button>`);
    }
    actions.push(`<button type="button" class="danger" data-delete="record" data-id="${id}">Delete record</button>`);
    return actions;
  }

  function actionsHtml(item, isAdmin) {
    const isPending = item.status === 'pending';
    const withdrawHtml = classes =>
      `<button type="button"${classes} data-review="withdraw" data-id="${item.id}">Withdraw</button>`;
    if (!isAdmin) return isPending ? withdrawHtml(' class="small sec"') : '';
    const decideHtml = `<button type="button" class="small" data-review="approve" data-id="${item.id}">Approve</button>
      <button type="button" class="small sec" data-review="reject" data-id="${item.id}">Reject</button>`;
    return `${isPending ? decideHtml : ''}<details class="qual-more">
      <summary class="small sec" aria-label="More actions" title="More actions">⋯</summary>
      <div class="qual-menu">${isPending ? withdrawHtml('') : ''}${adminActions(item).join('')}</div></details>`;
  }

  function html(item, isAdmin) {
    const searchText = [item.category, item.number || '', item.filename || ''].join(' ').toLowerCase();
    const qrDetails = item.qr
      ? `<div class="qual-qr" data-qr-detail="${item.id}" hidden>${QualificationQr.detailsHtml(item)}</div>` : '';
    return `<div class="qual-row" data-row data-search="${esc(searchText)}" title="${esc(tipText(item))}">
      <span class="qual-name">${nameHtml(item)}</span>
      <span class="qual-meta mute">${metaHtml(item, isAdmin)}</span>
      ${QualificationQr.chipHtml(item)}${chipHtml(item)}
      <span class="qual-actions">${actionsHtml(item, isAdmin)}</span>
      ${qrDetails}</div>`;
  }

  // Close an open actions menu (⋯) when clicking elsewhere
  document.addEventListener('click', event => {
    document.querySelectorAll('details.qual-more[open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });

  return {html};
})();
