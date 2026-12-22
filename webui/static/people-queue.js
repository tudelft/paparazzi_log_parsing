function renderQueue() {
  const all = pendingQualifications.filter(s => !aqHeld.has(s.id)), items = aqVisible();
  const decided = aqView === 'decided';
  $('aqViews').innerHTML = [['', 'Waiting' + (all.length ? ' ' + all.length : '')], ['decided', 'Decided']]
    .map(([v, label]) => `<button type="button" aria-pressed="${aqView === v}" onclick="aqSetView('${v}')">${label}</button>`).join('');
  $('approvalQueue').hidden = decided;
  $('approvalHistory').hidden = !decided;
  $('ahPeriodWrap').hidden = !decided;
  if (decided) { $('aqSelected').textContent = ''; $('aqApproveSelected').hidden = true; $('aqKeys').hidden = true; return renderHistory(); }
  $('ahPager').innerHTML = '';
  for (const id of [...aqSelection]) if (!items.some(s => s.id === id && s.can_approve)) aqSelection.delete(id);
  const count = k => all.filter(s => aqKindOf(s) === k).length;
  $('aqCount').textContent = '';
  $('aqKinds').innerHTML = [['', 'All', ''], ['training', 'Training passes', count('training')],
    ['qualification', 'Qualifications', count('qualification')],
    ...Object.entries(AQ_PLURALS).filter(([k]) => count(k) || aqKind === k).map(([k, label]) => [k, label, count(k)])]
    .map(([k, label, n]) => `<button type="button" aria-pressed="${aqKind === k}" onclick="aqSetKind('${k}')">${label}${n === '' ? '' : ' ' + n}</button>`).join('');
  if ($('aqSearch').value !== aqQuery) $('aqSearch').value = aqQuery;
  $('aqSelected').textContent = aqSelection.size ? aqSelection.size + ' selected' : '';
  $('aqApproveSelected').hidden = !aqSelection.size;
  const selectable = items.filter(s => s.can_approve);
  const allSelected = selectable.length && selectable.every(s => aqSelection.has(s.id));
  $('aqKeys').hidden = !items.length;
  $('approvalQueue').innerHTML = items.length ? `<div class="aq" id="aqTable" role="list">
    <div class="aq-row aq-head"><span><input type="checkbox" aria-label="Select all that can be approved" ${allSelected ? 'checked' : ''} ${selectable.length ? '' : 'disabled'} onchange="aqSelectAll(this.checked)"></span><span></span><span>Person</span><span>What</span><span>Details</span><span>Submitted</span><span></span></div>
    ${items.map(s => {
      const open = aqOpen === s.id, sel = aqSelection.has(s.id), err = aqErrors.get(s.id);
      return `<div class="aq-row${sel ? ' selected' : ''}${s.can_approve ? '' : ' blocked'}" role="listitem" tabindex="${(aqFocus || items[0].id) === s.id ? 0 : -1}" data-id="${s.id}">
        <span><input type="checkbox" aria-label="Select ${esc(s.person)}" ${sel ? 'checked' : ''} ${s.can_approve ? '' : `disabled title="${esc(s.blocked_reason)}"`} onchange="aqToggle(${s.id}, this.checked)"></span>
        <button type="button" class="aq-caret" aria-expanded="${open}" aria-controls="aqOpen${s.id}" aria-label="${open ? 'Close' : 'Open'} details" onclick="aqToggleOpen(${s.id})">${open ? '▾' : '▸'}</button>
        ${aqPersonCell(s)}
        <span class="aq-ell aq-what" title="${esc(aqWhatTip(s))}"><span class="aq-kind ${aqKindOf(s)}">${AQ_LABELS[aqKindOf(s)]}</span>${esc(aqWhat(s))}${aqGrants(s) ? ` <span class="aq-small">→ grants ${esc(aqGrants(s))}</span>` : ''}</span>
        ${err ? `<span class="aq-ell aq-err" title="${esc(err)}">${esc(err)}</span>` : aqDetails(s)}
        <span class="aq-small" title="${esc(Times.dateTime(s.submitted_at, {seconds: true, label: true}))}">${esc(aqWhen(s.submitted_at))}</span>
        <span class="aq-acts">${s.served && !s.can_approve ? `<a class="aq-link" href="${esc(s.href)}" title="${esc(s.blocked_reason)}">Open</a>`
          : `${s.can_approve ? `<button type="button" onclick="aqApprove([${s.id}])">Approve</button>`
          : `<button type="button" class="sec" onclick="selectPerson(${s.user_id},'qualifications')">Edit</button>`}<button type="button" class="aq-reject" onclick="aqReject(${s.id})">Reject</button>`}</span>
      </div>${open ? aqPanel(s) : ''}`;
    }).join('')}</div>`
    : `<p class="mute">${all.length ? 'Nothing matches.' : 'Nothing is waiting for approval.'}</p>`;
}
function aqToggleOpen(id) { aqOpen = aqOpen === id ? 0 : id; aqFocus = id; aqUrl(true); renderQueue(); aqFocusRow(); }
function aqToggle(id, on) { if (on) aqSelection.add(id); else aqSelection.delete(id); aqFocus = id; renderQueue(); }
function aqSelectAll(on) {
  aqSelection.clear();
  if (on) aqVisible().filter(s => s.can_approve).forEach(s => aqSelection.add(s.id));
  renderQueue();
}
function aqFocusRow() {
  const row = document.querySelector(`#aqTable .aq-row[data-id="${aqFocus}"]`);
  if (row) row.focus();
}
