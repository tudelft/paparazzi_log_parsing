// What the charts share: a canvas made ready to draw on, axes with round steps, and the values beside the pointer.
window.PlotAxes = (() => {
  const TICKS = 4;  // steps on each axis
  const ROUND_STEPS = [1, 2, 2.5, 5, 10];
  const TIP_GAP_PX = 12;  // from the pointer

  // Clears the canvas at its size on the page, or on paper {width, height, scale}, always in the light colours
  function prepare(canvas, paper) {
    const {width, height} = paper || canvas.getBoundingClientRect();
    const scale = paper?.scale || canvas.ownerDocument.defaultView?.devicePixelRatio || 1;  // of the window it is in
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.clearRect(0, 0, width, height);
    const colorOf = (name, fallback) => paper ? fallback : pageColor(name, fallback);
    return {ctx, width, height, colorOf};
  }

  function pageColor(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  // Rounds {low, high} to four equal steps of 1, 2, 2.5 or 5 × 10^n, so the labels at the grid lines are easy to read
  function round(axis) {
    const exactStep = (axis.high - axis.low) / TICKS;
    const magnitude = 10 ** Math.floor(Math.log10(exactStep));
    const steps = ROUND_STEPS.map(step => step * magnitude);
    const lowFor = step => Math.floor(axis.low / step + 1e-9) * step;
    let step = steps.find(candidate => candidate >= exactStep);
    let low = lowFor(step);
    while (low + TICKS * step < axis.high - 1e-9) {
      const current = step;
      step = steps.find(candidate => candidate > current) || current * 2;
      low = lowFor(step);
    }
    axis.low = low;
    axis.high = low + TICKS * step;
  }

  // Fewer decimals for larger values, and 2.5 rather than 2.50. step: between the values on an axis; with a small one
  // they get the decimals to tell them apart.
  function text(value, step) {
    const size = Math.abs(value);
    const small = size >= 10 ? 1 : 2;
    const usual = size >= 100 ? 0 : small;
    const needed = step ? 1 - Math.floor(Math.log10(step)) : 0;
    return String(parseFloat(value.toFixed(Math.max(usual, needed))));
  }

  // In the middle of the plot, when there is nothing to draw (yet)
  function write({ctx, width, height, colorOf}, message) {
    ctx.fillStyle = colorOf('--mute', '#6b7785');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(message, width / 2, height / 2);
  }

  // The element with the values, right of the pointer or left of it when it does not fit; no html: hidden
  function showTip(canvas, tip, event, html) {
    tip.style.display = html ? 'block' : 'none';
    if (!html) return;
    tip.innerHTML = html;
    const box = canvas.getBoundingClientRect();
    const x = event.clientX - box.left;
    const fits = x + TIP_GAP_PX + tip.offsetWidth <= box.width;
    tip.style.left = (fits ? x + TIP_GAP_PX : x - TIP_GAP_PX - tip.offsetWidth) + 'px';
  }

  return {TICKS, prepare, round, showTip, text, write};
})();
