// Events (mode changes, settings, messages) in the view and under the time slider, and their menu.

// Path: mode changes, setting changes, moved waypoints and messages (D.setting_changes, invalid setting reports,
// D.waypoint_moves, D.info_messages) at the top of the map or 3D view for a few seconds after they happen (longer in
// flight time when playing faster), at most 3.
let playEvents = null;
// The level of a message by its start, as PprzGCS reads it: "Warning: ..." or "Error: ..." / "Alarm: ...", or as the
// PX4 import writes it: "[WARNING] ...", "[ERROR] ..." (also CRITICAL, ALERT, EMERGENCY; NOTICE and DEBUG are messages)
function messageLevel(text) {
  const m = /^\s*(?:(warning|error|alarm)\s*:|\[(warning|error|critical|alert|emergency)\])\s*(?=\S)/i.exec(text);
  if (!m) return {kind: 'message', label: 'Message', text};
  const rest = text.slice(m[0].length), kind = (m[1] || m[2]).toLowerCase() === 'warning' ? 'warning' : 'error';
  return {kind, label: kind === 'error' ? 'Error' : 'Warning', text: rest[0].toUpperCase() + rest.slice(1)};
}
const messageTag = l => `<span class="msg-tag ${l.kind}">${l.label}</span>`;
const MSG_LEVELS = {all: ['message', 'warning', 'error'], warning: ['warning', 'error'], error: ['error']};
// View ▾ → Events: which kinds of event the view and the ticks show, and from which level messages. Kept in this
// browser with the other view options; "Link to this view" carries it as events=mode,setting,waypoint,message:level.
const EventFilter = {
  KINDS: {mode: 'evMode', setting: 'evSetting', invalid: 'evSetting', waypoint: 'evWaypoint', message: 'evMessage', warning: 'evMessage', error: 'evMessage'},
  shown(e) {
    const box = this.KINDS[e.kind];
    if (box && !$(box).checked) return false;
    return !MSG_LEVELS.all.includes(e.kind) || MSG_LEVELS[$('evLevel').value || 'all'].includes(e.kind);
  },
  link(url) {
    const on = ['mode', 'setting', 'waypoint', 'message'].filter(k => $(this.KINDS[k]).checked), level = $('evLevel').value;
    if (on.length < 4 || level !== 'all') url.searchParams.set('events', on.join(',') + (level !== 'all' ? ':' + level : ''));
  },
  fromLink() {
    if (shared.events == null) return;
    const [kinds, level] = shared.events.split(':'), on = kinds.split(',');
    for (const k of ['mode', 'setting', 'waypoint', 'message']) $(this.KINDS[k]).checked = on.includes(k);
    $('evLevel').value = MSG_LEVELS[level] ? level : 'all';
    delete shared.events;
  },
};
function setupEvents() {
  const n = D.path?.length, first = n && D.path[0].time_s - 1, last = n && D.path[n - 1].time_s + 1;
  const setting = c => c.var || 'setting #' + (c.idx ?? c.index);
  playEvents = [
    ...(D.setting_changes || []).map(c => ({t: c.time_s, kind: 'setting', text: `${setting(c)}: ${settingText(c, 'from')} → ${settingText(c, 'to')}`,
      html: `⚙ ${esc(setting(c))}: <span class="mono">${esc(settingText(c, 'from'))} → ${esc(settingText(c, 'to'))}</span>`})),
    ...(D.invalid_setting_reports || []).map(r => ({t: r.time_s, kind: 'invalid', text: `${setting(r)}: invalid value ${r.invalid_value ?? ''}`,
      html: `<span class="warn">⚠ ${esc(setting(r))}: invalid value <span class="mono">${esc(r.invalid_value)}</span></span>`})),
    ...(D.info_messages || []).map(m => { const l = messageLevel(m.text); return {t: m.time_s, kind: l.kind, text: m.text, html: messageTag(l) + esc(l.text)}; }),
    ...[...movedWaypoints.values()].flatMap(w => w.moves.map(m => ({t: m.time_s, kind: 'waypoint', text: `WP ${w.name} moved`,
      html: `⌖ WP <b>${esc(w.name)}</b> moved`}))),
    ...(D.path || []).filter((p, i) => i && p.flight_mode?.ap_mode && D.path[i - 1].flight_mode?.ap_mode
      && p.flight_mode.ap_mode !== D.path[i - 1].flight_mode.ap_mode)
      .map(p => ({t: p.time_s, kind: 'mode', text: `Mode ${p.flight_mode.ap_mode}`, html: `▸ Mode ${esc(p.flight_mode.ap_mode)}`}))]
    .filter(e => Number.isFinite(e.t) && n && e.t >= first && e.t <= last).sort((a, b) => a.t - b.t);
  $('eventsBox').hidden = !playEvents.length;
  for (const [kind, box] of Object.entries(EventFilter.KINDS)) if (playEvents.some(e => e.kind === kind)) $(box).closest('label').dataset.has = '1';
  for (const box of new Set(Object.values(EventFilter.KINDS))) $(box).closest('label').hidden = !$(box).closest('label').dataset.has;
  $('evLevel').hidden = $('evMessage').closest('label').hidden;
  drawEventTicks();
  $('eventTicks').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const t = playEvents[+b.dataset.i].t;
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
  };
  setupModes();
  showOptions();
}
// View ▾: speech and events in the view and as ticks on the time slider; the choice is kept in this browser.
const SHOW_KEY = 'logbook.flight.show';
function showOptions() {
  $('speechTicks').hidden = $('subtitlesBox').hidden || !$('speechTickBox').checked;
  $('eventTicks').hidden = $('eventsBox').hidden || !$('eventTickBox').checked;
  $('eventTicks').parentElement.classList.toggle('below', !$('eventTicks').hidden);
}
try {
  const saved = JSON.parse(localStorage.getItem(SHOW_KEY) || '{}');
  for (const box of document.querySelectorAll('#showMenu [data-show]')) {
    if (box.type === 'checkbox' && typeof saved[box.id] === 'boolean') box.checked = saved[box.id];
    else if (box.tagName === 'SELECT' && [...box.options].some(o => o.value === saved[box.id])) box.value = saved[box.id];
  }
} catch { /* no saved choice */ }
$('showMenu').onchange = () => {
  const choice = Object.fromEntries([...document.querySelectorAll('#showMenu [data-show]')].map(b => [b.id, b.type === 'checkbox' ? b.checked : b.value]));
  try { localStorage.setItem(SHOW_KEY, JSON.stringify(choice)); } catch { /* private mode */ }
  showOptions();
  if (playEvents) drawEventTicks();
  if (D?.path?.length) { showSpeech(D.path[shownAt]?.time_s); redraw(); }
};
EventFilter.fromLink();
for (const [wrap, btn, menu] of [['showWrap', 'showBtn', 'showMenu'], ['videoWrap', 'videoBtn', 'videoMenu'], ['twoWrap', 'twoBtn', 'twoMenu']]) {
  $(btn).onclick = e => {
    e.stopPropagation();
    const open = $(menu).hidden;
    for (const other of ['showMenu', 'videoMenu', 'twoMenu']) if (other !== menu) $(other).hidden = true;
    $(menu).hidden = !open;
    $(btn).setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('click', e => { if (!e.target.closest('#' + wrap)) { $(menu).hidden = true; $(btn).setAttribute('aria-expanded', 'false'); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$(menu).hidden) { $(menu).hidden = true; $(btn).focus(); } });
}

function drawEventTicks() {
  $('eventTicks').innerHTML = playEvents.map((e, i) => !EventFilter.shown(e) ? '' : `<button type="button" class="ev-${e.kind}" data-i="${i}" tabindex="-1"
    style="left:${sliderAt(e.t).toFixed(2)}%" title="${esc(rel(e.t))} ${esc(e.text)}"></button>`).join('');
}
function showEvents(t) {
  const box = $('eventLines');
  if (!playEvents?.length || !$('events').checked || t == null) { box.hidden = true; return; }
  const speed = playing ? +$('playSpeed').value : 1, problem = e => e.kind === 'error' || e.kind === 'warning';
  const recent = playEvents.filter(e => EventFilter.shown(e) && e.t <= t && e.t > t - Math.min(60, (problem(e) ? 10 : 4) * speed));  // errors and warnings longer
  const kept = new Set([...recent.filter(e => !problem(e)), ...recent.filter(problem)].slice(-3));  // and not pushed out by others
  const lines = recent.filter(e => kept.has(e));
  box.hidden = !lines.length;
  box.innerHTML = lines.map(e => `<div class="${e.kind}" title="${esc(rel(e.t))}">${e.html}</div>`).join('');
}
