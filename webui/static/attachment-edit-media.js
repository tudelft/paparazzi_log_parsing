// "Media sync" in the Edit file dialog (attachment-edit.js), for a video or photo once read (the flight page reads
// them): onboard / ground, the projection of a video, where a ground photo was taken, and Sync… on the flight page.
// From the flight page, when there: D (the flight), MediaSync, selectTab, L (Leaflet).
window.AttachmentEditMedia = (() => {
  const {byId} = AttachmentBase;
  const POINT_STYLE = {radius: 6, color: '#1a7f37'};
  const DEFAULT_CENTER = [52, 4.4];
  let place = null;       // the picked point {lat, lon}, both null after Clear; null when unchanged
  let placeLayer = null;

  function noteText(file) {
    const {camera, position_source: positionSource} = file.media;
    return [
      AttachmentInfo.mediaText(file),
      camera && `Camera: ${camera}`,
      positionSource === 'exif' && "Position from the photo's GPS",
    ].filter(Boolean).join(' · ');
  }

  function show(file) {
    const media = file.media;
    byId('afInsv').hidden = !AttachmentInfo.isInsv(file);
    byId('afInsv').textContent = AttachmentInfo.INSV_HINT;
    byId('afMedia').hidden = !media;
    place = null;
    if (!media) return;
    byId('afOrigin').value = media.origin || 'ground';
    byId('afProjectionBox').hidden = media.kind === 'photo';
    byId('afProjection').value = media.projection || 'auto';
    byId('afMediaNote').textContent = noteText(file);
    showPlaceBox(file);
    showSyncButton(file);
  }

  function showSyncButton(file) {
    byId('afSync').hidden = !window.MediaSync?.canSync(file.id);
    byId('afSync').onclick = () => {
      byId('afEdit').close();
      if (window.selectTab) {
        location.hash = 'path';
        window.selectTab('path');
      }
      window.MediaSync.openSync(file.id);
    };
  }

  // ---- Where a photo was taken

  function showPlaceBox(file) {
    const box = byId('afPlaceBox');
    const {kind, position_source: positionSource} = file.media;
    const canPlace = kind === 'photo' && positionSource !== 'exif' && !!window.L;
    const update = () => { box.hidden = !canPlace || byId('afOrigin').value !== 'ground'; };
    update();
    byId('afOrigin').onchange = update;
    box.open = false;
    box.ontoggle = () => {
      if (box.open) showMap(file.media);
    };
    byId('afPlaceClear').onclick = () => {
      place = {lat: null, lon: null};
      placeLayer?.clearLayers();
    };
  }

  // The photo's own point, else the first one of the flight; null without either
  function knownPoint(media) {
    if (media.lat != null) return [media.lat, media.lon];
    const path = (typeof D !== 'undefined' && D?.path) || [];
    const first = path.find(point => point.position?.lat != null)?.position;
    return first ? [first.lat, first.lon] : null;
  }
  function showMap(media) {
    if (byId('afMedia').hidden || byId('afPlaceBox').hidden) return;
    const box = byId('afPlaceMap');
    const point = knownPoint(media);
    box._map?.remove();
    const map = L.map(box, {zoomControl: false}).setView(point || DEFAULT_CENTER, point ? 16 : 6);
    box._map = map;
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19, attribution: '© OpenStreetMap'}).addTo(map);
    placeLayer = L.layerGroup().addTo(map);
    if (media.lat != null) L.circleMarker([media.lat, media.lon], POINT_STYLE).addTo(placeLayer);
    map.on('click', event => {
      place = {lat: +event.latlng.lat.toFixed(7), lon: +event.latlng.lng.toFixed(7)};
      placeLayer.clearLayers();
      L.circleMarker(event.latlng, POINT_STYLE).addTo(placeLayer);
    });
  }

  // What the user changed, for PUT /api/attachments/<id>/sync
  function changes(file) {
    const media = file.media;
    if (!media) return {};
    const changed = {};
    const origin = byId('afOrigin').value, projection = byId('afProjection').value;
    if (origin !== media.origin) changed.origin = origin;
    if (media.kind !== 'photo' && projection !== (media.projection || 'auto')) changed.projection = projection;
    // A photo taken onboard is shown on the flight's path; a point stored before stays, for when it is ground again
    return origin === 'ground' ? {...changed, ...place} : changed;
  }

  return {changes, show};
})();
