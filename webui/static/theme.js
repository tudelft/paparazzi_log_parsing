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

// Site name, logos and footer text; the server puts the configured values (LOGDB_SITE_*, LOGDB_FOOTER_*) before this file.
window.SITE = Object.assign({name: 'Lab portal', logo: null, footer_text: '', footer_logos: []}, window.SITE || {});

// Modules (LOGDB_MODULES, TECHNICAL.md Modules): their page scripts (window.MODULE_SCRIPTS, put before this file by the
// server) load here, before the page's own code, and only register functions at hooks of the page:
// Modules.on('home.attention', fn). The page calls them where it offers the hook: Modules.call (the results),
// Modules.html (the strings joined) or Modules.first. A failing hook is logged and skipped, so a page still works.
window.Modules = (() => {
  const hooks = {};
  const call = (name, ...args) => (hooks[name] || []).map(fn => {
    try { return fn(...args); } catch (e) { console.error(`module hook ${name}:`, e); return undefined; }
  });
  return {
    on(name, fn) { (hooks[name] = hooks[name] || []).push(fn); },
    has: name => !!(hooks[name] || []).length,
    call,
    html: (name, ...args) => call(name, ...args).filter(x => typeof x === 'string').join(''),
    first: (name, ...args) => call(name, ...args).find(x => x !== undefined && x !== null),
  };
})();

// Keep the screen on while uploads run, so a phone does not lock (and stop the upload) on its own. Each upload request
// calls KeepAwake.hold() and later the release function it got back; the wake lock is held while any request runs and
// is asked for again when the page becomes visible (browsers drop it when the page is hidden). Browsers without the
// Screen Wake Lock API just carry on as before. A short delay before letting go bridges the gap between two requests.
window.KeepAwake = (() => {
  let holds = 0, lock = null, asking = false, letGo = null;
  async function acquire() {
    if (!holds || lock || asking || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      got.addEventListener('release', () => { if (lock === got) lock = null; });
      if (holds) lock = got; else got.release();
    } catch (e) {}  // refused (battery saver, policy): uploads run as before
    asking = false;
  }
  document.addEventListener('visibilitychange', acquire);
  return {
    hold() {
      holds++;
      clearTimeout(letGo);
      acquire();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (--holds) return;
        letGo = setTimeout(() => { if (!holds && lock) { lock.release(); lock = null; } }, 2000);
      };
    },
  };
})();

// Resumable uploads (server: logbook/chunked.py). A file larger than ChunkedUpload.THRESHOLD is sent in pieces; when a
// piece fails (connection lost, phone locked) it is sent again from what arrived, after a pause that is cut short when
// the page is visible or online again. send(file, {onprogress(sent, total), onwait(message or null)}) returns
// {promise, abort()}: the promise gives the upload id for the upload route, or fails with the server's error, with
// "connection lost" after about 20 minutes of failed attempts, or with {cancelled: true} after abort().
window.ChunkedUpload = (() => {
  const PIECE = 8 << 20;
  const ATTEMPTS = 40;
  function request(method, url, body, onprogress, track) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      track(xhr);
      xhr.open(method, url);
      if (typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/json');
      if (onprogress) xhr.upload.onprogress = event => onprogress(event.loaded);
      xhr.onload = () => {
        let json = {};
        try { json = JSON.parse(xhr.responseText); } catch (e) {}
        resolve({status: xhr.status, json});
      };
      xhr.onerror = xhr.ontimeout = () => resolve({status: 0, json: {}});
      xhr.onabort = () => reject(Object.assign(Error('Cancelled.'), {cancelled: true}));
      xhr.send(body);
    });
  }
  // a pause that ends early when the page comes back or the network returns
  function pause(ms, hold) {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', visible);
        window.removeEventListener('online', done);
        resolve();
      };
      const visible = () => { if (document.visibilityState === 'visible') done(); };
      const timer = setTimeout(done, ms);
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('online', done);
      hold(done);  // abort() ends the pause at once
    });
  }
  function send(file, {onprogress = () => {}, onwait = () => {}} = {}) {
    let current = null, stopped = false, wake = null;
    const track = xhr => { current = xhr; };
    const cancelled = () => Object.assign(Error('Cancelled.'), {cancelled: true});
    async function attempt(method, url, body, progress) {
      for (let failures = 0; ; failures++) {
        if (stopped) throw cancelled();
        const r = await request(method, url, body, progress, track);
        if (r.status === 401) { location.href = '/login'; throw Error('Signed out.'); }
        const retry = !r.status || r.status >= 500 || r.status === 429 || (r.status === 400 && 'received' in r.json);
        if (!retry || failures + 1 >= ATTEMPTS) {
          onwait(null);
          if (!retry || r.status) return r;
          throw Error('connection lost');
        }
        onwait('Connection lost; the upload continues when it is back…');
        await pause(Math.min(30000, 1000 * 2 ** Math.min(failures + 1, 5)), done => { wake = done; });
        if (stopped) throw cancelled();
      }
    }
    const fail = r => Error(r.json.error || 'server error ' + r.status);
    const promise = (async () => {
      const release = KeepAwake.hold();
      try {
        const started = await attempt('POST', '/api/chunked-uploads', JSON.stringify({size: file.size}));
        if (started.status !== 201) throw fail(started);
        const id = started.json.id;
        let offset = 0;
        onprogress(0, file.size);
        while (offset < file.size) {
          const from = offset;
          const r = await attempt('PUT', `/api/chunked-uploads/${id}?offset=${from}`,
            file.slice(from, Math.min(from + PIECE, file.size)), loaded => onprogress(from + loaded, file.size));
          if (r.status !== 200 && r.status !== 409) throw fail(r);
          if (typeof r.json.received !== 'number' || (r.status === 409 && r.json.received === from)) throw fail(r);
          offset = r.json.received;  // 409: the server has more (or less) than we thought; continue from there
          onprogress(offset, file.size);
        }
        return id;
      } finally { release(); }
    })();
    return {promise, abort() { stopped = true; if (current) current.abort(); if (wake) wake(); }};
  }
  return {THRESHOLD: PIECE, send};
})();

// Dates and times: stored times are UTC; pages show them in the browser's time zone, or in UTC when the
// Times switch in the name menu says so (localStorage logdbTimes = 'utc'). One formatter for every page:
//   Times.date(t)      2026-12-14         (the day in the zone in use: a flight's day, group by day, filters)
//   Times.dateTime(t)  2026-12-14 00:42   ({seconds: true} adds :SS; {label: true} adds " UTC" in UTC mode)
//   Times.time(t)      00:42              ({seconds: true} adds :SS)
//   Times.format(t, options, locale)      toLocaleString in the zone in use ("14 Dec 2026"); en-GB unless a locale is
//                                         given (undefined: the browser's); options.label adds " UTC" in UTC mode
//   Times.head('Date') "Date (local)" or "Date (UTC)": table headers say the zone in use
//   Times.today()      today's date in the zone in use
// A date without a time (YYYY-MM-DD: expiry dates, paper records without a time) is a calendar date and stays as it
// is. A time without a zone is UTC (the database's). Text that is not a date comes back as it is (or '' for none).
window.Times = (() => {
  const KEY = 'logdbTimes';
  let utc = false;
  try { utc = localStorage.getItem(KEY) === 'utc'; } catch (e) {}
  let browserZone = 'local';
  try { browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'; } catch (e) {}
  const zone = () => utc ? 'UTC' : browserZone;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  function parse(t) {
    if (t instanceof Date) return isNaN(t) ? null : t;
    if (typeof t === 'number') return new Date(t);
    let s = String(t || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
    s = s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) s += 'Z';
    const d = new Date(s);
    return isNaN(d) ? null : d;
  }
  // The parts of a moment in the zone in use: {y, mo, d, h, mi, s} as zero-padded strings. One formatter for the
  // page (making an Intl.DateTimeFormat is slow, and lists format thousands of times while filtering).
  let formatter = null;
  function parts(d) {
    if (!formatter) {
      const o = {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23'};
      if (utc || browserZone !== 'local') o.timeZone = zone();
      formatter = new Intl.DateTimeFormat('en-GB', o);
    }
    const p = {};
    for (const x of formatter.formatToParts(d)) p[x.type] = x.value;
    return {y: p.year, mo: p.month, d: p.day, h: p.hour === '24' ? '00' : p.hour, mi: p.minute, s: p.second};
  }
  const tag = opt => opt && opt.label && utc ? ' UTC' : '';
  let todayCache = null;
  const Times = {
    KEY,
    utc: () => utc,
    zone,
    browserZone: () => browserZone,
    label: () => utc ? 'UTC' : 'local',
    head: name => `${name} (${utc ? 'UTC' : 'local'})`,
    parse,
    date(t) {
      if (typeof t === 'string' && DAY.test(t.trim())) return t.trim();
      const d = parse(t);
      if (!d) return typeof t === 'string' ? t.slice(0, 10) : '';
      const p = parts(d);
      return `${p.y}-${p.mo}-${p.d}`;
    },
    dateTime(t, opt) {
      if (typeof t === 'string' && DAY.test(t.trim())) return t.trim();
      const d = parse(t);
      if (!d) return typeof t === 'string' ? t : '';
      const p = parts(d);
      return `${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}${opt && opt.seconds ? ':' + p.s : ''}${tag(opt)}`;
    },
    time(t, opt) {
      const d = parse(t);
      if (!d) return '';
      const p = parts(d);
      return `${p.h}:${p.mi}${opt && opt.seconds ? ':' + p.s : ''}${tag(opt)}`;
    },
    format(t, options, locale) {
      const calendar = typeof t === 'string' && DAY.test(t.trim());
      const d = calendar ? new Date(t.trim() + 'T12:00:00Z') : parse(t);
      if (!d) return '';
      const o = Object.assign({}, options);
      if (calendar) o.timeZone = 'UTC';
      else if (utc || browserZone !== 'local') o.timeZone = zone();
      delete o.label;
      return d.toLocaleString(arguments.length > 2 ? locale : 'en-GB', o) + (calendar ? '' : tag(options));
    },
    today() {  // read once a second at most: filters ask for it per row
      const now = Date.now();
      if (!todayCache || now - todayCache.at > 1000) todayCache = {at: now, day: Times.date(new Date(now))};
      return todayCache.day;
    },
    // Switch between local and UTC; the page reloads so everything shows the new zone.
    set(toUtc) {
      try { localStorage.setItem(KEY, toUtc ? 'utc' : 'local'); } catch (e) {}
      location.reload();
    },
  };
  return Times;
})();
(function () {
  const path = location.pathname;
  for (const s of window.MODULE_SCRIPTS || [])
    if (s.pages.some(p => path === p || path.startsWith(p + '/')) && /^\/modules\/[a-z0-9_]+\/[\w.-]+\.js$/.test(s.src))
      document.write(`<script src="${s.src}"><\/script>`);  // in order, before the page's own scripts
})();

window.estimatedDateBadge = function (record) {
  return record.date_estimated ? ' <span class="badge date-unknown" title="GPS time-of-week plus firmware commit; the calendar week is uncertain">estimated date</span>' : '';
};

// A checklist answer as logged by the GCS ("[PFC] key: value"): checkboxes as a check mark or cross, an optional item
// left empty as a dash and a required one as a warning (optional is undefined when the airframe does not define the
// item); older GCS versions logged a confirmed item without any value.
window.checklistAnswerHTML = function (answer, logged, optional) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const value = String(answer ?? '').trim();
  if (/^true$/i.test(value)) return '<span style="color:var(--ok);font-weight:600" title="Checked">✓</span>';
  if (/^false$/i.test(value)) return '<span style="color:var(--err);font-weight:600" title="Not checked">✗</span>';
  if (value) return escape(value);
  if (!/:\s*$/.test(logged || ''))
    return '<span style="color:var(--ok);font-weight:600" title="Confirmed without an answer">✓</span>';
  if (optional === undefined) return '<span class="mute" title="Left empty">–</span>';  // no airframe definition
  return optional ? '<span class="mute" title="Optional item, left empty">–</span>'
    : '<span style="color:var(--warn);font-weight:600" title="Required, but logged without an answer">!</span>';
};

window.preflightCheckHTML = function (message) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  if (!message.checklist_label) return escape(message.text);
  const help = message.checklist_help ? message.checklist_help + '\n\n' : '';
  return `<span tabindex="0" title="${escape(help)}Logged: ${escape(message.text)}">${escape(message.checklist_label)}: ${
    window.checklistAnswerHTML(message.checklist_value, message.text, !!message.checklist_optional)}</span>`;
};

