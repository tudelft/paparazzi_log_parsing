// The Customize Home dialog: tick the cards and drag them into order; saved for the account.
// From home-state.js: HomeState, $. From home-cards.js: HomeCards. From home-lists.js: HomeLists. From the theme: esc.
(() => {
  const state = HomeState;
  const list = $('customizeList');

  function cardHtml(key, isTicked) {
    const note = HomeCards.noteOf(key);
    return `<li data-key="${key}">
      <button type="button" class="drag-handle" aria-label="Drag to reorder">↕</button>
      <label><input type="checkbox"${isTicked ? ' checked' : ''}> ${esc(HomeCards.labelOf(key))}</label>
      ${note ? `<span class="end-val">${note}</span>` : ''}</li>`;
  }

  $('customizeBtn').onclick = () => {
    const {order} = HomeCards.choice();
    list.innerHTML = order.map(key => cardHtml(key, HomeCards.isOn(key))).join('');
    $('customizeError').textContent = '';
    $('customizeDialog').showModal();
  };

  // ---- Dragging, by the handle only

  let dragged = null;  // the <li>

  list.addEventListener('mousedown', ({target}) => {
    const item = target.closest('.drag-handle')?.closest('li');
    if (item) item.draggable = true;
  });

  list.addEventListener('dragstart', event => {
    dragged = event.target.closest('li');
    dragged.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
  });

  list.addEventListener('dragover', event => {
    const item = event.target.closest('li');
    if (!dragged || !item || item === dragged) return;
    event.preventDefault();
    const {top, height} = item.getBoundingClientRect();
    const isLowerHalf = event.clientY > top + height / 2;
    list.insertBefore(dragged, isLowerHalf ? item.nextSibling : item);
  });

  list.addEventListener('dragend', () => {
    if (dragged) {
      dragged.draggable = false;
      dragged.classList.remove('dragging');
    }
    dragged = null;
  });

  // ---- Saving

  async function save(choice) {
    try {
      const answer = await state.sendJson('PUT', '/api/home/cards', choice);
      state.data.cards = answer.cards;
      $('customizeDialog').close();
      HomeCards.layout();
      // Their data is asked for only once the card is on
      HomeLists.paintQualifications();
      HomeLists.paintDocuments();
    } catch (error) {
      $('customizeError').textContent = error.message;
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
