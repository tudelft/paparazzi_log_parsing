// The details of a location on the Overview of its page; modules add rows (page hook locations.details).
// From detail-state.js: DetailState. From detail-format.js: DetailFormat. From the theme: esc,
// CATEGORY_LABELS, Modules, operatorLabel.
window.DetailInfoLocation = (() => {
  const state = DetailState;
  const {distance, infoRow} = DetailFormat;

  const noPreference = otherwise => `<span class="mute">No preference: the project's, else ${otherwise}</span>`;

  const byId = (list, id) => list.find(entry => entry.id === id);
  const categoryLabel = category => CATEGORY_LABELS[category] || category;

  function countryText(place) {
    if (!place.country) return '';
    return `${place.country} · ${place.country_name || place.country}`;
  }

  function operatorHtml(place) {
    if (!place.operator_id) return noPreference('our own');
    const operator = byId(state.operators, place.operator_id);
    return operator ? esc(operatorLabel(operator)) : '<span class="mute">Could not be loaded</span>';
  }

  function categoryText(place) {
    if (!place.authorisation_id) return place.category ? categoryLabel(place.category) : '';
    const authorisation = byId(state.authorisations, place.authorisation_id);
    if (!authorisation) return 'Authorisation';
    return `${categoryLabel(authorisation.category)} · ${authorisation.name}`;
  }

  function shapeText(shape) {
    if (shape.type === 'circle') return `Circle, ${distance(shape.radius_m)} radius`;
    return `Area with ${shape.points.length} corners`;
  }

  function html(place) {
    const category = categoryText(place);
    const rows = infoRow('Short name', esc(place.short_name || ''))
      + infoRow('Country', esc(countryText(place)))
      + infoRow('Operator', operatorHtml(place))
      + infoRow('Category', category ? esc(category) : noPreference('OPEN'))
      + Modules.html('locations.details', place, infoRow, !!state.data.all);
    return `<div class="kv account-info">${rows}</div>
      <details><summary>Area details</summary>
        <div class="kv account-info">${infoRow('Shape', shapeText(place.shape))}</div></details>`;
  }

  return {html};
})();
