// Links to stored files, and the media viewer: a link with data-media (see mediaAttrs) opens its photo, video or sound
// in an overlay on the page; the arrows (or ← →) step through the other media links in the same [data-media-group]
// (else the same parent).
// From theme-base.js: esc().
(() => {
  const KINDS = {
    image: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
    video: ['mp4', 'm4v', 'mov', 'webm'],
    audio: ['mp3', 'm4a', 'wav', 'ogg', 'opus'],
  };
  const DOWNLOAD_ICON = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">'
    + '<path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" stroke-width="1.6" '
    + 'stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // 'image', 'video' or 'audio' by the file's extension; '' for other files
  window.mediaKind = name => {
    const extension = String(name || '').split('.').pop().toLowerCase();
    return Object.keys(KINDS).find(kind => KINDS[kind].includes(extension)) || '';
  };

  // The attributes of a link that opens in the viewer. download: its Download link; open and openLabel: a link to the
  // page the file belongs to.
  window.mediaAttrs = function ({filename, download = '', open = '', openLabel = ''}) {
    const downloadAttr = download ? ` data-download="${esc(download)}"` : '';
    const openAttrs = open ? ` data-open="${esc(open)}" data-open-label="${esc(openLabel)}"` : '';
    return `data-media="${mediaKind(filename)}" data-name="${esc(filename)}"${downloadAttr}${openAttrs}`;
  };

  // A stored file: its name (HTML) opens it in the browser when it can be viewed there (else downloads it), with a
  // small download button beside a viewable one. `attrs` adds attributes such as a class or title to the name.
  // Photos, videos and sound (by `filename`) open in the media viewer on the page instead of a new tab.
  window.fileLink = function ({name, view, download, viewable, attrs = '', filename = ''}) {
    if (!viewable) return `<a ${attrs} href="${esc(download)}" title="Download">${name}</a>`;
    const target = mediaKind(filename)
      ? `${mediaAttrs({filename, download})} title="Open ${esc(filename)}"`
      : 'target="_blank" rel="noopener" title="View in a new tab"';
    return `<a ${attrs} href="${esc(view)}" ${target}>${name}</a>`
      + `<a class="file-dl" href="${esc(download)}" title="Download" aria-label="Download">${DOWNLOAD_ICON}</a>`;
  };

  // ---- The viewer

  const SWIPE_PX = 50;
  const SWIPE_CLOSE_PX = 90;
  const VIDEO_CONTROLS_PX = 64;
  const VIEWER = `<div class="mv-bar"><span class="mv-title"></span><span class="mv-count"></span><span
        class="mv-links"></span>
      <button type="button" class="mv-close" aria-label="Close">Close</button></div>
      <div class="mv-stage"></div>
      <button type="button" class="mv-nav mv-prev" aria-label="Previous">‹</button><button type="button"
        class="mv-nav mv-next" aria-label="Next">›</button>`;
  let dialog = null;
  let links = [];
  let index = 0;

  const part = name => dialog.querySelector('.mv-' + name);

  function createDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'media-viewer';
    dialog.setAttribute('aria-label', 'Media viewer');
    dialog.innerHTML = VIEWER;
    document.body.appendChild(dialog);
    part('close').onclick = () => dialog.close();
    part('prev').onclick = () => show(index - 1);
    part('next').onclick = () => show(index + 1);
    dialog.addEventListener('click', event => {
      if (event.target === dialog || event.target.classList.contains('mv-stage')) dialog.close();
    });
    dialog.addEventListener('keydown', event => {
      const step = {ArrowLeft: -1, ArrowRight: 1}[event.key];
      if (!step) return;
      event.preventDefault();
      show(index + step);
    });
    dialog.addEventListener('close', () => part('stage').replaceChildren());  // stops a video
    listenToSwipes(part('stage'));
  }

  // Touch: swipe left or right for the next or previous item, down to close. Not on a video's own controls (its
  // bottom strip), and not while pinching.
  function listenToSwipes(stage) {
    let start = null;  // where the finger came down

    function isOnControls(event) {
      const media = event.target.closest('video, audio');
      return media && event.touches[0].clientY > media.getBoundingClientRect().bottom - VIDEO_CONTROLS_PX;
    }

    stage.addEventListener('touchstart', event => {
      const isSwipe = event.touches.length === 1 && !isOnControls(event);
      start = isSwipe ? {x: event.touches[0].clientX, y: event.touches[0].clientY} : null;
    }, {passive: true});

    stage.addEventListener('touchend', event => {
      const from = start;
      start = null;
      if (!from || event.touches.length) return;
      const right = event.changedTouches[0].clientX - from.x;
      const down = event.changedTouches[0].clientY - from.y;
      const isSideways = Math.abs(right) > SWIPE_PX && Math.abs(right) > 1.5 * Math.abs(down);
      if (isSideways) show(index + (right < 0 ? 1 : -1));
      else if (down > SWIPE_CLOSE_PX && down > 1.5 * Math.abs(right)) dialog.close();
    }, {passive: true});
  }

  function mediaHtml(kind, src, name) {
    if (kind === 'image') return `<img src="${esc(src)}" alt="${esc(name)}">`;
    if (kind === 'video') return `<video src="${esc(src)}" controls autoplay playsinline></video>`;
    return `<audio src="${esc(src)}" controls autoplay></audio>`;
  }

  function linksHtml({open, openLabel, download}) {
    const openText = openLabel ? 'Open ' + openLabel : 'Open';
    return (open ? `<a href="${esc(open)}">${esc(openText)}</a>` : '')
      + (download ? `<a href="${esc(download)}">Download</a>` : '');
  }

  function show(newIndex) {
    if (newIndex < 0 || newIndex >= links.length) return;
    index = newIndex;
    const link = links[index];
    const name = link.dataset.name || link.textContent.trim();
    const hasOwnTitle = link.title && link.title !== 'Open ' + name;
    part('stage').innerHTML = mediaHtml(link.dataset.media, link.getAttribute('href'), name);
    part('title').textContent = name;
    part('title').title = hasOwnTitle ? link.title : name;
    part('count').textContent = links.length > 1 ? `${index + 1} / ${links.length}` : '';
    part('links').innerHTML = linksHtml(link.dataset);
    part('prev').hidden = index === 0;
    part('next').hidden = index === links.length - 1;
  }

  // The media links beside this one, each file once
  function groupOf(link) {
    const group = link.closest('[data-media-group]') || link.parentElement;
    const byHref = new Map();
    for (const other of group.querySelectorAll('a[data-media]')) {
      const href = other.getAttribute('href');
      if (!byHref.has(href)) byHref.set(href, other);
    }
    const found = [...byHref.values()];
    return found.includes(link) ? found : [link];
  }

  window.openMedia = function (link) {
    if (!dialog) createDialog();
    links = groupOf(link);
    if (!dialog.open) dialog.showModal();
    show(links.indexOf(link));
    part('close').focus();
  };

  document.addEventListener('click', event => {
    const link = event.target.closest && event.target.closest('a[data-media]');
    const hasModifier = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    if (!link || event.button !== 0 || hasModifier) return;
    event.preventDefault();
    openMedia(link);
  });
})();
