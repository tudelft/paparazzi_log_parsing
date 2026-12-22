function paintCrew() {
  const f = $('planForm'), pic = +f.pic_id.value;
  planCrew = planCrew.filter(id => id !== pic);
  const name = id => (ops.people.find(x => x.id === id) || {name: '?'}).name;
  $('planCrew').innerHTML = planCrew.map(id => `<span class="op-chip">${esc(name(id))}<button type="button" aria-label="Remove ${esc(name(id))}" onclick="planCrew = planCrew.filter(x => x !== ${id}); paintCrew(); prepare()">✕</button></span>`).join('')
    + `<select aria-label="Add crew" onchange="if (this.value) { planCrew.push(+this.value); paintCrew(); prepare(); }"><option value="">Add a person…</option>${
      ops.people.filter(x => x.id !== pic && !planCrew.includes(x.id)).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>`;
}
function paintProjects() {
  const name = id => (ops.projects.find(x => x.id === id) || {name: planProjectNames[id] || '?'}).name;
  $('planProjects').innerHTML = planProjects.map(id => `<span class="op-chip">${esc(name(id))}<button type="button" aria-label="Remove ${esc(name(id))}" onclick="planProjects = planProjects.filter(x => x !== ${id}); paintProjects()">✕</button></span>`).join('')
    + `<select aria-label="Add project" onchange="if (this.value) { planProjects.push(+this.value); paintProjects(); }"><option value="">Add a project…</option>${
      ops.projects.filter(x => !planProjects.includes(x.id)).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>`;
  paintChoice();
}
let planProjectNames = {};
function paintDrones() {
  const drone = id => ops.drones.find(x => x.id === id) || {name: planDroneNames[id] || '?'};
  const label = x => esc(x.name) + (x.status && x.status !== 'Ready' ? ' (' + esc(x.status) + ')' : '');
  $('planDrones').innerHTML = planDrones.map(id => `<span class="op-chip">${label(drone(id))}<button type="button" aria-label="Remove ${esc(drone(id).name)}" onclick="planDrones = planDrones.filter(x => x !== ${id}); paintDrones(); prepare()">✕</button></span>`).join('')
    + `<select aria-label="Add aircraft" onchange="if (this.value) { planDrones.push(+this.value); paintDrones(); prepare(); }"><option value="">Add an aircraft…</option>${
      ops.drones.filter(x => !planDrones.includes(x.id)).map(x => `<option value="${x.id}">${label(x)}</option>`).join('')}</select>`;
}
