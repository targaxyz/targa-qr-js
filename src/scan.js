// The search: an ordered list of preparations, each followed by the decoder,
// until the list or the time budget runs out.

import { decode } from "./decode.js";
import {
  IDENTITY,
  crop,
  edgeValue,
  invert,
  lightBox,
  localThreshold,
  longestSide,
  mapApply,
  mapScale,
  mapShift,
  mapThen,
  otsu,
  pad,
  range,
  resize,
  sharpen,
  stretch,
} from "./gray.js";

/**
 * No image is prepared or given to the decoder above this many pixels, so one
 * pass has a bounded cost whatever the options say.
 */
export const MAX_PASS_PIXELS = 4_500_000;

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

const WHOLE = { kind: "whole" };
const FULL = { kind: "full" };
const channel = (index) => ({ kind: "channel", index });

function pass(source, ops = []) {
  return { source, ops };
}

// The passes for an image, in the order they run: the cheap and likely ones
// first, so a tight budget is spent where it finds the most.
function plan(input, work, shrunk) {
  const channels = input.channels.map((_, i) => i);
  const side = longestSide(work);

  // Windows of the full-size image, enlarged where they are small: for codes
  // too small to read in the whole image. Each window overlaps its neighbours
  // by half, so a code on a seam is whole in another window.
  const size = shrunk ? side : Math.floor(side / 2);
  let regions = [];
  if (size >= 64) {
    const grow = Math.min(Math.max(side, 640), 1280);
    regions = windows(input.full.w, input.full.h, size).map((region) => pass(region, [["grow", grow]]));
  }

  const passes = [pass(WHOLE)];
  if (shrunk) {
    // What a plain decoder call would be given, where that is not too large;
    // then the windows, since in a large image a small code is the likeliest
    // reason for the first pass to find nothing.
    passes.push(pass(FULL));
    passes.push(pass(WHOLE, ["invert"]));
    passes.push(...regions);
    regions = [];
  } else {
    passes.push(pass(WHOLE, ["invert"]));
  }
  for (const c of channels) passes.push(pass(channel(c)));
  passes.push(pass(WHOLE, ["stretch"]));
  passes.push(pass(WHOLE, ["pad"]));
  passes.push(pass(WHOLE, ["lightBox"]));
  passes.push(pass(WHOLE, ["otsu"]));
  if (side <= 1000) passes.push(pass(WHOLE, [["scale", 2]]));
  if (side >= 240) passes.push(pass(WHOLE, [["scale", 0.5]]));
  passes.push(pass(WHOLE, ["sharpen"]));
  passes.push(pass(WHOLE, ["local"]));
  passes.push(pass(WHOLE, ["stretch", "invert"]));
  for (const c of channels) passes.push(pass(channel(c), ["invert"]));
  passes.push(pass(WHOLE, ["invert", "pad"]));
  passes.push(pass(WHOLE, ["invert", "lightBox"]));
  for (const c of channels) passes.push(pass(channel(c), ["stretch"]));
  if (side <= 1000) {
    passes.push(pass(WHOLE, [["scale", 2], "invert"]));
    passes.push(pass(WHOLE, ["sharpen", ["scale", 2]]));
  }
  if (side <= 500) {
    passes.push(pass(WHOLE, [["scale", 3]]));
    passes.push(pass(WHOLE, [["scale", 3], "sharpen"]));
    passes.push(pass(WHOLE, [["scale", 4], "otsu"]));
    passes.push(pass(WHOLE, [["scale", 4]]));
  }
  passes.push(...regions);
  return passes;
}

// Square windows of `size` pixels (less where the image is narrower) that
// cover a w by h image, each overlapping the next by half.
function windows(w, h, size) {
  const along = (length) => {
    const window = Math.min(size, length);
    const starts = [];
    for (let i = 0; ; i++) {
      const s = Math.floor((i * size) / 2);
      if (s + window >= length) break;
      starts.push(s);
    }
    starts.push(length - window);
    return [window, starts];
  };
  const [ww, xs] = along(w);
  const [wh, ys] = along(h);
  const regions = [];
  for (const y of ys) for (const x of xs) regions.push({ kind: "region", x, y, w: ww, h: wh });
  return regions;
}

