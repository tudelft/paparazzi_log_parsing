// The files of an opened entry.
// Files of an opened row, read-only (AttachmentFiles.summary): of every recording merged into the entry, or of the
// paper record. Loaded when the row opens, once per page load.
const filesCache = new Map();
function initFiles() { document.querySelectorAll('.lb-files').forEach(loadFiles); }
function loadFiles(el) {
  const targets = el.dataset.paper ? [['paper', el.dataset.paper]] : (el.dataset.flights || '').split(',').filter(Boolean).map(id => ['flight', id]);
  if (!targets.length) return;
  const cacheKey = targets.map(t => t.join(':')).join(',');
  if (!filesCache.has(cacheKey)) filesCache.set(cacheKey, Promise.all(targets.map(([kind, id]) =>
    AttachmentFiles.api(`/api/attachments?kind=${kind}&id=${id}`).catch(() => null))));
  filesCache.get(cacheKey).then(all => {
    const found = all.filter(Boolean);
    if (!found.length || !el.isConnected) return;
    const files = [...new Map(found.flatMap(d => d.files).map(file => [file.id, file])).values()];
    const [kind, id] = targets[0];
    const url = kind === 'paper' ? () => `/historical/${id}`
      : category => `/flight/${id}${category ? '?' + new URLSearchParams({files_category: category}) : ''}#files`;
    AttachmentFiles.summary(el, files, found[0].categories, url, kind === 'paper' ? null : id);
  });
}
