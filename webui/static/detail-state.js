// What the page of a person, aircraft, project or location knows, and small helpers.
const $ = id => document.getElementById(id);
const [, KIND, ID] = location.pathname.split('/');
const ITEM_ID = +ID;
const KINDS = {
  people: {label: 'Person', list: '/people', listLabel: 'People'},
  aircraft: {label: 'Aircraft', list: '/aircraft', listLabel: 'Aircraft'},
  projects: {label: 'Project', list: '/projects', listLabel: 'Projects'},
  locations: {label: 'Location', list: '/locations', listLabel: 'Locations'},
};
const ROLES = [['pic', 'PIC'], ['pac', 'PAC'], ['gcs', 'GCS operator']];
const TYPE = {onboard_sd: 'Onboard SD', gcs: 'GCS', px4_ulog: 'PX4', ardupilot: 'ArduPilot', mavlink_tlog: 'tlog',
  betaflight: 'Betaflight', indiflight: 'INDIFlight', blackbox: 'Blackbox'};
const ACCESS = {view: 'See logs', add: 'Add logs', edit: 'See, add and edit', full: 'See, add, edit and delete', manager: 'Manager'};
let D = null, me = null, map = null, mapLayer = null;
const pages = {flights: {page: 0, size: 20}, logs: {page: 0, size: 20}};
function shown() {
  return D.flights.filter(f => window.flightFilters.includes(f));
}

function shownLogs(list = shown()) {
  return window.flightFilters.logs(D.logs, D.flights, list);
}
