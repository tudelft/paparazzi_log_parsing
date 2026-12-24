// The files of the logbook's opened row, as rows of its facts grid. Media: images and videos as small thumbnails, a
// plain tile when there is no thumbnail. Files: the others as chips with their category; 3 or more of one category as
// one chip "Data · 3 files" to the Files tab filtered to it. Description on hover.
// Modules may show files as a chip of their own: the page hook files.chips(files, flightId) gives
// [{icon, label, href, files}].
// From the theme: Modules, esc, mediaAttrs, mediaKind.
window.AttachmentSummary = (() => {
  const {downloadUrl, isMedia, isVideo, viewUrl} = AttachmentInfo;
  const MAX_THUMBS = 4, MAX_CHIPS = 6;
  const FOLD_FROM = 3;  // files of one category: from here on one chip

  const openUrl = file => file.viewable ? viewUrl(file) : downloadUrl(file);
  const tipHtml = file => esc(file.description ? `${file.filename} · ${file.description}` : file.filename);

  function openAttrs(file) {
    if (!file.viewable) return '';
    if (!mediaKind(file.filename)) return ' target="_blank" rel="noopener"';
    return ' ' + mediaAttrs({filename: file.filename, download: downloadUrl(file)});
  }

  // ---- Media

  function thumbHtml(file) {
    // the 🖼 of an image lies under its thumbnail (seen only without one); ▶ of a video stays on top
    const icon = `<span class="ico" aria-hidden="true">${isVideo(file) ? '▶' : '🖼'}</span>`;
    const picture = `<img src="${AttachmentInfo.thumbUrl(file)}" alt="" loading="lazy" onerror="this.remove()">`;
    return `<a class="thumb" href="${openUrl(file)}"${openAttrs(file)} title="${tipHtml(file)}">` +
      (isVideo(file) ? picture + icon : icon + picture) +
      `<span class="n">${esc(file.filename)}</span></a>`;
  }
  function mediaHtml(media, url, endHtml) {
    if (!media.length) return '';
    const more = media.length - MAX_THUMBS;
    const moreHtml = more > 0 && url ? `<a class="thumb more" href="${esc(url(''))}">+${more}</a>` : '';
    return '<span class="k">Media</span>' +
      `<span class="thumbs">${media.slice(0, MAX_THUMBS).map(thumbHtml).join('')}${moreHtml}${endHtml}</span>`;
  }

  // ---- Other files

  const categoryHtml = name => name ? `<span class="mute">${esc(name)}</span>` : '';

  const moduleChipHtml = ({icon, label, href}) =>
    `<span class="fchip"><span aria-hidden="true">${esc(icon)}</span><a href="${esc(href)}">${esc(label)}</a></span>`;

  const fileChipHtml = file => `<span class="fchip" title="${tipHtml(file)}">${categoryHtml(file.category)}` +
    `<a href="${openUrl(file)}"${openAttrs(file)}>${esc(file.filename)}</a></span>`;

  function foldedChipHtml(name, files, url) {
    const names = files.map(file => file.filename).join('\n');
    return `<span class="fchip" title="${esc(names)}">${categoryHtml(name)}` +
      `<a href="${esc(url(name || '-'))}">${files.length} files</a></span>`;
  }
  function groupChips(group, url) {
    const files = group.files.filter(file => !isMedia(file));
    if (files.length >= FOLD_FROM && url) return [foldedChipHtml(group.name, files, url)];
    return files.map(fileChipHtml);
  }
  function chipsHtml(chips, url, endHtml) {
    if (!chips.length) return '';
    const more = chips.length - MAX_CHIPS;
    const moreHtml = more > 0 && url ? `<a href="${esc(url(''))}">+${more} more</a>` : '';
    return '<span class="k">Files</span>' +
      `<span class="fact-row">${chips.slice(0, MAX_CHIPS).join('')}${moreHtml}${endHtml}</span>`;
  }

  // url(category) gives the page with all files (filtered to that category). Without flightId there are no chips of
  // modules.
  function show(element, files, categories, url, flightId) {
    const visible = files.filter(AttachmentInfo.isCurrent);
    const moduleChips = flightId ? Modules.list('files.chips', visible, flightId) : [];
    const own = visible.filter(file => !moduleChips.some(chip => chip.files.includes(file)));
    if (!own.length && !moduleChips.length) {
      element.replaceChildren();
      return;
    }
    const groups = AttachmentInfo.groups(own, categories);
    const media = groups.flatMap(group => group.files).filter(isMedia);
    const chips = [...moduleChips.map(moduleChipHtml), ...groups.flatMap(group => groupChips(group, url))];
    const allHtml = url ? `<a class="files-all" href="${esc(url(''))}">Files tab →</a>` : '';
    element.dataset.mediaGroup = '';
    element.innerHTML = mediaHtml(media, url, chips.length ? '' : allHtml) + chipsHtml(chips, url, allHtml);
  }

  return {show};
})();
