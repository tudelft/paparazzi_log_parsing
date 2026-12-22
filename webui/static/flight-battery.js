// The battery of the flight: its analysis (battery.js) with the airframe's settings, or with those of the Battery
// dialog, which count for this page only (a reload restores them); its alarm levels and figures.
// From flight-*.js: D, Charts, Overview. From battery.js: Battery.
window.FlightBattery = (() => {
  // [setting, name, colour]; without a colour in that of the text
  const LEVELS = [
    ['low_v', 'LOW_BAT', '#bc4c00'],
    ['critic_v', 'CRITIC_BAT', '#cf222e'],
    ['catastrophic_v', 'CATASTROPHIC_BAT', null],
  ];
  const LEFT_AT_LANDING = 'Left at landing';
  const FULL_BATTERY = 'Full battery';
  let analysis = null;  // of Battery.analyse(), of the whole path
  let changes = {};  // settings from the Battery dialog

  function analyse() {
    analysis = Battery.analyse(D.path || [], D.battery, changes, D.takeoff_time_s, D.landing_time_s);
  }

  // Uses other settings (none: the airframe's), everywhere on the page
  function change(newChanges) {
    changes = newChanges;
    analyse();
    Charts.renderHeads();
    Overview.render();
    Charts.redraw();
    if (D.path?.length) Instruments.show(shownAt);
  }

  // The alarm levels per cell: [{key, name, v, color}]
  function levels() {
    if (!analysis) return [];
    const {settings} = analysis;
    const textColor = getComputedStyle(document.documentElement).getPropertyValue('--txt').trim() || '#1d2733';
    return LEVELS.filter(([key]) => settings[key])
      .map(([key, name, color]) => ({key, name, v: settings[key] / settings.cells, color: color || textColor}));
  }

  // ---- The button that opens the Battery dialog (flight-chart-list.js)

  function buttonTitle(settings, guessed) {
    const source = settings.changed ? 'Changed on this page only; reload for the airframe values. '
      : 'From the airframe (BAT_NB_CELLS, BAT_TYPE, BAT_CAPACITY, alarm levels). ';
    const names = guessed.join(', ').replace(/_v\b/g, '');
    return source + (names ? `Not in the airframe, guessed: ${names}. ` : '') + 'Click to change.';
  }

  function buttonNote(settings, guessed) {
    if (settings.changed) return ' · changed';
    return guessed.includes('cells') ? ' (guessed)' : '';
  }

  function buttonHtml() {
    if (!analysis) return '';
    const {settings} = analysis;
    const guessed = Object.keys(settings.guessed).filter(key => settings.guessed[key]);
    return `<button type="button" class="bat-config" data-battery title="${esc(buttonTitle(settings, guessed))}">`
      + esc(Battery.label(settings)) + buttonNote(settings, guessed) + '</button>';
  }

  // ---- The figures of the flight

  const percent = fraction => `${Math.round(fraction * 100)} %`;
  const withUnit = (value, digits, unit) => value == null ? null : `${value.toFixed(digits)} ${unit}`;
  const minutes = seconds => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

  function leftAtLanding() {
    const {fullWh, leftAtLanding: left, reserve, withCurrent} = analysis;
    const source = fullWh && withCurrent
      ? 'Energy at takeoff (from the voltage at rest) minus the energy used, over the capacity'
      : 'From the voltage at rest at landing (no capacity or no current)';
    return {
      name: LEFT_AT_LANDING,
      value: left == null ? null : percent(left),
      tip: `${source}; reserve ${percent(reserve)}`,
      state: left != null && left < reserve ? 'warn' : 'ok',
    };
  }

  function lowestCell() {
    const {lowestCell: lowest, settings} = analysis;
    return {
      name: 'Lowest cell',
      value: withUnit(lowest, 2, 'V'),
      tip: 'Lowest cell voltage under load during the flight',
      state: settings.low_v && lowest < settings.low_v / settings.cells ? 'warn' : '',
    };
  }

  function belowLow() {
    const {belowLowS, settings} = analysis;
    return {
      name: 'Below LOW_BAT',
      value: belowLowS ? minutes(belowLowS) : null,
      tip: `Time the pack was below LOW_BAT_LEVEL (${settings.low_v?.toFixed(1)} V)`,
      state: 'warn',
    };
  }

  function resistance() {
    return {
      name: 'Internal R',
      value: withUnit(analysis.resistance_mohm, 1, 'mΩ/cell'),
      tip: analysis.resistanceFitted ? 'Fitted over the whole log: the voltage drop for a change of current'
        : 'BAT_CELL_RESISTANCE of the airframe',
    };
  }

  // [{name, value, tip, state ('warn', 'ok' or none)}], only those the log gives
  function figures() {
    if (!analysis) return [];
    const {fullBatteryMin, maxCurrent, meanPower, usedMah, usedWh} = analysis;
    return [
      {
        name: 'Energy used',
        value: withUnit(usedWh, 1, 'Wh'),
        tip: 'Integrated from the voltage and current, takeoff to landing',
      },
      {
        name: 'Charge used',
        value: usedMah == null ? null : `${Math.round(usedMah)} mAh`,
        tip: 'Integrated from the current, takeoff to landing',
      },
      leftAtLanding(),
      lowestCell(),
      belowLow(),
      {
        name: 'Mean power',
        value: meanPower == null ? null : `${Math.round(meanPower)} W`,
        tip: 'Mean power while current was drawn',
      },
      {name: 'Max current', value: withUnit(maxCurrent, 1, 'A'), tip: ''},
      resistance(),
      {
        name: FULL_BATTERY,
        value: withUnit(fullBatteryMin, 1, 'min'),
        tip: 'Flight time of a full pack at this flight\'s mean power',
      },
    ].filter(figure => figure.value != null);
  }

  function tileHtml({name, value, tip, state}) {
    return `<div class="bat-tile ${state || ''}" title="${esc(tip)}">`
      + `<span>${esc(name)}</span><b>${esc(value)}</b></div>`;
  }

  // The figures beside the discharge curve
  function renderTiles(box) {
    const html = figures().map(tileHtml).join('');
    if (box.innerHTML !== html) box.innerHTML = html;
  }

  // For the Overview: the energy left at landing and the flight time of a full pack
  function summaryHtml() {
    const byName = new Map(figures().map(figure => [figure.name, figure]));
    const left = byName.get(LEFT_AT_LANDING);
    const full = byName.get(FULL_BATTERY);
    return [
      left && `<span class="${left.state === 'warn' ? 'bat-warn' : ''}" title="${esc(left.tip)}">`
        + `${left.value} left at landing</span>`,
      full && `<span title="${esc(full.tip)}">${full.value} on a full pack</span>`,
    ].filter(Boolean).join(' · ');
  }

  return {
    analyse,
    analysis: () => analysis,
    buttonHtml,
    change,
    isChanged: key => key in changes,
    levels,
    renderTiles,
    summaryHtml,
  };
})();
