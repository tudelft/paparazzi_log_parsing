// An entry of the technical log of an aircraft: its text and issue badge, and the dialog to add or edit one. Used by
// the aircraft page (aircraft-log.js) and the flight page (flight-technical-log.js).
// From edit-*.js: EditFrame, EditServer. From theme.js: esc(), Times.
window.LogEntry = (() => {
  const MAX_FLIGHTS = 200;  // offered in the dialog, the last flown first
  const ISSUE_HELP = 'Something still to be solved: it stays an open issue until a later entry resolves it';
  const GROUND_HELP = 'Sets the status to Maintenance; the aircraft cannot be set to Ready while this issue is open';

  // ---- Showing an entry

  const statusText = entry => `${entry.status_from || 'no status'} → ${entry.status_to || 'no status'}`;
  const text = entry => entry.automatic ? `Status: ${statusText(entry)}` : entry.text;

  function badgeHtml(entry) {
    if (entry.is_open && entry.grounds) return '<span class="issue-tag err">Open · grounded</span>';
    if (entry.is_open) return '<span class="issue-tag warn">Open</span>';
    if (entry.is_issue) return `<span class="issue-tag ok">Resolved ${esc(entry.resolved_on)}</span>`;
    return '';
  }

  // ---- The fields

  const today = () => {
    const now = new Date();
    return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };

  function flightOptionsHtml(flights, chosen) {
    const offered = flights.slice(0, MAX_FLIGHTS);
    if (chosen && !offered.some(flight => flight.flight_id === chosen.flight_id)) offered.push(chosen);
    const options = offered.map(flight => {
      const selected = flight.flight_id === chosen?.flight_id ? ' selected' : '';
      return `<option value="${flight.flight_id}"${selected}>${esc(Times.dateTime(flight.takeoff_utc))}</option>`;
    });
    return '<option value="">None</option>' + options.join('');
  }

  function issueOptionsHtml(issues, chosenId) {
    const options = issues.map(issue => `<option value="${issue.id}"${issue.id === chosenId ? ' selected' : ''}>${
      esc(issue.date)}: ${esc(issue.text.slice(0, 80))}</option>`);
    return '<option value="">None</option>' + options.join('');
  }

  const checkHtml = (name, label, help, isTicked) => `<label class="check-field" title="${esc(help)}">
    <input type="checkbox" name="${name}" value="1"${isTicked ? ' checked' : ''}> ${label}</label>`;

  const removeFileHtml = file => `<label class="check-field">
    <input type="checkbox" name="remove_file" value="${file.id}"> Remove ${esc(file.filename)}</label>`;

  function resolvesHtml({entry, issues, resolves}) {
    if (entry || !issues.length) return '';
    const select = `<select name="resolves_id">${issueOptionsHtml(issues, resolves?.id)}</select>`;
    return EditFrame.fieldHtml('resolves_id', 'Resolves issue', select, true)
      + `<div class="wide" data-release hidden>${checkHtml('release', '<span data-release-text></span>',
        'Ends the grounding of this issue', true)}</div>`;
  }

  // What an entry settled does not change any more
  function issueHtml({entry}) {
    if (entry && (entry.resolved_by || entry.resolves_id || entry.automatic)) return '';
    return `<div class="wide" data-issue>
      ${checkHtml('is_issue', 'Open issue', ISSUE_HELP, entry?.is_issue)}
      <span data-grounds>${checkHtml('grounds', 'Grounded until resolved', GROUND_HELP, entry?.grounds)}</span></div>`;
  }

  function fieldsHtml(options) {
    const {entry, flight, flights} = options;
    const chosen = entry?.flight_id ? {flight_id: entry.flight_id, takeoff_utc: entry.flight_utc} : flight;
    return `<div class="edit-grid">
      ${EditFrame.fieldHtml('date', 'Date', `<input type="date" name="date" required
        value="${esc(entry?.date || flight?.takeoff_utc?.slice(0, 10) || today())}">`)}
      ${EditFrame.fieldHtml('flight_id', 'Flight',
        `<select name="flight_id">${flightOptionsHtml(flights, chosen)}</select>`)}
      ${EditFrame.fieldHtml('text', 'What was found, done or changed',
        `<textarea name="text" rows="4" maxlength="5000" required>${esc(entry?.text || '')}</textarea>`, true)}
      ${EditFrame.fieldHtml('files', 'Photos and files', '<input type="file" name="files" multiple>', true)}
      ${(entry?.files || []).length ? `<div class="wide">${entry.files.map(removeFileHtml).join('')}</div>` : ''}
      ${resolvesHtml(options)}
      ${issueHtml(options)}
    </div>`;
  }

  // Grounded shows with Open issue; an entry that resolves an issue is not one itself
  function showFields({issues, canEdit}) {
    const control = name => EditFrame.control(name);
    const part = name => document.querySelector(`#edFields [data-${name}]`);
    const issue = issues.find(candidate => String(candidate.id) === control('resolves_id')?.value);
    if (part('issue')) {
      part('issue').hidden = Boolean(issue);
      part('grounds').hidden = !control('is_issue').checked;
    }
    if (!part('release')) return;
    const isLastGrounding = issue?.grounds && issues.filter(candidate => candidate.grounds).length === 1;
    part('release').hidden = !(canEdit && isLastGrounding);
    part('release-text').textContent = `Set the status back to ${issue?.status_from || 'Ready'}`;
  }

  // ---- Saving

  function readForm() {
    const form = new FormData(document.getElementById('edForm'));
    if (form.get('resolves_id')) {
      form.delete('is_issue');
      form.delete('grounds');
    }
    return form;
  }

  function askDelete(entry, saved) {
    const reason = entry.kept_until
      ? `<label class="field">Reason (kept until ${esc(entry.kept_until)})
        <input name="reason" required minlength="5" maxlength="1000"></label>` : '';
    EditFrame.act('Delete entry', `<p style="margin:0 0 8px">Delete the entry of ${esc(entry.date)} and its files?</p>
      ${reason}`, 'Delete', async errorElement => {
      const body = {reason: EditFrame.actionControl('reason')?.value};
      const isDeleted = await EditServer.send('DELETE', `/api/technical-log/${entry.id}`, body, errorElement);
      if (isDeleted) saved();
      return isDeleted;
    }, true);
  }

  // aircraftId; entry: the one to edit; resolves: the issue a new entry resolves; flight: the flight of a new entry;
  // flights: to choose from; issues: the open ones; canEdit: may change the status; saved(): after a change
  function open(options) {
    const settings = {flights: [], issues: [], ...options};
    const {aircraftId, entry, saved} = settings;
    const url = entry ? `/api/technical-log/${entry.id}` : `/api/drones/${aircraftId}/technical-log`;
    EditFrame.open({
      title: entry ? 'Edit entry' : 'Add to technical log',
      fields: fieldsHtml(settings),
      focus: 'text',
      remove: entry?.can_delete ? () => askDelete(entry, saved) : null,
      attach() {
        showFields(settings);
        document.getElementById('edFields').onchange = () => showFields(settings);
      },
      async save(errorAt) {
        const isSaved = await EditServer.sendForm(entry ? 'PUT' : 'POST', url, readForm(), errorAt('form'));
        if (isSaved) saved();
        return isSaved ? 0 : 1;
      },
    });
  }

  return {badgeHtml, open, statusText, text, today};
})();
