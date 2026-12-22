// The reading material: text and/or a PDF, shown before the test until the person confirms it. A text with "## "
// headings shows one page per heading (tabs and Previous/Next); the open page is the URL's read=, so Back returns to
// it. A text without them shows whole.
// From training-state.js: TrainingState, $. From training-detail.js: TrainingDetail. From the theme: api, esc.
window.TrainingReading = (() => {
  const state = TrainingState;
  let openedFor = 0;  // the training whose material opened by itself, once per visit

  const isIn = training => !!(training.reading || training.reading_file);

  function pages() {
    const {reading, reading_pages: readingPages} = state.training || {};
    return (reading && readingPages) || [];
  }

  // ---- The dialog

  function bodyHtml(training, pdfUrl) {
    const text = pages().length ? '' : training.reading_html;  // a page is filled in by showPage
    const textHtml = training.reading ? `<div class="reading-text" id="readingText">${text}</div>` : '';
    if (!pdfUrl) return textHtml;
    return `${textHtml}<a class="reading-open-btn" href="${pdfUrl}" target="_blank" rel="noopener">Open the PDF</a>
      <iframe class="reading-pdf" src="${pdfUrl}" title="${esc(training.reading_name || 'Reading PDF')}"></iframe>`;
  }

  function tabHtml({title}, index) {
    return `<button type="button" role="tab" data-page="${index + 1}" title="${esc(title)}">${esc(title)}</button>`;
  }

  // toConfirm: with the button that opens the test
  function open({toConfirm = false, page = 1} = {}) {
    const {training} = state;
    const pdfUrl = training.reading_file ? `/api/trainings/${training.id}/reading-file` : '';
    const hasPages = pages().length > 0;
    $('readingTitle').textContent = `Reading material · ${training.name}`;
    $('readingBody').innerHTML = bodyHtml(training, pdfUrl);
    $('readingTabs').innerHTML = pages().map(tabHtml).join('');
    $('readingTabs').hidden = !hasPages;
    $('readingNav').hidden = !hasPages;
    $('readingDialog').classList.toggle('paged', hasPages);
    $('readingOpen').hidden = !pdfUrl;
    if (pdfUrl) $('readingOpen').href = pdfUrl;
    $('readingConfirm').hidden = !(toConfirm && training.must_read);
    $('readingError').textContent = '';
    if (!$('readingDialog').open) $('readingDialog').showModal();
    state.readingPage = 0;
    if (hasPages) showPage(page);
  }

  function showPage(number) {
    const count = pages().length;
    if (!count) return;
    const page = Math.max(1, Math.min(number, count));
    state.readingPage = page;
    $('readingText').innerHTML = pages()[page - 1].html;
    for (const tab of $('readingTabs').querySelectorAll('[role="tab"]')) {
      tab.setAttribute('aria-selected', String(Number(tab.dataset.page) === page));
    }
    $('readingPrev').disabled = page === 1;
    $('readingNext').disabled = page === count;
    $('readingCount').textContent = `${page} of ${count}`;
    $('readingBody').scrollTop = 0;
    $('readingDialog').scrollTop = 0;
    state.saveUrl();
  }

  const turnPage = step => showPage(state.readingPage + step);

  // ---- Opening by itself

  // Before a test whose material is not confirmed yet
  function openBeforeTest() {
    if (openedFor === state.training.id) return;
    openedFor = state.training.id;
    open({toConfirm: true, page: state.readingPageToOpen || 1});
  }

  // Back to an open page
  function openFromUrl() {
    const page = state.readingPageToOpen;
    if (page && pages().length) {
      if ($('readingDialog').open) showPage(page);
      else open({toConfirm: true, page});
    }
    state.readingPageToOpen = 0;
  }

  // ---- "I have read and understood the material"

  async function confirm() {
    try {
      await api(`/api/trainings/${state.training.id}/read`, {method: 'POST'});
      $('readingDialog').close();
      state.training.must_read = false;
      state.quizStep = 0;
      TrainingDetail.paint();
    } catch (error) {
      $('readingError').textContent = error.message;
    }
  }

  $('readingTabs').onclick = event => {
    const tab = event.target.closest('[role="tab"]');
    if (tab) showPage(Number(tab.dataset.page));
  };
  $('readingDialog').addEventListener('close', () => {
    state.readingPage = 0;
    state.saveUrl();
  });

  return {confirm, isIn, open, openBeforeTest, openFromUrl, turnPage};
})();
