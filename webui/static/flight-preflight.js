// The pre-flight inspection and the last-minute risk assessment (LMRA) on the Overview; an inspection that is not
// recorded can be confirmed there.
// From flight-*.js: D, kv(), EditFlight, FlightChanges.
// From theme.js: actDialog(), preflightStatusOnly(), LMRA_LABEL, PREFLIGHT_SPECIAL_HELP.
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

  // Behind the inspection; indoor flights and simulations need no assessment
  function assessmentHtml() {
    const {preflight, preflight_special: special} = D.entry;
    if (preflight === 'not_needed') return '';
    const tip = `${LMRA_LABEL}: ${special || (preflight ? 'nothing special' : 'not recorded')}`;
    const text = special ? `LMRA: ${esc(special)}` : 'LMRA';
    const html = `<span title="${esc(tip)}"${preflight ? '' : WARN_STYLE}>${text}</span>`;
    return ' · ' + (preflight === 'confirmed' ? EditFlight.valueHtml('special', html) : html);
  }

  function rowHtml() {
    return kv('Pre-flight', EditFlight.valueHtml('preflight', inspectionHtml()) + assessmentHtml());
  }

  function confirm() {
    const text = `<p>Confirm that the pre-flight inspection of this flight was completed? It is saved with your name and
      the time; Edit flight takes it back.</p>
      <label class="field">${LMRA_LABEL}
        <textarea id="preflightSpecial" class="comment" maxlength="1000" rows="3"
          placeholder="Nothing special"></textarea>
        <span class="mute" style="font-size:12px">${esc(PREFLIGHT_SPECIAL_HELP)}</span></label>`;
    actDialog('Confirm the pre-flight inspection', text, 'Confirm', saveConfirmation);
  }

  async function saveConfirmation(errorBox) {
    const body = {completed: true, special: $('preflightSpecial').value.trim()};
    if (!await FlightChanges.sendForEach('preflight', body, errorBox, 'Could not confirm')) return;
    $('actDialog').close();
    await FlightChanges.reload();
  }

  return {confirm, rowHtml};
})();
