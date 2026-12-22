// What is chosen in the flight filters: the values, their defaults and texts, checked and kept in localStorage.
// theme-flight-filters.js applies them to flights, theme-filter-panel.js shows and changes them.
// indoor, nonflights, nologs and unknownDates mean "shown"; by default everything is shown (the panel offers Hide
// options). nologs: logs that produced no flight (the Logbook lists them as rows of their own).
// tags: [{name, out}]: only entries with any tag that is not out, none that is out (#368).
window.FilterChoice = (() => {
  const KEY = 'logdbFlightFilters';
  const PERIODS = {
    '30d': 'Last 30 days',
    '3m': 'Last 3 months',
    '1y': 'Last year',
    '2y': 'Last 2 years',
    '3y': 'Last 3 years',
    '5y': 'Last 5 years',
    all: 'All time',
    custom: 'Custom dates',
  };
  const OPERATORS = {all: 'All operators', own: 'Own operations only', other: 'Other operators only'};
  const CATEGORIES = {
    all: 'All categories',
    national: 'National rules (ROC / ROC-light)',
    open: 'OPEN',
    specific: 'SPECIFIC',
    luc: 'LUC',
    indoor: 'Indoor',
    unknown: 'Unknown category',
    check: 'Category to check',
  };
  const DEFAULTS = {
    period: '3y',
    from: '',
    to: '',
    indoor: true,
    nonflights: true,
    nologs: true,
    unknownDates: true,
    operator: 'all',
    category: 'all',
  };
  const NOT_RESTORED = 'Saved filters could not be restored. Using the default selection.';
  const NOT_SAVED = 'Filters are active here but could not be saved for other pages in this browser.';

  const defaults = () => ({...DEFAULTS, tags: []});

  // ---- Checks

  function isDay(text) {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    return !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().slice(0, 10) === text;
  }

  function isTag(tag) {
    return tag && typeof tag.name === 'string' && tag.name && tag.name.length <= 40 && !tag.name.includes(',')
      && typeof tag.out === 'boolean';
  }

  function isValid(value) {
    return Object.hasOwn(PERIODS, value.period)
      && [value.from, value.to].every(day => day === '' || isDay(day))
      && !(value.from && value.to && value.from > value.to)
      && [value.indoor, value.nonflights, value.nologs, value.unknownDates].every(shown => typeof shown === 'boolean')
      && Object.hasOwn(OPERATORS, value.operator)
      && Object.hasOwn(CATEGORIES, value.category)
      && Array.isArray(value.tags) && value.tags.length <= 20 && value.tags.every(isTag);
  }

  // ---- The choice, and its copy in localStorage

  let warning = '';  // shown in the panel

  // A choice saved before a filter existed lacks it: its default then, but nologs follows nonflights, which used to
  // include those logs
  function complete(saved) {
    const value = {...saved};
    if (value.nologs === undefined) value.nologs = value.nonflights;
    for (const [key, fallback] of Object.entries({unknownDates: true, operator: 'all', category: 'all', tags: []})) {
      if (value[key] === undefined) value[key] = fallback;
    }
    return value;
  }

  function read() {
    warning = '';
    try {
      const text = localStorage.getItem(KEY);
      if (!text) return defaults();
      const saved = JSON.parse(text);
      const value = saved && complete(saved);
      if (!value || !isValid(value)) throw new Error('Invalid saved flight filters');
      return Object.fromEntries(Object.keys(defaults()).map(key => [key, value[key]]));
    } catch (error) {
      console.warn('Could not restore flight filters:', error);
      warning = NOT_RESTORED;
      return defaults();
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
      warning = '';
    } catch (error) {
      console.warn('Could not save flight filters:', error);
      warning = NOT_SAVED;
    }
  }

  let current = read();

  return {
    KEY,
    PERIODS,
    OPERATORS,
    CATEGORIES,
    defaults,
    // The object is replaced, never changed, when another choice is made
    get current() { return current; },
    get warning() { return warning; },
    // From the page's URL or history: not saved. False when the value is not a valid choice.
    use(value) {
      if (!value) return false;
      const chosen = {
        ...value,
        operator: value.operator || 'all',
        category: value.category || 'all',
        tags: value.tags || [],
      };
      if (!isValid(chosen)) return false;
      current = chosen;
      return true;
    },
    // From the panel
    choose(value) {
      current = value;
      save();
    },
    readAgain() {
      current = read();
    },
  };
})();
