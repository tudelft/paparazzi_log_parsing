// Usage statistics for administrators (usage.py): a person's Usage tab on People and the Usage tab of Statistics.
// UsageView.person(el, id) and UsageView.overview(el) fill `el`; both reload when the period changes.
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = v => v ? (Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, {maximumFractionDigits: 1})) : '';
  const label = (p, period) => period === 'month'
    ? new Date(p + '-01T00:00:00Z').toLocaleDateString(undefined, {month: 'short', year: '2-digit', timeZone: 'UTC'})
    : new Date(p + 'T00:00:00Z').toLocaleDateString(undefined, {day: 'numeric', month: 'short', timeZone: 'UTC'});
  const COUNTS = {month: [6, 12, 24, 60], week: [8, 13, 26, 52]};
  const state = {period: 'month', count: 12, metric: 'active_days', sort: 'active_days'};

  function controls() {
    return `<div class="usage-controls">
      <label>Per <select data-usage="period"><option value="month">month</option><option value="week">week</option></select></label>
      <label>Last <select data-usage="count">${COUNTS[state.period].map(n => `<option value="${n}">${n}</option>`).join('')}</select> ${state.period}s</label>
      <span class="mute" data-usage="status" role="status">Loading…</span></div>`;
  }
  function wire(el, reload) {
    const period = el.querySelector('[data-usage="period"]'), count = el.querySelector('[data-usage="count"]');
    period.value = state.period;
    if (!COUNTS[state.period].includes(state.count)) state.count = COUNTS[state.period][1];
    count.value = String(state.count);
    period.onchange = () => { state.period = period.value; state.count = COUNTS[state.period][1]; reload(); };
    count.onchange = () => { state.count = +count.value; reload(); };
  }
  async function get(url) {
    const r = await fetch(url);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Could not load usage (${r.status})`);
    return d;
  }
  const since = d => d.recorded_since
    ? `Active days, sign-ins, pages and script requests are recorded since ${esc(d.recorded_since)}.`
    : 'Active days, sign-ins, pages and script requests are recorded from now on.';
  const help = d => `<details class="account-help"><summary>Help</summary><p>Counts per UTC ${esc(d.period)}. ${since(d)}
    The other counts come from what the logbook already keeps (who uploaded, entered, submitted or decided what, and when), so they go back as far as the data.
    Flights as PIC are counted as the logbook counts them, by flight date. Hover over a name for what a row counts.</p></details>`;

  // One person: a row per metric, a column per period, darker cells for more.
  async function person(el, id) {
    const reload = () => person(el, id);
    el.innerHTML = controls() + '<div data-usage="body"></div>';
    wire(el, reload);
    let d;
    try { d = await get(`/api/admin/users/${id}/usage?period=${state.period}&count=${state.count}`); }
    catch (e) { el.querySelector('[data-usage="status"]').textContent = e.message; return; }
    if (!el.isConnected) return;
    el.querySelector('[data-usage="status"]').textContent =
      `Last active ${d.last_active || 'never (since recording started)'} · last sign-in ${(d.last_login || '').slice(0, 10) || 'never'}`;
    // counts with nothing in this time are left out, except those recorded per day (so "0 active days" shows)
    const RECORDED = ['active_days', 'sign_ins', 'pages', 'key_requests'];
    const shown = d.metrics.filter(m => RECORDED.includes(m.key) || d.totals[m.key]);
    const hidden = d.metrics.filter(m => !shown.includes(m)).map(m => m.label);
    const rows = shown.map(m => {
      const values = d.series[m.key] || [], max = Math.max(0, ...values);
      return `<tr><th scope="row" title="${esc(m.help)}">${esc(m.label)}</th>${values.map((v, i) =>
        `<td class="num usage-cell" style="--a:${max && v ? (0.12 + 0.6 * v / max).toFixed(2) : 0}" title="${esc(m.label)}, ${esc(label(d.periods[i], d.period))}: ${v || 0}">${num(v)}</td>`).join('')}
        <td class="num usage-total">${num(d.totals[m.key]) || '<span class="mute">0</span>'}</td></tr>`;
    }).join('');
    el.querySelector('[data-usage="body"]').innerHTML = `<div class="scroll"><table class="usage-table">
      <thead><tr><th></th>${d.periods.map(p => `<th class="num">${esc(label(p, d.period))}</th>`).join('')}<th class="num">Total</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      ${hidden.length ? `<p class="mute usage-none">None in this time: ${esc(hidden.join(', '))}.</p>` : ''}${help(d)}`;
  }

  // Everyone: the chosen metric per period as bars, and per person the totals of every metric (click a header to sort).
  async function overview(el) {
    const reload = () => overview(el);
    el.innerHTML = controls() + '<div data-usage="body"></div>';
    wire(el, reload);
    let d;
    try { d = await get(`/api/admin/usage?period=${state.period}&count=${state.count}`); }
    catch (e) { el.querySelector('[data-usage="status"]').textContent = e.message; return; }
    if (!el.isConnected) return;
    if (!d.metrics.some(m => m.key === state.metric)) state.metric = d.metrics[0].key;
    const used = d.people.filter(p => Object.values(p.totals).some(v => v)).length;
    el.querySelector('[data-usage="status"]').textContent = `${used} of ${d.people.length} people used it in this time`;
    const body = el.querySelector('[data-usage="body"]');
    const paint = () => {
      const metric = d.metrics.find(m => m.key === state.metric), values = d.series[state.metric] || [];
      const max = Math.max(0, ...values), every = Math.max(1, Math.ceil(values.length / 12));
      const last = p => p.last_active || (p.last_login || '').slice(0, 10);
      const people = [...d.people].sort((a, b) => (state.sort === 'name' ? 0 : state.sort === 'last'
        ? last(b).localeCompare(last(a)) : (b.totals[state.sort] || 0) - (a.totals[state.sort] || 0)) || a.name.localeCompare(b.name));
      body.innerHTML = `<div class="usage-controls"><label>Show <select data-usage="metric">${d.metrics.map(m =>
          `<option value="${esc(m.key)}"${m.key === state.metric ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>
        <span class="mute">${esc(metric.help)} · everyone, per ${esc(d.period)}</span></div>
        <div class="scroll"><div class="usage-chart" style="min-width:${values.length * 17}px">
          <div class="usage-bars" role="list" aria-label="${esc(metric.label)} per ${esc(d.period)}">${values.map((v, i) => {
            const t = `${label(d.periods[i], d.period)}: ${num(v) || 0}`;
            return `<div role="listitem" tabindex="0" aria-label="${esc(t)}" title="${esc(t)}"><i style="height:${max && v ? Math.max(1, 100 * v / max) : 0}%"></i></div>`;
          }).join('')}</div>
          <div class="usage-axis" aria-hidden="true">${d.periods.map((p, i) => `<span>${i % every === 0 ? esc(label(p, d.period)) : ''}</span>`).join('')}</div>
        </div></div>
        <div class="scroll"><table class="usage-table usage-people"><thead><tr>
          <th><button type="button" class="usage-sort" data-sort="name" aria-pressed="${state.sort === 'name'}">Person</button></th>
          <th><button type="button" class="usage-sort" data-sort="last" title="Last day with any use (else the last sign-in)" aria-pressed="${state.sort === 'last'}">Last active</button></th>
          ${d.metrics.map(m => `<th class="num"><button type="button" class="usage-sort" data-sort="${esc(m.key)}" title="${esc(m.help)}" aria-pressed="${state.sort === m.key}">${esc(m.label)}</button></th>`).join('')}
        </tr></thead><tbody>${people.map(p => `<tr${p.is_active ? '' : ' class="mute"'}>
          <td><a href="/people?person=${p.id}&amp;ptab=usage">${esc(p.name)}</a>${p.is_external ? ' <span class="mute">(external)</span>' : ''}${p.is_active ? '' : ' <span class="mute">(disabled)</span>'}</td>
          <td>${esc(last(p)) || '<span class="mute">—</span>'}</td>
          ${d.metrics.map(m => `<td class="num">${num(p.totals[m.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${help(d)}`;
      body.querySelector('[data-usage="metric"]').onchange = e => { state.metric = e.target.value; paint(); };
      body.querySelectorAll('.usage-sort').forEach(b => { b.onclick = () => { state.sort = b.dataset.sort; paint(); }; });
    };
    paint();
  }

  window.UsageView = {person, overview};
})();
