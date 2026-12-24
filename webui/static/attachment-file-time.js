// When was a file made? Photos: the EXIF capture time (attachment-photo-time.js); videos: the creation time and the
// length (attachment-video-time.js); else a date and time in the name; else the file's modified time. Times without a
// zone are taken in the browser's time zone.
window.AttachmentFileTime = (() => {
  const localIso = ([year, month, day, hour, minute, second]) =>
    new Date(+year, +month - 1, +day, +hour, +minute, +second).toISOString();

  function nameTime(name) {
    const found = name.match(/(20\d\d)[-_.]?(\d\d)[-_.]?(\d\d)[ T_-]{0,2}(\d\d)[-_.:h]?(\d\d)[-_.:m]?(\d\d)/)
      || name.match(/(?:^|\D)(\d\d)_(\d\d)_(\d\d)__(\d\d)_(\d\d)_(\d\d)/);
    if (!found) return null;
    const [year, month, day, hour, minute, second] = found.slice(1);
    if (+month > 12 || +day > 31 || +hour > 23 || +minute > 59 || +second > 59) return null;
    const fullYear = year.length === 2 ? '20' + year : year;
    return {start: localIso([fullYear, month, day, hour, minute, second]), source: 'time in the name'};
  }

  const modifiedTime = file => ({start: new Date(file.lastModified).toISOString(), source: 'file date'});

  // {start, end (videos), source}: ISO times and where they come from
  async function read(file) {
    try {
      return await AttachmentPhotoTime.read(file) || await AttachmentVideoTime.read(file) || nameTime(file.name)
        || modifiedTime(file);
    } catch (error) {
      return modifiedTime(file);
    }
  }

  return {localIso, read};
})();
