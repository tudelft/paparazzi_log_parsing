// The dialogs of the hardware of an aircraft (aircraft-configuration.js): change, correct, rename and delete a part. A
// part is fitted on a day, or at a time: that of a flight, or one typed in.
// From edit-*.js: EditFrame, EditServer. From aircraft-part-value.js: PartValue. From theme.js: esc(), Times.
window.PartDialogs = (() => {
  const momentText = (moment, empty) => moment ? Times.dateTime(moment) : empty;
  const periodText = row => `${momentText(row.since, 'start')} – ${momentText(row.until, 'now')}`;
  const valueHtml = row => row.value ? esc(PartValue.text(row)) : '<span class="mute">Removed</span>';

  const field = (name, label, control, isWide) => EditFrame.fieldHtml(name, label, control, isWide);
  const fieldValue = name => EditFrame.control(name)?.value.trim() || '';

  const valueFieldsHtml = ({value = '', amount = 1, arrangement = ''}) => `
    <div class="wide amount-line ${PartValue.arrangementClass({amount, arrangement})}">
    ${field('amount', 'Amount', PartValue.amountInputHtml('name="amount"', amount))}
    ${field('value', 'Fitted', `<input name="value" maxlength="200" value="${esc(value)}">`)}
    ${field('arrangement', 'Arrangement', PartValue.arrangementInputHtml('name="arrangement"', arrangement))}</div>`;

  // As the server takes it
  const readFitted = () => ({
    value: fieldValue('value'),
    amount: PartValue.readAmount(EditFrame.control('amount')),
    arrangement: fieldValue('arrangement'),
  });

  const fittedFields = () => document.querySelector('#edFields .amount-line');
  const showArrangement = () => PartValue.showArrangement(fittedFields(), readFitted());

  function attachFitted() {
    fittedFields().oninput = showArrangement;
  }

  // Of a part that stays the same, or whose replacement is as many and arranged the same
  function fillAmount(current) {
    EditFrame.control('amount').value = current?.amount || 1;
    EditFrame.control('arrangement').value = current?.arrangement || '';
    showArrangement();
  }

  // ---- When it was fitted

  const hasTime = moment => String(moment || '').includes('T');

  const momentFieldsHtml = (label, moment) => `
    ${field('fitted_on', label, `<input type="date" name="fitted_on" value="${esc(Times.date(moment))}">`)}
    ${field('fitted_at', `Time (${Times.label()}, optional)`, `<input type="time" name="fitted_at"
      value="${hasTime(moment) ? esc(Times.time(moment)) : ''}">`)}
    ${field('flight', 'Or from a flight on that day', '<select name="flight"></select>')}`;

  // The day, or with a time that moment in UTC; the fields are in the time zone of the page
  function readMoment() {
    const day = fieldValue('fitted_on');
    const time = fieldValue('fitted_at');
    if (!time) return day;
    if (!day) return `T${time}`;  // refused by the server: without a date it would count from the start
    const moment = new Date(`${day}T${time}${Times.utc() ? 'Z' : ''}`);
    return isNaN(moment) ? day : moment.toISOString().replace(/\.\d+Z$/, 'Z');
  }

  // The flights of the chosen day, first to last; the value of each is its takeoff time
  function showFlights(flights) {
    const day = fieldValue('fitted_on');
    const time = fieldValue('fitted_at');
    const takeoffs = flights.map(flight => flight.takeoff_utc)
      .filter(takeoff => hasTime(takeoff) && Times.date(takeoff) === day).sort();
    const options = takeoffs.map((takeoff, index) => {
      const start = Times.time(takeoff);
      return `<option value="${start}"${start === time ? ' selected' : ''}>Flight ${index + 1}, ${start}</option>`;
    });
    const none = takeoffs.length ? 'Choose a flight' : 'No flights on this day';
    EditFrame.control('flight').innerHTML = `<option value="">${none}</option>${options.join('')}`;
  }

  function onMoment(event, flights) {
    const {name, value} = event.target;
    if (name === 'flight') EditFrame.control('fitted_at').value = value;
    if (['fitted_on', 'fitted_at'].includes(name)) showFlights(flights);
  }

  // ---- The dialogs, for the hardware as it is now

  function of(page, hardware) {
    const flights = page.flights() || [];

    async function save(method, url, body, errorElement) {
      const isSaved = await EditServer.send(method, url, body, errorElement);
      if (isSaved) page.changed();
      return isSaved ? 0 : 1;
    }

    function currentOf(name) {
      const item = hardware.find(({part}) => part.toLowerCase() === name.toLowerCase());
      return item?.history[0];
    }

    // Another amount or arrangement of what is fitted now: an empty value would remove it
    function keepValue() {
      const current = currentOf(fieldValue('part'));
      const isReplacing = Boolean(current) && readMoment() >= (current.since || '0');
      if (isReplacing && !fieldValue('value')) EditFrame.control('value').value = current.value;
    }

    // Replacing what is fitted now belongs in the technical log; entering what is or was on the aircraft does not
    function onPart(event) {
      onMoment(event, flights);
      if (event.target.name === 'note' && event.target.value) EditFrame.control('log').checked = true;
      if (['amount', 'arrangement'].includes(event.target.name)) keepValue();
      if (!['part', 'fitted_on', 'fitted_at', 'flight'].includes(event.target.name)) return;
      const current = currentOf(fieldValue('part'));
      if (event.target.name === 'part') fillAmount(current);
      const isReplacing = Boolean(current) && readMoment() >= (current.since || '0');
      EditFrame.control('log').checked = isReplacing;
      EditFrame.control('value').placeholder = isReplacing
        ? `Now ${PartValue.text(current) || 'removed'}; empty: removed`
        : '';
    }

    function titleOf(earlierPart) {
      if (earlierPart) return 'Add earlier part';
      return hardware.length ? 'Change part' : 'Add part';
    }

    // earlierPart: the part to add an earlier value to; without it a change of today
    function openChange(earlierPart = '') {
      const names = hardware.map(({part}) => `<option value="${esc(part)}">`).join('');
      EditFrame.open({
        title: titleOf(earlierPart),
        what: earlierPart ? 'It counts until the next line in the history; flights from then show it.' : '',
        focus: earlierPart ? 'value' : 'part',
        fields: `<div class="edit-grid">
          ${field('part', 'Part', `<input name="part" list="partNames" required maxlength="60" autocomplete="off"
            value="${esc(earlierPart)}" placeholder="Motors, battery, camera…">
            <datalist id="partNames">${names}</datalist>`)}
          ${momentFieldsHtml('Fitted on (empty: from the start)', earlierPart ? '' : Times.today())}
          ${valueFieldsHtml({...currentOf(earlierPart), value: ''})}
          ${field('note', 'Note for the technical log', '<input name="note" maxlength="1000">', true)}
          <label class="check-field wide"><input type="checkbox" name="log"> Add to the technical log</label></div>`,
        attach() {
          showFlights(flights);
          attachFitted();
          document.getElementById('edFields').onchange = onPart;
        },
        save: errorAt => save('POST', `/api/drones/${page.id}/parts`, {
          part: fieldValue('part'),
          ...readFitted(),
          fitted_on: readMoment(),
          note: fieldValue('note'),
          log: EditFrame.control('log').checked,
        }, errorAt('form')),
      });
    }

    function askDelete(part, row) {
      const text = `<p style="margin:0">Take back <b>${esc(part)}: ${valueHtml(row)}</b> (${esc(periodText(row))})? Its
        entry in the technical log stays.</p>`;
      EditFrame.act('Delete line', text, 'Delete',
        async errorElement => !await save('DELETE', `/api/drone-parts/${row.id}`, null, errorElement), true);
    }

    function openCorrection(id) {
      const item = hardware.find(({history}) => history.some(row => row.id === id));
      const row = item.history.find(candidate => candidate.id === id);
      EditFrame.open({
        title: `Edit ${item.part}`,
        what: 'Corrects this line; use Change part when something else was fitted.',
        fields: `<div class="edit-grid">
          ${momentFieldsHtml('Fitted on (empty: from the start)', row.since)}
          ${valueFieldsHtml(row)}</div>`,
        focus: 'value',
        attach() {
          showFlights(flights);
          attachFitted();
          document.getElementById('edFields').onchange = event => onMoment(event, flights);
        },
        remove: () => askDelete(item.part, row),
        save: errorAt => save('PUT', `/api/drone-parts/${id}`, {
          ...readFitted(),
          fitted_on: readMoment(),
        }, errorAt('form')),
      });
    }

    // renamed(name): called before the page reads the parts again
    function openRename(part, renamed) {
      EditFrame.open({
        title: 'Rename part',
        what: 'The new name counts for the whole history of this part.',
        fields: `<div class="edit-grid">
          ${field('name', 'Name', `<input name="name" required maxlength="60" value="${esc(part)}">`, true)}</div>`,
        focus: 'name',
        async save(errorAt) {
          const name = fieldValue('name');
          const isSaved = await EditServer.send('PUT', `/api/drones/${page.id}/parts`, {part, name}, errorAt('form'));
          if (!isSaved) return 1;
          renamed(name);
          page.changed();
          return 0;
        },
      });
    }

    return {openChange, openCorrection, openRename};
  }

  return {of, periodText, valueHtml};
})();
