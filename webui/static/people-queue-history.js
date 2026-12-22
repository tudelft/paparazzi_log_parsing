// The Decided view: GET /api/admin/approval-history, a page at a time, newest decision first.
async function renderHistory() {
  const query = new URLSearchParams({kind: aqKind, q: aqQuery.trim(), period: ahPeriod, page: ahPage + 1, size: ahSize}).toString();
  if ($('aqSearch').value !== aqQuery) $('aqSearch').value = aqQuery;
  $('ahPeriod').value = ahPeriod;
  $('aqKinds').innerHTML = [['', 'All'], ['training', 'Training passes'], ['qualification', 'Qualifications'], ...Object.entries(AQ_PLURALS).filter(([k]) => !AQ_SERVED.has(k))]
    .map(([k, label]) => `<button type="button" aria-pressed="${aqKind === k}" onclick="aqSetKind('${k}')">${label}</button>`).join('');
  if (!ahData || ahData.query !== query) {
    const seq = ++ahSeq;
    try {
      const data = await adminApi('/api/admin/approval-history?' + query);
      if (seq !== ahSeq) return;
      ahData = {...data, query};
    } catch (e) {
      $('approvalHistory').innerHTML = `<p class="dialog-error">${esc(e.message)}</p>`;
      return;
    }
  }
  if (aqView !== 'decided') return;
  const {items, total, page_size: size} = ahData;
  $('aqCount').textContent = total === 1 ? '1 decision' : total + ' decisions';
  $('approvalHistory').innerHTML = items.length ? `<div class="ah" id="ahTable" role="list">
    <div class="ah-row ah-head"><span></span><span>Decided</span><span>Person</span><span>What</span><span>Outcome</span><span>By</span><span>Reason / note</span></div>
    ${items.map(h => {
      const open = ahOpen === h.key, exact = t => Times.dateTime(t, {seconds: true, label: true});
      const by = h.by ? h.by + (h.by_approver ? ' (approver)' : '') : 'Automatic';
      const note = h.rejection || (h.revoked_at ? `Revoked later: ${h.revoke_reason}` : '') || h.reason || (h.replaced ? 'Replaced later by a newer one' : '');
      return `<div class="ah-row" role="listitem" tabindex="0" data-key="${h.key}" aria-expanded="${open}" onclick="ahToggle('${h.key}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();ahToggle('${h.key}')}">
        <span class="aq-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="aq-small aq-ell" title="Decided ${esc(exact(h.decided_at))} · ${aqRequested(h.kind) ? 'requested' : 'submitted'} ${esc(exact(h.submitted_at))}">${esc(aqWhen(h.decided_at))}</span>
        <span class="aq-ell aq-person" title="${esc(h.person)}">${esc(h.person)}</span>
        <span class="aq-ell" title="${esc(ahWhat(h))}"><span class="aq-kind ${h.kind}">${AQ_LABELS[h.kind] || 'Certificate'}</span>${esc(ahWhat(h))}</span>
        <span><span class="ah-out ${h.outcome}">${h.outcome === 'approved' ? 'Approved' : h.outcome === 'rejected' ? 'Rejected' : 'Withdrawn'}</span></span>
        <span class="aq-ell aq-small" title="${esc(by)}">${esc(by)}</span>
        <span class="aq-ell ${h.rejection ? '' : 'aq-small'}" title="${esc(note)}">${esc(note) || '<span class="mute">—</span>'}</span>
      </div>${open ? ahPanel(h) : ''}`;
    }).join('')}</div>`
    : `<p class="mute">${aqQuery.trim() || aqKind ? 'Nothing matches.' : 'Nothing was decided in this period.'}</p>`;
  window.viewState.rowsPager($('ahPager'), ahPage, size, total, n => { ahPage = n; aqUrl(true); renderQueue(); },
    s => { ahSize = s; ahPage = 0; aqUrl(true); renderQueue(); });
}
function ahWhat(h) {
  if (AQ_MODULE[h.kind]) return AQ_MODULE[h.kind].what(h);
  if (h.kind === 'extension') return `${h.what} · ${aqUntil(h)}`;
  return h.number ? `${h.what} · ${h.number}` : h.what;
}
function ahPanel(h) {
  const rows = [], dd = (k, v) => v ? rows.push(`<dt>${k}</dt><dd>${v}</dd>`) : null;
  const exact = t => esc(Times.dateTime(t, {seconds: true, label: true}));
  let preview = '';
  if (AQ_MODULE[h.kind]) AQ_MODULE[h.kind].history(h, dd);
  else if (h.kind === 'extension') {
    dd('Training', `<a href="/training?id=${h.training_id}&amp;pass_user=${h.user_id}">${esc(h.what)}</a>`);
    dd('New end date', esc(aqDate(h.end_date)));
    dd('Previous end', esc(aqDate(h.previous_end)));
    dd('Note', esc(h.note));
  } else if (h.kind === 'training') {
    dd('Training', h.training_id ? `<a href="/training?id=${h.training_id}&amp;pass_user=${h.user_id}">${esc(h.what)}</a>` : esc(h.what));
    dd('Grants', esc(h.category));
    dd('Score', esc(h.score));
    dd('Briefed by', esc(h.briefed_by));
    dd('Access answer', h.access_answer ? (h.access_answer === 'yes' ? 'Yes, already has access' : 'No') : '');
  } else {
    const view = `/api/qualification-submissions/${h.id}/evidence/view`;
    dd('Type', esc(h.category));
    dd('Number', esc(h.number));
    if (h.has_evidence) {
      dd('Evidence', `<a href="${view}" target="_blank" rel="noopener">${esc(h.evidence_name || 'Evidence')}</a> · opens full size`);
      preview = /^image\//.test(h.evidence_mime || '') ? `<img src="${view}" alt="Evidence of ${esc(h.person)}">`
        : h.evidence_mime === 'application/pdf' ? `<iframe src="${view}#toolbar=0&amp;view=FitH" title="Evidence of ${esc(h.person)}"></iframe>` : '';
    } else dd('Evidence', esc(h.evidence_label) || '<span class="mute">None</span>');
    dd('Valid from', esc(h.valid_from));
    dd('Valid until', esc(h.valid_until));
  }
  dd('Person', `<a href="/people/${h.user_id}">${esc(h.person)}</a>`);
  dd(aqRequested(h.kind) ? 'Requested' : 'Submitted', exact(h.submitted_at));
  dd('Decided', exact(h.decided_at) + ' · ' + esc(h.by ? h.by + (h.by_approver ? ' (approver)' : '') : 'automatically'));
  dd('Outcome', esc(h.outcome === 'approved' ? 'Approved' + (h.automatic ? ' (automatic)' : '') + (h.replaced ? ', replaced later by a newer one' : '')
    + (h.revoked_at ? `, revoked ${Times.date(h.revoked_at)}: ${h.revoke_reason}` : '')
    : h.outcome === 'rejected' ? 'Rejected' : 'Withdrawn'));
  dd(h.rejection ? 'Reason' : 'Note', esc(h.rejection || h.reason));
  return `<div class="aq-open${preview ? '' : ' no-preview'}">${preview ? `<div class="aq-preview">${preview}</div>` : ''}<dl class="aq-kv">${rows.join('')}</dl></div>`;
}
