// Checks an uploaded photo and removes hidden details, such as the place where it was taken.
// Accepts only real JPEG and PNG files, whatever the file name says. Returns null for anything else.

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs']);

function cleanPng(b) {
  const keep = [PNG_START];
  let at = 8, first = true;
  while (at + 12 <= b.length) {
    const size = b.readUInt32BE(at), kind = b.toString('latin1', at + 4, at + 8), end = at + 12 + size;
    if (end > b.length || (first && kind !== 'IHDR')) return null;
    first = false;
    if (PNG_KEEP.has(kind)) keep.push(b.subarray(at, end));
    if (kind === 'IEND') return Buffer.concat(keep);
    at = end;
  }
  return null;
}

function cleanJpeg(b) {
  const keep = [b.subarray(0, 2)];
  let at = 2, hasPicture = false;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) return null;
    if (b[at + 1] === 0xff) { at++; continue; } // filler
    const mark = b[at + 1];
    if (mark === 0xd9) return hasPicture ? Buffer.concat([...keep, b.subarray(at, at + 2)]) : null; // end of the photo
    if (at + 4 > b.length) return null;
    let end = at + 2 + b.readUInt16BE(at + 2);
    if (end > b.length || end < at + 4) return null;
    const isColourInfo = mark === 0xe0 || mark === 0xee || (mark === 0xe2 && b.toString('latin1', at + 4, at + 15) === 'ICC_PROFILE');
    const isHiddenInfo = (mark >= 0xe0 && mark <= 0xef && !isColourInfo) || mark === 0xfe;
    if (mark === 0xda) { // the picture itself runs until the next real marker
      hasPicture = true;
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && b[end + 1] !== 0xff && (b[end + 1] < 0xd0 || b[end + 1] > 0xd7))) end++;
    }
    if (!isHiddenInfo) keep.push(b.subarray(at, end));
    at = end;
  }
  return null;
}

function cleanPhoto(b) {
  if (b.length > 8 && b.subarray(0, 8).equals(PNG_START)) {
    const data = cleanPng(b);
    return data && { data, ext: 'png' };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    const data = cleanJpeg(b);
    return data && { data, ext: 'jpg' };
  }
  return null;
}

module.exports = { cleanPhoto };
