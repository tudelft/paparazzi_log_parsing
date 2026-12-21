// Loads the flight and starts every part of the page; the last flight-*.js script.

function showOnPath(time_s) {
  location.hash = 'path';
  if (map) show(nearestIndex(time_s)); else shared.t = time_s;
  selectTab('path');
}

fetch(`/api/flights/${flightId}/detail`).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  D = d;
  deriveGroundspeed(D.path || []);
  setupWaypointMoves();
  runBattery();
  $('matlabMenu').innerHTML = logDownloadButtons(D.entry.sources) + IndiflightOpen.button(D.entry.sources) + MatlabExport.button(D.entry.sources);
  FlightEvents.setup();
  FlightModes.setup();
  ShowMenu.update();
  MediaSync.setup(flightId);
  setAvailableSeries(); applySharedCharts(); renderSummary(); renderLists(); renderMisc(); loadWeather(); selectTab(activeTab); paintFlightNav();
  paintEditButton(); paintMore(); loadLogInfo(); Transcript.load(); openAskedEdit();
  $('allChanges').onchange = () => { listPages.changes = 0; renderLists(); };
  $('allMsgs').onchange = $('msgLevel').onchange = () => { listPages.msgs = 0; renderLists(); };
}).catch(err => { console.error(err); $('summary').textContent = typeof err === 'number' ? 'Flight not found (or not yours).' : 'Error: ' + err; });
