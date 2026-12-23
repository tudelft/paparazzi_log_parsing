// The Details card of the Overview.
// Locations: the names of operators and authorisations for its details
let operators = [], authorisations = [];
function chipSection(title, items) {
  return `<h3 class="detail-label">${esc(title)} <span class="detail-count">· ${items.length}</span></h3>
    <div class="detail-chips">${items.slice(0, 5).join('') || '<span class="mute">None</span>'}</div>
    ${items.length > 5 ? `<details><summary>Show all ${items.length}</summary><div class="detail-chips">${items.slice(5).join('')}</div></details>` : ''}`;
}

function renderInfo() {
  const it = D.item;
  let html = '';
  if (KIND === 'people') {
    const q = it.qualifications;
    const names = (it.names || it.aliases || []).filter(name => name !== it.name);
    const projects = it.projects || [];
    html = `<h3 class="detail-label">Projects <span class="detail-count">· ${projects.length}</span></h3>
      <div class="detail-chips">${projects.map(p => `<a class="project-chip" href="/projects/${p.id}">${esc(p.name)}</a>`).join('') || '<span class="mute">None</span>'}</div>`;
    const drones = it.responsible_for || [];  // issue 225: the drones this person is the responsible person of
    if (drones.length) {
      html += chipSection('Responsible for', drones.map(d => `<a class="project-chip" href="/aircraft/${d.id}"
        title="${esc([d.unique_id, d.status].filter(Boolean).join(' · ') || 'No serial or status')}">${esc(d.name)}${d.unique_id
          ? ` <span class="mute">${esc(d.unique_id)}</span>` : ''}${d.status ? ` <span class="mute">· ${esc(d.status)}</span>` : ''}</a>`));
    }
    if (q) {
      const approved = q.items.filter(item => item.status === 'approved');
      const current = approved.filter(item => !item.expired);
      const past = approved.filter(item => item.expired);
      const qualificationChips = items => items.map(item => {
        const dates = [item.number ? `Number ${item.number}` : '', item.valid_from ? `Valid from ${item.valid_from}` : '',
          item.valid_until ? `${item.expired ? 'Expired on' : 'Valid until'} ${item.valid_until}` : '',
          item.internal ? 'Internal' : ''].filter(Boolean).join(' · ');
        const file = `/api/qualification-submissions/${item.id}/evidence`;
        const name = !item.has_evidence ? `<span>${esc(item.category)}</span>`
          : item.viewable ? `<a href="${file}/view" target="_blank" rel="noopener" title="View in a new tab">${esc(item.category)}</a>`
          : `<a href="${file}" title="Download">${esc(item.category)}</a>`;
        const number = item.number ? `<span class="qual-number">${esc(item.number)}</span>` : '';
        const download = item.has_evidence && item.viewable ? `<a class="qual-dl" href="${file}" title="Download" aria-label="Download ${esc(item.category)}">`
          + '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></a>' : '';
        return `<span class="chip qual-chip${item.expired ? ' expired' : ''}${download ? '' : ' plain'}" title="${esc(dates)}">${name}${number}${download}</span>`;
      }).join('');
      // one line per type group (People → Qualification types): its name, then its chips
      const grouped = items => window.inTypeGroups(items,
        name => `<span class="chip-group-name">${esc(name)}</span>`, list => `<div class="detail-chips">${qualificationChips(list)}</div>`);
      const chipList = items => items.some(i => (i.grp || '').trim()) ? `<div class="chip-groups">${grouped(items)}</div>`
        : `<div class="detail-chips">${qualificationChips(items)}</div>`;
      html += `<h3 class="detail-label">Current qualifications <span class="detail-count">· ${current.length}</span></h3>
        ${current.length ? chipList(current) : '<div class="detail-chips"><span class="mute">None approved.</span></div>'}
        <details><summary>Past qualifications <span class="detail-count">· ${past.length}</span></summary>
        ${past.length ? chipList(past) : '<div class="detail-chips"><span class="mute">None</span></div>'}</details>`;
    }
    if (!personAdmin && it.self) html += `<details><summary>Account details</summary><div class="kv account-info">${
      kv('Username', esc(it.username)) + kv('Email', it.email ? `<a href="mailto:${esc(it.email)}">${esc(it.email)}</a>` : '')
      + kv('Other names / aliases', esc(names.join(', ')))
      + kv('Default project', it.default_project ? link('projects', it.default_project.id, it.default_project.name) : '')
      + kv('Account created', esc(fmtDate(it.created_at))) + kv('Last sign-in', esc(fmtTime(it.last_login)))
    }</div></details>`;
  } else if (KIND === 'aircraft') {
    html = kv('Fleet ID', esc(it.unique_id)) + kv('Status', esc(it.status))
      + kv('Projects', (it.projects || []).length
        ? it.projects.map(p => `${link('projects', p.project_id, p.project_name)} <span class="mute">${p.start_date ? `${esc(p.start_date)}–${p.end_date ? esc(p.end_date) : 'now'}` : p.end_date ? `until ${esc(p.end_date)}` : 'all dates'}</span>`).join('<br>')
        : (it.default_project_id != null ? link('projects', it.default_project_id, it.default_project_name) : ''))
      + kv('Names in logs', esc([...new Set([...it.aliases, ...it.logged_names])].join(', ')))
      + kv('Aircraft IDs (ac_id)', esc(it.ac_ids.join(', ')))
      + kv('Manager', esc(it.manager)) + kv('Current user', esc(it.current_user))
      + kv('Bought on', esc(it.bought_on)) + kv('Inventory project', esc(it.inventory_project))
      + kv('3D model', it.model_3d === 'custom' && it.model ? `Uploaded: <a href="${esc(it.model.url)}" download="${esc(it.model.name)}">${esc(it.model.name)}</a>`
        : esc({quad: 'Multirotor (quad)', plane: 'Fixed-wing (plane)'}[it.model_3d] || it.model_3d))
      + kv('Comments', esc(it.comments))
      // administrators: the autopilot boards learned from logs whose name clearly matched this aircraft
      + (D.all && (it.boards || []).length ? kv('Autopilot boards', it.boards.map(b => `<span class="chip" title="${b.source === 'manual' ? 'From a hand assignment' : 'Learned automatically'} · ${b.log_count} log${b.log_count === 1 ? '' : 's'}${b.other_count ? ` · ${b.other_count} linked to another aircraft by name` : ''}"><span class="mono">${esc(b.mcu_uid)}</span>${b.other_count ? ' <span class="mute">also on another aircraft</span>' : ''}</span>`).join(' ')) : '');
  } else if (KIND === 'projects') {
    html = chipSection('Members', it.members.map(m => `<a class="project-chip" href="/people/${m.id}">${esc(m.name)}</a>`))
      + (it.drones.length ? chipSection('Default aircraft', it.drones.map(d => `<a class="project-chip" href="/aircraft/${d.id}">${esc(d.name)}</a>`)) : '')
      + `<details><summary>Project details</summary><div class="kv account-info">${kv('Created', esc(fmtDate(it.created_at)))}${it.archived ? kv('Archived', esc(fmtDate(it.archived_at))) : ''}</div></details>`;
  } else if (KIND === 'locations') {
    const sh = it.shape;
    const operator = operators.find(o => o.id === it.operator_id), auth = authorisations.find(a => a.id === it.authorisation_id);
    const category = it.authorisation_id ? (auth ? `${CATEGORY_LABELS[auth.category] || auth.category} · ${auth.name}` : 'Authorisation')
      : it.category ? CATEGORY_LABELS[it.category] || it.category : '';
    const row = (k, v) => kv(k, v);
    html = `<div class="kv account-info">${
      kv('Short name', esc(it.short_name || ''))
      + kv('Country', it.country ? esc(`${it.country} · ${it.country_name || it.country}`) : '')
      + kv('Operator', operator ? esc(operatorLabel(operator)) : '<span class="mute">No preference: the project\'s, else our own</span>')
      + kv('Category', category ? esc(category) : '<span class="mute">No preference: the project\'s, else OPEN</span>')
      + Modules.html('locations.details', it, row, !!D.all)
    }</div><details><summary>Area details</summary><div class="kv account-info">${
      kv('Shape', sh.type === 'circle' ? `Circle, ${fmtDist(sh.radius_m)} radius` : `Area with ${sh.points.length} corners`)
    }</div></details>`;
  }
  $('infoHeading').hidden = KIND !== 'aircraft';
  $('info').className = KIND !== 'aircraft' ? 'person-info' : 'kv';
  $('info').innerHTML = html || '<span class="mute">No details.</span>';
}
