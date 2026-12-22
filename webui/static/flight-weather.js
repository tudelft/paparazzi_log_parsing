// The Weather tab: the wind in the log, and the historical weather the server saved or fetches on request.
// From flight-*.js: D, flightId, kv(), fmtTime().
window.FlightWeather = (() => {
  const NOT_FETCHED = 'No weather fetched yet. Historical data is available for flights at least six days old.';

  function windText(wind) {
    if (!wind) return '';
    const temperature = wind.temperature_c != null ? `, ${wind.temperature_c} °C` : '';
    return `${wind.speed_ms} m/s from ${wind.from_deg}°${temperature}`;
  }

  function renderLogged() {
    const {takeoff, landing} = D.entry;
    $('loggedWind').innerHTML = kv('Logged wind at takeoff', windText(takeoff?.wind) || 'Not available')
      + kv('Logged wind at landing', windText(landing?.wind) || 'Not available');
  }

  const withUnit = (value, unit) => value == null ? 'Unavailable' : esc(value) + unit;

  function historicalHtml(weather) {
    const wind = `${withUnit(weather.wind_speed_ms, ' m/s')} from ${withUnit(weather.wind_from_deg, '°')}`;
    return [
      kv('Location used', `${esc(weather.latitude)}, ${esc(weather.longitude)}`),
      kv('Wind (10 m)', wind),
      kv('Gusts (10 m)', withUnit(weather.wind_gusts_ms, ' m/s')),
      kv('Temperature (2 m)', withUnit(weather.temperature_c, ' °C')),
      kv('Humidity (2 m)', withUnit(weather.humidity_percent, '%')),
      kv('Hourly precipitation', withUnit(weather.precipitation_mm, ' mm')),
      kv('Cloud cover', withUnit(weather.cloud_cover_percent, '%')),
      kv('Sea-level pressure', withUnit(weather.pressure_hpa, ' hPa')),
    ].join('');
  }

  // weather: null when none is saved yet
  function renderHistorical(weather) {
    $('fetchWeather').hidden = !!weather;
    $('fetchWeather').disabled = false;
    $('weatherMsg').textContent = weather ? `Saved historical estimate · ${fmtTime(weather.hour_utc)}` : NOT_FETCHED;
    $('historicalWeather').innerHTML = weather ? historicalHtml(weather) : '';
  }

  async function request(method) {
    const response = await fetch(`/api/flights/${flightId}/weather`, {method});
    if (!(response.headers.get('Content-Type') || '').includes('application/json')) {
      throw new Error(`The server returned HTTP ${response.status} instead of weather data. `
        + 'Please check the server logs.');
    }
    const answer = await response.json();
    if (response.ok) {
      renderHistorical(answer.weather);
      return;
    }
    $('weatherMsg').textContent = answer.error || 'Could not load weather.';
    $('fetchWeather').disabled = response.status === 400 || response.status === 404;  // trying again cannot help
  }

  async function run(method, busyText) {
    $('fetchWeather').disabled = true;
    $('weatherMsg').textContent = busyText;
    try {
      await request(method);
    } catch (error) {
      $('weatherMsg').textContent = 'Could not load weather: ' + error.message;
      $('fetchWeather').disabled = false;
    }
  }

  // What the server has saved
  const load = () => run('GET', 'Checking saved weather…');

  $('fetchWeather').onclick = () => run('POST', 'Fetching historical weather…');

  return {load, renderLogged, windText};
})();
