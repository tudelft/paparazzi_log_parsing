// The photo window, bottom left over the view: the photo the replay has reached, for HOLD_S or until the next one;
// ‹ › step through the photos. From theme.js: mediaAttrs() (the page's photo and video viewer).
window.MediaPhotos = (() => {
  const HOLD_S = 10;
  const COLOR = {onboard: '#1f6feb', ground: '#1a7f37'};
  const {flightTime} = MediaFiles;

  let shownPhoto = null;  // the photo of the shown time, also when its window was closed
  let closedId = null;    // the photo whose window the user closed; the next photo shows again
  let photoWindow = null;

  const WINDOW_HTML = `
    <div class="mp-head">
      <span class="mp-name"></span><span class="mp-time mute"></span><span class="mp-count mute"></span>
      <button type="button" class="mp-btn" data-step="-1" aria-label="Previous photo"
        title="Previous photo">‹</button>
      <button type="button" class="mp-btn" data-step="1" aria-label="Next photo" title="Next photo">›</button>
      <a class="mp-btn mp-open" aria-label="Open the photo" title="Open the photo">↗</a>
      <button type="button" class="mp-btn mp-close" aria-label="Hide this photo"
        title="Hide (the next photo shows again)">×</button>
    </div>
    <div class="mp-body"><img alt="" decoding="async"></div>`;

  function photoAt(time) {
    if (time == null || !MediaFiles.photosOn()) return null;
    const last = MediaFiles.photos().findLast(file => flightTime(file) <= time + .05);
    return last && time - flightTime(last) <= HOLD_S ? last : null;
  }

  function getWindow() {
    if (photoWindow) return photoWindow;
    const box = document.createElement('div');
    box.className = 'media-pip photo-pip';
    box.hidden = true;
    box.innerHTML = WINDOW_HTML;
    $('mapwrap').append(box);
    box.querySelector('.mp-close').onclick = () => {
      closedId = shownPhoto?.id ?? null;
      box.hidden = true;
    };
    for (const button of box.querySelectorAll('[data-step]')) button.onclick = () => step(+button.dataset.step);
    box.querySelector('.mp-body').onclick = () => {
      if (shownPhoto) box.querySelector('.mp-open').click();
    };
    photoWindow = box;
    return box;
  }
  function step(direction) {  // -1: to the previous photo, 1: to the next
    const photos = MediaFiles.photos();
    let from = photos.indexOf(shownPhoto);
    if (!shownPhoto) {  // between two photos
      const next = photos.findIndex(file => flightTime(file) > (MediaSync.time ?? 0));
      from = direction > 0 ? next - 1 : next;
    }
    const photo = photos[Math.max(0, Math.min(photos.length - 1, from + direction))];
    if (photo) goTo(flightTime(photo));
  }
  function goTo(time) {
    closedId = null;
    MediaSync.goTo(time);
  }

  function update(time) {
    const photo = photoAt(time);
    if (!photo) closedId = null;
    const isHidden = !photo || photo.id === closedId;
    if (photo === shownPhoto && (!photoWindow || photoWindow.hidden === isHidden)) return;
    shownPhoto = photo;
    MediaLane.markPhoto();
    if (!photo && !photoWindow) return;
    getWindow().hidden = isHidden;
    if (photo) fillWindow(photo);
  }
  function fillWindow(photo) {
    const box = getWindow(), photos = MediaFiles.photos();
    box.style.setProperty('--c', MediaFiles.isOnboard(photo) ? COLOR.onboard : COLOR.ground);
    const name = box.querySelector('.mp-name');
    name.textContent = `📷 ${photo.filename}`;
    name.title = `${photo.filename}\n${MediaFiles.describe(photo)}`;
    box.querySelector('.mp-time').textContent = MediaFiles.flightTimeText(flightTime(photo));
    box.querySelector('.mp-count').textContent = `${photos.indexOf(photo) + 1} / ${photos.length}`;
    const open = box.querySelector('.mp-open');
    open.href = MediaFiles.viewUrl(photo);
    setViewerAttributes(open, photo);
    showPicture(box.querySelector('img'), photo);
  }
  function setViewerAttributes(link, photo) {  // the attributes the page's media viewer looks for
    const template = document.createElement('div');
    template.innerHTML = `<a ${mediaAttrs({filename: photo.filename, download: MediaFiles.downloadUrl(photo)})}></a>`;
    for (const {name, value} of template.firstChild.attributes) link.setAttribute(name, value);
  }
  function showPicture(img, photo) {  // the thumbnail at once; the full photo replaces it once loaded
    img.src = MediaFiles.thumbUrl(photo);
    const full = new Image();
    full.onload = () => { if (shownPhoto === photo) img.src = full.src; };
    full.src = MediaFiles.viewUrl(photo);
  }

  function reset() { shownPhoto = null; }  // the files were loaded again

  return {COLOR, shown: () => shownPhoto, goTo, update, reset};
})();
