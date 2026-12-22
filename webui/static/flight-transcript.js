// Transcript tab: what was said around the flight (transcript files uploaded by the GCS, read by the server), with the
// audio uploaded with it. Click a line to play it; click its time to see that moment on Path & charts. The search and
// the hidden speakers are kept in the address (?tq=, ?tsp=). flight-speech.js shows the same lines during the replay.
// From flight-*.js: D, flightId, rel(), selectTab(), FlightLists, Speech, ViewLink.
window.Transcript = (() => {
  const SPEAKER_HUES = [210, 280, 25, 140, 340, 50, 180];
  const EVENT_MARGIN_S = 60;  // mode changes this long before takeoff and after landing are listed too
  const EARLY_AUDIO_S = .5;  // a line may start this long before the recording
  const EARLY_MARK_S = .2;  // a line is marked this long before it starts
  let lines = [];  // [{start, end, speaker, text, time_s, end_s}]: UTC seconds, and seconds of the flight's log
  let speakers = [];
  let recordings = [];  // [{id, start, label, file}], one per microphone
  let recording = null;  // the one in the player
  let logStart = NaN;  // UTC seconds of the log's time 0
  let hiddenSpeakers = new Set();
  const player = $('transcriptPlayer');

  // ---- Loading

  function findLogStart() {
    const point = (D.path || []).find(p => p.utc);
    if (point) return Date.parse(point.utc) / 1000 - point.time_s;
    return D.entry.takeoff_utc ? Date.parse(D.entry.takeoff_utc) / 1000 - D.takeoff_time_s : NaN;
  }

  // The lines of all files in time order, those in more than one file once
  function mergeLines(docs) {
    const unique = new Map();
    for (const line of docs.flatMap(doc => doc.lines)) {
      const key = `${line.start.toFixed(1)}|${line.speaker}|${line.text}`;
      if (unique.has(key)) continue;
      unique.set(key, {...line, time_s: line.start - logStart, end_s: line.end - logStart});
    }
    return [...unique.values()].sort((a, b) => a.start - b.start);
  }

  async function load() {
    const response = await fetch(`/api/flights/${flightId}/transcript`).catch(() => null);
    const data = response?.ok ? await response.json() : null;
    const docs = data?.transcripts || [];
    logStart = findLogStart();
    const found = mergeLines(docs);
    if (!found.length || !Number.isFinite(logStart)) return;
    lines = found;
    const names = [...docs.flatMap(doc => doc.speakers), ...lines.map(line => line.speaker)];
    speakers = [...new Set(names.filter(Boolean))];
    recordings = [...new Map(docs.flatMap(doc => doc.audio).map(audio => [audio.id, audio])).values()];
    setupTab(docs);
    Speech.setup();
    if (location.hash === '#transcript') selectTab('transcript');  // opened at the tab before it was shown
  }

  // ---- The tab

  function aboutHtml(docs) {
    const engines = [...new Set(docs.map(doc => doc.engine).filter(Boolean))].join(', ');
    const reviewed = docs.every(doc => doc.reviewed) ? ', reviewed before the upload' : '';
    return `Transcribed automatically${engines ? ' with ' + esc(engines) : ''}${reviewed}:
      check the audio when it matters. Times from takeoff; hover a time for the clock time.
      From ${docs.map(doc => esc(doc.filename)).join(', ')} (Files tab).`;
  }

  function speakerButtonHtml(speaker) {
    return `<button type="button" class="speaker" style="--h:${hueOf(speaker)}"
      aria-pressed="${!hiddenSpeakers.has(speaker)}"
      title="Show or hide the lines of ${esc(speaker)}">${esc(speaker)}</button>`;
  }

  function setupTab(docs) {
    const params = new URLSearchParams(location.search);
    hiddenSpeakers = new Set((params.get('tsp') || '').split('|').filter(Boolean));
    $('transcriptSearch').value = params.get('tq') || '';
    $('tab-transcript').hidden = false;
    $('transcriptBadge').textContent = lines.length;
    $('transcriptAbout').innerHTML = aboutHtml(docs);
    $('transcriptSpeakers').innerHTML = speakers.length > 1 ? speakers.map(speakerButtonHtml).join('') : '';
    $('transcriptSpeakers').onclick = onSpeakerClick;
    $('transcriptSearch').oninput = () => { saveState(); render(); };
    $('transcriptEvents').onchange = render;
    $('transcriptLines').onclick = onLineClick;
    if (recordings.length) setupPlayer();
    render();
  }

  function onSpeakerClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const speaker = button.textContent;
    if (!hiddenSpeakers.delete(speaker)) hiddenSpeakers.add(speaker);
    button.setAttribute('aria-pressed', String(!hiddenSpeakers.has(speaker)));
    saveState();
    render();
  }

  function onLineClick(event) {
    const row = event.target.closest('tr[data-i]');
    if (!row) return;
    const line = lines[+row.dataset.i];
    if (event.target.closest('.t')) ViewLink.showOnPath(line.time_s);
    else if (isInRecording(line)) seek(line.start, true);
  }

  function saveState() {
    const url = new URL(location.href);
    const setParam = (name, value) => value ? url.searchParams.set(name, value) : url.searchParams.delete(name);
    setParam('tq', $('transcriptSearch').value.trim());
    setParam('tsp', [...hiddenSpeakers].join('|'));
    history.replaceState(history.state, '', url);
  }

  function hueOf(speaker) {
    const index = Math.max(speakers.indexOf(speaker), 0);
    return SPEAKER_HUES[index % SPEAKER_HUES.length];
  }

  // ---- Its rows

  function modeEvents(takeoff, landing) {
    const events = [];
    let lastMode = null;
    for (const point of D.path || []) {
      const mode = point.flight_mode?.ap_mode;
      if (!mode || mode === lastMode) continue;
      const isNear = point.time_s >= takeoff - EVENT_MARGIN_S && point.time_s <= landing + EVENT_MARGIN_S;
      if (lastMode && isNear) events.push({time_s: point.time_s, text: `Mode ${mode}`});
      lastMode = mode;
    }
    return events;
  }

  function settingEvent(change) {
    const values = `${FlightLists.settingText(change, 'from')} → ${FlightLists.settingText(change, 'to')}`;
    return {time_s: change.time_s, text: `Setting ${change.var || '#' + change.idx}: ${values}`};
  }

  // Takeoff, landing, modes and settings, between the lines
  function flightEvents() {
    const takeoff = D.takeoff_time_s;
    const landing = D.landing_time_s ?? Infinity;
    const settings = (D.setting_changes || []).filter(({time_s}) => time_s >= takeoff && time_s <= landing);
    return [
      {time_s: takeoff, text: 'Takeoff'},
      ...(D.landing_time_s == null ? [] : [{time_s: landing, text: 'Landing'}]),
      ...modeEvents(takeoff, landing),
      ...settings.map(settingEvent),
    ];
  }

  // The text with every place where `query` (lower case) is found marked
  function markedHtml(text, query) {
    if (!query) return esc(text);
    const lower = text.toLowerCase();
    let html = '';
    let done = 0;
    let found = lower.indexOf(query);
    while (found >= 0) {
      const end = found + query.length;
      html += `${esc(text.slice(done, found))}<mark>${esc(text.slice(found, end))}</mark>`;
      done = end;
      found = lower.indexOf(query, done);
    }
    return html + esc(text.slice(done));
  }

  const clockTime = utc => esc(Times.time(new Date(utc * 1000).toISOString(), {seconds: true}));

  function eventRowHtml(event) {
    return `<tr class="event">
      <td class="mono" title="${clockTime(event.time_s + logStart)}">${rel(event.time_s)}</td>
      <td colspan="2">${esc(event.text)}</td></tr>`;
  }

  function rowTitle(line) {
    if (!recordings.length) return '';
    return isInRecording(line) ? ' title="Play from here"' : ' title="Not in the uploaded audio"';
  }

  function lineRowHtml(line, query) {
    const isOutside = line.time_s < D.takeoff_time_s || line.time_s > (D.landing_time_s ?? Infinity);
    const name = esc(line.speaker);
    const speaker = `<span class="speaker" style="--h:${hueOf(line.speaker)}" title="${name}">${name}</span>`;
    const timeTitle = `${clockTime(line.start)} · show on Path &amp; charts`;
    return `<tr class="say${isOutside ? ' out' : ''}" data-i="${line.i}"${rowTitle(line)}>
      <td class="mono"><button type="button" class="t" title="${timeTitle}">${rel(line.time_s)}</button></td>
      <td>${line.speaker ? speaker : ''}</td>
      <td>${markedHtml(line.text, query)}</td></tr>`;
  }

  function render() {
    const query = $('transcriptSearch').value.trim().toLowerCase();
    const matches = line => [line.text, line.speaker].some(text => text.toLowerCase().includes(query));
    const shown = lines.map((line, i) => ({...line, i}))
      .filter(line => !hiddenSpeakers.has(line.speaker) && matches(line));
    const events = !query && $('transcriptEvents').checked ? flightEvents() : [];
    const rows = [...shown, ...events].sort((a, b) => a.time_s - b.time_s);
    const count = shown.length === lines.length ? lines.length : `${shown.length} of ${lines.length}`;
    $('transcriptCount').textContent = `${count} lines`;
    $('transcriptLines').innerHTML = rows
      .map(row => row.i == null ? eventRowHtml(row) : lineRowHtml(row, query))
      .join('') || '<tr><td class="mute">No line matches.</td></tr>';
    markPlaying();
  }

  // ---- Audio

  function setupPlayer() {
    const options = recordings.map((audio, i) => `<option value="${i}">${esc(audio.label || audio.file)}</option>`);
    $('transcriptAudio').hidden = false;
    $('transcriptMic').hidden = recordings.length < 2;
    $('transcriptMic').innerHTML = options.join('');
    $('transcriptMic').onchange = () => {
      const utc = playerTime();
      pickRecording(+$('transcriptMic').value);
      seek(utc, false);
    };
    pickRecording(0);
    player.ontimeupdate = markPlaying;
  }

  function pickRecording(index) {
    recording = recordings[index];
    player.src = `/api/attachments/${recording.id}/view`;
  }

  // Whether the recording holds this line: a review can keep talk from before or after the part of the audio uploaded
  function isInRecording(line) {
    if (!recording || line.start < recording.start - EARLY_AUDIO_S) return false;
    return !(line.start > recording.start + player.duration);  // also true while the duration is not known (NaN)
  }

  const playerTime = () => recording.start + player.currentTime;

  function seek(utc, play) {
    const go = () => {
      player.currentTime = Math.max(0, utc - recording.start);
      if (play) player.play();
    };
    if (player.readyState >= HTMLMediaElement.HAVE_METADATA) go();
    else player.addEventListener('loadedmetadata', go, {once: true});
  }

  // Marks the line that is played
  function markPlaying() {
    if (!recording) return;
    const isStarted = !player.paused || player.currentTime > 0;
    const now = isStarted ? lines.findLastIndex(line => line.start <= playerTime() + EARLY_MARK_S) : -1;
    for (const row of $('transcriptLines').querySelectorAll('tr.now')) {
      if (+row.dataset.i !== now) row.classList.remove('now');
    }
    const row = $('transcriptLines').querySelector(`tr[data-i="${now}"]`);
    if (!row || row.classList.contains('now')) return;
    row.classList.add('now');
    if ($('transcriptFollow').checked && !player.paused) row.scrollIntoView({block: 'nearest'});
  }

  return {
    load,
    hueOf,
    lines: () => lines,
    hasAudio: () => !!recording,
    // Where the flight's time is in the recording (s); below 0 or past its end when it is not in it
    audioTimeAt: time_s => time_s + logStart - recording.start,
  };
})();
