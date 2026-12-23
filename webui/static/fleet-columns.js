// Overview columns (widths: fitColumns) and sorting. Default: serial, newest TUD number first; other serials after, by name.
const FLEET_COLUMNS = [
  {label: 'Serial', sort: 'serial'}, {label: 'Aircraft', sort: 'name'}, {label: 'Status', sort: 'status'},
  {label: 'Manager', sort: 'manager'}, {label: 'Project', sort: 'project'},
  {label: 'Comments'}, {label: 'Flights', sort: 'flights', num: true}, {label: 'Aliases'}];
let sortKey = 'serial', sortDesc = true, page = 0, pageSize = 20;
const tudNumber = d => { const m = /^TUD(\d{5})$/i.exec((d.unique_id || '').trim()); return m ? +m[1] : null; };
const currentProject = d => { const ps = d.projects || []; const c = ps.find(p => !p.end_date) || ps[ps.length - 1];
  return (c ? c.project_name : d.default_project_name || d.inventory_project) || ''; };
function sortDrones(list) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'});
  const text = f => (a, b) => (f(a) || '').localeCompare(f(b) || '', undefined, {sensitivity: 'base'}) || byName(a, b);
  const compare = {
    name: byName, status: text(d => d.status), manager: text(d => d.manager), project: text(currentProject),
    flights: (a, b) => ((a.log_count || 0) + (a.record_count || 0)) - ((b.log_count || 0) + (b.record_count || 0)) || byName(a, b),
  }[sortKey];
  if (!compare) {  // serial: TUD numbers first (newest first by default), then other serials by name
    return [...list].sort((a, b) => {
      const x = tudNumber(a), y = tudNumber(b);
      if (x !== null && y !== null) return sortDesc ? y - x : x - y;
      if (x !== null || y !== null) return x !== null ? -1 : 1;
      return byName(a, b);
    });
  }
  return [...list].sort((a, b) => sortDesc ? compare(b, a) : compare(a, b));
}
