// What the Logbook knows, and what the ticked entries are.
const $ = id => document.getElementById(id);
let flights = [], page = 0, pageSize = 20, me = null, projects = [], people = [];
const selected = new Set();
const openGroups = new Set();
const exportable = f => MatlabExport.available(f.sources);
// Every entry can be ticked (paper records too); the selection bar then offers what applies to all ticked entries.
const selectable = () => true;
const selectOn = () => !hiddenColumns.has('Select');  // the tick-box column can be switched off under Columns
const pickedFlights = () => flights.filter(f => crewIds(f).some(id => selected.has(id)));
const pickedLogs = () => noFlightLogs.filter(l => selected.has(l.record_key));
let loadGeneration = 0;
const open_ = new Set();
const crewIds = f => f.manual_id ? [`paper:${f.manual_id}`] : [...new Set([f.flight_id, ...(f.sources || []).map(s => s.flight_id)].filter(id => id != null))].map(id => `log:${id}`);
const TYPE_LABEL = {onboard_sd: 'SD', gcs: 'GCS', px4_ulog: 'PX4', ardupilot: 'ArduPilot', mavlink_tlog: 'tlog',
  betaflight: 'Betaflight', indiflight: 'INDIFlight', blackbox: 'Blackbox'};
