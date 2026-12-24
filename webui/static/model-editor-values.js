// Axes, numbers and curves of the 3D model dialog as text, and back.
window.ModelEditorValues = (() => {
  const AXES = ['+x', '-x', '+y', '-y', '+z', '-z'];
  const MAX_CURVE_POINTS = 20;  // as the server
  const CURVE_ADVICE = `give its curve 2 to ${MAX_CURVE_POINTS} points value:angle, each value once.`;

  // "+x" as "+X", "local-x" (the part's own axis) as "part −X"
  function axisLabel(axis) {
    const label = axis.slice(-2).replace('-', '−').toUpperCase();
    return axis.startsWith('local') ? `part ${label}` : label;
  }

  const areAcross = (nose, up) => nose.at(-1) !== up.at(-1);

  // null for anything that is not a number
  function toNumber(text) {
    if (text === '' || text == null) return null;
    return Number.isFinite(+text) ? +text : null;
  }

  const numberText = value => value == null ? '' : String(+(+value).toPrecision(6));
  const testText = value => numberText(+(+value).toFixed(3));

  // A curve is [[value, angle], ...] by value; as text "value:angle, value:angle"
  const pointText = ([value, angle]) => `${numberText(value)}:${numberText(angle)}`;
  const curveText = curve => (curve || []).map(pointText).join(', ');

  // null when it is not 2 or more points, each value once
  function parseCurve(text) {
    const points = text.split(/[,;\n]+/)
      .map(point => point.trim())
      .filter(Boolean)
      .map(point => point.split(':').map(toNumber));
    const isPoint = point => point.length === 2 && !point.includes(null);
    if (points.length < 2 || !points.every(isPoint)) return null;
    points.sort((a, b) => a[0] - b[0]);
    const isRepeated = points.some((point, index) => index > 0 && point[0] === points[index - 1][0]);
    return isRepeated ? null : points;
  }

  const isGoodCurve = curve => !!curve && curve.length <= MAX_CURVE_POINTS;

  return {AXES, CURVE_ADVICE, areAcross, axisLabel, curveText, isGoodCurve, numberText, parseCurve, testText,
    toNumber};
})();