// Whether the pre-flight inspection of a logbook entry is recorded (#315; app.py apply_preflight): {short, long, tip, ok}
// for a logbook cell (short), the flight page (long) and their tooltip; ok is false when it is missing.
window.LMRA_LABEL = 'Last-minute risk assessment (LMRA)';
window.PREFLIGHT_SPECIAL_HELP = 'Risks specific to this location, airspace or weather today (NOTAM, other traffic, people nearby, wind limits, ...) and how you mitigate them. Leave empty if nothing is special.';
window.preflightStatus = function (entry) {
  const status = window.preflightStatusOnly(entry);
  if (['log', 'confirmed', 'paper'].includes(entry.preflight))
    status.tip += '\nLMRA: ' + (entry.preflight_special || 'nothing special');
  return status;
};
window.preflightStatusOnly = function (entry) {
  const at = Times.date(entry.preflight_at);
  const indoor = entry.simulation && entry.simulation.detected ? 'a simulation' : 'an indoor flight';
  switch (entry.preflight) {
    case 'log': return {short: '✓', long: '✓ Checklist in the log', ok: true,
      tip: 'The pre-flight checklist ([PFC]) is in the log; one checklist covers every flight of the aircraft in that log'};
    case 'confirmed': return at
      ? {short: '✓', long: `✓ Confirmed by ${entry.preflight_by || 'a former user'}`, ok: true,
        tip: `Confirmed by ${entry.preflight_by || 'a former user'} on ${at}`}
      : {short: '✓', long: `✓ Done by ${entry.preflight_by} (PIC)`, ok: true, tip: `Done by the PIC, ${entry.preflight_by}`};
    case 'paper': return {short: '✓', long: '✓ On the paper record', ok: true, tip: 'Ticked on the paper record'};
    case 'not_needed': return {short: '–', long: 'Not needed', ok: true, tip: `Not needed for ${indoor}`};
    default: return {short: 'Not recorded', long: 'Not recorded', ok: false,
      tip: 'No pre-flight checklist in the log and not confirmed'};
  }
};

// How an operator is shown everywhere, and where a logbook entry's operator comes from (operators.py).
window.operatorLabel = o => o.name + (o.registration ? ` (${o.registration})` : '');
window.OPERATOR_SOURCE = {flight: 'set on this flight', booking: 'from the planned slot', pic: 'the operator the PIC flies for', project: 'from the project', place: 'from the takeoff place', default: 'own operator (default)'};
// Operation category and authorisation (categories.py): one select whose values are "cat:<key>" or "auth:<id>".
window.CATEGORY_SOURCE = {flight: 'set on this flight', indoor: 'indoor flight', booking: 'from the planned slot', project: 'from the project', place: 'from the takeoff place', date: 'national rules by date', default: 'OPEN (default)'};
window.CATEGORY_LABELS = {national: 'National rules (ROC / ROC-light)', open: 'OPEN', specific: 'SPECIFIC', luc: 'LUC', indoor: 'Indoor'};
window.authorisationLabel = a => a.name + (a.valid_from || a.valid_until ? ` (${a.valid_from || '…'} – ${a.valid_until || '…'})` : '');
// mayCategory (optional): {key: false} for categories this person may not choose (choices.py); an authorisation with
// may_choose false is shown disabled too, unless it is the current value.
window.categoryOptions = function (authorisations, selected, mayCategory = {}) {
  const opt = (value, label, may = true) => `<option value="${value}"${value === selected ? ' selected' : ''}${may || value === selected ? '' : ' disabled'}>${label}${may ? '' : ' (qualification needed)'}</option>`;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  return Object.entries(window.CATEGORY_LABELS).map(([key, label]) => opt('cat:' + key, label, mayCategory[key] !== false)
    + authorisations.filter(a => a.category === key).map(a => opt('auth:' + a.id, '&nbsp;&nbsp;' + esc(label + ' · ' + window.authorisationLabel(a)),
      a.may_choose !== false && mayCategory[key] !== false)).join('')).join('');
};
window.categoryValue = o => o.authorisation_id ? 'auth:' + o.authorisation_id : o.category ? 'cat:' + o.category : '';
window.categoryChoice = value => value.startsWith('auth:') ? {category: null, authorisation_id: +value.slice(5)}
  : {category: value.startsWith('cat:') ? value.slice(4) : null, authorisation_id: null};
window.categoryText = f => (f.category === 'national' ? 'National rules' : window.CATEGORY_LABELS[f.category] || 'Unknown') + (f.authorisation_name ? ' · ' + f.authorisation_name : '');

// Qualification types in groups (the type's group, set on People): groups in the order of their first type, types
// without a group last under "Other". typeOptions gives <option>s, in <optgroup>s once any type has a group.
window.typeGroups = types => {
  const groups = new Map();
  for (const t of types) {
    const name = (t.grp || '').trim();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(t);
  }
  return [...groups].sort(([a], [b]) => (a === '') - (b === '')).map(([name, list]) => ({name: name || 'Other', types: list}));
};
// Items of qualification types (a person's qualifications, each with its type's grp, in type order) under their
// group headings: head(name, items) gives a heading, body(items) the rows. Without any group: body(all items).
window.inTypeGroups = (items, head, body) => !items.some(i => (i.grp || '').trim()) ? body(items)
  : window.typeGroups(items).map(g => head(g.name, g.types) + body(g.types)).join('');
window.typeOptions = (types, option) => {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  if (!types.some(t => (t.grp || '').trim())) return types.map(option).join('');
  return window.typeGroups(types).map(g => `<optgroup label="${esc(g.name)}">${g.types.map(option).join('')}</optgroup>`).join('');
};

// Short name of an uploaded log by type; its download always contains every file of that log (.data + .log).
window.logLabel = t => ({onboard_sd: 'SD log', gcs: 'GCS log', px4_ulog: 'PX4 log', ardupilot: 'ArduPilot log',
  mavlink_tlog: 'MAVLink log', betaflight: 'Betaflight log', indiflight: 'INDIFlight log',
  blackbox: 'Blackbox log'}[t] || 'log');

// Download buttons for the logs of a flight that the MATLAB export does not cover (PX4, ArduPilot, MAVLink,
// Betaflight/INDIFlight): one per log, next to the MATLAB menu on the flight page and in the logbook.
window.logDownloadButtons = function (sources, extraClass = '') {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const seen = new Set();
  return (sources || []).filter(s => s.log_id && !['onboard_sd', 'gcs'].includes(s.log_type) && !seen.has(s.log_id)
      && seen.add(s.log_id))
    .map(s => `<a class="btn sec log-download ${extraClass}" href="/api/logs/${s.log_id}/download" download
      title="Download the original ${esc(window.logLabel(s.log_type))}${s.log_name ? ' (' + esc(s.log_name) + ')' : ''}">Download ${esc(window.logLabel(s.log_type))}</a>`)
    .join('');
};

// ZIP download of whole logs, flights and paper records, optionally with their attachments (GET /api/downloads/zip),
// or the MATLAB export with the attachments. Attachments can be gigabytes of video, so the menus show the size first
// (GET /api/downloads). sel: {logs: [ids], flights: [ids], records: [ids]}; see TECHNICAL.md, "ZIP downloads".
window.fmtBytes = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB'
  : Math.max(1, Math.ceil(n / 1e3)) + ' kB';
window.zipDownload = (() => {
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const query = sel => ['logs', 'flights', 'records'].filter(k => sel[k]?.length).map(k => `${k}=${sel[k].join(',')}`).join('&');
  const cache = new Map();  // query -> [time, promise]: pages re-render often; sizes are fetched again after a minute
  const sizes = sel => {
    const q = query(sel), hit = cache.get(q);
    if (hit && Date.now() - hit[0] < 60e3) return hit[1];
    const p = fetch('/api/downloads?' + q).then(r => r.ok ? r.json() : null).catch(() => null);
    cache.set(q, [Date.now(), p]);
    return p;
  };
  const href = (sel, attachments) => `/api/downloads/zip?${query(sel)}${attachments ? '&attachments=1' : ''}`;
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const matlabJobs = {};  // menu key -> MATLAB export status, kept while the page is open

  function closeAll(except) {  // every menu-pop of the page (also the page's own menus), but the one of `except`
    document.querySelectorAll('.menu-pop:not([hidden])').forEach(pop => {
      if (except && pop.parentNode === except) return;
      pop.hidden = true;
      pop.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', event => {
    const wrap = event.target.closest('.zip-menu');
    if (wrap && event.target.closest('[data-zip-matlab]')) {
      event.stopImmediatePropagation();  // stays open to show the progress
      startMatlab(wrap.parentNode);
      return;
    }
    const button = wrap && event.target.closest('[data-zip-menu]');
    if (!button) {
      if (!wrap) document.querySelectorAll('.zip-menu .menu-pop').forEach(pop => { pop.hidden = true; });
      return;  // a link in the menu downloads; the page closes its own menus
    }
    event.stopImmediatePropagation();  // the page's own menu handler would toggle it back
    closeAll(wrap);
    const pop = wrap.querySelector('.menu-pop');
    pop.hidden = !pop.hidden;
    button.setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden && pop.closest('.scroll')) {  // in a table's scroll box, which would cut it off: fixed, above when no room
      const r = button.getBoundingClientRect();
      Object.assign(pop.style, {position: 'fixed', left: 'auto', right: (innerWidth - r.right) + 'px', top: (r.bottom + 6) + 'px'});
      const h = pop.getBoundingClientRect().height;
      if (r.bottom + 6 + h > innerHeight && r.top - 6 - h > 0) pop.style.top = (r.top - 6 - h) + 'px';
    }
  }, true);

  // The menu of el (state in el.zipState): logs, logs + attachments and MATLAB + attachments.
  function render(el) {
    const {sel, s, key, label, buttonClass, title, matlab} = el.zipState, job = matlabJobs[key];
    const item = (attachments, text, size, tip) => `<a class="ext-item" role="menuitem" href="${href(sel, attachments)}" download
      title="${tip}">${text} <span class="mute">${fmtBytes(size)}</span></a>`;
    const mat = `MATLAB${s.attachments ? ' + ' + plural(s.attachments, 'attachment') : ''}`;
    let matItem = '';
    if (matlab) {
      if (matlab.why) {
        matItem = `<button type="button" class="ext-item" disabled title="${esc(matlab.why)}">${mat}</button>`;
      } else if (job?.status === 'ready') {
        matItem = `<a class="ext-item" role="menuitem" href="/api/matlab-exports/${job.id}/download?${query(sel)}&attachments=1" download
          title="${esc(matlab.tip)}">${mat} <span class="mute">${fmtBytes(job.size_bytes + s.attachment_bytes)}</span></a>`;
      } else {
        const busy = job?.status === 'queued' || job?.status === 'running';
        const state = job?.status === 'queued' ? 'waiting' : job?.status === 'running' ? `preparing ${Math.round(job.progress * 100)}%`
          : job?.status === 'failed' ? `<span class="warn">${esc(job.error)}</span>` : `${fmtBytes(s.attachment_bytes)} + .mat`;
        matItem = `<button type="button" class="ext-item" role="menuitem" data-zip-matlab${busy ? ' disabled' : ''}
          title="${esc(matlab.tip)}; prepared on the server first">${mat} <span class="mute">${state}</span></button>`;
      }
    }
    const old = el.querySelector('.menu-pop'), shown = !!old && !old.hidden, style = old?.getAttribute('style') || '';
    el.innerHTML = `<span class="menu-wrap zip-menu" data-key="${esc(key)}"><button type="button" class="${buttonClass}" data-zip-menu
      aria-haspopup="menu" aria-expanded="${shown}" title="${esc(title)}">${label}</button><div class="menu-pop" role="menu" style="${esc(style)}"${shown ? '' : ' hidden'}>
      ${s.logs && el.zipState.logsOnly ? item(false, plural(s.logs, 'log'), s.log_bytes, 'The whole logs of the ticked entries') : ''}
      ${s.attachments ? item(true, `${!el.zipState.logsOnly ? 'Original log + ' : s.logs ? plural(s.logs, 'log') + ' + ' : ''}${plural(s.attachments, 'attachment')}`,
        s.log_bytes + s.attachment_bytes, 'The original logs and the files attached to them, their flights and paper records (videos can be large)') : ''}
      ${matItem}
      ${!s.logs && !s.attachments ? '<button type="button" class="ext-item" disabled>Nothing to download</button>' : ''}</div></span>`;
  }

  // MATLAB + attachments: start the export (matlab.start: a fetch), then poll it until it is ready.
  async function startMatlab(el) {
    const {key, matlab} = el.zipState;
    const set = job => {
      matlabJobs[key] = job;
      document.querySelectorAll('.zip-menu').forEach(w => { if (w.dataset.key === key && w.parentNode.zipState) render(w.parentNode); });
    };
    set({status: 'queued', progress: 0});
    const r = await matlab.start();
    const d = await r.json().catch(() => ({}));
    set(r.ok ? d : {status: 'failed', error: d.error || `Export failed (HTTP ${r.status}).`});
    while (['queued', 'running'].includes(matlabJobs[key]?.status)) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const p = await fetch(`/api/matlab-exports/${matlabJobs[key].id}`);
      set(p.ok ? await p.json() : {status: 'failed', error: 'The export was lost (server restart?); try again.'});
    }
  }

  async function show(el, sel, options) {
    const key = `${options.kind}|${query(sel)}|${JSON.stringify(options.matlabKey ?? null)}`;
    if (el.zipState?.key === key && el.innerHTML) return;  // unchanged: keep the menu as it is
    el.zipState = null;
    el.dataset.pending = key;
    const s = await sizes(sel);
    if (el.dataset.pending !== key || !el.isConnected) return;  // changed meanwhile
    return {key, s};
  }

  return {
    // "With attachments ▾" beside a log's own Download button: the original log or (matlab) its MATLAB export,
    // each with the attachments of the log and its flights; nothing when there are none.
    async button(el, sel, matlab = false) {
      if (!el) return;
      const got = await show(el, sel, {kind: 'log', matlabKey: matlab});
      if (!got) return;
      if (!got.s?.attachments) { el.innerHTML = ''; return; }
      el.zipState = {sel, s: got.s, key: got.key, label: 'With attachments ▾', buttonClass: 'sec',
        title: `The log with ${plural(got.s.attachments, 'attachment')} (${fmtBytes(got.s.attachment_bytes)}) of the log and its flights, as one .zip`,
        matlab: matlab && {tip: 'The MATLAB export of the whole log (as MATLAB ▾, Whole log) with the attachments',
          start: () => fetch(`/api/logs/${sel.logs[0]}/matlab`, {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({scope: 'log'})})}};
      render(el);
    },
    // Download ▾ for a selection: the logs only, the logs with their attachments, or (sel.matlab: the logbook's MATLAB
    // entries, see MatlabExport.bulkButton; null when the selection has logs without flights) the .mat exports with them.
    async menu(el, sel) {
      if (!query(sel)) { el.innerHTML = ''; el.zipState = null; return; }
      if (!el.innerHTML) el.innerHTML = '<button type="button" disabled>Download ▾</button>';
      const got = await show(el, sel, {kind: 'selection', matlabKey: sel.matlab});
      if (!got) return;
      if (!got.s) { el.innerHTML = '<button type="button" disabled title="These entries cannot be downloaded">Download ▾</button>'; return; }
      el.zipState = {sel, s: got.s, key: got.key, label: 'Download ▾', buttonClass: '', logsOnly: true,
        title: 'Download the logs of the ticked entries as one .zip',
        matlab: 'matlab' in sel && {
          why: sel.matlab === null ? 'MATLAB of a log without flights: use MATLAB ▾ on that log'
            : !sel.matlab?.length ? 'None of the ticked flights has a Paparazzi SD or GCS log' : '',
          tip: 'The .mat exports of the ticked flights (one per log, as MATLAB ▾) with the files attached to them, their logs and paper records',
          start: () => fetch('/api/matlab-bulk', {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({entries: sel.matlab})})}};
      render(el);
    },
  };
})();

