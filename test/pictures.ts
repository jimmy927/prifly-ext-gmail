/** Header-valid picture bytes of a given size, for tests: no pixel data, but every field a reader of the size looks at. */

const u16 = (value: number, little = false): number[] =>
  little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
const u32 = (value: number): number[] => [...u16(value >>> 16), ...u16(value & 0xffff)];
const ascii = (text: string): number[] => [...text].map((ch) => ch.charCodeAt(0));

function pngChunk(type: string, data: number[]): number[] {
  const body = Uint8Array.from([...ascii(type), ...data]);
  return [...u32(data.length), ...body, ...u32(Bun.hash.crc32(body))];
}

export function pngBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const header = [...u32(width), ...u32(height), 8, 2, 0, 0, 0];
  return Uint8Array.from([
    0x89,
    ...ascii("PNG\r\n\x1a\n"),
    ...pngChunk("IHDR", header),
    ...pngChunk("IEND", []),
  ]);
}

export function gifBytes(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    ...ascii("GIF89a"),
    ...u16(width, true),
    ...u16(height, true),
    0,
    0,
    0,
    0x3b,
  ]);
}

/** A jpeg with a JFIF segment, an optional EXIF Orientation (in either byte order) and a baseline frame. */
export function jpegBytes(
  width: number,
  height: number,
  exif?: { orientation: number; little: boolean },
): Uint8Array {
  const segment = (marker: number, data: number[]) => [
    0xff,
    marker,
    ...u16(data.length + 2),
    ...data,
  ];
  const jfif = segment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, ...u16(1), ...u16(1), 0, 0]);
  const tiff =
    exif === undefined
      ? []
      : [
          ...ascii(exif.little ? "II" : "MM"),
          ...u16(42, exif.little),
          ...(exif.little ? [8, 0, 0, 0] : [0, 0, 0, 8]),
          ...u16(1, exif.little),
          ...u16(0x0112, exif.little),
          ...u16(3, exif.little),
          ...(exif.little ? [1, 0, 0, 0] : [0, 0, 0, 1]),
          ...u16(exif.orientation, exif.little),
          0,
          0,
          0,
          0,
          0,
          0,
        ];
  const app1 = exif === undefined ? [] : segment(0xe1, [...ascii("Exif\0\0"), ...tiff]);
  const frame = segment(0xc0, [8, ...u16(height), ...u16(width), 1, 1, 0x11, 0]);
  return Uint8Array.from([
    0xff,
    0xd8,
    ...jfif,
    ...app1,
    ...frame,
    ...segment(0xda, [0, 0, 0]),
    0xff,
    0xd9,
  ]);
}

/** A webp of the lossy (`VP8 `), lossless (`VP8L`) or extended (`VP8X`) kind. */
export function webpBytes(
  kind: "VP8 " | "VP8L" | "VP8X",
  width: number,
  height: number,
): Uint8Array {
  const three = (value: number) => [value & 0xff, (value >> 8) & 0xff, value >> 16];
  const data =
    kind === "VP8 "
      ? [0x10, 0, 0, 0x9d, 0x01, 0x2a, ...u16(width, true), ...u16(height, true)]
      : kind === "VP8L"
        ? [
            0x2f,
            ...[(width - 1) | ((height - 1) << 14)].flatMap((bits) => [
              bits & 0xff,
              (bits >>> 8) & 0xff,
              (bits >>> 16) & 0xff,
              bits >>> 24,
            ]),
          ]
        : [0, 0, 0, 0, ...three(width - 1), ...three(height - 1)];
  const chunk = [...ascii(kind), ...u32(data.length).reverse(), ...data];
  return Uint8Array.from([
    ...ascii("RIFF"),
    ...u32(chunk.length + 4).reverse(),
    ...ascii("WEBP"),
    ...chunk,
  ]);
}
