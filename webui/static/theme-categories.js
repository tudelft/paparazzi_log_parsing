// Operation category and authorisation (categories.py): one select whose values are "cat:<key>" or "auth:<id>".
window.CATEGORY_SOURCE = {flight: 'set on this flight', indoor: 'indoor flight', booking: 'from the planned slot', project: 'from the project', place: 'from the takeoff place', date: 'national rules by date', default: 'OPEN (default)'};
window.CATEGORY_LABELS = {national: 'National rules (ROC / ROC-light)', open: 'OPEN', specific: 'SPECIFIC', luc: 'LUC', indoor: 'Indoor'};
window.authorisationLabel = a => a.name + (a.valid_from || a.valid_until ? ` (${a.valid_from || '…'} – ${a.valid_until || '…'})` : '');
// mayCategory (optional): {key: false} for categories this person may not choose (choices.py); an authorisation with
// may_choose false is shown disabled too, unless it is the current value.
window.categoryOptions = function (authorisations, selected, mayCategory = {}) {
  const opt = (value, label, may = true) => `<option value="${value}"${value === selected ? ' selected' : ''}${may || value === selected ? '' : ' disabled'}>${label}${may ? '' : ' (qualification needed)'}</option>`;
  return Object.entries(window.CATEGORY_LABELS).map(([key, label]) => opt('cat:' + key, label, mayCategory[key] !== false)
    + authorisations.filter(a => a.category === key).map(a => opt('auth:' + a.id, '&nbsp;&nbsp;' + esc(label + ' · ' + window.authorisationLabel(a)),
      a.may_choose !== false && mayCategory[key] !== false)).join('')).join('');
};
window.categoryValue = o => o.authorisation_id ? 'auth:' + o.authorisation_id : o.category ? 'cat:' + o.category : '';
window.categoryChoice = value => value.startsWith('auth:') ? {category: null, authorisation_id: +value.slice(5)}
  : {category: value.startsWith('cat:') ? value.slice(4) : null, authorisation_id: null};
window.categoryText = f => (f.category === 'national' ? 'National rules' : window.CATEGORY_LABELS[f.category] || 'Unknown') + (f.authorisation_name ? ' · ' + f.authorisation_name : '');
