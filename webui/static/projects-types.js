// Who may choose an operator, a category or an authorisation (choices.py): the qualification types of which one is
// needed; none: everyone.
// From projects-state.js: ProjectsState, $. From the theme: esc, typeGroups.
window.ProjectsTypes = (() => {
  const state = ProjectsState;

  // ---- As text

  const nameOf = id => state.qualificationTypes.find(type => type.id === id)?.name ?? '?';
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

  function groupsHtml(tickHtml) {
    const types = state.qualificationTypes;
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
    const tickHtml = ({id, name}) => `<label>
      <input type="checkbox" name="qt" value="${id}"${ids?.includes(id) ? ' checked' : ''}> ${esc(name)}</label>`;
    const noTypes = '<span class="mute">No qualification types yet (People → Qualifications).</span>';
    return `<div class="field wide">
      <span>${label} <span class="mute">(${hint})</span></span>
      <div class="type-checks">${groupsHtml(tickHtml) || noTypes}</div>
      <span class="field-error" data-error="qualification_types"></span>
    </div>`;
  }

  const ticked = () => [...$('editFields').querySelectorAll('[name=qt]:checked')].map(tick => Number(tick.value));

  return {isSame, picHtml, ticked, ticksHtml, whoHtml, whoText};
})();
