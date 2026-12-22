// Edit training: who can be chosen as the person who gave the briefing. Sent with Save.
// From training-state.js: TrainingState, $. From training-details.js: TrainingDetails. From the theme: esc.
window.TrainingBriefers = (() => {
  const state = TrainingState;
  let chosenIds = [];
  let known = [];  // the briefers as saved, with their names

  function nameOf(id) {
    const briefer = known.find(person => person.id === id);
    if (briefer) return briefer.name;
    return state.people.find(person => person.id === id)?.display_name ?? String(id);
  }

  function chipHtml(id) {
    const name = esc(nameOf(id));
    return `<span class="chip" title="${name}"><span>${name}</span>
      <button type="button" aria-label="Remove ${name}" onclick="TrainingBriefers.remove(${id})">×</button></span>`;
  }

  function paint() {
    const options = state.people
      .filter(person => !person.is_external && !chosenIds.includes(person.id))
      .map(person => `<option value="${person.id}">${esc(person.display_name)}</option>`);
    $('brieferChips').innerHTML = chosenIds.map(chipHtml).join('');
    $('brieferPick').innerHTML = `<option value="">Add a person…</option>${options.join('')}`;
  }

  // Only when the training asks who gave the briefing
  function showField() {
    $('briefersField').hidden = !$('detailsForm').elements.ask_briefed_by.checked;
  }

  function add() {
    const id = Number($('brieferPick').value);
    if (!id || chosenIds.includes(id)) return;
    chosenIds.push(id);
    paint();
  }

  function remove(id) {
    chosenIds = chosenIds.filter(chosenId => chosenId !== id);
    paint();
    TrainingDetails.setDirty(true);
  }

  async function fill(briefers = []) {
    known = briefers;
    chosenIds = briefers.map(briefer => briefer.id);
    paint();
    showField();
    if (state.people.length) return;
    await state.loadPeople();
    paint();
  }

  const ids = () => chosenIds;

  return {add, fill, ids, remove, showField};
})();
