// Your flying (as PIC) and All flying (every flight you may see, your projects): the same tiles and chart.
// Flying: your own flights as PIC, or (Only mine unticked) every flight in your projects; the choice is saved for the
// account (flying_mine).
function paintFlying() {
  const mine = data.cards?.flying_mine !== false;
  $('flyingMine').checked = mine;
  $('flyingScope').textContent = mine ? 'as PIC' : data.user.is_admin ? 'all projects' : 'your projects';
  $('flying').innerHTML = flyingHTML(mine ? data.flying : data.all_flying, mine);
}
// An Only mine choice is saved for the account at once (PUT /api/home/cards).
async function saveOption(key, value) {
  data.cards = {...data.cards, [key]: value};
  try {
    const d = await api('/api/home/cards', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({[key]: value})});
    data.cards = d.cards;
  } catch (e) { $('err').textContent = e.message; }
}
$('flyingMine').onchange = () => { if (!data) return; saveOption('flying_mine', $('flyingMine').checked); paintFlying(); };
function flyingHTML(f, mine) {
  const since = f.last_day == null ? '–' : f.days_since === 0 ? 'Today' : plural(f.days_since, 'day');
  const max = Math.max(1, ...f.months.map(m => m.flights));
  const label = m => `${MONTHS[+m.month.slice(5) - 1]} ${m.month.slice(0, 4)}: ${plural(m.flights, 'flight')}`;
  const first = f.months[0].month, last = f.months[f.months.length - 1].month;
  return `<div class="tiles">
      <div class="tile" title="${f.last_day ? (mine ? 'Last flight as PIC: ' : 'Last flight: ') + esc(f.last_day) : 'No flights yet'}"><div class="v">${since}</div><div class="l">since ${mine ? 'your' : 'the'} last flight</div></div>
      <div class="tile"${mine ? '' : ` title="${plural(f.pilots_90d || 0, 'pilot')} (PIC) in the last 90 days"`}><div class="v">${f.flights_90d}</div><div class="l">flights in the last 90 days${mine || !f.pilots_90d ? '' : ` · ${plural(f.pilots_90d, 'pilot')}`}</div></div>
      <div class="tile"><div class="v">${f.flights_year}</div><div class="l">flights in ${Times.today().slice(0, 4)}</div></div>
      <div class="tile"><div class="v">${hm(f.seconds_year)}</div><div class="l">flight time in ${Times.today().slice(0, 4)}</div></div>
    </div>
    <div class="spark"><div class="l"><span>Flights per month${mine ? ' as PIC' : ''}</span><span>${MONTHS[+first.slice(5) - 1]} – ${MONTHS[+last.slice(5) - 1]}</span></div>
      <div class="bars">${f.months.map((m, i) => `<span class="${m.flights ? '' : 'zero'}${i === f.months.length - 1 ? ' now' : ''}" style="height:${Math.round(100 * m.flights / max)}%" title="${esc(label(m))}"></span>`).join('')}</div></div>`;
}

function dateBox(text) {
  const d = new Date(text.slice(0, 10) + 'T12:00:00');
  return `<span class="date"><small>${DAYS[d.getDay()]}</small><b>${d.getDate()}</b></span>`;
}
