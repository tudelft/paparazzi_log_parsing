// Tags (#368): one list for all projects (GET /api/tags, loaded once per page). tagInput turns a box into chips and a
// text field that suggests existing tags; Enter or a comma adds one. In 'filter' mode only existing tags are added and
// a click on a chip switches it between "only with" (✓) and "leave out" (⊘): values are [{name, out}]. Otherwise a new
// name creates a tag when saved, and values are names (with what is still typed).
window.tagCatalog = function (refresh) {
  if (refresh || !window._tagCatalog)
    window._tagCatalog = fetch('/api/tags').then(r => r.ok ? r.json() : {tags: []}).then(d => d.tags).catch(() => []);
  return window._tagCatalog;
};
window.tagChips = function (names, hidden = []) {
  const hid = new Set(hidden.map(t => t.toLowerCase()));
  return (names || []).map(t => hid.has(t.toLowerCase())
    ? `<span class="tag-chip hid" title="Hidden by default">${esc(t)}</span>` : `<span class="tag-chip">${esc(t)}</span>`).join('');
};
window.tagInput = function (box, {values = [], mode = 'edit', placeholder = 'Add a tag', onchange} = {}) {
  const lower = s => s.toLowerCase();
  let items = values.map(v => typeof v === 'string' ? {name: v, out: false} : {...v}), catalog = [], active = -1;
  box.classList.add('tag-input');
  box.innerHTML = '<span class="tag-chips"></span><input type="text" autocomplete="off" maxlength="40"><div class="tag-sugg" role="listbox" hidden></div>';
  const chips = box.querySelector('.tag-chips'), input = box.querySelector('input'), sugg = box.querySelector('.tag-sugg');
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  const hidden = name => catalog.some(t => t.hidden && lower(t.name) === lower(name));
  const has = name => items.some(i => lower(i.name) === lower(name));
  const changed = () => { paint(); if (onchange) onchange(); };
  function paint() {
    chips.innerHTML = items.map((it, i) => `<span class="tag-chip${hidden(it.name) ? ' hid' : ''}${it.out ? ' out' : ''}" data-i="${i}"`
      + (mode === 'filter' ? ` role="button" tabindex="0" title="${it.out ? 'Leave out; click for only with' : 'Only with; click to leave out'}">${it.out ? '⊘' : '✓'} ` : '>')
      + `${esc(it.name)}<button type="button" data-x="${i}" aria-label="Remove ${esc(it.name)}">✕</button></span>`).join('');
  }
  function suggest() {
    const typed = input.value.trim(), q = lower(typed);
    const rows = catalog.filter(t => !has(t.name) && (!q || lower(t.name).includes(q))).slice(0, 8)
      .map(t => `<div role="option" data-name="${esc(t.name)}">${esc(t.name)} <span class="mute">· ${t.entries}${t.hidden ? ' · hidden by default' : ''}</span></div>`);
    if (mode !== 'filter' && q && !q.includes(',') && !catalog.some(t => lower(t.name) === q) && !has(typed))
      rows.push(`<div role="option" data-name="${esc(typed)}">New tag “${esc(typed)}”</div>`);
    sugg.innerHTML = rows.join('');
    sugg.hidden = !rows.length || document.activeElement !== input;
    active = -1;
  }
  function add(raw) {
    const name = String(raw || '').split(/\s+/).join(' ').trim();
    const known = catalog.find(t => lower(t.name) === lower(name));
    if (name && !name.includes(',') && !has(name) && (known || mode !== 'filter')) {
      items.push({name: known ? known.name : name, out: false});
      changed();
    }
    input.value = '';
    suggest();
  }
  window.tagCatalog().then(list => { catalog = list; paint(); });
  input.addEventListener('input', suggest);
  input.addEventListener('focus', suggest);
  input.addEventListener('blur', () => setTimeout(() => { sugg.hidden = true; }, 150));
  input.addEventListener('keydown', e => {
    const options = [...sugg.children];
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options.forEach((o, i) => o.classList.toggle('on', i === active));
    } else if (e.key === 'Enter' || e.key === ',') {
      if (!input.value.trim() && active < 0) return;  // Enter in an empty field submits the form
      e.preventDefault();
      add(active >= 0 ? options[active].dataset.name : mode === 'filter' && options[0] ? options[0].dataset.name : input.value);
    } else if (e.key === 'Backspace' && !input.value && items.length) { items.pop(); changed(); }
  });
  sugg.addEventListener('mousedown', e => {
    const option = e.target.closest('[data-name]');
    if (option) { e.preventDefault(); add(option.dataset.name); }
  });
  chips.addEventListener('click', e => {
    const remove = e.target.closest('[data-x]'), chip = e.target.closest('[data-i]');
    if (remove) { e.preventDefault(); items.splice(+remove.dataset.x, 1); changed(); }
    else if (chip && mode === 'filter') { items[+chip.dataset.i].out = !items[+chip.dataset.i].out; changed(); }
  });
  chips.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.i) { e.preventDefault(); e.target.click(); } });
  box.addEventListener('click', e => { if (e.target === box || e.target === chips) input.focus(); });
  paint();
  return {
    get values() {
      if (mode === 'filter') return items.map(i => ({...i}));
      const typed = input.value.split(/\s+/).join(' ').trim();
      return [...items.map(i => i.name), ...(typed && !typed.includes(',') && !has(typed) ? [typed] : [])];
    },
    set values(list) { items = list.map(v => typeof v === 'string' ? {name: v, out: false} : {...v}); input.value = ''; paint(); },
  };
};
