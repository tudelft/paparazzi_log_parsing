// Compact list (search and country first) with Name, Flights and Time columns, paged at the bottom; as many rows per
// page as fit beside the map (12 on a phone). The selected location's details and actions are a card on the map.
// Page, sort, search, country and selection are kept in the URL.
let placePage = 0, placeSort = 'name', placeDesc = false;
function placePageSize() {
  if (matchMedia('(max-width: 820px)').matches) return 12;
  // measured from the rendered list when there is one (row, header and pager heights), else estimated
  const side = document.querySelector('.places-side');
  const row = document.querySelector('.place-row')?.getBoundingClientRect().height || 36;
  const head = document.querySelector('.place-head')?.getBoundingClientRect().height || 30;
  const pager = 44;
  return Math.max(5, Math.floor((side.clientHeight - pager - head - 2) / row));
}
let resizeFrame = 0;  // once per frame while the window is resized
addEventListener('resize', () => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(() => { if (placeData) renderTable(); }); });
const PLACE_SORTS = {name: (a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: 'base'}),
  flights: (a, b) => a.flights - b.flights, time: (a, b) => a.seconds - b.seconds};
const sortedPlaces = () => shownPlaces().sort((a, b) => (placeDesc ? -1 : 1) * PLACE_SORTS[placeSort](a, b) || PLACE_SORTS.name(a, b));
function sortPlace(key) {
  if (placeSort === key) placeDesc = !placeDesc; else { placeSort = key; placeDesc = key !== 'name'; }
  placePage = 0; saveState(true); renderTable();
}
let countriesOf = null;  // the places the country choices were made for: only new places change them
function renderTable() {
  if (countriesOf !== placeData.places) {
    countriesOf = placeData.places;
    const used = [...new Set(placeData.places.map(p => p.country).filter(Boolean))].sort((a, b) => countryName(a).localeCompare(countryName(b)));
    const chosen = $('placeCountry').value || pendingCountry;
    $('placeCountry').innerHTML = '<option value="">All countries</option>'
      + used.map(c => `<option value="${esc(c)}">${esc(c)} · ${esc(countryName(c))}</option>`).join('');
    $('placeCountry').value = used.includes(chosen) ? chosen : '';
    $('placeCountry').hidden = !used.length;
    if (placeData.places.length) pendingCountry = '';
  }
  const list = sortedPlaces();
  const PLACE_PAGE = placePageSize();
  $('placeCount').textContent = list.length === placeData.places.length ? String(list.length) : `${list.length} of ${placeData.places.length}`;
  placePage = Math.min(placePage, Math.max(0, Math.ceil(list.length / PLACE_PAGE) - 1));
  const query = $('placeSearch').value.trim();
  const arrow = key => placeSort === key ? (placeDesc ? ' ▼' : ' ▲') : '';
  const admin = isAdmin();  // the Edit button of each row (only administrators edit locations)
  $('placeList').classList.toggle('with-edit', admin);
  const head = `<div class="place-head"><button type="button" onclick="sortPlace('name')">Name${arrow('name')}</button>
    <button type="button" class="num" onclick="sortPlace('flights')">Flights${arrow('flights')}</button><button type="button" class="num" onclick="sortPlace('time')">Time${arrow('time')}</button>${admin ? '<span></span>' : ''}</div>`;
  const time = s => { const t = fmtHours(s); return t.startsWith('0h ') ? t.slice(3) : t; };
  $('placeList').innerHTML = (list.length ? head : '') + list.slice(placePage * PLACE_PAGE, (placePage + 1) * PLACE_PAGE).map(p => `
    <div class="place-row" data-id="${p.id}" title="Open the location page of ${esc(p.name)}">
      <span class="name">${esc(p.name)}${p.country ? ` <span class="mute" title="${esc(countryName(p.country))}">· ${esc(p.country)}</span>` : ''}${p.indoor ? ' <span class="mute">· indoors</span>' : ''}</span>
      <span class="num mute" title="${p.flights ? `${p.flights} flight${p.flights === 1 ? '' : 's'}, ${esc(time(p.seconds))}` : 'No flights'}">${p.flights || '—'}</span><span class="num mute">${p.flights ? time(p.seconds) : ''}</span>
      ${admin ? `<span class="row-edit"><button type="button" class="sec" data-row-edit title="Edit location ${esc(p.name)}">Edit</button>
        <button type="button" class="sec" data-row-more aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(p.name)}" title="Edit boundary, delete">⋯</button></span>` : ''}</div>`).join('')
    || `<div class="empty mute">${query || $('placeCountry').value ? 'No matching locations.' : placeData.admin ? 'No places yet.' : 'No named places on your flights yet.'}</div>`;
  // a row opens the location page; its Edit button opens Edit location over the list, its ⋯ the rare actions
  for (const row of $('placeList').querySelectorAll('.place-row')) row.onclick = e => {
    const more = e.target.closest('[data-row-more]');
    if (more) moreOfPlace(+row.dataset.id, more);
    else if (e.target.closest('[data-row-edit]')) editPlace(+row.dataset.id); else openPlace(+row.dataset.id, e);
  };
  window.viewState.pager($('placePages'), placePage, PLACE_PAGE, list.length, n => { placePage = n; saveState(true); renderTable(); });
  $('placePages').hidden = list.length <= PLACE_PAGE;
}
const openPlace = (id, e) => { const url = `/locations/${id}`; if (e?.metaKey || e?.ctrlKey) open(url, '_blank'); else location.href = url; };
let pendingCountry = '', pendingPlace = null;
function saveState(push = false) { window.viewState.save(push); }
