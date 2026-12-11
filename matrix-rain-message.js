/**
 * matrix-rain-message.js — pure layout and schedule for writer-column messages
 * (SPEC-message-reveal-v3 §3.4, §3.5, §3.8, §3.9).
 *
 * No Three.js import and no DOM: unit tests run in Node. The canvas data
 * (letter advances, 12×12 dot rasters) comes from the caller.
 *
 * This module owns the JS copies of the writer formulas: writerHeadY,
 * writerCellY, latchWindow, and trailRows. The TSL copies in
 * matrix-rain-tsl.js cite these functions by name; keep both in step.
 */

import { DOT_FONT_COLS, DOT_FONT_ROWS, dotGlyph, hasDotGlyph } from './matrix-rain-dotfont.js';

// ── Constants ───────────────────────────────────────────────────────────────

/** Reference quad height factor: qH = uCellH · QUAD_H_FACTOR · s (`sY` in matrix-rain-tsl.js). */
export const QUAD_H_FACTOR = 2.2;
/** Row step factor: rs = uCellH · ROW_STEP_FACTOR (`cellStep` in matrix-rain-tsl.js, no jitter). */
export const ROW_STEP_FACTOR = 1.85;
/** Dot-form lane pitch in row units (visual tuning item, spec §8). */
export const DOT_PITCH = 1.25;
/** Largest number of mask rows one writer column holds. */
export const MASK_ROWS = 24;
/** Side length of the canvas dot raster for characters outside ASCII 32–126. */
export const DOT_RASTER_SIZE = 12;
/** Rows between dot-form lines. */
export const DOT_LINE_GAP = 2;
/** Most fit-loop iterations (spec §3.4.4). */
export const FIT_MAX_ITER = 8;
/** Fraction of the visible plane that the block may fill. */
export const FIT_FRACTION = 0.9;
/** Erase spread used by clearMessage({ exit: 'rain' }) (spec §3.9). */
export const RAIN_CLEAR_SPREAD = 0.3;
/** Dot-form write jitter in seconds (spec §3.8). */
export const DOT_JITTER = 0.15;
/** Texels per writer column in uMsgColTex. */
export const TEXELS_PER_COLUMN = 3;
/** Flag bit 0: latch-only column. */
export const FLAG_LATCH_ONLY = 1;
/** Flag bit 1: column not used by this message. */
export const FLAG_UNUSED = 2;

/** §4 schedule and layout defaults that this module applies. */
export const MESSAGE_DEFAULTS = Object.freeze({
  letterForm: 'glyph',
  layout: 'horizontal',
  xFrac: 0.5,
  yFrac: 0.5,
  glyphLetterHeight: 0.08,
  dotLetterHeight: 0.25,
  lineSpacing: 2,
  msgDepth: 5.0,
  cascade: 'left',
  exitCascade: 'random',
  revealDuration: 2.0,
  holdDuration: 4.0,
  releaseSpread: 0.6,
  writeSpeed: 4.0,
  minWriteSpeed: 0.1,
  anchor: 'world',
  font: 'bold 96px monospace',
  settleTime: 0.25,
  dotMutateHz: 2.0,
  boost: 2.0,
  dimBackdrop: 0.6,
  fadeDuration: 0.8,
});

/** Every showMessage option name in spec §4. Callers that forward options filter by it. */
export const MESSAGE_OPTION_KEYS = Object.freeze([
  'letterForm', 'layout', 'anchor', 'xFrac', 'yFrac', 'letterHeight', 'lineSpacing', 'msgDepth',
  'font', 'cascade', 'exitCascade', 'revealDuration', 'holdDuration', 'releaseSpread',
  'writeSpeed', 'settleTime', 'dotMutateHz', 'boost', 'dimBackdrop', 'exitGlitch', 'seed',
  'onHold', 'onComplete',
]);

// ── Hash and seed ───────────────────────────────────────────────────────────

/**
 * Deterministic hash of uint32 inputs to [0, 1). MurmurHash3 (x86, 32-bit)
 * over the input words, seed 0x9e3779b9. Owns every JS-side hash in §3.5 and §3.8.
 * @param {...number} ints - Integers; each is taken as uint32 (`>>> 0`)
 * @returns {number} Value in [0, 1)
 */
