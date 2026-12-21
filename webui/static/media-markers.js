// Camera markers of the photos on the map and in the 3D view: hovering shows the thumbnail, a click opens a popup and
// goes to the photo's time. An onboard photo is on the path at its time, a ground photo where it was taken.
// From flight-*.js: D, map, view3d, alt(), mapPos(), geographicPosition(), nearestIndex().
window.MediaMarkers = (() => {
  const MAX_PATH_GAP_S = 5;     // an onboard photo further than this from any path point gets no marker
  const ICON_PX = 64;
  const SPRITE_SCALE = .05;     // about 26 px on the screen
  const CLICK_MOVE_PX = 4;      // a press that moves more turns the 3D view
  const {flightTime} = MediaFiles;

  let mapLayer = null;
  let group3d = null;
  const iconTextures = {};      // per origin

  function spotOf(file) {  // {lat, lon, height above the first position [m], pathIndex}; null: no marker
    if (!MediaFiles.isOnboard(file)) {
      return file.lat == null ? null : {lat: file.lat, lon: file.lon, height: null, pathIndex: null};
    }
    const pathIndex = nearestIndex(flightTime(file)), point = D.path[pathIndex];
    if (!point || Math.abs(point.time_s - flightTime(file)) > MAX_PATH_GAP_S) return null;
    const position = mapPos(point);
    if (!geographicPosition(position)) return null;
    return {lat: position.lat, lon: position.lon, height: alt(point), pathIndex};
  }
  function photosWithSpot() {
    if (!MediaFiles.photosOn()) return [];
    return MediaFiles.photos().map(file => ({file, spot: spotOf(file)})).filter(({spot}) => spot);
  }

  // ---- Popup and tooltip, the same on the map and in 3D
  const thumbHtml = (file, css = '') =>
    `<img ${css} src="${MediaFiles.thumbUrl(file)}" alt="" onerror="this.remove()">`;
  const tooltipHtml = file => `${thumbHtml(file, 'class="ms-thumb"')}<br>${esc(file.filename)}`;
  function popupHtml(file) {
    const height = spotOf(file)?.height;
    const clock = file.start_utc ? Times.time(file.start_utc, {seconds: true}) : 'no time';
    const when = `${esc(clock)} · ${esc(MediaFiles.flightTimeText(flightTime(file)))}`;
    const origin = !file.can_sync ? MediaFiles.originText(file)
      : `<select data-origin="${file.id}" aria-label="Taken onboard or from the ground">
        <option value="onboard">Onboard</option><option value="ground">Ground</option></select>`;
    const viewer = mediaAttrs({filename: file.filename, download: MediaFiles.downloadUrl(file)});
    return `<div class="ms-pop">
      ${thumbHtml(file)}
      <b class="ms-name" title="${esc(file.filename)}">${esc(file.filename)}</b>
      <span class="mute">${when}${height == null ? '' : ` · height ${height.toFixed(0)} m`}</span>
      <span>${origin} <a href="${MediaFiles.viewUrl(file)}" ${viewer}>Open</a></span></div>`;
  }
  function setUpPopup(popup, file) {
    const origin = popup.querySelector('[data-origin]');
    if (!origin) return;
    origin.value = file.origin;
    origin.onchange = () => MediaSync.setOrigin(file, origin.value);
  }

  // ---- On the map
  function renderMap() {
    mapLayer?.clearLayers();
    if (!map || !window.L) return;
    if (mapLayer?.owner !== map) {  // the page made a new map
      mapLayer = L.layerGroup().addTo(map);
      mapLayer.owner = map;
    }
    for (const {file, spot} of photosWithSpot()) mapMarker(file, spot).addTo(mapLayer);
  }
  function mapMarker(file, spot) {
    const icon = L.divIcon({className: `ms-cam ${file.origin}`, html: '📷', iconSize: [22, 22]});
    return L.marker([spot.lat, spot.lon], {icon, keyboard: false})
      .bindTooltip(tooltipHtml(file), {direction: 'top', offset: [0, -10]})
      .bindPopup(() => popupHtml(file), {minWidth: 180})
      .on('popupopen', event => setUpPopup(event.popup.getElement(), file))
      .on('click', () => MediaSync.goTo(flightTime(file)));
  }

  // ---- In the 3D view
  function render3d() {
    if (!view3d) return;
    if (group3d) {
      view3d.scene.remove(group3d);
      for (const sprite of group3d.children) sprite.material.dispose();
      group3d = null;
    }
    const photos = photosWithSpot();
    if (photos.length) {
      group3d = new THREE.Group();
      for (const {file, spot} of photos) group3d.add(sprite3d(file, spot));
      view3d.scene.add(group3d);
      setUpPointer3d();
    }
    view3d.render();
  }
  function sprite3d(file, spot) {
    const onPath = spot.pathIndex == null ? null : view3d.main.byIndex.get(spot.pathIndex)?.position;
    const position = onPath || view3d.toLocal(spot.lat, spot.lon, 1.5);
    // the same size on screen at any distance, just above the spot
    const map = iconTexture(file.origin);
    const material = new THREE.SpriteMaterial({map, depthTest: false, sizeAttenuation: false});
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position).add(new THREE.Vector3(0, view3d.aircraftRadius * 1.5, 0));
    sprite.scale.setScalar(SPRITE_SCALE);
    sprite.renderOrder = 10;
    sprite.userData.photo = file;
    return sprite;
  }
  function iconTexture(origin) {  // a camera in a circle; made once and kept
    if (iconTextures[origin]) return iconTextures[origin];
    const canvas = document.createElement('canvas'), middle = ICON_PX / 2;
    canvas.width = canvas.height = ICON_PX;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.strokeStyle = MediaPhotos.COLOR[origin] || MediaPhotos.COLOR.ground;
    context.lineWidth = 6;
    context.beginPath();
    context.arc(middle, middle, middle - 5, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
    context.font = '30px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText('📷', middle, middle + 2);
    iconTextures[origin] = new THREE.CanvasTexture(canvas);
    return iconTextures[origin];
  }
  function photoUnder(event, canvas) {
    if (!group3d || !view3d) return null;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * 2 - 1, y = -(event.clientY - rect.top) / rect.height * 2 + 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x, y), view3d.camera);
    return ray.intersectObjects(group3d.children)[0]?.object.userData.photo || null;
  }
  function setUpPointer3d() {
    const canvas = view3d.renderer.domElement;
    if (canvas.dataset.media) return;  // once per canvas
    canvas.dataset.media = '1';
    let pressed = null;
    canvas.addEventListener('pointermove', event => {
      const file = event.buttons ? null : photoUnder(event, canvas);
      canvas.style.cursor = file ? 'pointer' : '';
      showTooltip3d(file, event);
    });
    canvas.addEventListener('pointerleave', () => showTooltip3d(null));
    canvas.addEventListener('pointerdown', event => { pressed = [event.clientX, event.clientY]; });
    canvas.addEventListener('pointerup', event => {
      if (!pressed || Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > CLICK_MOVE_PX) return;
      const file = photoUnder(event, canvas);
      if (!file) return;
      showTooltip3d(null);
      openPopup3d(file, event);
      MediaSync.goTo(flightTime(file));
    });
  }
  function showTooltip3d(file, event) {
    const tooltip = $('mediaTip');
    tooltip.hidden = !file;
    if (!file) return;
    const view = $('mapwrap').getBoundingClientRect();
    tooltip.innerHTML = tooltipHtml(file);
    tooltip.style.left = `${event.clientX - view.left + 12}px`;
    tooltip.style.top = `${event.clientY - view.top + 12}px`;
  }
  function openPopup3d(file, event) {
    const popup = $('mediaPop'), view = $('mapwrap').getBoundingClientRect();
    popup.innerHTML = `<button type="button" class="ms-x" aria-label="Close">×</button>${popupHtml(file)}`;
    popup.style.left = `${Math.min(event.clientX - view.left, view.width - 220)}px`;
    popup.style.top = `${Math.max(0, event.clientY - view.top - 200)}px`;
    popup.hidden = false;
    popup.querySelector('.ms-x').onclick = closePopup3d;
    setUpPopup(popup, file);
  }
  function closePopup3d() { $('mediaPop').hidden = true; }

  function render() {
    renderMap();
    render3d();
  }

  return {render, render3d, closePopup3d};
})();
