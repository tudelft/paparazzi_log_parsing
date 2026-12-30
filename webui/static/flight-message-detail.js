// Finer values of messages for charts that are zoomed in: the part of the flight that is shown, with every value or
// as many as a chart can use (logbook/message_series.py). Fetched shortly after the zoom changes; until then, and when
// it fails, the chart keeps the values of the whole flight.
// From flight-*.js: viewT0, spanT(), Charts, MessageSeries.
window.MessageDetail = (() => {
  const WAIT_MS = 250;  // after the last change of the zoom
  const BESIDE = .5;  // also this part of the time shown on each side, to move without a new request
  const MAX_SHOWN_S = 400;  // a longer part does not get more values than the whole flight has
  const MIN_ZOOMED = .5;  // a thinned part is fetched again when less than this part of it is left in view
  const HINT = $('chartHint').textContent;
  // By path of the values: a message, or one with a filter (flight-message-series.js).
  // {path: {part, wanted, timer, isBusy}}; part: {from, to, span, rate, groups, lines: {key: lines}, error}
  const messages = {};
  const drawn = new Set();  // the paths in the charts since the zoom changed
  let drawnView = '';

  // The lines of a series for the time shown: ownLines, with finer values where they are there
  function linesFor(key, path, ownLines, toLines) {
    noteView();
    if (!isFine()) return ownLines;
    drawn.add(path);
    const state = messages[path] ??= {part: null, wanted: null, timer: null, isBusy: false};
    if (!isGood(state.part)) askSoon(path, state);
    showHint();
    if (!covers(state.part) || state.part.error) return ownLines;
    return state.part.lines[key] ??= finerLines(ownLines, toLines(state.part.groups));
  }

  function isFine() {
    const [from, to] = spanT();
    return viewT0 != null && to - from <= MAX_SHOWN_S;
  }

  function covers(part) {
    const [from, to] = spanT();
    return part != null && part.from <= from && part.to >= to;
  }

  // Whether a new request would not give more
  function isGood(part) {
    if (!covers(part)) return false;
    const [from, to] = spanT();
    return part.rate == null || to - from >= MIN_ZOOMED * part.span;
  }

  // The colours and names stay those of the whole flight, also when a motor has no values in this part
  function finerLines(ownLines, lines) {
    const byName = new Map(lines.map(line => [line.name, line]));
    return ownLines.map(line => {
      const finer = byName.get(line.name);
      return finer ? {...line, path: finer.path, values: finer.values} : line;
    });
  }

  // ---- From the server, one request at a time for each path

  function askSoon(path, state) {
    const wanted = spanT().join();
    if (state.wanted === wanted) return;
    state.wanted = wanted;
    clearTimeout(state.timer);
    state.timer = setTimeout(() => fetchPart(path, state), WAIT_MS);
  }

  async function fetchPart(path, state) {
    state.timer = null;
    if (state.isBusy) return;  // it looks again when it is done
    if (!isFine()) {
      state.wanted = null;
      return;
    }
    const [shownFrom, shownTo] = spanT();
    const span = shownTo - shownFrom;
    const part = {from: shownFrom - BESIDE * span, to: shownTo + BESIDE * span, span, lines: {}};
    const separator = path.includes('?') ? '&' : '?';
    state.isBusy = true;
    try {
      const {groups, rate} = await MessageSeries.ask(`/${path}${separator}from=${part.from}&to=${part.to}`);
      Object.assign(part, {groups, rate});
    } catch (error) {
      part.error = error.message;
    }
    state.isBusy = false;
    state.wanted = null;
    state.part = part;
    Charts.redraw();  // asks again when the zoom has changed by now
  }

  // Whether finer values are still on their way, for the time shown
  const isWaiting = path => {
    const state = messages[path];
    return isFine() && state != null && (state.isBusy || state.timer != null);
  };

  // ---- What the charts have, in the line above them

  function noteView() {
    const view = viewT0 != null ? spanT().join() : '';
    if (view === drawnView) return;
    drawnView = view;
    drawn.clear();
    showHint();
  }

  function showHint() {
    const text = hintText();
    if ($('chartHint').textContent !== text) $('chartHint').textContent = text;
  }

  function hintText() {
    if (!drawn.size) return HINT;
    const parts = [...drawn].map(path => messages[path].part);
    const failed = parts.find(part => covers(part) && part.error);
    if (failed) return `No finer values: ${failed.error}`;
    if (![...drawn].every(path => isGood(messages[path].part))) return 'Reading finer values…';
    const rates = parts.map(part => part.rate).filter(rate => rate != null);
    if (!rates.length) return 'Messages: every logged value';
    return `Messages: at most ${Math.round(Math.min(...rates))} values a second; zoom in for more`;
  }

  return {isWaiting, linesFor};
})();