// A stored file: its name opens it in the browser when it can be viewed there (else downloads it), with a
// small download button beside a viewable one. `attrs` adds attributes such as a class or title to the name.
// Photos, videos and sound (by `filename`) open in the media viewer on the page instead of a new tab.
window.fileLink = function ({name, view, download, viewable, attrs = '', filename = ''}) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  if (!viewable) return `<a ${attrs} href="${esc(download)}" title="Download">${name}</a>`;
  const media = viewable && window.mediaKind(filename);
  return (media
    ? `<a ${attrs} href="${esc(view)}" ${window.mediaAttrs({filename, download})} title="Open ${esc(filename)}">${name}</a>`
    : `<a ${attrs} href="${esc(view)}" target="_blank" rel="noopener" title="View in a new tab">${name}</a>`)
    + `<a class="file-dl" href="${esc(download)}" title="Download" aria-label="Download">`
    + '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></a>';
};

// ---- A <datalist> option whose value is completed into the input, with an optional hint (username) next to it. Phone
// browsers show only an option's label, never its value, so the label repeats the value: "Name · hint".
window.datalistOption = (value, hint) => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const label = hint && hint !== value ? `${value} · ${hint}` : value;
  return `<option value="${esc(value)}" label="${esc(label)}"></option>`;
};

// ---- Media viewer: a link with data-media (see mediaAttrs) opens its photo, video or sound in an overlay on the page;
// the arrows (or ← →) step through the other media links in the same [data-media-group] (else the same parent).
const MEDIA_KINDS = {jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', mp4: 'video', m4v: 'video',
  mov: 'video', webm: 'video', mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', opus: 'audio'};
window.mediaKind = name => MEDIA_KINDS[String(name || '').split('.').pop().toLowerCase()] || '';
window.mediaAttrs = function ({filename, download = '', open = '', openLabel = ''}) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  return `data-media="${window.mediaKind(filename)}" data-name="${esc(filename)}"`
    + (download ? ` data-download="${esc(download)}"` : '') + (open ? ` data-open="${esc(open)}" data-open-label="${esc(openLabel)}"` : '');
};
(function () {
  let dialog, items = [], index = 0;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  function make() {
    dialog = document.createElement('dialog');
    dialog.className = 'media-viewer';
    dialog.setAttribute('aria-label', 'Media viewer');
    dialog.innerHTML = `<div class="mv-bar"><span class="mv-title"></span><span class="mv-count"></span><span class="mv-links"></span>
      <button type="button" class="mv-close" aria-label="Close">Close</button></div>
      <div class="mv-stage"></div>
      <button type="button" class="mv-nav mv-prev" aria-label="Previous">‹</button><button type="button" class="mv-nav mv-next" aria-label="Next">›</button>`;
    document.body.appendChild(dialog);
    dialog.querySelector('.mv-close').onclick = () => dialog.close();
    dialog.querySelector('.mv-prev').onclick = () => show(index - 1);
    dialog.querySelector('.mv-next').onclick = () => show(index + 1);
    dialog.addEventListener('click', event => { if (event.target === dialog || event.target.classList.contains('mv-stage')) dialog.close(); });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); }
    });
    dialog.addEventListener('close', () => { dialog.querySelector('.mv-stage').replaceChildren(); });
    // Touch: swipe left or right for the next or previous item, down to close. Not on a video's own controls (its
    // bottom strip), and not while pinching.
    let touch = null;
    const stage = dialog.querySelector('.mv-stage');
    stage.addEventListener('touchstart', event => {
      const t = event.touches[0], media = event.target.closest('video, audio');
      const onControls = media && t.clientY > media.getBoundingClientRect().bottom - 64;
      touch = event.touches.length === 1 && !onControls ? {x: t.clientX, y: t.clientY} : null;
    }, {passive: true});
    stage.addEventListener('touchend', event => {
      if (!touch || event.touches.length) { touch = null; return; }
      const t = event.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
      touch = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) show(index + (dx < 0 ? 1 : -1));
      else if (dy > 90 && dy > 1.5 * Math.abs(dx)) dialog.close();
    }, {passive: true});
  }
  function show(i) {
    if (i < 0 || i >= items.length) return;
    index = i;
    const a = items[i], kind = a.dataset.media, src = a.getAttribute('href'), name = a.dataset.name || a.textContent.trim();
    const stage = dialog.querySelector('.mv-stage');
    stage.innerHTML = kind === 'image' ? `<img src="${esc(src)}" alt="${esc(name)}">`
      : kind === 'video' ? `<video src="${esc(src)}" controls autoplay playsinline></video>`
      : `<audio src="${esc(src)}" controls autoplay></audio>`;
    const title = dialog.querySelector('.mv-title');
    title.textContent = name;
    title.title = a.title && a.title !== 'Open ' + name ? a.title : name;
    dialog.querySelector('.mv-count').textContent = items.length > 1 ? `${i + 1} / ${items.length}` : '';
    dialog.querySelector('.mv-links').innerHTML = (a.dataset.open
      ? `<a href="${esc(a.dataset.open)}">${esc(a.dataset.openLabel ? 'Open ' + a.dataset.openLabel : 'Open')}</a>` : '')
      + (a.dataset.download ? `<a href="${esc(a.dataset.download)}">Download</a>` : '');
    dialog.querySelector('.mv-prev').hidden = i === 0;
    dialog.querySelector('.mv-next').hidden = i === items.length - 1;
  }
  window.openMedia = function (link) {
    if (!dialog) make();
    const group = link.closest('[data-media-group]') || link.parentElement;
    const seen = new Set();
    items = [...group.querySelectorAll('a[data-media]')].filter(a => {
      const key = a.getAttribute('href');
      return !seen.has(key) && seen.add(key);
    });
    if (!items.includes(link)) items = [link];
    if (!dialog.open) dialog.showModal();
    show(items.findIndex(a => a.getAttribute('href') === link.getAttribute('href')));
    dialog.querySelector('.mv-close').focus();
  };
  document.addEventListener('click', event => {
    const link = event.target.closest && event.target.closest('a[data-media]');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.openMedia(link);
  });
})();

// Anyone who flies can add the operator of a new partner; resolves to the new operator, or null when cancelled.
window.newOperatorDialog = function () {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'entry-dialog';
    dialog.innerHTML = `<form><div class="dialog-header"><h2>New operator</h2></div>
      <p class="mute">The organisation whose operator registration the flights were flown under, for example a partner.</p>
      <label class="field">Name<input name="name" required maxlength="80"></label>
      <label class="field">Registration number<input name="registration" maxlength="40" placeholder="as on their registration"></label>
      <label class="field">Country<input name="country" maxlength="40"></label>
      <label class="field">Note<input name="note" maxlength="400" placeholder="e.g. authorisation flown under"></label>
      <p class="dialog-error" role="alert"></p>
      <div class="row"><button type="submit">Add operator</button> <button type="button" class="sec">Cancel</button></div></form>`;
    const form = dialog.querySelector('form');
    dialog.querySelector('button.sec').onclick = () => dialog.close();
    dialog.addEventListener('close', () => { dialog.remove(); resolve(null); });
    form.onsubmit = async event => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      const r = await fetch('/api/operators', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { form.querySelector('.dialog-error').textContent = data.error || `Could not add the operator (${r.status}).`; return; }
      resolve({...body, id: data.id, own: 0});
      dialog.close();
    };
    document.body.append(dialog);
    dialog.showModal();
  });
};
// For an operator select whose last choice is "New operator…" (value __new__): add one and select it.
window.NEW_OPERATOR_OPTION = '<option value="__new__">New operator…</option>';
window.pickNewOperator = async function (select, operators, refill, fallback = '') {
  if (select.value !== '__new__') return;
  const added = await window.newOperatorDialog();
  if (!added) { select.value = fallback; return; }
  operators.push(added);
  refill();
  select.value = String(added.id);
};

window.timingEvidenceHTML = function (timing) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  if (!timing.status) return '';
  const gps = (timing.gps_evidence || []).map(e =>
    `<div>AC ${escape(e.ac_id)}: ${escape(e.samples)} GPS samples, ${escape(e.accepted_samples)} absolute-clock samples;
    weeks ${escape(e.weeks.map(w => w.value + ' (' + w.samples + ')').join(', ') || 'missing')};
    fixes ${escape(e.fixes.map(f => f.value + ' (' + f.samples + ')').join(', ') || 'missing')};
    accepted span ${escape(e.accepted_span_s ?? 'unknown')} s, offset spread ${escape(e.offset_spread_s ?? 'unknown')} s;
    week-zero span ${escape(e.week_zero_span_s ?? 'unknown')} s, spread ${escape(e.week_zero_offset_spread_s ?? 'unknown')} s.</div>`).join('');
  const versions = (timing.firmware || []).map(v =>
    `<div>AC ${escape(v.ac_id)}: <code>${escape(v.raw)}</code>${v.dirty ? ' (local changes)' : ''}<br>
    ${escape(v.resolution)}${v.commit ? ' · ' + escape(v.commit) : ''}
    ${v.repository ? ' · ' + escape(v.repository) : ''}
    ${v.committed_at ? ' · firmware committed ' + escape(v.committed_at) : ''}
    ${v.lookup_warning ? '<div>' + escape(v.lookup_warning) + ' Re-parse this log to retry after resolving the issue/cache expiry.</div>' : ''}</div>`).join('');
  return `<br><strong>Date status: ${escape(timing.status)}</strong>
    ${timing.estimated && timing.estimate ? '<div>' + escape(timing.estimate.warning) + '</div>' : ''}
    ${timing.firmware_warning ? '<div>' + escape(timing.firmware_warning) + '</div>' : ''}
    <details><summary>Clock and firmware evidence</summary>
    <div>${escape((timing.reasons || []).join(', '))}</div>${gps}${versions}</details>`;
};

