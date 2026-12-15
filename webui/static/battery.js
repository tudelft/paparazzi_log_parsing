// Battery analysis of one flight, after the flight: the whole log is known, so nothing has to be guessed live.
// From the path (battery_voltage_v, and battery_current_a where the log has it) and the airframe's battery settings
// (BAT_NB_CELLS, BAT_TYPE, BAT_CAPACITY, BAT_CELL_RESISTANCE, LOW/CRITIC/CATASTROPHIC_BAT_LEVEL; see
// logbook/battery.py) it adds to each path point `p.battery` = {cell, rest, power, wh, ah, left} and returns a summary.
// The discharge curves (cell voltage at rest per 5 % of charge) are those of the PprzGCS energy panel.
(function () {
  const OCV = {
    lipo: [3.27, 3.61, 3.69, 3.71, 3.73, 3.75, 3.77, 3.79, 3.80, 3.82, 3.84, 3.85, 3.87, 3.91, 3.95, 3.98, 4.02, 4.08, 4.11, 4.15, 4.20],
    lihv: [3.30, 3.62, 3.71, 3.74, 3.77, 3.79, 3.81, 3.83, 3.85, 3.87, 3.90, 3.93, 3.96, 4.00, 4.05, 4.09, 4.14, 4.19, 4.24, 4.29, 4.35],
    liion: [3.00, 3.30, 3.42, 3.48, 3.53, 3.57, 3.60, 3.63, 3.66, 3.70, 3.73, 3.76, 3.80, 3.83, 3.87, 3.91, 3.96, 4.01, 4.06, 4.13, 4.20],
    life: [2.48, 3.09, 3.21, 3.23, 3.25, 3.27, 3.28, 3.29, 3.30, 3.305, 3.306, 3.307, 3.309, 3.312, 3.32, 3.34, 3.345, 3.347, 3.35, 3.36, 3.51],
  };
  const NAMES = {lipo: 'LiPo', lihv: 'LiHV', liion: 'Li-ion', life: 'LiFe'};
  const FULL_MARGIN = {lipo: 0.05, lihv: 0.05, liion: 0.05, life: 0.15};  // a cell just charged is above the curve
  const CELL_LEVELS = {low_v: 3.5, critic_v: 3.25, catastrophic_v: 3.0};   // the defaults on board, per cell
  const RESERVE = 0.2;   // energy kept for the landing, as the ground station's energy panel
  const N = 20;
  // Energy (V × charge fraction) from empty to each point of a curve, to weigh the last percents less.
  const ENERGY = Object.fromEntries(Object.entries(OCV).map(([c, v]) => {
    const e = [0];
    for (let i = 1; i <= N; i++) e.push(e[i - 1] + (v[i - 1] + v[i]) / 2 / N);
    return [c, e];
  }));

  const ocvOfSoc = (c, soc) => {
    const x = Math.min(Math.max(soc, 0), 1) * N, i = Math.min(Math.floor(x), N - 1);
    return OCV[c][i] + (x - i) * (OCV[c][i + 1] - OCV[c][i]);
  };
  const socOfOcv = (c, v) => {
    const t = OCV[c];
    if (v <= t[0]) return 0;
    if (v >= t[N]) return 1;
    let i = 0;
    while (t[i + 1] < v) i++;
    return (i + (v - t[i]) / (t[i + 1] - t[i] || 1)) / N;
  };
  const energyOfSoc = (c, soc) => {   // energy left over the energy of a full cell, 0..1
    const x = Math.min(Math.max(soc, 0), 1) * N, i = Math.min(Math.floor(x), N - 1), e = ENERGY[c];
    return (e[i] + (x - i) * (e[i + 1] - e[i])) / e[N];
  };
  const meanOcv = c => ENERGY[c][N];   // Wh per Ah of a cell from full to empty
  const guessCells = (c, v) => Math.max(1, Math.ceil(v / (OCV[c][N] + FULL_MARGIN[c])));

  // R of the pack from the changes of voltage and current over 2 s (the slow fall of the charge cancels out):
  // least squares of dV = -R dI over the changes of at least 1 A. null: too few changes.
  function fitResistance(points) {
    let sxy = 0, sxx = 0, n = 0, j = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      while (j < points.length && points[j].t < a.t + 2) j++;
      if (j >= points.length) break;
      const b = points[j];
      if (b.t - a.t > 4) continue;   // a gap in the log
      const di = b.i - a.i;
      if (Math.abs(di) < 1) continue;
      sxy += (b.v - a.v) * di; sxx += di * di; n++;
    }
    const r = n >= 10 ? -sxy / sxx : null;
    return r != null && r > 0 && r < 1 ? r : null;
  }

  // The settings in use: the airframe's, each replaced by the user's change (this page only), else a guess.
  function settings(airframe, changes, path) {
    const a = airframe || {}, ch = changes || {}, pick = k => ch[k] ?? a[k] ?? null;
    const chemistry = pick('chemistry') || 'lipo';
    let vmax = 0;
    for (const p of path) if (p.battery_voltage_v > vmax) vmax = p.battery_voltage_v;
    const cells = pick('cells') || (vmax ? guessCells(chemistry, vmax) : null);
    const out = {chemistry, cells, capacity_mah: pick('capacity_mah'), resistance_mohm: pick('resistance_mohm'),
      guessed: {chemistry: !pick('chemistry'), cells: !pick('cells')}, changed: Object.keys(ch).length > 0};
    for (const [k, perCell] of Object.entries(CELL_LEVELS)) {
      out[k] = pick(k) || (cells ? perCell * cells : null);
      out.guessed[k] = !pick(k);
    }
    return out;
  }

  // Adds p.battery to every path point with a voltage and returns the summary for [t0, t1] (the flight).
  function analyse(path, airframe, changes, t0, t1) {
    for (const p of path) delete p.battery;
    const s = settings(airframe, changes, path);
    const pts = path.filter(p => p.battery_voltage_v != null && p.battery_voltage_v > 0);
    if (!pts.length || !s.cells) return null;
    const c = s.chemistry, cells = s.cells, withCurrent = pts.some(p => p.battery_current_a != null);
    const inFlight = p => p.time_s >= (t0 ?? -Infinity) && p.time_s <= (t1 ?? Infinity);
    const samples = pts.filter(p => p.battery_current_a != null)
      .map(p => ({t: p.time_s, v: p.battery_voltage_v / cells, i: p.battery_current_a}));
    const fitted = withCurrent ? fitResistance(samples) : null;
    const r = fitted ?? (s.resistance_mohm ? s.resistance_mohm / 1000 : 0);   // Ω per cell
    // charge and energy used, from the current
    let ah = 0, wh = 0, prev = null;
    for (const p of pts) {
      const v = p.battery_voltage_v, i = p.battery_current_a;
      if (prev && i != null && prev.battery_current_a != null) {
        const dt = Math.min(p.time_s - prev.time_s, 5) / 3600, im = (i + prev.battery_current_a) / 2;
        ah += im * dt; wh += im * (v + prev.battery_voltage_v) / 2 * dt;
      }
      p.battery = {cell: v / cells, rest: v / cells + (i ?? 0) * r, power: i != null ? v * i : null,
        ah: withCurrent ? ah : null, wh: withCurrent ? wh : null, left: null};
      prev = p;
    }
    // Energy left (0..1 of a full pack). The state at the start from the voltage at rest; then, with the current and
    // the capacity, what was used (more exact than the voltage under load); else the voltage at rest, smoothed.
    const start = pts.slice(0, Math.max(1, pts.findIndex(p => (p.battery_current_a ?? 0) > 3 || p.time_s > pts[0].time_s + 5)));
    const rest0 = Math.max(...start.map(p => p.battery.rest));
    const e0 = energyOfSoc(c, socOfOcv(c, rest0));
    const fullWh = s.capacity_mah ? s.capacity_mah / 1000 * cells * meanOcv(c) : null;
    let smooth = null;
    for (const p of pts) {
      if (fullWh && withCurrent) { p.battery.left = Math.max(e0 - p.battery.wh / fullWh, 0); continue; }
      smooth = smooth == null ? p.battery.rest : smooth + 0.05 * (p.battery.rest - smooth);
      p.battery.left = energyOfSoc(c, socOfOcv(c, smooth));
    }
    // the flight
    const flown = pts.filter(inFlight), during = flown.length ? flown : pts, last = during[during.length - 1];
    let below = 0, powerSum = 0, powerT = 0;
    for (let k = 1; k < during.length; k++) {
      const a = during[k - 1], b = during[k], dt = Math.min(b.time_s - a.time_s, 5);
      if (s.low_v && a.battery_voltage_v < s.low_v) below += dt;
      if (a.battery.power != null && a.battery_current_a > 0.5) { powerSum += a.battery.power * dt; powerT += dt; }
    }
    const meanPower = powerT > 10 ? powerSum / powerT : null;
    // Without the capacity, the energy of a full pack from this flight: what was used over the drop of the voltage
    // at rest (only when it dropped enough to say something).
    const lastAll = pts[pts.length - 1], drop = e0 - lastAll.battery.left;
    const curveWh = fullWh ?? (withCurrent && drop > 0.15 ? lastAll.battery.wh / drop : null);
    const used = withCurrent ? {wh: last.battery.wh - during[0].battery.wh, ah: last.battery.ah - during[0].battery.ah} : null;
    return {
      settings: s, withCurrent, resistance_mohm: r ? r * 1000 : null, resistanceFitted: fitted != null,
      startLeft: e0, fullWh, curveWh, reserve: RESERVE,
      usedWh: used?.wh ?? null, usedMah: used ? used.ah * 1000 : null,
      leftAtLanding: last.battery.left,
      lowestCell: Math.min(...during.map(p => p.battery.cell)),
      belowLowS: s.low_v ? below : null,
      meanPower, maxCurrent: withCurrent ? Math.max(...during.map(p => p.battery_current_a ?? 0)) : null,
      fullBatteryMin: fullWh && meanPower ? fullWh / meanPower * 60 : null,
    };
  }

  // "4S LiPo · 5500 mAh"
  function label(s) {
    return [s.cells ? s.cells + 'S' : '', NAMES[s.chemistry]].filter(Boolean).join(' ')
      + (s.capacity_mah ? ` · ${Math.round(s.capacity_mah)} mAh` : '');
  }

  window.Battery = {OCV, NAMES, CELL_LEVELS, RESERVE, ocvOfSoc, socOfOcv, energyOfSoc, meanOcv, guessCells,
    fitResistance, settings, analyse, label};
})();
