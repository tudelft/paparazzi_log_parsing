// The values of messages in the raw log, as series for the charts: the ready-made plots (motor RPM, ...) and any
// field of any message. The server reads the log for them the first time (logbook/message_series.py), so they are only
// fetched when a chart shows them. Keys, also in links: plot:<name> and msg:<MESSAGE>.<field>, and with a filter
// (flight-filters.js) as plot:<name>~<filter>, a series of its own.
// From flight-*.js: flightId, Charts, LineColors, MessageDetail, Series, SeriesFilter.
window.MessageSeries = (() => {
  const ASK_AGAIN_MS = 1500;
  const MAX_WAIT_MS = 30000;  // for the start of an answer; then the request is sent again
  const MAX_TRIES = 3;
  const PLOT_KEY = /^plot:(\w+)$/;
  const FIELD_KEY = /^msg:(\w+)\.(\w+)$/;
  const MIN_GAP_S = 5;  // a longer time without values breaks the line, unless the message comes that rarely
  const GAP_INTERVALS = 4;
  const FAINT = .25;  // the logged line behind the filtered one
  const answers = {};  // {path: promise of {groups, logged_hz}}; path: of a message, with or without a filter
  const rates = {};  // {message name: how many values a second the log has}, once known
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

  function answerOf(path, onProgress) {
    watch('/' + path, onProgress);
    answers[path] ??= askForAll('/' + path);
    answers[path].catch(() => delete answers[path]);
    return answers[path];
  }

  // ---- Series

  // Those with the same chart are one choice in "+ Add chart"
  function addPlots(plots) {
    const charts = new Map();
    for (const plot of plots) {
      const key = 'plot:' + plot.key;
      ofKey(key).unit = niceUnit(plot.unit);
      Series.setLabel(key, plot.name);
      Series.addToGroup(plot.group, key, plot.replaces);
      const chart = plot.chart || plot.name;
      charts.set(chart, [...(charts.get(chart) || []), withDefault(key)]);
    }
    charts.forEach((keys, name) => Series.addPreset(name, keys.filter(ofKey)));
  }

  // The key with the filter that a ready-made plot has when it is added to a chart
  function withDefault(key) {
    const filter = list?.plots.find(plot => 'plot:' + plot.key === key)?.filter;
    return filter ? `${key}~${filter}` : key;
  }

  // The series of a key, made when it is new; undefined when it is not a key of a message
  function ofKey(key) {
    if (Series.all[key]) return Series.all[key];
    const {base, filter, isValid} = SeriesFilter.split(key);
    if (!isValid || !isKey(base)) return undefined;
    const series = filter ? {...ofKey(base), filter} : newSeries(base);
    Object.assign(series, {
      unit: SeriesFilter.unitOf(series.unit, filter),
      state: 'new',  // then reading, ready or failed
      note: '',
      ownLines: [],
      lines: () => linesNow(key),
    });
    if (filter?.kind === 'slope') series.noZero = true;
    Series.all[key] = series;
    return series;
  }

  function newSeries(key) {
    const field = key.match(FIELD_KEY);
    return {
      label: field ? `${field[1]}.${field[2]}` : key.match(PLOT_KEY)[1].replaceAll('_', ' '),
      unit: '',
      color: LineColors.at(0),
      noZero: Boolean(field),
      val: () => null,  // not of a path point
    };
  }

  // The lines for the time shown; starts reading them the first time
  function linesNow(key) {
    read(key);
    const {ownLines, source} = Series.all[key];
    if (!ownLines.length) return ownLines;
    return MessageDetail.linesFor(key, source.path, ownLines, groups => linesOf(groups, source));
  }

  // The logged lines that show faintly behind those of a filtered series
  function linesBehind(key) {
    const {base, filter} = SeriesFilter.split(key);
    if (!SeriesFilter.showsLogged(filter)) return [];
    return Series.all[base].lines().map(line => ({...line, alpha: FAINT}));
  }

  // Messages have m/s2: the same axis as m/s² of the ready-made plots
  const niceUnit = unit => unit.replace(/\/s2$/, '/s²');

  // {message, fields, scale, unit} of a key, from the list of this log
  function sourceOf(key) {
    const {base} = SeriesFilter.split(key);
    const field = base.match(FIELD_KEY);
    if (!field) {
      const plot = list.plots.find(({key: name}) => 'plot:' + name === base);
      return plot && {...plot, unit: niceUnit(plot.unit)};
    }
    const message = list.messages.find(({name}) => name === field[1]);
    const found = message?.fields.find(({name}) => name === field[2]);
    return found && {message: message.name, fields: [found.name], scale: 1, unit: niceUnit(found.unit)};
  }

  // Where its values are: path, and the fields in the answer
  function withPath(source, filter) {
    if (!filter) return {...source, path: source.message};
    const query = `fields=${source.fields}&filter=${SeriesFilter.toText(filter)}`;
    return {...source, path: `${source.message}/filtered?${query}`, fields: ['value']};
  }

  function isKey(key) {
    const {base} = SeriesFilter.split(key);
    return PLOT_KEY.test(base) || FIELD_KEY.test(base);
  }

  // Whether this log has the values of a key; false while the list is not there
  const has = key => list != null && sourceOf(key) != null;

  // Starts reading its values, the first time; the promise ends when they are there or failed (its note says why)
  function read(key) {
    const series = Series.all[key];
    if (series.state === 'new') series.loading = load(key, series);
    return series.loading;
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
      series.source = withPath(source, series.filter);
      series.unit = SeriesFilter.unitOf(source.unit, series.filter);
      series.fixedColor = source.color;
      series.isTarget = source.is_target;
      const answer = await answerOf(series.source.path, showProgress);
      if (answer.logged_hz) rates[source.message] = answer.logged_hz;
      series.ownLines = linesOf(answer.groups, series.source);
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
          color: LineColors.at(lines.length),
          maxGap: maxGapOf(t),
        });
      });
    }
    return lines;
  }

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
    if (state === 'new' || state === 'reading') return true;
    if (state === 'ready' && MessageDetail.isWaiting(source.path)) return true;
    const {base, filter} = SeriesFilter.split(key);
    return SeriesFilter.showsLogged(filter) && isBusy(base);
  }

  // How many values a second the log has; undefined while no filter was used
  const loggedHz = key => rates[Series.all[key].source?.message];

  const isOffered = () => list != null && list.messages.length > 0;
  return {
    ask, has, isBusy, isKey, isOffered, lineName, linesBehind, loggedHz, ofKey, read, retry, start, withDefault,
  };
})();
