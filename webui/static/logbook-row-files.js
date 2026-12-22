// The files of an open entry, read-only: those of every recording merged into it, or of the paper record. Loaded when
// the entry is opened, once per page load.
// From attachments.js: AttachmentFiles.
window.LogbookRowFiles = (() => {
  const answers = new Map();  // the targets as text -> promise of the answers

  // What the files hang on, as [kind, id]; written in data-paper or data-flights by logbook-detail.js
  function targetsOf(element) {
    const {paper, flights} = element.dataset;
    if (paper) return [['paper', paper]];
    return (flights || '').split(',').filter(Boolean).map(id => ['flight', id]);
  }

  // Where the files can be changed; for a flight at the chosen category
  function pageUrl([kind, id]) {
    if (kind === 'paper') return () => `/historical/${id}`;
    return category => {
      const query = category ? '?' + new URLSearchParams({files_category: category}) : '';
      return `/flight/${id}${query}#files`;
    };
  }

  function answersFor(targets) {
    const key = targets.map(target => target.join(':')).join(',');
    if (!answers.has(key)) {
      const load = ([kind, id]) => AttachmentFiles.api(`/api/attachments?kind=${kind}&id=${id}`).catch(() => null);
      answers.set(key, Promise.all(targets.map(load)));
    }
    return answers.get(key);
  }

  async function show(element) {
    const targets = targetsOf(element);
    if (!targets.length) return;
    const found = (await answersFor(targets)).filter(Boolean);
    if (!found.length || !element.isConnected) return;
    const allFiles = found.flatMap(answer => answer.files);
    const files = [...new Map(allFiles.map(file => [file.id, file])).values()];
    const [kind, id] = targets[0];
    const flightId = kind === 'paper' ? null : id;
    AttachmentFiles.summary(element, files, found[0].categories, pageUrl(targets[0]), flightId);
  }

  // After the rows are drawn again
  function showAll() {
    document.querySelectorAll('.lb-files').forEach(show);
  }

  return {showAll};
})();
