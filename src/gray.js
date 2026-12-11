// Grey images and the preparations applied to them before the decoder runs.
// Every function here is plain arithmetic on bytes: no decoder, no file
// format, and nothing that can fail on any size the callers pass.
//
// A grey image is { w, h, px }: one byte per pixel, row by row, in a Uint8Array.

/** @returns {{ w: number, h: number, px: Uint8Array }} */
export function gray(w, h, px) {
  return { w, h, px };
}

// Where a pixel of a prepared image sits in the original one:
// x' = m[0] x + m[1] y + m[2], y' = m[3] x + m[4] y + m[5].
export const IDENTITY = Object.freeze([1, 0, 0, 0, 1, 0]);

export function mapApply(m, x, y) {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

// The map for an image made from this one by `inner`, where `inner` takes the
// new image's coordinates to this image's.
export function mapThen(a, b) {
  return [
    a[0] * b[0] + a[1] * b[3],
    a[0] * b[1] + a[1] * b[4],
    a[0] * b[2] + a[1] * b[5] + a[2],
    a[3] * b[0] + a[4] * b[3],
    a[3] * b[1] + a[4] * b[4],
    a[3] * b[2] + a[4] * b[5] + a[5],
  ];
}

export function mapScale(sx, sy) {
  return [sx, 0, 0, 0, sy, 0];
}

export function mapShift(dx, dy) {
  return [1, 0, dx, 0, 1, dy];
}

export function longestSide(g) {
  return Math.max(g.w, g.h);
}

export function invert(g) {
  const px = new Uint8Array(g.px.length);
  for (let i = 0; i < px.length; i++) px[i] = 255 - g.px[i];
  return gray(g.w, g.h, px);
}

function histogram(px) {
  const counts = new Float64Array(256);
  for (let i = 0; i < px.length; i++) counts[px[i]]++;
  return counts;
}

/** The grey values below which 1% and 99% of the pixels lie: [low, high]. */
export function range(g) {
  const counts = histogram(g.px);
  const cut = Math.floor(g.px.length / 100);
  let low = 0;
  let high = 255;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += counts[v];
    if (seen > cut) {
      low = v;
      break;
    }
  }
  seen = 0;
  for (let v = 255; v >= 0; v--) {
    seen += counts[v];
    if (seen > cut) {
      high = v;
      break;
    }
  }
  return [low, Math.max(high, low)];
}

/**
 * Spreads the grey values over the whole range. Null when the image already
 * uses the whole range or is flat, so the pass would add nothing.
 */
export function stretch(g) {
  const [low, high] = range(g);
  if (high - low < 3 || (low <= 12 && high >= 243)) return null;
  const span = high - low;
  const table = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const above = Math.min(Math.max(v - low, 0), span);
    table[v] = Math.floor((above * 255) / span);
  }
  const px = new Uint8Array(g.px.length);
  for (let i = 0; i < px.length; i++) px[i] = table[g.px[i]];
  return gray(g.w, g.h, px);
}

/**
 * Black and white by one threshold for the whole image, chosen by Otsu's
 * method (the split that separates the two groups of grey values best).
 */
export function otsu(g) {
  const counts = histogram(g.px);
  const total = g.px.length;
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * counts[v];
  let below = 0;
  let sumBelow = 0;
  let best = -1;
  let threshold = 127;
  for (let v = 0; v < 256; v++) {
    below += counts[v];
    sumBelow += v * counts[v];
    const above = total - below;
    if (below === 0 || above === 0) continue;
    const gap = sumBelow / below - (sum - sumBelow) / above;
    const between = below * above * gap * gap;
    if (between > best) {
      best = between;
      threshold = v;
    }
  }
  const px = new Uint8Array(g.px.length);
  for (let i = 0; i < px.length; i++) px[i] = g.px[i] <= threshold ? 0 : 255;
  return gray(g.w, g.h, px);
}

