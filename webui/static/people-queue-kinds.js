// The kinds of the approval queue (administrators): training passes, qualifications, access extensions, and what
// modules add; and how an item of each kind is named.
// Kinds of modules (page hook people.approvals): {kind, label (its tag), plural (its filter), load(optional) (the
// waiting items, with id, kind, category, can_approve), review(item) (the POST URL), details(item) (text of the row),
// panel(item, add) (rows of ▸, Requested follows), reject(item) (text of Reject), what(decision) and
// history(decision, add) (Decided)}.
// From the theme: esc, Modules.
window.PeopleQueueKinds = (() => {
  // kind: {label, plural, isAlwaysShown (its filter, also with nothing waiting), module (what the module gave),
  // isServed (listed by the server, see addServed)}
  const kinds = new Map([
    ['training', {label: 'Training', plural: 'Training passes', isAlwaysShown: true}],
    ['qualification', {label: 'Certificate', plural: 'Qualifications', isAlwaysShown: true}],
    ['extension', {label: 'Extension', plural: 'Extensions'}],
  ]);
  for (const module of Modules.call('people.approvals').flat()) {
    if (!module || !/^[a-z]+$/.test(module.kind)) continue;
    kinds.set(module.kind, {label: module.label, plural: module.plural, module});
  }

  const has = kind => kinds.has(kind);
  const all = () => [...kinds].map(([kind, info]) => ({kind, ...info}));
  const labelOf = kind => kinds.get(kind)?.label;
  const moduleOf = kind => kinds.get(kind)?.module;
  const isServed = kind => !!kinds.get(kind)?.isServed;
  const isRequested = kind => kind === 'extension' || !!moduleOf(kind);  // requested rather than submitted

  // ---- Kinds that modules list on the server (hook approval_queue, GET /api/admin/module-pending): each item brings
  // its kind's tag and filter, a page where it is handled (href) and, when it cannot be approved here, a hint saying
  // how it is decided (shown read-only: no checkbox, Approve or Reject, but Open)

  function servedPanel(item, add) {
    add(item.label, `<a href="${esc(item.href)}">${esc(item.category)}</a>`);
    add('Details', esc(item.detail));
    if (item.user_id) add('Person', `<a href="/people/${item.user_id}">${esc(item.person)}</a>`);
    if (!item.can_approve) add('Decided', `<span class="aq-warn">${esc(item.hint) || 'Not in this queue'}</span>`);
  }

  function servedDetails(item) {
    if (item.can_approve) return item.detail || '';
    return [item.detail, item.hint].filter(Boolean).join(' · ');
  }

  // Makes the kind of a listed item known; false for a kind the page already has from a module's own script
  function addServed({kind, label, plural}) {
    if (isServed(kind)) return true;
    if (moduleOf(kind)) return false;
    const module = {
      review: item => item.review,
      details: servedDetails,
      panel: servedPanel,
      reject: item => `${item.person} · ${item.category}.`,
    };
    kinds.set(kind, {label, plural, module, isServed: true});
    return true;
  }

  // ---- One item

  const isExtension = item => item.kind === 'extension';

  function kindOf(item) {
    if (moduleOf(item.kind) || isExtension(item)) return item.kind;
    return item.training_id ? 'training' : 'qualification';
  }

  const isTraining = item => kindOf(item) === 'training';

  // What is asked: the training, or the type of qualification
  function titleOf(item) {
    return (isTraining(item) || isExtension(item)) && item.training ? item.training : item.category;
  }

  // The qualification a training pass gives, when that is not named as the training
  function grantOf(item) {
    return isTraining(item) && item.training && item.category !== item.training ? item.category || '' : '';
  }

  function reviewUrl(item) {
    const module = moduleOf(item.kind);
    if (module) return module.review(item);
    if (isExtension(item)) return `/api/training-extensions/${item.extension_id}/review`;
    return `/api/qualification-submissions/${item.id}/review`;
  }

  function dayText(day) {
    if (!day) return '';
    return new Date(day + 'T00:00').toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'});
  }

  // "until 31 Aug 2027 (now 31 Jan 2027)" for an access extension
  function untilText(extension) {
    const now = extension.previous_end ? ` (now ${dayText(extension.previous_end)})` : '';
    return `until ${dayText(extension.end_date)}${now}`;
  }

  return {
    addServed, all, dayText, grantOf, has, isExtension, isRequested, isServed, isTraining, kindOf, labelOf, moduleOf,
    reviewUrl, titleOf, untilText,
  };
})();
