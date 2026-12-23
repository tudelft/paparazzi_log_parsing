// The list beside the map: Name, Flights and Time (the headers sort), as many rows per page as fit beside the map.
// A row opens the location page (its name is a link: keyboard, new tab); administrators also get its Edit button and ⋯
// (edit-dialogs.js).
// From locations-state.js: LocationsState, $. From locations-filter.js: LocationsFilter. From locations-page.js, once
// the page runs: LocationsPage. From the theme: esc, viewState. From edit-dialogs.js: EditDialogs.
window.LocationsList = (() => {
  const state = LocationsState;
  const {countryName} = LocationsFilter;

  let page = 0;  // from 0; from 1 in the URL
  let sortKey = 'name';  // of ORDERS
  let isDescending = false;

  // ---- Order

  const byName = (a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
  const ORDERS = {
    name: byName,
    flights: (a, b) => a.flights - b.flights,
    time: (a, b) => a.seconds - b.seconds,
  };

  function sortedPlaces() {
    const direction = isDescending ? -1 : 1;
    return LocationsFilter.shownPlaces().sort((a, b) => direction * ORDERS[sortKey](a, b) || byName(a, b));
  }

  // A click on a header: the other way round, or by that column (numbers from high to low)
  function sortBy(key) {
    isDescending = sortKey === key ? !isDescending : key !== 'name';
    sortKey = key;
    showPage(0);
  }

  // ---- Pages

  const PHONE_ROWS = 12;
  const MIN_ROWS = 5;
  const PAGER_HEIGHT_PX = 44;
  const BORDERS_PX = 2;
  const ROW_BORDER_PX = 1;  // the first row, measured here, is the only one without it

  // Measured from the rows on screen, or estimated when there are none yet
  function pageSize() {
    if (matchMedia('(max-width: 820px)').matches) return PHONE_ROWS;
    const heightOf = (selector, estimate) =>
      document.querySelector(selector)?.getBoundingClientRect().height || estimate;
    const rowHeight = heightOf('.place-row', 35) + ROW_BORDER_PX;
    const headHeight = heightOf('.place-head', 30);
    const freeHeight = document.querySelector('.places-side').clientHeight - PAGER_HEIGHT_PX - headHeight - BORDERS_PX;
    return Math.max(MIN_ROWS, Math.floor(freeHeight / rowHeight));
  }

  function showPage(newPage, isNewStep = true) {
    page = newPage;
    state.saveUrl(isNewStep);
    render();
  }

  // The page with this location, for the next time the list is drawn
  function turnTo(id) {
    const index = sortedPlaces().findIndex(place => place.id === id);
    if (index >= 0) page = Math.floor(index / pageSize());
  }

  // ---- HTML

  // '1h 05m', or '05m' under an hour
  function flightTime(seconds) {
    const allMinutes = Math.floor(Math.max(0, Math.round(seconds || 0)) / 60);
    const hours = Math.floor(allMinutes / 60);
    const minutes = `${String(allMinutes % 60).padStart(2, '0')}m`;
    return hours ? `${hours}h ${minutes}` : minutes;
  }

  function arrow(key) {
    if (sortKey !== key) return '';
    return isDescending ? ' ▼' : ' ▲';
  }

  function headHtml() {
    return `<div class="place-head">
      <button type="button" onclick="LocationsList.sortBy('name')">Name${arrow('name')}</button>
      <button type="button" class="num" onclick="LocationsList.sortBy('flights')">Flights${arrow('flights')}</button>
      <button type="button" class="num" onclick="LocationsList.sortBy('time')">Time${arrow('time')}</button>
      ${state.isAdmin() ? '<span></span>' : ''}
    </div>`;
  }

  function nameHtml({id, name, country, indoor}) {
    const countryHtml = country
      ? ` <span class="mute" title="${esc(countryName(country))}">· ${esc(country)}</span>`
      : '';
    const indoorHtml = indoor ? ' <span class="mute">· indoors</span>' : '';
    return `<a class="name" href="/locations/${id}">${esc(name)}${countryHtml}${indoorHtml}</a>`;
  }

  function flightsHtml({flights, seconds}) {
    if (!flights) return '<span class="num mute" title="No flights">—</span><span class="num mute"></span>';
    const time = flightTime(seconds);
    return `<span class="num mute" title="${flights} flight${flights === 1 ? '' : 's'}, ${time}">${flights}</span>
      <span class="num mute">${time}</span>`;
  }

  function editHtml({name}) {
    return `<span class="row-edit">
      <button type="button" class="sec" data-row-edit title="Edit location ${esc(name)}">Edit</button>
      <button type="button" class="sec" data-row-more aria-haspopup="menu" aria-expanded="false"
        aria-label="More actions for ${esc(name)}" title="Edit boundary, delete">⋯</button>
    </span>`;
  }

  function rowHtml(place) {
    return `<div class="place-row" data-id="${place.id}" title="Open the location page of ${esc(place.name)}">
      ${nameHtml(place)}
      ${flightsHtml(place)}
      ${state.isAdmin() ? editHtml(place) : ''}
    </div>`;
  }

  function emptyText() {
    if (LocationsFilter.isActive()) return 'No matching locations.';
    return state.isAdmin() ? 'No places yet.' : 'No named places on your flights yet.';
  }

  // ---- Drawing

  function render() {
    if (!state.isLoaded) return;  // keeps the page number of the URL
    LocationsFilter.fillCountries();
    const places = sortedPlaces();
    const total = state.data.places.length;
    const size = pageSize();
    const lastPage = Math.max(0, Math.ceil(places.length / size) - 1);
    page = Math.min(page, lastPage);
    $('placeCount').textContent = places.length === total ? String(total) : `${places.length} of ${total}`;
    const list = $('placeList');
    list.classList.toggle('with-edit', state.isAdmin());
    list.innerHTML = places.length
      ? headHtml() + places.slice(page * size, (page + 1) * size).map(rowHtml).join('')
      : `<div class="empty mute">${emptyText()}</div>`;
    window.viewState.pager($('placePages'), page, size, places.length, newPage => showPage(newPage));
    $('placePages').hidden = places.length <= size;
  }

  // ---- Clicks

  $('placeList').onclick = event => {
    const row = event.target.closest('.place-row');
    if (!row || event.target.closest('a')) return;
    const id = Number(row.dataset.id);
    const reload = {saved: LocationsPage.load, deleted: LocationsPage.load};
    const moreButton = event.target.closest('[data-row-more]');
    if (moreButton) EditDialogs.more('location', id, moreButton, reload);  // a second click closes it
    else if (event.target.closest('[data-row-edit]')) EditDialogs.open('location', id, reload);
    else state.openPlace(id, event);
  };

  LocationsFilter.onChange(isNewStep => showPage(0, isNewStep));

  let resizeFrame = 0;  // once per frame while the window is resized
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(render);
  });

  // ---- The URL

  function restore(params) {
    page = window.viewState.integer(params.get('page'), 1) - 1;
    const [key, direction] = (params.get('sort') || 'name-asc').split('-');
    sortKey = ORDERS[key] ? key : 'name';
    isDescending = direction === 'desc';
  }

  function save(params) {
    window.viewState.set(params, 'page', page + 1, 1);
    window.viewState.set(params, 'sort', `${sortKey}-${isDescending ? 'desc' : 'asc'}`, 'name-asc');
  }

  return {render, restore, save, sortBy, turnTo};
})();
