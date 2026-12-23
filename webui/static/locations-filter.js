// Which locations the list shows: the search box and the country above it.
// From locations-state.js: LocationsState, $. From the theme: esc, viewState.
window.LocationsFilter = (() => {
  const state = LocationsState;

  // ---- Names of countries

  let countryNames = {choices: null, byCode: null};  // a map: searching looks up a name for every place

  function countryName(code) {
    const {countries} = state.data;
    if (countryNames.choices !== countries) countryNames = {choices: countries, byCode: new Map(countries || [])};
    return countryNames.byCode.get(code) || code;
  }

  // ---- The choice of countries

  let urlCountry = '';  // from the URL, until the places are loaded and it can be chosen
  let placesOfChoices = null;  // the places the choices were made for: only new places change them

  function fillCountries() {
    const {places} = state.data;
    if (placesOfChoices === places) return;
    placesOfChoices = places;
    const select = $('placeCountry');
    const chosen = select.value || urlCountry;
    const codes = [...new Set(places.map(place => place.country).filter(Boolean))]
      .sort((a, b) => countryName(a).localeCompare(countryName(b)));
    const options = codes.map(code => `<option value="${esc(code)}">${esc(code)} · ${esc(countryName(code))}</option>`);
    select.innerHTML = `<option value="">All countries</option>${options.join('')}`;
    select.value = codes.includes(chosen) ? chosen : '';
    select.hidden = !codes.length;
    if (places.length) urlCountry = '';
  }

  // ---- Filtering

  const searchText = () => $('placeSearch').value.trim();
  const isActive = () => !!(searchText() || $('placeCountry').value);

  function shownPlaces() {
    const search = searchText().toLocaleLowerCase();
    const country = $('placeCountry').value;
    const searchedText = place =>
      [place.name, place.country, place.country && countryName(place.country)].join(' ').toLocaleLowerCase();
    return state.data.places.filter(place =>
      (!country || place.country === country) && searchedText(place).includes(search));
  }

  // Calls changed(isNewStep) after a change; for the search once typing pauses
  function onChange(changed) {
    const SEARCH_DELAY_MS = 150;
    let searchTimer = 0;
    $('placeSearch').oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => changed(false), SEARCH_DELAY_MS);
    };
    $('placeCountry').onchange = () => {
      urlCountry = '';
      changed(true);
    };
  }

  // ---- The URL

  function restore(params) {
    $('placeSearch').value = params.get('q') || '';
    urlCountry = params.get('country') || '';
    $('placeCountry').value = urlCountry;
  }

  function save(params) {
    viewState.set(params, 'q', $('placeSearch').value);
    viewState.set(params, 'country', $('placeCountry').value || urlCountry);
  }

  return {countryName, fillCountries, isActive, onChange, restore, save, shownPlaces};
})();
