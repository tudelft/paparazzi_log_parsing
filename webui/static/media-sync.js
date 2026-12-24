// Media sync on the flight page (Path & charts): the videos and photos of the flight play and show in step with the
// replay. This script is what the page talks to; each part has its own:
//
//   media-files.js        the files, their times and texts, and the choices in the address
//   media-offline.js      Keep offline: copies of videos in this browser
//   media-panels.js       the video windows
//   media-sphere.js       the 360° view in them
//   media-windows.js      a video in a browser window of its own
//   media-lane.js         bands and thumbnails under the time slider
//   media-photos.js       the photo window
//   media-markers.js      camera markers on the map and in 3D
//   media-menu.js         Video ▾, and ⋯ of a video
//   media-sync-dialog.js  Sync…: the time of a file
//
// flight-page.js calls setup() once the flight is loaded, at(time) whenever the shown time changes (play loop, seeking),
// map2d() after drawing the map, scene3d() after building the 3D view, and link(url) for "Link to this view".
// From flight-*.js: D, playing, show(), nearestIndex(), TimeSlider.
window.MediaSync = (() => {
  let flightId = null;
  let isLoaded = false;
  let shownTime = null;  // the flight time shown [s]; null: not yet
  let viewObserver = null;

  // ---- Loading
  function setup(id) {
    flightId = id;
    watchViewSize();
    if (!D.path?.length) return;
    reload().catch(error => console.error('media', error));
  }
  function watchViewSize() {  // the view changes size (fullscreen, window): the windows are placed again
    if (viewObserver) return;
    let lastSize = '';
    viewObserver = new ResizeObserver(() => {
      const view = $('mapwrap'), size = `${view.clientWidth}x${view.clientHeight}`;
      if (size === lastSize) return;
      lastSize = size;
      MediaPanels.layOut();
    });
    viewObserver.observe($('mapwrap'));
  }
  function flightStartUtc() {  // the UTC time of flight time 0, from the first path point that has both
    const point = (D.path || []).find(p => p.utc);
    return point ? MediaFiles.utcSeconds(point.utc) - point.time_s : NaN;
  }
  async function reload() {
    const [response] = await Promise.all([
      fetch(`/api/flights/${flightId}/media`),
      MediaOffline.loadKept().catch(() => {}),
    ]);
    if (!response.ok) return;
    MediaFiles.load((await response.json()).media || [], flightStartUtc());
    isLoaded = true;
    renderVideos();
    MediaMarkers.render();
    MediaPhotos.reset();
    MediaPhotos.update(shownTime);
    MediaMarkers.closePopup3d();
  }
  document.addEventListener('mediachanged', () => {
    if (flightId != null) reload().catch(() => {});
  });

  function renderVideos() {
    MediaMenu.render();
    MediaPanels.render();
    MediaLane.render();
  }
  function choose(ids) {  // the videos to show
    MediaFiles.setChosenVideos(ids);
    renderVideos();
  }

  // ---- The replay
  function at(time = shownTime) {
    if (time == null) return;
    shownTime = time;
    MediaPanels.sync(time);
    MediaPhotos.update(time);
  }
  function goTo(time) {
    TimeSlider.bringIntoView(time);
    show(nearestIndex(time), time);
    if (playing) playing.t = time;
  }

  // ---- Changing a file
  async function putSync(file, body) {  // PUT /api/attachments/<id>/sync: {offset_s}, {reset: true} or {origin}
    const response = await fetch(`/api/attachments/${file.id}/sync`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(answer.error || `HTTP ${response.status}`);
  }
  async function changed() {
    await reload();
    document.dispatchEvent(new Event('attachmentsuploaded'));  // the Files tab's tooltips
  }
  async function setOrigin(file, origin) {  // filmed or taken 'onboard' or from the 'ground'
    try {
      await putSync(file, {origin});
    } catch (error) {
      alert(error.message);
      return;
    }
    await changed();
  }

  return {
    // for flight-*.js, two-screens.js and attachments.js
    setup, at,
    link: MediaFiles.copyChoices,
    layout: () => { if (isLoaded) MediaPanels.render(); },
    map2d: () => { if (isLoaded) MediaMarkers.render(); },
    scene3d: () => { if (isLoaded) MediaMarkers.render3d(); },
    openSync: id => MediaSyncDialog.open(MediaFiles.find(id)),
    canSync: id => !!MediaFiles.find(id)?.can_sync,
    // for the media-*.js scripts
    get time() { return shownTime; },
    goTo, choose, putSync, changed, setOrigin,
  };
})();
