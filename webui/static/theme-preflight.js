// The pre-flight checklist and inspection as text and badges, for the logbook, the flight page and the paper records.
// From theme-base.js: esc(). From theme-times.js: Times.

window.LMRA_LABEL = 'Last-minute risk assessment (LMRA)';
window.PREFLIGHT_SPECIAL_HELP = 'Risks specific to this location, airspace or weather today (NOTAM, other traffic, '
  + 'people nearby, wind limits, ...) and how you mitigate them. Leave empty if nothing is special.';

// A checklist answer as logged by the GCS ("[PFC] key: value"): checkboxes as a check mark or cross, an optional item
// left empty as a dash and a required one as a warning (optional is undefined when the airframe does not define the
// item); older GCS versions logged a confirmed item without any value.
window.checklistAnswerHTML = function (answer, logged, optional) {
  const mark = (color, title, sign) =>
    `<span style="color:var(--${color});font-weight:600" title="${title}">${sign}</span>`;
  const dash = title => `<span class="mute" title="${title}">–</span>`;
  const value = String(answer ?? '').trim();
  if (/^true$/i.test(value)) return mark('ok', 'Checked', '✓');
  if (/^false$/i.test(value)) return mark('err', 'Not checked', '✗');
  if (value) return esc(value);
  const hasValueField = /:\s*$/.test(logged || '');
  if (!hasValueField) return mark('ok', 'Confirmed without an answer', '✓');
  if (optional === undefined) return dash('Left empty');  // no airframe definition
  return optional ? dash('Optional item, left empty') : mark('warn', 'Required, but logged without an answer', '!');
};

window.preflightCheckHTML = function (message) {
  if (!message.checklist_label) return esc(message.text);
  const help = message.checklist_help ? message.checklist_help + '\n\n' : '';
  const answer = checklistAnswerHTML(message.checklist_value, message.text, !!message.checklist_optional);
  return `<span tabindex="0" title="${esc(help)}Logged: ${esc(message.text)}">${esc(message.checklist_label)}: ${
    answer}</span>`;
};

// Whether the pre-flight inspection of a logbook entry is recorded (#315; app.py apply_preflight): {short, long, tip,
// ok} for a logbook cell (short), the flight page (long) and their tooltip; ok is false when it is missing.
window.preflightStatusOnly = function (entry) {
  const recorded = (long, tip) => ({short: '✓', long, ok: true, tip});
  switch (entry.preflight) {
    case 'log':
      return recorded('✓ Checklist in the log',
        'The pre-flight checklist ([PFC]) is in the log; '
        + 'one checklist covers every flight of the aircraft in that log');
    case 'confirmed': {
      const day = Times.date(entry.preflight_at);
      if (!day) return recorded(`✓ Done by ${entry.preflight_by} (PIC)`, `Done by the PIC, ${entry.preflight_by}`);
      const by = entry.preflight_by || 'a former user';
      return recorded(`✓ Confirmed by ${by}`, `Confirmed by ${by} on ${day}`);
    }
    case 'paper':
      return recorded('✓ On the paper record', 'Ticked on the paper record');
    case 'not_needed': {
      const isSimulation = entry.simulation && entry.simulation.detected;
      const tip = `Not needed for ${isSimulation ? 'a simulation' : 'an indoor flight'}`;
      return {short: '–', long: 'Not needed', ok: true, tip};
    }
    default:
      return {
        short: 'Not recorded',
        long: 'Not recorded',
        ok: false,
        tip: 'No pre-flight checklist in the log and not confirmed',
      };
  }
};

// The same, with the last-minute risk assessment in the tooltip
window.preflightStatus = function (entry) {
  const status = preflightStatusOnly(entry);
  if (['log', 'confirmed', 'paper'].includes(entry.preflight)) {
    status.tip += '\nLMRA: ' + (entry.preflight_special || 'nothing special');
  }
  return status;
};
