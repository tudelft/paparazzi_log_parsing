// "Also covers" in the Add qualification dialog (qualification-upload.js): other types the same certificate covers,
// one record each. Chips for the added types (✕ removes), one-click suggestions, and a search over all other active
// types with checkboxes. The submit button counts the records it makes.
// From the theme: esc, typeGroups.
window.QualificationCovers = (() => {
  const html = `<div class="field covers" data-covers>Also covers
    <span class="mute" style="font-size:12px">(optional: one record per type, same file, number and dates)</span>
    <div class="covers-chips" data-covers-chips></div>
    <div class="covers-combo">
      <input type="search" data-covers-search placeholder="Add another qualification…"
        aria-label="Find a qualification this certificate also covers" autocomplete="off">
      <div class="covers-pop" data-covers-pop hidden role="listbox"></div></div>
    <p class="mute" data-covers-note style="margin:4px 0 0;font-size:12px" hidden>Suggested from the certificate's
      text and from types issued under the same number.</p>
  </div>`;

  const chipHtml = type => `<span class="covers-chip">${esc(type.name)}<button type="button"
    data-covers-remove="${type.id}" aria-label="Remove ${esc(type.name)}">✕</button></span>`;

  function suggestionHtml(type, reason) {
    const tip = reason === 'number' ? 'Records of this type carry the same certificate number'
      : 'Mentioned in the certificate';
    return `<button type="button" class="covers-sug" data-covers-add="${type.id}"
      title="${tip}">+ ${esc(type.name)}</button>`;
  }

  const needsText = type => [
    type.requires_evidence && 'needs evidence',
    type.requires_number && 'needs a number',
  ].filter(Boolean).join(', ');

  const optionHtml = (type, isAdded) => `<label class="covers-opt">
    <input type="checkbox" data-covers-toggle="${type.id}"${isAdded ? ' checked' : ''}>
    <span>${esc(type.name)}</span><small>${isAdded ? 'added' : esc(needsText(type))}</small></label>`;

  // A word matches the type's name or its group ("drone" lists the whole Drone group)
  function matches(type, words) {
    const text = `${type.name} ${type.grp || ''}`.toLowerCase();
    return words.every(word => text.includes(word));
  }

  // In the type groups (alphabetical inside each) once types have groups; otherwise one alphabetical list
  function optionsHtml(types, added) {
    if (!types.length) return '<p class="mute" style="margin:6px 10px">No other qualification matches.</p>';
    const listHtml = list => [...list].sort((a, b) => a.name.localeCompare(b.name))
      .map(type => optionHtml(type, added.has(type.id))).join('');
    if (!types.some(type => (type.grp || '').trim())) return listHtml(types);
    return window.typeGroups(types)
      .map(group => `<div class="type-group-head">${esc(group.name)}</div>${listHtml(group.types)}`).join('');
  }

  // For one drawn form; gives {addedIds(), drop(id), paint(), suggest(suggestions)}
  function bind(form, types) {
    const find = name => form.querySelector(`[data-covers-${name}]`);
    const [search, list] = [find('search'), find('pop')];
    const typeOf = new Map(types.map(type => [type.id, type]));
    const added = new Set();
    let suggestions = [];  // [{type_id, reason}] from the read evidence

    function change(id, isOn) {
      if (isOn) added.add(id);
      else added.delete(id);
      paint();
    }

    function paintChips(mainId) {
      const chips = [...added].filter(id => typeOf.has(id)).map(id => chipHtml(typeOf.get(id)));
      const offered = suggestions.filter(({type_id: id}) => typeOf.has(id) && id !== mainId && !added.has(id));
      const buttons = offered.map(({type_id: id, reason}) => suggestionHtml(typeOf.get(id), reason));
      find('chips').innerHTML = chips.join('') + buttons.join('');
      find('note').hidden = !offered.length;
      form.querySelectorAll('[data-covers-remove]').forEach(button => {
        button.onclick = () => change(+button.dataset.coversRemove, false);
      });
      form.querySelectorAll('[data-covers-add]').forEach(button => {
        button.onclick = () => change(+button.dataset.coversAdd, true);
      });
    }

    function paintList(mainId) {
      const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      list.innerHTML = optionsHtml(types.filter(type => type.id !== mainId && matches(type, words)), added);
      list.querySelectorAll('[data-covers-toggle]').forEach(box => {
        box.onchange = () => change(+box.dataset.coversToggle, box.checked);
      });
    }

    function paint() {
      const mainId = +form.elements.type_id.value;
      paintChips(mainId);
      paintList(mainId);
      const button = form.querySelector('[data-submit-button]');
      if (button.disabled) return;
      button.textContent = added.size ? `Submit ${added.size + 1} for approval` : 'Submit for approval';
    }

    function openList() {
      paint();
      list.hidden = false;
    }

    search.oninput = openList;
    search.onfocus = openList;
    search.onkeydown = event => {
      if (event.key !== 'Escape' || list.hidden) return;
      event.preventDefault();  // closes the list, not the dialog
      event.stopPropagation();
      list.hidden = true;
    };
    form.addEventListener('focusout', () => setTimeout(() => {
      if (!form.querySelector('.covers-combo').contains(document.activeElement)) list.hidden = true;
    }, 0));

    return {
      addedIds: () => [...added],
      drop: id => added.delete(id),
      paint,
      suggest(found) {
        suggestions = found;
        paint();
      },
    };
  }

  return {bind, html};
})();
