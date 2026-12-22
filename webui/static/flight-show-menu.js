// View ▾ of the play bar: whether events show in the view and as ticks on the time slider, kept in this
// browser. Also opens and closes View ▾, Video ▾, Instruments ▾, Two screens ▾, Saved plots ▾ and Export ▾.
// From flight-*.js: D, shownAt, Charts, showCaptions(), FlightEvents.
window.ShowMenu = (() => {
  const STORAGE_KEY = 'logbook.flight.show';
  const MENUS = ['show', 'video', 'instruments', 'two', 'savedPlots', 'export'];  // with the elements <name>Wrap, <name>Btn and <name>Menu
  const boxes = () => [...document.querySelectorAll('#showMenu [data-show]')];

  // Shows and hides the ticks as chosen
  function update() {
    $('eventTicks').hidden = $('eventsBox').hidden || !$('eventTickBox').checked;
    $('eventTicks').parentElement.classList.toggle('below', !$('eventTicks').hidden);
    Modules.call('flight.view_changed');
  }

  function restoreBox(box, value) {
    if (box.type === 'checkbox' && typeof value === 'boolean') box.checked = value;
    const isOption = box.tagName === 'SELECT' && [...box.options].some(option => option.value === value);
    if (isOption) box.value = value;
  }

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      for (const box of boxes()) restoreBox(box, saved[box.id]);
    } catch { /* no saved choice */ }
  }

  function save() {
    const choice = boxes().map(box => [box.id, box.type === 'checkbox' ? box.checked : box.value]);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(choice)));
    } catch { /* private mode */ }
  }

  $('showMenu').onchange = () => {
    save();
    update();
    FlightEvents.drawTicks();
    if (!D?.path?.length) return;
    showCaptions(D.path[shownAt]?.time_s);
    Charts.redraw();
  };

  function setOpen(name, open) {
    $(name + 'Menu').hidden = !open;
    $(name + 'Btn').setAttribute('aria-expanded', String(open));
  }

  // A click closes the menus it is not in; also for the second window (two-screens.js)
  function closeOthers(event) {
    for (const name of MENUS) if (!event.target.closest(`#${name}Wrap`)) setOpen(name, false);
  }

  function bindMenu(name) {
    $(name + 'Btn').onclick = event => {
      event.stopPropagation();
      for (const other of MENUS) if (other !== name) $(other + 'Menu').hidden = true;
      setOpen(name, $(name + 'Menu').hidden);
    };
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || $(name + 'Menu').hidden) return;
      $(name + 'Menu').hidden = true;
      $(name + 'Btn').focus();
    });
  }

  restore();
  MENUS.forEach(bindMenu);
  document.addEventListener('click', closeOthers);
  return {closeOthers, update};
})();
