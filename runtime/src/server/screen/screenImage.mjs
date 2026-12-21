// The part of a Laser Vision frame that shows one window, small enough for JACO Link.
import { deflateSync } from 'node:zlib';
import { decodePng, screenToImage } from '../../../../agents/lib/laser-vision-perception.mjs';

export const MAX_IMAGE_BYTES = 130 * 1024;
const WIDTHS = [1024, 860, 720, 600, 480, 360];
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
  for (let y = 0; y < height; y++) {
    const y0 = box.y + Math.floor(y * box.height / height), y1 = Math.max(y0 + 1, box.y + Math.floor((y + 1) * box.height / height));
    for (let x = 0; x < width; x++) {
      const x0 = box.x + Math.floor(x * scale), x1 = Math.max(x0 + 1, box.x + Math.floor((x + 1) * scale));
      const sum = [0, 0, 0]; let n = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++, n++) {
        const at = (sy * image.width + sx) * channels;
        for (let c = 0; c < 3; c++) sum[c] += data[at + (channels >= 3 ? c : 0)];
      }
      for (let c = 0; c < 3; c++) out[(y * width + x) * 3 + c] = Math.round(sum[c] / n);
    }
  }
  return { width, height, data: out };
}

const fewerColours = (picture, bits) => {
  if (bits === 8) return picture;
  const top = 2 ** bits - 1, table = Uint8Array.from({ length: 256 }, (_, v) => Math.round(Math.round(v * top / 255) * 255 / top));
  return { ...picture, data: picture.data.map(v => table[v]) };
};

/** @returns {{png:Buffer,width:number,height:number,scale:number}|null} null when the window is not in the frame. */
export function windowImage(frame, rect, maxBytes = MAX_IMAGE_BYTES) {
  if (!frame?.png || !frame.capture || ![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) return null;
  const at = screenToImage(rect, frame);
  const x = Math.max(0, at.x), y = Math.max(0, at.y);
  const box = { x, y, width: Math.min(frame.width, at.x + at.width) - x, height: Math.min(frame.height, at.y + at.height) - y };
  if (box.width < 16 || box.height < 16) return null;
  const image = decodePng(frame.png);
  for (const width of [box.width, ...WIDTHS.filter(w => w < box.width)]) {
    const small = resize(image, box, width);
    for (const bits of COLOUR_BITS) {
      const png = encodePng(fewerColours(small, bits));
      if (png.length <= maxBytes) return { png, width: small.width, height: small.height, scale: Number((width / rect.width).toFixed(4)) };
    }
  }
  return null;
}
