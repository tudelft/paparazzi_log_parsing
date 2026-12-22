// The administrators' tabs of a training: Training, Questions and Passes.
// The forms of a question and of Edit training stay in #park when not shown and are moved into place, so that drawing
// the page again keeps what was typed.
// From training-state.js: TrainingState, $. From training-detail.js: TrainingDetail.
// From training-questions.js: TrainingQuestions. From the theme: esc, pageTabs.
window.TrainingEditor = (() => {
  const state = TrainingState;

  function html() {
    return `<div id="questionsPanel"${state.tab === 'questions' ? '' : ' hidden'}><div class="q-split">
        <div class="q-side"><input type="search" id="qFilter" aria-label="Filter questions"
            placeholder="Filter questions" value="${esc(TrainingQuestions.filter())}">
          <div class="q-list" id="qList"></div></div>
        <div class="q-main" id="qMain"></div></div></div>
      <div id="passesPanel"${state.tab === 'passes' ? '' : ' hidden'}><div id="results">Loading…</div></div>`;
  }

  function parkForms() {
    $('park').append($('questionForm'));
    if (!$('detailsDialog').open) $('park').append($('detailsForm'));
  }

  const mount = () => TrainingQuestions.mount();

  // ---- The tabs

  async function choose(tab) {
    if (state.tab === 'questions' && !await TrainingQuestions.mayLeave()) {
      paintTabs();
      return;
    }
    const isOtherView = (state.tab === 'training') !== (tab === 'training');
    state.tab = tab;
    state.saveUrl();
    if (isOtherView) {
      TrainingDetail.paint();
      return;
    }
    $('questionsPanel').hidden = tab !== 'questions';
    $('passesPanel').hidden = tab !== 'passes';
    paintTabs();
  }

  function paintTabs() {
    const element = $('editTabs');
    if (!element) return;
    const tabs = [
      ['training', 'Training'],
      ['questions', 'Questions', (state.training.questions || []).length],
      ['passes', 'Passes', state.passCount],
    ];
    window.pageTabs(element, tabs, state.tab, choose);
    if (state.tab !== 'questions') return;
    element.insertAdjacentHTML('beforeend', `<span class="tabs-end">
      <button type="button" onclick="TrainingQuestions.add()">Add question</button></span>`);
  }

  return {html, mount, paintTabs, parkForms};
})();
