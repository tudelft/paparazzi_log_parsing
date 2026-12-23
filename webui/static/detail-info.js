// The details of the item on the Overview; each kind of item has its own file.
// From detail-state.js: DetailState, $. From the detail-info-*.js files: DetailInfoPerson, DetailInfoAircraft,
// DetailInfoProject, DetailInfoLocation.
window.DetailInfo = (() => {
  const state = DetailState;

  const DETAILS = {
    people: DetailInfoPerson,
    aircraft: DetailInfoAircraft,
    projects: DetailInfoProject,
    locations: DetailInfoLocation,
  };

  // Only an aircraft has a plain list of rows under the heading Details; the others have sections of their own
  function draw() {
    const isPlainList = state.kind === 'aircraft';
    $('infoHeading').hidden = !isPlainList;
    $('info').className = isPlainList ? 'kv' : 'person-info';
    $('info').innerHTML = DETAILS[state.kind].html(state.data.item) || '<span class="mute">No details.</span>';
  }

  return {draw};
})();
