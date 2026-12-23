// The list of trainings: one card per training, with a search; administrators drag the cards into the order everyone
// sees. From training-state.js: TrainingState, $. From training-drag.js: TrainingDrag.
// From training-page.js: TrainingPage. From the theme: api, esc, Times.
window.TrainingList = (() => {
  const state = TrainingState;

  // ---- The cards

  function statusText(training) {
    const attempts = state.counted(training.attempts, 'attempt');
    if (training.passed_at) return `✓ Passed ${Times.date(training.passed_at)} · ${attempts}`;
    if (training.awaiting_approval) return `Waiting for approval · ${attempts}`;
    if (training.expired_pass) return `Expired · retake available · ${attempts}`;
    if (training.attempts) return attempts;
    return training.type_name ? `Grants ${training.type_name}` : 'No qualification';
  }

  const HANDLE_HTML = `<button type="button" class="t-handle" aria-label="Drag to reorder, or use the arrow keys"
    title="Drag to reorder (or focus and use the arrow keys)">⋮⋮</button>`;

  function cardHtml(training, canDrag) {
    const status = esc(statusText(training));
    const description = esc(training.description || '');
    const classes = ['item', training.passed_at && 'passed', canDrag && 'sortable'].filter(Boolean).join(' ');
    return `<a class="${classes}" href="/training?id=${training.id}" data-id="${training.id}"
        title="${esc(training.name)}">
      <h3>${esc(training.name)}</h3>
      ${canDrag ? HANDLE_HTML : ''}
      <p class="${training.passed_at ? 'ok' : 'mute'}" title="${status}">${status}</p>
      <p title="${description}">${description}</p></a>`;
  }

  function found() {
    const text = state.query.trim().toLowerCase();
    if (!text) return state.trainings;
    return state.trainings.filter(training => training.name.toLowerCase().includes(text)
      || (training.description || '').toLowerCase().includes(text));
  }

  function openCard(event) {
    event.preventDefault();
    if (event.target.closest('.t-handle')) return;
    TrainingPage.open(Number(event.currentTarget.dataset.id));
  }

  function render() {
    const shown = found();
    const total = state.trainings.length;
    // Only the whole list has an order to save
    const canDrag = state.isAdmin() && !state.query.trim() && shown.length > 1;
    $('count').textContent = shown.length === total ? String(total) : `${shown.length} of ${total}`;
    $('grid').innerHTML = shown.map(training => cardHtml(training, canDrag)).join('')
      || '<p class="mute">No trainings yet.</p>';
    for (const card of $('grid').querySelectorAll('a.item')) card.onclick = openCard;
  }

  function search() {
    state.query = $('search').value;
    state.saveUrl();
    render();
  }

  // ---- The order

  async function saveOrder(ids) {
    state.showError('');
    try {
      await api('/api/admin/trainings/order', state.jsonRequest('PUT', {training_ids: ids}));
      const byId = new Map(state.trainings.map(training => [training.id, training]));
      state.trainings = ids.map(id => byId.get(id));
    } catch (error) {
      state.showError(error.message);
      await TrainingPage.load();
    }
  }

  TrainingDrag.bindSaved($('grid'), {
    itemSelector: 'a.item[data-id]', handleSelector: '.t-handle', isGrid: true, save: saveOrder,
  });

  // ---- Administrators: how many passes wait for approval, with a link to the queue on People

  async function loadApprovals() {
    const pending = await api('/api/admin/qualification-pending').catch(() => null);
    const count = (pending?.submissions || []).filter(submission => submission.training_id).length;
    $('approvalsLink').textContent = count ? `${count} pass${count === 1 ? '' : 'es'} to approve` : '';
    $('approvalsLink').hidden = !count;
  }

  return {loadApprovals, render, search};
})();
