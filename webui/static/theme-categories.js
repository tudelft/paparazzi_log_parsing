// Operation category and authorisation (categories.py): one select whose values are "cat:<key>" or "auth:<id>".
// From theme-base.js: esc().

window.CATEGORY_SOURCE = {
  flight: 'set on this flight',
  indoor: 'indoor flight',
  booking: 'from the planned slot',
  project: 'from the project',
  place: 'from the takeoff place',
  date: 'national rules by date',
  default: 'OPEN (default)',
};

window.CATEGORY_LABELS = {
  national: 'National rules (ROC / ROC-light)',
  open: 'OPEN',
  specific: 'SPECIFIC',
  luc: 'LUC',
  indoor: 'Indoor',
};

window.authorisationLabel = authorisation => {
  const {name, valid_from: from, valid_until: until} = authorisation;
  return from || until ? `${name} (${from || '…'} – ${until || '…'})` : name;
};

// The <option>s of the select. mayCategory (optional): {key: false} for categories this person may not choose
// (choices.py); an authorisation with may_choose false is shown disabled too, unless it is the current value.
window.categoryOptions = function (authorisations, selected, mayCategory = {}) {
  function option(value, label, mayChoose) {
    const isSelected = value === selected;
    const state = (isSelected ? ' selected' : '') + (mayChoose || isSelected ? '' : ' disabled');
    return `<option value="${value}"${state}>${label}${mayChoose ? '' : ' (qualification needed)'}</option>`;
  }

  function optionsOf([key, label]) {
    const mayChoose = mayCategory[key] !== false;
    const ofAuthorisations = authorisations.filter(authorisation => authorisation.category === key)
      .map(authorisation => option(
        'auth:' + authorisation.id,
        '&nbsp;&nbsp;' + esc(label + ' · ' + authorisationLabel(authorisation)),
        mayChoose && authorisation.may_choose !== false,
      ));
    return option('cat:' + key, label, mayChoose) + ofAuthorisations.join('');
  }

  return Object.entries(CATEGORY_LABELS).map(optionsOf).join('');
};

// The select's value of an item with category and authorisation_id, and back
window.categoryValue = item => {
  if (item.authorisation_id) return 'auth:' + item.authorisation_id;
  return item.category ? 'cat:' + item.category : '';
};
window.categoryChoice = value => {
  if (value.startsWith('auth:')) return {category: null, authorisation_id: Number(value.slice(5))};
  return {category: value.startsWith('cat:') ? value.slice(4) : null, authorisation_id: null};
};

window.categoryText = flight => {
  const label = flight.category === 'national' ? 'National rules' : CATEGORY_LABELS[flight.category] || 'Unknown';
  return label + (flight.authorisation_name ? ' · ' + flight.authorisation_name : '');
};