// Sums of all pixels above and left of each point, for box averages. They fit
// in 32 bits for the sizes the passes use (at most scan.MAX_PASS_PIXELS).
function integral(g) {
  const stride = g.w + 1;
  const sums = new Uint32Array(stride * (g.h + 1));
  for (let y = 0; y < g.h; y++) {
    let row = 0;
    for (let x = 0; x < g.w; x++) {
      row += g.px[y * g.w + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  return sums;
}

/** The average of the square of pixels within `radius` of each pixel. */
export function boxBlur(g, radius) {
  const sums = integral(g);
  const stride = g.w + 1;
  const px = new Uint8Array(g.px.length);
  let i = 0;
  for (let y = 0; y < g.h; y++) {
    const y0 = Math.max(y - radius, 0);
    const y1 = Math.min(y + radius + 1, g.h);
    for (let x = 0; x < g.w; x++) {
      const x0 = Math.max(x - radius, 0);
      const x1 = Math.min(x + radius + 1, g.w);
      const sum = sums[y1 * stride + x1] - sums[y0 * stride + x1] - (sums[y1 * stride + x0] - sums[y0 * stride + x0]);
      px[i++] = Math.floor(sum / ((x1 - x0) * (y1 - y0)));
    }
  }
  return gray(g.w, g.h, px);
}

/**
 * Black and white by comparing each pixel with the average around it, which
 * copes with uneven light where one threshold cannot.
 */
export function localThreshold(g) {
  const [low, high] = range(g);
  const margin = Math.max(Math.trunc((high - low) / 10), 1);
  const radius = Math.max(Math.floor(Math.min(g.w, g.h) / 16), 6);
  const average = boxBlur(g, radius).px;
  const px = new Uint8Array(g.px.length);
  for (let i = 0; i < px.length; i++) px[i] = g.px[i] < average[i] - margin ? 0 : 255;
  return gray(g.w, g.h, px);
}

/** Makes edges crisper: adds back the difference from a blurred copy. */
export function sharpen(g, radius) {
  const soft = boxBlur(boxBlur(g, radius), radius).px;
  const px = new Uint8Array(g.px.length);
  for (let i = 0; i < px.length; i++) {
    const p = g.px[i];
    px[i] = Math.min(Math.max(p + 2 * (p - soft[i]), 0), 255);
  }
  return gray(g.w, g.h, px);
}

/** A copy with `border` pixels of `value` on every side. */
export function pad(g, border, value) {
  const w = g.w + 2 * border;
  const h = g.h + 2 * border;
  const px = new Uint8Array(w * h).fill(value);
  for (let y = 0; y < g.h; y++) {
    px.set(g.px.subarray(y * g.w, (y + 1) * g.w), (y + border) * w + border);
  }
  return gray(w, h, px);
}

/** The most common grey value on the image's outer edge (the median). */
export function edgeValue(g) {
  const counts = new Uint32Array(256);
  for (let x = 0; x < g.w; x++) {
    counts[g.px[x]]++;
    counts[g.px[(g.h - 1) * g.w + x]]++;
  }
  for (let y = 0; y < g.h; y++) {
    counts[g.px[y * g.w]]++;
    counts[g.px[y * g.w + g.w - 1]]++;
  }
  let total = 0;
  for (let v = 0; v < 256; v++) total += counts[v];
  const half = Math.floor(total / 2);
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += counts[v];
    if (seen > half) return v;
  }
  return 255;
}

/**
 * The box around the light part of an image that is dark around it:
 * [left, top, width, height]. Null when the light part reaches the image's
 * edge all round or is too small to hold a code.
 */
export function lightBox(g) {
  const binary = otsu(g).px;
  const columns = new Uint32Array(g.w);
  const rows = new Uint32Array(g.h);
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      if (binary[y * g.w + x] !== 0) {
        columns[x]++;
        rows[y]++;
      }
    }
  }
  // A line belongs to the box when a few percent of it is light.
  const span = (counts, across) => {
    const enough = Math.max(Math.floor(across / 40), 2);
    let first = -1;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] >= enough) {
        first = i;
        break;
      }
    }
    if (first < 0) return null;
    let last = first;
    for (let i = counts.length - 1; i >= 0; i--) {
      if (counts[i] >= enough) {
        last = i;
        break;
      }
    }
    return [first, last + 1 - first];
  };
  const xs = span(columns, g.h);
  if (!xs) return null;
  const ys = span(rows, g.w);
  if (!ys) return null;
  const [x, w] = xs;
  const [y, h] = ys;
  const whole = w === g.w && h === g.h;
  return !whole && w >= 21 && h >= 21 ? [x, y, w, h] : null;
}

/** The part of the image starting at (x, y), w by h pixels, inside the image. */
export function crop(g, x, y, w, h) {
  const px = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    const at = (y + row) * g.w + x;
    px.set(g.px.subarray(at, at + w), row * w);
  }
  return gray(w, h, px);
}

/**
 * Resizes to w by h: averages blocks of pixels when shrinking, interpolates
 * between neighbours when growing.
 */
export function resize(g, w, h) {
  w = Math.max(w, 1);
  h = Math.max(h, 1);
  const px = new Uint8Array(w * h);
  if (w <= g.w && h <= g.h) {
    // Each new pixel is the average of the block of old ones it covers. The
    // blocks split the old columns and rows between them, so every old
    // pixel is added to exactly one sum.
    const columnOf = new Int32Array(g.w);
    const widths = new Int32Array(w);
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * g.w) / w);
      const x1 = Math.min(Math.max(Math.floor(((x + 1) * g.w) / w), x0 + 1), g.w);
      widths[x] = x1 - x0;
      for (let k = x0; k < x1; k++) columnOf[k] = x;
    }
    // Sums fit in 32 bits: a block is at most (old side / new side) squared
    // pixels, and the callers shrink by far less than 4096 on a side.
    const sums = new Uint32Array(w);
    const src = g.px;
    let i = 0;
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * g.h) / h);
      const y1 = Math.min(Math.max(Math.floor(((y + 1) * g.h) / h), y0 + 1), g.h);
      sums.fill(0);
      for (let row = y0; row < y1; row++) {
        const base = row * g.w;
        for (let k = 0; k < g.w; k++) sums[columnOf[k]] += src[base + k];
      }
      const rows = y1 - y0;
      for (let x = 0; x < w; x++) px[i++] = (sums[x] / (widths[x] * rows)) | 0;
    }
  } else {
    const sx = g.w / w;
    const sy = g.h / h;
    let i = 0;
    for (let y = 0; y < h; y++) {
      const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), g.h - 1);
      const y0 = Math.trunc(fy);
      const y1 = Math.min(y0 + 1, g.h - 1);
      const ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(Math.max((x + 0.5) * sx - 0.5, 0), g.w - 1);
        const x0 = Math.trunc(fx);
        const x1 = Math.min(x0 + 1, g.w - 1);
        const tx = fx - x0;
        const top = g.px[y0 * g.w + x0] * (1 - tx) + g.px[y0 * g.w + x1] * tx;
        const bottom = g.px[y1 * g.w + x0] * (1 - tx) + g.px[y1 * g.w + x1] * tx;
        px[i++] = Math.trunc(top * (1 - ty) + bottom * ty + 0.5);
      }
    }
  }
  return gray(w, h, px);
}
