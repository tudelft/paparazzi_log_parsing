// Customize: tick and drag the cards; Save stores them for the account.
const cardNote = key => noLogbook() && FLIGHT_CARDS.includes(key) ? 'once your projects have flights' : CARD_NOTES[key];
$('customizeBtn').onclick = () => {
  const cards = data?.cards || DEFAULT_CARDS;
  $('customizeList').innerHTML = cards.order.map(key => `<li data-key="${key}"><button type="button" class="drag-handle" aria-label="Drag to reorder">↕</button>
    <label><input type="checkbox"${cards.off.includes(key) ? '' : ' checked'}> ${esc(CARD_LABELS[key])}</label>${cardNote(key) ? `<span class="end-val">${cardNote(key)}</span>` : ''}</li>`).join('');
  $('customizeError').textContent = '';
  $('customizeDialog').showModal();
};
(() => {
  const list = $('customizeList');
  let dragged = null;
  list.addEventListener('mousedown', e => { const item = e.target.closest('.drag-handle')?.closest('li'); if (item) item.draggable = true; });
  list.addEventListener('dragstart', e => { dragged = e.target.closest('li'); dragged.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  list.addEventListener('dragend', () => { if (dragged) { dragged.draggable = false; dragged.classList.remove('dragging'); } dragged = null; });
  list.addEventListener('dragover', e => {
    const item = e.target.closest('li');
    if (!dragged || !item || item === dragged) return;
    e.preventDefault();
    const r = item.getBoundingClientRect();
    list.insertBefore(dragged, e.clientY > r.top + r.height / 2 ? item.nextSibling : item);
  });
})();
async function saveCards(body) {
  try {
    const d = await api('/api/home/cards', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    data.cards = d.cards;
    $('customizeDialog').close();
    layout();
    paintQualifications(); paintDocuments();  // /api/documents is asked for only when one of these cards is on
  } catch (e) { $('customizeError').textContent = e.message; }
}
$('customizeForm').onsubmit = e => {
  e.preventDefault();
  const items = [...$('customizeList').children];
  saveCards({order: items.map(li => li.dataset.key), off: items.filter(li => !li.querySelector('input').checked).map(li => li.dataset.key)});
};
$('customizeDefault').onclick = () => saveCards({default: true});
