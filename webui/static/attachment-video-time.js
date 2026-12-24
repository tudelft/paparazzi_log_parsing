// When a video (MP4/MOV) was made and how long it is: the creation date with its time zone in the metadata, else the
// creation time in the header 'mvhd'. Read from the first 4 MB and last 16 MB.
window.AttachmentVideoTime = (() => {
  const MB = 1 << 20;
  const VIDEO = /\.(mp4|mov|m4v|insv|lrv|3gp)$/i;
  const MVHD = [0x6d, 0x76, 0x68, 0x64];
  const SECONDS_1904_TO_1970 = 2082844800;  // the header counts from 1904, UTC
  const CLOCK_MARGIN_MS = 120000;

  function findHeader(bytes) {  // the place of 'mvhd', or -1
    for (let at = 4; at + 40 < bytes.length; at++) {
      if (bytes[at] !== MVHD[0]) continue;  // quick for most of the megabytes
      if (MVHD.every((byte, i) => bytes[at + i] === byte)) return at;
    }
    return -1;
  }

  function headerTimes(bytes, at) {  // {start, duration} in ms, or null
    const view = new DataView(bytes.buffer, at + MVHD.length);
    const isWide = view.getUint8(0) === 1;  // version 1: 64-bit times
    const created = isWide ? Number(view.getBigUint64(4)) : view.getUint32(4);
    const scale = isWide ? view.getUint32(20) : view.getUint32(12);
    const length = isWide ? Number(view.getBigUint64(24)) : view.getUint32(16);
    const start = (created - SECONDS_1904_TO_1970) * 1000;
    if (!created || !scale || start < Date.UTC(2000, 0, 1)) return null;
    return {start, duration: length / scale * 1000};
  }

  function latin1(bytes) {
    const STEP = 32768;  // at most so many arguments in one call
    let out = '';
    for (let i = 0; i < bytes.length; i += STEP) out += String.fromCharCode(...bytes.subarray(i, i + STEP));
    return out;
  }
  // A creation date with a time zone (com.apple.quicktime.creationdate, ©day) is the most reliable; it sits in the
  // same 'moov' box as 'mvhd', so near it. In ms, or NaN.
  function taggedStart(bytes, headerAt) {
    const near = latin1(bytes.subarray(Math.max(0, headerAt - 4 * MB), Math.min(bytes.length, headerAt + 4 * MB)));
    if (!near.includes('com.apple.quicktime.creationdate') && !near.includes('\u00a9day')) return NaN;
    const found = near.match(/(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:?\d\d)/);
    if (!found) return NaN;
    const [, time, zone] = found;
    return Date.parse(time + zone.replace(/^([+-]\d\d)(\d\d)$/, '$1:$2'));
  }
  // Some cameras write local time as if it were UTC: the file's modified time (the end of recording) then differs from
  // the end by the time zone offset
  function correctedStart(file, {start, duration}) {
    const shift = new Date(start).getTimezoneOffset() * 60000;
    const isLocalTime = shift && Math.abs(file.lastModified - (start + duration + shift)) < CLOCK_MARGIN_MS;
    return isLocalTime ? start + shift : start;
  }

  // {start, end, source}, or null when the file has no such time
  async function read(file) {
    if (!VIDEO.test(file.name)) return null;
    const ranges = [[0, Math.min(file.size, 4 * MB)], [Math.max(0, file.size - 16 * MB), file.size]];
    for (const [from, to] of ranges) {
      const bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
      const headerAt = findHeader(bytes);
      if (headerAt < 0) continue;
      const header = headerTimes(bytes, headerAt);
      if (!header) return null;
      const tagged = taggedStart(bytes, headerAt);
      const start = isNaN(tagged) ? correctedStart(file, header) : tagged;
      return {
        start: new Date(start).toISOString(),
        end: new Date(start + header.duration).toISOString(),
        source: 'video time',
      };
    }
    return null;
  }

  return {read};
})();
