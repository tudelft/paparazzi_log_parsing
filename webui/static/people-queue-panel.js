// The panel under an opened row (▸) of the approval queue: all details, with a preview of the evidence.
// People-queue-history.js makes the panel of a decision with the same parts.
// From people-queue-kinds.js: PeopleQueueKinds. From the theme: esc, Times.
window.PeopleQueuePanel = (() => {
  const kinds = PeopleQueueKinds;
  const NONE = '<span class="mute">None</span>';

  // ---- Parts

  // The rows of a panel: add(label, html) leaves out what is empty
  function newRows() {
    const rows = [];
    const add = (label, html) => {
      if (html) rows.push(`<dt>${label}</dt><dd>${html}</dd>`);
    };
    return {rows, add};
  }

  function panelHtml(rows, {id = '', preview = ''} = {}) {
    const previewHtml = preview ? `<div class="aq-preview">${preview}</div>` : '';
    return `<div class="aq-open${preview ? '' : ' no-preview'}"${id ? ` id="${id}"` : ''}>
      ${previewHtml}<dl class="aq-kv">${rows.join('')}</dl></div>`;
  }

  const exactTime = time => Times.dateTime(time, {seconds: true, label: true});
  const accessAnswerText = answer => answer === 'yes' ? 'Yes, already has access' : 'No';

  // The training, at this person's pass
  const trainingLink = (item, name) =>
    `<a href="/training?id=${item.training_id}&amp;pass_user=${item.user_id}">${esc(name)}</a>`;

  function previewHtml(url, item) {
    if (/^image\//.test(item.evidence_mime || '')) return `<img src="${url}" alt="Evidence of ${esc(item.person)}">`;
    if (item.evidence_mime !== 'application/pdf') return '';
    return `<iframe src="${url}#toolbar=0&amp;view=FitH" title="Evidence of ${esc(item.person)}"></iframe>`;
  }

  // Adds the Evidence row and gives its preview ('' when there is none)
  function addEvidence(item, add) {
    if (!item.has_evidence) {
      add('Evidence', esc(item.evidence_label) || NONE);
      return '';
    }
    const url = `/api/qualification-submissions/${item.id}/evidence/view`;
    const name = esc(item.evidence_name || 'Evidence');
    add('Evidence', `<a href="${url}" target="_blank" rel="noopener">${name}</a> · opens full size`);
    return previewHtml(url, item);
  }

  // ---- A waiting item

  function addPerson(item, add) {
    const place = [item.role, item.department].filter(Boolean).map(text => ' · ' + esc(text)).join('');
    add('Person', `<a href="/people/${item.user_id}">${esc(item.person)}</a>${place}`);
    add('Research / work', esc(item.work));
    add('Supervisor', esc(item.supervisors));
  }

  function addExtension(item, add) {
    add('Training', trainingLink(item, item.training));
    add('New end date', esc(kinds.dayText(item.end_date)));
    add('Current end date', esc(kinds.dayText(item.profile_end || item.previous_end)) || NONE);
    add('Note', esc(item.note));
    addPerson(item, add);
  }

  function addTraining(item, add) {
    const description = item.type_description ? ` <span class="aq-small">· ${esc(item.type_description)}</span>` : '';
    add('Training', trainingLink(item, item.training || item.category));
    add('Grants', esc(item.category) + description);
    add('Score', esc(item.score));
    add('Briefed by', esc(item.briefed_by));
    if (item.access_answer) add('Access answer', accessAnswerText(item.access_answer));
    if (!item.extension_end) return;
    const newEnd = esc(kinds.dayText(item.extension_end));
    add('Extension', `Retake for an access extension until ${newEnd}; sent when approved`);
  }

  function replacesText({valid_until: until, number}) {
    return 'the approved one' + (until ? `, valid until ${esc(until)}` : '') + (number ? ` · No. ${esc(number)}` : '');
  }

  // A training pass or a certificate; gives the preview of its evidence
  function addSubmission(item, add) {
    let preview = '';
    if (kinds.isTraining(item)) {
      addTraining(item, add);
    } else {
      add('Type', esc(item.category));
      add('Number', esc(item.number));
      preview = addEvidence(item, add);
    }
    add('Valid from', esc(item.valid_from));
    add('Valid until', esc(item.valid_until));
    if (item.replaces) add('Replaces', replacesText(item.replaces));
    addPerson(item, add);
    add('Until', esc(item.until));
    return preview;
  }

  function waitingHtml(item) {
    const {rows, add} = newRows();
    const module = kinds.moduleOf(item.kind);
    const isSubmission = !module && !kinds.isExtension(item);
    let preview = '';
    if (module) module.panel(item, add);
    else if (isSubmission) preview = addSubmission(item, add);
    else addExtension(item, add);
    add(isSubmission ? 'Submitted' : 'Requested', esc(exactTime(item.submitted_at)));
    if (isSubmission && !item.can_approve) {
      add('Cannot approve', `<span class="aq-warn">${esc(item.blocked_reason)}</span>`);
    }
    return panelHtml(rows, {id: `aqOpen${item.id}`, preview});
  }

  return {accessAnswerText, addEvidence, exactTime, newRows, panelHtml, trainingLink, waitingHtml};
})();
