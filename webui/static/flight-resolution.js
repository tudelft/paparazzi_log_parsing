// Keeps a three.js view (3D view, 360° video, 3D model dialog) smooth on a weak GPU, often a laptop with a sharp screen: draws
// fewer pixels when frames take too long. A computer that keeps up, or a small view, stays at the full resolution of
// the screen. Uses no globals of the page.
window.AutoResolution = (() => {
  const SLOW_FRAME_MS = 40;  // below 25 frames per second; a browser that saves energy draws 30
  const MEASURED_FRAMES = 20;  // the median counts, so that a single hiccup (loading, a hidden tab) does not
  const STILL_AFTER_MS = 250;  // without drawing: no longer moving, so nothing to measure
  const PIXELS_STEP = .6;  // of the pixels that were too slow
  const MIN_GAIN = .9;  // of the frame time: when fewer pixels help less than this, they are not what is slow
  const GAIN_CHECKS = 2;  // measurements without that gain before giving up: loading also slows frames down
  const MIN_RATIO = .75;  // screen pixels per CSS pixel, below which the view gets too blurred
  const ENOUGH_PIXELS = 1.5e6;  // sharp enough at any size: a large view (4K screen at 100%) may go below MIN_RATIO
  const lastLimits = {};  // by kind of view: the pixels this GPU can draw in time, for the next view of that kind

  function median(values) {
    return [...values].sort((a, b) => a - b)[values.length >> 1];
  }

  // For a view of this kind ('3d', '360', 'model') that fills `element`; redraw() draws it. With hasCssSize the page's
  // styles give the canvas its size on the screen. Returns:
  // - fit(): sets the size of the drawing to that of the element (which clears it)
  // - drawn(): to call after each drawing, measures the frames while the view moves
  // - stop(): when the view is closed
  function create({kind, renderer, element, redraw, hasCssSize = false}) {
    let maxPixels = lastLimits[kind] ?? Infinity;
    let lastDrawn = 0;
    let lastFrame = null;  // null while nothing is measured
    let frameTimes = [];
    let slower = null;  // before the last step: {maxPixels, frameTime}, and the checks left
    let isDone = false;
    let isStopped = false;

    const fullRatio = () => element.ownerDocument.defaultView?.devicePixelRatio || 1;  // of the screen it is on

    const ratioFor = pixels => Math.sqrt(pixels / Math.max(element.clientWidth * element.clientHeight, 1));
    const lowestRatio = () => Math.min(fullRatio(), MIN_RATIO, ratioFor(ENOUGH_PIXELS));

    function fit() {
      renderer.setPixelRatio(Math.min(fullRatio(), Math.max(ratioFor(maxPixels), lowestRatio())));
      renderer.setSize(element.clientWidth, element.clientHeight, !hasCssSize);
    }

    function drawn() {
      lastDrawn = performance.now();
      if (isDone || isStopped || lastFrame !== null) return;
      lastFrame = lastDrawn;
      requestAnimationFrame(measure);
    }

    function measure() {
      if (isStopped) return;
      const now = performance.now();
      if (now - lastDrawn > Math.max(STILL_AFTER_MS, 2 * (now - lastFrame))) {
        lastFrame = null;
        return;
      }
      frameTimes.push(now - lastFrame);
      lastFrame = now;
      if (frameTimes.length >= MEASURED_FRAMES) {
        adjust(median(frameTimes));
        frameTimes = [];
      }
      if (!isDone) requestAnimationFrame(measure);
    }

    function adjust(frameTime) {
      if (slower && frameTime > slower.frameTime * MIN_GAIN) {
        slower.checksLeft--;
        if (slower.checksLeft) return;
        isDone = true;
        use(slower.maxPixels);
        return;
      }
      slower = null;
      const {clientWidth: width, clientHeight: height} = element;
      const ratio = renderer.getPixelRatio();
      if (frameTime <= SLOW_FRAME_MS || ratio <= lowestRatio() || !width) return;
      slower = {maxPixels, frameTime, checksLeft: GAIN_CHECKS};
      use(width * height * ratio ** 2 * PIXELS_STEP);
    }

    function use(pixels) {
      maxPixels = lastLimits[kind] = pixels;
      if (!element.clientWidth) return;  // hidden: set when it is shown again
      fit();
      redraw();
    }

    function stop() {
      isStopped = true;
    }

    return {fit, drawn, stop};
  }

  return {create};
})();
