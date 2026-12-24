// The media lane under the time slider: a band per chosen video and a thumbnail per photo, each at its time. A click
// goes there. From flight-*.js: D, sliderAt() (the place of a flight time on the slider, in %),
// sliderSpan(), isOnSlider().
window.MediaLane = (() => {
  const MAX_ROWS = 2, ROW_PX = 4;  // overlapping videos go on a row below
  const THUMB_GAP_PX = 40;         // photos closer together than this fold into the first one (+n)
  const {flightTime, endTime, flightTimeText} = MediaFiles;

  function render() {
    if (!D.path.length) return;
    renderBands();
    renderPhotos();
  }

  // The slider shows another part of the flight. Photos only move, so their images are not made again.
  function place() {
    renderBands();
    placePhotos();
  }

  // ---- Videos
  function renderBands() {
    const lane = $('mediaLane');
    const files = MediaFiles.chosenVideos().filter(MediaFiles.isDuringFlight)
      .sort((a, b) => flightTime(a) - flightTime(b));
    const rows = rowsOf(files);
    const [from, to] = sliderSpan();
    const isShown = file => flightTime(file) < to && endTime(file) > from;
    lane.innerHTML = files.map((file, i) => isShown(file) ? bandHtml(file, rows[i]) : '').join('');
    lane.hidden = !files.length;
    lane.parentElement.classList.toggle('lane', !lane.hidden);
    lane.onclick = event => {
      const band = event.target.closest('button');
      if (band) MediaSync.goTo(+band.dataset.t);
    };
  }
  function rowsOf(files) {  // the row of each file: the first one that is free at its start
    const rowEnds = [];
    return files.map(file => {
      let row = rowEnds.findIndex(end => end < flightTime(file));
      if (row < 0) row = Math.min(rowEnds.length, MAX_ROWS - 1);
      rowEnds[row] = endTime(file);
      return row;
    });
  }
  function bandHtml(file, row) {
    const start = flightTime(file), end = endTime(file);
    const [from, to] = sliderSpan();
    const shownStart = Math.max(start, from), shownEnd = Math.min(end, to);
    const left = sliderAt(shownStart), width = Math.max(.5, sliderAt(shownEnd) - left);
    const place = `left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;top:${row * ROW_PX}px`;
    return `<button type="button" class="ms-band" data-t="${shownStart}" tabindex="-1"
      style="${place};--c:${MediaFiles.colorOf(file)}"
      title="${esc(file.filename)}: ${esc(flightTimeText(start))} – ${esc(flightTimeText(end))}"></button>`;
  }

  // ---- Photos
  function photoStrip() {
    if ($('photoStrip')) return $('photoStrip');
    const strip = document.createElement('span');
    strip.className = 'photo-strip';
    strip.id = 'photoStrip';
    $('mediaLane').after(strip);
    strip.onclick = event => {
      const thumb = event.target.closest('button');
      if (thumb) MediaPhotos.goTo(+thumb.dataset.t);
    };
    new ResizeObserver(() => foldPhotos()).observe(strip);
    return strip;
  }
  function renderPhotos() {
    const strip = photoStrip();
    const isInside = time => time >= D.path[0].time_s - 1 && time <= D.path.at(-1).time_s + 1;
    const files = MediaFiles.photosOn() ? MediaFiles.photos().filter(file => isInside(flightTime(file))) : [];
    strip.innerHTML = files.map(thumbHtml).join('');
    strip.hidden = !files.length;
    strip.parentElement.classList.toggle('strip', !strip.hidden);
    placePhotos();
    markPhoto();
  }
  function placePhotos() {
    for (const thumb of $('photoStrip')?.querySelectorAll('.ph') || []) {
      const time = +thumb.dataset.t;
      thumb.style.left = sliderAt(time).toFixed(2) + '%';
      thumb.classList.toggle('off', !isOnSlider(time));
    }
    foldPhotos();
  }
  function thumbHtml(file) {
    const time = flightTime(file), origin = MediaFiles.isOnboard(file) ? 'onboard' : 'ground';
    const tooltip = `${flightTimeText(time)} · ${file.filename} (${origin})`;
    return `<button type="button" class="ph ${file.origin}" data-id="${file.id}" data-t="${time}" tabindex="-1"
      title="${esc(tooltip)}"
      ><img src="${MediaFiles.thumbUrl(file)}" alt="" loading="lazy" onerror="this.remove()"
      ><span class="ph-n" hidden></span></button>`;
  }
  function foldPhotos() {
    const strip = $('photoStrip');
    if (!strip || strip.hidden) return;
    let first = null, firstX = -Infinity, folded = 0;  // of the group being filled
    const finishGroup = () => {
      if (!first) return;
      const count = first.querySelector('.ph-n');
      count.hidden = !folded;
      count.textContent = `+${folded}`;
    };
    for (const thumb of strip.querySelectorAll('.ph:not(.off)')) {
      const x = parseFloat(thumb.style.left) / 100 * strip.clientWidth;
      thumb.hidden = x - firstX < THUMB_GAP_PX;
      if (thumb.hidden) {
        folded++;
        continue;
      }
      finishGroup();
      first = thumb;
      firstX = x;
      folded = 0;
    }
    finishGroup();
  }
  function markPhoto() {  // the photo shown in the photo window
    const shownId = MediaPhotos.shown()?.id;
    for (const thumb of $('photoStrip')?.querySelectorAll('.ph') || []) {
      thumb.classList.toggle('on', +thumb.dataset.id === shownId);
    }
  }

  return {markPhoto, place, render};
})();
