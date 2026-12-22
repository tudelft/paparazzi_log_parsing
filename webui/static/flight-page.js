// Loads the flight and starts every part of the page; the last flight-*.js script.

function showOnPath(time_s) {
  location.hash = 'path';
  if (map) show(nearestIndex(time_s)); else shared.t = time_s;
  selectTab('path');
}

fetch(`/api/flights/${flightId}/detail`).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  D = d;
  deriveGroundspeed(D.path || []);
  WaypointMoves.setup();
  FlightBattery.analyse();
  $('matlabMenu').innerHTML = logDownloadButtons(D.entry.sources) + IndiflightOpen.button(D.entry.sources) + MatlabExport.button(D.entry.sources);
  FlightEvents.setup();
  FlightModes.setup();
  ShowMenu.update();
  MediaSync.setup(flightId);
  Charts.setup(); applySharedCharts(); Overview.render(); FlightLists.render(); FlightChecklist.render(); FlightSoftware.render();
  FlightWeather.load(); selectTab(activeTab); paintFlightNav();
  EditFlight.renderButton(); MoreMenu.render(); LogInfo.load(); Transcript.load(); EditFlight.openAsked();
  $('allChanges').onchange = () => FlightLists.toFirstPage('changes');
  $('allMsgs').onchange = $('msgLevel').onchange = () => FlightLists.toFirstPage('msgs');
}).catch(err => { console.error(err); $('summary').textContent = typeof err === 'number' ? 'Flight not found (or not yours).' : 'Error: ' + err; });
