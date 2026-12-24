// When a photo was made, from its EXIF data: in a JPEG its APP1 segment; in other formats (HEIC/HEIF from phones, PNG,
// WebP, most RAW) the block "Exif\0\0" + TIFF header, looked for in the first and last megabyte.
// webui/logbook/media.py has the same reader for stored photos.
window.AttachmentPhotoTime = (() => {
  const MB = 1 << 20;
  const JPEG_HEAD_BYTES = 256 * 1024;
  const VIDEO = /\.(mp4|mov|m4v|insv|lrv|3gp|avi|mkv)$/i;
  const JPEG_START = 0xFFD8, APP1 = 0xE1, IMAGE_DATA = 0xDA;
  const EXIF = 0x45786966;  // "Exif"
  const EXIF_BLOCK = [0x45, 0x78, 0x69, 0x66, 0, 0];
  // TIFF tags
  const EXIF_TAGS = 0x8769, DATE_TIME = 0x0132, TIME_ORIGINAL = 0x9003, TIME_DIGITIZED = 0x9004, ZONE_ORIGINAL = 0x9011;

  // ---- The TIFF block with the tags

  function reader(view, base) {
    const isLittleEndian = view.getUint16(base) === 0x4949;
    const u16 = at => view.getUint16(base + at, isLittleEndian);
    const u32 = at => view.getUint32(base + at, isLittleEndian);
    const text = ({at, count}) => {
      let out = '';
      for (let i = 0; i < count; i++) {
        const code = view.getUint8(base + at + i);
        if (!code) break;
        out += String.fromCharCode(code);
      }
      return out;
    };
    return {u16, u32, text};
  }
  function readTags({u16, u32}, directory) {
    const tags = {};
    const tagCount = u16(directory);
    for (let i = 0; i < tagCount; i++) {
      const entry = directory + 2 + i * 12;
      const count = u32(entry + 4), value = u32(entry + 8);
      tags[u16(entry)] = {count, value, at: count > 4 ? value : entry + 8};  // up to 4 bytes are in the entry itself
    }
    return tags;
  }
  function tiffTime(view, base) {
    try {
      const tiff = reader(view, base);
      const main = readTags(tiff, tiff.u32(4));
      const exif = main[EXIF_TAGS] ? readTags(tiff, main[EXIF_TAGS].value) : {};
      const tag = exif[TIME_ORIGINAL] || exif[TIME_DIGITIZED] || main[DATE_TIME];
      const parts = tag && tiff.text(tag).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
      if (!parts || +parts[1] < 2000) return null;
      const zone = exif[ZONE_ORIGINAL] ? tiff.text(exif[ZONE_ORIGINAL]) : '';  // "+01:00"
      return {start: startOf(parts.slice(1), zone), source: 'photo time'};
    } catch (error) {
      return null;
    }
  }
  function startOf(parts, zone) {
    if (!/^[+-]\d\d:\d\d$/.test(zone)) return AttachmentFileTime.localIso(parts);
    const [year, month, day, hour, minute, second] = parts;
    return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`).toISOString();
  }

  // ---- Finding it in the file

  function jpegTime(view) {
    let at = 2;
    while (at + 10 < view.byteLength) {
      if (view.getUint8(at) !== 0xFF) return null;
      const marker = view.getUint8(at + 1), length = view.getUint16(at + 2);
      if (marker === APP1 && view.getUint32(at + 4) === EXIF) return tiffTime(view, at + 10);
      if (marker === IMAGE_DATA) return null;
      at += 2 + length;
    }
    return null;
  }

  function isTiffHeader(bytes, at) {
    const isBigEndian = bytes[at] === 0x4D && bytes[at + 1] === 0x4D && bytes[at + 3] === 0x2A;
    const isLittleEndian = bytes[at] === 0x49 && bytes[at + 1] === 0x49 && bytes[at + 2] === 0x2A;
    return isBigEndian || isLittleEndian;
  }
  function isExifBlock(bytes, at) {
    for (let i = 0; i < EXIF_BLOCK.length; i++) {
      if (bytes[at + i] !== EXIF_BLOCK[i]) return false;
    }
    return isTiffHeader(bytes, at + EXIF_BLOCK.length);
  }
  function blockTime(bytes) {
    const view = new DataView(bytes.buffer);
    for (let at = 0; at + 14 < bytes.length; at++) {
      const found = isExifBlock(bytes, at) && tiffTime(view, at + EXIF_BLOCK.length);
      if (found) return found;
    }
    return null;
  }

  // {start, source}, or null when the file has no such time
  async function read(file) {
    const head = new DataView(await file.slice(0, JPEG_HEAD_BYTES).arrayBuffer());
    if (head.byteLength >= 12 && head.getUint16(0) === JPEG_START) return jpegTime(head);
    if (VIDEO.test(file.name)) return null;
    const ranges = [[0, Math.min(file.size, MB)], [Math.max(MB, file.size - MB), file.size]];
    for (const [from, to] of ranges) {
      if (to <= from) continue;
      const found = blockTime(new Uint8Array(await file.slice(from, to).arrayBuffer()));
      if (found) return found;
    }
    return null;
  }

  return {read};
})();