// Builds the image for one pass. Null when the pass would repeat an earlier
// one (nothing to stretch, say) or be too large.
function prepare(p, input, work, toFull, shrunk) {
  const steps = [];
  const add = (step) => {
    if (!steps.includes(step)) steps.push(step);
  };
  let image;
  let map;
  const source = p.source;
  if (source.kind === "whole") {
    image = work;
    map = toFull;
  } else if (source.kind === "full") {
    if (input.full.px.length > MAX_PASS_PIXELS) return null;
    image = input.full;
    map = IDENTITY;
  } else if (source.kind === "channel") {
    add("colour_channel");
    image = input.channels[source.index];
    if (!image) return null;
    map = mapScale(input.full.w / image.w, input.full.h / image.h);
  } else {
    add("cropped_region");
    const w = Math.min(source.w, input.full.w - source.x);
    const h = Math.min(source.h, input.full.h - source.y);
    image = crop(input.full, source.x, source.y, w, h);
    map = mapShift(source.x, source.y);
  }
  if (shrunk && (source.kind === "whole" || source.kind === "channel")) add("downscaled");
  for (const op of p.ops) {
    const current = image;
    const name = Array.isArray(op) ? op[0] : op;
    if (name === "invert") {
      add("inverted");
      image = invert(current);
    } else if (name === "stretch") {
      add("contrast_stretched");
      image = stretch(current);
      if (!image) return null;
    } else if (name === "otsu") {
      add("thresholded");
      image = otsu(current);
    } else if (name === "local") {
      add("thresholded");
      image = localThreshold(current);
    } else if (name === "sharpen") {
      add("sharpened");
      image = sharpen(current, Math.min(Math.max(Math.floor(longestSide(current) / 200), 1), 4));
    } else if (name === "pad") {
      add("quiet_zone_added");
      const border = Math.min(Math.max(Math.floor(longestSide(current) / 8), 8), 64);
      map = mapThen(map, mapShift(-border, -border));
      // A light border for a dark code; after an inversion the code is dark
      // too, so the border is always the light side.
      const [low, high] = range(current);
      const edge = edgeValue(current);
      const fill = edge * 2 > low + high ? edge : high;
      image = pad(current, border, fill);
    } else if (name === "lightBox") {
      const box = lightBox(current);
      if (!box) return null;
      const [x, y, w, h] = box;
      add("cropped_region");
      add("quiet_zone_added");
      const border = Math.min(Math.max(Math.floor(Math.max(w, h) / 8), 8), 64);
      map = mapThen(map, mapShift(x - border, y - border));
      const high = range(current)[1];
      image = pad(crop(current, x, y, w, h), border, high);
    } else {
      // "scale" by a factor, or "grow" so the longest side is this long.
      const grow = name === "grow";
      const factor = grow ? Math.min(op[1] / longestSide(current), 4) : op[1];
      if (factor <= 1 && grow) continue;
      const w = Math.max(Math.floor(current.w * factor), 1);
      const h = Math.max(Math.floor(current.h * factor), 1);
      if (w * h > MAX_PASS_PIXELS) return null;
      add(factor > 1 ? "upscaled" : "downscaled");
      map = mapThen(map, mapScale(current.w / w, current.h / h));
      image = resize(current, w, h);
    }
  }
  if (steps.length === 0) steps.push("decoded_directly");
  return { image, map, steps };
}

/**
 * The size at which an image is searched whole: its own, or smaller when a
 * side is over maxSide or the image is over MAX_PASS_PIXELS.
 */
export function workSize(w, h, maxSide) {
  const side = Math.max(w, h);
  const bySide = Math.min(Math.max(maxSide, 64) / side, 1);
  const byPixels = Math.min(Math.sqrt(MAX_PASS_PIXELS / (w * h)), 1);
  const factor = Math.min(bySide, byPixels);
  if (factor >= 1) return [w, h];
  return [Math.max(Math.floor(w * factor), 1), Math.max(Math.floor(h * factor), 1)];
}

/**
 * Runs the search on a prepared input: { full: Gray, channels: Gray[] }.
 * `makeCode(payload, bounds, steps)` builds a QrCode. Returns the report
 * fields without the findings.
 */
export async function search(input, options, start, makeCode) {
  const { w, h } = input.full;
  const [ww, wh] = workSize(w, h, options.maxSide);
  const shrunk = ww !== w || wh !== h;
  const work = shrunk ? resize(input.full, ww, wh) : input.full;
  const toFull = shrunk ? mapScale(w / ww, h / wh) : IDENTITY;

  const deadline = start + options.timeBudget;
  const codes = [];
  let passes = 0;
  let timedOut = false;
  for (const p of plan(input, work, shrunk)) {
    if (codes.length >= options.maxCodes) break;
    // The first pass always runs: a call with no time left still looks once.
    if (passes > 0 && now() >= deadline) {
      timedOut = true;
      break;
    }
    const prepared = prepare(p, input, work, toFull, shrunk);
    if (!prepared) continue;
    passes++;
    // More than is still wanted, since some will be codes already known.
    const wanted = options.maxCodes + codes.length;
    const found = await decode(prepared.image, wanted);
    for (const raw of found) {
      const bounds = raw.corners.map(([cx, cy]) => {
        const [x, y] = mapApply(prepared.map, cx, cy);
        return [clamp(Math.round(x), 0, w - 1), clamp(Math.round(y), 0, h - 1)];
      });
      const code = makeCode(raw.payload, bounds, prepared.steps.slice());
      if (codes.length < options.maxCodes && !codes.some((known) => sameCode(known, code))) {
        codes.push(code);
      }
    }
  }
  return { codes, timedOut, passes };
}

function clamp(v, low, high) {
  return v < low ? low : v > high ? high : v;
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Two reads of one printed code: the same payload in overlapping places. The
// same payload printed twice, apart, stays two codes.
function sameCode(a, b) {
  if (!equalBytes(a.payload, b.payload)) return false;
  const [ax, ay, aw, ah] = a.rect();
  const [bx, by, bw, bh] = b.rect();
  const reach = Math.max(Math.max(aw, ah, bw, bh) / 2, 4);
  return Math.abs(ax + aw / 2 - (bx + bw / 2)) < reach && Math.abs(ay + ah / 2 - (by + bh / 2)) < reach;
}

export { now };