// Tags (#368): one list for all projects (GET /api/tags, loaded once per page). tagInput turns a box into chips and a
// text field that suggests existing tags; Enter or a comma adds one. In 'filter' mode only existing tags are added and
// a click on a chip switches it between "only with" (✓) and "leave out" (⊘): values are [{name, out}]. Otherwise a new
// name creates a tag when saved, and values are names (with what is still typed).
window.tagCatalog = function (refresh) {
  if (refresh || !window._tagCatalog)
    window._tagCatalog = fetch('/api/tags').then(r => r.ok ? r.json() : {tags: []}).then(d => d.tags).catch(() => []);
  return window._tagCatalog;
};
window.tagChips = function (names, hidden = []) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const hid = new Set(hidden.map(t => t.toLowerCase()));
  return (names || []).map(t => hid.has(t.toLowerCase())
    ? `<span class="tag-chip hid" title="Hidden by default">${escape(t)}</span>` : `<span class="tag-chip">${escape(t)}</span>`).join('');
};
window.tagInput = function (box, {values = [], mode = 'edit', placeholder = 'Add a tag', onchange} = {}) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const lower = s => s.toLowerCase();
  let items = values.map(v => typeof v === 'string' ? {name: v, out: false} : {...v}), catalog = [], active = -1;
  box.classList.add('tag-input');
  box.innerHTML = '<span class="tag-chips"></span><input type="text" autocomplete="off" maxlength="40"><div class="tag-sugg" role="listbox" hidden></div>';
  const chips = box.querySelector('.tag-chips'), input = box.querySelector('input'), sugg = box.querySelector('.tag-sugg');
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  const hidden = name => catalog.some(t => t.hidden && lower(t.name) === lower(name));
  const has = name => items.some(i => lower(i.name) === lower(name));
  const changed = () => { paint(); if (onchange) onchange(); };
  function paint() {
    chips.innerHTML = items.map((it, i) => `<span class="tag-chip${hidden(it.name) ? ' hid' : ''}${it.out ? ' out' : ''}" data-i="${i}"`
      + (mode === 'filter' ? ` role="button" tabindex="0" title="${it.out ? 'Leave out; click for only with' : 'Only with; click to leave out'}">${it.out ? '⊘' : '✓'} ` : '>')
      + `${escape(it.name)}<button type="button" data-x="${i}" aria-label="Remove ${escape(it.name)}">✕</button></span>`).join('');
  }
  function suggest() {
    const typed = input.value.trim(), q = lower(typed);
    const rows = catalog.filter(t => !has(t.name) && (!q || lower(t.name).includes(q))).slice(0, 8)
      .map(t => `<div role="option" data-name="${escape(t.name)}">${escape(t.name)} <span class="mute">· ${t.entries}${t.hidden ? ' · hidden by default' : ''}</span></div>`);
    if (mode !== 'filter' && q && !q.includes(',') && !catalog.some(t => lower(t.name) === q) && !has(typed))
      rows.push(`<div role="option" data-name="${escape(typed)}">New tag “${escape(typed)}”</div>`);
    sugg.innerHTML = rows.join('');
    sugg.hidden = !rows.length || document.activeElement !== input;
    active = -1;
  }
  function add(raw) {
    const name = String(raw || '').split(/\s+/).join(' ').trim();
    const known = catalog.find(t => lower(t.name) === lower(name));
    if (name && !name.includes(',') && !has(name) && (known || mode !== 'filter')) {
      items.push({name: known ? known.name : name, out: false});
      changed();
    }
    input.value = '';
    suggest();
  }
  window.tagCatalog().then(list => { catalog = list; paint(); });
  input.addEventListener('input', suggest);
  input.addEventListener('focus', suggest);
  input.addEventListener('blur', () => setTimeout(() => { sugg.hidden = true; }, 150));
  input.addEventListener('keydown', e => {
    const options = [...sugg.children];
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options.forEach((o, i) => o.classList.toggle('on', i === active));
    } else if (e.key === 'Enter' || e.key === ',') {
      if (!input.value.trim() && active < 0) return;  // Enter in an empty field submits the form
      e.preventDefault();
      add(active >= 0 ? options[active].dataset.name : mode === 'filter' && options[0] ? options[0].dataset.name : input.value);
    } else if (e.key === 'Backspace' && !input.value && items.length) { items.pop(); changed(); }
  });
  sugg.addEventListener('mousedown', e => {
    const option = e.target.closest('[data-name]');
    if (option) { e.preventDefault(); add(option.dataset.name); }
  });
  chips.addEventListener('click', e => {
    const remove = e.target.closest('[data-x]'), chip = e.target.closest('[data-i]');
    if (remove) { e.preventDefault(); items.splice(+remove.dataset.x, 1); changed(); }
    else if (chip && mode === 'filter') { items[+chip.dataset.i].out = !items[+chip.dataset.i].out; changed(); }
  });
  chips.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.i) { e.preventDefault(); e.target.click(); } });
  box.addEventListener('click', e => { if (e.target === box || e.target === chips) input.focus(); });
  paint();
  return {
    get values() {
      if (mode === 'filter') return items.map(i => ({...i}));
      const typed = input.value.split(/\s+/).join(' ').trim();
      return [...items.map(i => i.name), ...(typed && !typed.includes(',') && !has(typed) ? [typed] : [])];
    },
    set values(list) { items = list.map(v => typeof v === 'string' ? {name: v, out: false} : {...v}); input.value = ''; paint(); },
  };
};

