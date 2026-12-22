// The pre-flight inspection and the last-minute risk assessment (LMRA) on the Overview; an inspection that is not
// recorded can be confirmed there.
// From flight-*.js: D, kv(), EditFlight, FlightChanges.
// From theme.js: preflightStatusOnly(), LMRA_LABEL, PREFLIGHT_SPECIAL_HELP.
window.FlightPreflight = (() => {
  const WARN_STYLE = ' style="color:var(--warn);font-weight:600"';
  const CONFIRM_BUTTON = ' <button type="button" class="small" onclick="FlightPreflight.confirm()">Confirm…</button>';

  // A checklist in the log links to its tab
  function inspectionHtml() {
    const {preflight} = D.entry;
    const status = preflightStatusOnly(D.entry);
    const tip = esc(status.tip);
    const text = esc(status.long);
    if (preflight === 'log') return `<a href="#checks" title="${tip}">${text}</a>`;
    const canConfirm = preflight == null && EditFlight.mayEdit('preflight');
    return `<span title="${tip}"${status.ok ? '' : WARN_STYLE}>${text}</span>` + (canConfirm ? CONFIRM_BUTTON : '');
  }

  // "Nothing special" when the inspection is recorded without an assessment
  function assessmentHtml() {
    const {preflight, preflight_special: special} = D.entry;
    if (special) return `<span class="note">${esc(special)}</span>`;
    return preflight ? '<span class="mute">Nothing special</span>' : `<span${WARN_STYLE}>Not recorded</span>`;
  }

  // Indoor flights and simulations need no assessment
  function assessmentRowHtml() {
    const {preflight} = D.entry;
    if (preflight === 'not_needed') return '';
    // short, so that the column with the labels stays narrow
    const label = `<span title="${esc(`${LMRA_LABEL}: ${PREFLIGHT_SPECIAL_HELP}`)}">LMRA</span>`;
    return preflight === 'confirmed' ? EditFlight.rowHtml('special', label, assessmentHtml())
      : kv(label, assessmentHtml());
  }

  function rowsHtml() {
    return EditFlight.rowHtml('preflight', 'Pre-flight', inspectionHtml()) + assessmentRowHtml();
  }

  function confirm() {
    const text = `<p>Confirm that the pre-flight inspection of this flight was completed? It is saved with your name and
      the time; Edit flight takes it back.</p>
      <label class="field">${LMRA_LABEL}
        <textarea id="preflightSpecial" class="comment" maxlength="1000" rows="3"
          placeholder="Nothing special"></textarea>
        <span class="mute" style="font-size:12px">${esc(PREFLIGHT_SPECIAL_HELP)}</span></label>`;
    FlightChanges.openDialog('Confirm the pre-flight inspection', text, 'Confirm', saveConfirmation);
  }

  async function saveConfirmation(errorBox) {
    const body = {completed: true, special: $('preflightSpecial').value.trim()};
    if (!await FlightChanges.sendForEach('preflight', body, errorBox, 'Could not confirm')) return;
    $('actDialog').close();
    await FlightChanges.reload();
  }

  return {confirm, rowsHtml};
})();
