// Edit training: who can be chosen as briefer.
function personName(id) {
  const fromBriefers = (detail && detail.briefers || []).find(p => p.id === id);
  if (fromBriefers) return fromBriefers.name;
  const p = people.find(x => x.id === id);
  return p ? p.display_name : String(id);
}
function paintBrieferChips() {
  $('brieferChips').innerHTML = brieferIds.map(id => {
    const name = personName(id);
    return `<span class="chip" title="${esc(name)}"><span>${esc(name)}</span>
      <button type="button" aria-label="Remove ${esc(name)}" onclick="removeBriefer(${id})">×</button></span>`;
  }).join('');
  const pick = $('brieferPick');
  pick.innerHTML = '<option value="">Add a person…</option>' + people
    .filter(p => !p.is_external && !brieferIds.includes(p.id))
    .map(p => `<option value="${p.id}">${esc(p.display_name)}</option>`).join('');
}
function syncBriefersField() {
  $('briefersField').hidden = !$('detailsForm').ask_briefed_by.checked;
}
function addBriefer() {
  const id = +$('brieferPick').value;
  if (!id || brieferIds.includes(id)) return;
  brieferIds.push(id);
  paintBrieferChips();
}
function removeBriefer(id) {
  brieferIds = brieferIds.filter(x => x !== id);
  paintBrieferChips();
  setDetailsDirty(true);
}
