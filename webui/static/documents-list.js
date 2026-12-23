let tab = 'all';
let query = '';
const matches = (...fields) => !query || fields.join(' ').toLowerCase().includes(query);
const docMatches = d => matches(d.title, d.description, d.filename);
const qualMatches = q => matches(q.type, q.number);
// Tabs: All, General (documents without a group), one per group, My qualifications. Empty ones only for admins.
function tabList() {
  const tabs = [['all', 'All', null]];
  const loose = docsOf(null).length;
  if (loose || (admin() && data.groups.length)) tabs.push(['general', 'General', loose]);
  for (const g of data.groups) {
    const n = docsOf(g.id).length;
    if (n || admin()) tabs.push([String(g.id), esc(g.name), n]);
  }
  tabs.push(['mine', 'My qualifications', data.qualifications.length]);
  return tabs;
}
function groupHTML(name, text, rows, tools, empty, count = rows.length) {
  return `<section class="grp"><h3>${esc(name)} <span class="n">${count}</span>${tools}</h3>`
    + (text ? `<p class="gtext" title="${esc(text)}">${esc(text)}</p>` : '')
    + (rows.length ? rows.join('') : `<p class="none">${empty}</p>`) + '</section>';
}
// a group of documents; null is General (documents without a group). Hidden when empty, except for admins without a search.
function docGroupHTML(g, always) {
  const docs = docsOf(g ? g.id : null).filter(docMatches);
  if (!docs.length && !always && !(admin() && !query && g)) return '';
  const tools = g && admin() ? `<span class="grp-tools"><button type="button" class="sec" onclick="editGroup(${g.id})">Edit group</button>
    <span class="menu-wrap"><button type="button" class="sec" data-group-more="${g.id}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(g.name)}" title="Rare actions">⋯</button>
      <div class="menu-pop" role="menu" hidden><button type="button" class="ext-item danger-item" role="menuitem" onclick="removeGroup(${g.id})">Delete group…</button></div></span></span>` : '';
  return groupHTML(g ? g.name : 'General', g ? g.description : '', docs.map(docHTML), tools,
    query ? 'No matching documents.' : g ? 'No documents in this group.' : 'No documents without a group.');
}
function mineHTML(always) {
  const quals = data.qualifications.filter(qualMatches);
  if (!quals.length && !always) return '';
  // under their type group headings (People → Qualification types) once types have groups
  const rows = window.inTypeGroups(quals, name => `<div class="qual-group-head">${esc(name)}</div>`, list => list.map(ownHTML).join(''));
  return groupHTML('My qualifications', '', quals.length ? [rows] : [], '<a href="/account">Add or renew in My account</a>',
    query ? 'No matching qualifications.' : 'No current approved licences or qualifications.', quals.length);
}
function paint() {
  $('pageTools').hidden = !admin();
  $('intro').textContent = data.intro || '';
  $('intro').hidden = !data.intro;
  $('intro').classList.toggle('edit-val', admin());
  if (admin()) $('intro').title = 'Click to change'; else $('intro').removeAttribute('title');
  if ($('q').value !== query) $('q').value = query;
  const shown = data.documents.filter(docMatches).length;
  $('count').textContent = query ? `${shown} of ${data.documents.length}` : data.documents.length;
  const tabs = tabList();
  if (!tabs.some(t => t[0] === tab)) tab = 'all';
  window.pageTabs($('tabs'), tabs, tab, choose);
  let html;
  if (tab === 'all') {
    html = docGroupHTML(null, false) + data.groups.map(g => docGroupHTML(g, false)).join('') + mineHTML(false);
    html = html ? `<div class="flow">${html}</div>`
      : `<p class="none">${query ? 'Nothing matches your search.' : 'No shared documents yet.'}</p>`;
  } else if (tab === 'mine') html = mineHTML(true);
  else if (tab === 'general') html = docGroupHTML(null, true);
  else html = docGroupHTML(data.groups.find(g => String(g.id) === tab), true);
  $('content').innerHTML = html;
}
// ✎ (admins) opens Edit document; Delete… is at the end of that dialog (UI rule: no selection bar here).
$('content').addEventListener('click', e => {
  const b = e.target.closest('[data-edit-doc]');
  if (b) editDocument(+b.dataset.editDoc);
});
$('q').oninput = e => {
  query = e.target.value.trim().toLowerCase();
  window.viewState.save();
  if (data) paint();
};
function choose(key) {
  tab = key;
  window.viewState.save(true);
  paint();
}
