// The details of an aircraft on the Overview of its page.
// From detail-state.js: DetailState. From detail-format.js: DetailFormat. From detail-links.js: DetailLinks.
// From the theme: esc.
window.DetailInfoAircraft = (() => {
  const {counted, infoRow} = DetailFormat;
  const MODELS = {quad: 'Multirotor (quad)', plane: 'Fixed-wing (plane)'};

  // ---- Projects

  function periodText({start_date: start, end_date: end}) {
    if (start) return `${esc(start)}–${end ? esc(end) : 'now'}`;
    return end ? `until ${esc(end)}` : 'all dates';
  }

  const projectHtml = period => DetailLinks.item('projects', period.project_id, period.project_name)
    + ` <span class="mute">${periodText(period)}</span>`;

  function projectsHtml(aircraft) {
    const periods = aircraft.projects || [];
    if (periods.length) return periods.map(projectHtml).join('<br>');
    if (aircraft.default_project_id == null) return '';
    return DetailLinks.item('projects', aircraft.default_project_id, aircraft.default_project_name);
  }

  // ---- 3D model

  function modelHtml({model_3d: kind, model: file}) {
    if (kind === 'custom' && file) {
      return `Uploaded: <a href="${esc(file.url)}" download="${esc(file.name)}">${esc(file.name)}</a>`;
    }
    return esc(MODELS[kind] || kind);
  }

  // ---- Autopilot boards, for administrators: learned from logs whose name clearly matched this aircraft

  function boardChip(board) {
    const otherCount = board.other_count;
    const title = (board.source === 'manual' ? 'From a hand assignment' : 'Learned automatically')
      + ` · ${counted(board.log_count, 'log')}`
      + (otherCount ? ` · ${otherCount} linked to another aircraft by name` : '');
    return `<span class="chip" title="${title}"><span class="mono">${esc(board.mcu_uid)}</span>`
      + `${otherCount ? ' <span class="mute">also on another aircraft</span>' : ''}</span>`;
  }

  function boardsHtml(aircraft) {
    if (!DetailState.data.all) return '';
    return (aircraft.boards || []).map(boardChip).join(' ');
  }

  function html(aircraft) {
    const logNames = new Set([...aircraft.aliases, ...aircraft.logged_names]);
    return [
      infoRow('Fleet ID', esc(aircraft.unique_id)),
      infoRow('Status', esc(aircraft.status)),
      infoRow('Projects', projectsHtml(aircraft)),
      infoRow('Names in logs', esc([...logNames].join(', '))),
      infoRow('Aircraft IDs (ac_id)', esc(aircraft.ac_ids.join(', '))),
      infoRow('Manager', esc(aircraft.manager)),
      infoRow('Current user', esc(aircraft.current_user)),
      infoRow('Bought on', esc(aircraft.bought_on)),
      infoRow('Inventory project', esc(aircraft.inventory_project)),
      infoRow('3D model', modelHtml(aircraft)),
      infoRow('Comments', esc(aircraft.comments)),
      infoRow('Autopilot boards', boardsHtml(aircraft)),
    ].join('');
  }

  return {html};
})();
