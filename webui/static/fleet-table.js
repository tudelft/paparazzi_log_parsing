function periodText(p) {
  const name = p.project_name || '?';
  if (!p.start_date) return p.end_date ? `${name} until ${p.end_date}` : `${name} (current)`;  // no From: from the start
  if (!p.end_date) return `${name} from ${p.start_date} (current)`;
  return `${name} ${p.start_date}–${p.end_date}`;
}
// The fleet table alone: the search and the page redraw only this.
function renderFleet() {
  const q = ($('q').value || '').trim().toLowerCase();
  const status = $('statusFilter').value;
  const shown = data.drones.filter(d => matches(d, q, status));
  $('fleetCount').textContent = shown.length === data.drones.length ? String(shown.length) : `${shown.length} of ${data.drones.length}`;
  $('fleetCount').classList.toggle('tab-title', shown.length === data.drones.length);  // the tab has the total; "x of y" stays
  $('droneHead').innerHTML = '<tr>' + FLEET_COLUMNS.map(c => {
    if (!c.sort) return `<th data-col="${c.label}">${esc(c.label)}</th>`;
    const sorted = sortKey === c.sort;
    return `<th data-col="${c.label}" class="${c.num ? 'num' : ''}"${sorted ? ` aria-sort="${sortDesc ? 'descending' : 'ascending'}"` : ''}><span data-sort="${c.sort}" title="Sort by ${esc(c.label.toLowerCase())}">${esc(c.label)}${sorted ? (sortDesc ? ' ▼' : ' ▲') : ''}</span></th>`;
  }).join('') + '<th><span class="sr-only">Edit</span></th></tr>';
  const sorted = sortDrones(shown);
  page = Math.min(page, Math.max(0, Math.ceil(sorted.length / pageSize) - 1));
  window.viewState.rowsPager($('fleetPages'), page, pageSize, sorted.length, n => { page = n; window.viewState.save(true); renderFleet(); },
    s => { pageSize = s; page = 0; window.viewState.save(true); render(); });
  $('drones').innerHTML = sorted.slice(page * pageSize, (page + 1) * pageSize).map(d => {
    const st = d.status || '';
    const ps = d.projects || [];
    const project = currentProject(d);
    const history = ps.map(periodText).join('\n') || project || 'No project';
    const total = (d.log_count || 0) + (d.record_count || 0);
    const aliases = d.aliases || [];
    return `<tr data-id="${d.id}" title="Open the aircraft page of ${esc(d.name)}">
      <td data-col="Serial" class="serial" title="${esc(d.unique_id || '')}">${esc(d.unique_id || '')}</td>
      <td data-col="Aircraft">${st ? `<span class="status-dot st-${esc(st)}" title="${esc(st)}"></span>` : ''}<a href="/aircraft/${d.id}" title="Overview of ${esc(d.name)}: flights, people, places">${esc(d.name)}</a>${openIssuesHtml(d)}</td>
      <td data-col="Status">${st ? `<span class="badge st-${esc(st)}">${esc(st)}</span>` : ''}</td>
      <td data-col="Manager" title="${esc(d.manager || '')}">${esc(d.manager || '')}</td>
      <td data-col="Project" title="${esc(history)}">${project ? esc(project) : '<span class="mute">—</span>'}${ps.length > 1 ? ` <span class="mute">+${ps.length - 1}</span>` : ''}</td>
      <td data-col="Comments" class="mute" title="${esc(d.comments || '')}">${esc(d.comments || '')}</td>
      <td data-col="Flights" class="num" title="${d.log_count} uploaded log${d.log_count === 1 ? '' : 's'} · ${d.record_count || 0} paper record${d.record_count === 1 ? '' : 's'}">${total || '<span class="mute">0</span>'}</td>
      <td data-col="Aliases" title="${esc(aliases.join(', '))}">${aliases.length ? `<span class="chip">${esc(aliases[0])}</span>${aliases.length > 1 ? ` <span class="mute">+${aliases.length - 1}</span>` : ''}` : ''}</td>
      ${EditDialogs.rowButton(mayEdit(d), `Edit aircraft ${d.name}`, isAdmin())}</tr>`;
  }).join('')
    || `<tr><td colspan="${FLEET_COLUMNS.length + 1}" class="mute">${data.drones.length ? 'Nothing matches the filter.' : (isAdmin() ? 'No aircraft yet.' : 'No aircraft on your projects yet.')}</td></tr>`;
  // the name kept readable; Comments, Aircraft and Project share the room the others leave; Edit keeps its width
  fitFleet();
  window.viewState.ready();
}

// The open issues in the technical log of an aircraft: red when one grounds it
function openIssuesHtml(aircraft) {
  const count = aircraft.open_issues;
  if (!count) return '';
  const title = `${count} open issue${count > 1 ? 's' : ''} in the technical log${aircraft.grounded ? '; grounded' : ''}`;
  return ` <a class="issue-tag ${aircraft.grounded ? 'err' : 'warn'}" href="/aircraft/${aircraft.id}?tab=technical-log&amp;issues=open"
    title="${title}">⚠ ${count}</a>`;
}

// Puts the columns in the user's order and sizes them.
function fitFleet() {
  const table = $('drones').closest('table');
  tableColumns.arrange(table);
  const at = label => tableColumns.inOrder().findIndex(column => column.key === label);
  window.fitColumns(table, {grow: {[at('Aircraft')]: 1, [at('Project')]: 1, [at('Comments')]: 2}, primary: [at('Aircraft')],
    keep: [FLEET_COLUMNS.length]});
}

$('droneHead').onclick = e => {
  const th = e.target.closest('[data-sort]');
  if (!th) return;
  if (sortKey === th.dataset.sort) sortDesc = !sortDesc;
  else { sortKey = th.dataset.sort; sortDesc = ['flights', 'serial'].includes(sortKey); }
  page = 0;
  window.viewState.save(true);
  render();
};
// A row opens the aircraft page (its name is a link to it too); its Edit button opens Edit aircraft over the list,
// its ⋯ (administrators) the rare actions.
$('drones').onclick = e => {
  const tr = e.target.closest('tr[data-id]');
  const more = tr && e.target.closest('[data-row-more]');
  if (more) { moreOfAircraft(+tr.dataset.id, more); return; }
  if (tr && e.target.closest('[data-row-edit]')) { editAircraft(+tr.dataset.id); return; }
  if (!tr || e.target.closest('a, button, input, select')) return;
  const url = `/aircraft/${tr.dataset.id}`;
  if (e.metaKey || e.ctrlKey || e.button === 1) open(url, '_blank'); else location.href = url;
};
