// How an operator is shown everywhere, where a logbook entry's operator comes from (operators.py), and the
// "New operator…" choice of the operator selects.

window.operatorLabel = operator => operator.name + (operator.registration ? ` (${operator.registration})` : '');

window.OPERATOR_SOURCE = {
  flight: 'set on this flight',
  booking: 'from the planned slot',
  pic: 'the operator the PIC flies for',
  project: 'from the project',
  place: 'from the takeoff place',
  default: 'own operator (default)',
};

window.NEW_OPERATOR_OPTION = '<option value="__new__">New operator…</option>';

// Anyone who flies can add the operator of a new partner; resolves to the new operator, or null when cancelled.
window.newOperatorDialog = (() => {
  const FORM = `<form><div class="dialog-header"><h2>New operator</h2></div>
      <p class="mute">The organisation whose operator registration the flights were flown under, for example a
        partner.</p>
      <label class="field">Name<input name="name" required maxlength="80"></label>
      <label class="field">Registration number<input name="registration" maxlength="40"
        placeholder="as on their registration"></label>
      <label class="field">Country<input name="country" maxlength="40"></label>
      <label class="field">Note<input name="note" maxlength="400" placeholder="e.g. authorisation flown under"></label>
      <p class="dialog-error" role="alert"></p>
      <div class="row"><button type="submit">Add operator</button>
        <button type="button" class="sec">Cancel</button></div>
    </form>`;

  // The new operator; null with the error shown in the form when the server refuses it
  async function add(form) {
    const values = Object.fromEntries(new FormData(form));
    const response = await fetch('/api/operators', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(values),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return {...values, id: data.id, own: 0};
    const message = data.error || `Could not add the operator (${response.status}).`;
    form.querySelector('.dialog-error').textContent = message;
    return null;
  }

  return () => new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'entry-dialog';
    dialog.innerHTML = FORM;
    dialog.querySelector('button.sec').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(null);  // without effect after an operator was added
    });
    dialog.querySelector('form').onsubmit = async event => {
      event.preventDefault();
      const operator = await add(event.target);
      if (!operator) return;
      resolve(operator);
      dialog.close();
    };
    document.body.append(dialog);
    dialog.showModal();
  });
})();

// For an operator select whose last choice is "New operator…": when that was chosen, add one and select it. refill()
// fills the select again from `operators`; fallback: the value after Cancel.
window.pickNewOperator = async function (select, operators, refill, fallback = '') {
  if (select.value !== '__new__') return;
  const operator = await newOperatorDialog();
  if (!operator) {
    select.value = fallback;
    return;
  }
  operators.push(operator);
  refill();
  select.value = String(operator.id);
};
