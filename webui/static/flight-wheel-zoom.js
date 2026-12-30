// Scrolling over the map, the 3D view and the 360° videos (media-sphere.js): the wheel alone scrolls the page, as over
// the charts, and a note says which key zooms. In fullscreen and in a window of its own the wheel alone zooms.
// From flight-*.js: ZOOM_KEY, isZoomWheel().
window.WheelZoom = (() => {
  const NOTE_MS = 1200;  // after the last turn of the wheel

  const isFullscreen = () => document.body.classList.contains('fs');
  const isInOwnWindow = view => view.ownerDocument !== document;  // media-windows.js, two-screens.js

  function bind(view) {
    let noteTimer = null;

    function showNote() {
      view.classList.add('zoom-note');
      clearTimeout(noteTimer);
      noteTimer = setTimeout(hideNote, NOTE_MS);
    }

    function hideNote() {
      clearTimeout(noteTimer);
      view.classList.remove('zoom-note');
    }

    function onWheel(event) {
      if (isZoomWheel(event) || isFullscreen() || isInOwnWindow(view)) {
        hideNote();
        return;
      }
      event.stopPropagation();  // the view would zoom, and keep the page from scrolling
      showNote();
    }

    view.dataset.zoomNote = `${ZOOM_KEY} + scroll to zoom`;
    view.addEventListener('wheel', onWheel, {capture: true, passive: true});  // before the view's own
  }

  bind($('map'));
  bind($('map3d'));
  return {bind};
})();
