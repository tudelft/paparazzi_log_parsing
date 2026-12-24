// What the lists and dialogs say about a stored file, and the files grouped by category.
// From the theme: Times, esc, mediaKind.
window.AttachmentInfo = (() => {
  const INSV_HINT = '360° archive (Insta360): downloadable, not played. ' +
    'Export an equirectangular MP4 from Insta360 Studio to sync it.';
  const ORIGINS = {onboard: 'Onboard', ground: 'Ground'};

  const viewUrl = file => `/api/attachments/${file.id}/view`;
  const downloadUrl = file => `/api/attachments/${file.id}/download`;
  const thumbUrl = file => `/api/attachments/${file.id}/thumb`;

  const isInsv = file => /\.insv$/i.test(file.filename || '');
  const isVideo = file => mediaKind(file.filename) === 'video';
  const isMedia = file => file.viewable && ['image', 'video'].includes(mediaKind(file.filename));

  // A file replaced by a newer upload with the same name stays attached, as an earlier version
  const isCurrent = file => !file.superseded;
  const replacedText = file => `Replaced on ${esc(Times.date(file.superseded.at))}`;

  // Media sync (flight page): onboard / ground and the file's own time
  function offsetText(offsetS) {
    const seconds = Math.abs(offsetS || 0);
    if (!seconds) return '';
    const sign = offsetS > 0 ? '+' : '−';
    const amount = seconds % 3600 ? `${+seconds.toFixed(2)} s` : `${seconds / 3600} h`;
    return ` (offset ${sign}${amount})`;
  }
  function mediaText(file) {
    const media = file.media;
    if (!media) return isInsv(file) ? INSV_HINT : '';
    const start = media.start_utc
      && `starts ${Times.time(media.start_utc, {seconds: true})}${offsetText(media.offset_s)}`;
    return [ORIGINS[media.origin], media.kind === 'video360' && '360°', start].filter(Boolean).join(' · ');
  }

  // The categories of these files that are no longer configured
  function unlistedCategories(files, categories) {
    const names = files.map(file => file.category).filter(name => name && !categories.includes(name));
    return [...new Set(names)].sort();
  }

  // Files by category as [{name, files}]: the configured order, then categories no longer configured, then
  // uncategorised (name null). Empty groups are left out; with only uncategorised files the group is `plain`: no
  // heading.
  function groups(files, categories = []) {
    const names = [...categories, ...unlistedCategories(files, categories), null];
    const found = names.map(name => ({name, files: files.filter(file => (file.category || null) === name)}))
      .filter(group => group.files.length);
    const isPlain = found.length === 1 && found[0].name === null;
    return isPlain ? [{name: null, files, plain: true}] : found;
  }

  return {INSV_HINT, downloadUrl, groups, isCurrent, isInsv, isMedia, isVideo, mediaText, replacedText, thumbUrl,
    unlistedCategories, viewUrl};
})();
