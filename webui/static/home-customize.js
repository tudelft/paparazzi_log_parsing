// The Customize Home dialog: tick the cards and put them in order; saved for the account.
// From home-state.js: HomeState, $. From home-cards.js: HomeCards. From home-lists.js: HomeLists.
// From training-drag.js: TrainingDrag. From the theme: esc.
(() => {
  const state = HomeState;
  const list = $('customizeList');

  function cardHtml(key, isTicked) {
    const note = HomeCards.noteOf(key);
    const label = esc(HomeCards.labelOf(key));
    return `<li data-key="${key}">
      <button type="button" class="drag-handle" aria-label="Move ${label}: drag, or use the arrow keys"
        title="Drag, or use ↑ and ↓">↕</button>
      <label><input type="checkbox"${isTicked ? ' checked' : ''}> ${label}</label>
      ${note ? `<span class="end-val">${note}</span>` : ''}</li>`;
  }

  $('customizeBtn').onclick = () => {
    const {order} = HomeCards.choice();
    list.innerHTML = order.map(key => cardHtml(key, HomeCards.isOn(key))).join('');
    $('customizeError').textContent = '';
    $('customizeDialog').showModal();
  };

  // ---- The order: dragged by the handle, or moved with ↑ and ↓ when that has the focus

  const move = (item, next) => list.insertBefore(item, next);

  TrainingDrag.bindPointer(list, {itemSelector: 'li', handleSelector: '.drag-handle', move});

  list.addEventListener('keydown', event => {
    const handle = event.target.closest('.drag-handle');
    if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const item = handle.closest('li');
    const {previousElementSibling: before, nextElementSibling: after} = item;
    if (event.key === 'ArrowUp' && before) move(item, before);
    if (event.key === 'ArrowDown' && after) move(item, after.nextElementSibling);
    handle.focus();
  });

  // ---- Saving

  const saveButtons = [$('customizeForm').querySelector('[type=submit]'), $('customizeDefault')];

  // A second click or Enter meanwhile does nothing
  function setSaving(isSaving) {
    for (const button of saveButtons) button.disabled = isSaving;
  }

  async function save(choice) {
    setSaving(true);
    try {
      const {cards: {order, off}} = await state.saveCards(choice);
      state.data.cards = {...state.data.cards, order, off};  // Only mine: see saveOption
      $('customizeDialog').close();
      HomeCards.layout();
      // Their data is asked for only once the card is on
      HomeLists.paintQualifications();
      HomeLists.paintTraining();
      HomeLists.paintDocuments();
    } catch (error) {
      $('customizeError').textContent = `Could not save: ${error.message}`;
    } finally {
      setSaving(false);
    }
  }

  $('customizeForm').onsubmit = event => {
    event.preventDefault();
    const items = [...list.children];
    const isTicked = item => item.querySelector('input').checked;
    const keyOf = item => item.dataset.key;
    save({
      order: items.map(keyOf),
      off: items.filter(item => !isTicked(item)).map(keyOf),
    });
  };

  $('customizeDefault').onclick = () => save({default: true});
})();
