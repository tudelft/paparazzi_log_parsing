// Export CSV: the entries in the list, of all its pages.
// From logbook-list.js: LogbookList.
window.LogbookCsv = (() => {
  const COLUMNS = [
    'flight_id', 'source_type', 'simulation', 'flight_count', 'record_kind', 'reference',
    'takeoff_utc', 'landing_utc', 'date_ok', 'date_estimated', 'date_override',
    'duration_s', 'distance_m', 'from_takeoff_m', 'max_from_takeoff_m',
    'aircraft', 'aircraft_uid', 'project_name', 'operator_name', 'operator_registration', 'operator_source',
    'category_label', 'authorisation_name', 'category_source', 'category_check', 'tags',
    'preflight', 'preflight_by', 'preflight_at', 'lmra',
    'takeoff_place', 'takeoff_lat', 'takeoff_lon', 'landing_place', 'landing_lat', 'landing_lon',
    'pic', 'pic_user', 'pac', 'pac_user', 'gcs', 'gcs_user', 'goal', 'comment',
  ];
  // Columns that are not simply the field of that name
  const VALUES = {
    simulation: flight => flight.simulation?.detected,
    lmra: flight => flight.preflight_special,
    tags: flight => (flight.tags || []).join('; '),
    pic_user: flight => flight.pic_user?.display_name,
    pac_user: flight => flight.pac_user?.display_name,
    gcs_user: flight => flight.gcs_user?.display_name,
  };

  const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const valueOf = (flight, column) => VALUES[column] ? VALUES[column](flight) : flight[column];
  const line = flight => COLUMNS.map(column => cell(valueOf(flight, column))).join(',');

  function download() {
    const csv = [COLUMNS.join(','), ...LogbookList.render().map(line)].join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
    link.download = 'logbook.csv';
    link.click();
  }

  return {download};
})();
