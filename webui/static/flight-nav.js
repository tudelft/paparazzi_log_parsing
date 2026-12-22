// The previous and next flight of the same project (server order: takeoff, log name, flight number): the buttons, and
// the keys ← and →, with Shift on Path & charts, where the arrows alone move in time.
// From flight-*.js: D, activeTab.
window.FlightNav = (() => {
  // Where the arrow keys do something else: typing, the tab list, the map, the time slider, an open dialog
  const OWN_ARROWS = 'input, select, textarea, [contenteditable], [role=tablist], .leaflet-container, dialog[open]';

  // The next flight opens at the same tab
  function open(id) {
    if (id) location.href = `/flight/${id}${location.hash}`;
  }

  function titleOf(id, label, arrow) {
    if (D.entry.project_id == null) return 'This flight has no project: no previous or next flight';
    const project = D.entry.project_name || 'this project';
    if (!id) return `No ${label.toLowerCase()} flight in ${project}`;
    return `${label} flight in ${project} (${arrow}, on Path & charts with Shift)`;
  }

  function renderButton(button, id, label, arrow) {
    button.disabled = !id;
    button.title = titleOf(id, label, arrow);
  }

  function render() {
    renderButton($('prevFlight'), D.previous_flight_id, 'Previous', '←');
    renderButton($('nextFlight'), D.next_flight_id, 'Next', '→');
  }

  $('prevFlight').onclick = () => open(D.previous_flight_id);
  $('nextFlight').onclick = () => open(D.next_flight_id);
  addEventListener('keydown', event => {
    if (!D || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.shiftKey !== (activeTab === 'path')) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target.closest(OWN_ARROWS)) return;
    const id = event.key === 'ArrowLeft' ? D.previous_flight_id : D.next_flight_id;
    if (!id) return;
    event.preventDefault();
    open(id);
  });
  return {render};
})();
