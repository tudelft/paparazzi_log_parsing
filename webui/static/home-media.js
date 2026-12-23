// 8 tiles a page, the page in the URL (?media=2) so Back returns to it
const MEDIA_PAGE = 8;
let mediaPage = Math.max(0, (+new URLSearchParams(location.search).get('media') || 1) - 1);
function paintMedia() {
  $('mediaCard').hidden = !data.media.length;
  const pages = Math.ceil(data.media.length / MEDIA_PAGE);
  mediaPage = Math.min(mediaPage, Math.max(0, pages - 1));
  $('mediaPager').hidden = pages < 2;
  $('mediaPage').textContent = `${mediaPage + 1}/${pages}`;
  $('mediaPrev').disabled = !mediaPage;
  $('mediaNext').disabled = mediaPage >= pages - 1;
  const play = '<span class="play"><svg width="14" height="14" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg></span>';
  $('media').innerHTML = data.media.slice(mediaPage * MEDIA_PAGE, (mediaPage + 1) * MEDIA_PAGE).map(m => {
    const when = Times.date(m.flown || m.uploaded_at || '');  // the flight's date, else the upload's
    const day = when ? `${+when.slice(8, 10)} ${MONTHS[+when.slice(5, 7) - 1]}${when.slice(0, 4) !== Times.today().slice(0, 4) ? ' ' + when.slice(0, 4) : ''}` : '';
    const cap = [m.description || m.filename, day].filter(Boolean).join(' · ');
    const thumb = data.thumbnails ? `<img src="/api/attachments/${m.id}/thumb" alt="" loading="lazy" onerror="this.remove()">` : '';
    return `<a href="/api/attachments/${m.id}/view" ${mediaAttrs({filename: m.filename, download: `/api/attachments/${m.id}/download`, open: m.url, openLabel: m.label})} title="${esc(m.filename + ' · ' + m.label)}"><span class="plain" aria-hidden="true">${m.kind === 'video' ? '' : '🖼'}</span>${thumb}
      ${m.kind === 'video' ? play : ''}<span class="cap">${esc(cap)}</span></a>`;
  }).join('');
}

function turnMedia(step) {
  mediaPage += step;
  const p = new URLSearchParams(location.search);
  if (mediaPage) p.set('media', mediaPage + 1); else p.delete('media');
  history.replaceState(history.state, '', location.pathname + (p.size ? '?' + p : ''));
  paintMedia();
}
$('mediaPrev').onclick = () => turnMedia(-1);
$('mediaNext').onclick = () => turnMedia(1);
