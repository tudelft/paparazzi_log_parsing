// Loads the flight and starts every part of the page; the last flight-*.js script.

async function loadFlight() {
  const response = await fetch(`/api/flights/${flightId}/detail`);
  if (!response.ok) throw response.status;
  return response.json();
}

// The page is drawn in one go: all of startPage() runs before the browser shows anything of it
function showContent() {
  document.querySelector('main').classList.remove('loading');
}

// The order matters: the first ones prepare D, and selectTab() may build the map from what the ones before it set up
function startPage() {
  showContent();
  deriveGroundspeed(D.path || []);
  WaypointMoves.setup();
  FlightBattery.analyse();
  renderDownloads(D.entry.sources);
  FlightEvents.setup();
  FlightModes.setup();
  ShowMenu.update();
  MediaSync.setup(flightId);
  Charts.setup();
  Instruments.setup();
  ViewLink.applyCharts();
  Overview.render();
  FlightLists.render();
  FlightChecklist.render();
  FlightSoftware.render();
  FlightConfiguration.render();
  FlightWeather.load();
  selectTab(activeTab);
  FlightNav.render();
  EditFlight.renderButton();
  MoreMenu.render();
  LogInfo.load();
  Modules.call('flight.start', D);
  EditFlight.openAsked();
  $('allChanges').onchange = () => FlightLists.toFirstPage('changes');
  $('allMsgs').onchange = $('msgLevel').onchange = () => FlightLists.toFirstPage('msgs');
}

function renderDownloads(sources) {
  $('matlabMenu').innerHTML = logDownloadButtons(sources) + IndiflightOpen.button(sources)
    + MatlabExport.button(sources);
}

function showError(error) {
  console.error(error);
  showContent();
  const isStatus = typeof error === 'number';
  $('summary').textContent = isStatus ? 'Flight not found (or not yours).' : 'Error: ' + error;
}

loadFlight().then(flight => {
  D = flight;
  startPage();
}).catch(showError);
