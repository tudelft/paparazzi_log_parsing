// The level of a text message of the flight, for the Messages tab and the events in the view.
window.MessageLevel = (() => {
  // The least level chosen in a list → the kinds it shows
  const KINDS = {
    all: ['message', 'warning', 'error'],
    warning: ['warning', 'error'],
    error: ['error'],
  };

  // By its start, as PprzGCS reads it: "Warning: ..." or "Error: ..." / "Alarm: ...", or as the PX4 import writes it:
  // "[WARNING] ...", "[ERROR] ..." (also CRITICAL, ALERT, EMERGENCY; NOTICE and DEBUG are messages).
  const PREFIX = /^\s*(?:(warning|error|alarm)\s*:|\[(warning|error|critical|alert|emergency)\])\s*(?=\S)/i;

  // → {kind, label, text}, the text without that start
  function of(text) {
    const match = PREFIX.exec(text);
    if (!match) return {kind: 'message', label: 'Message', text};
    const rest = text.slice(match[0].length);
    const isWarning = (match[1] || match[2]).toLowerCase() === 'warning';
    return {
      kind: isWarning ? 'warning' : 'error',
      label: isWarning ? 'Warning' : 'Error',
      text: rest[0].toUpperCase() + rest.slice(1),
    };
  }

  const tagHtml = level => `<span class="msg-tag ${level.kind}">${level.label}</span>`;

  return {KINDS, of, tagHtml};
})();
