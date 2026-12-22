// The arrow from the aircraft to the position target (the carrot) and the distance on it: the choices of View ▾ →
// Setpoint, both on by default and kept in this browser. They show with Setpoint on. flight-map-setpoint.js and
// flight-3d-setpoint.js draw them.
// From flight-*.js: D, shownAt, show(), ViewPrefs.
window.TargetArrow = (() => {
  const MIN_HEIGHT_M = .5;  // a smaller height difference is not mentioned

  const isShown = () => ViewPrefs.get('carrot') !== false;
  const hasDistance = () => isShown() && ViewPrefs.get('carrotDist') !== false;

  const metresText = metres => (metres < 10 ? metres.toFixed(1) : Math.round(metres)) + ' m';

  // The distance, with the height of the target above or below the aircraft: "12 m ↑3.0 m"
  function labelText(distance, up) {
    const isLevel = !Number.isFinite(up) || Math.abs(up) < MIN_HEIGHT_M;
    if (isLevel) return metresText(distance);
    return `${metresText(distance)} ${up > 0 ? '↑' : '↓'}${metresText(Math.abs(up))}`;
  }

  function renderMenu() {
    $('carrotArrow').checked = isShown();
    $('carrotDist').checked = hasDistance();
    $('carrotDist').disabled = !isShown();
  }

  $('carrotArrow').onchange = $('carrotDist').onchange = () => {
    ViewPrefs.set({carrot: $('carrotArrow').checked, carrotDist: $('carrotDist').checked});
    $('carrotDist').disabled = !isShown();
    if (D?.path?.length) show(shownAt);
  };

  return {hasDistance, isShown, labelText, renderMenu};
})();
