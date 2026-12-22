// What to do with the recordings and paper records of an open entry: its ⋯ menu, for who may change it, splits off a
// recording that was merged by mistake or unlinks a paper record, and asks first. The buttons Same flight and Not the
// same at a possible duplicate do it at once.
// From logbook-state.js: LogbookState. From logbook-format.js: LogbookFormat. From logbook-action-dialog.js:
// LogbookActionDialog. From logbook-page.js: LogbookPage. From the theme: esc.
window.LogbookEntryMenu = (() => {
  const post = (url, body, errorBox) => LogbookState.sendJson('POST', url, body, errorBox);
  const numbers = text => text.split(',').map(Number);

  // ---- The menu

  const itemHtml = ({label, data, what}) =>
    `<button type="button" class="ext-item" role="menuitem" ${data} data-what="${esc(what)}">${esc(label)}</button>`;

  function splitItem(source, sources) {
    const type = LogbookFormat.logType(source.log_type);
    const others = sources.filter(other => other.flight_id !== source.flight_id);
    const ids = [source, ...others].map(each => each.flight_id);
    return {
      label: `Split ${type} #${source.flight_id} off this entry…`,
      data: `data-split="${ids.join(',')}"`,
      what: `${type} recording #${source.flight_id}`,
    };
  }

  const unlinkItem = record => ({
    label: `Unlink paper record ${record.reference || record.id}…`,
    data: `data-link="${record.id}" data-flights="${record.flight_ids.join(',')}" data-same="0"`,
    what: record.reference || 'Paper record ' + record.id,
  });

  function html(flight) {
    if (!flight.can_edit_crew) return '';
    const sources = flight.sources || [];
    const items = [
      ...(sources.length > 1 ? sources.map(source => splitItem(source, sources)) : []),
      ...(flight.linked_records || []).map(unlinkItem),
    ];
    if (!items.length) return '';
    return `<span class="row-more"><button type="button" class="sec" data-more aria-haspopup="menu"
        aria-expanded="false" title="More actions" aria-label="More actions">⋯</button>
      <div class="ext-pop lb-menu" role="menu" hidden
        style="left:0;top:calc(100% + 6px)">${items.map(itemHtml).join('')}</div></span>`;
  }

  // ---- Clicks

  function closeOthers(button) {
    for (const menu of document.querySelectorAll('.row-more > .lb-menu')) {
      const ownButton = menu.previousElementSibling;
      if (ownButton === button) continue;
      menu.hidden = true;
      ownButton.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleMenu(button) {
    const menu = button.nextElementSibling;
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
  }

  function askSplit({split, what}) {
    LogbookActionDialog.open({
      title: 'Not the same flight',
      text: `${what} becomes its own logbook entry; the other recordings stay together.`,
      saveLabel: 'Split off',
      save: errorBox => post('/api/sources/links', {flight_ids: numbers(split), same: false}, errorBox),
    });
  }

  function askUnlink(link, what) {
    LogbookActionDialog.open({
      title: 'Unlink paper record',
      text: `${what} then counts as a separate entry next to this logged flight.`,
      saveLabel: 'Unlink',
      save: errorBox => post('/api/links', link, errorBox),
    });
  }

  async function answerDuplicate(button, link) {
    button.disabled = true;
    const failure = {textContent: ''};
    if (await post('/api/links', link, failure)) {
      LogbookPage.load();
      return;
    }
    alert(failure.textContent);
    button.disabled = false;
  }

  document.addEventListener('click', event => {
    const moreButton = event.target.closest('[data-more]');
    closeOthers(moreButton);
    if (moreButton) {
      toggleMenu(moreButton);
      return;
    }
    const split = event.target.closest('[data-split]');
    if (split) {
      askSplit(split.dataset);
      return;
    }
    const button = event.target.closest('[data-link]');
    if (!button) return;
    const {link: recordId, flights, same, what} = button.dataset;
    const link = {record_id: Number(recordId), flight_ids: numbers(flights), same: same === '1'};
    if (button.closest('.row-more')) askUnlink(link, what);
    else answerDuplicate(button, link);
  });

  return {html};
})();
