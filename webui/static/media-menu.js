// The menus of the flight page's videos: Video ▾ (which videos and photos to show, and how) and ⋯ of one video.
// From flight-*.js: rel() (flight time as text).
window.MediaMenu = (() => {
  const {flightTime, isDuringFlight, isPlayable} = MediaFiles;
  const option = (value, text) => `<option value="${value}">${text}</option>`;

  // ---- Video ▾
  function render() {
    const box = $('mediaBox'), videos = MediaFiles.videos(), photoCount = MediaFiles.allPhotos().length;
    box.hidden = $('videoWrap').hidden = !videos.length && !photoCount;
    if (box.hidden) return;
    const playable = videos.filter(isPlayable), chosen = MediaFiles.chosenVideos();
    box.innerHTML = [
      videos.length ? headHtml(playable, chosen) : '',
      ...videos.map(file => isPlayable(file) ? videoHtml(file, chosen.includes(file)) : archiveHtml(file)),
      playable.length ? viewHtml() : '',
      photoCount ? photosHtml(photoCount) : '',
    ].join('');
    setUpVideos(box, playable);
    setUpView(chosen);
    setUpPhotos();
  }

  function headHtml(playable, chosen) {
    const allOrNone = `<span class="ms-all">
      <button type="button" data-all="1" ${chosen.length === playable.length ? 'disabled' : ''}>All</button>
      <button type="button" data-all="0" ${chosen.length ? '' : 'disabled'}>None</button></span>`;
    return `<div class="ms-head"><b>Video</b>${playable.length > 1 ? allOrNone : ''}</div>`;
  }
  function videoHtml(file, isChosen) {
    const start = flightTime(file), isDuring = isDuringFlight(file);
    const details = [MediaFiles.originText(file), MediaFiles.is360(file) && '360°',
      start == null ? 'no time' : rel(start), MediaFiles.lengthText(file.duration_s)].filter(Boolean).join(' · ');
    const tooltip = [file.filename, MediaFiles.describe(file), start != null && !isDuring && 'Not during this flight']
      .filter(Boolean).map(esc).join('&#10;');
    return `<label class="ms-row${isDuring ? '' : ' ms-off'}" title="${tooltip}">
      <input type="checkbox" data-video="${file.id}" ${isChosen ? 'checked' : ''}>
      <i class="ms-sw" style="--c:${MediaFiles.colorOf(file)}"></i>
      <span class="ms-name">${esc(file.filename)}</span><span class="ms-meta">${esc(details)}</span>
      ${syncButtonHtml(file)}</label>`;
  }
  function syncButtonHtml(file) {  // only for a video whose time is missing or probably wrong
    if (!file.can_sync) return '';
    const mark = Modules.first('media.sync_mark', file);  // {text, why}: a module knows that its time is probably off
    if (mark) {
      return `<button type="button" class="ms-fix" data-sync="${file.id}"
        title="${esc(mark.why)}">${esc(mark.text)}</button>`;
    }
    if (isDuringFlight(file)) return '';
    let why = 'Not during this flight';
    if (flightTime(file) == null) why = 'No time in this file';
    else if (file.suggest_offset_s) {
      why = `The file's time looks ${Math.abs(file.suggest_offset_s) / 3600} h off (camera on local time?)`;
    }
    return `<button type="button" class="ms-fix" data-sync="${file.id}" title="${why}: set its time">Sync…</button>`;
  }
  const archiveHtml = file => `<span class="mute ms-hint" title="${esc(file.filename)}">${esc(file.filename)}:
    360° archive; export an equirectangular MP4 from Insta360 Studio to sync it</span>`;
  function viewHtml() {
    const layoutHelp = 'Picture in picture: the video floats over the map or 3D view (drag its title to move it, its '
      + 'corner to resize it); side by side: next to it. A window shows while its video runs, two at most';
    const lookHelp = '360° video. With the aircraft: looking along the heading. Fixed north: turns against the logged '
      + 'attitude (FlowState off, camera level and facing forward). Free: drag to look (ground cameras)';
    const looks = Object.entries(MediaFiles.LOOKS).map(([look, text]) => option(look, `Look: ${text}`));
    return `<span class="pair">
      <select id="mediaLayout" aria-label="Video layout" title="${layoutHelp}">
        ${option('pip', 'Layout: picture in picture')}${option('side', 'Layout: side by side')}</select>
      <select id="mediaLook" aria-label="360° look" title="${lookHelp}">${looks.join('')}</select></span>
      <div class="ms-offline" id="msOffline" hidden></div>`;
  }
  const photosHtml = count => `<label title="A window with the photo when the replay reaches it, thumbnails under the
    time slider, and camera markers on the map and in 3D"><input type="checkbox" id="mediaPhotos"
    ${MediaFiles.photosOn() ? 'checked' : ''}> Photos (${count})</label>`;

  function setUpVideos(box, playable) {
    for (const checkbox of box.querySelectorAll('[data-video]')) checkbox.onchange = () => {
      const id = +checkbox.dataset.video;
      const others = MediaFiles.chosenVideos().map(file => file.id).filter(other => other !== id);
      MediaSync.choose(checkbox.checked ? [...others, id] : others);
    };
    for (const button of box.querySelectorAll('[data-all]')) button.onclick = () => {
      MediaSync.choose(button.dataset.all === '1' ? playable.map(file => file.id) : []);
    };
    for (const button of box.querySelectorAll('[data-sync]')) button.onclick = event => {
      event.preventDefault();  // the button is in the label of the checkbox
      MediaSyncDialog.open(MediaFiles.find(+button.dataset.sync));
    };
  }
  function setUpView(chosen) {
    const layout = $('mediaLayout'), look = $('mediaLook');
    if (!layout) return;
    layout.value = MediaFiles.sideBySide() ? 'side' : 'pip';
    layout.onchange = () => {
      MediaFiles.setChoice('vlayout', layout.value === 'side' ? 'side' : null);
      MediaPanels.layOut();
    };
    const first360 = chosen.find(MediaFiles.is360);
    look.hidden = !first360;
    if (first360) look.value = MediaFiles.lookOf(first360);
    look.onchange = () => {
      MediaFiles.setChoice('look', look.value);
      MediaPanels.setLook(look.value);
    };
  }
  function setUpPhotos() {
    const checkbox = $('mediaPhotos');
    if (!checkbox) return;
    checkbox.onchange = () => {
      MediaFiles.setChoice('photos', checkbox.checked ? null : '0');
      MediaMarkers.render();
      MediaLane.render();
      MediaPhotos.update(MediaSync.time);
    };
  }

  // ---- ⋯ of a video window
  function openMore(file, button) {
    const menu = $('mediaMenu'), page = button.ownerDocument;  // the second window has its own
    menu.innerHTML = moreHtml(file);
    MediaPicture.setUpSliders(menu, file, () => MediaPanels.showPicture(file));
    if (menu.ownerDocument !== page) page.body.append(menu);
    if (page !== document) page.addEventListener('click', closeMore);  // added once: the same function
    menu.hidden = false;
    placeMore(menu, button);
    menu.onclick = event => {
      const item = event.target.closest('[data-act]');
      if (!item) return;
      menu.hidden = true;
      runAction(file, item.dataset.act);
    };
  }
  function placeMore(menu, button) {  // left of the video, so the sliders show their effect; no room: under the button
    const buttonRect = button.getBoundingClientRect(), panelRect = button.closest('.media-pip').getBoundingClientRect();
    const beside = panelRect.left - menu.offsetWidth - 4;
    const hasRoom = beside >= 8;
    const left = hasRoom ? beside : Math.max(8, buttonRect.right - 220);
    const top = hasRoom ? panelRect.top : buttonRect.bottom + 4;
    menu.style.left = `${left + scrollX}px`;
    menu.style.top = `${top + scrollY}px`;
  }
  function moreHtml(file) {
    const originButton = (origin, text) => `<button type="button"
      class="ext-item${file.origin === origin ? ' on' : ''}" data-act="${origin}">${text}</button>`;
    const sync = `<button type="button" class="ext-item" data-act="sync">Sync…</button>
      <div class="ms-origin mute">Filmed ${originButton('onboard', 'Onboard')}
        ${originButton('ground', 'Ground')}</div>`;
    return `${file.can_sync ? sync : ''}${MediaOffline.isAvailable() ? offlineHtml(file) : ''}
      <a class="ext-item" href="${MediaFiles.viewUrl(file)}" target="_blank" rel="noopener">Open in a new tab</a>
      <a class="ext-item" href="${MediaFiles.downloadUrl(file)}">Download</a>
      ${MediaPicture.slidersHtml(file)}`;
  }
  function offlineHtml(file) {
    if (MediaOffline.isKept(file)) {
      return `<button type="button" class="ext-item" data-act="unkeep"
        title="Remove the copy kept in this browser">Remove offline copy</button>`;
    }
    if (MediaOffline.isDownloading(file)) {
      return '<button type="button" class="ext-item" data-act="unkeep">Stop keeping offline</button>';
    }
    const size = file.size_bytes ? ` (${fmtBytes(file.size_bytes)})` : '';
    const help = 'Download it into this browser, so the replay plays it without the network (eduVPN, 4G). '
      + 'Kept until removed';
    return `<button type="button" class="ext-item" data-act="keep" title="${help}">Keep offline${size}</button>`;
  }
  function runAction(file, action) {
    if (action === 'sync') MediaSyncDialog.open(file);
    else if (action === 'keep') MediaOffline.keep(file);
    else if (action === 'unkeep') MediaOffline.remove(file);
    else MediaSync.setOrigin(file, action);
  }
  function closeMore(event) {
    const menu = $('mediaMenu');
    if (menu && !event.target.closest('#mediaMenu')) menu.hidden = true;
  }
  document.addEventListener('click', closeMore);

  return {render, openMore};
})();
