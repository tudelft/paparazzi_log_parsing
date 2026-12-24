// Events: mode changes, setting changes, moved waypoints and messages. They show at the top of the map or 3D view for
// a few seconds after they happen, and as ticks under the time slider. View ▾ → Events chooses the kinds; "Link to
// this view" carries that choice as events=mode,setting,waypoint,message:level.
// After flight-show-menu.js, which restores the choice kept in this browser: the one of a link goes before it.
// From flight-*.js: D, playing, rel(), sliderAt(), isOnSlider(), show(), nearestIndex(), FlightLists,
// MessageLevel, ViewLink, WaypointMoves.
window.FlightEvents = (() => {
  // Checkbox of each kind of event; a message, warning or error also needs the level chosen in #evLevel
  const BOX_OF_KIND = {
    mode: 'evMode',
    setting: 'evSetting', invalid: 'evSetting',
    waypoint: 'evWaypoint',
    message: 'evMessage', warning: 'evMessage', error: 'evMessage',
  };
  const LINK_KINDS = ['mode', 'setting', 'waypoint', 'message'];
  const MAX_LINES = 3;
  const LINE_S = 4;  // how long an event shows; longer in flight time when playing faster
  const PROBLEM_LINE_S = 10;  // errors and warnings
  const MAX_LINE_S = 60;
  const PATH_MARGIN_S = 1;  // events this long before and after the path are kept
  let events = null;  // [{t, kind, text, html}] in time order, null until the flight is loaded

  // ---- Which events show

  function isShown(event) {
    if (!$(BOX_OF_KIND[event.kind]).checked) return false;
    if (!MessageLevel.KINDS.all.includes(event.kind)) return true;
    return MessageLevel.KINDS[$('evLevel').value || 'all'].includes(event.kind);
  }

  function link(url) {
    const kinds = LINK_KINDS.filter(kind => $(BOX_OF_KIND[kind]).checked);
    const level = $('evLevel').value;
    if (kinds.length === LINK_KINDS.length && level === 'all') return;
    url.searchParams.set('events', kinds.join(',') + (level === 'all' ? '' : ':' + level));
  }

  function applyLink() {
    const asked = ViewLink.take('events');
    if (asked == null) return;
    const [kinds, level] = asked.split(':');
    const chosen = kinds.split(',');
    for (const kind of LINK_KINDS) $(BOX_OF_KIND[kind]).checked = chosen.includes(kind);
    $('evLevel').value = MessageLevel.KINDS[level] ? level : 'all';
  }

  // Only the kinds this flight has are in the menu
  function showUsedBoxes() {
    const used = new Set(events.map(event => BOX_OF_KIND[event.kind]));
    for (const box of new Set(Object.values(BOX_OF_KIND))) $(box).closest('label').hidden = !used.has(box);
    $('evLevel').hidden = !used.has('evMessage');
  }

  // ---- The events of the flight

  const settingName = change => change.var || 'setting #' + (change.idx ?? change.index);

  function settingEvent(change) {
    const name = settingName(change);
    const values = `${FlightLists.settingText(change, 'from')} → ${FlightLists.settingText(change, 'to')}`;
    return {
      t: change.time_s,
      kind: 'setting',
      text: `${name}: ${values}`,
      html: `⚙ ${esc(name)}: <span class="mono">${esc(values)}</span>`,
    };
  }

  function invalidSettingEvent(report) {
    const name = settingName(report);
    const value = `<span class="mono">${esc(report.invalid_value)}</span>`;
    return {
      t: report.time_s,
      kind: 'invalid',
      text: `${name}: invalid value ${report.invalid_value ?? ''}`,
      html: `<span class="warn">⚠ ${esc(name)}: invalid value ${value}</span>`,
    };
  }

  function messageEvent(message) {
    const level = MessageLevel.of(message.text);
    return {
      t: message.time_s,
      kind: level.kind,
      text: message.text,
      html: MessageLevel.tagHtml(level) + esc(level.text),
    };
  }

  function waypointEvents(waypoint) {
    return waypoint.moves.map(move => ({
      t: move.time_s,
      kind: 'waypoint',
      text: `WP ${waypoint.name} moved`,
      html: `⌖ WP <b>${esc(waypoint.name)}</b> moved`,
    }));
  }

  function modeEvents(path) {
    const modeOf = point => point?.flight_mode?.ap_mode;
    const isChange = (point, i) => modeOf(point) && modeOf(path[i - 1]) && modeOf(point) !== modeOf(path[i - 1]);
    return path.filter(isChange).map(point => ({
      t: point.time_s,
      kind: 'mode',
      text: `Mode ${modeOf(point)}`,
      html: `▸ Mode ${esc(modeOf(point))}`,
    }));
  }

  function findEvents() {
    const path = D.path || [];
    if (!path.length) return [];
    const first = path[0].time_s - PATH_MARGIN_S;
    const last = path.at(-1).time_s + PATH_MARGIN_S;
    return [
      ...(D.setting_changes || []).map(settingEvent),
      ...(D.invalid_setting_reports || []).map(invalidSettingEvent),
      ...(D.info_messages || []).map(messageEvent),
      ...WaypointMoves.all().flatMap(waypointEvents),
      ...modeEvents(path),
    ].filter(event => Number.isFinite(event.t) && event.t >= first && event.t <= last).sort((a, b) => a.t - b.t);
  }

  function setup() {
    events = findEvents();
    $('eventsBox').hidden = !events.length;
    showUsedBoxes();
    drawTicks();
    $('eventTicks').onclick = click => {
      const tick = click.target.closest('button');
      if (!tick) return;
      const t = events[+tick.dataset.i].t;
      show(nearestIndex(t), t);
      if (playing) playing.t = t;
    };
  }

  // ---- Ticks and lines

  function tickHtml(event, i) {
    return `<button type="button" class="ev-${event.kind}" data-i="${i}" tabindex="-1"
      style="left:${sliderAt(event.t).toFixed(2)}%" title="${esc(rel(event.t))} ${esc(event.text)}"></button>`;
  }

  function drawTicks() {
    if (!events) return;
    $('eventTicks').innerHTML = events
      .map((event, i) => isShown(event) && isOnSlider(event.t) ? tickHtml(event, i) : '')
      .join('');
  }

  const isProblem = event => event.kind === 'error' || event.kind === 'warning';

  // The events to show at time t; other events do not push out errors and warnings
  function linesAt(t) {
    const speed = playing ? +$('playSpeed').value : 1;
    const secondsShown = event => Math.min(MAX_LINE_S, (isProblem(event) ? PROBLEM_LINE_S : LINE_S) * speed);
    const recent = events.filter(event => isShown(event) && event.t <= t && event.t > t - secondsShown(event));
    const byImportance = [...recent.filter(event => !isProblem(event)), ...recent.filter(isProblem)];
    const kept = new Set(byImportance.slice(-MAX_LINES));
    return recent.filter(event => kept.has(event));
  }

  // Shows the events of the last seconds before time t in the view
  function showAt(t) {
    const canShow = events?.length && $('events').checked && t != null;
    const lines = canShow ? linesAt(t) : [];
    $('eventLines').hidden = !lines.length;
    if (!canShow) return;
    $('eventLines').innerHTML = lines
      .map(event => `<div class="${event.kind}" title="${esc(rel(event.t))}">${event.html}</div>`)
      .join('');
  }

  applyLink();
  return {drawTicks, link, setup, showAt};
})();
