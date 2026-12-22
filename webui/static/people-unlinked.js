// The Unlinked crew names tab (administrators): names in the logs that belong to nobody yet. Tick them, then Link to
// person… or Add as external… in the selection bar.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage.
// From the theme: esc, actDialog, pickNewOperator, operatorLabel, NEW_OPERATOR_OPTION.
window.PeopleUnlinked = (() => {
  const state = PeopleState;
  const ticked = new Set();  // indexes in state.people.unlinked

  const tickedNames = () => [...ticked]
    .map(index => state.people.unlinked[index])
    .filter(Boolean)
    .map(entry => entry.name);
  const field = name => $('actBody').querySelector(`[name=${name}]`);

  // ---- The rows and their selection

  function rowHtml(entry, index) {
    const checked = ticked.has(index) ? 'checked' : '';
    return `<tr>
      <td class="chk"><input type="checkbox" aria-label="Select ${esc(entry.name)}"
        ${checked} onchange="PeopleUnlinked.tick(${index}, this.checked)"></td>
      <td>${esc(entry.name)}</td>
      <td>${entry.count}×</td></tr>`;
  }

  function paintBar() {
    $('unlinkedBar').hidden = !ticked.size;
    $('unlinkedSelCount').textContent = `${ticked.size} selected`;
  }

  function render() {
    const {unlinked} = state.people;
    for (const index of [...ticked]) {
      if (!unlinked[index]) ticked.delete(index);
    }
    $('unlinked').innerHTML = unlinked.map(rowHtml).join('')
      || '<tr><td colspan="3" class="mute">Everything is linked.</td></tr>';
    paintBar();
  }

  function tick(index, isTicked) {
    if (isTicked) ticked.add(index);
    else ticked.delete(index);
    paintBar();
  }

  function clear() {
    ticked.clear();
    PeoplePage.render();
  }

  // ---- The dialogs

  // One request per name; the first that fails stops it, and its error stays in the dialog
  async function sendEach(names, sendName) {
    let isDone = true;
    for (const name of names) {
      isDone = await sendName(name);
      if (!isDone) break;
    }
    if (isDone) ticked.clear();
    await PeoplePage.load();
    return isDone;
  }

  function personOption(user) {
    const external = user.is_external ? ' · External' : '';
    return `<option value="${user.id}">${esc(state.nameOf(user))} (${esc(user.username)})${external}</option>`;
  }

  function openLink() {
    const names = tickedNames();
    const people = [...state.people.users].sort((a, b) => state.nameOf(a).localeCompare(state.nameOf(b)));
    const become = names.length === 1 ? 'becomes an alias' : 'become aliases';
    const options = '<option value="">Choose a person</option>' + people.map(personOption).join('');
    const body = `<p style="margin:0">${names.map(esc).join(', ')} ${become} of:</p>
      <label class="field">Person<select name="user">${options}</select></label>`;
    actDialog('Link to person', body, 'Link', async errorBox => {
      const userId = Number(field('user').value);
      if (!userId) {
        errorBox.textContent = 'Choose a person.';
        return false;
      }
      return sendEach(names, name =>
        state.send('POST', '/api/admin/aliases', {user_id: userId, alias: name}, errorBox));
    });
  }

  // The operator an external person flies for: their flights default to it
  function operatorOptions() {
    const operators = (state.people.operators || [])
      .map(operator => `<option value="${operator.id}">${esc(operatorLabel(operator))}</option>`);
    return '<option value="">Our own operator</option>' + operators.join('') + NEW_OPERATOR_OPTION;
  }

  function openAddExternal() {
    const names = tickedNames();
    const body = `<p style="margin:0">${names.map(esc).join(', ')}: crew of another operator. Their flights are linked;
        they cannot sign in or join projects.</p>
      <label class="field">Flies for<select name="operator">${operatorOptions()}</select></label>`;
    actDialog('Add as external', body, 'Add as external', async errorBox => {
      const operatorId = Number(field('operator').value) || null;
      return sendEach(names, name =>
        state.send('POST', '/api/admin/people/external', {name, operator_id: operatorId}, errorBox));
    });
    const select = field('operator');
    select.onchange = () => pickNewOperator(select, state.people.operators, () => {
      select.innerHTML = operatorOptions();
    });
  }

  return {clear, openAddExternal, openLink, render, tick};
})();
