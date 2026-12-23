// Which aircraft the fleet table shows: the search box, the status and the tick boxes above it.
// From fleet-state.js: FleetState, $.
window.FleetFilter = (() => {
  const state = FleetState;

  const isManagedByMe = aircraft => !!state.me && aircraft.manager_id === state.me.id;
  const hasFlights = aircraft => !!(aircraft.log_count || aircraft.record_count);

  // Everything the search looks in
  function searchedText(aircraft) {
    const projects = (aircraft.projects || []).map(({project_name: name, start_date: start, end_date: end}) =>
      [name, start, end].join(' '));
    return [
      aircraft.name, aircraft.unique_id, aircraft.manager, aircraft.current_user, aircraft.status,
      aircraft.inventory_project, aircraft.default_project_name, aircraft.comments,
      ...projects,
      ...(aircraft.aliases || []),
    ].join(' ').toLowerCase();
  }

  function isShown(aircraft, search, status) {
    const isOnlyMine = $('mineOnly').checked;
    const ownStatus = aircraft.status || '';
    if (isOnlyMine && !isManagedByMe(aircraft)) return false;
    if (ownStatus === 'Discard' && !$('showDiscarded').checked && status !== 'Discard') return false;
    if (!isOnlyMine && $('onlyWithLogs').checked && !hasFlights(aircraft)) return false;
    if (status && ownStatus !== status) return false;
    return !search || searchedText(aircraft).includes(search);
  }

  function shownAircraft() {
    const search = $('q').value.trim().toLowerCase();
    const status = $('statusFilter').value;
    return state.data.drones.filter(aircraft => isShown(aircraft, search, status));
  }

  // My aircraft only for people who are the responsible person of an aircraft (kept while ticked, so it can be cleared)
  function paintMine() {
    $('mineLabel').hidden = !$('mineOnly').checked && !state.data.drones.some(isManagedByMe);
  }

  return {paintMine, shownAircraft};
})();