(function () {
  const KEY = 'logdbFlightFilters';
  const PERIODS = {'30d': 'Last 30 days', '3m': 'Last 3 months', '1y': 'Last year',
    '2y': 'Last 2 years', '3y': 'Last 3 years', '5y': 'Last 5 years', all: 'All time', custom: 'Custom dates'};
  const OPERATORS = {all: 'All operators', own: 'Own operations only', other: 'Other operators only'};
  const CATEGORIES = {all: 'All categories', national: 'National rules (ROC / ROC-light)', open: 'OPEN', specific: 'SPECIFIC',
    luc: 'LUC', indoor: 'Indoor', unknown: 'Unknown category', check: 'Category to check'};
  // indoor, nonflights, nologs and unknownDates mean "shown"; by default everything is shown (the panel offers Hide
  // options). Saved selections keep their values, so a browser that hid them keeps hiding them. nologs: logs that
  // produced no flight (the Logbook lists them as rows of their own); a selection saved before it existed follows
  // nonflights, which used to include them.
  const defaults = () => ({period: '3y', from: '', to: '', indoor: true, nonflights: true, nologs: true, unknownDates: true, operator: 'all', category: 'all', tags: []});
  // tags: [{name, out}]: only entries with any tag that is not out, none that is out (#368)
  const validTags = t => Array.isArray(t) && t.length <= 20 && t.every(x => x && typeof x.name === 'string' && x.name
    && x.name.length <= 40 && !x.name.includes(',') && typeof x.out === 'boolean');
  let storageWarning = '';
  const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  function read() {
    storageWarning = '';
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return defaults();
      const value = JSON.parse(raw);
      if (!value || !Object.hasOwn(PERIODS, value.period)
          || !['from', 'to'].every(k => value[k] === '' || validDay(value[k]))
          || typeof value.indoor !== 'boolean' || typeof value.nonflights !== 'boolean'
          || (value.unknownDates !== undefined && typeof value.unknownDates !== 'boolean')
          || (value.nologs !== undefined && typeof value.nologs !== 'boolean')
          || (value.operator !== undefined && !Object.hasOwn(OPERATORS, value.operator))
          || (value.category !== undefined && !Object.hasOwn(CATEGORIES, value.category))
          || (value.tags !== undefined && !validTags(value.tags))
          || (value.from && value.to && value.from > value.to)) {
        throw new Error('Invalid saved flight filters');
      }
      return {period: value.period, from: value.from, to: value.to,
        indoor: value.indoor, nonflights: value.nonflights, nologs: value.nologs ?? value.nonflights,
        unknownDates: value.unknownDates ?? true,
        operator: value.operator ?? 'all', category: value.category ?? 'all', tags: value.tags ?? []};
    } catch (error) {
      console.warn('Could not restore flight filters:', error);
      storageWarning = 'Saved filters could not be restored. Using the default selection.';
      return defaults();
    }
  }
  let state = read();
  let boundsCache = null;
  const api = window.flightFilters = {
    defaults,
    get state() { return {...state}; },
    restore(value) {
      if (!value || !Object.hasOwn(PERIODS, value.period)
          || !['from', 'to'].every(k => value[k] === '' || validDay(value[k]))
          || ['indoor','nonflights','nologs','unknownDates'].some(k => typeof value[k] !== 'boolean')
          || !Object.hasOwn(OPERATORS, value.operator || 'all')
          || !Object.hasOwn(CATEGORIES, value.category || 'all')
          || !validTags(value.tags || [])
          || (value.from && value.to && value.from > value.to)) return false;
      state = {...value, operator: value.operator || 'all', category: value.category || 'all', tags: value.tags || []};
      paint();
      return true;
    },
  periodStart(range) {
    if (!range || range === 'all') return null;
    const start = new Date(Times.today() + 'T00:00:00Z');  // today in the zone in use; calendar arithmetic in UTC
    const n = parseInt(range, 10), unit = range.slice(-1);
    if (unit === 'd') start.setUTCDate(start.getUTCDate() - n + 1);
    else if (unit === 'm') {
      start.setUTCMonth(start.getUTCMonth() - n);
      start.setUTCDate(start.getUTCDate() + 1);
    } else {
      start.setUTCFullYear(start.getUTCFullYear() - n);
      start.setUTCDate(start.getUTCDate() + 1);
    }
    return start.toISOString().slice(0, 10);
  },
  bounds() {  // asked per flight while filtering: kept while the filters and today stay the same
    const today = Times.today();
    if (boundsCache?.state !== state || boundsCache.today !== today) boundsCache = {state, today,
      value: state.period === 'custom' ? {from: state.from, to: state.to} : {from: this.periodStart(state.period) || '', to: ''}};
    return {...boundsCache.value};
  },
  day(f) {
    return f.date_ok && f.takeoff_utc ? Times.date(f.takeoff_utc) : (f.date_override || '').slice(0, 10);
  },
  includesDate(f) {
    const {from, to} = this.bounds();
    const day = this.day(f);
    return day ? (!from || day >= from) && (!to || day <= to) : state.unknownDates;
  },
  includes(f) {
    return (state.indoor || !f.indoor)
      && (state.nonflights || (!f.simulation?.detected && !['ground', 'uncertain'].includes(f.verdict)))
      && (state.operator === 'all' || (state.operator === 'own') === (f.operator_own !== false))
      && (state.category === 'all' || (state.category === 'check' ? !!f.category_check
        : state.category === 'unknown' ? !f.category : f.category === state.category))
      && this.includesTags(f)
      && this.includesDate(f);
  },
  // only with any of the tags that are not out, none that is out; a tag hidden by default only when asked for
  includesTags(f) {
    const own = new Set((f.tags || []).map(t => t.toLowerCase()));
    const only = state.tags.filter(t => !t.out).map(t => t.name.toLowerCase());
    return (!only.length || only.some(t => own.has(t))) && !state.tags.some(t => t.out && own.has(t.name.toLowerCase()))
      && (f.tags_hidden || []).every(t => only.includes(t.toLowerCase()));
  },
  logs(logs, allFlights, shownFlights) {
    const ids = new Set(shownFlights.flatMap(f => f.log_ids || []));
    const flightIds = new Set(allFlights.flatMap(f => f.log_ids || []));
    return logs.filter(l => ids.has(l.id) || (state.nologs && l.status === 'done'
      && l.num_flights === 0 && !flightIds.has(l.id) && this.includesTags(l)  // its upload tags (#396)
      && this.includesDate({takeoff_utc: l.start_utc, date_ok: l.date_ok, date_override: l.date_override})));
  },
  params() {
    const {from, to} = this.bounds();
    return new URLSearchParams({from, to, indoor: state.indoor ? '1' : '0',
      nonflights: state.nonflights ? '1' : '0', unknown_dates: state.unknownDates ? '1' : '0', operator: state.operator,
      category: state.category, tags: state.tags.filter(t => !t.out).map(t => t.name).join(','),
      not_tags: state.tags.filter(t => t.out).map(t => t.name).join(',')});
  },
  periodLabel() {
    return state.period === 'custom' ? `${state.from || 'Any date'} – ${state.to || 'Any date'}`
      : PERIODS[state.period];
  },
  summary() {
    return `${this.periodLabel()} · Indoor/no-GPS ${state.indoor ? 'shown' : 'hidden'} · Non-flights ${state.nonflights ? 'shown' : 'hidden'} · Logs without flights ${state.nologs ? 'shown' : 'hidden'} · Unknown dates ${state.unknownDates ? 'shown' : 'hidden'}`
      + (state.operator === 'all' ? '' : ` · ${OPERATORS[state.operator]}`)
      + (state.category === 'all' ? '' : ` · ${CATEGORIES[state.category]}`)
      + (state.tags.length ? ' · Tags ' + state.tags.map(t => (t.out ? '⊘' : '✓') + t.name).join(' ') : '');
  },
};

  function changed() {
    paint();
    window.dispatchEvent(new Event('flightfilterschange'));
  }
  function paint() {
    const button = document.getElementById('flightFiltersButton');
    if (!button) return;
    const extra = Number(!state.indoor) + Number(!state.nonflights) + Number(!state.nologs) + Number(!state.unknownDates) + Number(state.operator !== 'all') + Number(state.category !== 'all') + Number(state.tags.length > 0);
    // a funnel icon, then the period and how many other filters are changed (the full summary is the tooltip)
    button.innerHTML = '<svg class="filter-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
      + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>'
      + `<span class="filter-label">Flight filters · ${api.periodLabel()}${extra ? ' · +' + extra : ''} ▾</span>`;
    button.setAttribute('aria-label', 'Flight filters: ' + api.summary());
    button.title = api.summary();
    document.getElementById('flightFiltersNotice').textContent = storageWarning;
  }
  // Hidden while there is nothing in the user's logbook (logdbLogbook, set from /api/me): nothing to filter.
  function showFlightFilters() {
    const wrapper = document.getElementById('flightFiltersMenu');
    let empty = false;
    try { empty = localStorage.getItem('logdbLogbook') === '0'; } catch (e) {}
    if (wrapper) wrapper.hidden = empty;
    document.querySelector('body > header')?.classList.toggle('has-flight-filters', !!wrapper && !empty);
  }
  window.showFlightFilters = showFlightFilters;
  function mount() {
    const nav = document.getElementById('nav');
    if (!nav || /^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) return;
    const wrapper = document.createElement('div');
    wrapper.id = 'flightFiltersMenu';
    wrapper.innerHTML = `<button type="button" id="flightFiltersButton" aria-expanded="false" aria-controls="flightFiltersPanel"></button>
      <form id="flightFiltersPanel" hidden aria-label="Flight filters">
        <div class="filter-heading"><strong>Flight filters</strong><button type="button" id="flightFiltersReset">Reset</button></div>
        <div class="filter-grid">
        <label class="filter-field">${Times.head('Period')}<select name="period">${Object.entries(PERIODS).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
        <div class="filter-field" title="✓ only entries with this tag; ⊘ leave them out. Click a tag to switch.">Tags<div id="flightFiltersTags"></div></div>
        <div class="filter-dates" hidden>
          <label class="filter-field">From<input type="date" name="from"></label>
          <label class="filter-field">To<input type="date" name="to"></label>
        </div>
        </div>
        <div class="filter-options">
          <label><input type="checkbox" name="indoor"> Hide indoor / no-GPS flights</label>
          <label title="Ground runs, uncertain flights and simulations"><input type="checkbox" name="nonflights"> Hide non-flights</label>
          <label title="Parsed logs that produced no flight"><input type="checkbox" name="nologs"> Hide logs without flights</label>
          <label><input type="checkbox" name="unknownDates"> Hide unknown dates</label>
        </div>
        <details class="filter-more"><summary>More filters</summary><div class="filter-grid">
          <label class="filter-field">Operator<select name="operator">${Object.entries(OPERATORS).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
          <label class="filter-field">Category<select name="category">${Object.entries(CATEGORIES).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
        </div></details>
        <details class="filter-help"><summary>Help</summary>
          <p>Non-flights are ground runs, uncertain flights and simulations; uncertain flights are marked (?). Logs that produced no flight have a filter of their own: the Logbook lists them as rows marked "no flight", with their log number. Edit flight on the flight page confirms a flight as a flight or not a flight.</p>
          <p>Records without a known date are shown alongside the selected period unless Hide unknown dates is ticked. Other visibility filters still apply.</p>
          <p>Own operations are flights under our own operator registration: use them for operator reporting. Pilot experience counts all operators.</p>
          <p>Category: the rules a flight was flown under. Before 2021 that was national rules (ROC / ROC-light); since then OPEN or SPECIFIC under an operational authorisation. To check: SPECIFIC without an authorisation, or flown outside its validity.</p>
          <p>Tags: ✓ shows only entries with any of these tags, ⊘ leaves entries with the tag out; click a tag to switch. Entries with a tag that is hidden by default (dashed) are left out of the logbook and totals until you add that tag with ✓.</p>
          <p>Shared across flight overviews in this browser. Changing pages keeps these settings.</p>
        </details>
        <p id="flightFiltersNotice" role="status"></p>
        <div class="filter-actions"><button type="button" id="flightFiltersCancel">Cancel</button><button type="submit">Apply filters</button></div>
      </form>`;
    nav.after(wrapper);
    document.body.querySelector('header').classList.add('has-flight-filters');
    showFlightFilters();
    const button = wrapper.querySelector('#flightFiltersButton'), form = wrapper.querySelector('form');
    const fields = form.elements;
    const tagField = window.tagInput(form.querySelector('#flightFiltersTags'), {mode: 'filter', placeholder: 'Any tag'});
    // Operator and category, less used: under More filters, open when one is set, its title then says which
    const more = form.querySelector('.filter-more');
    function syncMore(open) {
      const set = [fields.operator.value !== 'all' && OPERATORS[fields.operator.value],
        fields.category.value !== 'all' && CATEGORIES[fields.category.value]].filter(Boolean);
      more.querySelector('summary').textContent = 'More filters' + (set.length ? ' · ' + set.join(' · ') : '');
      if (open) more.open = set.length > 0;
    }
    fields.operator.addEventListener('change', () => syncMore(false));
    fields.category.addEventListener('change', () => syncMore(false));
    function syncDates() {
      const custom = fields.period.value === 'custom';
      form.querySelector('.filter-dates').hidden = !custom;
      fields.from.disabled = fields.to.disabled = !custom;
      fields.to.setCustomValidity('');
    }
    function fill(value) {
      for (const key of ['period', 'from', 'to', 'operator', 'category']) fields[key].value = value[key];
      for (const key of ['indoor', 'nonflights', 'nologs', 'unknownDates']) fields[key].checked = !value[key];  // ticked = hidden
      tagField.values = value.tags || [];
      syncMore(true);
      syncDates();
    }
    function close(focus = false) {
      form.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (focus) button.focus();
    }
    button.onclick = () => {
      if (!form.hidden) { close(); return; }
      fill(state);
      form.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      const rect = button.getBoundingClientRect();
      const width = form.offsetWidth;
      form.style.left = `${Math.max(12, Math.min(rect.right - width, innerWidth - width - 12))}px`;
      form.style.top = `${rect.bottom + 8}px`;
      form.style.maxHeight = `${Math.max(120, innerHeight - rect.bottom - 20)}px`;
      fields.period.focus();
    };
    fields.period.onchange = () => {
      if (fields.period.value === 'custom' && !fields.from.value && !fields.to.value) {
        const bounds = api.bounds();
        fields.from.value = bounds.from;
        fields.to.value = bounds.to || Times.today();
      }
      syncDates();
    };
    fields.from.oninput = fields.to.oninput = () => fields.to.setCustomValidity('');
    wrapper.querySelector('#flightFiltersReset').onclick = () => fill(defaults());
    wrapper.querySelector('#flightFiltersCancel').onclick = () => close(true);
    form.onsubmit = event => {
      event.preventDefault();
      const custom = fields.period.value === 'custom';
      if (custom && fields.from.value && fields.to.value && fields.from.value > fields.to.value) {
        fields.to.setCustomValidity('The end date must be on or after the start date.');
        fields.to.reportValidity();
        return;
      }
      state = {period: fields.period.value, from: custom ? fields.from.value : '', to: custom ? fields.to.value : '',
        indoor: !fields.indoor.checked, nonflights: !fields.nonflights.checked, nologs: !fields.nologs.checked, unknownDates: !fields.unknownDates.checked,
        operator: fields.operator.value, category: fields.category.value, tags: tagField.values};
      try { localStorage.setItem(KEY, JSON.stringify(state)); storageWarning = ''; }
      catch (error) {
        console.warn('Could not save flight filters:', error);
        storageWarning = 'Filters are active here but could not be saved for other pages in this browser.';
      }
      changed();
      if (!storageWarning) close(true);
    };
    // the path as dispatched: a chip that redraws itself on click is no longer inside the panel afterwards
    document.addEventListener('click', event => { if (!event.composedPath().includes(wrapper)) close(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !form.hidden) close(true); });
    window.addEventListener('resize', () => close());
    window.addEventListener('storage', event => {
      if (event.key === KEY || event.key === null) { state = read(); close(); changed(); }
    });
    paint();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();

// "Edit <item>" on an item page (/projects/<id>, /aircraft/<id>, /locations/<id>) opens its Edit dialog right there
// (edit-dialogs.js), as the Edit button of a list row does over the list (/people/<id>: admin tabs with their own Edit
// buttons, person-dialog.js); old links to the list with ?open=,
// ?place=, ?edit_project=, ?edit_person= or ?edit=1 open the item page (the list pages redirect them).

(function () {
  const filters = window.flightFilters;
  const filterKeys = {period:'period', from:'from', to:'to', indoor:'indoor',
    nonflights:'nonflights', nologs:'nologs', unknownDates:'unknown_dates', operator:'operator', category:'category'};
  const filterParams = [...Object.values(filterKeys), 'tags', 'not_tags'];
  const integer = (value, fallback, min = 1) => /^\d+$/.test(value || '')
    && Number.isSafeInteger(+value) && +value >= min ? +value : fallback;
  window.viewState = {
    integer,
    restoring:false,
    // usesFilters: the page lists flights with the flight filters, which it then keeps in its URL (only the values
    // that differ from the defaults) and in its history entries; other pages keep none of them in the URL
    setup(read, write, redraw, {usesFilters = false} = {}) {
      const api = this;
      let pendingScroll = history.state?.viewScroll;
      const restore = () => {
        const params = new URLSearchParams(location.search);
        if (usesFilters && filterParams.some(param => params.has(param))) {
          const value = filters.defaults();  // a filter left out of the URL has its default value
          for (const [key, param] of Object.entries(filterKeys)) {
            if (!params.has(param)) continue;
            value[key] = typeof value[key] === 'boolean' ? params.get(param) !== '0' : params.get(param) || '';
          }
          const list = param => (params.get(param) || '').split(',').filter(Boolean);
          value.tags = [...list('tags').map(name => ({name, out: false})), ...list('not_tags').map(name => ({name, out: true}))];
          if (!filters.restore(value)) console.warn('Invalid URL flight filters; keeping current filters');
        } else if (usesFilters && history.state?.viewFilters) filters.restore(history.state.viewFilters);
        read(params, history.state?.viewExtra || {});
      };
      const saveScroll = () => history.replaceState({...history.state, viewScroll:[scrollX, scrollY]}, '');
      api.save = (push = false) => {
        if (api.restoring) return;
        const params = new URLSearchParams(location.search);
        const extra = write(params) || {};
        const state = filters.state, defaults = filters.defaults();
        for (const [key, param] of Object.entries(filterKeys)) {
          const value = state[key];
          if (!usesFilters || value === defaults[key]) params.delete(param);
          else params.set(param, typeof value === 'boolean' ? (value ? '1' : '0') : value);
        }
        for (const [param, out] of [['tags', false], ['not_tags', true]]) {  // tags as comma-separated names
          const names = (state.tags || []).filter(t => t.out === out).map(t => t.name);
          if (usesFilters && names.length) params.set(param, names.join(',')); else params.delete(param);
        }
        const viewFilters = usesFilters ? state : undefined;
        const url = location.pathname + (params.size ? '?' + params : '') + location.hash;
        if (push && url !== location.pathname + location.search + location.hash) {
          saveScroll();
          history.pushState({viewExtra:extra, viewFilters}, '', url);
        } else history.replaceState({...history.state, viewExtra:extra, viewFilters}, '', url);
      };
      api.ready = () => {
        api.save();
        if (pendingScroll) {
          const target = pendingScroll;
          pendingScroll = null;
          setTimeout(() => scrollTo(...target), 0);
        }
      };
      restore();
      api.save();
      document.addEventListener('click', event => {
        if (event.target.closest('a[href]')) { api.save(); saveScroll(); }
      }, true);
      window.addEventListener('pagehide', saveScroll);
      window.addEventListener('pageshow', event => {
        if (event.persisted && history.state?.viewScroll) {
          const target = history.state.viewScroll;
          setTimeout(() => scrollTo(...target), 0);
        }
      });
      window.addEventListener('popstate', () => {
        api.restoring = true;
        pendingScroll = history.state?.viewScroll || [0, 0];
        restore();
        redraw();
        api.restoring = false;
        api.save();
      });
      history.scrollRestoration = 'manual';
    },
    set(params, key, value, defaultValue = '') {
      if (String(value) === String(defaultValue)) params.delete(key);
      else params.set(key, String(value));
    },
    // Rows per page, the same on every list: 20 by default.
    ROW_SIZES: [20, 50, 100, 200],
    rowSize(value) { return this.ROW_SIZES.includes(+value) ? +value : this.ROW_SIZES[0]; },
    // The foot of a list: "Rows per page" and the pages, in an empty element (hidden while everything fits on one
    // page of the smallest size). changeSize(size) is called with the chosen size; the caller goes back to page 1.
    rowsPager(el, page, size, total, changePage, changeSize) {
      el.classList.add('rows-pager');
      if (!el.querySelector(':scope > select')) {
        el.innerHTML = `<span class="mute">Rows per page</span><select aria-label="Rows per page">${this.ROW_SIZES.map(n =>
          `<option>${n}</option>`).join('')}</select><div class="navigation-pages"></div>`;
        el.querySelector('select').onchange = e => el._changeSize(+e.target.value);
      }
      el._changeSize = changeSize;
      el.querySelector(':scope > select').value = String(size);
      el.hidden = total <= this.ROW_SIZES[0] && size === this.ROW_SIZES[0];
      this.pager(el.querySelector('.navigation-pages'), page, size, total, changePage);
    },
    pager(el, page, size, total, change) {
      const last = Math.max(1, Math.ceil(total / size));
      const current = Math.min(last, page + 1);
      const signature = `${current}:${size}:${total}`;
      if (el.dataset.pageState === signature && el.contains(document.activeElement)) return;
      el.dataset.pageState = signature;
      const numbers = [...new Set([1, last, ...Array.from({length:5}, (_, i) => current + i - 2)])]
        .filter(n => n >= 1 && n <= last).sort((a,b) => a-b);
      el.innerHTML = `<button type="button" class="page-step" aria-label="Previous page" title="Previous page" data-page="${current-1}"${current === 1 ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button>` +
        numbers.map((n,i) => `${i && n > numbers[i-1]+1 ? '<span>…</span>' : ''}` +
          (n === current
            ? `<input type="number" aria-label="Current page — type a page number" aria-current="page" title="Current page — type a page number (1–${last})" min="1" max="${last}" value="${current}" required>`
            : `<button type="button" class="page-number" aria-label="Page ${n}" data-page="${n}">${n}</button>`)).join('') +
        `<button type="button" class="page-step" aria-label="Next page" title="Next page" data-page="${current+1}"${current === last ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
        <span class="mute">${total ? (current-1)*size+1 : 0}–${Math.min(current*size,total)} of ${total}</span>`;
      el.querySelectorAll('button').forEach(b => { b.onclick = () => change(+b.dataset.page - 1); });
      const input = el.querySelector('input');
      const choosePage = () => {
        if (input.reportValidity() && +input.value !== current) change(+input.value - 1);
      };
      input.onfocus = () => input.select();
      input.onchange = choosePage;
      input.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); choosePage(); }
        if (event.key === 'Escape') { input.value = current; input.blur(); }
      };
    },
  };
})();

