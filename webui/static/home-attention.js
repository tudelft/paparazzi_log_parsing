// Needs your attention, at the top of the Home page: from /api/home, the trainings, for administrators the approval
// queue, and what modules add (page hook home.attention).
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From the theme: api, esc, Modules.
window.HomeAttention = (() => {
  const state = HomeState;
  const {plural} = HomeFormat;

  const QUEUE = 'Admin · approval queue';
  const QUEUE_URL = '/people?tab=approvals';

  // ---- What there is to do. `add(kind, count, title, detail, href)` adds a line; kind: 'err' (red), 'info' (blue)
  // or '' (orange)

  function addQualifications(add) {
    for (const {name, days, valid_until: until} of state.data.qualifications) {
      const isExpired = days < 0;
      const title = isExpired ? `${name} expired` : `${name} expires in ${plural(days, 'day')}`;
      const detail = `Valid until ${until} · upload the renewal`;
      add(isExpired ? 'err' : '', 1, title, detail, '/account?tab=qualifications');
    }
  }

  async function addExpiredTrainings(add) {
    if (!state.flags.training) return;
    const answer = await state.trainings();
    for (const training of answer?.trainings || []) {
      if (!training.expired_pass || training.passed_at || training.awaiting_approval) continue;
      const detail = 'Take it again to renew the qualification';
      add('err', 1, `Training expired: ${training.name}`, detail, `/training?id=${training.id}`);
    }
  }

  function addIncomplete(add) {
    const {incomplete} = state.data;
    if (!incomplete?.flights) return;
    const missing = [
      incomplete.date && `${incomplete.date} without date`,
      incomplete.location && `${incomplete.location} without location`,
    ];
    const title = plural(incomplete.flights, 'flight') + ' to complete';
    add('', incomplete.flights, title, missing.filter(Boolean).join(' · '), '/?incomplete=all');
  }

  function addUnregistered(add) {
    const {unregistered} = state.data;
    if (!unregistered) return;
    const detail = plural(unregistered, 'flight') + ' as PIC or uploader';
    add('', unregistered, 'Aircraft to register', detail, '/?unregistered=all');
  }

  // For administrators: everyone's flights still open after two weeks. The link shows every flight, also those that
  // the filters of this browser hide
  function addOverdue(add) {
    const TITLES = {
      preflight: 'without pre-flight',
      incomplete: 'without date or location',
      unregistered: 'without registered aircraft',
    };
    for (const [kind, title] of Object.entries(TITLES)) {
      const overdue = state.data.overdue?.[kind];
      if (!overdue?.flights) continue;
      const detail = `Over ${overdue.days} days · ${overdue.names.join(', ')}`;
      const url = `/?period=all&missing=${kind}-overdue`;
      add('err', overdue.flights, `${plural(overdue.flights, 'flight')} ${title}`, detail, url);
    }
  }

  function addFlights(add) {
    const {logs, preflight, category_check: toCheck, review} = state.data;
    if (logs.failed) {
      const title = plural(logs.failed, 'log') + ' could not be read';
      add('', logs.failed, title, 'Your uploads · see the error', '/logs?status=errors');
    }
    addIncomplete(add);
    if (preflight) {
      const title = plural(preflight, 'flight') + ' to confirm pre-flight';
      add('', preflight, title, 'As PIC or uploader · with the LMRA', '/?preflight=all');
    }
    addUnregistered(add);
    addOverdue(add);
    if (toCheck) {
      const url = '/?period=30d&nonflights=0&category=check';
      add('err', toCheck, plural(toCheck, 'flight') + ' to check', 'Last 30 days · PIC or authorisation', url);
    }
    if (review) add('info', review, plural(review, 'case') + ' to review', 'Paper records next to logs', '/review');
  }

  async function addApprovals(add) {
    if (!state.me.is_admin) return;
    const [pending, waiting] = await Promise.all([
      api('/api/admin/qualification-pending').catch(() => null),
      state.flags.training ? api('/api/admin/extension-pending').catch(() => null) : null,
    ]);
    const submissions = pending?.submissions || [];
    const passes = submissions.filter(submission => submission.training_id).length;
    const others = submissions.length - passes;
    if (passes) {
      add('info', passes, plural(passes, 'training pass', 'training passes') + ' to approve', QUEUE, QUEUE_URL);
    }
    if (others) add('info', others, plural(others, 'qualification') + ' to review', QUEUE, QUEUE_URL);

    const extensions = (waiting?.extensions || []).length;
    if (!extensions) return;
    const title = plural(extensions, 'access extension') + ' to approve';
    add('info', extensions, title, QUEUE, QUEUE_URL + '&kind=extension');
  }

  // E.g. the agenda's approvals
  async function addFromModules(add) {
    const {data, me, flags} = state;
    await Promise.all(Modules.call('home.attention', {data, me, flags, add, api, plural}));
  }

  // ---- Drawing

  // The count is already shown in front: left out of the title (the hover text keeps it)
  function titleWithoutCount({count, title}) {
    const start = `${count} `;
    const text = title.startsWith(start) ? title.slice(start.length) : title;
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function itemHtml(item) {
    const {kind, count, title, detail, href} = item;
    return `<a class="${kind}" href="${esc(href)}" title="${esc(title + ' · ' + detail)}">
      <span class="n">${count}</span>
      <span class="tx">
        <div class="t ellipsis">${esc(titleWithoutCount(item))}</div>
        <div class="d ellipsis">${esc(detail)}</div>
      </span></a>`;
  }

  // The parts ask the server at the same time; their lines stay in this order
  async function paint() {
    const parts = [addQualifications, addExpiredTrainings, addFlights, addApprovals, addFromModules];
    const lines = await Promise.all(parts.map(async part => {
      const items = [];
      await part((kind, count, title, detail, href) => items.push({kind, count, title, detail, href}));
      return items;
    }));
    const items = lines.flat();
    $('todoCard').hidden = !items.length;
    $('todoCount').textContent = items.length || '';
    $('todo').innerHTML = items.map(itemHtml).join('');
  }

  return {paint};
})();
