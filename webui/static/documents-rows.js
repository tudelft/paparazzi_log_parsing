const typeName = id => ((data.types || []).find(t => t.id === id) || {}).name;
const roleName = id => ((data.roles || []).find(r => r.id === id) || {}).name;

function limitsText(d) {
  if (d.admin_only) return 'administrators only';
  const parts = [];
  if (d.type_ids.length) parts.push('with ' + d.type_ids.map(t => esc(typeName(t) || '?')).join(' or '));
  if (d.roles_limited) parts.push(d.role_ids.length ? 'roles: ' + d.role_ids.map(r => esc(roleName(r) || '?')).join(', ')
    : 'roles: none left (administrators only)');
  return parts.length ? 'visible ' + parts.join(' and ') : '';
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = s => { const [y, m, d] = s.split('-'); return `${+d} ${MONTHS[m - 1]} ${y}`; };
const today = () => Times.today();
// the date shown on a row: the expiry (orange within 60 days, red when past), or else the release date
function dateInfo(from, until, current = true) {
  if (!current) return until && until < today() ? {text: 'expired ' + longDate(until), cls: 'expired', tip: 'Only administrators see it'}
    : {text: 'from ' + longDate(from), cls: 'expired', tip: 'Not valid yet: only administrators see it'};
  if (until) {
    const days = (new Date(until) - new Date(today())) / 864e5;
    return {text: 'until ' + longDate(until), cls: days < 0 ? 'expired' : days <= 60 ? 'soon' : '', tip: ''};
  }
  return {text: from ? longDate(from) : '', cls: '', tip: ''};
}
const kind = f => (String(f || '').split('.').pop() || '').slice(0, 4).toUpperCase();
const DOWNLOAD_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.5v8.2m0 0L4.8 6.5M8 9.7l3.2-3.2M2.5 11.5v2h11v-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function rowHTML({kindText, title, href, text, date, tip, tools = '', download, downloadName}) {
  const name = href ? `<a class="t" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(tip)}">${esc(title)}</a>`
    : `<span class="t" title="${esc(tip)}">${esc(title)}</span>`;
  return `<div class="r"><span class="ic">${esc(kindText)}</span>${name}<span class="d">${text}</span>`
    + `<span class="date ${date.cls}" title="${esc(date.tip)}">${esc(date.text)}</span><span class="tools">${tools}</span>`
    + (download ? `<a class="dl" href="${esc(download)}" title="Download ${esc(downloadName)}" aria-label="Download ${esc(downloadName)}">${DOWNLOAD_ICON}</a>`
      : '<span></span>') + '</div>';
}
function docHTML(d) {
  const date = dateInfo(d.valid_from, d.valid_until, d.current);
  const limits = admin() ? limitsText(d) : '';
  return rowHTML({kindText: kind(d.filename), title: d.title, href: d.viewable ? d.view : d.download,
    text: esc(d.description || ''), date,
    tip: [d.title, d.description, d.filename, date.text].filter(Boolean).join('\n'),
    download: d.download, downloadName: d.filename,
    // admins: who may see it as a small 🔒 (the limits on hover), and ✎ (shown on hover) for Edit document
    tools: admin() ? (limits ? `<span class="doc-lock" title="${limits.charAt(0).toUpperCase() + limits.slice(1)}" aria-label="${limits}">🔒</span>` : '<span></span>') + `<button type="button" class="doc-edit" data-edit-doc="${d.id}" title="Edit document: details, file, group, limits; Delete…" aria-label="Edit ${esc(d.title)}">✎</button>` : ''});
}
function ownHTML(q) {
  const date = q.valid_until ? dateInfo(null, q.valid_until) : {text: 'no expiry date', cls: '', tip: ''};
  return rowHTML({kindText: 'QUAL', title: q.type, href: q.view, text: q.number ? 'No. ' + esc(q.number) : '', date,
    tip: [q.type, q.number && 'No. ' + q.number, q.download ? '' : 'no document'].filter(Boolean).join('\n'),
    download: q.download, downloadName: q.type});
}
