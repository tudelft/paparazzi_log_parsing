// "Any message…": the dialog to pick fields of any message in the log for a chart. A click chooses a field, or takes it
// off again; the choice stays while searching for the next one. An axis of an X/Y chart takes one field, at once.
// From flight-*.js: MessageSeries.
window.MessageDialog = (() => {
  const OPEN_UP_TO = 3;  // so few messages found: their fields show at once
  let messages = [];
  const chosen = new Set();  // keys of series, in the order they were chosen
  let onPick = null;  // gets the keys of the chosen series
  let isSingle = false;

  function fieldHtml(message, {name, unit}) {
    const key = `msg:${message.name}.${name}`;
    return `<button type="button" class="sec" data-field="${esc(key)}" aria-pressed="${chosen.has(key)}">${esc(name)}`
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

  function chosenHtml(key) {
    const label = esc(key.slice('msg:'.length));
    return `<span class="chip-series">${label}<button type="button" data-field="${esc(key)}"
      aria-label="Remove ${label}">×</button></span>`;
  }

  function renderChosen() {
    $('messageChosen').innerHTML = [...chosen].map(chosenHtml).join('')
      || '<span class="mute">Choose one or more fields</span>';
    $('messageAdd').disabled = !chosen.size;
  }

  // The list keeps its place and the messages that are open
  function toggle(key) {
    if (!chosen.delete(key)) chosen.add(key);
    for (const button of $('messageList').querySelectorAll('[data-field]')) {
      button.setAttribute('aria-pressed', chosen.has(button.dataset.field));
    }
    renderChosen();
  }

  function finish(keys) {
    $('messageDialog').close();
    onPick(keys);
  }

  // callback([key, ...]); isSingle: a click on a field is the answer; action: the text of the button that adds them
  async function open(callback, options) {
    onPick = callback;
    isSingle = Boolean(options.isSingle);
    chosen.clear();
    $('messageAdd').textContent = options.action;
    $('messageFooter').hidden = isSingle;
    renderChosen();
    $('messageSearch').value = '';
    if (messages.length) render();
    $('messageDialog').showModal();
    $('messageSearch').focus();
    messages = (await MessageSeries.start()).messages;
    render();
  }

  $('messageSearch').oninput = render;
  $('messageDialog').onclick = event => {
    const key = event.target.closest('[data-field]')?.dataset.field;
    if (!key) return;
    if (isSingle) finish([key]);
    else toggle(key);
  };
  $('messageAdd').onclick = () => finish([...chosen]);

  return {open};
})();
