// The additional files (photos, videos, documents) of a flight, log or paper record. AttachmentFiles is what the pages
// use: manage() the file manager, summary() the files in the logbook's opened row, review() the files of the general
// Upload. Loaded after its parts, attachment-*.js.
window.AttachmentFiles = (() => {
  const {api, option} = AttachmentBase;
  const UNCATEGORISED = '-';  // filter value for files without a category
  const TOOLS_HTML = `<input type="search" class="af-search" placeholder="Search files" aria-label="Search files">
    <select class="af-filter" aria-label="Category"><option value="">All categories</option></select>
    <button type="button" class="af-upload" hidden>Upload files</button>`;

  function keepInUrl(name, value) {
    const address = new URL(location);
    if (value) address.searchParams.set(name, value);
    else address.searchParams.delete(name);
    history.replaceState(history.state, '', address);
  }

  function matching(files, category, searchText) {
    const words = searchText.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return files.filter(file => {
      if (category && (file.category || UNCATEGORISED) !== category) return false;
      const text = `${file.filename} ${file.description || ''}`.toLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  const currentCount = files => files.filter(AttachmentInfo.isCurrent).length;

  // The file manager on the flight, paper record and logs pages: the grouped list with search, a category filter and
  // the Upload files / Edit dialogs. The tools go into `toolbar` (default: above the list). With `url` the search and
  // filter are kept in the page URL (files_q, files_category) so Back returns to the same view.
  // onload(data, count, shownCount) runs after every (re)load and change of the filter, e.g. to show the number of
  // files in a heading or tab.
  function manage(element, kind, id, {toolbar, url = true, onload} = {}) {
    const params = new URLSearchParams(url ? location.search : '');
    const status = document.createElement('p'), list = document.createElement('div');
    const tools = document.createElement('span');
    let category = params.get('files_category') || '';  // the chosen one, kept when the list is read again
    const manager = {data: null, categories: [], status, reload};  // what the dialogs use
    tools.className = 'files-tools';
    tools.innerHTML = TOOLS_HTML;
    const [search, filter, upload] = tools.children;
    search.value = params.get('files_q') || '';
    status.className = 'af-status';
    status.setAttribute('role', 'status');
    list.textContent = 'Loading...';
    element.replaceChildren(...(toolbar ? [] : [tools]), status, list);
    if (toolbar) toolbar.replaceChildren(tools);

    function show() {
      if (!manager.data) return;  // not read yet, or that failed
      const files = manager.data.files;
      const shown = matching(files, filter.value, search.value);
      if (files.length && !shown.length) list.innerHTML = '<p class="mute">No files match.</p>';
      else AttachmentList.show(list, shown, manager.categories, file => AttachmentEdit.open(manager, file));
      if (onload) onload(manager.data, currentCount(files), currentCount(shown));
    }
    function showFilter() {
      const {data, categories} = manager;
      const names = [...categories, ...AttachmentInfo.unlistedCategories(data.files, categories)];
      filter.replaceChildren(option('', 'All categories'), ...names.map(name => option(name, name)),
        option(UNCATEGORISED, 'Uncategorised'));
      filter.value = [...filter.options].some(item => item.value === category) ? category : '';
    }
    async function reload() {
      manager.data = await api(`/api/attachments?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
      manager.categories = manager.data.categories || [];
      showFilter();
      // Search and filter only help with more than one file, but never hide one that leaves out the only file
      const count = manager.data.files.length;
      const isFiltered = !!(search.value.trim() || filter.value);
      search.hidden = filter.hidden = count <= 1 && !(count && isFiltered);
      upload.hidden = !AttachmentTargets.scopesFor(manager.data).length;
      show();
    }

    search.oninput = () => {
      if (url) keepInUrl('files_q', search.value.trim());
      show();
    };
    filter.onchange = () => {
      category = filter.value;
      if (url) keepInUrl('files_category', category);
      show();
    };
    upload.onclick = () => AttachmentUpload.open(manager);
    AttachmentUpload.prepare();
    AttachmentEdit.prepare();
    AttachmentBase.onDrop(element, files => {
      if (!upload.hidden) AttachmentUpload.open(manager, files);
    });
    document.addEventListener('attachmentsuploaded', () => {
      if (element.isConnected) reload().catch(() => {});
    });
    reload().catch(error => { list.textContent = `Unable to load files: ${error.message}`; });
  }

  return {api, manage, review: AttachmentReview.open, summary: AttachmentSummary.show};
})();
