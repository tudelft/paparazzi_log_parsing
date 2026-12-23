// The details of a project on the Overview of its page: members, default aircraft and dates.
// From detail-format.js: DetailFormat. From the theme: esc, Times.
window.DetailInfoProject = (() => {
  const {chipLink, chipSection, infoRow} = DetailFormat;

  function html(project) {
    const members = project.members.map(person => chipLink(`/people/${person.id}`, esc(person.name)));
    const aircraft = project.drones.map(drone => chipLink(`/aircraft/${drone.id}`, esc(drone.name)));
    const dates = infoRow('Created', esc(Times.date(project.created_at)))
      + (project.archived ? infoRow('Archived', esc(Times.date(project.archived_at))) : '');
    return chipSection('Members', members)
      + (aircraft.length ? chipSection('Default aircraft', aircraft) : '')
      + `<details><summary>Project details</summary><div class="kv account-info">${dates}</div></details>`;
  }

  return {html};
})();
