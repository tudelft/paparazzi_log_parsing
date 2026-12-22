// The dialog to add or edit a bookable item on the Agenda page, for administrators: its qualification, approvers and
// options, and for Outdoor operations the qualifications that may plan.
// From agenda-state.js: AgendaState, $. From agenda-page.js: AgendaPage. From the theme: typeOptions.
window.AgendaItem = (() => {
  const {state, isOperations, item, jsonRequest} = AgendaState;
  // As ITEM_COLOURS in core/db.py
  const COLOURS = ['#4493f8', '#2da44e', '#e5534b', '#f0883e', '#a371f7', '#db61a2', '#1f9eb3', '#c69026', '#768390'];
  const OPTION_COLOUR = '#2da44e';
  const MOST_APPROVERS_SHOWN = 40;
  const form = $('itemForm');
  let editingId = null;  // null: a new item
  let approverIds = new Set();

  const isEditingOperations = () => !!editingId && isOperations(item(editingId));

  // ---- Opening

  const newItem = () =>
    ({active: true, sort_order: state.data.things.length, flags: [], qualification_for: 'booking'});

  // A new item starts with a colour no other item has.
  function freeColour() {
    const isUsed = colour => state.data.things.some(thing => (thing.colour || '').toLowerCase() === colour);
    return COLOURS.find(colour => !isUsed(colour)) || COLOURS[0];
  }

  const typeOptionsHtml = chosenId => window.typeOptions(state.data.types || [], type =>
    `<option value="${type.id}"${type.id === chosenId ? ' selected' : ''}>${esc(type.name)}</option>`);

  function open(id) {
    const thing = id ? item(id) : newItem();
    editingId = id || null;
    $('itemTitle').textContent = id ? 'Edit bookable item' : 'New bookable item';
    form.name.value = thing.name || '';
    form.description.value = thing.description || '';
    form.type_id.innerHTML = '<option value="">None</option>' + typeOptionsHtml(thing.type_id);
    form.qualification_for.value = thing.qualification_for;
    form.colour.value = thing.colour || freeColour();
    form.active.checked = thing.active;
    form.needs_approval.checked = !!thing.needs_approval;
    form.exclusive.value = thing.exclusive ? '1' : '0';
    form.ops_visibility.value = thing.qualification_for === 'viewing' ? 'viewing' : 'booking';
    approverIds = new Set(thing.approver_ids || []);
    $('approverSearch').value = '';
    paintApprovers();
    $('flagRows').innerHTML = '';
    thing.flags.forEach(flag => addFlag(flag));
    $('ruleRows').innerHTML = '';
    (thing.rules || []).forEach(rule => addRule(rule));
    $('itemError').textContent = '';
    syncFields();
    $('itemDialog').showModal();
  }

  // Which fields apply
  function syncFields() {
    const isForOperations = isEditingOperations();
    $('modeField').hidden = !form.type_id.value;
    $('ruleField').hidden = !isForOperations;
    for (const id of ['typeRow', 'needsField', 'flagSection']) $(id).hidden = isForOperations;
    $('approverField').hidden = !isForOperations && !form.needs_approval.checked;
  }

  // ---- Outdoor operations: the qualifications that may plan, each booking directly or needing approval

  function addRule(rule = {}) {
    const row = document.createElement('div');
    row.className = 'op-rule';
    row.innerHTML = `
      <select aria-label="Qualification">${typeOptionsHtml(rule.type_id)}</select>
      <select aria-label="Approval">
        <option value="0">Books directly</option>
        <option value="1"${rule.needs_approval ? ' selected' : ''}>Needs approval</option>
      </select>
      <button type="button" class="sec" aria-label="Remove" onclick="this.parentElement.remove()">✕</button>`;
    $('ruleRows').append(row);
  }

  function ruleValues(row) {
    const [type, approval] = row.querySelectorAll('select');
    return {type_id: Number(type.value), needs_approval: approval.value === '1'};
  }

  // ---- Approvers: the ticked people, and others by the search (administrators always approve; not listed)

  const approverHtml = person => `<label class="flag-chip">
    <input type="checkbox" value="${person.id}"${approverIds.has(person.id) ? ' checked' : ''}
      onchange="AgendaItem.setApprover(${person.id}, this.checked)">${esc(person.name)}</label>`;

  function paintApprovers() {
    const search = $('approverSearch').value.trim().toLowerCase();
    const isShown = person => approverIds.has(person.id) || (search && person.name.toLowerCase().includes(search));
    const people = (state.data.people || []).filter(isShown).slice(0, MOST_APPROVERS_SHOWN);
    const none = search ? 'Nobody found.' : 'None: only administrators approve. Search to add someone.';
    $('approverPicks').innerHTML = people.map(approverHtml).join('')
      || `<span class="mute" style="font-size:12px">${none}</span>`;
  }

  function setApprover(id, isApprover) {
    if (isApprover) approverIds.add(id);
    else approverIds.delete(id);
  }

  // ---- Options of a booking

  function addFlag(flag = {}) {
    const row = document.createElement('div');
    row.className = 'flag-row';
    if (flag.id) row.dataset.id = flag.id;
    row.innerHTML = `
      <input type="text" maxlength="40" placeholder="Option, e.g. No others or Demo" value="${esc(flag.label || '')}"
        aria-label="Option label">
      <label class="check" title="Colour of bookings with this option">
        <input type="checkbox" class="use"${flag.colour ? ' checked' : ''}> Colour</label>
      <input type="color" value="${esc(flag.colour || OPTION_COLOUR)}"
        aria-label="Option colour"${flag.colour ? '' : ' disabled'}>
      <label class="check"
        title="A booking with this option never overlaps another booking; without it the option is only a label">
        <input type="checkbox" class="blocks"${flag.blocks_overlap ? ' checked' : ''}> Blocks overlaps</label>
      <button type="button" class="sec" onclick="this.parentElement.remove()">Remove</button>`;
    row.querySelector('.use').onchange = event => {
      row.querySelector('input[type=color]').disabled = !event.target.checked;
    };
    $('flagRows').append(row);
  }

  const flagValues = row => ({
    id: row.dataset.id ? Number(row.dataset.id) : null,
    label: row.querySelector('input[type=text]').value,
    colour: row.querySelector('.use').checked ? row.querySelector('input[type=color]').value : null,
    blocks_overlap: row.querySelector('.blocks').checked,
  });

  // ---- Saving and deleting

  function values() {
    const isForOperations = isEditingOperations();
    const needsApproval = form.needs_approval.checked;
    const body = {
      name: form.name.value,
      description: form.description.value,
      type_id: form.type_id.value ? Number(form.type_id.value) : null,
      qualification_for: isForOperations ? form.ops_visibility.value : form.qualification_for.value,
      colour: form.colour.value,
      active: form.active.checked,
      sort_order: editingId ? item(editingId).sort_order : state.data.things.length,
      needs_approval: needsApproval,
      approver_ids: isForOperations || needsApproval ? [...approverIds] : [],
      exclusive: form.exclusive.value === '1',
      flags: isForOperations ? [] : [...$('flagRows').children].map(flagValues),
    };
    if (isForOperations) body.rules = [...$('ruleRows').children].map(ruleValues);
    return body;
  }

  function openTab(key) {
    state.tab = key;
    window.viewState.save();
    AgendaPage.load();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const url = '/api/admin/booking-things' + (editingId ? '/' + editingId : '');
    try {
      const saved = await api(url, jsonRequest(editingId ? 'PUT' : 'POST', values()));
      $('itemDialog').close();
      openTab(editingId ? state.tab : String(saved.id));
    } catch (error) {
      $('itemError').textContent = error.message;
    }
  };

  function remove(id) {
    const body = `<p style="margin:0">Delete <b>${esc(item(id).name)}</b>? To only stop new bookings, untick
      <em>Open for bookings</em> in Edit item instead.</p>`;
    actDialog('Delete bookable item', body, 'Delete', async errorElement => {
      try {
        await api('/api/admin/booking-things/' + id, {method: 'DELETE'});
      } catch (error) {
        errorElement.textContent = error.message;
        return false;
      }
      openTab('all');
      return true;
    });
  }

  return {open, remove, syncFields, addRule, addFlag, paintApprovers, setApprover};
})();
