// Approval queue: training passes, qualifications, access extensions and what modules add waiting for an
// administrator, decided in place. Approve is held for a few seconds with Undo and then sent (at once when the page is
// left); Reject asks for an optional reason. Access extensions get negative ids -(1e9 + extension id), so they share
// the queue's code (modules use other negative ids: the agenda -booking id and -(2e9 + team id)).
// Kinds of modules (page hook people.approvals): {kind, label (its tag), plural (its filter), load(optional) (the
// waiting items, with id, kind, category, can_approve), review(s) (the POST URL), details(s) (text of the row),
// panel(s, dd) (rows of ▸, Requested follows), reject(s) (text of Reject), what(h) and history(h, dd) (Decided)}.
const AQ_MODULE = Object.fromEntries(Modules.call('people.approvals').flat().filter(k => k && /^[a-z]+$/.test(k.kind)).map(k => [k.kind, k]));
const AQ_KINDS = ['training', 'qualification', 'extension', ...Object.keys(AQ_MODULE)];
const AQ_LABELS = {training: 'Training', qualification: 'Certificate', extension: 'Extension',
  ...Object.fromEntries(Object.values(AQ_MODULE).map(k => [k.kind, k.label]))};
const AQ_PLURALS = {extension: 'Extensions', ...Object.fromEntries(Object.values(AQ_MODULE).map(k => [k.kind, k.plural]))};
const aqRequested = kind => kind === 'extension' || !!AQ_MODULE[kind];  // requested rather than submitted
// Kinds that modules list on the server (hook approval_queue, GET /api/admin/module-pending): each item brings its
// kind's tag and filter, a page where it is handled (href) and, when it cannot be approved here, a hint saying how it
// is decided (shown read-only: no checkbox, Approve or Reject, but Open). Ids -(3e9 + a hash of kind and key).
const AQ_SERVED = new Set();
function aqServedKind(i) {
  if (AQ_MODULE[i.kind] && !AQ_SERVED.has(i.kind)) return false;  // a kind the page already knows: not taken over
  if (!AQ_SERVED.has(i.kind)) {
    AQ_SERVED.add(i.kind);
    AQ_KINDS.push(i.kind);
    AQ_LABELS[i.kind] = i.label;
    AQ_PLURALS[i.kind] = i.plural;
    AQ_MODULE[i.kind] = {kind: i.kind, label: i.label, plural: i.plural, review: s => s.review,
      details: s => s.can_approve ? s.detail || '' : [s.detail, s.hint].filter(Boolean).join(' · '),
      panel(s, dd) {
        dd(s.label, `<a href="${esc(s.href)}">${esc(s.category)}</a>`);
        dd('Details', esc(s.detail));
        if (s.user_id) dd('Person', `<a href="/people/${s.user_id}">${esc(s.person)}</a>`);
        if (!s.can_approve) dd('Decided', `<span class="aq-warn">${esc(s.hint) || 'Not in this queue'}</span>`);
      },
      reject: s => `${s.person} · ${s.category}.`};
  }
  return true;
}
function aqKey(text) {  // a stable number for an item of a module (its row id)
  let h = 0;
  for (const c of text) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0;
  return -(3e9 + h % 1e9);
}
const aqModule = s => AQ_MODULE[s.kind];
const aqIsExtension = s => s.kind === 'extension';
const aqIsTraining = s => !!s.training_id && !aqIsExtension(s) && !aqModule(s);
const aqKindOf = s => aqModule(s) ? s.kind : aqIsExtension(s) ? 'extension' : aqIsTraining(s) ? 'training' : 'qualification';
const aqWhat = s => aqIsTraining(s) || aqIsExtension(s) ? (s.training || s.category) : s.category;
const aqGrants = s => aqIsTraining(s) && s.training && s.category && s.category !== s.training ? s.category : '';
const aqWhatTip = s => [aqWhat(s), aqGrants(s) ? 'Grants: ' + aqGrants(s) : '', s.type_description].filter(Boolean).join('\n');
const aqReviewUrl = s => aqModule(s) ? aqModule(s).review(s)
  : aqIsExtension(s) ? `/api/training-extensions/${s.extension_id}/review` : `/api/qualification-submissions/${s.id}/review`;
const aqDate = d => d ? new Date(d + 'T00:00').toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'}) : '';
// "until 31 Aug 2027 (now 31 Jan 2027)" for an access extension
const aqUntil = e => `until ${aqDate(e.end_date)}` + (e.previous_end ? ` (now ${aqDate(e.previous_end)})` : '');
// The qualification submissions and, when trainings are on, the access extensions waiting for approval, with what
// modules add (optional(url, key): that list, empty when it cannot be read).
async function aqLoad() {
  const optional = (url, key) => fetch(url).then(r => r.ok ? r.json() : {[key]: []}).catch(() => ({[key]: []}));
  const [queue, extensions, served, ...more] = await Promise.all([adminApi('/api/admin/qualification-pending'),
    optional('/api/admin/extension-pending', 'extensions'), optional('/api/admin/module-pending', 'items'),
    ...Object.values(AQ_MODULE).filter(k => k.load).map(k => Promise.resolve(k.load(optional)).catch(() => []))]);
  const servedItems = served.items.filter(aqServedKind).map(i => ({...i, id: aqKey(i.kind + ':' + i.key), category: i.what,
    blocked_reason: i.hint || 'Decided elsewhere', served: true}));
  const asked = new URLSearchParams(location.search);
  if (!aqKind && AQ_SERVED.has(aqAskedKind) && asked.get('kind') === aqAskedKind && asked.get('view') !== 'decided') aqKind = aqAskedKind;
  return [...queue.submissions, ...servedItems,
    ...extensions.extensions.map(e => ({...e, id: -(1e9 + e.id), extension_id: e.id, kind: 'extension',
      category: e.training, can_approve: true})),
    ...more.flat()];
}
