// A field that chooses one aircraft from a list that opens below it: typing searches it by name or serial.
// From the theme: esc.
window.FleetAircraftPicker = (() => {
  const LIST_HEIGHT_PX = 260;
  const GAP_PX = 2;

  const fieldHtml = `<input type="text" role="combobox" aria-expanded="false" aria-controls="aircraftOptions"
      aria-autocomplete="list" autocomplete="off" spellcheck="false">
    <div class="aircraft-options" id="aircraftOptions" role="listbox" aria-label="Aircraft" hidden></div>`;

  function optionHtml(option, index, isChosen) {
    return `<div role="option" id="aircraftOption${index}" data-index="${index}"
      aria-selected="${isChosen}">${esc(option.text)}</div>`;
  }

  // groups: [{label, options: [{id, text}]}], a group without a label has no heading. id null is a choice too.
  // Fills the box; value() is the id of the chosen option, or undefined when nothing is chosen.
  function create(box, {groups, chosenId, placeholder}) {
    box.classList.add('aircraft-picker');
    box.innerHTML = fieldHtml;
    const input = box.querySelector('input');
    const list = box.querySelector('[role=listbox]');
    const allOptions = groups.flatMap(group => group.options);
    let chosen = allOptions.find(option => option.id === chosenId);
    let shown = [];  // the options in the list, in order
    let active = -1;  // the one Enter chooses, an index in shown

    input.placeholder = placeholder;

    // Fixed on the screen, so the dialog does not cut it off: below the field, or above it when there is more room
    function place() {
      const field = input.getBoundingClientRect();
      const below = innerHeight - field.bottom - 2 * GAP_PX;
      const above = field.top - 2 * GAP_PX;
      const isBelow = below >= Math.min(LIST_HEIGHT_PX, above);
      list.style.left = `${field.left}px`;
      list.style.width = `${field.width}px`;
      list.style.maxHeight = `${Math.min(LIST_HEIGHT_PX, isBelow ? below : above)}px`;
      list.style.top = isBelow ? `${field.bottom + GAP_PX}px` : 'auto';
      list.style.bottom = isBelow ? 'auto' : `${innerHeight - field.top + GAP_PX}px`;
    }

    function setActive(index) {
      active = index;
      for (const element of list.querySelectorAll('[role=option]')) {
        element.classList.toggle('on', Number(element.dataset.index) === active);
      }
      const element = list.querySelector('.on');
      if (element) input.setAttribute('aria-activedescendant', element.id);
      else input.removeAttribute('aria-activedescendant');
      element?.scrollIntoView({block: 'nearest'});
    }

    function groupHtml(group, words) {
      const found = group.options.filter(option => words.every(word => option.text.toLowerCase().includes(word)));
      if (!found.length) return '';
      const heading = group.label ? `<div class="group" role="presentation">${esc(group.label)}</div>` : '';
      const rows = found.map(option => optionHtml(option, shown.push(option) - 1, option === chosen));
      return heading + rows.join('');
    }

    function open(search) {
      const words = search.toLowerCase().split(/\s+/).filter(Boolean);
      shown = [];
      list.innerHTML = groups.map(group => groupHtml(group, words)).join('')
        || '<div class="group">No aircraft found</div>';
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      place();
      setActive(words.length && shown.length ? 0 : shown.indexOf(chosen));
    }

    // What was typed without choosing goes: the field shows what is chosen
    function close() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      input.value = chosen ? chosen.text : '';
    }

    function choose(option) {
      chosen = option;
      close();
    }

    function openAll() {
      if (!list.hidden) return;
      open('');
      input.select();
    }

    function onArrow(step) {
      if (list.hidden) {
        openAll();
        return;
      }
      if (!shown.length) return;
      const from = active < 0 && step < 0 ? 0 : active;  // up from nothing: the last one
      setActive((from + step + shown.length) % shown.length);
    }

    function onKey(event) {
      const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
      if (step) {
        event.preventDefault();
        onArrow(step);
      } else if (event.key === 'Enter' && !list.hidden) {
        event.preventDefault();  // chooses; the next Enter links
        if (shown[active]) choose(shown[active]);
      } else if (event.key === 'Escape' && !list.hidden) {
        event.preventDefault();
        event.stopPropagation();  // closes the list, not the dialog
        close();
      }
    }

    input.addEventListener('click', openAll);
    input.addEventListener('input', () => open(input.value.trim()));
    input.addEventListener('keydown', onKey);
    input.addEventListener('blur', close);
    list.addEventListener('mousedown', event => event.preventDefault());  // the field keeps the focus
    list.addEventListener('click', event => {
      const element = event.target.closest('[role=option]');
      if (element) choose(shown[Number(element.dataset.index)]);
    });
    close();

    return {value: () => chosen?.id, setDisabled: isDisabled => { input.disabled = isDisabled; }};
  }

  return {create};
})();
