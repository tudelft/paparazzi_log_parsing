// The Check QR codes dialog (administrators): the server reads the QR codes of the licences, in rounds until none are
// left, with progress and Stop.
// From people-state.js: PeopleState, $. From people-dialog.js: PeopleDialog. From the theme: esc.
window.PeopleCheckQr = (() => {
  const ROUND_S = 6;  // how long the server reads per round
  const TICK_MS = 1000;
  // What the server found, in the order of the groups
  const GROUPS = {
    differs: 'Differs from what was entered',
    none: 'No QR code found',
    generic: 'Links to a general website only',
    read: 'Unknown link or text',
    link: 'Verification link of the authority',
    match: 'Matches',
  };
  let isStopped = false;

  function open() {
    $('checkQrError').hidden = true;
    $('checkQrStatus').textContent = '';
    $('checkQrResult').innerHTML = '';
    $('checkQrDialog').showModal();
  }

  function openPerson(id) {
    $('checkQrDialog').close();
    PeopleDialog.select(id, 'qualifications');
  }

  // ---- The results: {person, user_id, category, status, issues, filled, authority, number}

  function remarkText(result) {
    if (result.issues.length) return result.issues.join('; ');
    if (result.filled) return 'number filled: ' + result.filled;
    return result.authority || result.number || '';
  }

  function rowHtml(result) {
    const open = `PeopleCheckQr.openPerson(${result.user_id})`;
    return `<tr><td>${esc(result.person)}</td><td>${esc(result.category)}</td><td>${esc(remarkText(result))}</td>
      <td><button type="button" class="sec" onclick="${open}">Open</button></td></tr>`;
  }

  function groupHtml(status, title, results) {
    const rows = results.filter(result => result.status === status);
    return rows.length ? `<h3>${title}</h3><table><tbody>${rows.map(rowHtml).join('')}</tbody></table>` : '';
  }

  function paintResults(results) {
    $('checkQrResult').innerHTML = Object.entries(GROUPS)
      .map(([status, title]) => groupHtml(status, title, results))
      .join('');
  }

  function summaryText(results) {
    if (!results.length) return 'Nothing new to read.';
    const count = status => results.filter(result => result.status === status).length;
    return `${results.length} read: ${count('differs')} differ, ${count('none')} without a QR code,`
      + ` ${count('generic')} with a general website link, ${count('read')} unknown,`
      + ` ${count('link') + count('match')} with a verification link or matching.`;
  }

  // ---- Reading

  function setRunning(isRunning) {
    $('checkQrRun').disabled = isRunning;
    $('checkQrAll').disabled = isRunning;
    $('checkQrStopBtn').hidden = !isRunning;
    $('checkQrStopBtn').textContent = 'Stop';
  }

  // before: only the licences read before this time (null: those never read); 0 seconds: only the number to read
  const readRound = (before, seconds) => PeopleState.request('/api/admin/qualifications/check-qr',
    PeopleState.jsonRequest('POST', {before, seconds}));

  async function readRounds(before) {
    const results = [];
    const startedAt = Date.now();
    let total = 0;
    const showProgress = () => {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      $('checkQrStatus').textContent = `Reading… ${results.length} of ${total} read (${seconds} s).`
        + ' A PDF takes a few seconds.';
    };
    const ticker = setInterval(showProgress, TICK_MS);  // the seconds keep counting while a round runs
    try {
      total = (await readRound(before, 0)).total;
      let left = total;
      showProgress();
      while (left && !isStopped && results.length < total) {
        const round = await readRound(before, ROUND_S);
        results.push(...round.results);
        left = round.later;
        showProgress();
        paintResults(results);
      }
      return {results, left};
    } finally {
      clearInterval(ticker);
    }
  }

  async function run(before) {
    isStopped = false;
    setRunning(true);
    $('checkQrError').hidden = true;
    $('checkQrResult').innerHTML = '';
    try {
      const {results, left} = await readRounds(before);
      $('checkQrStatus').textContent = summaryText(results) + (left ? ` Stopped: ${left} not read yet.` : '');
    } catch (error) {
      $('checkQrStatus').textContent = '';
      $('checkQrError').textContent = error.message;
      $('checkQrError').hidden = false;
    } finally {
      setRunning(false);
    }
  }

  const readNew = () => run(null);
  // Every licence read before this run started, so each is read once
  const readAll = () => run(new Date().toISOString().slice(0, 19) + 'Z');

  function stop() {
    isStopped = true;
    $('checkQrStopBtn').textContent = 'Stopping…';
  }

  return {open, openPerson, readAll, readNew, stop};
})();
