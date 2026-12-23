// The Email tab of My account: one line per kind of mail, by topic, with a column per choice (Immediately, Daily, Off).
// From account.html: $, api, #emailPrefs, #emailTo, #emailSaved, #emailTest, #emailTestButton. From the theme: esc.
window.AccountEmail = (() => {
  const COLUMNS = {immediate: 'Immediately', daily: 'Daily', off: 'Off'};

  let modeLabels = {};  // mode: its full name, e.g. "Daily summary"
  let saved = {};  // kind: the mode on the server

  // ---- Drawing

  function modeCell(kind, mode) {
    if (!kind.modes.includes(mode)) {
      const why = mode === 'off' ? 'Cannot be turned off' : 'Not available for this mail';
      return `<td class="mode"><span class="mute" title="${why}">–</span></td>`;
    }
    const name = `${kind.label}: ${modeLabels[mode]}`;
    return `<td class="mode"><input type="radio" name="mail-${esc(kind.kind)}" value="${mode}"
      data-kind="${esc(kind.kind)}" aria-label="${esc(name)}" title="${esc(modeLabels[mode])}"
      ${mode === kind.mode ? 'checked' : ''}></td>`;
  }

  function rowHtml(kind) {
    return `<tr>
      <td class="kind" title="${esc(kind.help)}">${esc(kind.label)}<span class="mute"><span class="dot"> · </span>${
        esc(kind.short || kind.help)}</span></td>
      ${Object.keys(COLUMNS).map(mode => modeCell(kind, mode)).join('')}
    </tr>`;
  }

  const topicHtml = (name, kinds) => `<tbody>
    <tr><th class="topic" colspan="4" scope="rowgroup">${esc(name)}</th></tr>
    ${kinds.map(rowHtml).join('')}
  </tbody>`;

  function tableHtml(kinds, groupNames) {
    const topics = new Map();
    for (const kind of kinds) topics.set(kind.group, [...(topics.get(kind.group) || []), kind]);
    const heads = Object.entries(COLUMNS)
      .map(([mode, name]) => `<th class="mode" scope="col" title="${esc(modeLabels[mode])}">${name}</th>`);
    return `<table class="mail-list">
      <thead><tr><th><span class="sr-only">Email</span></th>${heads.join('')}</tr></thead>
      ${[...topics].map(([group, list]) => topicHtml(groupNames[group] || group, list)).join('')}
    </table>`;
  }

  // Mails with one mode have nothing to choose: named once below the list
  function alwaysHtml(kinds) {
    if (!kinds.length) return '';
    const names = kinds.map(kind => `<span title="${esc(kind.help)}">${esc(kind.label)}</span>`);
    return `<p class="mail-always">Always sent: ${names.join(', ')}.</p>`;
  }

  async function load() {
    const answer = await api('/api/account/email');
    if (!answer.enabled) return;
    $('emailPrefs').onchange = save;
    $('emailTestButton').onclick = sendTest;
    modeLabels = answer.modes;
    saved = Object.fromEntries(answer.kinds.map(kind => [kind.kind, kind.mode]));
    $('emailTo').textContent = answer.email
      ? 'Sent to ' + answer.email
      : 'Your account has no email address, so none are sent.';
    const choices = answer.kinds.filter(kind => kind.modes.length > 1);
    const always = answer.kinds.filter(kind => kind.modes.length < 2);
    $('emailPrefs').innerHTML = tableHtml(choices, answer.groups) + alwaysHtml(always);
  }

  // ---- Saving

  async function save({target}) {
    const {kind} = target.dataset;
    if (!kind) return;
    $('emailSaved').textContent = '';
    try {
      await api('/api/account/email', {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({modes: {[kind]: target.value}}),
      });
      saved[kind] = target.value;
      $('emailSaved').textContent = 'Saved';
    } catch (error) {
      const before = document.querySelector(`#emailPrefs [data-kind="${kind}"][value="${saved[kind]}"]`);
      if (before) before.checked = true;
      $('emailSaved').textContent = 'Not saved: ' + error.message;
    }
  }

  async function sendTest() {
    $('emailTest').textContent = 'Sending…';
    try {
      const {email} = await api('/api/account/email/test', {method: 'POST'});
      $('emailTest').textContent = 'Sent to ' + email + '.';
    } catch (error) {
      $('emailTest').textContent = error.message;
    }
  }

  return {load};
})();
