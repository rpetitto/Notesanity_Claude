/**
 * Take the hidden details out of a photo before it's kept.
 *
 * A phone writes where a picture was taken, when, and on what device into the
 * file. A student photographing homework at the kitchen table would be handing
 * their home address to whoever downloads the answer. Nothing here needs any
 * of it, so it never reaches storage.
 *
 * The picture itself is copied byte for byte, never re-encoded. The one detail
 * kept is which way up it is, because a phone photo without it shows sideways.
 *
 * Works on the bytes, not the claimed type. Anything that isn't a well-formed
 * JPEG, PNG or WebP goes through the last-resort pass, which blanks the
 * location inside whatever file it is without moving anything (HEIC, mostly).
 */

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const TAG_ORIENTATION = 0x0112;
const TAG_GPS = 0x8825;

/** Read the first directory of a TIFF block (what EXIF is), calling back with each entry's tag and offset. */
function eachEntry(view: DataView, dir: number, little: boolean, visit: (tag: number, at: number) => void) {
  if (dir + 2 > view.byteLength) return;
  const count = view.getUint16(dir, little);
  for (let i = 0; i < count; i++) {
    const at = dir + 2 + i * 12;
    if (at + 12 > view.byteLength) return;
    visit(view.getUint16(at, little), at);
  }
}

function tiff(bytes: Uint8Array): { view: DataView; little: boolean; first: number } | null {
  if (bytes.length < 8) return null;
  const order = ascii(bytes, 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(2, little) !== 42) return null;
  return { view, little, first: view.getUint32(4, little) };
}

function orientationOf(block: Uint8Array): number {
  const t = tiff(block);
  let found = 1;
  if (t) eachEntry(t.view, t.first, t.little, (tag, at) => { if (tag === TAG_ORIENTATION) found = t.view.getUint16(at + 8, t.little); });
  return found >= 1 && found <= 8 ? found : 1;
}

/** EXIF that says which way up the picture is and nothing else: big-endian, one entry. */
const uprightOnly = (orientation: number) => Uint8Array.from([
  0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00,
]);

const EXIF_HEAD = Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"

const orientationSegment = (orientation: number) =>
  join([Uint8Array.from([0xff, 0xe1, 0x00, 0x22]), EXIF_HEAD, uprightOnly(orientation)]);

/** Segments a decoder needs. APP2 only for a color profile: it's also where phones hide extra pictures. */
function keepSegment(marker: number, body: Uint8Array): boolean {
  if (marker === 0xfe) return false; // comment
  if (marker < 0xe0 || marker > 0xef) return true; // tables, frame headers
  if (marker === 0xe0 || marker === 0xee) return true; // JFIF, Adobe color transform
  return marker === 0xe2 && ascii(body, 0, 11) === "ICC_PROFILE";
}

function cleanJpeg(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const kept: Uint8Array[] = [];
  let orientation = 1;
  let at = 2;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; } // padding
    if (marker === 0xd9) {
      // The end. Whatever follows is a second picture with its own details.
      const head = orientation === 1 ? [] : [orientationSegment(orientation)];
      return join([b.subarray(0, 2), ...head, ...kept, b.subarray(at, at + 2)]);
    }
    if (at + 4 > b.length) return null;
    const size = (b[at + 2] << 8) | b[at + 3];
    let end = at + 2 + size;
    if (size < 2 || end > b.length) return null;
    const body = b.subarray(at + 4, end);
    if (marker === 0xe1 && ascii(body, 0, 4) === "Exif") orientation = orientationOf(body.subarray(6));
    if (marker === 0xda) {
      // Picture data runs until the next real marker.
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7))) end++;
      if (end + 1 >= b.length) return null;
    }
    if (keepSegment(marker, body)) kept.push(b.subarray(at, end));
    at = end;
  }
  return null;
}

function crc32(b: Uint8Array): number {
  let crc = ~0;
  for (const byte of b) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function cleanPng(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const kept = [b.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= b.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > b.length) return null;
    const type = ascii(b, at + 4, 4);
    if (!PNG_DROP.has(type)) kept.push(b.subarray(at, end));
    else if (type === "eXIf") {
      const orientation = orientationOf(b.subarray(at + 8, end - 4));
      if (orientation !== 1) kept.push(pngChunk(type, uprightOnly(orientation)));
    }
    if (type === "IEND") return join(kept);
    at = end;
  }
  return null;
}

function cleanWebp(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const kept: Uint8Array[] = [b.slice(0, 12)];
  let head: Uint8Array | null = null;
  let at = 12;
  while (at + 8 <= b.length) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size & 1);
    if (at + 8 + size > b.length) return null;
    const type = ascii(b, at, 4);
    if (type === "VP8X") {
      head = b.slice(at, end);
      head[8] &= ~0x0c; // no longer says it carries EXIF or XMP
      kept.push(head);
    } else if (type === "EXIF") {
      const data = b.subarray(at + 8, at + 8 + size);
      const orientation = orientationOf(ascii(data, 0, 4) === "Exif" ? data.subarray(6) : data);
      if (orientation !== 1 && head) {
        const only = uprightOnly(orientation);
        head[8] |= 0x08;
        kept.push(Uint8Array.from([0x45, 0x58, 0x49, 0x46, only.length, 0, 0, 0]), only);
      }
    } else if (type !== "XMP ") kept.push(b.subarray(at, Math.min(end, b.length)));
    at = end;
  }
  const out = join(kept);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

function indexOf(b: Uint8Array, text: string, from: number): number {
  const first = text.charCodeAt(0);
  for (let i = b.indexOf(first, from); i !== -1 && i + text.length <= b.length; i = b.indexOf(first, i + 1)) {
    if (ascii(b, i, text.length) === text) return i;
  }
  return -1;
}

/** Blank the location in place, moving nothing, for a file whose layout we don't rebuild. */
function blankLocation(input: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const b = input.slice();
  for (let i = indexOf(b, "Exif\0\0", 0); i !== -1; i = indexOf(b, "Exif\0\0", i + 6)) {
    const t = tiff(b.subarray(i + 6));
    if (!t) continue;
    const sizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
    eachEntry(t.view, t.first, t.little, (tag, at) => {
      if (tag !== TAG_GPS) return;
      eachEntry(t.view, t.view.getUint32(at + 8, t.little), t.little, (_tag, gps) => {
        const length = (sizes[t.view.getUint16(gps + 2, t.little)] ?? 0) * t.view.getUint32(gps + 4, t.little);
        const start = length > 4 ? t.view.getUint32(gps + 8, t.little) : gps + 8;
        for (let k = start; k < start + length && k < t.view.byteLength; k++) t.view.setUint8(k, 0);
      });
    });
  }
  // The same details can be written a second time as XML.
  for (let i = indexOf(b, "<x:xmpmeta", 0); i !== -1; i = indexOf(b, "<x:xmpmeta", i + 1)) {
    const end = indexOf(b, "</x:xmpmeta>", i);
    b.fill(0x20, i, end === -1 ? b.length : end + 12);
  }
  return b;
}

/** The same picture without where, when or on what it was taken. */
export function withoutPhotoDetails(file: ArrayBuffer): ArrayBuffer {
  const b = new Uint8Array(file);
  let out: Uint8Array<ArrayBuffer> | null = null;
  if (b[0] === 0xff && b[1] === 0xd8) out = cleanJpeg(b);
  else if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG") out = cleanPng(b);
  else if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") out = cleanWebp(b);
  return (out ?? blankLocation(b)).buffer;
}
