// The preparation of an outdoor flight on the Agenda page as HTML: flight area, drone zones, weather, checks and
// NOTAMs. Shown in Plan flight and, as it was saved, in a slot.
// From uas_zones.js: UasZones.
window.AgendaPreparation = (() => {
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const STRONG_GUSTS_MS = 10;
  const GOOD = '<span class="op-area-ok">✓</span>';
  const BAD = '<span class="op-area-bad">!</span>';

  const isMissing = value => value === null || value === undefined;
  const compassPoint = degrees => isMissing(degrees) ? '' : COMPASS[Math.round(degrees / 22.5) % COMPASS.length];
  const fixed = (value, decimals = 1) => isMissing(value) ? '–' : Number(value).toFixed(decimals);

  // ---- Flight area

  // area: the server's answer {area, height_m, buffer_m, inside}; place: the location
  function areaText(area, place) {
    if (!area?.area) {
      return place.max_height_m || area?.height_m
        ? 'No flight area for this location yet: draw one.'
        : 'No flight area or maximum height for this location yet: draw an area and set the height.';
    }
    if (!area.buffer_m) return 'Set the maximum height: the ground risk buffer (1:1) is as wide as it.';
    const buffer = `${Math.round(area.buffer_m)} m buffer`;
    if (area.inside) return `${GOOD} The flight area with its ${buffer} stays inside ${esc(place.name)}.`;
    return `${BAD} The ${buffer} crosses the boundary of ${esc(place.name)}. Lower the height or move the area.`;
  }

  function zoneHtml(zone) {
    const title = zone.name + (zone.message ? ' · ' + zone.message : '');
    const limits = UasZones.limits(zone);
    return `<li title="${esc(title)}">
      <b style="color:${UasZones.color(zone.restriction)}">${esc(UasZones.label(zone.restriction))}</b>
      ${esc(zone.name)}
      ${limits ? `<span class="mute">${esc(limits)}</span>` : ''}
      ${zone.in_area ? '' : '<span class="mute">(buffer only)</span>'}
    </li>`;
  }

  // The drone zones (uas_zones.py) the flight area with its buffer reaches; nothing when no zones are imported.
  function zonesHtml(answer) {
    if (!answer) return '';
    const {zones} = answer;
    const source = `<span class="mute">(${esc(answer.title)})</span>`;
    if (!zones.length) return `<br>${GOOD} No drone zone in the flight area or its buffer ${source}.`;
    const count = zones.length === 1 ? 'A drone zone' : zones.length + ' drone zones';
    return `<br>${BAD} ${count} in the flight area or its buffer ${source}:`
      + `<ul class="op-zones">${zones.map(zoneHtml).join('')}</ul>`;
  }

  // ---- Weather

  const WEATHER_HEAD = `
    <tr>
      <th>Hour</th>
      <th>Wind<small>m/s</small></th>
      <th>Gusts<small>m/s</small></th>
      <th>From</th>
      <th>Rain<small>mm</small></th>
      <th>Cloud<small>%</small></th>
      <th>Temp<small>°C</small></th>
    </tr>`;

  function hourHtml(hour) {
    const isStrong = hour.wind_gusts_ms >= STRONG_GUSTS_MS;
    return `
    <tr>
      <td>${esc(hour.time.slice(11, 16))}</td>
      <td>${fixed(hour.wind_speed_ms)}</td>
      <td${isStrong ? ' class="op-strong" title="Gusts of 10 m/s or more"' : ''}>${fixed(hour.wind_gusts_ms)}</td>
      <td>${compassPoint(hour.wind_from_deg)}</td>
      <td>${fixed(hour.precipitation_mm)}</td>
      <td>${fixed(hour.cloud_cover_percent, 0)}</td>
      <td>${fixed(hour.temperature_c, 0)}</td>
    </tr>`;
  }

  function weatherHtml(weather) {
    if (!weather?.hours?.length) return `<span class="mute">${esc(weather?.note || 'No forecast.')}</span>`;
    return `<table class="op-wx">${WEATHER_HEAD}${weather.hours.map(hourHtml).join('')}</table>`;
  }

  // ---- Checks of qualifications and aircraft

  const NO_CHECKS = '<span class="mute">Nothing to check: no qualifications are set for Outdoor operations '
    + 'and no aircraft is chosen.</span>';

  const checkHtml = check => `
    <li class="${check.ok ? 'ok' : 'bad'}" title="${esc(`${check.who}: ${check.what} · ${check.detail}`)}">
      <span>${check.ok ? '✓' : '!'}</span>
      <span>${esc(check.who)}: ${esc(check.what)}</span>
      <span>${esc(check.detail)}</span>
    </li>`;

  const checksHtml = checks => checks?.length
    ? `<ul class="op-checks">${checks.map(checkHtml).join('')}</ul>`
    : NO_CHECKS;

  // ---- NOTAMs

  function notamText(url) {
    if (!url) return 'Check the NOTAMs and drone zones for this time and place.';
    return `<a href="${esc(url)}" target="_blank" rel="noopener">Open the NOTAMs and drone zones ↗</a>`
      + ' and check them for this time and place.';
  }

  return {areaText, zonesHtml, weatherHtml, checksHtml, notamText};
})();
