/**
 * Where every particle of the hero lives when it is at rest.
 *
 * The illustration is sampled from two images made offline from the source
 * artwork (see docs/13, "The overview hero"):
 *
 *   /hero/blood-donation.webp          the artwork on transparency: colour
 *   /hero/blood-donation-regions.png   R = region tag, G = a position within it
 *
 * Sampling is a jittered grid, not random draws. Random positions clump and
 * leave holes, and the eye reads both as blur; a grid with a little jitter
 * covers the shape evenly, so the picture stays sharp while still being made
 * of points. The heading is rasterised from the live DOM — the same font,
 * size and position as the real `<h1>` underneath — and sampled the same way.
 *
 * Nothing here is clinical. It is decoration, and it is drawn from a picture.
 */

/** Region tags, as written into the region map's red channel. */
export const TAG = {
  body: 1,
  heart: 2,
  /** Blood in the bag. Param: depth below the surface, 0 at the surface. */
  blood: 3,
  /** The line. Param: distance along it, 0 at the wrist, 1 at the bag. */
  tube: 4,
  port: 5,
  floor: 6,
  text: 7,
  dust: 8,
} as const;

/** Floats per particle: x, y, r, g, b, seed ×3, tag, param. */
export const STRIDE = 10;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ParticleCloud {
  readonly data: Float32Array;
  readonly count: number;
  /** The illustration's box on the canvas, in CSS pixels. */
  readonly art: Rect;
  /** Centre of the heart, for its beat; null if the artwork has none. */
  readonly heart: { readonly x: number; readonly y: number } | null;
}

/** One line of the heading, as laid out in the DOM. */
export interface HeadingLine {
  readonly text: string;
  /** A canvas `font` string. */
  readonly font: string;
  readonly letterSpacing: string;
  /** Left edge and baseline, in canvas CSS pixels. */
  readonly x: number;
  readonly baseline: number;
  readonly colour: readonly [number, number, number];
}

/** Deterministic, so a resize redraws the same picture rather than a new one. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Builder {
  private buf: Float32Array;
  count = 0;

  constructor(capacity: number) {
    this.buf = new Float32Array(Math.max(1024, capacity) * STRIDE);
  }

  add(
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    random: () => number,
    tag: number,
    param: number,
  ): void {
    if ((this.count + 1) * STRIDE > this.buf.length) {
      const next = new Float32Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    const o = this.count * STRIDE;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    this.buf[o + 2] = r;
    this.buf[o + 3] = g;
    this.buf[o + 4] = b;
    this.buf[o + 5] = random();
    this.buf[o + 6] = random();
    this.buf[o + 7] = random();
    this.buf[o + 8] = tag;
    this.buf[o + 9] = param;
    this.count++;
  }

  finish(): Float32Array {
    return this.buf.subarray(0, this.count * STRIDE);
  }
}

/** The artwork's box inside its slot: contained, centred, never upscaled past `maxScale`. */
export function fitArt(slot: Rect, naturalW: number, naturalH: number, maxScale = 1): Rect {
  const scale = Math.min(slot.w / naturalW, slot.h / naturalH, maxScale);
  const w = naturalW * scale;
  const h = naturalH * scale;
  return { x: slot.x + (slot.w - w) / 2, y: slot.y + (slot.h - h) / 2, w, h };
}

