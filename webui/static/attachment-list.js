// The compact list of files under their categories: photos and videos as a grid of thumbnails, the others one row per
// file. Links, storage and description on hover. With onEdit (the file manager, attachments.js) a click on a file the
// user may change opens its Edit dialog; the file name stays a link that opens the file (UI rule: no per-row buttons).
// From the theme: Times, esc, fileLink, mediaAttrs.
window.AttachmentList = (() => {
  const {sizeText} = AttachmentBase;
  const {INSV_HINT, downloadUrl, isInsv, isMedia, isVideo, replacedText, viewUrl} = AttachmentInfo;

  const linkedTo = file => file.links.map(link => link.label).join('\n');

  // ---- Photos and videos: the picture opens the media viewer, the caption the Edit dialog

  function tileTip(file) {
    const replaced = file.superseded && replacedText(file);
    const lines = [file.filename, file.description, AttachmentInfo.mediaText(file), sizeText(file.size_bytes),
      linkedTo(file), replaced];
    return lines.filter(Boolean).join('\n');
  }
  function pictureHtml(file) {
    const attrs = mediaAttrs({filename: file.filename, download: downloadUrl(file)});
    const icon = isVideo(file) ? '▶' : '🖼';  // seen when there is no thumbnail
    const play = isVideo(file) ? '<span class="play" aria-hidden="true">▶</span>' : '';
    return `<a class="file-pic" href="${viewUrl(file)}" ${attrs} aria-label="Open ${esc(file.filename)}">` +
      `<span class="ico" aria-hidden="true">${icon}</span>` +
      `<img src="${AttachmentInfo.thumbUrl(file)}" alt="" loading="lazy" onerror="this.remove()">${play}</a>`;
  }
  function tileHtml(file, isEditable) {
    const editClass = isEditable ? ' file-editable' : '';
    const editAttr = isEditable ? ` data-edit="${file.id}"` : '';
    const note = file.superseded ? esc(Times.date(file.superseded.at)) : sizeText(file.size_bytes);
    return `<div class="file-tile${editClass}"${editAttr} title="${esc(tileTip(file))}">
      ${pictureHtml(file)}
      <div class="file-cap">` +
        `<span class="file-cap-name">${esc(file.description || file.filename)}</span>` +
        `<span class="mute">${note}</span></div></div>`;
  }

  // ---- Other files

  function storedText(file) {
    const stored = `Stored ${sizeText(file.stored_bytes)}`;
    if (!file.compressed) return `${stored}, uncompressed`;
    return `${stored} (${Math.round(100 * (1 - file.stored_bytes / file.size_bytes))}% saved)`;
  }
  function nameHtml(file) {
    const link = fileLink({
      name: esc(file.filename),
      attrs: '',
      viewable: file.viewable,
      filename: file.filename,
      view: viewUrl(file),
      download: downloadUrl(file),
    });
    const description = file.description
      ? `<div class="mute file-desc" title="${esc(file.description)}">${esc(file.description)}</div>` : '';
    const archive = isInsv(file) ? `<div class="mute file-desc" title="${esc(INSV_HINT)}">` +
      '360° archive: export an equirectangular MP4 from Insta360 Studio to sync it</div>' : '';
    return link + description + archive;
  }
  function rowHtml(file, isEditable) {
    const editAttrs = isEditable
      ? ` class="file-editable" data-edit="${file.id}" title="Click to change; the name opens the file"` : '';
    const linkCount = file.links.length === 1 ? '1 link' : `${file.links.length} links`;
    return `<tr${editAttrs}>
      <td class="file-name">${nameHtml(file)}</td>
      <td class="mute" title="${esc(storedText(file))}">${sizeText(file.size_bytes)}</td>
      <td class="mute file-links" title="${esc(linkedTo(file))}">${linkCount}</td>
      ${file.superseded ? `<td class="mute">${replacedText(file)}</td>` : ''}</tr>`;
  }

  // ---- The list

  function filesHtml(files, isEditable) {
    const media = files.filter(isMedia), others = files.filter(file => !isMedia(file));
    const tiles = media.map(file => tileHtml(file, isEditable(file))).join('');
    const rows = others.map(file => rowHtml(file, isEditable(file))).join('');
    return (tiles && `<div class="file-tiles">${tiles}</div>`) +
      (rows && `<table class="file-list"><tbody>${rows}</tbody></table>`);
  }
  function groupHtml(group, isEditable) {
    const heading = group.plain ? '' :
      `<h4 class="file-group">${esc(group.name || 'Uncategorised')} <span>(${group.files.length})</span></h4>`;
    return heading + filesHtml(group.files, isEditable);
  }
  function earlierHtml(files, isEditable) {
    if (!files.length) return '';
    return `<details class="earlier-versions">
      <summary class="mute">Show earlier versions (${files.length})</summary>${filesHtml(files, isEditable)}</details>`;
  }

  function show(element, files, categories, onEdit) {
    element.dataset.mediaGroup = '';  // the media viewer steps through this list
    if (!files.length) {
      element.innerHTML = '<p class="mute">No additional files.</p>';
      return;
    }
    const isEditable = file => !!onEdit && file.can_edit;
    const current = AttachmentInfo.groups(files.filter(AttachmentInfo.isCurrent), categories);
    element.innerHTML = current.map(group => groupHtml(group, isEditable)).join('') +
      earlierHtml(files.filter(file => file.superseded), isEditable);
    for (const item of element.querySelectorAll('[data-edit]')) {
      item.onclick = event => {
        if (!event.target.closest('a, button')) onEdit(files.find(file => file.id === +item.dataset.edit));
      };
    }
  }

  return {show};
})();
