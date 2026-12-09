/**
 * Renders the extension icons (src/icons/icon-*.png) from simple shapes, so
 * the artwork lives in code and needs no image tools. Run: npm run icons
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

/** Icon size -> transparent padding. The store asks for 96px art inside 128px. */
const SIZES = { 16: 0, 32: 1, 48: 2, 128: 16 };
const OUT_DIR = new URL('../src/icons/', import.meta.url);
/** Per-axis supersampling for anti-aliased edges. */
const SAMPLES = 8;

const PLATE = [0x2b, 0x2e, 0x32];
const AMBER = [0xff, 0xb5, 0x47];
const UNLIT = [0x55, 0x59, 0x5e];
const KNOB_EDGE = [0xa9, 0xae, 0xb3];
const KNOB = [0xe9, 0xeb, 0xed];
const INDEX = [0x2b, 0x2e, 0x32];

/** The scale: a 270° arc around the knob, lit from its start to LIT_END. */
const ARC_RADIUS = 0.375;
const ARC_HALF_WIDTH = 0.036;
const ARC_START = 135;
const ARC_END = 405;
const LIT_END = 315;

/** A volume knob on a graphite plate, painted back to front in a 0..1 box. */
const LAYERS = [
  { color: PLATE, alpha: 1, inside: (x, y) => roundedRect(x, y, 0.22) },
  { color: UNLIT, alpha: 1, inside: (x, y) => arc(x, y, ARC_START, ARC_END) },
  { color: AMBER, alpha: 1, inside: (x, y) => arc(x, y, ARC_START, LIT_END) },
  { color: KNOB_EDGE, alpha: 1, inside: (x, y) => circle(x, y, 0.5, 0.5, 0.255) },
  { color: KNOB, alpha: 1, inside: (x, y) => circle(x, y, 0.5, 0.5, 0.235) },
  {
    color: INDEX,
    alpha: 1,
    inside: (x, y) => segment(x, y, ...polar(LIT_END, 0.07), ...polar(LIT_END, 0.18), 0.03),
  },
];

mkdirSync(OUT_DIR, { recursive: true });
for (const [size, padding] of Object.entries(SIZES)) {
  const file = new URL(`icon-${size}.png`, OUT_DIR);
  writeFileSync(file, encodePng(render(Number(size), padding), Number(size)));
  console.log(`icons/icon-${size}.png`);
}

/**
 * @param {number} size
 * @param {number} padding
 * @returns {Uint8Array} RGBA pixels.
 */
function render(size, padding) {
  const pixels = new Uint8Array(size * size * 4);
  const art = size - padding * 2;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // Premultiplied accumulation over the subsamples.
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = (px - padding + (sx + 0.5) / SAMPLES) / art;
          const y = (py - padding + (sy + 0.5) / SAMPLES) / art;
          let [cr, cg, cb, ca] = [0, 0, 0, 0];
          for (const layer of LAYERS) {
            if (!layer.inside(x, y)) continue;
            const la = layer.alpha;
            cr = layer.color[0] * la + cr * (1 - la);
            cg = layer.color[1] * la + cg * (1 - la);
            cb = layer.color[2] * la + cb * (1 - la);
            ca = la + ca * (1 - la);
          }
          r += cr;
          g += cg;
          b += cb;
          a += ca;
        }
      }
      const n = SAMPLES * SAMPLES;
      const i = (py * size + px) * 4;
      const alpha = a / n;
      pixels[i] = alpha ? Math.round(r / n / alpha) : 0;
      pixels[i + 1] = alpha ? Math.round(g / n / alpha) : 0;
      pixels[i + 2] = alpha ? Math.round(b / n / alpha) : 0;
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

function roundedRect(x, y, radius) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return false;
  const dx = Math.max(radius - x, x - (1 - radius), 0);
  const dy = Math.max(radius - y, y - (1 - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * @param {number} degrees Clockwise from 3 o'clock.
 * @param {number} radius
 * @returns {[number, number]} A point at that angle and distance from the centre.
 */
function polar(degrees, radius) {
  const angle = (degrees * Math.PI) / 180;
  return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)];
}

/** A band along the scale's circle from one angle to another, with round ends. */
function arc(x, y, from, to) {
  const distance = Math.hypot(x - 0.5, y - 0.5);
  let angle = (Math.atan2(y - 0.5, x - 0.5) * 180) / Math.PI;
  while (angle < from) angle += 360;
  if (angle <= to && Math.abs(distance - ARC_RADIUS) <= ARC_HALF_WIDTH) return true;
  return [from, to].some((end) => circle(x, y, ...polar(end, ARC_RADIUS), ARC_HALF_WIDTH));
}

/** A disc centred on (cx, cy). */
function circle(x, y, cx, cy, radius) {
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
}

/** A line from (x0, y0) to (x1, y1) with round ends, halfWidth thick on each side. */
function segment(x, y, x0, y0, x1, y1, halfWidth) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
  return (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2 <= halfWidth * halfWidth;
}

/**
 * Minimal PNG encoder: 8-bit RGBA, no filtering.
 * @param {Uint8Array} pixels
 * @param {number} size
 */
function encodePng(pixels, size) {
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const offset = y * (size * 4 + 1);
    rows[offset] = 0;
    rows.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), offset + 1);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // bit depth, RGBA, compression, filter, interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
