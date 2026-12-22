function aqWhen(t) {
  if (!t) return '';
  const days = Math.round((new Date(Times.today() + 'T00:00:00Z') - new Date(Times.date(t) + 'T00:00:00Z')) / 864e5);
  return days <= 0 ? 'Today ' + Times.time(t) : days === 1 ? 'Yesterday' : days < 30 ? days + ' days ago'
    : Times.format(t, {day: 'numeric', month: 'short', year: 'numeric'});
}
function aqDetails(s) {
  if (aqModule(s)) {
    const text = aqModule(s).details(s);
    return `<span class="aq-ell aq-small" title="${esc(text)}">${esc(text)}</span>`;
  }
  if (aqIsExtension(s)) {
    const text = [aqUntil(s), s.note].filter(Boolean).join(' · ');
    return `<span class="aq-ell aq-small" title="${esc(text)}">${esc(text)}</span>`;
  }
  if (!s.can_approve) return `<span class="aq-ell aq-warn" title="${esc(s.blocked_reason)}">⚠ ${esc(s.blocked_reason)}</span>`;
  const bits = aqIsTraining(s)
    ? [s.score ? 'Score ' + s.score : '', s.briefed_by ? 'briefed by ' + s.briefed_by : '', s.access_answer ? 'Already has access: ' + (s.access_answer === 'yes' ? 'Yes' : 'No') : '',
      s.extension_end ? 'access extension until ' + aqDate(s.extension_end) : '']
    : [s.number ? 'No. ' + s.number : '', s.valid_until ? 'until ' + s.valid_until : '', s.has_evidence ? '' : (s.evidence_label || '')];
  const text = bits.filter(Boolean).join(' · ');
  return `<span class="aq-ell aq-small" title="${esc(text)}">${esc(text)}</span>`;
}
function aqPersonCell(s) {  // name, then role and supervisor in small grey; research / work in the tooltip
  const sub = [s.role, s.supervisors ? 'sup. ' + s.supervisors : ''].filter(Boolean).join(' · ');
  const tip = [s.person, s.role, s.department, s.supervisors ? 'Supervisor: ' + s.supervisors : '', s.work].filter(Boolean).join('\n');
  return `<span class="aq-ell" title="${esc(tip)}"><span class="aq-person">${esc(s.person)}</span>${sub ? ` <span class="aq-small">· ${esc(sub)}</span>` : ''}</span>`;
}
function aqPanel(s) {
  const rows = [];
  const dd = (k, v) => v ? rows.push(`<dt>${k}</dt><dd>${v}</dd>`) : null;
  const view = `/api/qualification-submissions/${s.id}/evidence/view`;
  let preview = '';
  if (aqModule(s)) {
    aqModule(s).panel(s, dd);
    dd('Requested', esc(Times.dateTime(s.submitted_at, {seconds: true, label: true})));
    return `<div class="aq-open no-preview" id="aqOpen${s.id}"><dl class="aq-kv">${rows.join('')}</dl></div>`;
  }
  if (aqIsExtension(s)) {
    dd('Training', `<a href="/training?id=${s.training_id}&amp;pass_user=${s.user_id}">${esc(s.training)}</a>`);
    dd('New end date', esc(aqDate(s.end_date)));
    dd('Current end date', esc(aqDate(s.profile_end || s.previous_end)) || '<span class="mute">None</span>');
    dd('Note', esc(s.note));
    dd('Person', `<a href="/people/${s.user_id}">${esc(s.person)}</a>${[s.role, s.department].filter(Boolean).map(v => ' · ' + esc(v)).join('')}`);
    dd('Research / work', esc(s.work));
    dd('Supervisor', esc(s.supervisors));
    dd('Requested', esc(Times.dateTime(s.submitted_at, {seconds: true, label: true})));
    return `<div class="aq-open no-preview" id="aqOpen${s.id}"><dl class="aq-kv">${rows.join('')}</dl></div>`;
  }
  if (aqIsTraining(s)) {
    dd('Training', `<a href="/training?id=${s.training_id}&amp;pass_user=${s.user_id}">${esc(s.training || s.category)}</a>`);
    dd('Grants', esc(s.category) + (s.type_description ? ` <span class="aq-small">· ${esc(s.type_description)}</span>` : ''));
    dd('Score', esc(s.score));
    dd('Briefed by', esc(s.briefed_by));
    dd('Access answer', s.access_answer ? (s.access_answer === 'yes' ? 'Yes, already has access' : 'No') : '');
    dd('Extension', s.extension_end ? `Retake for an access extension until ${esc(aqDate(s.extension_end))}; sent when approved` : '');
  } else {
    dd('Type', esc(s.category));
    dd('Number', esc(s.number));
    if (s.has_evidence) {
      dd('Evidence', `<a href="${view}" target="_blank" rel="noopener">${esc(s.evidence_name || 'Evidence')}</a> · opens full size`);
      preview = /^image\//.test(s.evidence_mime || '') ? `<img src="${view}" alt="Evidence of ${esc(s.person)}">`
        : s.evidence_mime === 'application/pdf' ? `<iframe src="${view}#toolbar=0&amp;view=FitH" title="Evidence of ${esc(s.person)}"></iframe>` : '';
    } else dd('Evidence', esc(s.evidence_label) || '<span class="mute">None</span>');
  }
  dd('Valid from', esc(s.valid_from));
  dd('Valid until', esc(s.valid_until));
  if (s.replaces) dd('Replaces', 'the approved one' + (s.replaces.valid_until ? ', valid until ' + esc(s.replaces.valid_until) : '') + (s.replaces.number ? ' · No. ' + esc(s.replaces.number) : ''));
  dd('Person', `<a href="/people/${s.user_id}">${esc(s.person)}</a>${[s.role, s.department].filter(Boolean).map(v => ' · ' + esc(v)).join('')}`);
  dd('Research / work', esc(s.work));
  dd('Supervisor', esc(s.supervisors));
  dd('Until', esc(s.until));
  dd('Submitted', esc(Times.dateTime(s.submitted_at, {seconds: true, label: true})));
  if (!s.can_approve) dd('Cannot approve', `<span class="aq-warn">${esc(s.blocked_reason)}</span>`);
  return `<div class="aq-open${preview ? '' : ' no-preview'}" id="aqOpen${s.id}">${preview ? `<div class="aq-preview">${preview}</div>` : ''}<dl class="aq-kv">${rows.join('')}</dl></div>`;
}
