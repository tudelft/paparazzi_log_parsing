// Transcript tab and the speech during the replay.

// Transcript tab: what was said around the flight (transcript files uploaded by the GCS, read by the server), with
// the audio uploaded with it. Click a line to play it; click its time to see that moment on Path & charts.
let transcript = null;
const SPEAKER_HUES = [210, 280, 25, 140, 340, 50, 180];
async function loadTranscript() {
  const r = await fetch(`/api/flights/${flightId}/transcript`).catch(() => null);
  const data = r?.ok ? await r.json() : null;
  const docs = data?.transcripts || [];
  const own = (D.path || []).find(p => p.utc);
  const base = own ? Date.parse(own.utc) / 1000 - own.time_s
    : D.entry.takeoff_utc ? Date.parse(D.entry.takeoff_utc) / 1000 - D.takeoff_time_s : NaN;
  const seen = new Set(), lines = [];
  for (const doc of docs) for (const l of doc.lines) {
    const key = `${l.start.toFixed(1)}|${l.speaker}|${l.text}`;
    if (!seen.has(key)) { seen.add(key); lines.push({...l, time_s: l.start - base, end_s: l.end - base}); }
  }
  lines.sort((a, b) => a.start - b.start);
  if (!lines.length || !Number.isFinite(base)) return;
  const speakers = [...new Set([...docs.flatMap(d => d.speakers), ...lines.map(l => l.speaker)].filter(Boolean))];
  const audio = [...new Map(docs.flatMap(d => d.audio).map(a => [a.id, a])).values()];
  const params = new URLSearchParams(location.search);
  transcript = {lines, speakers, audio, base, hidden: new Set((params.get('tsp') || '').split('|').filter(Boolean))};
  $('transcriptSearch').value = params.get('tq') || '';
  $('tab-transcript').hidden = false;
  $('transcriptBadge').textContent = lines.length;
  const engines = [...new Set(docs.map(d => d.engine).filter(Boolean))].join(', ');
  $('transcriptAbout').innerHTML = `Transcribed automatically${engines ? ' with ' + esc(engines) : ''}${docs.every(d => d.reviewed) ? ', reviewed before the upload' : ''}: check the audio when it matters.
    Times from takeoff; hover a time for the clock time. From ${docs.map(d => esc(d.filename)).join(', ')} (Files tab).`;
  $('transcriptSpeakers').innerHTML = speakers.length > 1 ? speakers.map(s => `<button type="button" class="speaker" style="--h:${speakerHue(s)}"
    aria-pressed="${!transcript.hidden.has(s)}" title="Show or hide the lines of ${esc(s)}">${esc(s)}</button>`).join('') : '';
  $('transcriptSpeakers').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const s = b.textContent; transcript.hidden.has(s) ? transcript.hidden.delete(s) : transcript.hidden.add(s);
    b.setAttribute('aria-pressed', String(!transcript.hidden.has(s))); saveTranscriptState(); renderTranscript();
  };
  $('transcriptSearch').oninput = () => { saveTranscriptState(); renderTranscript(); };
  $('transcriptEvents').onchange = renderTranscript;
  if (audio.length) {
    $('transcriptAudio').hidden = false;
    $('transcriptMic').hidden = audio.length < 2;
    $('transcriptMic').innerHTML = audio.map((a, i) => `<option value="${i}">${esc(a.label || a.file)}</option>`).join('');
    $('transcriptMic').onchange = () => { const t = playerTime(); pickAudio(+$('transcriptMic').value); seekAudio(t, false); };
    pickAudio(0);
    $('transcriptPlayer').ontimeupdate = markPlaying;
  }
  $('transcriptLines').onclick = e => {
    const row = e.target.closest('tr[data-i]'); if (!row) return;
    const line = transcript.lines[+row.dataset.i];
    if (e.target.closest('.t')) { showOnPath(line.time_s); return; }
    if (inAudio(line)) seekAudio(line.start, true);
  };
  renderTranscript();
  setupPathSpeech();
  if (location.hash === '#transcript') selectTab('transcript');  // opened at the tab before it was shown
}
function speakerHue(name) {
  const i = transcript.speakers.indexOf(name);
  return SPEAKER_HUES[(i < 0 ? 0 : i) % SPEAKER_HUES.length];
}
function saveTranscriptState() {
  const url = new URL(location.href), q = $('transcriptSearch').value.trim();
  q ? url.searchParams.set('tq', q) : url.searchParams.delete('tq');
  transcript.hidden.size ? url.searchParams.set('tsp', [...transcript.hidden].join('|')) : url.searchParams.delete('tsp');
  history.replaceState(history.state, '', url);
}
function flightEvents() {
  const t0 = D.takeoff_time_s, t1 = D.landing_time_s ?? Infinity, ev = [{time_s: t0, text: 'Takeoff'}];
  if (D.landing_time_s != null) ev.push({time_s: D.landing_time_s, text: 'Landing'});
  let mode = null;
  for (const p of D.path || []) {
    const m = p.flight_mode?.ap_mode;
    if (m && m !== mode) { if (mode && p.time_s >= t0 - 60 && p.time_s <= t1 + 60) ev.push({time_s: p.time_s, text: `Mode ${m}`}); mode = m; }
  }
  for (const c of D.setting_changes || []) if (c.time_s >= t0 && c.time_s <= t1)
    ev.push({time_s: c.time_s, text: `Setting ${c.var || '#' + c.idx}: ${settingText(c, 'from')} → ${settingText(c, 'to')}`});
  return ev;
}
function renderTranscript() {
  const q = $('transcriptSearch').value.trim().toLowerCase(), {lines, hidden} = transcript;
  const t0 = D.takeoff_time_s, t1 = D.landing_time_s ?? Infinity;
  const shown = lines.map((l, i) => ({...l, i})).filter(l => !hidden.has(l.speaker)
    && (!q || l.text.toLowerCase().includes(q) || l.speaker.toLowerCase().includes(q)));
  const rows = [...shown, ...(!q && $('transcriptEvents').checked ? flightEvents() : [])].sort((a, b) => a.time_s - b.time_s);
  const mark = text => {
    if (!q) return esc(text);
    const lower = text.toLowerCase(); let out = '', at = 0, k;
    while ((k = lower.indexOf(q, at)) >= 0) { out += esc(text.slice(at, k)) + '<mark>' + esc(text.slice(k, k + q.length)) + '</mark>'; at = k + q.length; }
    return out + esc(text.slice(at));
  };
  const clockOf = l => esc(Times.time(new Date((l.start ?? l.time_s + transcript.base) * 1000).toISOString(), {seconds: true}));
  $('transcriptCount').textContent = shown.length === lines.length ? `${lines.length} lines` : `${shown.length} of ${lines.length} lines`;
  $('transcriptLines').innerHTML = rows.map(l => l.i == null
    ? `<tr class="event"><td class="mono" title="${clockOf(l)}">${rel(l.time_s)}</td><td colspan="2">${esc(l.text)}</td></tr>`
    : `<tr class="say${l.time_s < t0 || l.time_s > t1 ? ' out' : ''}" data-i="${l.i}"${!transcript.audio.length ? '' : inAudio(l) ? ' title="Play from here"' : ' title="Not in the uploaded audio"'}>
      <td class="mono"><button type="button" class="t" title="${clockOf(l)} · show on Path &amp; charts">${rel(l.time_s)}</button></td>
      <td>${l.speaker ? `<span class="speaker" style="--h:${speakerHue(l.speaker)}" title="${esc(l.speaker)}">${esc(l.speaker)}</span>` : ''}</td><td>${mark(l.text)}</td></tr>`).join('')
    || '<tr><td class="mute">No line matches.</td></tr>';
  markPlaying();
}
function pickAudio(i) {
  transcript.current = transcript.audio[i];
  $('transcriptPlayer').src = `/api/attachments/${transcript.current.id}/view`;
}
// Whether the recording holds this line: a review can keep talk from before or after the part of the audio uploaded.
const inAudio = l => {
  const a = transcript.current, length = $('transcriptPlayer').duration;
  return !!a && l.start >= a.start - .5 && !(l.start > a.start + length);
};
const playerTime = () => transcript.current.start + $('transcriptPlayer').currentTime;
function seekAudio(t, play) {
  const player = $('transcriptPlayer'), go = () => { player.currentTime = Math.max(0, t - transcript.current.start); if (play) player.play(); };
  player.readyState >= 1 ? go() : player.addEventListener('loadedmetadata', go, {once: true});
}
function markPlaying() {
  if (!transcript?.current) return;
  const player = $('transcriptPlayer'), t = playerTime();
  let now = -1;
  if (!player.paused || player.currentTime > 0) transcript.lines.forEach((l, i) => { if (l.start <= t + .2) now = i; });
  for (const row of $('transcriptLines').querySelectorAll('tr.now')) if (+row.dataset.i !== now) row.classList.remove('now');
  const row = $('transcriptLines').querySelector(`tr[data-i="${now}"]`);
  if (row && !row.classList.contains('now')) {
    row.classList.add('now');
    if ($('transcriptFollow').checked && !player.paused) row.scrollIntoView({block: 'nearest'});
  }
}
// Path & charts: the transcript as subtitles, ticks above the time slider and on the time axis of the charts where
// someone spoke, and the audio along while the flight plays at 1×.
function setupPathSpeech() {
  $('subtitlesBox').hidden = $('speechMarksBox').hidden = false;
  showOptions();
  $('speechAudio').hidden = !transcript.audio.length;
  speechSound(true);
  const n = D.path.length;
  $('speechTicks').innerHTML = n ? transcript.lines.map((l, i) => l.time_s < D.path[0].time_s - 1 || l.time_s > D.path[n - 1].time_s + 1 ? '' : `<button type="button" data-i="${i}" tabindex="-1"
    style="left:${sliderAt(l.time_s).toFixed(2)}%;--h:${speakerHue(l.speaker)}"
    title="${esc(rel(l.time_s))} ${esc(l.speaker ? l.speaker + ': ' : '')}${esc(l.text)}"></button>`).join('') : '';
  $('speechTicks').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const t = transcript.lines[+b.dataset.i].time_s;
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
  };
  $('speechMarks').onchange = () => drawChart(shownAt);
  $('speechAudio').onclick = () => speechSound(!speechSoundOn());
  if (map) { showSpeech(D.path[shownAt]?.time_s); drawChart(shownAt); }
}
function showSpeech(t) {
  showEvents(t);
  const box = $('subtitle');
  if (!transcript || !$('subtitles').checked || t == null) { box.hidden = true; return; }
  let line = null;  // the last line started by t, shown until 1.5 s after it ends (at least 3 s)
  for (const l of transcript.lines) { if (l.time_s > t) break; if (t <= Math.max(l.end_s, l.time_s + 1.5) + 1.5) line = l; }
  box.hidden = !line;
  if (line) box.innerHTML = (line.speaker ? `<b style="--h:${speakerHue(line.speaker)}">${esc(line.speaker)}:</b> ` : '') + esc(line.text);
}

const speechPlayer = () => transcript?.current && !$('speechAudio').hidden;
const speechSoundOn = () => $('speechAudio').getAttribute('aria-pressed') === 'true';
function speechSound(on) {  // the button next to the speed: 🔊/🔇, as on the videos
  const button = $('speechAudio');
  button.setAttribute('aria-pressed', String(on));
  button.innerHTML = `${on ? '🔊' : '🔇'} <span class="btn-text">Speech</span>`;
  button.title = `${on ? 'Mute' : 'Play'} the recorded speech (plays at 1× only; the microphone chosen in the Transcript tab)`;
  if (!on) $('transcriptPlayer').pause();
}
function syncSpeechAudio(t) {  // the audio at the flight's time t, only at 1× and inside the recording
  if (!speechPlayer()) return;
  const player = $('transcriptPlayer'), at = t + transcript.base - transcript.current.start;
  const on = speechSoundOn() && +$('playSpeed').value === 1 && at >= 0 && (!player.duration || at < player.duration);
  if (!on) { if (!player.paused) player.pause(); return; }
  if (Math.abs(player.currentTime - at) > .5) player.currentTime = at;
  if (player.paused) player.play().catch(() => {});
}
