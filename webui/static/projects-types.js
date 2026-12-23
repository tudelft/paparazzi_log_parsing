// Who may choose: qualification types of an operator, category or authorisation.
// ---- Who may choose an operator, a category or an authorisation (choices.py): qualification types; none = everyone ----
const typeName = id => (qualificationTypes.find(t => t.id === id) || {name: '?'}).name;
const whoText = ids => ids && ids.length ? esc(ids.map(typeName).join(' or ')) : '<span class="mute">Everyone</span>';
const sameTypes = (a, b) => [...(a || [])].sort().join() === [...(b || [])].sort().join();
function typeChecks(selected = [], label = 'Who may choose it', hint = 'a current qualification of one of these; none ticked: everyone') {
  const box = c => `<label><input type="checkbox" name="qt" value="${c.id}"${selected.includes(c.id) ? ' checked' : ''}> ${esc(c.name)}</label>`;
  const body = !qualificationTypes.some(t => (t.grp || '').trim()) ? qualificationTypes.map(box).join('')
    : window.typeGroups(qualificationTypes).map(g => `<span class="grp">${esc(g.name)}</span>${g.types.map(box).join('')}`).join('');
  return `<div class="field wide"><span>${label} <span class="mute">(${hint})</span></span>
    <div class="type-checks">${body || '<span class="mute">No qualification types yet (People → Qualifications).</span>'}</div><span class="field-error" data-error="qualification_types"></span></div>`;
}
const checkedTypes = () => [...$('editFields').querySelectorAll('[name=qt]:checked')].map(x => +x.value);
