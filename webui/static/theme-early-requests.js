// Page data at once. Pages ask for /api/me first and for their own data only after it came back; that chain made them
// slow to show. Here the first data requests of each page start as theme.js loads (admin or not as last seen in this
// browser), and the page's own request later gets that answer. /api/me is asked for once per page (theme.js and the
// page both use it). A guess that is not used (for example after admin rights changed) only costs one request.
(function () {
  const realFetch = window.fetch.bind(window);
  let admin = false, training = false;
  try {
    admin = localStorage.getItem('logdbAdmin') === '1';
    training = localStorage.getItem('logdbTraining') === '1';
  } catch (e) {}
  const path = location.pathname;
  const early = {
    // Home starts /api/home itself; Needs your attention and the Training card use the trainings (the qualification
    // and document cards, off by default, ask for /api/documents only when they are on)
    '/home': training ? ['/api/trainings'] : [],
    '/aircraft': ['/api/drones'], '/documents': ['/api/documents'], '/review': ['/api/review'],
    '/training': ['/api/trainings'], '/safety': ['/api/safety'], '/safety/emergency': ['/api/safety'], '/logs': ['/api/projects'],
    '/projects': admin ? ['/api/admin/projects', '/api/admin/people'] : ['/api/projects'],
    '/people': admin ? ['/api/admin/people', '/api/admin/qualification-types', '/api/admin/qualification-pending']
      : ['/api/people-directory'],
    // the item and flight pages load Leaflet before their script (the logbook only when a mini-map is shown): their
    // data need not wait for it
    '/': ['/api/logbook?compact=1'], '/logbook': ['/api/logbook?compact=1'],
  }[path] || (/^\/flight\/\d+$/.test(path) ? ['/api/projects', '/api/people', `/api/flights/${+path.split('/').pop()}/detail`]
    : /^\/(people|aircraft|projects|locations)\/\d+$/.test(path) ? [`/api/detail${path.replace(/\/0*(\d+)$/, '/$1')}`] : []);
  const waiting = new Map();
  if (!/^\/(login|setup|cli-login|profile|welcome)/.test(path)) {
    for (const url of ['/api/me', ...early]) {
      const answer = realFetch(url);
      answer.catch(() => {});
      waiting.set(url, answer);
    }
    // a failed /api/me is not shared any longer: the next request asks again
    const forgetUser = () => waiting.delete('/api/me');
    waiting.get('/api/me').then(response => response.ok || forgetUser(), forgetUser);
  }
  window.fetch = (input, init) => {
    if (typeof input === 'string' && waiting.has(input) && !(init && init.method && init.method !== 'GET')) {
      const answer = waiting.get(input);
      if (input !== '/api/me') waiting.delete(input);  // page data: only the first request; later ones ask again
      return answer.then(r => r.clone());
    }
    return realFetch(input, init);
  };
})();
