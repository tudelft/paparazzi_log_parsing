// The values of messages in the raw log, as series for the charts: the ready-made plots (motor RPM, ...) and any
// field of any message. The server reads the log for them the first time (logbook/message_series.py), so they are only
// fetched when a chart shows them. Keys, also in links: plot:<name> and msg:<MESSAGE>.<field>.
// From flight-*.js: flightId, Charts, MessageDetail, Series.
window.MessageSeries = (() => {
  const ASK_AGAIN_MS = 1500;
  const MAX_WAIT_MS = 30000;  // for the start of an answer; then the request is sent again
  const MAX_TRIES = 3;
  const PLOT_KEY = /^plot:(\w+)$/;
  const FIELD_KEY = /^msg:(\w+)\.(\w+)$/;
  const MIN_GAP_S = 5;  // a longer time without values breaks the line, unless the message comes that rarely
  const GAP_INTERVALS = 4;
  const COLORS = ['#1f6feb', '#cf222e', '#1a7f37', '#8250df', '#e36209', '#0891b2', '#d63384', '#9a6700',
    '#57606a', '#0a7d6f', '#6639ba', '#bc4c00'];
  const answers = {};  // {message name: promise of its groups}
  const watchers = {};  // {path: [onProgress]} of what is being read: several series can wait for the same message
  let listing = null;  // promise of the messages and plots of this log
  let list = null;  // {status, plots, messages}, once known

  // ---- From the server

  // A request can stay without an answer (a lost connection): the chart would wait for it forever
  async function fetchAnswer(url) {
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MAX_WAIT_MS);
      try {
        return await fetch(url, {signal: controller.signal});
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        clearTimeout(timer);  // the values themselves may take longer
      }
    }
    throw new Error('The server did not answer.');
  }

  // Asks until the log is read; onProgress gets the part that is done (0 to 1)
  async function ask(path, onProgress) {
    for (;;) {
      const response = await fetchAnswer(`/api/flights/${flightId}/messages${path}`);
      if (response.status === 404) throw new Error('This log does not have this message.');
      if (!response.ok) throw new Error(`The server answered ${response.status}.`);
      const answer = await response.json();
      if (answer.status === 'failed') throw new Error(answer.error);
      if (answer.status !== 'reading') return answer;
      onProgress?.(answer.progress);
      await new Promise(resolve => setTimeout(resolve, ASK_AGAIN_MS));
    }
  }

  // As ask(), with the progress for everyone who called watch()
  function askForAll(path) {
    return ask(path, part => watchers[path]?.forEach(onProgress => onProgress(part)))
      .finally(() => delete watchers[path]);
  }

  function watch(path, onProgress) {
    if (onProgress) (watchers[path] ??= []).push(onProgress);
  }

  // Once: which messages this log has. The charts then offer them.
  function start(onProgress) {
    if (!list) watch('', onProgress);
    listing ??= askForAll('').then(answer => {
      list = answer;
      addPlots(answer.plots);
      Charts.renderMenus();
      return answer;
    });
    listing.catch(() => {
      listing = null;  // tried again when it is needed
    });
    return listing;
  }

  function groupsOf(message, onProgress) {
    watch('/' + message, onProgress);
    answers[message] ??= askForAll('/' + message).then(answer => answer.groups);
    answers[message].catch(() => delete answers[message]);
    return answers[message];
  }

  // ---- Series

  function addPlots(plots) {
    for (const plot of plots) {
      const key = 'plot:' + plot.key;
      ofKey(key).unit = plot.unit;
      Series.setLabel(key, plot.name);
      Series.addToGroup(plot.group, key);
    }
  }

  // The series of a key, made when it is new; undefined when it is not a key of a message
  function ofKey(key) {
    if (Series.all[key]) return Series.all[key];
    const field = key.match(FIELD_KEY);
    if (!field && !PLOT_KEY.test(key)) return undefined;
    const series = {
      label: field ? `${field[1]}.${field[2]}` : key.match(PLOT_KEY)[1].replaceAll('_', ' '),
      unit: '',
      color: COLORS[0],
      noZero: Boolean(field),
      val: () => null,  // not of a path point
      state: 'new',  // then reading, ready or failed
      note: '',
      ownLines: [],
    };
    series.lines = () => {
      read(key);
      if (!series.ownLines.length) return series.ownLines;
      const {source} = series;
      return MessageDetail.linesFor(key, source.message, series.ownLines, groups => linesOf(groups, source));
    };
    Series.all[key] = series;
    return series;
  }

  // {message, fields, scale, unit} of a key, from the list of this log
  function sourceOf(key) {
    const field = key.match(FIELD_KEY);
    if (!field) return list.plots.find(plot => 'plot:' + plot.key === key);
    const message = list.messages.find(({name}) => name === field[1]);
    const found = message?.fields.find(({name}) => name === field[2]);
    return found && {message: message.name, fields: [found.name], scale: 1, unit: found.unit};
  }

  const isKey = key => PLOT_KEY.test(key) || FIELD_KEY.test(key);

  // Whether this log has the values of a key; false while the list is not there
  const has = key => list != null && sourceOf(key) != null;

  // Starts reading its values, the first time
  function read(key) {
    if (Series.all[key].state === 'new') load(key, Series.all[key]);
  }

  async function load(key, series) {
    const showProgress = part => {
      setNote(series, `Reading the log… ${Math.round(part * 100)}%`);
      Charts.redraw();  // an X/Y chart shows it in the plot too
    };
    series.state = 'reading';
    setNote(series, 'Reading the log…');
    try {
      await start(showProgress);
      const source = sourceOf(key);
      if (!source) throw new Error('This log does not have these values.');
      series.source = source;
      series.unit = source.unit;
      series.ownLines = linesOf(await groupsOf(source.message, showProgress), source);
      series.color = series.ownLines[0]?.color || series.color;
      series.state = 'ready';
      setNote(series, series.ownLines.length ? '' : 'No values in this flight');
    } catch (error) {
      series.state = 'failed';
      setNote(series, error.message);
    }
    Charts.redraw();
  }

  function setNote(series, note) {
    if (series.note === note) return;
    series.note = note;
    Charts.renderHeads();
  }

  // For a failed series that is added again
  function retry(key) {
    const series = Series.all[key];
    if (series?.state === 'failed') series.state = 'new';
  }

  // ---- Lines

  // One line per motor or sensor (group), and per element of an array field
  function linesOf(groups, {fields, scale}) {
    const lines = [];
    for (const {id, t, fields: values} of groups) {
      const columns = fields.map(field => values[field] || []);
      const path = t.map(time => ({time_s: time}));
      columns[0].forEach((_, element) => {
        lines.push({
          path,
          name: lineName(id, element, columns[0].length),
          values: path.map((_, i) => productAt(columns.map(column => column[element]?.[i]), scale)),
          color: colorAt(lines.length),
          maxGap: maxGapOf(t),
        });
      });
    }
    return lines;
  }

  const colorAt = i => COLORS[i % COLORS.length];

  // Of an element of a motor or sensor
  const lineName = (id, element, elements) =>
    [id, elements > 1 ? `[${element}]` : null].filter(part => part != null).join(' ');

  function productAt(factors, scale) {
    if (factors.some(factor => factor == null)) return null;
    return factors.reduce((product, factor) => product * factor, scale);
  }

  function maxGapOf(times) {
    const intervals = times.slice(1).map((time, i) => time - times[i]).sort((a, b) => a - b);
    return Math.max(MIN_GAP_S, GAP_INTERVALS * (intervals[Math.floor(intervals.length / 2)] || 0));
  }

  // Whether the values for the time shown are still on their way
  function isBusy(key) {
    const {state, source} = Series.all[key];
    return state === 'new' || state === 'reading' || (state === 'ready' && MessageDetail.isWaiting(source.message));
  }

  const isOffered = () => list != null && list.messages.length > 0;
  return {ask, colorAt, has, isBusy, isKey, isOffered, lineName, ofKey, read, retry, start};
})();
