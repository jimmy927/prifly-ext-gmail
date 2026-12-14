/**
 * How big a picture is drawn, read from its bytes: png, gif, jpeg (with the
 * EXIF turn) and webp. Pure and bounds-checked: damaged or cut-off bytes give
 * null, never a throw.
 */

/** A picture's size in pixels as it is drawn, with any turn applied. */
export type PictureSize = { width: number; height: number };

const ascii = (bytes: Uint8Array, at: number, text: string): boolean =>
  bytes.length >= at + text.length &&
  [...text].every((ch, i) => bytes[at + i] === ch.charCodeAt(0));

const u16 = (bytes: Uint8Array, at: number, little: boolean): number =>
  little
    ? (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8)
    : ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);

const u32be = (bytes: Uint8Array, at: number): number =>
  (bytes[at] ?? 0) * 0x1000000 + (u16(bytes, at + 1, false) << 8) + (bytes[at + 3] ?? 0);

/** A size when both sides are at least 1 pixel, else null. */
const sized = (width: number, height: number): PictureSize | null =>
  width > 0 && height > 0 ? { width, height } : null;

function pngSize(bytes: Uint8Array): PictureSize | null {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    !ascii(bytes, 1, "PNG\r\n\x1a\n") ||
    !ascii(bytes, 12, "IHDR")
  )
    return null;
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  return width > 0x7fffffff || height > 0x7fffffff ? null : sized(width, height);
}

function gifSize(bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 10 || !(ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a"))) return null;
  return sized(u16(bytes, 6, true), u16(bytes, 8, true));
}

/** The EXIF Orientation (1 to 8) in a TIFF block, or 1 when it has none. */
function exifOrientation(tiff: Uint8Array): number {
  const little = ascii(tiff, 0, "II");
  if (!little && !ascii(tiff, 0, "MM")) return 1;
  if (tiff.length < 8 || u16(tiff, 2, little) !== 42) return 1;
  const [low, high] = little ? [4, 6] : [6, 4];
  const first = u16(tiff, low, little) + u16(tiff, high, little) * 0x10000;
  if (first < 8 || first + 2 > tiff.length) return 1;
  const count = u16(tiff, first, little);
  for (let entry = first + 2, left = count; left > 0 && entry + 12 <= tiff.length; left--) {
    if (u16(tiff, entry, little) === 0x0112 && u16(tiff, entry + 2, little) === 3) {
      return u16(tiff, entry + 8, little);
    }
    entry += 12;
  }
  return 1;
}

/** A start-of-frame marker: C0 to CF except the tables DHT (C4), JPG (C8) and DAC (CC). */
const isFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** Markers without a length: padding, TEM and RSTn, and SOI. */
const hasNoLength = (marker: number): boolean =>
  marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

/** Where the next marker starts after skipping fill bytes, or -1 when there is none. */
function markerAt(bytes: Uint8Array, from: number): number {
  let at = from;
  while (bytes[at] === 0xff && bytes[at + 1] === 0xff) at++;
  return bytes[at] === 0xff && at + 4 <= bytes.length ? at : -1;
}

/** The EXIF Orientation an APP1 segment holds, or undefined for any other segment. */
function exifTurn(bytes: Uint8Array, at: number, length: number, marker: number) {
  if (marker !== 0xe1 || !ascii(bytes, at + 4, "Exif\0\0")) return undefined;
  return exifOrientation(bytes.subarray(at + 10, at + 2 + length));
}

/** What a frame says: its size with the turn applied, or null for a frame of 0 pixels. */
function frameSize(bytes: Uint8Array, at: number, length: number, turn: number) {
  const size = length < 8 ? null : sized(u16(bytes, at + 7, false), u16(bytes, at + 5, false));
  if (size === null || turn < 5 || turn > 8) return size;
  return { width: size.height, height: size.width };
}

function jpegSize(bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  let orientation = 1;
  for (;;) {
    at = markerAt(bytes, at);
    if (at < 0) return null;
    const marker = bytes[at + 1] ?? 0;
    if (hasNoLength(marker)) {
      at += 2;
      continue;
    }
    const length = u16(bytes, at + 2, false);
    if (marker === 0xd9 || marker === 0xda || length < 2 || at + 2 + length > bytes.length) {
      return null;
    }
    if (isFrame(marker)) return frameSize(bytes, at, length, orientation);
    orientation = exifTurn(bytes, at, length, marker) ?? orientation;
    at += 2 + length;
  }
}

function webpSize(bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 25 || !ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")) return null;
  if (ascii(bytes, 12, "VP8 ")) {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    return sized(u16(bytes, 26, true) & 0x3fff, u16(bytes, 28, true) & 0x3fff);
  }
  if (ascii(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) return null;
    const bits =
      (bytes[21] ?? 0) +
      (bytes[22] ?? 0) * 0x100 +
      (bytes[23] ?? 0) * 0x10000 +
      (bytes[24] ?? 0) * 0x1000000;
    return sized((bits % 0x4000) + 1, (Math.floor(bits / 0x4000) % 0x4000) + 1);
  }
  if (ascii(bytes, 12, "VP8X") && bytes.length >= 30) {
    const side = (at: number) =>
      (bytes[at] ?? 0) + (bytes[at + 1] ?? 0) * 0x100 + (bytes[at + 2] ?? 0) * 0x10000 + 1;
    return sized(side(24), side(27));
  }
  return null;
}

/**
 * The size a picture is drawn at, judged by its bytes whatever the file is
 * called, or null when they are none of png, gif, jpeg or webp, are cut off,
 * or give a side of 0 pixels.
 */
export function pictureSize(bytes: Uint8Array): PictureSize | null {
  return pngSize(bytes) ?? gifSize(bytes) ?? jpegSize(bytes) ?? webpSize(bytes);
}
