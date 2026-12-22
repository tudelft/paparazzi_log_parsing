// A checklist answer as logged by the GCS ("[PFC] key: value"): checkboxes as a check mark or cross, an optional item
// left empty as a dash and a required one as a warning (optional is undefined when the airframe does not define the
// item); older GCS versions logged a confirmed item without any value.
window.checklistAnswerHTML = function (answer, logged, optional) {
  const value = String(answer ?? '').trim();
  if (/^true$/i.test(value)) return '<span style="color:var(--ok);font-weight:600" title="Checked">✓</span>';
  if (/^false$/i.test(value)) return '<span style="color:var(--err);font-weight:600" title="Not checked">✗</span>';
  if (value) return esc(value);
  if (!/:\s*$/.test(logged || ''))
    return '<span style="color:var(--ok);font-weight:600" title="Confirmed without an answer">✓</span>';
  if (optional === undefined) return '<span class="mute" title="Left empty">–</span>';  // no airframe definition
  return optional ? '<span class="mute" title="Optional item, left empty">–</span>'
    : '<span style="color:var(--warn);font-weight:600" title="Required, but logged without an answer">!</span>';
};

window.preflightCheckHTML = function (message) {
  if (!message.checklist_label) return esc(message.text);
  const help = message.checklist_help ? message.checklist_help + '\n\n' : '';
  return `<span tabindex="0" title="${esc(help)}Logged: ${esc(message.text)}">${esc(message.checklist_label)}: ${
    window.checklistAnswerHTML(message.checklist_value, message.text, !!message.checklist_optional)}</span>`;
};

// Whether the pre-flight inspection of a logbook entry is recorded (#315; app.py apply_preflight): {short, long, tip, ok}
// for a logbook cell (short), the flight page (long) and their tooltip; ok is false when it is missing.
window.LMRA_LABEL = 'Last-minute risk assessment (LMRA)';
window.PREFLIGHT_SPECIAL_HELP = 'Risks specific to this location, airspace or weather today (NOTAM, other traffic, people nearby, wind limits, ...) and how you mitigate them. Leave empty if nothing is special.';
window.preflightStatus = function (entry) {
  const status = window.preflightStatusOnly(entry);
  if (['log', 'confirmed', 'paper'].includes(entry.preflight))
    status.tip += '\nLMRA: ' + (entry.preflight_special || 'nothing special');
  return status;
};
window.preflightStatusOnly = function (entry) {
  const at = Times.date(entry.preflight_at);
  const indoor = entry.simulation && entry.simulation.detected ? 'a simulation' : 'an indoor flight';
  switch (entry.preflight) {
    case 'log': return {short: '✓', long: '✓ Checklist in the log', ok: true,
      tip: 'The pre-flight checklist ([PFC]) is in the log; one checklist covers every flight of the aircraft in that log'};
    case 'confirmed': return at
      ? {short: '✓', long: `✓ Confirmed by ${entry.preflight_by || 'a former user'}`, ok: true,
        tip: `Confirmed by ${entry.preflight_by || 'a former user'} on ${at}`}
      : {short: '✓', long: `✓ Done by ${entry.preflight_by} (PIC)`, ok: true, tip: `Done by the PIC, ${entry.preflight_by}`};
    case 'paper': return {short: '✓', long: '✓ On the paper record', ok: true, tip: 'Ticked on the paper record'};
    case 'not_needed': return {short: '–', long: 'Not needed', ok: true, tip: `Not needed for ${indoor}`};
    default: return {short: 'Not recorded', long: 'Not recorded', ok: false,
      tip: 'No pre-flight checklist in the log and not confirmed'};
  }
};
