// "Any message…": the dialog to pick a field of any message in the log for a chart.
// From flight-*.js: MessageSeries.
window.MessageDialog = (() => {
  const OPEN_UP_TO = 3;  // so few messages found: their fields show at once
  let messages = [];
  let onPick = null;  // gets the key of the chosen series

  function fieldHtml(message, {name, unit}) {
    return `<button type="button" class="sec" data-field="msg:${esc(message.name)}.${esc(name)}">${esc(name)}`
      + (unit ? ` <span class="mute">${esc(unit)}</span>` : '') + '</button>';
  }

  function messageHtml(message, isOpen) {
    return `<details${isOpen ? ' open' : ''}><summary>${esc(message.name)}
      <span class="mute">${message.rows.toLocaleString('en')}×</span></summary>
      <div class="message-fields">${message.fields.map(field => fieldHtml(message, field)).join('')}</div></details>`;
  }

  // The messages with every word of the search in their name or in one of their fields
  function find(text) {
    const words = text.toLowerCase().split(/[\s.]+/).filter(Boolean);
    const isFound = message => {
      const names = [message.name, ...message.fields.map(field => field.name)].join(' ').toLowerCase();
      return words.every(word => names.includes(word));
    };
    return messages.filter(isFound);
  }

  function render() {
    const found = find($('messageSearch').value);
    $('messageList').innerHTML = found.map(message => messageHtml(message, found.length <= OPEN_UP_TO)).join('')
      || '<p class="mute">No message with that name or field.</p>';
  }

  async function open(callback) {
    onPick = callback;
    $('messageSearch').value = '';
    $('messageDialog').showModal();
    $('messageSearch').focus();
    messages = (await MessageSeries.start()).messages;
    render();
  }

  $('messageSearch').oninput = render;
  $('messageList').onclick = event => {
    const button = event.target.closest('[data-field]');
    if (!button) return;
    $('messageDialog').close();
    onPick(button.dataset.field);
  };

  return {open};
})();
