// A JACO Witness frame of the whole screen, small enough for JACO Link.
import { deflateSync } from 'node:zlib';
import { decodePng } from '../../../../agents/lib/witness-perception.mjs';

export const MAX_IMAGE_BYTES = 130 * 1024;
const WIDTHS = [1120, 960, 800, 640, 480];
// Fewer colours are tried before fewer pixels: text stays readable longer.
const COLOUR_BITS = [8, 5, 4];
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = bytes => { let c = 0xFFFFFFFF; for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

export function encodePng({ width, height, data }) {
  const stride = width * 3, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    raw[at] = y ? 2 : 1; // Up filter; Sub on the first row
    for (let x = 0; x < stride; x++) {
      const before = y ? data[(y - 1) * stride + x] : x >= 3 ? data[x - 3] : 0;
      raw[at + 1 + x] = (data[y * stride + x] - before) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// Mean colour per output pixel, so small text fades instead of losing strokes.
function resize(image, box, width) {
  const scale = box.width / width, height = Math.max(1, Math.round(box.height / scale));
  const { channels, data } = image, out = Buffer.alloc(width * height * 3);
  if (width === box.width && height === box.height && channels === 3 && typeof data.subarray === 'function') {
    const rowBytes = width * 3;
    for (let y = 0; y < height; y++) {
      const start = ((box.y + y) * image.width + box.x) * 3;
      out.set(data.subarray(start, start + rowBytes), y * rowBytes);
    }
    return { width, height, data: out };
  }
  const starts = new Array(width), ends = new Array(width);
  for (let x = 0; x < width; x++) {
    starts[x] = box.x + Math.floor(x * scale);
    ends[x] = Math.max(starts[x] + 1, box.x + Math.floor((x + 1) * scale));
  }
  for (let y = 0; y < height; y++) {
    const y0 = box.y + Math.floor(y * box.height / height), y1 = Math.max(y0 + 1, box.y + Math.floor((y + 1) * box.height / height));
    for (let x = 0; x < width; x++) {
      const x0 = starts[x], x1 = ends[x], n = (y1 - y0) * (x1 - x0);
      let red = 0, green = 0, blue = 0;
      if (channels >= 3) {
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
          const at = (sy * image.width + sx) * channels;
          red += data[at]; green += data[at + 1]; blue += data[at + 2];
        }
      } else {
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) red += data[(sy * image.width + sx) * channels];
        green = blue = red;
      }
      const at = (y * width + x) * 3;
      out[at] = Math.round(red / n); out[at + 1] = Math.round(green / n); out[at + 2] = Math.round(blue / n);
    }
  }
  return { width, height, data: out };
}

const fewerColours = (picture, bits) => {
  if (bits === 8) return picture;
  const top = 2 ** bits - 1, table = Uint8Array.from({ length: 256 }, (_, v) => Math.round(Math.round(v * top / 255) * 255 / top));
  return { ...picture, data: picture.data.map(v => table[v]) };
};

/** Part of a decoded picture as PNG, with fewer colours or pixels until it fits. @returns {{png:Buffer,width:number,height:number}|null} */
export function fitImage(image, box, widths, maxBytes = MAX_IMAGE_BYTES) {
  for (const width of widths.map(w => Math.min(w, box.width)).filter((w, i, all) => all.indexOf(w) === i)) {
    const small = resize(image, box, width);
    for (const bits of COLOUR_BITS) {
      const png = encodePng(fewerColours(small, bits));
      if (png.length <= maxBytes) return { png, width: small.width, height: small.height };
    }
  }
  return null;
}

/** @returns {{png:Buffer,width:number,height:number}|null} null when no size fits. */
export function screenImage(source, maxBytes = MAX_IMAGE_BYTES) {
  const image = decodePng(source);
  return fitImage(image, { x: 0, y: 0, width: image.width, height: image.height }, WIDTHS, maxBytes);
}
