const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = deg => deg == null ? '' : COMPASS[Math.round(deg / 22.5) % 16];
const num = (v, d = 1) => v == null ? '–' : (+v).toFixed(d);
const span = (a, b) => `${DAY[(new Date(a).getDay() + 6) % 7]} ${+a.slice(8, 10)} ${MONTH[+a.slice(5, 7) - 1]} ${a.slice(11)}–${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b.replace('T', ' ')}`;
function areaText(a, place) {
  if (!a || !a.area) return place.max_height_m || a && a.height_m ? 'No flight area for this location yet: draw one.' : 'No flight area or maximum height for this location yet: draw an area and set the height.';
  if (!a.buffer_m) return 'Set the maximum height: the ground risk buffer (1:1) is as wide as it.';
  return a.inside ? `<span class="op-area-ok">✓</span> The flight area with its ${Math.round(a.buffer_m)} m buffer stays inside ${esc(place.name)}.`
    : `<span class="op-area-bad">!</span> The ${Math.round(a.buffer_m)} m buffer crosses the boundary of ${esc(place.name)}. Lower the height or move the area.`;
}
// The drone zones (uas_zones.py) the flight area with its buffer reaches; nothing when no zones are imported.
function zonesText(z) {
  if (!z) return '';
  if (!z.zones.length) return `<br><span class="op-area-ok">✓</span> No drone zone in the flight area or its buffer <span class="mute">(${esc(z.title)})</span>.`;
  const list = z.zones.map(x => `<li title="${esc(x.name + (x.message ? " · " + x.message : ""))}"><b style="color:${UasZones.color(x.restriction)}">${esc(UasZones.label(x.restriction))}</b>
    ${esc(x.name)}${UasZones.limits(x) ? ` <span class="mute">${esc(UasZones.limits(x))}</span>` : ''}${x.in_area ? '' : ' <span class="mute">(buffer only)</span>'}</li>`).join('');
  return `<br><span class="op-area-bad">!</span> ${z.zones.length === 1 ? 'A drone zone' : z.zones.length + ' drone zones'} in the flight area or its buffer <span class="mute">(${esc(z.title)})</span>:<ul class="op-zones">${list}</ul>`;
}
function weatherHTML(w) {
  if (!w || !w.hours || !w.hours.length) return `<span class="mute">${esc(w && w.note || 'No forecast.')}</span>`;
  return `<table class="op-wx"><tr><th>Hour</th><th>Wind<small>m/s</small></th><th>Gusts<small>m/s</small></th><th>From</th><th>Rain<small>mm</small></th><th>Cloud<small>%</small></th><th>Temp<small>°C</small></th></tr>${w.hours.map(h =>
    `<tr><td>${esc(h.time.slice(11, 16))}</td><td>${num(h.wind_speed_ms)}</td><td${h.wind_gusts_ms >= 10 ? ' class="op-strong" title="Gusts of 10 m/s or more"' : ''}>${num(h.wind_gusts_ms)}</td>
      <td>${compass(h.wind_from_deg)}</td><td>${num(h.precipitation_mm)}</td><td>${num(h.cloud_cover_percent, 0)}</td><td>${num(h.temperature_c, 0)}</td></tr>`).join('')}</table>`;
}
function checksHTML(rows) {
  if (!rows || !rows.length) return '<span class="mute">Nothing to check: no qualifications are set for Outdoor operations and no aircraft is chosen.</span>';
  return `<ul class="op-checks">${rows.map(c => `<li class="${c.ok ? 'ok' : 'bad'}" title="${esc(c.who + ': ' + c.what + ' · ' + c.detail)}"><span>${c.ok ? '✓' : '!'}</span>
    <span>${esc(c.who)}: ${esc(c.what)}</span><span>${esc(c.detail)}</span></li>`).join('')}</ul>`;
}
function notamLink(url) {
  return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Open the NOTAMs and drone zones ↗</a> and check them for this time and place.`
    : 'Check the NOTAMs and drone zones for this time and place.';
}
