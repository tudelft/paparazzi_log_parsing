// The Checklist tab: the preflight checklist items the log recorded, with their answers.
// From flight-*.js: D, rel(), fmtTime(). From other scripts: checklistAnswerHTML().
window.FlightChecklist = (() => {
  // Item and answer: the airframe's description when known, else the logged "key: answer" split at the first colon
  function itemAndAnswer(check) {
    if (check.checklist_label) return [check.checklist_label, check.checklist_value];
    const [item, ...rest] = check.text.split(': ');
    return [item, rest.join(': ')];
  }

  function itemHtml(check, item) {
    const name = check.checklist_help ? `<span class="has-help">${esc(item)}</span>` : esc(item);
    return name + (check.checklist_optional ? ' <span class="mute" style="font-size:12px">optional</span>' : '');
  }

  function rowHtml(check) {
    const [item, answer] = itemAndAnswer(check);
    const help = check.checklist_help ? check.checklist_help + '\n\n' : '';
    const isOptional = check.checklist_label ? !!check.checklist_optional : undefined;  // undefined: not known
    const time = check.utc ? fmtTime(check.utc) : '';
    return `<tr>
      <td class="mono" style="white-space:nowrap" title="${esc(time)}">${rel(check.time_s)}</td>
      <td title="${esc(`${help}Logged: ${check.text}`)}">${itemHtml(check, item)}</td>
      <td>${checklistAnswerHTML(answer, check.text, isOptional)}</td></tr>`;
  }

  function render() {
    const checks = D.preflight_checks;
    $('checksBadge').textContent = checks.length || '';
    $('checksCount').textContent = checks.length ? `· ${checks.length}` : '';
    $('pfc').innerHTML = checks.map(rowHtml).join('')
      || '<tr><td colspan="3" class="mute">No checklist items recorded in this log.</td></tr>';
  }

  return {render};
})();