(function () {
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.type = 'image/svg+xml';
  icon.href = '/favicon.svg?v=2';  // bump when the icon changes; browsers cache it hard
  document.head.appendChild(icon);

  try {
    if (localStorage.getItem('logdbNight') === '1')
      document.documentElement.classList.add('night');
  } catch (e) {}
  window.toggleNight = function () {
    const root = document.documentElement;
    root.classList.toggle('night');
    try { localStorage.setItem('logdbNight', root.classList.contains('night') ? '1' : '0'); } catch (e) {}
    window.dispatchEvent(new Event('nightchange'));
  };

  const ADMIN_KEY = 'logdbAdmin';
  const TRAINING_KEY = 'logdbTraining';
  const DOCUMENTS_KEY = 'logdbDocuments';
  const SAFETY_KEY = 'logdbSafety';
  const UPLOAD_KEY = 'logdbCanUpload';
  const MODULE_NAV_KEY = 'logdbModuleNav';
  const LOGBOOK_KEY = 'logdbLogbook';  // '0': nothing in this user's logbook yet (no log or paper record in their projects)  // menu entries of optional modules (LOGDB_MODULES), from /api/me
  // There is no Edit mode any more (UI rule): every page offers its changes per item. Forget the old setting.
  try { localStorage.removeItem('logdbEdit'); } catch (e) {}
  // Menu: Home · Logbook · Agenda (module) · Training · Safety (each when enabled) · Directory ▾ (People … Logs, Statistics); Upload logs and the name menu on the right.
  // With nothing in the logbook yet: Home · Projects · …, with Logbook under Directory (above Logs) and no flight filters.
  const DIRECTORY = [['/people', 'People'], ['/aircraft', 'Aircraft'], ['/projects', 'Projects'], ['/locations', 'Locations'],
    ['/documents', 'Documents'],  // only when LOGDB_DOCUMENTS is on (see paintNav)
    null, ['/logs', 'Logs'], ['/stats', 'Statistics'], ['/audit', 'Audit log', 'admin']];  // 'admin': administrators only

  function cachedAdmin() {
    try { return localStorage.getItem(ADMIN_KEY) === '1'; } catch (e) { return false; }
  }
  function setCachedAdmin(on) {
    try { localStorage.setItem(ADMIN_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function cachedTraining() {
    try { return localStorage.getItem(TRAINING_KEY) === '1'; } catch (e) { return false; }
  }
  function setCachedTraining(on) {
    try { localStorage.setItem(TRAINING_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function cachedDocuments() {
    try { return localStorage.getItem(DOCUMENTS_KEY) === '1'; } catch (e) { return false; }
  }
  function cachedLogbook() {  // unknown (not signed in yet): the full menu
    try { return localStorage.getItem(LOGBOOK_KEY) !== '0'; } catch (e) { return true; }
  }
  function cachedSafety() {
    try { return localStorage.getItem(SAFETY_KEY) === '1'; } catch (e) { return false; }
  }
  function cachedModuleNav() {
    try {
      const items = JSON.parse(localStorage.getItem(MODULE_NAV_KEY) || '[]');
      return Array.isArray(items) ? items.filter(i => i && typeof i.href === 'string' && i.href.startsWith('/')) : [];
    } catch (e) { return []; }
  }
  function currentTab() {
    const p = location.pathname;
    for (const item of cachedModuleNav())
      if (p === item.href || p.startsWith(item.href + '/')) return item.href;
    if (p === '/logbook' || p === '/review' || p.startsWith('/flight/') || p.startsWith('/historical/')) return '/';
    if (p === '/home') return '/home';
    if (p === '/training' || p.startsWith('/training/')) return '/training';
    if (p === '/documents') return '/documents';
    if (p === '/safety' || p.startsWith('/safety/')) return '/safety';
    for (const [tab] of DIRECTORY.filter(Boolean))
      if (p === tab || p.startsWith(tab + '/')) return tab;
    if (p === '/' || p === '') return '/';
    return '';
  }

  // A small menu panel under its button: fixed position (so a scrolling header does not clip it), closes on a click
  // elsewhere, Escape or a choice.
  let openMenu = null;
  function closeMenu() {
    if (!openMenu) return;
    openMenu.panel.hidden = true;
    openMenu.button.setAttribute('aria-expanded', 'false');
    openMenu = null;
  }
  function bindMenu(button, panel, alignRight) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = e => {
      e.stopPropagation();
      if (openMenu && openMenu.panel === panel) { closeMenu(); return; }
      closeMenu();
      const r = button.getBoundingClientRect();
      panel.hidden = false;
      panel.style.top = `${r.bottom + 2}px`;
      panel.style.left = alignRight ? `${Math.max(8, r.right - panel.offsetWidth)}px`
        : `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - panel.offsetWidth - 8))}px`;  // kept on screen
      button.setAttribute('aria-expanded', 'true');
      openMenu = {button, panel};
      panel.querySelector('a, button')?.focus();
    };
    panel.addEventListener('click', e => { if (e.target.closest('a, button')) closeMenu(); });
  }
  document.addEventListener('click', e => { if (openMenu && !openMenu.panel.contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openMenu) { const b = openMenu.button; closeMenu(); b.focus(); }
  });
  window.addEventListener('resize', closeMenu);

  function paintNav() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    const here = currentTab();
    const tab = (href, label) => `<a href="${href}"${href === here ? ' class="cur" aria-current="page"' : ''}>${label}</a>`;
    const modules = cachedModuleNav();
    const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
    // module entries: tabs after Safety; Directory entries after the built-in reference lists (before Logs)
    const logbook = cachedLogbook();
    const directory = DIRECTORY.filter(item => !item || (item[0] !== '/documents' || cachedDocuments()) && (item[2] !== 'admin' || cachedAdmin())
      && (item[0] !== '/projects' || logbook));
    if (!logbook) directory.splice(directory.indexOf(null) + 1, 0, ['/', 'Logbook']);
    const extra = modules.filter(m => m.place === 'directory').map(m => [escape(m.href), escape(m.label)]);
    directory.splice(directory.indexOf(null), 0, ...extra);
    const inDirectory = directory.some(item => item && item[0] === here);
    // what people use daily first; the reference lists, Documents, Logs and Statistics under Directory. Module tabs
    // follow the tab they name (after), else come after Safety (the agenda: Agenda after Logbook).
    const tabs = [['/home', 'Home'], logbook ? ['/', 'Logbook'] : ['/projects', 'Projects'], ...(cachedTraining() ? [['/training', 'Training']] : []),
      ...(cachedSafety() ? [['/safety', 'Safety']] : [])];
    for (const m of modules.filter(m => m.place === 'main')) {
      const at = m.after ? tabs.findIndex(t => t[0] === m.after) : -1;
      tabs.splice(at < 0 ? tabs.length : at + 1, 0, [escape(m.href), escape(m.label)]);
    }
    nav.innerHTML = tabs.map(([href, label]) => tab(href, label)).join('')
      + `<button type="button" class="nav-drop${inDirectory ? ' cur' : ''}" id="directoryBtn">Directory ▾</button>`;
    let panel = document.getElementById('directoryMenu');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'directoryMenu';
      panel.className = 'menu-panel';
      panel.setAttribute('role', 'menu');
      panel.hidden = true;
      document.body.appendChild(panel);
    }
    panel.innerHTML = directory.map(item => item
      ? `<a href="${item[0]}" role="menuitem"${item[0] === here ? ' class="cur" aria-current="page"' : ''}>${item[1]}</a>` : '<hr>').join('');
    bindMenu(document.getElementById('directoryBtn'), panel, false);
  }

  // The right side of the header: Download logs, Upload logs, Edit and a name menu (My account, Night mode, Times, Sign out). Pages keep
  // their #who element (they set the name); the old Night and Sign out buttons are folded into the menu.
  function paintActions() {
    const night = document.getElementById('nightBtn');
    const who = document.getElementById('who');
    if (!night || document.getElementById('headerActions')) return;
    const right = night.parentElement;
    const actions = document.createElement('span');
    actions.id = 'headerActions';
    actions.className = 'header-actions';
    actions.innerHTML = `<button type="button" id="downloadBtn" title="Download logs by flight number from Python or MATLAB">⬇<span class="upload-label"> Download logs</span></button>
      <button type="button" id="uploadBtn" title="Upload logs, zips or folders, and photos, videos or documents for your flights (or drop them on the page)">⬆<span class="upload-label"> Upload</span></button>
      <button type="button" id="userMenuBtn"></button>`;
    const nameButton = actions.querySelector('#userMenuBtn');
    if (who) { who.style.cssText = ''; who.onclick = null; nameButton.append(who); }
    nameButton.append(' ▾');
    // A page that does not set its #who (e.g. a module's page) still shows the name: filled from /api/me
    const name = who || nameButton.insertBefore(document.createElement('span'), nameButton.firstChild);
    if (!name.textContent.trim()) fetch('/api/me').then(r => r.ok ? r.json() : null).then(d => {
      if (d && d.user && !name.textContent.trim()) name.textContent = (d.user.display_name || d.user.username) + (d.user.is_admin ? ' (admin)' : '');
    }).catch(() => {});
    right.replaceChildren(actions);
    const panel = document.createElement('div');
    panel.id = 'userMenu';
    panel.className = 'menu-panel';
    panel.setAttribute('role', 'menu');
    panel.hidden = true;
    panel.innerHTML = `<a href="/account" role="menuitem">My account</a>
      <button type="button" role="menuitem" id="nightBtn"><span class="when-day">Night mode</span><span class="when-night">Day mode</span></button>
      <div class="times-switch" role="group" aria-label="Times"><span>Times</span><span class="seg">
        <button type="button" role="menuitemradio" data-utc="0" aria-checked="${!Times.utc()}">Local</button><button type="button"
          role="menuitemradio" data-utc="1" aria-checked="${Times.utc()}">UTC</button></span></div>
      <div class="times-zone">Local: ${String(Times.browserZone()).replace(/[&<>"']/g, '')}</div>
      <hr><button type="button" role="menuitem" id="signOutBtn">Sign out</button>`;
    document.body.appendChild(panel);
    panel.querySelector('#nightBtn').onclick = () => window.toggleNight();
    panel.querySelector('#signOutBtn').onclick = () => window.logout();
    panel.querySelectorAll('.times-switch [data-utc]').forEach(b => b.onclick = () => {
      if ((b.dataset.utc === '1') !== Times.utc()) Times.set(b.dataset.utc === '1');
    });
    bindMenu(nameButton, panel, true);
    actions.querySelector('#uploadBtn').onclick = () => window.openUpload();
    actions.querySelector('#downloadBtn').onclick = () => window.openDownload();
    paintUpload();
  }
  // Only users who may add logs (admins, project members with add or full access) see Upload logs.
  function canUpload() {
    try { return localStorage.getItem(UPLOAD_KEY) !== '0'; } catch (e) { return true; }
  }
  function paintUpload() {
    const btn = document.getElementById('uploadBtn');
    if (btn) btn.hidden = !canUpload();
  }

  // The upload dialog lives in /upload.js, loaded the first time it is needed (button or files dropped on a page).
  let uploadScript = null;
  window.openUpload = function (dropEvent) {
    if (!uploadScript) uploadScript = new Promise((ok, fail) => {
      const tag = document.createElement('script');
      tag.src = '/upload.js';
      tag.onload = ok;
      tag.onerror = fail;
      document.head.appendChild(tag);
    });
    return uploadScript.then(() => window.LogUpload.open(dropEvent));
  };
  // The download dialog (Python and MATLAB examples) lives in /download.js, loaded the first time it is opened.
  let downloadScript = null;
  window.openDownload = function () {
    if (!downloadScript) downloadScript = new Promise((ok, fail) => {
      const tag = document.createElement('script');
      tag.src = '/download.js';
      tag.onload = ok;
      tag.onerror = () => { downloadScript = null; fail(); };
      document.head.appendChild(tag);
    });
    return downloadScript.then(() => window.LogDownload.open());
  };

  // Copy to the clipboard, also without the clipboard API (plain http): select the text in a temporary field.
  window.copyText = async function (text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const field = Object.assign(document.createElement('textarea'), {value: text});
      document.body.append(field); field.select();
      const ok = document.execCommand('copy'); field.remove();
      return ok;
    }
  };
  // A small copy button: copyButton('1234', 'flight number 1234'). Its click is handled here, before row handlers
  // (a click on it does not expand a row or follow a link); it shows ✓ for a moment.
  const attr = v => String(v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  window.copyButton = (text, what) => {
    const value = attr(text), label = attr(what || text);
    return `<button type="button" class="copy-btn" data-copy="${value}" title="Copy ${label}" aria-label="Copy ${label}">⧉</button>`;
  };
  document.addEventListener('click', async e => {
    const btn = e.target.closest?.('[data-copy]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const text = btn.dataset.copy;
    if (!await window.copyText(text)) { prompt('Copy:', text); return; }
    btn.classList.add('copied');
    const old = btn.dataset.copyLabel || btn.textContent;
    btn.dataset.copyLabel = old;
    btn.textContent = btn.classList.contains('copy-text') ? 'Copied' : '✓';
    clearTimeout(btn.copyTimer);
    btn.copyTimer = setTimeout(() => { btn.textContent = old; btn.classList.remove('copied'); delete btn.dataset.copyLabel; }, 1500);
  }, true);

  // Dropping files anywhere on a page opens the upload dialog with them (pages with their own drop zones handle theirs).
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const uploadShown = () => { const b = document.getElementById('uploadBtn'); return b && !b.hidden; };
  document.addEventListener('dragover', e => {
    if (hasFiles(e) && !e.defaultPrevented && uploadShown()) e.preventDefault();
  });
  document.addEventListener('drop', e => {
    if (!hasFiles(e) || e.defaultPrevented || !uploadShown()) return;
    e.preventDefault();
    window.openUpload(e);
  });

  function paintVersion(version) {
    let footer = document.getElementById('webuiVersion');
    if (!footer) {
      footer = document.createElement('footer');
      footer.id = 'webuiVersion';
      document.body.appendChild(footer);
    }
    const link = document.createElement('a');
    const repo = 'https://github.com/tudelft/paparazzi_log_parsing';
    link.href = version?.commit ? `${repo}/commit/${version.commit}` : repo;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const release = version?.tag ? version.tag.replace(/^webui-/, '') : '';
    const ahead = version?.commits_since_tag
      ? ` + ${version.commits_since_tag} commit${version.commits_since_tag === 1 ? '' : 's'}` : '';
    link.textContent = version?.commit
      ? `Web UI · ${release ? release + ahead + ' · ' : ''}${version.commit.slice(0, 8)}${version.modified ? ' (modified)' : ''}`
      : 'GitHub · Web UI version unavailable';
    link.title = version?.commit
      ? `Running revision: ${version.commit}${version.modified ? ' with local tracked changes' : ''}. Recorded at server startup. View on GitHub.`
      : 'The running revision could not be determined. Open the project on GitHub.';
    // The configured logos (LOGDB_FOOTER_LOGOS, day and night versions; theme.css shows one) and text, above the version.
    const brand = document.createElement('div');
    brand.className = 'brand';
    for (const item of SITE.footer_logos || []) {
      const holder = document.createElement(item.href ? 'a' : 'span');
      if (item.href) Object.assign(holder, {href: item.href, target: '_blank', rel: 'noopener noreferrer', title: item.href});
      holder.className = 'logo-' + item.name;
      holder.append(logoImg(item.name, 'day'), logoImg(item.night, 'night'));
      brand.append(holder);
    }
    const credit = document.createElement('div');
    credit.textContent = (SITE.footer_text || SITE.name) + ' · ';
    credit.append(link);
    footer.replaceChildren(...(brand.childElementCount ? [brand] : []), credit);
  }

  // A logo at a whole-pixel width (its CSS height times the file's aspect ratio, rounded): a fractional width blurs the
  // edges of a small logo on a standard-resolution screen.
  function logoImg(name, cls) {
    const img = document.createElement('img');
    img.alt = '';
    if (cls) img.className = cls;
    img.addEventListener('load', () => {
      const height = parseFloat(getComputedStyle(img).height);
      if (height && img.naturalWidth && img.naturalHeight)
        img.style.width = Math.round(height * img.naturalWidth / img.naturalHeight) + 'px';
      snapLogos();
    });
    img.src = `/logos/${encodeURIComponent(name)}.svg`;
    return img;
  }

  // Centring can still put the footer logos half a pixel off; shift them onto the screen's pixel grid.
  function snapLogos() {
    const brand = document.querySelector('#webuiVersion .brand');
    if (!brand) return;
    brand.style.transform = '';
    const dpr = window.devicePixelRatio || 1;
    const left = brand.firstElementChild ? brand.firstElementChild.getBoundingClientRect().left * dpr : 0;
    const shift = (Math.round(left) - left) / dpr;
    if (Math.abs(shift) > 0.01) brand.style.transform = `translateX(${shift}px)`;
  }
  window.addEventListener('resize', snapLogos);

  // While an administrator views the site as someone else (LOGDB_VIEW_AS): a band above the header on every page.
  function paintViewAs(by, user) {
    document.getElementById('viewAsBar')?.remove();
    if (!by || !user) return;
    const bar = document.createElement('div');
    bar.id = 'viewAsBar';
    bar.setAttribute('role', 'status');
    const who = document.createElement('span');
    who.innerHTML = 'Viewing as <b></b>: you see and change everything as this person.';
    who.querySelector('b').textContent = user.display_name;
    who.title = `Signed in as ${by.display_name}. Passwords, API keys and script sign-ins stay blocked.`;
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = 'Stop viewing as';
    stop.onclick = async () => {
      stop.disabled = true;
      await fetch('/api/view-as/stop', {method: 'POST'});
      location.href = `/people/${user.id}`;
    };
    bar.append(who, stop);
    document.body.prepend(bar);
  }

  // The site logo (LOGDB_SITE_LOGO), else its name, at the left of the header; it leads to the Home page. The page's own
  // <h1> stays for screen readers and for pages that change it. The sign-in pages show the logo in their card and add
  // the site name to the tab title.
  function paintBrand() {
    const header = document.querySelector('body > header');
    const h1 = header && header.querySelector('h1');
    if (h1 && !header.querySelector('.site-brand')) {
      const a = document.createElement('a');
      a.className = 'site-brand';
      a.href = '/home';
      a.title = `${SITE.name} · Home`;
      if (SITE.logo) {
        const img = logoImg(SITE.logo.night);  // the header is dark in day and night mode
        img.alt = SITE.name;
        a.append(img);
      } else a.append(Object.assign(document.createElement('span'), {textContent: SITE.name}));
      h1.classList.add('sr-only');
      h1.before(a);
    }
    const heading = document.querySelector('[data-site-heading]');
    if (heading) {
      if (SITE.logo) {
        heading.replaceChildren(logoImg(SITE.logo.name, 'day'), logoImg(SITE.logo.night, 'night'));
        heading.classList.add('site-logo');
        heading.setAttribute('aria-label', SITE.name);
      } else heading.textContent = SITE.name;
    }
    document.querySelectorAll('[data-site-name]').forEach(el => { el.textContent = SITE.name; });
    if (/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname) && !document.title.endsWith(SITE.name))
      document.title += ' - ' + SITE.name;
  }

  window.logout = async function () {
    try { [ADMIN_KEY, TRAINING_KEY, UPLOAD_KEY, MODULE_NAV_KEY, LOGBOOK_KEY].forEach(k => localStorage.removeItem(k)); } catch (e) {}
    await fetch('/logout', {method: 'POST'});
    location.href = '/login';
  };

  let admin = cachedAdmin();
  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  ready(() => {
    paintBrand();
    paintNav();
    if (!/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) {
      paintActions();
      paintVersion(null);
    }
  });

  // Your flights without a pre-flight inspection: asked when you open the site (preflight.js visit)
  function askPreflight(uid) {
    if (window.Preflight) { window.Preflight.visit(uid).catch(() => {}); return; }
    const tag = document.createElement('script');
    tag.src = '/preflight.js';
    tag.onload = () => window.Preflight.visit(uid).catch(() => {});
    document.head.appendChild(tag);
  }

  if (!/^\/(login|setup|cli-login|profile|welcome)/.test(location.pathname)) {
    fetch('/api/me').then(async r => {
      if (r.status === 401) {
        try { [ADMIN_KEY, TRAINING_KEY, DOCUMENTS_KEY, SAFETY_KEY, MODULE_NAV_KEY, LOGBOOK_KEY].forEach(k => localStorage.removeItem(k)); } catch (e) {}
        return;
      }
      if (!r.ok) throw new Error(`Could not load account and Web UI version (${r.status})`);
      const d = await r.json();
      ready(() => paintVersion(d.webui_version));
      ready(() => paintViewAs(d.viewing_as_by, d.user));
      if (!d.viewing_as_by && d.logbook !== false && !new URLSearchParams(location.search).has('preflight'))
        ready(() => setTimeout(() => askPreflight(d.user?.id), 1500));  // after the page's own dialogs (e.g. an email link)
      admin = !!(d.user && d.user.is_admin);
      setCachedAdmin(admin);
      setCachedTraining(!!d.training);
      try { localStorage.setItem(DOCUMENTS_KEY, d.documents ? '1' : '0'); } catch (e) {}
      try { localStorage.setItem(SAFETY_KEY, d.safety ? '1' : '0'); } catch (e) {}
      try { localStorage.setItem(MODULE_NAV_KEY, JSON.stringify(d.module_nav || [])); } catch (e) {}
      try { localStorage.setItem(UPLOAD_KEY, d.can_upload === false ? '0' : '1'); } catch (e) {}
      try { localStorage.setItem(LOGBOOK_KEY, d.logbook === false ? '0' : '1'); } catch (e) {}
      ready(() => window.showFlightFilters?.());
      paintUpload();
      paintNav();
    }).catch(error => { console.warn('Could not load account and Web UI version:', error); });
  }
})();

// Page-level tabs: tabs is [[key, label, count?], ...]; renders accessible tab buttons (arrow keys move between them) and
// calls choose(key) on a click. Hidden when there is only one tab.
window.pageTabs = function (el, tabs, current, choose) {
  el.hidden = tabs.length < 2;
  el.setAttribute('role', 'tablist');
  el.innerHTML = tabs.map(([key, label, count]) => `<button type="button" role="tab" data-tab="${key}" aria-selected="${key === current}"
    tabindex="${key === current ? 0 : -1}">${label}${count == null ? '' : `<span class="n">${count}</span>`}</button>`).join('');
  const buttons = [...el.querySelectorAll('[role="tab"]')];
  buttons.forEach((b, i) => {
    b.onclick = () => choose(b.dataset.tab);
    b.onkeydown = e => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[e.key];
      if (!step) return;
      e.preventDefault();
      const next = buttons[(i + step + buttons.length) % buttons.length];
      choose(next.dataset.tab);
      el.querySelector(`[data-tab="${next.dataset.tab}"]`)?.focus();
    };
  });
  // a row that scrolls (phones): the chosen tab in view
  const chosen = el.querySelector('[aria-selected="true"]');
  if (chosen && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, chosen.offsetLeft - el.offsetLeft - 24);
};

// The page tabs head the card they show (no second heading under the tabs): moved to the top of that card, whose
// title and count (class tab-title) are hidden while the tabs show (theme.css).
window.tabsHead = function (el, card) { if (card && el.parentElement !== card) card.prepend(el); };

// A person profile (profiles.py) as label/value pairs of a .kv grid; the number only when the viewer may see it.
window.profileHTML = function (p) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  if (!p) return '<span class="mute">Not filled in yet.</span><span></span>';
  const sups = (p.supervisors || []).map(s => s.id ? `<a href="/people/${s.id}">${esc(s.name)}</a>`
    : `${esc(s.name)} <span class="mute">(external)</span>`).join(' · ') || '<span class="mute">none</span>';
  const ended = !p.indefinite && p.end_date && p.end_date < Times.today();
  const rows = [
    ['Role', esc(p.role) || '<span class="mute">none</span>'],
    ['Department', esc(p.department) + (p.department_group ? ` <span class="mute">(${esc(p.department_group)})</span>` : '')],
    ['Research / work', p.work ? `<span style="white-space:pre-line">${esc(p.work)}</span>` : '<span class="mute">none</span>'],
    ['Supervisors', sups],
    ['Expected end', p.indefinite ? 'Indefinite' : esc(p.end_date) + (ended ? ' <span class="mute">(passed)</span>' : '')],
  ];
  if ('number' in p) rows.push(['Student / employee no.', esc(p.number)]);
  rows.push(['Last confirmed', `<span class="mute">${esc(Times.date(p.updated_at))}</span>`]);
  return rows.map(([k, v]) => `<span class="mute">${k}</span><span>${v}</span>`).join('');
};

// Size a fixed-layout table's columns to what its rows hold, so long text gets the width short columns do not need:
// each column gets its widest value (header included, at most `cap` px, or its own `caps[index]`); `grow` columns (index: weight) share the
// rest. In a narrow window the grow columns shrink first (to `growMin`), then the other columns in proportion (to
// `min` px), then the `primary` columns (the one that names the row: aircraft, log, project, date, …), which keep their
// width until then (a primary grow column to `growMin` first); the `keep` columns (buttons) never shrink. A column
// hidden by CSS (display:none, for example on a phone) gets no width. So the table never scrolls sideways: cells end in an ellipsis,
// the full value in a tooltip (set on hover). The table gets the class `fit` (theme.css: fixed layout, one line per
// cell). Call it after each render; it adds a <colgroup> when there is none and refits when the table's box is resized.
window.fitColumns = function (table, {grow = {}, keep = [], primary = [], cap = 280, caps = {}, growMin = 140, min = 48} = {}) {
  const box = table.parentElement, style = getComputedStyle(box);
  const avail = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const head = table.tHead && table.tHead.rows[0];
  table._fitOptions = {grow, keep, primary, cap, caps, growMin, min};
  if (!table._fitObserver) {
    table._fitObserver = new ResizeObserver(() => window.fitColumns(table, table._fitOptions));
    table._fitObserver.observe(box);
    table.classList.add('fit');
    table.addEventListener('mouseover', e => {  // the full value of a cut-off cell on hover
      const c = e.target.closest('th, td');
      if (c && !c.title && c.scrollWidth > c.clientWidth + 1) c.title = c.textContent.trim();
    });
  }
  if (!avail || !head) return;  // hidden: refit when shown (the observer)
  let group = table.querySelector(':scope > colgroup');
  if (!group) group = table.insertBefore(document.createElement('colgroup'), table.firstChild);
  const n = head.cells.length;
  while (group.children.length < n) group.appendChild(document.createElement('col'));
  while (group.children.length > n) group.lastChild.remove();
  [...head.cells].forEach(c => {  // a header cut off still names its column on hover
    const text = c.textContent.replace(/[▲▼]/g, '').trim();
    if (text && (!c.title || c.dataset.fitTitle)) { c.title = text; c.dataset.fitTitle = '1'; }
  });
  const range = document.createRange();
  const rows = [head, ...[...table.tBodies].flatMap(b => [...b.rows])].filter(r => r.cells.length === n);
  // each column's padding, from its header and first cell (a number column has more on the right)
  const padding = c => { const st = getComputedStyle(c); return parseFloat(st.paddingLeft) + parseFloat(st.paddingRight); };
  const pad = [...Array(n).keys()].map(i => Math.max(16, ...rows.slice(0, 2).map(r => padding(r.cells[i]))) + 4);
  const textWidth = (el, i) => { range.selectNodeContents(el); return Math.ceil(range.getBoundingClientRect().width) + pad[i]; };
  const idx = [...Array(n).keys()], sum = a => a.reduce((s, w) => s + w, 0);
  const weight = idx.map(i => grow[i] || 0), isKeep = i => keep.includes(i), isPrimary = i => primary.includes(i);
  const hidden = idx.map(i => !head.cells[i].getClientRects().length);  // a column hidden by CSS (on a phone) gets none
  hidden.forEach((h, i) => { if (h) weight[i] = 0; });
  const content = idx.map(i => hidden[i] ? 0 : Math.max(40, ...rows.map(r => textWidth(r.cells[i], i))));
  const width = idx.map(i => hidden[i] || isKeep(i) ? content[i] : weight[i] ? Math.max(growMin, content[i]) : Math.min(caps[i] || cap, content[i]));
  const spare = avail - sum(width);
  if (spare >= 0) {  // wide: the room left goes to the grow columns (or to all, when there is none)
    const base = sum(width), growSum = sum(weight);
    idx.forEach(i => { width[i] += growSum ? spare * weight[i] / growSum : spare * width[i] / base; });
  } else {
    // take the width needed from `cols`, each in proportion to what it has above its floor
    const shrink = (cols, floor) => {
      const over = sum(width) - avail, room = cols.map(i => Math.max(0, width[i] - floor(i))), total = sum(room);
      if (over > 0 && total > 0) cols.forEach((i, k) => { width[i] -= Math.min(over, total) * room[k] / total; });
    };
    const lo = i => Math.min(content[i], min);
    // a primary grow column goes down to its content width (at most `cap`), the others to growMin
    shrink(idx.filter(i => weight[i]), i => isPrimary(i) ? Math.max(growMin, Math.min(cap, content[i])) : growMin);
    shrink(idx.filter(i => !isKeep(i) && !isPrimary(i)), lo);
    shrink(idx.filter(i => isPrimary(i) && weight[i]), () => growMin);  // a long primary text before a short one (a date)
    shrink(idx.filter(i => isPrimary(i)), lo);
    const kept = sum(width.filter((_, i) => isKeep(i))), rest = sum(width) - kept;
    if (rest + kept > avail) idx.forEach(i => { if (!isKeep(i)) width[i] = width[i] * Math.max(0, avail - kept) / rest; });
  }
  // a hidden column's <col> is hidden too, or the cells after it would move one column to the left
  [...group.children].forEach((col, i) => { col.style.width = `${Math.floor(width[i])}px`; col.style.display = hidden[i] ? 'none' : ''; });
};

// Fit the header to the window: when the menu would have to scroll (it hides items such as Directory), first make the
// header compact (shorter site name, icon-only filter/Download/Upload), and if that is not enough give the menu its own
// row. Before that the name menu shrinks to an icon, and on phones (still too wide) the menu items move closer together. Measured, not fixed breakpoints, because the menu depends on the features that are on and on the user.
function fitHeader() {
  const header = document.querySelector('body > header');
  if (!header) return;
  const fits = () => {
    const nav = document.getElementById('nav');
    // and, once the menu has its own row, the rest (site name, buttons, name menu) on one row above it
    const rest = [...header.children].filter(el => el !== nav && el.offsetWidth && !el.classList.contains('sr-only'))
      .map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
    return (!nav || nav.scrollWidth <= nav.clientWidth + 1) && header.scrollWidth <= header.clientWidth + 1
      && (!rest.length || Math.max(...rest) - Math.min(...rest) < 12);
  };
  let queued = false;
  function fit() {
    queued = false;
    header.classList.remove('header-compact', 'header-icon', 'header-wrap', 'header-tight');
    if (fits()) return;
    header.classList.add('header-compact');
    if (fits()) return;
    header.classList.add('header-icon');  // the name menu as an icon: one row still saves height (landscape phones)
    if (fits()) return;
    header.classList.add('header-wrap');
    if (!fits()) header.classList.add('header-tight');  // phones: the menu items closer together
  }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(fit); } };
  window.addEventListener('resize', later);
  // the menu, buttons and user name arrive after /api/me; watch for them (not for our own class changes)
  new MutationObserver(later).observe(header, {childList: true, subtree: true, characterData: true});
  if (document.fonts) document.fonts.ready.then(later);
  later();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitHeader);
