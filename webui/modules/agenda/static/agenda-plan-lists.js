// The projects, crew and aircraft of a team in Plan flight: chips with ✕, and a list to add one.
// From agenda-state.js: AgendaState, $. From agenda-plan-choice.js: AgendaPlanChoice.
// From agenda-plan-check.js: AgendaPlanCheck.
window.AgendaPlanLists = (() => {
  const {state} = AgendaState;
  const picId = () => Number($('planForm').pic_id.value);

  // Per list: its element, the texts, the options that can be added and what follows a change
  const LISTS = {
    projects: {
      element: 'planProjects',
      noun: 'project',
      choose: 'Add a project…',
      options: () => state.operations.projects,
      changed: () => AgendaPlanChoice.paint(),  // the first project decides the default operator and category
    },
    crew: {
      element: 'planCrew',
      noun: 'crew',
      choose: 'Add a person…',
      options: () => state.operations.people.filter(person => person.id !== picId()),
      changed: () => AgendaPlanCheck.refresh(),
    },
    drones: {
      element: 'planDrones',
      noun: 'aircraft',
      choose: 'Add an aircraft…',
      options: () => state.operations.drones,
      changed: () => AgendaPlanCheck.refresh(),
    },
  };

  const chosen = {projects: [], crew: [], drones: []};  // ids
  let teamNames = {};  // of the team's projects and aircraft, also those that cannot be chosen any more

  // The option with this id; one that cannot be chosen any more has only its name
  function find(list, id) {
    return state.operations[list === 'crew' ? 'people' : list].find(option => option.id === id)
      || {name: teamNames[list]?.[id]};
  }

  function label(option) {
    const status = option.status && option.status !== 'Ready' ? ` (${esc(option.status)})` : '';  // of an aircraft
    return esc(option.name || '?') + status;
  }

  function chipHtml(list, id) {
    const option = find(list, id);
    return `<span class="op-chip">${label(option)}<button type="button" aria-label="Remove ${esc(option.name || '?')}"
      onclick="AgendaPlanLists.remove('${list}', ${id})">✕</button></span>`;
  }

  function paintList(list) {
    const {element, noun, choose, options} = LISTS[list];
    const toAdd = options().filter(option => !chosen[list].includes(option.id));
    $(element).innerHTML = `${chosen[list].map(id => chipHtml(list, id)).join('')}
      <select aria-label="Add ${noun}" onchange="AgendaPlanLists.add('${list}', this.value)">
        <option value="">${choose}</option>
        ${toAdd.map(option => `<option value="${option.id}">${label(option)}</option>`).join('')}
      </select>`;
  }

  function change(list, ids) {
    chosen[list] = ids;
    if (list === 'crew') dropPic();
    paintList(list);
    LISTS[list].changed();
  }

  function add(list, value) {
    if (value) change(list, [...chosen[list], Number(value)]);
  }

  const remove = (list, id) => change(list, chosen[list].filter(other => other !== id));

  // Another PIC: that person is no longer crew, and the one before can be added
  function picChanged() {
    change('crew', chosen.crew);
  }

  function dropPic() {
    chosen.crew = chosen.crew.filter(id => id !== picId());
  }

  function firstProjects() {
    const {last_project_id: lastId, projects} = state.operations;
    if (lastId) return [lastId];
    return projects.length === 1 ? [projects[0].id] : [];
  }

  // Fills the lists from the team; without one (null) with the project of the last plan
  function start(team) {
    const idsOf = entries => entries.map(entry => entry.id);
    const namesOf = entries => Object.fromEntries(entries.map(entry => [entry.id, entry.name]));
    chosen.projects = team ? idsOf(team.projects) : firstProjects();
    chosen.crew = team ? idsOf(team.crew) : [];
    chosen.drones = team ? idsOf(team.drones) : [];
    teamNames = team ? {projects: namesOf(team.projects), drones: namesOf(team.drones)} : {};
    dropPic();
    Object.keys(LISTS).forEach(paintList);
  }

  const firstProject = () => find('projects', chosen.projects[0]);

  return {chosen, start, add, remove, picChanged, firstProject};
})();
