// Scrolling over the map and the 3D view: the wheel alone scrolls the page, as over the charts, and a note says which
// key zooms. In fullscreen, where the view fills the screen, the wheel alone zooms.
// From flight-*.js: ZOOM_KEY, isZoomWheel().
(() => {
  const NOTE_MS = 1200;  // after the last turn of the wheel

  const isFullscreen = () => document.body.classList.contains('fs');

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
      if (isZoomWheel(event) || isFullscreen()) {
        hideNote();
        return;
      }
      event.stopPropagation();  // Leaflet and OrbitControls would zoom, and keep the page from scrolling
      showNote();
    }

    view.dataset.zoomNote = `${ZOOM_KEY} + scroll to zoom`;
    view.addEventListener('wheel', onWheel, {capture: true, passive: true});  // before those of the map and 3D view
  }

  bind($('map'));
  bind($('map3d'));
})();