else fitHeader();

// ---- helpers the pages share ----

// The JSON answer of a request; on an error status it throws the server's message, with .status and .data (the answer).
window.api = async function (url, options) {
  const r = await fetch(url, options);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error || r.statusText || `HTTP ${r.status}`);
    e.status = r.status; e.data = d;
    throw e;
  }
  return d;
};

// Closes every menu of the page (Manage ▾, ⋯ and the like).
window.closeMenus = function () {
  for (const pop of document.querySelectorAll('.menu-pop')) pop.hidden = true;
  for (const b of document.querySelectorAll('[aria-haspopup="menu"]')) b.setAttribute('aria-expanded', 'false');
};

// The small dialog of a rare action: a title, HTML body and OK button. run(errorElement) does the action and returns
// true to close the dialog. Without okLabel the dialog only explains (Cancel closes it); danger makes OK red.
// The elements keep their ids (actDialog, actBody, ...) so a page can read the fields or widen the dialog.
window.actDialog = function (title, body, okLabel, run, danger) {
  const $ = id => document.getElementById(id);
  if (!$('actForm')) {
    document.body.insertAdjacentHTML('beforeend', `
<dialog class="entry-dialog" id="actDialog" aria-labelledby="actTitle">
  <div class="dialog-header"><h2 id="actTitle"></h2><button type="button" data-close>Close</button></div>
  <form id="actForm" class="dialog-fields">
    <div id="actBody"></div>
    <p class="dialog-error" id="actError" role="alert"></p>
    <div class="row"><button type="submit" class="primary" id="actOk">OK</button> <button type="button" class="sec" data-close>Cancel</button></div>
  </form>
</dialog>`);
    const dialog = $('actDialog');
    dialog.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); dialog.close(); } });
    dialog.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => dialog.close(); });
  }
  $('actDialog').style.width = 'min(460px,calc(100% - 32px))';  // a page may widen it after this call
  $('actTitle').textContent = title;
  $('actBody').innerHTML = body;
  $('actError').textContent = '';
  $('actOk').textContent = okLabel || '';
  $('actOk').hidden = !okLabel;
  $('actOk').className = danger ? 'danger' : 'primary';
  $('actForm').onsubmit = async event => {
    event.preventDefault();
    $('actOk').disabled = true;
    try { if (await run($('actError'))) $('actDialog').close(); } finally { $('actOk').disabled = false; }
  };
  $('actDialog').showModal();
  $('actBody').querySelector('input, select')?.focus();
};
