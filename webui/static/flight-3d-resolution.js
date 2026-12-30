// Keeps the 3D view smooth on a weak GPU (often a laptop with a sharp screen): draws fewer pixels when frames take
// too long. A computer that keeps up, or a small view, stays at the full resolution of the screen.
// From flight-base.js: view3d.
window.Resolution3d = (() => {
  const SLOW_FRAME_MS = 40;  // below 25 frames per second; a browser that saves energy draws 30
  const MEASURED_FRAMES = 20;  // the median counts, so that a single hiccup (loading, a hidden tab) does not
  const STILL_AFTER_MS = 250;  // without drawing: no longer moving, so nothing to measure
  const PIXELS_STEP = .6;  // of the pixels that were too slow
  const MIN_GAIN = .9;  // of the frame time: when fewer pixels help less than this, they are not what is slow
  const MIN_RATIO = .75;  // screen pixels per CSS pixel, below which the view gets too blurred
  let maxPixels = Infinity;  // what this GPU can draw in time; kept when the view is built again

  const fullRatio = () => devicePixelRatio || 1;

  function ratioFor(width, height) {
    const affordable = Math.sqrt(maxPixels / Math.max(width * height, 1));
    return Math.min(fullRatio(), Math.max(affordable, MIN_RATIO));
  }

  // Sets the size of the drawing for a view of this size (CSS pixels)
  function setSize(renderer, width, height) {
    renderer.setPixelRatio(ratioFor(width, height));
    renderer.setSize(width, height);
  }

  function median(values) {
    return [...values].sort((a, b) => a - b)[values.length >> 1];
  }

  // Measures the frames of a view while it moves. Returns {drawn()}, to call after each drawing.
  function watch(view, element) {
    let lastDrawn = 0;
    let lastFrame = null;  // null while nothing is measured
    let frameTimes = [];
    let slower = null;  // before the last step: {maxPixels, frameTime}
    let isDone = false;

    function drawn() {
      lastDrawn = performance.now();
      if (isDone || lastFrame !== null) return;
      lastFrame = lastDrawn;
      requestAnimationFrame(measure);
    }

    function measure() {
      if (view3d !== view) return;  // rebuilt or closed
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
        isDone = true;
        use(slower.maxPixels);
        return;
      }
      slower = null;
      const {clientWidth: width, clientHeight: height} = element;
      const ratio = view.renderer.getPixelRatio();
      if (frameTime <= SLOW_FRAME_MS || ratio <= Math.min(MIN_RATIO, fullRatio()) || !width) return;
      slower = {maxPixels, frameTime};
      use(width * height * ratio ** 2 * PIXELS_STEP);
    }

    function use(pixels) {
      maxPixels = pixels;
      if (!element.clientWidth) return;  // hidden: set when it is shown again
      setSize(view.renderer, element.clientWidth, element.clientHeight);
      view.render();  // a new size clears the drawing
    }

    return {drawn};
  }

  return {setSize, watch};
})();
