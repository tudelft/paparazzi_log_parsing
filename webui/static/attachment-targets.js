// What a file can be linked to, its targets: {kind: 'flight' | 'log' | 'paper', id, label}.
window.AttachmentTargets = (() => {
  const ONLY_THIS = {flight: 'This flight only', log: 'This log only', paper: 'This paper record only'};

  const key = target => `${target.kind}:${target.id}`;
  const name = target => `${target.kind}: ${target.label}`;
  const idOnly = target => ({kind: target.kind, id: target.id});

  // The choices of "Upload to". On a flight: this flight, its log (files on a log show on every flight of that log),
  // the flights of its aircraft that day, and all flights that day. Elsewhere only the log / paper record itself.
  function scopesFor({target, parent, day, day_all: wholeDay}) {
    const scopes = [];
    if (target.can_add) {
      scopes.push({value: 'self', text: ONLY_THIS[target.kind], note: target.label, targets: [target]});
    }
    if (parent?.can_add) {
      scopes.push({value: 'log', text: 'All flights of this log', note: parent.label, targets: [parent]});
    }
    if (day) {
      const text = `All flights of ${day.aircraft} on ${day.date} (${day.flights.length})`;
      scopes.push({value: 'aircraft-day', text, targets: day.flights});
    }
    if (wholeDay) {
      const text = `All flights on ${wholeDay.date} (${wholeDay.flights.length})`;
      scopes.push({value: 'day', text, targets: wholeDay.flights});
    }
    return scopes;
  }

  function lineElement(target, action, onPick) {
    const line = document.createElement('div');
    const button = document.createElement('button');
    const text = document.createElement('span');
    line.className = 'target-line';
    button.type = 'button';
    button.textContent = action;
    button.onclick = () => onPick(target, button);
    text.textContent = name(target);
    line.append(button, text);
    return line;
  }

  // Shows the flights / logs with full access that match the search, each as a line with one button (`action`)
  async function find(query, element, action, onPick) {
    element.textContent = 'Searching...';
    try {
      const {targets} = await AttachmentBase.api('/api/attachments/targets?q=' + encodeURIComponent(query));
      element.replaceChildren(...targets.map(target => lineElement(target, action, onPick)));
      if (!targets.length) element.textContent = 'No matching entries with full access.';
    } catch (error) {
      element.textContent = error.message;
    }
  }

  return {find, idOnly, key, name, scopesFor};
})();
