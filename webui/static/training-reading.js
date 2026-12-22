// The reading material dialog.
// Reading material: text and/or a PDF, shown before the test until the person confirms it.
// A text with "## " headings shows one page per heading (tabs and Previous/Next); the open page (1-based) is
// the URL's read=, so Back returns to it. A text without them shows whole, as before.
let readingShownFor = 0, readingPage = 0, readOnLoad = 0;
function hasReading(t) { return !!(t && (t.reading || t.reading_file)); }
function readingPages() { return (detail && detail.reading && detail.reading_pages) || []; }
function openReading(confirming, page = 1) {
  const t = detail, pdf = t.reading_file ? `/api/trainings/${t.id}/reading-file` : '', pages = readingPages();
  $('readingTitle').textContent = 'Reading material · ' + t.name;
  $('readingBody').innerHTML = (t.reading ? `<div class="reading-text" id="readingText">${pages.length ? '' : t.reading_html}</div>` : '')
    + (pdf ? `<a class="reading-open-btn" href="${pdf}" target="_blank" rel="noopener">Open the PDF</a>
      <iframe class="reading-pdf" src="${pdf}" title="${esc(t.reading_name || 'Reading PDF')}"></iframe>` : '');
  $('readingTabs').innerHTML = pages.map((p, i) =>
    `<button type="button" role="tab" data-page="${i + 1}" title="${esc(p.title)}">${esc(p.title)}</button>`).join('');
  $('readingTabs').hidden = $('readingNav').hidden = !pages.length;
  $('readingDialog').classList.toggle('paged', !!pages.length);
  $('readingOpen').hidden = !pdf;
  if (pdf) $('readingOpen').href = pdf;
  $('readingConfirm').hidden = !(confirming && t.must_read);
  $('readingError').textContent = '';
  if (!$('readingDialog').open) $('readingDialog').showModal();
  readingPage = 0;
  if (pages.length) showReadingPage(page);
}
function showReadingPage(n) {
  const pages = readingPages();
  if (!pages.length) return;
  readingPage = Math.max(1, Math.min(n, pages.length));
  $('readingText').innerHTML = pages[readingPage - 1].html;
  $('readingTabs').querySelectorAll('[role="tab"]').forEach(b => b.setAttribute('aria-selected', String(+b.dataset.page === readingPage)));
  $('readingPrev').disabled = readingPage === 1;
  $('readingNext').disabled = readingPage === pages.length;
  $('readingCount').textContent = `${readingPage} of ${pages.length}`;
  $('readingDialog').scrollTop = $('readingBody').scrollTop = 0;
  window.viewState.save();
}
$('readingTabs').onclick = e => { const b = e.target.closest('[role="tab"]'); if (b) showReadingPage(+b.dataset.page); };
$('readingDialog').addEventListener('close', () => { readingPage = 0; window.viewState.save(); });
async function confirmReading() {
  try {
    await api('/api/trainings/' + detail.id + '/read', {method: 'POST'});
    $('readingDialog').close();
    detail.must_read = false;
    quizStep = 0;
    paintDetail();
  } catch (e) { $('readingError').textContent = e.message; }
}
