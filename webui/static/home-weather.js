// ---- Today: weather at the chosen place (?place= in the URL; the default comes from My account) ----
const WMO = [[0, '☀️', 'Clear'], [2, '⛅', 'Partly cloudy'], [3, '☁️', 'Overcast'], [48, '🌫️', 'Fog'], [57, '🌦️', 'Drizzle'],
  [67, '🌧️', 'Rain'], [77, '🌨️', 'Snow'], [82, '🌧️', 'Showers'], [86, '🌨️', 'Snow showers'], [99, '⛈️', 'Thunderstorm']];
const sky = code => WMO.find(([max]) => code <= max) || [0, '', ''];
const compass = deg => deg == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
const round = v => v == null ? '–' : Math.round(v);
async function paintWeather() {
  $('weatherCard').hidden = !data.places.length;
  if (!data.places.length) return;
  $('placeSelect').innerHTML = data.places.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  $('placeSelect').value = String(place);
  $('placeSelect').title = 'Weather location; the default is set in My account';
  $('weather').innerHTML = '<span class="empty">Loading the forecast…</span>';
  const asked = place;
  try {
    const w = await api('/api/home/weather?place=' + place);
    if (asked !== place) return;
    const now = w.hours[0];
    if (!now) throw new Error('No forecast for the coming hours.');
    const [, icon, text] = sky(now.weather_code);
    $('weather').innerHTML = `<div class="wx"><span class="icon" aria-hidden="true">${icon}</span>
        <div class="grow"><div class="temp">${round(now.temperature_c)}°</div>
        <div class="det ellipsis" title="${esc(text)} · wind ${compass(now.wind_from_deg)} ${round(now.wind_speed_ms)} m/s, gusts ${round(now.wind_gusts_ms)} · ${now.precipitation_mm ?? 0} mm">${esc(text)} · wind ${compass(now.wind_from_deg)} ${round(now.wind_speed_ms)} m/s, gusts ${round(now.wind_gusts_ms)}</div></div></div>
      <div class="hours">${w.hours.map(h => `<div title="${esc(h.time.slice(11, 16))}: ${esc(sky(h.weather_code)[2])}, ${round(h.temperature_c)}°, wind ${compass(h.wind_from_deg)} ${round(h.wind_speed_ms)} m/s, gusts ${round(h.wind_gusts_ms)} m/s, ${h.precipitation_mm ?? 0} mm">
        ${esc(h.time.slice(11, 13))}<b>${round(h.wind_speed_ms)}</b><span class="g">${round(h.wind_gusts_ms)} m/s</span></div>`).join('')}</div>
      <div class="today">Hourly wind and gusts (m/s), forecast by Open-Meteo</div>`;
  } catch (e) {
    if (asked === place) $('weather').innerHTML = `<p class="empty">${esc(e.message)}</p>`;
  }
}
// A line below the weather from modules (page hook home.today: text), e.g. the agenda's bookings of today.
function paintToday() {
  const text = Modules.call('home.today', data).filter(Boolean).join(' · ');
  $('flyingToday').hidden = !text;
  $('flyingToday').innerHTML = `<div class="ellipsis" title="${esc(text)}">${esc(text)}</div>`;
}
$('placeSelect').onchange = () => {
  place = +$('placeSelect').value;
  const p = new URLSearchParams(location.search);
  if (place === data.place_id) p.delete('place'); else p.set('place', place);
  history.replaceState(history.state, '', location.pathname + (p.size ? '?' + p : ''));
  paintWeather();
};
