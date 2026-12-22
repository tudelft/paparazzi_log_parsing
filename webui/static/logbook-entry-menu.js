// The ⋯ menu of an opened entry.
// ⋯ of the opened entry, for who may change it: split a recording off (the automatic merge was wrong) or unlink a
// paper record. Each asks first in a small dialog.
function moreMenu(f) {
  if (!f.can_edit_crew) return '';
  const items = [...((f.sources || []).length > 1 ? f.sources.map(s => [`Split ${TYPE_LABEL[s.log_type] || s.log_type} #${s.flight_id} off this entry…`,
      `data-split="${[s.flight_id, ...f.sources.filter(o => o.flight_id !== s.flight_id).map(o => o.flight_id)].join(',')}"
      data-what="${esc(`${TYPE_LABEL[s.log_type] || s.log_type} recording #${s.flight_id}`)}"`]) : []),
    ...(f.linked_records || []).map(r => [`Unlink paper record ${r.reference || r.id}…`,
      `data-link="${r.id}" data-flights="${r.flight_ids.join(',')}" data-same="0" data-what="${esc(r.reference || 'Paper record ' + r.id)}"`])];
  if (!items.length) return '';
  return `<span class="row-more"><button type="button" class="sec" data-more aria-haspopup="menu" aria-expanded="false" title="More actions" aria-label="More actions">⋯</button>
    <div class="ext-pop lb-menu" role="menu" hidden style="left:0;top:calc(100% + 6px)">${items.map(([label, attrs]) =>
      `<button type="button" class="ext-item" role="menuitem" ${attrs}>${esc(label)}</button>`).join('')}</div></span>`;
}
const postJson = async (url, body, out) => {
  const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!r.ok) out.textContent = (await r.json().catch(() => ({}))).error || 'Could not save.';
  return r.ok;
};
document.addEventListener('click', async e => {
  const more = e.target.closest('[data-more]');
  for (const menu of document.querySelectorAll('.row-more > .lb-menu')) if (!more || menu !== more.nextElementSibling) {
    menu.hidden = true; menu.previousElementSibling.setAttribute('aria-expanded', 'false');
  }
  if (more) {
    const menu = more.nextElementSibling;
    menu.hidden = !menu.hidden;
    more.setAttribute('aria-expanded', String(!menu.hidden));
    return;
  }
  const split = e.target.closest('[data-split]');
  if (split) {
    const ids = split.dataset.split.split(',').map(Number);
    actDialog('Not the same flight', `${split.dataset.what} becomes its own logbook entry; the other recordings stay together.`, '',
      out => postJson('/api/sources/links', {flight_ids: ids, same: false}, out), null, 'Split off');
    return;
  }
  const b = e.target.closest('[data-link]');
  if (!b) return;
  const body = {record_id: +b.dataset.link, flight_ids: b.dataset.flights.split(',').map(Number), same: b.dataset.same === '1'};
  if (b.closest('.row-more')) {  // Unlink (⋯): ask first
    actDialog('Unlink paper record', `${b.dataset.what} then counts as a separate entry next to this logged flight.`, '',
      out => postJson('/api/links', body, out), null, 'Unlink');
    return;
  }
  b.disabled = true;
  const out = {textContent: ''};
  if (!(await postJson('/api/links', body, out))) { alert(out.textContent); b.disabled = false; return; }
  loadFlights();
});
