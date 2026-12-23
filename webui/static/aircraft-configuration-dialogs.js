// The dialogs of the named configurations of an aircraft (aircraft-named-configurations.js): add and edit one, and set
// one on several flights.
// From edit-*.js: EditFrame, EditServer. From detail-format.js: DetailFormat.
// From aircraft-part-value.js: PartValue. From theme.js: esc(), Times.
window.ConfigurationDialogs = (() => {
  const field = (name, label, control, isWide) => EditFrame.fieldHtml(name, label, control, isWide);
  const fieldValue = name => EditFrame.control(name)?.value.trim() || '';
  const fullName = ({name, description}) => description ? `${name}: ${description}` : name;

  // ---- Lines of a part, its amount, value and arrangement, with always an empty one to go on

  const PLACEHOLDERS = [['Battery', '6S', '2'], ['Mass', '18.2 kg', ''], ['CG', '412 mm', '']];

  function lineHtml({part = '', value = '', amount = '', arrangement = ''} = {}, index = PLACEHOLDERS.length) {
    const [partHint = 'Part', valueHint = 'Value', amountHint = 'Amount'] = PLACEHOLDERS[index] || [];
    return `<div class="part-line ${PartValue.arrangementClass({amount, arrangement})}">
      <input data-part list="partNames" maxlength="60" autocomplete="off" aria-label="Part"
        value="${esc(part)}" placeholder="${partHint}">
      ${PartValue.amountInputHtml(`data-amount aria-label="Amount" placeholder="${amountHint}"`, amount)}
      <input data-value maxlength="200" aria-label="Value" value="${esc(value)}" placeholder="${valueHint}">
      ${PartValue.arrangementInputHtml(
        'data-arrangement aria-label="Arrangement" placeholder="Arrangement"', arrangement)}</div>`;
  }

  // partNames: to choose from; a click on an empty line shows them
  function linesHtml(label, parts, partNames, hasHints) {
    const hints = PLACEHOLDERS.map((_, index) => lineHtml({}, index)).join('');
    const empty = hasHints && !parts.length ? hints : lineHtml();
    return `<div class="field wide"><span>${label}</span>
      <div id="partLines">${parts.map(line => lineHtml(line)).join('')}${empty}</div>
      <datalist id="partNames">${partNames.map(name => `<option value="${esc(name)}">`).join('')}</datalist></div>`;
  }

  const readLine = line => ({
    part: line.querySelector('[data-part]').value.trim(),
    value: line.querySelector('[data-value]').value.trim(),
    amount: PartValue.readAmount(line.querySelector('[data-amount]')),
    arrangement: line.querySelector('[data-arrangement]').value.trim(),
  });

  function readLines() {
    const lines = [...document.querySelectorAll('#partLines .part-line')].map(readLine);
    return lines.filter(({part, value}) => part || value);
  }

  function attachLines() {
    const lines = document.getElementById('partLines');
    lines.oninput = event => {
      const line = event.target.closest('.part-line');
      PartValue.showArrangement(line, readLine(line));
      const isFull = [...lines.lastElementChild.querySelectorAll('input')].some(input => input.value);
      if (isFull) lines.insertAdjacentHTML('beforeend', lineHtml());
    };
  }

  // ---- The flights to choose, by day

  const NOT_SET = '<span class="mute">Not set</span>';

  const SOURCES = {hand: ' <span class="mute">(by hand)</span>', checklist: ' <span class="mute">(checklist)</span>'};

  function currentHtml({configuration_id: id, parts, source, unknown}, names) {
    let name = NOT_SET;
    if (id) name = esc(names.get(id)) + (parts.length ? ' *' : '');
    if (unknown) name = `Unknown: ${esc(unknown.split(':')[0])}`;
    return name + (SOURCES[source] || '');
  }

  const flightHtml = (flight, names) => {
    const start = flight.takeoff_utc ? Times.time(flight.takeoff_utc) : 'No time';
    const title = flight.parts.map(line => `${line.part}: ${PartValue.text(line)}`).join('\n');
    return `<label class="check-field"${flight.can_edit ? '' : ' title="You may not change this flight"'}>
      <input type="checkbox" name="flight" value="${flight.flight_id}"${flight.can_edit ? '' : ' disabled'}>
      <span>${esc(start)}</span><span class="mute">${esc(DetailFormat.duration(flight.duration_s) || '')}</span>
      <span class="flight-goal">${esc(flight.goal || '')}</span>
      <span title="${esc(title)}">${currentHtml(flight, names)}</span></label>`;
  };

  function flightsHtml(flights, configurations) {
    if (!flights.length) return '<p class="mute">No logged flights yet.</p>';
    const names = new Map(configurations.map(({id, name}) => [id, name]));
    const days = new Map();
    for (const flight of flights) {
      const day = flight.takeoff_utc ? Times.date(flight.takeoff_utc) : 'No date';
      days.set(day, [...days.get(day) || [], flight]);
    }
    const dayHtml = ([day, dayFlights]) => `<fieldset><label class="check-field">
      <input type="checkbox" data-day> <b>${esc(day)}</b></label>
      ${dayFlights.reverse().map(flight => flightHtml(flight, names)).join('')}</fieldset>`;
    return [...days].map(dayHtml).join('');
  }

  const chosenFlights = () => [...document.querySelectorAll('#setFlights [name=flight]:checked')]
    .map(input => Number(input.value));

  function onFlight(event) {
    const day = event.target.closest('fieldset');
    const boxes = [...day.querySelectorAll('[name=flight]:not(:disabled)')];
    const all = day.querySelector('[data-day]');
    if (event.target === all) {
      for (const box of boxes) box.checked = all.checked;
    }
    const count = boxes.filter(box => box.checked).length;
    all.checked = count > 0 && count === boxes.length;
    all.indeterminate = count > 0 && count < boxes.length;
    const total = chosenFlights().length;
    document.getElementById('setCount').textContent = total ? `${total} chosen` : '';
  }

  // As the server takes it: a number, null (none) or 'checklist'
  function chosenConfiguration() {
    const value = fieldValue('configuration');
    return value === 'checklist' ? value : Number(value) || null;
  }

  // ---- The dialogs, for the configurations as they are now

  function of(page, configurations, partNames) {
    async function save(method, url, body, errorElement) {
      const isSaved = await EditServer.send(method, url, body, errorElement);
      if (isSaved) page.changed();
      return isSaved ? 0 : 1;
    }

    function askDelete(row) {
      EditFrame.act('Delete configuration', `<p style="margin:0">Delete <b>${esc(fullName(row))}</b>?</p>`, 'Delete',
        async errorElement => !await save('DELETE', `/api/drone-configurations/${row.id}`, null, errorElement), true);
    }

    // row: the one to edit, or a copy to start a new one from
    function openEdit(row = {}) {
      const {id, name = '', description = '', parts = []} = row;
      EditFrame.open({
        title: id ? `Edit configuration ${name}` : 'Add configuration',
        what: id ? 'Also changes it for the flights that have it. The checklist finds it by its name.'
          : 'List only what differs between your configurations; the other parts stay in Hardware.',
        focus: 'name',
        fields: `<div class="edit-grid">
          ${field('name', 'Name', `<input name="name" required maxlength="40" autocomplete="off" value="${esc(name)}"
            placeholder="B">`)}
          ${field('description', 'Description', `<input name="description" maxlength="200"
            value="${esc(description)}" placeholder="Four batteries">`)}
          ${linesHtml('What it has', parts, partNames, true)}</div>`,
        attach: attachLines,
        remove: id && (() => askDelete(row)),
        actions: id ? [['Copy to a new one…', () => openEdit({description, parts})]] : [],
        save: errorAt => save(id ? 'PUT' : 'POST',
          id ? `/api/drone-configurations/${id}` : `/api/drones/${page.id}/configurations`,
          {name: fieldValue('name'), description: fieldValue('description'), parts: readLines()}, errorAt('form')),
      });
    }

    async function openSet() {
      let flights;
      try {
        ({flights} = await EditServer.read(`/api/drones/${page.id}/flight-configurations`));
      } catch (error) {
        EditFrame.addToPage();
        EditFrame.tell('Set on flights', error.message);
        return;
      }
      const options = configurations.map(row => `<option value="${row.id}">${esc(fullName(row))}</option>`).join('');
      EditFrame.open({
        title: 'Set on flights',
        fields: `<div class="edit-grid">
          ${field('configuration', 'Configuration', `<select name="configuration">${options}
            <option value="">Not set</option>
            <option value="checklist">Automatic (from the checklist)</option></select>`, true)}
          <div class="field wide"><span>Flights <span class="mute" id="setCount"></span></span>
            <div id="setFlights">${flightsHtml(flights, configurations)}</div></div>
          ${linesHtml('Different on these flights only (optional)', [], partNames, false)}</div>`,
        focus: 'configuration',
        attach() {
          attachLines();
          document.getElementById('setFlights').onchange = onFlight;
        },
        save: errorAt => save('PUT', `/api/drones/${page.id}/flight-configurations`, {
          flight_ids: chosenFlights(),
          configuration_id: chosenConfiguration(),
          parts: readLines(),
        }, errorAt('form')),
      });
    }

    return {openEdit, openSet};
  }

  return {fullName, of};
})();
