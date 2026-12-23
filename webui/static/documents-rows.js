// One line of the list: a shared document, or one of the reader's own qualifications.
// From documents-state.js: DocumentsState. From documents-limits.js: DocumentsLimits. From the theme: esc, Times.
window.DocumentsRows = (() => {
  // ---- The date of a line

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY_MS = 864e5;
  const SOON_DAYS = 60;

  // '2026-03-01' as '1 Mar 2026'
  function longDate(isoDate) {
    const [year, month, day] = isoDate.split('-');
    return `${Number(day)} ${MONTHS[month - 1]} ${year}`;
  }

  // Of a document outside its dates, by the day of the server. This computer may still be a day behind: without a first
  // day it can only have expired.
  function hiddenDate(from, until) {
    if (until && (until < Times.today() || !from)) {
      return {text: `expired ${longDate(until)}`, cls: 'expired', tip: 'Only administrators see it'};
    }
    return {text: `from ${longDate(from)}`, cls: 'expired', tip: 'Not valid yet: only administrators see it'};
  }

  function expiryClass(until) {
    const daysLeft = (new Date(until) - new Date(Times.today())) / DAY_MS;
    if (daysLeft < 0) return 'expired';
    return daysLeft <= SOON_DAYS ? 'soon' : '';
  }

  // The expiry (orange when soon, red when past), or else the release date
  function dateInfo(from, until, isCurrent = true) {
    if (!isCurrent) return hiddenDate(from, until);
    if (until) return {text: `until ${longDate(until)}`, cls: expiryClass(until), tip: ''};
    return {text: from ? longDate(from) : '', cls: '', tip: ''};
  }

  // ---- A line

  const DOWNLOAD_ICON = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M8 1.5v8.2m0 0L4.8 6.5M8 9.7l3.2-3.2M2.5 11.5v2h11v-2" fill="none" stroke="currentColor"
      stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function titleHtml(title, href, tip) {
    if (!href) return `<span class="t" title="${esc(tip)}">${esc(title)}</span>`;
    return `<a class="t" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(tip)}">${esc(title)}</a>`;
  }

  function downloadHtml(url, name) {
    if (!url) return '<span></span>';
    const label = `Download ${esc(name)}`;
    return `<a class="dl" href="${esc(url)}" title="${label}" aria-label="${label}">${DOWNLOAD_ICON}</a>`;
  }

  // Without href the title is no link; without download there is no arrow
  function rowHtml({kind, title, href, tip, textHtml, date, toolsHtml = '', download, downloadName}) {
    return `<div class="r">
      <span class="ic">${esc(kind)}</span>
      ${titleHtml(title, href, tip)}
      <span class="d">${textHtml}</span>
      <span class="date ${date.cls}" title="${esc(date.tip)}">${esc(date.text)}</span>
      <span class="tools">${toolsHtml}</span>
      ${downloadHtml(download, downloadName)}
    </div>`;
  }

  const tipOf = lines => lines.filter(Boolean).join('\n');

  // ---- A document

  // The extension: 'PDF'
  const fileKind = filename => String(filename || '').split('.').pop().slice(0, 4).toUpperCase();

  function lockHtml(item) {
    const limits = DocumentsLimits.textHtml(item);
    if (!limits) return '<span></span>';
    const sentence = limits.charAt(0).toUpperCase() + limits.slice(1);
    return `<span class="doc-lock" title="${sentence}" aria-label="${limits}">🔒</span>`;
  }

  // Administrators: 🔒 with who may see it on hover, and ✎ (shown on hover) for Edit document
  function documentToolsHtml(item) {
    return `${lockHtml(item)}<button type="button" class="doc-edit" data-edit-doc="${item.id}"
      title="Edit document: details, file, group, limits; Delete…" aria-label="Edit ${esc(item.title)}">✎</button>`;
  }

  function documentHtml(item) {
    const date = dateInfo(item.valid_from, item.valid_until, item.current);
    return rowHtml({
      kind: fileKind(item.filename),
      title: item.title,
      href: item.viewable ? item.view : item.download,
      tip: tipOf([item.title, item.description, item.filename, date.text]),
      textHtml: esc(item.description || ''),
      date,
      toolsHtml: DocumentsState.isAdmin() ? documentToolsHtml(item) : '',
      download: item.download,
      downloadName: item.filename,
    });
  }

  // ---- One of the reader's own qualifications

  function qualificationHtml({type, number, valid_until: until, view, download}) {
    return rowHtml({
      kind: 'QUAL',
      title: type,
      href: view,
      tip: tipOf([type, number && `No. ${number}`, download ? '' : 'no document']),
      textHtml: number ? `No. ${esc(number)}` : '',
      date: until ? dateInfo(null, until) : {text: 'no expiry date', cls: '', tip: ''},
      download,
      downloadName: type,
    });
  }

  return {documentHtml, qualificationHtml};
})();