export function hash(...ints) {
  let h = 0x9e3779b9;
  for (const v of ints) {
    let k = Math.imul(v >>> 0, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  h ^= ints.length * 4;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Convert the `seed` option to a uint32 (spec §3.8).
 * @param {number|undefined} seed - Given seed, or undefined for a random one
 * @param {() => number} [rand=Math.random] - Random source for the default
 * @returns {number} uint32 seed
 */
export function normalizeSeed(seed, rand = Math.random) {
  if (seed === undefined || seed === null) return Math.floor(rand() * 4294967296) >>> 0;
  return Math.floor(seed) >>> 0;
}

// ── Text preparation ────────────────────────────────────────────────────────

const RTL_FIRST = 0x0590;
const RTL_LAST = 0x06ff;

/**
 * Split text into lines and reverse lines whose first strong character is
 * right-to-left (U+0590–U+06FF), for every charSet (spec §3.4).
 * @param {string|string[]} textOrLines - Text with '\n' breaks, or lines
 * @returns {string[][]} Lines as arrays of code points
 */
export function prepareLines(textOrLines) {
  const lines = Array.isArray(textOrLines) ? textOrLines.map(String) : String(textOrLines ?? '').split(/\r?\n/);
  return lines.map(line => {
    const chars = Array.from(line);
    const strong = chars.find(ch => /\p{L}/u.test(ch));
    const cp = strong?.codePointAt(0);
    return cp !== undefined && cp >= RTL_FIRST && cp <= RTL_LAST ? chars.reverse() : chars;
  });
}

/**
 * Return true for a character that takes a cell but draws nothing.
 * @param {string} ch - One character
 * @returns {boolean}
 */
export function isBlank(ch) {
  return /^\s$/u.test(ch);
}

/**
 * Unique non-blank characters in first-appearance order. The letter atlas
 * uses this order, so a character's index here is its atlas index.
 * @param {string[][]} lines - Prepared lines
 * @returns {string[]}
 */
export function uniqueChars(lines) {
  const seen = new Set();
  for (const line of lines) for (const ch of line) if (!isBlank(ch)) seen.add(ch);
  return [...seen];
}

// ── Message plane ───────────────────────────────────────────────────────────

/**
 * Screen-to-plane mapping for a vertical plane at horizontal distance
 * msgDepth in front of the camera (spec §3.3).
 * @param {object} cam
 * @param {number} cam.fovDeg - Vertical field of view in degrees
 * @param {number} cam.aspect - Width / height
 * @param {number} cam.pitch - Camera pitch in radians (positive = up)
 * @param {number} cam.camY - Camera world Y
 * @param {number} cam.msgDepth - Horizontal distance to the plane
 * @returns {{ phi: number, y: (v: number) => number, H: number, H0: number, W0: number,
 *   widthAtY: (Y: number) => number }}
 */
export function planeFrame({ fovDeg, aspect, pitch, camY, msgDepth }) {
  const half = (fovDeg * Math.PI) / 360;
  const lim = Math.PI / 2 - half - (5 * Math.PI) / 180;
  const phi = Math.max(-lim, Math.min(lim, pitch));
  const tanHalf = Math.tan(half);
  const y = v => camY + msgDepth * Math.tan(phi + Math.atan((1 - 2 * v) * tanHalf));
  const H0 = 2 * msgDepth * tanHalf;
  const W0 = H0 * aspect;
  const widthAtY = Y => {
    const beta = Math.atan((Y - camY) / msgDepth); // φ + α
    return (W0 * Math.cos(beta - phi)) / Math.cos(beta);
  };
  return { phi, y, H: y(0) - y(1), H0, W0, widthAtY };
}

// ── Grid builders ───────────────────────────────────────────────────────────
// A grid holds integer lane and row indices; the fit loop scales it.
// cell: { g: lane, j: row, c: non-blank char index, ch }

function charIndexMap(lines) {
  const map = [];
  let c = 0;
  for (const line of lines) map.push(line.map(ch => (isBlank(ch) ? -1 : c++)));
  return map;
}

function glyphGrid(lines, lineStep) {
  const idx = charIndexMap(lines);
  const N = Math.max(0, ...lines.map(l => l.length));
  const cells = [];
  const firstLane = [];
  lines.forEach((line, m) => {
    const off = Math.floor((N - line.length) / 2);
    line.forEach((ch, k) => {
      const c = idx[m][k];
      if (c < 0) return;
      cells.push({ g: off + k, j: m * lineStep, c, ch });
      firstLane[c] = off + k;
    });
  });
  const R = lines.length ? (lines.length - 1) * lineStep + 1 : 0;
  return { lanes: N, rows: R, cells, firstLane };
}

function verticalGrid(lines) {
  const idx = charIndexMap(lines);
  const cells = [];
  const firstLane = [];
  lines.forEach((line, m) => {
    line.forEach((ch, k) => {
      const c = idx[m][k];
      if (c < 0) return;
      cells.push({ g: m, j: k, c, ch });
      firstLane[c] = m;
    });
  });
  return { lanes: lines.length, rows: Math.max(0, ...lines.map(l => l.length)), cells, firstLane };
}

function dotLineLanes(nChars, cols) {
  return nChars > 0 ? nChars * cols + (nChars - 1) : 0;
}

function dotGrid(lines, bitmapOf, cols, rows) {
  const idx = charIndexMap(lines);
  const N = Math.max(0, ...lines.map(l => dotLineLanes(l.length, cols)));
  const cells = [];
  const firstLane = [];
  lines.forEach((line, m) => {
    const off = Math.floor((N - dotLineLanes(line.length, cols)) / 2);
    const base = m * (rows + DOT_LINE_GAP);
    line.forEach((ch, k) => {
      const c = idx[m][k];
      if (c < 0) return;
      const g0 = off + k * (cols + 1);
      firstLane[c] = g0;
      const bits = bitmapOf(ch);
      for (let r = 0; r < rows; r++) {
        for (let x = 0; x < cols; x++) {
          if ((bits[r] >> (cols - 1 - x)) & 1) cells.push({ g: g0 + x, j: base + r, c, ch });
        }
      }
    });
  });
  const R = lines.length ? lines.length * rows + (lines.length - 1) * DOT_LINE_GAP : 0;
  return { lanes: N, rows: R, cells, firstLane };
}

/** Writer column count of a grid: one per glyph cell, or one per dot lane with a lit dot. */
function columnCount(grid, form) {
  if (form === 'glyph') return grid.cells.length;
  return new Set(grid.cells.map(cell => cell.g)).size;
}

/** Remove the last non-blank character in reading order, and any blanks after it. */
function dropLastChar(lines) {
  const out = lines.map(l => l.slice());
  for (let m = out.length - 1; m >= 0; m--) {
    const line = out[m];
    while (line.length && isBlank(line[line.length - 1])) line.pop();
    if (line.length) {
      line.pop();
      while (line.length && isBlank(line[line.length - 1])) line.pop();
      return out;
    }
  }
  return out;
}

function hasContent(lines) {
  return lines.some(l => l.some(ch => !isBlank(ch)));
}

// ── Layout ──────────────────────────────────────────────────────────────────

/**
 * Lay out a message on the writer grid (spec §3.4).
 *
 * @param {string[][]} lines - Prepared lines (prepareLines)
 * @param {object} opts - §4 options: letterForm, layout, letterHeight, xFrac, yFrac, lineSpacing
 * @param {object} env - Camera and scene: fovDeg, aspect, pitch, camY, msgDepth, cellW, cellH,
 *   nRows, msgCapacity
 * @param {object} [canvas] - Canvas data
 * @param {Map<string, number>} [canvas.advances] - Glyph form: canvas advance per character, px
 * @param {number} [canvas.pxCellH] - Glyph form: letter atlas cell height, px
 * @param {Map<string, number[]>} [canvas.rasterDots] - Dot form: 12 rows of 12 bits per
 *   character (bit 11 = left) for text outside ASCII 32–126
 * @returns {object} Layout: { empty, form, layout, s, rowUnit, lanePitch, originY, Wfit, H,
 *   columns, firstLaneX, charCount, glyphChars, warnings }
 */
export function layoutMessage(lines, opts = {}, env, canvas = {}) {
  const warnings = [];
  const layout = opts.layout === 'vertical' ? 'vertical' : 'horizontal';
  let form = opts.letterForm === 'dot' ? 'dot' : 'glyph';
  let letterHeight = opts.letterHeight;
  if (layout === 'vertical' && form === 'dot') {
    warnings.push("showMessage: layout 'vertical' uses glyph form; letterForm 'dot' ignored");
    form = 'glyph';
  }
  if (letterHeight === undefined || letterHeight === null) {
    letterHeight = form === 'dot' ? MESSAGE_DEFAULTS.dotLetterHeight : MESSAGE_DEFAULTS.glyphLetterHeight;
  }
  const xFrac = opts.xFrac ?? MESSAGE_DEFAULTS.xFrac;
  const yFrac = opts.yFrac ?? MESSAGE_DEFAULTS.yFrac;
  const lineStep = Math.max(1, Math.round(opts.lineSpacing ?? MESSAGE_DEFAULTS.lineSpacing));

  const glyphChars = uniqueChars(lines);
  const glyphIndex = new Map(glyphChars.map((ch, i) => [ch, i]));
  const frame = planeFrame(env);
  const originY = frame.y(yFrac);
  const qH = env.cellH * QUAD_H_FACTOR;
  const rs = env.cellH * ROW_STEP_FACTOR;
  const sMin = frame.H / ((env.nRows - 2) * rs);

  const emptyResult = () => ({ empty: true, form, layout, warnings: [...warnings, 'showMessage: message has no characters to show'] });
  if (!hasContent(lines)) return emptyResult();

  // Dot bitmaps: the 5×7 font when every character is ASCII 32–126, else the 12×12 raster.
  let cols = 0;
  let rows = 0;
  let bitmapOf = null;
  if (form === 'dot') {
    const allAscii = lines.every(l => l.every(ch => hasDotGlyph(ch)));
    if (allAscii) {
      cols = DOT_FONT_COLS;
      rows = DOT_FONT_ROWS;
      bitmapOf = ch => dotGlyph(ch).bits;
    } else {
      cols = DOT_RASTER_SIZE;
      rows = DOT_RASTER_SIZE;
      const blank = new Array(DOT_RASTER_SIZE).fill(0);
      bitmapOf = ch => (isBlank(ch) ? blank : (canvas.rasterDots?.get(ch) ?? blank));
    }
  }

  const buildGrid = ls => {
    if (layout === 'vertical') return verticalGrid(ls);
    if (form === 'dot') return dotGrid(ls, bitmapOf, cols, rows);
    return glyphGrid(ls, lineStep);
  };

  // Pre-fit drops: dot lines past the mask, then characters past msgCapacity.
  let dropped = false;
  let work = lines.map(l => l.slice());
  if (form === 'dot') {
    const maxLines = Math.floor((MASK_ROWS + DOT_LINE_GAP) / (rows + DOT_LINE_GAP));
    if (work.length > maxLines) {
      work = work.slice(0, maxLines);
      dropped = true;
    }
  }
  while (hasContent(work) && columnCount(buildGrid(work), form) > env.msgCapacity) {
    work = dropLastChar(work);
    dropped = true;
  }
  if (!hasContent(work)) return emptyResult();

  // Scale from letterHeight.
  let maxAdvance = 0;
  if (form === 'glyph') {
    for (const line of work) for (const ch of line) maxAdvance = Math.max(maxAdvance, canvas.advances?.get(ch) ?? 0);
    if (!(maxAdvance > 0)) maxAdvance = canvas.pxCellH ?? 1;
  }
  let s = form === 'dot' ? (letterHeight * frame.H0) / (rows * rs) : (letterHeight * frame.H0) / qH;
  const pitchOf = sc => (form === 'dot' ? DOT_PITCH * sc * rs : (maxAdvance * sc * qH) / canvas.pxCellH);

  // Steps (1)–(3): place at s with the block centred at X = 0, shift into the view, measure Wfit.
  const place = (grid, sc) => {
    const u = sc * rs;
    const P = pitchOf(sc);
    const height = grid.rows * u;
    const width = grid.lanes * P;
    let shiftY = 0;
    const top = height / 2;
    const yTop = frame.y(0) - originY;
    const yBot = frame.y(1) - originY;
    if (-top + shiftY < yBot) shiftY = yBot + top;
    if (top + shiftY > yTop) shiftY = yTop - top;
    const Wfit = Math.min(frame.widthAtY(originY + top + shiftY), frame.widthAtY(originY - top + shiftY));
    return { u, P, width, height, shiftY, Wfit };
  };
  const fits = pl => pl.width <= FIT_FRACTION * pl.Wfit && pl.height <= FIT_FRACTION * frame.H;

  s = Math.max(sMin, s);
  let grid = buildGrid(work);
  let pl = place(grid, s);
  for (let iter = 1; iter < FIT_MAX_ITER && !fits(pl); iter++) {
    const next = Math.max(sMin, s * Math.min((FIT_FRACTION * pl.Wfit) / pl.width, (FIT_FRACTION * frame.H) / pl.height));
    if (next >= s) break;
    s = next;
    pl = place(grid, s);
  }

  if (!fits(pl)) {
    const maxLanes = Math.floor((FIT_FRACTION * pl.Wfit) / pl.P + 1e-9);
    const maxRows = Math.floor((FIT_FRACTION * frame.H) / pl.u + 1e-9);
    if (layout === 'vertical') {
      work = work.slice(0, maxLanes).map(l => l.slice(0, maxRows));
    } else if (form === 'dot') {
      const maxChars = Math.floor((maxLanes + 1) / (cols + 1));
      const maxLines = Math.floor((maxRows + DOT_LINE_GAP) / (rows + DOT_LINE_GAP));
      work = work.slice(0, maxLines).map(l => l.slice(0, maxChars));
    } else {
      const maxLines = Math.floor((maxRows - 1) / lineStep) + 1;
      work = work.slice(0, Math.max(0, maxLines)).map(l => l.slice(0, maxLanes));
    }
    dropped = true;
    if (!hasContent(work)) return emptyResult();
    grid = buildGrid(work);
    pl = place(grid, s);
  }
  if (dropped) warnings.push('showMessage: message too large; characters dropped to fit');

  // xFrac offset, then keep the block inside ±Wfit / 2.
  let shiftX = (xFrac - 0.5) * pl.Wfit;
  const halfW = pl.width / 2;
  if (shiftX + halfW > pl.Wfit / 2) shiftX = pl.Wfit / 2 - halfW;
  if (shiftX - halfW < -pl.Wfit / 2) shiftX = -pl.Wfit / 2 + halfW;

  const laneX = g => (g + 0.5 - grid.lanes / 2) * pl.P + shiftX;
  const rowY = j => ((grid.rows - 1) / 2 - j) * pl.u + pl.shiftY;
  const yTopLocal = frame.y(0) - originY;
  const r0Of = topY => Math.ceil((yTopLocal - topY) / pl.u - 1e-9);

  // Columns: lanes left to right; within a lane the head column first.
  const byLane = new Map();
  for (const cell of grid.cells) {
    if (!byLane.has(cell.g)) byLane.set(cell.g, []);
    byLane.get(cell.g).push(cell);
  }
  const laneIds = [...byLane.keys()].sort((a, b) => a - b);
  const columns = [];
  laneIds.forEach((g, laneIdx) => {
    const cells = byLane.get(g).sort((a, b) => a.j - b.j);
    const laneChar = cells[0].c; // topmost character with a letter or lit dot in the lane
    if (form === 'dot') {
      let mask = 0;
      for (const cell of cells) mask |= 1 << cell.j;
      const topY = rowY(0);
      columns.push({ lane: g, laneIdx, laneX: laneX(g), topY, mask, glyph: -1, latchOnly: false, laneChar, r0: r0Of(topY) });
    } else {
      cells.forEach((cell, n) => {
        const topY = rowY(cell.j);
        columns.push({
          lane: g, laneIdx, laneX: laneX(g), topY, mask: 1, glyph: glyphIndex.get(cell.ch),
          latchOnly: n > 0, laneChar, r0: r0Of(topY),
        });
      });
    }
  });

  const charCount = grid.firstLane.length;
  const firstLaneX = grid.firstLane.map(g => (g === undefined ? undefined : laneX(g)));

  return {
    empty: false, form, layout, s, rowUnit: pl.u, lanePitch: pl.P, originY, Wfit: pl.Wfit, H: frame.H,
    yTopLocal, yBottomLocal: frame.y(1) - originY, width: pl.width, height: pl.height,
    columns, firstLaneX, charCount, glyphChars, warnings,
  };
}

// ── Schedule ────────────────────────────────────────────────────────────────

/**
 * Return the trail length in rows for a trail decay rate. Same bound as the
 * rain trail-window cull (matrix-rain-tsl.js `maxVisible`).
 * @param {number} trail - Per-row decay rate
 * @param {number} nRows - Rows per column
 * @returns {number}
 */
export function trailRows(trail, nRows) {
  return Math.min(4.42 / trail, 1.2 * nRows);
}

/**
 * World Y of a writer head at time t. TSL copy: writer branch in matrix-rain-tsl.js.
 * @param {number} originY - Plane origin Y
 * @param {number} topY - Plane-local Y of mask row 0
 * @param {number} tHead - Time the head passes mask row 0 (tWrite or tErase)
 * @param {number} speed - World units/s
 * @param {number} t - Message clock
 * @returns {number}
 */
export function writerHeadY(originY, topY, tHead, speed, t) {
  return originY + topY + (tHead - t) * speed;
}

/**
 * World Y of writer grid row r. TSL copy: writer branch in matrix-rain-tsl.js.
 * @param {number} originY - Plane origin Y
 * @param {number} topY - Plane-local Y of mask row 0
 * @param {number} r0 - Grid row of mask row 0
 * @param {number} r - Grid row
 * @param {number} rowUnit - rs · scale
 * @returns {number}
 */
export function writerCellY(originY, topY, r0, r, rowUnit) {
  return originY + topY + (r0 - r) * rowUnit;
}

/**
 * Latch window [start, end) of mask row k. TSL copy: writer branch in matrix-rain-tsl.js.
 * @param {number} tWrite - Write head time at mask row 0
 * @param {number} tErase - Erase head time at mask row 0
 * @param {number} k - Mask row
 * @param {number} rowUnit - rs · scale
 * @param {number} speed - World units/s
 * @returns {[number, number]}
 */
export function latchWindow(tWrite, tErase, k, rowUnit, speed) {
  const d = (k * rowUnit) / speed;
  return [tWrite + d, tErase + d];
}

function cascadeOrder(mode, u, seed, c, randomTag) {
  switch (mode) {
    case 'right': return 1 - u;
    case 'center-out': return Math.abs(u - 0.5) * 2;
    case 'random':
    case 'rain': return randomTag === undefined ? hash(seed, c) : hash(seed, c, randomTag);
    case 'left':
    default: return u;
  }
}

function maskRowsOf(mask) {
  const rows = [];
  for (let k = 0; k < MASK_ROWS; k++) if ((mask >>> k) & 1) rows.push(k);
  return rows;
}

function endTime(col) {
  return col.tErase + col.tailTime;
}

/**
 * Compute every time once at show time (spec §3.8).
 *
 * @param {object} lay - layoutMessage result (not empty)
 * @param {object} opts - §4 options: cascade, exitCascade, revealDuration, holdDuration,
 *   releaseSpread, writeSpeed
 * @param {object} p
 * @param {number} p.t0 - Message clock at show time
 * @param {number} p.seed - uint32 seed (normalizeSeed)
 * @param {number} p.trailMin - Trail bound after clampTrailRange
 * @param {number} p.trailMax - Trail bound after clampTrailRange
 * @param {number} p.nRows - Rows per column
 * @returns {{ columns: object[], t0: number, tHold: number, holdDuration: number, tEnd: number }}
 */
export function buildSchedule(lay, opts, { t0, seed, trailMin, trailMax, nRows }) {
  const writeSpeed = Math.max(MESSAGE_DEFAULTS.minWriteSpeed, opts.writeSpeed ?? MESSAGE_DEFAULTS.writeSpeed);
  const revealDuration = Math.max(0, opts.revealDuration ?? MESSAGE_DEFAULTS.revealDuration);
  const holdDuration = Math.max(0, opts.holdDuration ?? MESSAGE_DEFAULTS.holdDuration);
  const releaseSpread = Math.max(0, opts.releaseSpread ?? MESSAGE_DEFAULTS.releaseSpread);
  const cascade = opts.cascade ?? MESSAGE_DEFAULTS.cascade;
  const exitCascade = opts.exitCascade ?? MESSAGE_DEFAULTS.exitCascade;

  // Per-character order, exit order, and speed.
  const xs = lay.firstLaneX.filter(x => x !== undefined);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const uOf = x => (xs.length < 2 || xMax === xMin ? 0.5 : (x - xMin) / (xMax - xMin));
  const charOrder = [];
  const charExit = [];
  const charSpeed = [];
  lay.firstLaneX.forEach((x, c) => {
    if (x === undefined) return;
    const u = uOf(x);
    charOrder[c] = cascadeOrder(cascade, u, seed, c);
    charExit[c] = cascadeOrder(exitCascade, u, seed, c, 4);
    charSpeed[c] = cascade === 'rain' ? writeSpeed * (0.8 + 0.4 * hash(seed, c, 1)) : writeSpeed;
  });

  const rowUnit = lay.rowUnit;
  const yTop = lay.yTopLocal;
  let headLane = -1;
  let headTrail = 0;
  const columns = lay.columns.map((col, slot) => {
    const c = col.laneChar;
    const speed = charSpeed[c];
    if (!col.latchOnly) headLane++;
    const jitter = lay.form === 'dot' ? DOT_JITTER * hash(seed, headLane, 5) : 0;
    const fall = (yTop - col.topY) / speed;
    const tWrite = t0 + fall + Math.min(charOrder[c] * revealDuration + jitter, revealDuration);
    const trail = col.latchOnly ? headTrail : trailMin + hash(seed, slot, 2) * (trailMax - trailMin);
    if (!col.latchOnly) headTrail = trail;
    const tailTime = (col.topY - lay.yBottomLocal + trailRows(trail, nRows) * rowUnit) / speed;
    return {
      ...col, slot, speed, scale: lay.s, fall, tWrite, orderExit: charExit[c], trail, tailTime,
      colSeed: hash(seed, slot, 3), flags: col.latchOnly ? FLAG_LATCH_ONLY : 0,
    };
  });

  let tHold = t0;
  for (const col of columns) {
    for (const k of maskRowsOf(col.mask)) tHold = Math.max(tHold, col.tWrite + (k * rowUnit) / col.speed);
  }
  for (const col of columns) col.tErase = tHold + holdDuration + col.fall + col.orderExit * releaseSpread;
  const tEnd = columns.length ? Math.max(...columns.map(endTime)) : t0;

  return { columns, t0, tHold, holdDuration, tEnd, rowUnit };
}

/**
 * Apply clearMessage({ exit: 'rain' }) to a schedule in place (spec §3.9).
 * A column whose write head has not entered the view becomes unused; every
 * other column gets an erase head that enters from y(0) now.
 * @param {object} sched - buildSchedule result
 * @param {number} now - Message clock
 * @returns {object} The same schedule
 */
export function applyRainClear(sched, now) {
  let tEnd = -Infinity;
  let used = 0;
  for (const col of sched.columns) {
    if (col.flags & FLAG_UNUSED) continue;
    if (col.tWrite - col.fall > now) {
      col.flags |= FLAG_UNUSED;
      continue;
    }
    col.tErase = Math.min(col.tErase, now + col.fall + col.orderExit * RAIN_CLEAR_SPREAD);
    tEnd = Math.max(tEnd, endTime(col));
    used++;
  }
  sched.tEnd = Math.min(sched.tEnd, used ? tEnd : now);
  return sched;
}

/**
 * Pack a schedule into uMsgColTex data: width 3, height capacity, RGBA float
 * (spec §3.5). Slots past the schedule get flag bit 1.
 * @param {object[]} columns - buildSchedule columns, slot order
 * @param {number} capacity - msgCapacity
 * @param {Float32Array} [out] - Reused buffer of capacity · 12 floats
 * @returns {Float32Array}
 */
export function packColumnData(columns, capacity, out = new Float32Array(capacity * TEXELS_PER_COLUMN * 4)) {
  out.fill(0);
  for (let slot = 0; slot < capacity; slot++) {
    const o = slot * TEXELS_PER_COLUMN * 4;
    const col = columns[slot];
    if (!col) {
      out[o + 8] = FLAG_UNUSED;
      continue;
    }
    out.set([col.laneX, col.topY, col.mask, col.glyph], o);
    out.set([col.tWrite, col.tErase, col.speed, col.scale], o + 4);
    out.set([col.flags, col.colSeed, col.r0, col.trail], o + 8);
  }
  return out;
}
