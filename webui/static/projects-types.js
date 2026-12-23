// Who may choose an operator, a category or an authorisation (choices.py): the qualification types of which one is
// needed; none: everyone.
// From projects-state.js: ProjectsState, $. From the theme: esc, typeGroups.
window.ProjectsTypes = (() => {
  const state = ProjectsState;

  // ---- As text

  const labelOf = ({name, active}) => active ? name : `${name} (inactive)`;

  function nameOf(id) {
    const type = state.qualificationTypes.find(item => item.id === id);
    return type ? labelOf(type) : '?';
  }

  const namesOf = ids => (ids || []).map(nameOf).join(' or ');

  const whoText = ids => namesOf(ids) || 'Everyone';

  function namesHtml(ids, noneText) {
    return ids?.length ? esc(namesOf(ids)) : `<span class="mute">${noneText}</span>`;
  }
  const whoHtml = ids => namesHtml(ids, 'Everyone');
  const picHtml = ids => namesHtml(ids, 'Not checked');

  function isSame(ids, otherIds) {
    const asText = list => [...(list || [])].sort().join();
    return asText(ids) === asText(otherIds);
  }

  // ---- As ticks in the edit dialog

  function groupsHtml(types, tickHtml) {
    const hasGroups = types.some(type => (type.grp || '').trim());
    if (!hasGroups) return types.map(tickHtml).join('');
    return window.typeGroups(types)
      .map(group => `<span class="grp">${esc(group.name)}</span>${group.types.map(tickHtml).join('')}`)
      .join('');
  }

  function ticksHtml(
    ids,
    label = 'Who may choose it',
    hint = 'a current qualification of one of these; none ticked: everyone',
  ) {
    const isTicked = type => !!ids?.includes(type.id);
    // An inactive type only where it is still needed: without its tick, a save would remove it
    const types = state.qualificationTypes.filter(type => type.active || isTicked(type));
    const tickHtml = type => `<label>
      <input type="checkbox" name="qt" value="${type.id}"${isTicked(type) ? ' checked' : ''}> ${
        esc(labelOf(type))}</label>`;
    const noTypes = '<span class="mute">No qualification types yet (People → Qualifications).</span>';
    return `<div class="field wide">
      <span>${label} <span class="mute">(${hint})</span></span>
      <div class="type-checks">${groupsHtml(types, tickHtml) || noTypes}</div>
      <span class="field-error" data-error="qualification_types"></span>
    </div>`;
  }

  const ticked = () => [...$('editFields').querySelectorAll('[name=qt]:checked')].map(tick => Number(tick.value));

  return {isSame, picHtml, ticked, ticksHtml, whoHtml, whoText};
})();
