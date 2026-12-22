// What the approval queue shows (kind, search, Waiting or Decided, the opened row; in the URL) and its waiting items.
// From people-state.js: PeopleState. From people-queue-kinds.js: PeopleQueueKinds. From the theme: viewState.
window.PeopleQueueState = (() => {
  const kinds = PeopleQueueKinds;
  const DEFAULT_PERIOD = '90d';
  const DEFAULT_SIZE = 20;  // rows per page of Decided
  // The rows have a number as id. Submissions have their own; the others get a negative one: access extensions
  // -(1e9 + id), what modules list on the server -(3e9 + a hash); modules use other negative ids themselves
  // (the agenda -booking id and -(2e9 + team id)).
  const EXTENSION_IDS = 1e9;
  const SERVED_IDS = 3e9;
  const SEARCHED_FIELDS = [
    'person', 'category', 'training', 'number', 'briefed_by', 'description', 'note', 'project', 'goal', 'detail',
    'role', 'department', 'supervisors', 'work',
  ];

  const queue = {
    kind: '',  // '': all
    query: '',
    openId: 0,  // the waiting item with its panel open
    focusId: 0,  // the row the arrow keys are at
    selected: new Set(),  // ids
    held: new Map(),  // approved, waiting for their Undo: {id: item}
    errors: new Map(),  // of a failed approval, by id
    isDecided: false,  // the Decided view (the history) instead of Waiting
    // of Decided:
    period: DEFAULT_PERIOD,
    page: 0,
    size: DEFAULT_SIZE,
    openKey: '',  // "q12" a submission, "e4" an extension, "b3" a booking
  };

  // ---- The URL

  function readUrl(params) {
    const text = name => params.get(name) || '';
    queue.kind = kinds.has(text('kind')) ? text('kind') : '';
    queue.query = text('q');
    queue.openId = Number(text('open')) || 0;
    queue.isDecided = text('view') === 'decided';
    queue.period = ['year', 'all'].includes(text('period')) ? text('period') : DEFAULT_PERIOD;
    queue.page = Math.max(0, (parseInt(text('page'), 10) || 1) - 1);
    queue.size = window.viewState.rowSize(params.get('hsize'));
    queue.openKey = /^[a-z]\d+$/.test(text('open')) ? text('open') : '';
  }

  function saveUrl(isNewStep) {
    const {isDecided, period, page, size} = queue;
    PeopleState.saveInUrl({
      view: isDecided ? 'decided' : '',
      kind: queue.kind,
      q: queue.query.trim(),
      open: isDecided ? queue.openKey : queue.openId,
      period: isDecided && period !== DEFAULT_PERIOD ? period : '',
      page: isDecided && page ? page + 1 : '',
      hsize: isDecided && size !== DEFAULT_SIZE ? size : '',
    }, isNewStep);
  }

  // ---- The items

  const itemById = id => PeopleState.pending.find(item => item.id === id);
  const waiting = () => PeopleState.pending.filter(item => !queue.held.has(item.id));

  function visible() {
    const text = queue.query.trim().toLowerCase();
    return waiting().filter(item => (!queue.kind || queue.kind === kinds.kindOf(item))
      && (!text || SEARCHED_FIELDS.some(field => item[field]?.toLowerCase().includes(text))));
  }

  function remove(id) {
    PeopleState.pending = PeopleState.pending.filter(item => item.id !== id);
  }

  // ---- Loading

  // A stable number for an item of a module
  function servedId(item) {
    let hash = 0;
    for (const character of `${item.kind}:${item.key}`) {
      hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    }
    return -(SERVED_IDS + hash % 1e9);
  }

  const fromServed = item => ({
    ...item,
    id: servedId(item),
    category: item.what,
    blocked_reason: item.hint || 'Decided elsewhere',
    served: true,
  });

  const fromExtension = extension => ({
    ...extension,
    id: -(EXTENSION_IDS + extension.id),
    extension_id: extension.id,
    kind: 'extension',
    category: extension.training,
    can_approve: true,
  });

  // {key: list}, with an empty list when it cannot be read
  async function optional(url, key) {
    try {
      const response = await fetch(url);
      return response.ok ? await response.json() : {[key]: []};
    } catch (error) {
      return {[key]: []};
    }
  }

  // The kind asked for in the page's first URL may be one of the server's list, known once that is read
  const firstKind = PeopleState.urlParam('kind');

  function chooseServedKind() {
    const isStillAsked = PeopleState.urlParam('kind') === firstKind && PeopleState.urlParam('view') !== 'decided';
    if (!queue.kind && kinds.isServed(firstKind) && isStillAsked) queue.kind = firstKind;
  }

  // The qualification submissions and, when trainings are on, the access extensions waiting for approval, with what
  // modules add
  async function load() {
    const modules = kinds.all().map(({module}) => module).filter(module => module?.load);
    const [submissions, extensions, served, ...ofModules] = await Promise.all([
      PeopleState.request('/api/admin/qualification-pending'),
      optional('/api/admin/extension-pending', 'extensions'),
      optional('/api/admin/module-pending', 'items'),
      ...modules.map(module => Promise.resolve(module.load(optional)).catch(() => [])),
    ]);
    const servedItems = served.items.filter(kinds.addServed).map(fromServed);
    chooseServedKind();
    return [
      ...submissions.submissions,
      ...servedItems,
      ...extensions.extensions.map(fromExtension),
      ...ofModules.flat(),
    ];
  }

  readUrl(new URLSearchParams(location.search));

  return Object.assign(queue, {itemById, load, readUrl, remove, saveUrl, visible, waiting});
})();
