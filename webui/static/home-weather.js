// The Today card of the Home page: the forecast at the chosen place (?place= in the URL; the default comes from My
// account), with a line below it from modules (page hook home.today).
// From home-state.js: HomeState, $. From the theme: api, esc, Modules.
window.HomeWeather = (() => {
  const state = HomeState;

  // WMO weather codes, each line up to and including its code
  const SKIES = [
    {upTo: 0, icon: '☀️', name: 'Clear'},
    {upTo: 2, icon: '⛅', name: 'Partly cloudy'},
    {upTo: 3, icon: '☁️', name: 'Overcast'},
    {upTo: 48, icon: '🌫️', name: 'Fog'},
    {upTo: 57, icon: '🌦️', name: 'Drizzle'},
    {upTo: 67, icon: '🌧️', name: 'Rain'},
    {upTo: 77, icon: '🌨️', name: 'Snow'},
    {upTo: 82, icon: '🌧️', name: 'Showers'},
    {upTo: 86, icon: '🌨️', name: 'Snow showers'},
    {upTo: 99, icon: '⛈️', name: 'Thunderstorm'},
  ];
  const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

  const skyOf = code => SKIES.find(({upTo}) => code <= upTo) || {icon: '', name: ''};
  const direction = degrees => (degrees == null ? '' : DIRECTIONS[Math.round(degrees / 45) % DIRECTIONS.length]);
  const rounded = value => (value == null ? '–' : Math.round(value));

  // ---- The place

  const defaultPlace = () => state.data.place_id;

  function readPlace() {
    const asked = Number(new URLSearchParams(location.search).get('place'));
    state.place = state.data.places.some(({id}) => id === asked) ? asked : defaultPlace();
  }

  function paintPlaces() {
    const select = $('placeSelect');
    select.innerHTML = state.data.places.map(({id, name}) => `<option value="${id}">${esc(name)}</option>`).join('');
    select.value = String(state.place);
    select.title = 'Weather location; the default is set in My account';
  }

  // ---- The forecast

  const windText = hour => `wind ${direction(hour.wind_from_deg)} ${rounded(hour.wind_speed_ms)} m/s`;
  const rainText = hour => `${hour.precipitation_mm ?? 0} mm`;

  function nowHtml(hour) {
    const {icon, name} = skyOf(hour.weather_code);
    const text = `${esc(name)} · ${windText(hour)}, gusts ${rounded(hour.wind_gusts_ms)}`;
    return `<div class="wx"><span class="icon" aria-hidden="true">${icon}</span>
      <div class="grow"><div class="temp">${rounded(hour.temperature_c)}°</div>
        <div class="det ellipsis" title="${text} · ${rainText(hour)}">${text}</div></div></div>`;
  }

  function hourHtml(hour) {
    const clock = esc(hour.time.slice(11, 16));
    const gusts = `${rounded(hour.wind_gusts_ms)} m/s`;
    const hover = `${clock}: ${esc(skyOf(hour.weather_code).name)}, ${rounded(hour.temperature_c)}°, `
      + `${windText(hour)}, gusts ${gusts}, ${rainText(hour)}`;
    return `<div title="${hover}">
      ${clock.slice(0, 2)}<b>${rounded(hour.wind_speed_ms)}</b><span class="g">${gusts}</span></div>`;
  }

  function forecastHtml(hours) {
    return `${nowHtml(hours[0])}
      <div class="hours">${hours.map(hourHtml).join('')}</div>
      <div class="today">Hourly wind and gusts (m/s), forecast by Open-Meteo</div>`;
  }

  async function paintForecast() {
    const asked = state.place;
    const isStillAsked = () => asked === state.place;  // not when another place was chosen meanwhile
    $('weather').innerHTML = '<span class="empty">Loading the forecast…</span>';
    try {
      const {hours} = await api('/api/home/weather?place=' + asked);
      if (!isStillAsked()) return;
      if (!hours[0]) throw new Error('No forecast for the coming hours.');
      $('weather').innerHTML = forecastHtml(hours);
    } catch (error) {
      if (isStillAsked()) $('weather').innerHTML = `<p class="empty">${esc(error.message)}</p>`;
    }
  }

  // Done when the forecast is there
  async function paint() {
    const hasPlaces = state.data.places.length > 0;
    $('weatherCard').hidden = !hasPlaces;
    if (!hasPlaces) return;
    paintPlaces();
    await paintForecast();
  }

  // ---- Below the forecast, e.g. the agenda's bookings of today

  function paintToday() {
    const text = Modules.call('home.today', state.data).filter(Boolean).join(' · ');
    $('flyingToday').hidden = !text;
    $('flyingToday').innerHTML = `<div class="ellipsis" title="${esc(text)}">${esc(text)}</div>`;
  }

  $('placeSelect').onchange = () => {
    state.place = Number($('placeSelect').value);
    state.saveInUrl('place', state.place === defaultPlace() ? '' : state.place);
    paint();
  };

  return {paint, paintToday, readPlace};
})();
