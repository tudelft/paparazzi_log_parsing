// ---- Needs your attention: built from /api/home plus the trainings and (admins) the approval queue ----
async function paintTodo() {
  const items = [];
  const add = (kind, n, title, detail, href) => items.push({kind, n, title, detail, href});
  for (const q of data.qualifications) {
    if (q.days < 0) add('err', 1, `${q.name} expired`, `Valid until ${q.valid_until} · upload the renewal`, '/account?tab=qualifications');
    else add('', 1, `${q.name} expires in ${plural(q.days, 'day')}`, `Valid until ${q.valid_until} · upload the renewal`, '/account?tab=qualifications');
  }
  if (flags.training) {
    const t = await trainingsData().catch(() => null);
    for (const x of (t?.trainings || []).filter(x => x.expired_pass && !x.passed_at && !x.awaiting_approval))
      add('err', 1, `Training expired: ${x.name}`, 'Take it again to renew the qualification', `/training?id=${x.id}`);
  }
  if (data.logs.failed) add('', data.logs.failed, plural(data.logs.failed, 'log') + ' could not be read', 'Your uploads · see the error', '/logs?status=errors');
  const open = data.incomplete;
  if (open?.flights) add('', open.flights, plural(open.flights, 'flight') + ' to complete',
    [open.date && `${open.date} without date`, open.location && `${open.location} without location`].filter(Boolean).join(' · '), '/?incomplete=all');
  if (data.preflight) add('', data.preflight, plural(data.preflight, 'flight') + ' to confirm pre-flight',
    'As PIC or uploader · with the LMRA', '/?preflight=all');
  const late = data.preflight_overdue;  // administrators: still no pre-flight inspection 14 days after the flight
  if (late?.flights) add('err', late.flights, plural(late.flights, 'flight') + ' without pre-flight',
    `Over ${late.days} days · ${late.names.join(', ')}`, '/?preflight_overdue=1');
  if (data.category_check) add('err', data.category_check, plural(data.category_check, 'flight') + ' to check',
    'Last 30 days · PIC or authorisation', '/?period=30d&nonflights=0&category=check');
  if (data.review) add('info', data.review, plural(data.review, 'case') + ' to review', 'Paper records next to logs', '/review');
  if (me.is_admin) {
    const pending = await api('/api/admin/qualification-pending').catch(() => null);
    const subs = pending?.submissions || [];
    const passes = subs.filter(s => s.training_id).length, other = subs.length - passes;
    if (passes) add('info', passes, plural(passes, 'training pass', 'training passes') + ' to approve', 'Admin · approval queue', '/people?tab=approvals');
    if (other) add('info', other, plural(other, 'qualification') + ' to review', 'Admin · approval queue', '/people?tab=approvals');
    const ext = flags.training ? await api('/api/admin/extension-pending').catch(() => null) : null;
    const extensions = (ext?.extensions || []).length;
    if (extensions) add('info', extensions, plural(extensions, 'access extension') + ' to approve', 'Admin · approval queue', '/people?tab=approvals&kind=extension');
  }
  await Promise.all(Modules.call('home.attention', {data, me, flags, add, api, plural}));  // e.g. the agenda's approvals
  // The count is already shown in front: leave it out of the title (the hover text keeps it)
  const cardTitle = ({n, title}) => {
    const text = title.startsWith(`${n} `) ? title.slice(`${n} `.length) : title;
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  $('todoCard').hidden = !items.length;
  $('todoCount').textContent = items.length || '';
  $('todo').innerHTML = items.map(i => `<a class="${i.kind}" href="${esc(i.href)}" title="${esc(i.title + ' · ' + i.detail)}">
    <span class="n">${i.n}</span><span class="tx"><div class="t ellipsis">${esc(cardTitle(i))}</div><div class="d ellipsis">${esc(i.detail)}</div></span></a>`).join('');
}
