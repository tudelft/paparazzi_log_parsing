// The airframe or flight plan of a log in a dialog, as it was flown, with what changed since another log's; the links
// to the commits of an autopilot version. For the Configuration tabs of an aircraft and of a flight: a click on a
// [data-software] button is passed on with open(button.dataset).
// From edit-server.js: EditServer. From theme.js: esc(), actDialog(), copyButton().
window.SoftwareFile = (() => {
  const DIALOG_WIDTH = 'min(1000px, calc(100% - 32px))';

  // ---- In the page

  // key: airframe or flight_plan; id: of the aircraft in the log; label: the name in the dialog;
  // previous: {id, label} to compare with, if any
  function buttonHtml({key, id, label, previous, opensChanges}, text) {
    const compare = previous
      ? ` data-previous="${previous.id}" data-previous-label="${esc(previous.label)}"` : '';
    return `<button type="button" class="text-link" data-software="${key}" data-id="${id}" data-label="${esc(label)}"
      ${compare}${opensChanges ? ' data-changes' : ''}>${esc(text)}</button>`;
  }

  function commitHtml({text, url}) {
    if (!url) return esc(text);
    return `<a href="${esc(url)}" target="_blank" rel="noopener" title="Open the commit on GitHub">${esc(text)}</a>`;
  }

  const commitsHtml = commits => commits.map(commitHtml).join(', ');

  // ---- The dialog

  function changeHtml(line) {
    const kinds = {'+': 'added', '-': 'removed', '@': 'place'};
    return `<span class="${kinds[line[0]] || ''}">${esc(line) || ' '}</span>`;
  }

  const changesBodyHtml = changes => changes.length
    ? `<pre class="software-text">${changes.map(changeHtml).join('')}</pre>` : '<p class="mute">No changed lines.</p>';

  function dialogHtml({text, changes}, previousLabel) {
    const tabs = changes ? `<button type="button" class="sec" data-show="changes">
        Changes since ${esc(previousLabel)}</button>
      <button type="button" class="sec" data-show="text">Whole file</button>` : '';
    return `<div class="row">${tabs}${copyButton(text, 'the whole file')}</div><div data-shown></div>`;
  }

  async function open({software: key, id, label, previous, previousLabel, changes: opensChanges}) {
    const kind = key === 'airframe' ? 'Airframe' : 'Flight plan';
    actDialog(`${kind} ${label}`, '<p class="mute">Loading…</p>');
    const body = document.getElementById('actBody');
    document.getElementById('actDialog').style.width = DIALOG_WIDTH;
    const place = body.firstElementChild;
    try {
      const compare = previous ? `?compare=${previous}` : '';
      const contents = await EditServer.read(`/api/aircraft/${id}/software/${key}${compare}`);
      if (!place.isConnected) return;  // another one was opened meanwhile
      body.innerHTML = dialogHtml(contents, previousLabel);
      const show = name => {
        body.querySelector('[data-shown]').innerHTML = name === 'changes' ? changesBodyHtml(contents.changes)
          : `<pre class="software-text">${esc(contents.text)}</pre>`;
        for (const button of body.querySelectorAll('[data-show]')) {
          button.setAttribute('aria-pressed', button.dataset.show === name);
        }
      };
      for (const button of body.querySelectorAll('[data-show]')) button.onclick = () => show(button.dataset.show);
      show(opensChanges === undefined ? 'text' : 'changes');
    } catch (error) {
      if (place.isConnected) place.textContent = error.message;
    }
  }

  return {buttonHtml, commitsHtml, open};
})();
