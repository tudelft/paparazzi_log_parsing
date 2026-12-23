let countryNames = {list: null, byCode: null};  // looked up per place while searching: a map, not a search
const countryName = code => {
  if (countryNames.list !== placeData.countries) countryNames = {list: placeData.countries, byCode: new Map(placeData.countries || [])};
  return countryNames.byCode.get(code) || code;
};
function shownPlaces() {
  const query = $('placeSearch').value.trim().toLocaleLowerCase(), country = $('placeCountry').value;
  return placeData.places.filter(p => (!country || p.country === country)
    && [p.name, p.country, p.country && countryName(p.country)].join(' ').toLocaleLowerCase().includes(query));
}
