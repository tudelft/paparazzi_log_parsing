// The tabs of the flight page, kept in the address (#path). activeTab and selectTab() are plain names, as other
// flight-*.js files and attachments.js use them.
// From flight-*.js: D, map, playing, shownAt, Charts, FlightMap, MessageSeries, Replay, SavedPlots, ViewLink,
// Full. From media-panels.js: MediaPanels.
let activeTab = 'overview';
const tabButtons = () => [...document.querySelectorAll('[data-tab]')];

// Shows a tab; Overview when the page does not have it
function selectTab(name) {
  const tabs = tabButtons();
  const isAvailable = tabs.some(tab => tab.dataset.tab === name && !tab.hidden);
  activeTab = isAvailable ? name : 'overview';
  for (const tab of tabs) {
    const isSelected = tab.dataset.tab === activeTab;
    tab.setAttribute('aria-selected', String(isSelected));
    tab.tabIndex = isSelected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !isSelected;
  }
  if (activeTab !== 'path' && playing) Replay.stop();
  window.Full?.tab(activeTab);  // not loaded yet at the first call, below
  if (activeTab === 'path' && D) showPath();
}

// The map is built when first shown; after that it takes the size it has now
function showPath() {
  MediaPanels.start();
  // Without the list, the charts have no messages to offer and the 3D view has no acceleration
  MessageSeries.start().then(Motion3d.renderMenu, () => {});
  SavedPlots.start(!ViewLink.hasCharts).catch(console.error);
  if (!map) {
    FlightMap.build();
    return;
  }
  map.invalidateSize();
  Charts.draw(shownAt);
}

// The arrow keys, Home and End in the tab list
function onTabKey(event) {
  const tabs = tabButtons().filter(tab => !tab.hidden);
  const index = tabs.indexOf(event.currentTarget);
  const indexOfKey = {
    ArrowRight: (index + 1) % tabs.length,
    ArrowLeft: (index + tabs.length - 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  };
  const next = tabs[indexOfKey[event.key]];
  if (!next) return;
  event.preventDefault();
  next.click();
  next.focus();
}

for (const tab of tabButtons()) {
  tab.onclick = () => {
    location.hash = tab.dataset.tab;
    selectTab(tab.dataset.tab);
  };
  tab.onkeydown = onTabKey;
}
addEventListener('hashchange', () => selectTab(location.hash.slice(1)));
selectTab(location.hash.slice(1));
