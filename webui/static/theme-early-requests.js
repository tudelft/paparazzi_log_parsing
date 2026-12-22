// Page data at once. Pages ask for /api/me first and for their own data only after it came back; that chain made them
// slow to show. Here the first data requests of each page start as /theme.js loads (admin or not as last seen in this
// browser), and the page's own request later gets that answer: window.fetch hands it out. /api/me is asked for once per
// page (theme-start.js and the page both use it). A guess that is not used (for example after admin rights changed)
// only costs one request.
// From theme-base.js: isSignInPage(). From theme-remembered.js: Remembered.
(() => {
  const USER = '/api/me';
  const realFetch = window.fetch.bind(window);
  const waiting = new Map();  // url -> the promise of its response

  // Home starts /api/home itself; Needs your attention and the Training card use the trainings (the qualification
  // and document cards, off by default, ask for /api/documents only when they are on)
  const HOME = Remembered.hasTraining() ? ['/api/trainings'] : [];
  const PROJECTS = Remembered.isAdmin() ? ['/api/admin/projects', '/api/admin/people'] : ['/api/projects'];
  const PEOPLE = Remembered.isAdmin()
    ? ['/api/admin/people', '/api/admin/qualification-types', '/api/admin/qualification-pending']
    : ['/api/people-directory'];
  const REQUESTS = {
    '/': ['/api/logbook?compact=1'],
    '/aircraft': ['/api/drones'],
    '/documents': ['/api/documents'],
    '/home': HOME,
    '/logbook': ['/api/logbook?compact=1'],
    '/logs': ['/api/projects'],
    '/people': PEOPLE,
    '/projects': PROJECTS,
    '/review': ['/api/review'],
    '/safety': ['/api/safety'],
    '/safety/emergency': ['/api/safety'],
    '/training': ['/api/trainings'],
  };

  // The item and flight pages load Leaflet before their script (the logbook only when a mini-map is shown): their data
  // need not wait for it
  function requestsOf(path) {
    if (REQUESTS[path]) return REQUESTS[path];
    if (/^\/flight\/\d+$/.test(path)) {
      const flightId = Number(path.split('/').pop());
      return ['/api/projects', '/api/people', `/api/flights/${flightId}/detail`];
    }
    if (/^\/(people|aircraft|projects|locations)\/\d+$/.test(path)) {
      return [`/api/detail${path.replace(/\/0*(\d+)$/, '/$1')}`];
    }
    return [];
  }

  function start() {
    for (const url of [USER, ...requestsOf(location.pathname)]) {
      const answer = realFetch(url);
      answer.catch(() => {});
      waiting.set(url, answer);
    }
    // a failed /api/me is not shared any longer: the next request asks again
    const forgetUser = () => waiting.delete(USER);
    waiting.get(USER).then(response => response.ok || forgetUser(), forgetUser);
  }

  if (!isSignInPage()) start();

  window.fetch = (input, init) => {
    const isRead = !init || !init.method || init.method === 'GET';
    if (typeof input !== 'string' || !waiting.has(input) || !isRead) return realFetch(input, init);
    const answer = waiting.get(input);
    if (input !== USER) waiting.delete(input);  // page data: only the first request; later ones ask again
    return answer.then(response => response.clone());
  };
})();
