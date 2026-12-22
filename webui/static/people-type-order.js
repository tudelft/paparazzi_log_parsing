// Dragging the qualification types into another order. A type moves within its own group (dropped among the types of
// another group it would not stay: the saved order is shown grouped again), a whole group by the handle on its heading.
// From people-state.js: PeopleState, $. From people-types.js: PeopleTypes. From people-page.js: PeoplePage.
window.PeopleTypeOrder = (() => {
  const state = PeopleState;
  let dragged = null;

  const isGroup = item => item.matches('[data-type-group]');

  // The bulk save keeps every other field and the descriptions
  async function save() {
    const types = [...document.querySelectorAll('#typeList [data-type-row]')]
      .map(row => state.types.find(type => type.id === Number(row.dataset.id)))
      .map(type => ({id: type.id, name: type.name, ...PeopleTypes.switchValues(name => !!type[name])}));
    try {
      await state.request('/api/admin/qualification-types', state.jsonRequest('PUT', {types}));
      $('typeStatus').textContent = 'Order saved';
      state.showError('order', '');
      await PeoplePage.load();
    } catch (error) {
      state.showError('order', error.message);
    }
  }

  function startDrag(event) {
    event.stopPropagation();  // a type's drag is not also its group's
    dragged = event.currentTarget;
    dragged.classList.add('dragging');
    event.dataTransfer.setData('text/plain', dragged.dataset.id || '');
    event.dataTransfer.effectAllowed = 'move';
  }

  function endDrag(event) {
    const item = event.currentTarget;
    event.stopPropagation();
    item.draggable = false;
    item.classList.remove('dragging');
    dragged = null;
    save();
  }

  function canMoveTo(item) {
    if (!dragged || dragged === item) return false;
    return dragged.parentElement === item.parentElement && isGroup(dragged) === isGroup(item);
  }

  function dragOver(event) {
    const item = event.currentTarget;
    event.preventDefault();
    if (!canMoveTo(item)) return;
    event.stopPropagation();
    const box = item.getBoundingClientRect();
    const isUpperHalf = event.clientY < box.top + box.height / 2;
    item.parentElement.insertBefore(dragged, isUpperHalf ? item : item.nextSibling);
  }

  // To call after each drawing of the list
  function bind() {
    dragged = null;
    for (const item of $('typeList').querySelectorAll('[data-type-row], [data-type-group]')) {
      const handle = item.querySelector(isGroup(item) ? '.type-group-head .drag-handle' : '.drag-handle');
      if (!handle) continue;
      // Only the handle starts a drag, so the text can still be selected
      handle.addEventListener('mousedown', () => {
        item.draggable = true;
      });
      item.addEventListener('dragstart', startDrag);
      item.addEventListener('dragend', endDrag);
      item.addEventListener('dragover', dragOver);
    }
  }

  return {bind};
})();
