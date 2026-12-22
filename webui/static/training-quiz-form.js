// The HTML of the test: a card with one step (pane) per question and, when the training asks for it, a last step for
// who gave the briefing and the access question. training-quiz.js shows one step at a time.
// From training-pictures.js: TrainingPictures. From training-rank.js: TrainingRank.
// From training-reading.js: TrainingReading. From training-extension.js: TrainingExtension. From the theme: esc.
window.TrainingQuizForm = (() => {
  // ---- The questions

  function choicesHtml(question) {
    const type = question.kind === 'multi' ? 'checkbox' : 'radio';
    const choiceHtml = choice => `<label><input type="${type}" name="q${question.id}" value="${choice.id}">
      <span title="${esc(choice.label)}">${esc(choice.label)}</span></label>`;
    return `<div class="choices">${question.choices.map(choiceHtml).join('')}</div>`;
  }

  function questionHtml(question) {
    const isRanking = question.kind === 'ranking';
    return `<div class="question quiz-pane" data-id="${question.id}" data-kind="${question.kind}" hidden>
      ${TrainingPictures.html(question.images)}
      <p class="prompt"><strong>${esc(question.prompt)}</strong>
        <span class="mute">${question.points} pt${isRanking ? ' · drag to order' : ''}</span></p>
      ${isRanking ? TrainingRank.html(question) : choicesHtml(question)}</div>`;
  }

  // ---- The last step

  function brieferHtml(briefers = []) {
    const options = briefers.map(person => `<option value="${person.id}">${esc(person.name)}</option>`);
    return `<label class="field" id="briefedByField">Who delivered the briefing<select name="briefed_by" required>
      <option value="">Choose…</option>${options.join('')}</select></label>`;
  }

  function accessHtml(accessQuestion) {
    return `<fieldset class="field access-question" id="accessQuestion">
      <legend title="${esc(accessQuestion)}">${esc(accessQuestion)}</legend>
      <label><input type="radio" name="access_answer" value="yes" required> Yes</label>
      <label><input type="radio" name="access_answer" value="no"> No</label></fieldset>`;
  }

  function lastStepHtml(training) {
    const asksMore = training.ask_briefed_by || training.access_question;
    if (training.practice || !asksMore) return '';
    return `<div class="quiz-pane final-step" id="finalStep" hidden>
      <p class="prompt"><strong>Before you submit</strong></p>
      ${training.ask_briefed_by ? brieferHtml(training.briefers) : ''}
      ${training.access_question ? accessHtml(training.access_question) : ''}</div>`;
  }

  // ---- The card

  const READING_LINK_HTML = '<a href="#" onclick="TrainingReading.open();return false">Material</a> · ';

  function html(training, questions) {
    return `<div class="quiz-shell"><div class="quiz-card">
      <div class="quiz-head"><h2 title="${esc(training.name)}">${esc(training.name)}</h2>
        <span class="step">${TrainingReading.isIn(training) ? READING_LINK_HTML : ''}<span
          id="quizProgress"></span></span></div>
      <div class="quiz-bar" aria-hidden="true"><i id="quizBar"></i></div>${TrainingExtension.retakeHtml()}
      <form id="quiz">
        ${questions.map(questionHtml).join('')}
        ${lastStepHtml(training)}
        <p class="mute" id="unansweredHint" hidden></p>
        <p id="quizMsg" role="status"></p>
        <div id="quizNav">
          <button type="button" class="sec" id="quizPrev">Previous</button>
          <span class="spacer"></span>
          <button type="button" id="quizNext">Next</button>
          <button type="submit" id="quizSubmit">Submit answers</button>
        </div></form></div></div>`;
  }

  return {html};
})();
