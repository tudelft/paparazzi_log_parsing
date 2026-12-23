// What the Locations page knows (the answer of /api/places) and small helpers.
// Shared by the other locations-*.js files; the page of one location is in detail-*.js.
// From theme-view-state.js: viewState.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.LocationsState = (() => {
  const state = {
    // From /api/places: the named places, the dots where flights took off or landed, and what this person may do
    data: {places: [], points: [], admin: false},
    isLoaded: false,  // the data came from the server
  };

  const isAdmin = () => !!state.data.admin;

  const saveUrl = (isNewStep = false) => window.viewState.save(isNewStep);

  const pageErrors = new Map();  // what went wrong ('account', 'places'): its text

  // '' when it works after all
  function showError(source, text) {
    pageErrors.set(source, text);
    $('err').textContent = [...pageErrors.values()].filter(Boolean).join(' · ');
  }

  // The page of one location; in a new tab with Cmd or Ctrl
  function openPlace(id, event) {
    const url = `/locations/${id}`;
    if (event?.metaKey || event?.ctrlKey) open(url, '_blank');
    else location.href = url;
  }

  return Object.assign(state, {isAdmin, openPlace, saveUrl, showError});
})();
