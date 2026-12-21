// Tabs of the flight page and the previous/next flight.

// Previous/next flight in the same project (server order: takeoff, log name, flight number); the keys ← and → too
// (with Shift on Path & charts, where the arrows alone move in time), except while typing, in the tab list (its own arrow keys), on the map or the time slider.
function goFlight(id) { if (id) location.href = '/flight/' + id + location.hash; }
function paintFlightNav() {
  const noProject = D.entry.project_id == null;
  for (const [button, id, label] of [[$('prevFlight'), D.previous_flight_id, 'Previous'], [$('nextFlight'), D.next_flight_id, 'Next']]) {
    button.disabled = !id;
    button.title = noProject ? 'This flight has no project: no previous or next flight'
      : id ? `${label} flight in ${D.entry.project_name || 'this project'} (${label === 'Previous' ? '←' : '→'}, on Path & charts with Shift)`
      : `No ${label.toLowerCase()} flight in ${D.entry.project_name || 'this project'}`;
  }
}
addEventListener('keydown', event => {
  if (!D || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey !== (activeTab === 'path')) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (event.target.closest('input, select, textarea, [contenteditable], [role=tablist], .leaflet-container, dialog[open]')) return;
  const id = event.key === 'ArrowLeft' ? D.previous_flight_id : D.next_flight_id;
  if (id) { event.preventDefault(); goFlight(id); }
});

let activeTab = 'overview';
function selectTab(name) {
  const tabs = [...document.querySelectorAll('[data-tab]')];
  if (!tabs.some(tab => tab.dataset.tab === name && !tab.hidden)) name = 'overview';
  activeTab = name;
  for (const tab of tabs) {
    const selected = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  if (name !== 'path' && playing) Replay.stop();
  window.Full?.tab(name);
  if (name === 'path' && D) {
    if (!map) FlightMap.build();
    else { map.invalidateSize(); Charts.draw(shownAt); }
  }
}
for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.onclick = () => { location.hash = tab.dataset.tab; selectTab(tab.dataset.tab); };
  tab.onkeydown = event => {
    const tabs = [...document.querySelectorAll('[data-tab]')].filter(t => !t.hidden);
    let index = tabs.indexOf(tab);
    if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = tabs.length - 1;
    else return;
    event.preventDefault();
    tabs[index].click(); tabs[index].focus();
  };
}
addEventListener('hashchange', () => selectTab(location.hash.slice(1)));
selectTab(location.hash.slice(1));
