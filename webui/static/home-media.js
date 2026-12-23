// The Latest media card of the Home page: videos and photos in pages, the page in the URL (?media=2) so Back returns
// to it. A click opens the media viewer.
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From the theme: esc, mediaAttrs, Times.
window.HomeMedia = (() => {
  const state = HomeState;
  const {shortDay} = HomeFormat;

  const PAGE_SIZE = 8;
  const PLAY = `<span class="play"><svg width="14" height="14" viewBox="0 0 24 24" fill="#fff" aria-hidden="true">
    <path d="M7 4l13 8-13 8z"/></svg></span>`;

  const pageInUrl = Math.floor(Number(new URLSearchParams(location.search).get('media'))) || 1;
  let page = Math.max(0, pageInUrl - 1);  // from 0

  function tileHtml({id, kind, filename, description, flown, uploaded_at: uploaded, url, label}) {
    const isVideo = kind === 'video';
    const file = `/api/attachments/${id}`;
    const caption = [description || filename, shortDay(flown || uploaded)].filter(Boolean).join(' · ');
    const viewer = mediaAttrs({filename, download: `${file}/download`, open: url, openLabel: label});
    const thumbnail = state.data.thumbnails
      ? `<img src="${file}/thumb" alt="" loading="lazy" onerror="this.remove()">`
      : '';
    return `<a href="${file}/view" ${viewer} title="${esc(filename + ' · ' + label)}">
      <span class="plain" aria-hidden="true">${isVideo ? '' : '🖼'}</span>${thumbnail}
      ${isVideo ? PLAY : ''}<span class="cap">${esc(caption)}</span></a>`;
  }

  function paintPager(pages) {
    $('mediaPager').hidden = pages < 2;
    $('mediaPage').textContent = `${page + 1}/${pages}`;
    $('mediaPrev').disabled = !page;
    $('mediaNext').disabled = page >= pages - 1;
  }

  function paint() {
    const {media} = state.data;
    const pages = Math.ceil(media.length / PAGE_SIZE);
    page = Math.min(page, Math.max(0, pages - 1));
    $('mediaCard').hidden = !media.length;
    paintPager(pages);
    $('media').innerHTML = media.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(tileHtml).join('');
  }

  function turn(step) {
    page += step;
    state.saveInUrl('media', page ? page + 1 : '');
    paint();
  }

  $('mediaPrev').onclick = () => turn(-1);
  $('mediaNext').onclick = () => turn(1);

  return {paint};
})();