/** Rasterises one heading line at `scale`× and returns its coverage mask. */
function rasterise(
  line: HeadingLine,
  scale: number,
): { mask: Uint8ClampedArray; x0: number; y0: number; w: number; h: number } | null {
  const probe = document.createElement('canvas').getContext('2d');
  if (probe === null) return null;
  probe.font = line.font;
  if ('letterSpacing' in probe) probe.letterSpacing = line.letterSpacing;
  const m = probe.measureText(line.text);
  const ascent = m.actualBoundingBoxAscent;
  const descent = m.actualBoundingBoxDescent;
  const pad = 4;
  const x0 = line.x - m.actualBoundingBoxLeft - pad;
  const y0 = line.baseline - ascent - pad;
  const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight + pad * 2;
  const h = ascent + descent + pad * 2;
  if (w <= 0 || h <= 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) return null;
  ctx.scale(scale, scale);
  ctx.font = line.font;
  if ('letterSpacing' in ctx) ctx.letterSpacing = line.letterSpacing;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  ctx.fillText(line.text, line.x - x0, line.baseline - y0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { mask: data, x0, y0, w: canvas.width, h: canvas.height };
}

export interface BuildOptions {
  readonly colour: ImageData;
  readonly regions: ImageData;
  readonly art: Rect;
  readonly heading: readonly HeadingLine[];
  readonly width: number;
  readonly height: number;
  /** Grid pitch for the artwork and the heading, in CSS pixels. */
  readonly spacing: number;
  readonly textSpacing: number;
  readonly dust: number;
}

export function buildCloud(o: BuildOptions): ParticleCloud {
  const random = seeded(20261129);
  const estimate = Math.ceil((o.art.w / o.spacing) * (o.art.h / o.spacing) * 0.62);
  const out = new Builder(estimate + 20000);

  // --- The illustration ---------------------------------------------------
  const cw = o.colour.width;
  const ch = o.colour.height;
  const rw = o.regions.width;
  const rh = o.regions.height;
  const colour = o.colour.data;
  const regions = o.regions.data;
  const sp = o.spacing;
  const jitter = sp * 0.45;
  let hx = 0;
  let hy = 0;
  let hn = 0;

  for (let gy = o.art.y + sp / 2; gy < o.art.y + o.art.h; gy += sp) {
    for (let gx = o.art.x + sp / 2; gx < o.art.x + o.art.w; gx += sp) {
      const x = gx + (random() - 0.5) * jitter;
      const y = gy + (random() - 0.5) * jitter;
      const u = (x - o.art.x) / o.art.w;
      const v = (y - o.art.y) / o.art.h;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;

      const k = (Math.floor(v * ch) * cw + Math.floor(u * cw)) * 4;
      if ((colour[k + 3] ?? 0) < 120) continue;
      const rk = (Math.floor(v * rh) * rw + Math.floor(u * rw)) * 4;
      const tag = regions[rk] ?? TAG.body;
      const param = (regions[rk + 1] ?? 0) / 255;

      out.add(
        x,
        y,
        (colour[k] ?? 0) / 255,
        (colour[k + 1] ?? 0) / 255,
        (colour[k + 2] ?? 0) / 255,
        random,
        tag === 0 ? TAG.body : tag,
        param,
      );
      if (tag === TAG.heart) {
        hx += x;
        hy += y;
        hn++;
      }
    }
  }

  // --- The heading --------------------------------------------------------
  const SCALE = 3;
  for (const line of o.heading) {
    const r = rasterise(line, SCALE);
    if (r === null) continue;
    const tsp = o.textSpacing;
    const tj = tsp * 0.4;
    const top = r.y0;
    const left = r.x0;
    const bottom = r.y0 + r.h / SCALE;
    const right = r.x0 + r.w / SCALE;
    for (let gy = top + tsp / 2; gy < bottom; gy += tsp) {
      for (let gx = left + tsp / 2; gx < right; gx += tsp) {
        const x = gx + (random() - 0.5) * tj;
        const y = gy + (random() - 0.5) * tj;
        const px = Math.floor((x - left) * SCALE);
        const py = Math.floor((y - top) * SCALE);
        if (px < 0 || py < 0 || px >= r.w || py >= r.h) continue;
        if ((r.mask[(py * r.w + px) * 4 + 3] ?? 0) < 128) continue;
        out.add(x, y, line.colour[0], line.colour[1], line.colour[2], random, TAG.text, 0);
      }
    }
  }

  // --- Motes: depth for everything else ----------------------------------
  for (let i = 0; i < o.dust; i++) {
    const cool = random() < 0.72;
    out.add(
      random() * o.width,
      random() * o.height,
      cool ? 0.4 : 0.85,
      cool ? 0.82 : 0.86,
      cool ? 0.95 : 0.92,
      random,
      TAG.dust,
      random(),
    );
  }

  const data = out.finish();
  return {
    data,
    count: data.length / STRIDE,
    art: o.art,
    heart: hn > 0 ? { x: hx / hn, y: hy / hn } : null,
  };
}

/** Loads an image and returns its pixels at natural size. */
export async function loadPixels(src: string): Promise<ImageData> {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) throw new Error('2D canvas unavailable');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
