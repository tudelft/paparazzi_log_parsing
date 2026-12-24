// "Upload to" in the Upload dialog (attachment-upload.js): a choice of flights around the page's item, and flights /
// logs added with the search below it.
window.AttachmentUploadTargets = (() => {
  const {byId, option} = AttachmentBase;
  let scopes = [];
  const added = new Map();  // key -> target

  const chosenScope = () => scopes.find(scope => scope.value === byId('afScope').value);

  // The targets of the chosen scope and the ticked added ones, each once
  function chosen() {
    const ticked = [...byId('afExtra').querySelectorAll('input:checked')].map(input => added.get(input.value));
    const targets = [...(chosenScope()?.targets || []), ...ticked];
    return [...new Map(targets.map(target => [AttachmentTargets.key(target), target])).values()];
  }

  function noteText(scope) {
    if (!scope) return 'Choose them under "Add other flights / logs".';
    if (scope.note) return scope.note;
    const labels = scope.targets.slice(0, 3).map(target => target.label.replace(/ - flight /, ' #'));
    return labels.join(' · ') + (scope.targets.length > 3 ? ' · …' : '');
  }
  function showNote() {
    const scope = chosenScope();
    byId('afScopeNote').textContent = noteText(scope);
    byId('afScopeNote').title = scope ? scope.targets.map(target => target.label).join('\n') : '';
    AttachmentUpload.update();
  }

  function add(target) {
    const key = AttachmentTargets.key(target);
    const existing = [...byId('afExtra').querySelectorAll('input')].find(input => input.value === key);
    if (existing) existing.checked = true;
    else addTick(key, target);
    AttachmentUpload.update();
  }
  function addTick(key, target) {
    added.set(key, target);
    byId('afNoTarget').hidden = true;
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox';
    input.value = key;
    input.checked = true;
    input.onchange = AttachmentUpload.update;
    label.append(input, ` ${AttachmentTargets.name(target)}`);
    byId('afExtra').append(label);
  }

  function prepare() {
    byId('afScope').onchange = showNote;
    byId('afFind').onsubmit = event => {
      event.preventDefault();
      AttachmentTargets.find(byId('afFindQuery').value, byId('afFindResults'), 'Add', add);
    };
  }

  // The choices for the item of this answer of /api/attachments; its log is the default
  function reset(data) {
    scopes = AttachmentTargets.scopesFor(data);
    byId('afScope').replaceChildren(...scopes.map(scope => option(scope.value, scope.text)),
      option('', 'Only the flights / logs below'));
    const hasLog = scopes.some(scope => scope.value === 'log');
    byId('afScope').value = hasLog ? 'log' : scopes[0]?.value || '';
    byId('afNoTarget').hidden = scopes.length > 0;
    added.clear();
    byId('afExtra').replaceChildren();
    byId('afFindResults').replaceChildren();
    byId('afFindQuery').value = '';
    byId('afMore').open = false;
    showNote();
  }

  return {chosen, prepare, reset};
})();
