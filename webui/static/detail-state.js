// What the page of an item (a person, aircraft, project or location; detail.html) knows: which item, its data and
// flights, the open tab and pages; and small helpers. Shared by the other detail-*.js files.
// From the theme: flightFilters, viewState.

window.$ = id => document.getElementById(id);

window.DetailState = (() => {
  const [, kind, id] = location.pathname.split('/');

  const state = {
    kind,  // 'people', 'aircraft', 'projects' or 'locations'
    itemId: Number(id),
    me: null,  // the account, from /api/me
    // GET /api/detail/<kind>/<id>: {item, flights, logs, all}; `all`: an administrator, who sees everything
    data: null,
    operators: [],  // for the details of a location
    authorisations: [],

    // In the page's URL or its history entry, see detail-page.js
    tab: 'overview',
    pages: {  // of the tables; `page` from 0, from 1 in the URL
      flights: {page: 0, size: 20},
      logs: {page: 0, size: 20},
    },
    openBreakdowns: new Set(),  // titles of the breakdown cards that show all rows
  };

  // The crew roles of a flight, as [key, label]; <key>_user of a flight is the person
  const ROLES = [['pic', 'PIC'], ['pac', 'PAC'], ['gcs', 'GCS operator']];

  // The flights in the flight filters
  const shownFlights = () => state.data.flights.filter(flight => window.flightFilters.includes(flight));

  const shownLogs = (flights = shownFlights()) =>
    window.flightFilters.logs(state.data.logs, state.data.flights, flights);

  const saveUrl = isNewStep => window.viewState.save(isNewStep);

  return Object.assign(state, {ROLES, saveUrl, shownFlights, shownLogs});
})();
