// The list: the text at the top, the search and the documents under their groups, with the reader's own
// qualifications last.
// From the other documents-*.js files: DocumentsState, $, DocumentsRows, DocumentsTabs; for the ✎ of a line, once the
// page runs: DocumentsEdit. From the theme: esc, inTypeGroups, viewState.
window.DocumentsList = (() => {
  const state = DocumentsState;

  // ---- Search

  let query = '';  // lower case

  const isMatch = (...texts) => !query || texts.join(' ').toLowerCase().includes(query);
  const isDocumentMatch = item => isMatch(item.title, item.description, item.filename);
  const isQualificationMatch = qualification => isMatch(qualification.type, qualification.number);

  const normalized = text => text.trim().toLowerCase();

  $('q').oninput = event => {
    query = normalized(event.target.value);
    window.viewState.save();
    if (state.data) render();
  };

  // ---- A group with its lines

  function sectionHtml({name, text = '', count, toolsHtml, rowsHtml, emptyText}) {
    return `<section class="grp">
      <h3>${esc(name)} <span class="n">${count}</span>${toolsHtml}</h3>
      ${text ? `<p class="gtext" title="${esc(text)}">${esc(text)}</p>` : ''}
      ${count ? rowsHtml : `<p class="none">${emptyText}</p>`}
    </section>`;
  }

  // Administrators: Edit group and ⋯ (documents-menus.js opens it)
  function groupToolsHtml({id, name}) {
    return `<span class="grp-tools">
      <button type="button" class="sec" onclick="DocumentsGroups.open(${id})">Edit group</button>
      <span class="menu-wrap">
        <button type="button" class="sec" data-group-more="${id}" aria-haspopup="menu" aria-expanded="false"
          aria-label="More actions for ${esc(name)}" title="Rare actions">⋯</button>
        <div class="menu-pop" role="menu" hidden>
          <button type="button" class="ext-item danger-item" role="menuitem"
            onclick="DocumentsGroups.remove(${id})">Delete group…</button>
        </div>
      </span>
    </span>`;
  }

  function emptyGroupText(group) {
    if (query) return 'No matching documents.';
    return group ? 'No documents in this group.' : 'No documents without a group.';
  }

  // group null: General. An empty one gives '' unless it has the tab for itself; administrators see their empty groups
  // too, but not while searching.
  function groupHtml(group, {isOwnTab = false} = {}) {
    const items = state.documentsIn(group ? group.id : null).filter(isDocumentMatch);
    const isShownEmpty = isOwnTab || (group && state.isAdmin() && !query);
    if (!items.length && !isShownEmpty) return '';
    return sectionHtml({
      name: group ? group.name : 'General',
      text: group ? group.description : '',
      count: items.length,
      toolsHtml: group && state.isAdmin() ? groupToolsHtml(group) : '',
      rowsHtml: items.map(DocumentsRows.documentHtml).join(''),
      emptyText: emptyGroupText(group),
    });
  }

  // The reader's own, under the headings of their type groups once the types have groups
  function qualificationsHtml({isOwnTab = false} = {}) {
    const items = state.data.qualifications.filter(isQualificationMatch);
    if (!items.length && !isOwnTab) return '';
    const headHtml = name => `<div class="qual-group-head">${esc(name)}</div>`;
    const listHtml = list => list.map(DocumentsRows.qualificationHtml).join('');
    return sectionHtml({
      name: 'My qualifications',
      count: items.length,
      toolsHtml: '<a href="/account">Add or renew in My account</a>',
      rowsHtml: window.inTypeGroups(items, headHtml, listHtml),
      emptyText: query ? 'No matching qualifications.' : 'No current approved licences or qualifications.',
    });
  }

  // ---- The tab

  function allHtml() {
    const groupsHtml = state.data.groups.map(group => groupHtml(group)).join('');
    const html = groupHtml(null) + groupsHtml + qualificationsHtml();
    if (html) return `<div class="flow">${html}</div>`;
    return `<p class="none">${query ? 'Nothing matches your search.' : 'No shared documents yet.'}</p>`;
  }

  function tabHtml(tab) {
    if (tab === 'all') return allHtml();
    if (tab === 'mine') return qualificationsHtml({isOwnTab: true});
    if (tab === 'general') return groupHtml(null, {isOwnTab: true});
    return groupHtml(state.data.groups.find(group => String(group.id) === tab), {isOwnTab: true});
  }

  // ---- Drawing

  function renderIntro() {
    const intro = $('intro');
    intro.textContent = state.data.intro || '';
    intro.hidden = !state.data.intro;
    intro.classList.toggle('edit-val', state.isAdmin());
    if (state.isAdmin()) intro.title = 'Click to change';
    else intro.removeAttribute('title');
  }

  function renderSearch() {
    const {documents} = state.data;
    // Only another search (Back, a link): while typing, the box keeps its spaces and capitals
    if (normalized($('q').value) !== query) $('q').value = query;
    const shownCount = documents.filter(isDocumentMatch).length;
    $('count').textContent = query ? `${shownCount} of ${documents.length}` : documents.length;
  }

  function render() {
    $('pageTools').hidden = !state.isAdmin();
    renderIntro();
    renderSearch();
    DocumentsTabs.render();
    $('content').innerHTML = tabHtml(DocumentsTabs.current());
  }

  $('content').addEventListener('click', event => {
    const button = event.target.closest('[data-edit-doc]');
    if (button) DocumentsEdit.open(Number(button.dataset.editDoc));
  });

  // ---- The URL

  function restore(params) {
    query = normalized(params.get('q') || '');
  }

  function save(params) {
    window.viewState.set(params, 'q', query, '');
  }

  return {render, restore, save};
})();
