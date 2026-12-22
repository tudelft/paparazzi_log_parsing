// Tags (#368): one list for all projects (GET /api/tags, loaded once per page), as chips and as a field with chips.
// From theme-base.js: esc().
(() => {
  const BLUR_DELAY_MS = 150;  // a click on a suggestion comes first
  const MAX_SUGGESTIONS = 8;

  const lower = text => text.toLowerCase();
  const isSame = (name, otherName) => lower(name) === lower(otherName);
  const singleSpaced = text => String(text || '').split(/\s+/).join(' ').trim();

  // A promise of the tags, [{name, entries, hidden}]; refresh asks the server again
  window.tagCatalog = function (refresh) {
    if (refresh || !window._tagCatalog) {
      window._tagCatalog = fetch('/api/tags')
        .then(response => response.ok ? response.json() : {tags: []})
        .then(data => data.tags)
        .catch(() => []);
    }
    return window._tagCatalog;
  };

  // hidden: the names of the tags that are hidden by default
  window.tagChips = function (names, hidden = []) {
    const hiddenNames = new Set(hidden.map(lower));
    const chip = name => hiddenNames.has(lower(name))
      ? `<span class="tag-chip hid" title="Hidden by default">${esc(name)}</span>`
      : `<span class="tag-chip">${esc(name)}</span>`;
    return (names || []).map(chip).join('');
  };

  // Turns a box into chips and a text field that suggests existing tags; Enter or a comma adds one. In 'filter' mode
  // only existing tags are added and a click on a chip switches it between "only with" (✓) and "leave out" (⊘): values
  // are [{name, out}]. Otherwise a new name creates a tag when saved, and values are names (with what is still typed).
  window.tagInput = function (box, {values = [], mode = 'edit', placeholder = 'Add a tag', onchange} = {}) {
    const isFilter = mode === 'filter';
    const toItem = value => typeof value === 'string' ? {name: value, out: false} : {...value};
    let items = values.map(toItem);
    let catalog = [];
    let activeOption = -1;  // the suggestion chosen with the arrow keys

    box.classList.add('tag-input');
    box.innerHTML = '<span class="tag-chips"></span><input type="text" autocomplete="off" maxlength="40">'
      + '<div class="tag-sugg" role="listbox" hidden></div>';
    const chips = box.querySelector('.tag-chips');
    const input = box.querySelector('input');
    const suggestions = box.querySelector('.tag-sugg');
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);

    const isChosen = name => items.some(item => isSame(item.name, name));
    const isHidden = name => catalog.some(tag => tag.hidden && isSame(tag.name, name));

    function chipHtml(item, index) {
      const className = `tag-chip${isHidden(item.name) ? ' hid' : ''}${item.out ? ' out' : ''}`;
      const help = item.out ? 'Leave out; click for only with' : 'Only with; click to leave out';
      const switchAttrs = isFilter ? ` role="button" tabindex="0" title="${help}"` : '';
      const sign = item.out ? '⊘ ' : '✓ ';
      return `<span class="${className}" data-i="${index}"${switchAttrs}>${isFilter ? sign : ''}${esc(item.name)}<button
        type="button" data-x="${index}" aria-label="Remove ${esc(item.name)}">✕</button></span>`;
    }

    function paint() {
      chips.innerHTML = items.map(chipHtml).join('');
    }

    function changed() {
      paint();
      if (onchange) onchange();
    }

    function suggestionHtml(tag) {
      const note = `· ${tag.entries}${tag.hidden ? ' · hidden by default' : ''}`;
      return `<div role="option" data-name="${esc(tag.name)}">${esc(tag.name)} <span class="mute">${note}</span></div>`;
    }

    function suggest() {
      const typed = input.value.trim();
      const rows = catalog
        .filter(tag => !isChosen(tag.name) && lower(tag.name).includes(lower(typed)))
        .slice(0, MAX_SUGGESTIONS)
        .map(suggestionHtml);
      const isKnown = catalog.some(tag => isSame(tag.name, typed));
      if (!isFilter && typed && !typed.includes(',') && !isKnown && !isChosen(typed)) {
        rows.push(`<div role="option" data-name="${esc(typed)}">New tag “${esc(typed)}”</div>`);
      }
      suggestions.innerHTML = rows.join('');
      suggestions.hidden = !rows.length || document.activeElement !== input;
      activeOption = -1;
    }

    function add(text) {
      const name = singleSpaced(text);
      const known = catalog.find(tag => isSame(tag.name, name));
      if (name && !name.includes(',') && !isChosen(name) && (known || !isFilter)) {
        items.push({name: known ? known.name : name, out: false});
        changed();
      }
      input.value = '';
      suggest();
    }

    function moveActive(step) {
      const options = [...suggestions.children];
      activeOption = (activeOption + step + options.length) % options.length;
      options.forEach((option, index) => option.classList.toggle('on', index === activeOption));
    }

    // Enter or a comma adds the suggestion chosen with the arrows; in a filter else the first one, else what is typed
    function addTyped() {
      const options = suggestions.children;
      const chosen = options[activeOption] || (isFilter && options[0]);
      add(chosen ? chosen.dataset.name : input.value);
    }

    function onKey(event) {
      const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
      if (step && suggestions.children.length) {
        event.preventDefault();
        moveActive(step);
      } else if (event.key === 'Enter' || event.key === ',') {
        if (!input.value.trim() && activeOption < 0) return;  // Enter in an empty field submits the form
        event.preventDefault();
        addTyped();
      } else if (event.key === 'Backspace' && !input.value && items.length) {
        items.pop();
        changed();
      }
    }

    function onChipClick(event) {
      const remove = event.target.closest('[data-x]');
      const chip = event.target.closest('[data-i]');
      if (remove) {
        event.preventDefault();
        items.splice(Number(remove.dataset.x), 1);
        changed();
      } else if (chip && isFilter) {
        const item = items[Number(chip.dataset.i)];
        item.out = !item.out;
        changed();
      }
    }

    tagCatalog().then(tags => {
      catalog = tags;
      paint();
    });
    input.addEventListener('input', suggest);
    input.addEventListener('focus', suggest);
    input.addEventListener('blur', () => setTimeout(() => { suggestions.hidden = true; }, BLUR_DELAY_MS));
    input.addEventListener('keydown', onKey);
    suggestions.addEventListener('mousedown', event => {
      const option = event.target.closest('[data-name]');
      if (!option) return;
      event.preventDefault();
      add(option.dataset.name);
    });
    chips.addEventListener('click', onChipClick);
    chips.addEventListener('keydown', event => {
      const isPress = event.key === 'Enter' || event.key === ' ';
      if (!isPress || !event.target.dataset.i) return;
      event.preventDefault();
      event.target.click();
    });
    box.addEventListener('click', event => {
      if (event.target === box || event.target === chips) input.focus();
    });
    paint();

    return {
      get values() {
        if (isFilter) return items.map(item => ({...item}));
        const typed = singleSpaced(input.value);
        const isNew = typed && !typed.includes(',') && !isChosen(typed);
        return [...items.map(item => item.name), ...(isNew ? [typed] : [])];
      },
      set values(list) {
        items = list.map(toItem);
        input.value = '';
        paint();
      },
    };
  };
})();
