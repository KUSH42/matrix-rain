/**
 * Unit tests for matrix-rain-message.js and matrix-rain-dotfont.js
 * (SPEC-message-reveal-v3, task T1).
 *
 * Tests run in Node (no GPU). The writer columns get all placement and timing
 * from these functions, so a wrong value here shows as letters in the wrong
 * place, heads that jump, or messages that end at the wrong time.
 */
import { describe, it, expect } from 'vitest';
import {
  DOT_FONT_5X7, DOT_FONT_COLS, DOT_FONT_ROWS, dotGlyph, hasDotGlyph,
} from '../matrix-rain-dotfont.js';
import {
  FLAG_LATCH_ONLY, FLAG_UNUSED, MASK_ROWS, ROW_STEP_FACTOR, QUAD_H_FACTOR, DOT_JITTER,
  applyRainClear, buildSchedule, hash, latchWindow, layoutMessage, normalizeSeed,
  packColumnData, planeFrame, prepareLines, trailRows, uniqueChars, writerCellY, writerHeadY,
} from '../matrix-rain-message.js';

// ── Fixtures ────────────────────────────────────────────────────────────────

const ENV = {
  fovDeg: 45, aspect: 16 / 9, pitch: 0, camY: 0, msgDepth: 5,
  cellW: 0.12, cellH: 0.08, nRows: 120, msgCapacity: 128,
};
const RS = ENV.cellH * ROW_STEP_FACTOR;
const TRAIL = { trailMin: 0.015, trailMax: 0.05, nRows: 120 };

/** Synthetic canvas data: a monospace font with a 58 px advance in a 128 px cell. */
function canvasFor(text) {
  const advances = new Map();
  for (const ch of Array.from(text)) advances.set(ch, 58);
  return { advances, pxCellH: 128 };
}

function lay(text, opts = {}, env = ENV) {
  return layoutMessage(prepareLines(text), opts, env, canvasFor(text));
}

function sched(L, opts = {}, t0 = 10, seed = 42) {
  return buildSchedule(L, opts, { t0, seed, ...TRAIL });
}

const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ── Hash and seed ───────────────────────────────────────────────────────────

describe('hash', () => {
  it('returns pinned values so seeded messages replay identically across releases', () => {
    expect(hash(0)).toBe(0.7046738020144403);
    expect(hash(12345, 7)).toBe(0.2021436549257487);
    expect(hash(12345, 7, 2)).toBe(0.8842274767812341);
    expect(hash(12345, 7, 5)).toBe(0.3531135262455791);
  });

  it('stays in [0, 1) so cascade orders and trails stay inside their ranges', () => {
    for (let i = 0; i < 2000; i++) {
      const v = hash(i, i * 7, 3);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('gives different values per tag so jitter, trail, and seed draws are independent', () => {
    const tags = [undefined, 1, 2, 3, 4, 5].map(t => (t === undefined ? hash(9, 3) : hash(9, 3, t)));
    expect(new Set(tags).size).toBe(tags.length);
  });
});

describe('normalizeSeed', () => {
  it('floors and wraps to uint32 so the shader and JS agree on seed inputs', () => {
    expect(normalizeSeed(42.9)).toBe(42);
    expect(normalizeSeed(-1)).toBe(4294967295);
    expect(normalizeSeed(2 ** 32 + 5)).toBe(5);
  });

  it('draws a random uint32 when no seed is given so messages differ per call', () => {
    expect(normalizeSeed(undefined, () => 0.5)).toBe(2147483648);
  });
});

// ── Text preparation ────────────────────────────────────────────────────────

describe('prepareLines', () => {
  it('splits on newlines so each input line becomes a layout line', () => {
    expect(prepareLines('AB\nC').map(l => l.join(''))).toEqual(['AB', 'C']);
    expect(prepareLines(['X', 'YZ']).map(l => l.join(''))).toEqual(['X', 'YZ']);
  });

  it('reverses right-to-left lines for every charSet so Hebrew and Arabic read correctly', () => {
    expect(prepareLines('שלום')[0].join('')).toBe('םולש');
    expect(prepareLines('1 שלום')[0].join('')).toBe('םולש 1');
    expect(prepareLines('NEO')[0].join('')).toBe('NEO');
  });

  it('keeps unique characters in first-appearance order because that order is the atlas index', () => {
    expect(uniqueChars(prepareLines('ABBA C'))).toEqual(['A', 'B', 'C']);
  });
});

// ── Dot font ────────────────────────────────────────────────────────────────

describe('5×7 dot font', () => {
  it('holds 95 entries of 7 rows of 5 bits so every printable ASCII character has a glyph (AC-11)', () => {
    expect(DOT_FONT_5X7).toHaveLength(95);
    for (const rows of DOT_FONT_5X7) {
      expect(rows).toHaveLength(DOT_FONT_ROWS);
      for (const r of rows) expect(r).toBeLessThan(1 << DOT_FONT_COLS);
    }
  });

  it('draws at least one dot for every non-space character so no letter is invisible', () => {
    for (let code = 33; code <= 126; code++) {
      expect(DOT_FONT_5X7[code - 32].some(r => r > 0)).toBe(true);
    }
    expect(DOT_FONT_5X7[0].every(r => r === 0)).toBe(true);
  });

  it('keeps hyphen and underscore distinct so they read differently in dot form', () => {
    expect(dotGlyph('-').bits).not.toEqual(dotGlyph('_').bits);
  });

  it('matches the HD44780 pattern for A so the table orientation (bit 4 = left) is pinned', () => {
    expect(dotGlyph('A').bits).toEqual([0b01110, 0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001]);
  });

  it('rejects characters outside ASCII 32–126 so the caller falls back to the 12×12 raster', () => {
    expect(hasDotGlyph('为')).toBe(false);
    expect(() => dotGlyph('为')).toThrow(RangeError);
  });
});

// ── Plane ───────────────────────────────────────────────────────────────────

describe('planeFrame', () => {
  it('maps the screen centre to camera height and spans H0 at zero pitch', () => {
    const f = planeFrame(ENV);
    expect(close(f.y(0.5), 0)).toBe(true);
    expect(close(f.H, f.H0, 1e-12)).toBe(true);
    expect(close(f.H0, 2 * 5 * Math.tan(Math.PI / 8), 1e-12)).toBe(true);
    expect(close(f.widthAtY(0), f.W0, 1e-12)).toBe(true);
  });

  it('clamps pitch to ±(90° − fov/2 − 5°) so y(v) stays finite when the camera looks straight up', () => {
    const f = planeFrame({ ...ENV, pitch: Math.PI / 2 });
    expect(close(f.phi, Math.PI / 2 - Math.PI / 8 - Math.PI / 36, 1e-12)).toBe(true);
    expect(Number.isFinite(f.y(0))).toBe(true);
  });
});

// ── Layout ──────────────────────────────────────────────────────────────────

describe('layoutMessage: glyph form', () => {
  it('gives s ≈ 1.88 at the default letter height, FOV 45° and depth 5 (spec §3.4.1)', () => {
    expect(lay('NEO').s).toBeCloseTo(0.08 * planeFrame(ENV).H0 / (ENV.cellH * QUAD_H_FACTOR), 12);
    expect(lay('NEO').s).toBeCloseTo(1.88, 2);
  });

  it('puts every lane on one constant-pitch grid shared by all lines (AC-4)', () => {
    const L = lay('WAKE UP\nNEO');
    const x0 = L.columns[0].laneX;
    for (const col of L.columns) {
      const n = (col.laneX - x0) / L.lanePitch;
      expect(close(n, Math.round(n), 1e-9)).toBe(true);
      expect(Math.round(n)).toBe(col.lane - L.columns[0].lane);
    }
  });

  it('places lines lineSpacing rows apart so lower letters sit on the head column row grid', () => {
    const L = lay('AB\nCD', { lineSpacing: 3 });
    const tops = [...new Set(L.columns.map(c => c.topY))].sort((a, b) => b - a);
    expect(tops).toHaveLength(2);
    expect(tops[0] - tops[1]).toBeCloseTo(3 * L.rowUnit, 12);
  });

  it('makes the topmost letter of a lane the head and lower letters latch-only (spec §3.4.3)', () => {
    const L = lay('AB\nCD');
    const lane = L.columns.filter(c => c.lane === L.columns[0].lane);
    expect(lane).toHaveLength(2);
    expect(lane[0].latchOnly).toBe(false);
    expect(lane[1].latchOnly).toBe(true);
    expect(lane[0].topY).toBeGreaterThan(lane[1].topY);
  });

  it('starts a lane at its topmost letter when the upper line has a space there', () => {
    const L = lay('WAKE UP\nNEO');
    const lane4 = L.columns.filter(c => c.lane === 4);
    expect(lane4).toHaveLength(1);
    expect(lane4[0].latchOnly).toBe(false);
  });

  it('orders slots by lane, head first, so the shader finds latch-only columns after their head', () => {
    const L = lay('AB\nCD');
    for (let i = 1; i < L.columns.length; i++) {
      const a = L.columns[i - 1];
      const b = L.columns[i];
      expect(b.lane > a.lane || (b.lane === a.lane && b.topY < a.topY)).toBe(true);
    }
  });

  it('uses atlas indices in first-appearance order so the shader samples the right letter', () => {
    const L = lay('ABA');
    expect(L.columns.map(c => c.glyph)).toEqual([0, 1, 0]);
    expect(L.glyphChars).toEqual(['A', 'B']);
  });

  it('rounds lineSpacing to a whole number of rows of at least 1', () => {
    const a = lay('A\nB', { lineSpacing: 0.2 });
    const tops = a.columns.map(c => c.topY);
    expect(tops[0] - tops[1]).toBeCloseTo(a.rowUnit, 12);
  });
});

describe('layoutMessage: dot form', () => {
  it('gives s ≈ 1.0 with the 5×7 font so dots look like ordinary rain cells (spec §3.4.2)', () => {
    expect(lay('HI', { letterForm: 'dot' }).s).toBeCloseTo(1.0, 2);
  });

  it('makes one head column per lit lane whose mask matches the font bitmap', () => {
    const L = lay('HI', { letterForm: 'dot' });
    // H: 5 lit lanes; I (01110 / 00100): 3 lit lanes.
    expect(L.columns).toHaveLength(8);
    expect(L.columns.every(c => !c.latchOnly && c.glyph === -1)).toBe(true);
    const h = dotGlyph('H').bits;
    for (let x = 0; x < 5; x++) {
      let mask = 0;
      for (let r = 0; r < 7; r++) if ((h[r] >> (4 - x)) & 1) mask |= 1 << r;
      expect(L.columns[x].mask).toBe(mask);
    }
  });

  it('leaves a one-lane gap between characters so letters do not touch', () => {
    const L = lay('HI', { letterForm: 'dot' });
    const lanes = L.columns.map(c => c.lane);
    expect(lanes.slice(0, 5)).toEqual([0, 1, 2, 3, 4]);
    expect(lanes[5]).toBe(7); // I: gap lane 5, empty bitmap column 6
  });

  it('drops a third 5×7 line because the 24-row mask holds two (spec §3.4.4)', () => {
    const L = lay('A\nB\nC', { letterForm: 'dot' });
    expect(Math.max(...L.columns.map(c => 31 - Math.clz32(c.mask)))).toBeLessThan(MASK_ROWS);
    expect(L.charCount).toBe(2);
    expect(L.warnings.filter(w => w.includes('dropped'))).toHaveLength(1);
  });

  it('uses the 12×12 raster for non-ASCII text so CJK renders as dots (AC-2)', () => {
    const rasterDots = new Map([['为', new Array(12).fill(0b100000000001)]]);
    const L = layoutMessage(prepareLines('为'), { letterForm: 'dot' }, ENV, { rasterDots });
    expect(L.columns).toHaveLength(2);
    expect(L.columns[0].mask).toBe((1 << 12) - 1);
    expect(L.s).toBeCloseTo(0.25 * planeFrame(ENV).H0 / (12 * RS), 12);
  });
});

describe('layoutMessage: vertical layout', () => {
  it('puts each input line in its own lane, letters at row pitch, spaces as empty rows', () => {
    const L = lay('A B\nCD', { layout: 'vertical' });
    const lane0 = L.columns.filter(c => c.lane === 0);
    expect(lane0).toHaveLength(2);
    expect(lane0[0].topY - lane0[1].topY).toBeCloseTo(2 * L.rowUnit, 12);
    expect(L.columns.filter(c => c.lane === 1)).toHaveLength(2);
  });

  it('turns dot form into glyph form with a warning, since dot lanes cannot stack vertically', () => {
    const L = lay('AB', { layout: 'vertical', letterForm: 'dot' });
    expect(L.form).toBe('glyph');
    expect(L.warnings.some(w => w.includes('vertical'))).toBe(true);
    expect(L.s).toBeCloseTo(lay('AB').s, 12);
  });
});

describe('layoutMessage: fit and limits', () => {
  it('shrinks a wide message until it fits 0.9 · Wfit and warns nothing when no letter drops', () => {
    const L = lay('THE MATRIX HAS YOU NEO FOLLOW THE WHITE RABBIT');
    expect(L.width).toBeLessThanOrEqual(0.9 * L.Wfit + 1e-9);
    expect(L.s).toBeLessThan(lay('NEO').s);
    expect(L.warnings).toEqual([]);
  });

  it('never goes below sMin, so the row grid still spans the visible plane (spec §3.4.4)', () => {
    const sMin = planeFrame(ENV).H / ((ENV.nRows - 2) * RS);
    const L = lay('A', { letterHeight: 0.001 });
    expect(L.s).toBeCloseTo(sMin, 12);
    expect(sMin).toBeCloseTo(0.24, 2);
  });

  it('drops characters from the end past msgCapacity and warns once', () => {
    const L = lay('ABCDEFGHIJ', {}, { ...ENV, msgCapacity: 4 });
    expect(L.columns).toHaveLength(4);
    expect(L.glyphChars.slice(0, 4)).toEqual(['A', 'B', 'C', 'D']);
    expect(L.columns.map(c => L.glyphChars[c.glyph]).join('')).toBe('ABCD');
    expect(L.warnings).toHaveLength(1);
  });

  it('drops from the right when sMin cannot make a long line fit, and the rest fits', () => {
    const L = lay('X'.repeat(400));
    expect(L.width).toBeLessThanOrEqual(0.9 * L.Wfit + 1e-9);
    expect(L.columns.length).toBeLessThan(400);
    expect(L.warnings).toHaveLength(1);
  });

  it('keeps every column inside the visible plane height after the vertical shift', () => {
    const L = lay('A\nB\nC', { yFrac: 0.02 });
    for (const c of L.columns) {
      expect(c.topY).toBeLessThanOrEqual(L.yTopLocal + 1e-9);
      expect(c.topY).toBeGreaterThanOrEqual(L.yBottomLocal - 1e-9);
    }
  });

  it('sets r0 to the smallest row that puts grid row 0 at or above y(0), inside nRows', () => {
    for (const L of [lay('WAKE UP\nNEO'), lay('HI\nYO', { letterForm: 'dot' }), lay('A', { letterHeight: 0.001 })]) {
      for (const c of L.columns) {
        const row0 = writerCellY(L.originY, c.topY, c.r0, 0, L.rowUnit);
        const row1 = writerCellY(L.originY, c.topY, c.r0 - 1, 0, L.rowUnit);
        const yTop = L.originY + L.yTopLocal;
        expect(row0).toBeGreaterThanOrEqual(yTop - 1e-9);
        expect(row1).toBeLessThan(yTop);
        expect(c.r0 + 31 - Math.clz32(c.mask)).toBeLessThan(ENV.nRows);
      }
    }
  });

  it('keeps the block inside ±Wfit / 2 for any xFrac', () => {
    for (const xFrac of [0, 0.5, 1]) {
      const L = lay('WAKE UP NEO', { xFrac });
      const xs = L.columns.map(c => c.laneX);
      expect(Math.min(...xs) - L.lanePitch / 2).toBeGreaterThanOrEqual(-L.Wfit / 2 - 1e-9);
      expect(Math.max(...xs) + L.lanePitch / 2).toBeLessThanOrEqual(L.Wfit / 2 + 1e-9);
    }
  });

  it('returns an empty layout with a warning for a message of only spaces (spec §3.4.4)', () => {
    const L = lay('   ');
    expect(L.empty).toBe(true);
    expect(L.warnings).toHaveLength(1);
  });
});

// ── Formulas ────────────────────────────────────────────────────────────────

describe('writer formulas', () => {
  it('writerHeadY is linear in t and passes mask row 0 at tHead, so heads never jump (AC-3)', () => {
    expect(writerHeadY(1, 0.5, 3, 4, 3)).toBe(1.5);
    const ys = [0, 0.1, 0.2, 0.3].map(t => writerHeadY(1, 0.5, 3, 4, t));
    for (let i = 1; i < ys.length; i++) expect(ys[i - 1] - ys[i]).toBeCloseTo(0.4, 12);
  });

  it('latchWindow delays row k by k row units of fall', () => {
    expect(latchWindow(2, 8, 3, 0.25, 0.5)).toEqual([3.5, 9.5]);
  });

  it('trailRows matches the rain trail-window bound 4.42 / trail, capped at 1.2 · nRows', () => {
    expect(trailRows(0.05, 120)).toBeCloseTo(88.4, 12);
    expect(trailRows(0.001, 120)).toBe(144);
  });
});

// ── Schedule ────────────────────────────────────────────────────────────────

describe('buildSchedule', () => {
  it('passes each write head through mask row 0 inside [t0 + fall, t0 + fall + revealDuration] (AC-5)', () => {
    for (const cascade of ['left', 'right', 'center-out', 'random', 'rain']) {
      for (const L of [lay('WAKE UP\nNEO'), lay('HI', { letterForm: 'dot' })]) {
        const S = sched(L, { cascade });
        for (const c of S.columns) {
          expect(c.tWrite).toBeGreaterThanOrEqual(10 + c.fall - 1e-9);
          expect(c.tWrite).toBeLessThanOrEqual(10 + c.fall + 2.0 + 1e-9);
        }
      }
    }
  });

  it("reveals left to right with cascade 'left' so the text writes in reading order", () => {
    const S = sched(lay('NEO'), { cascade: 'left' });
    const starts = S.columns.map(c => c.tWrite - c.fall);
    expect(starts[0]).toBeLessThan(starts[1]);
    expect(starts[1]).toBeLessThan(starts[2]);
    expect(starts[0]).toBeCloseTo(10, 12);
  });

  it("reveals right to left with 'right' and from the centre with 'center-out'", () => {
    const right = sched(lay('NEO'), { cascade: 'right' }).columns.map(c => c.tWrite - c.fall);
    expect(right[2]).toBeLessThan(right[1]);
    expect(right[1]).toBeLessThan(right[0]);
    const mid = sched(lay('NEO'), { cascade: 'center-out' }).columns.map(c => c.tWrite - c.fall);
    expect(mid[1]).toBeLessThan(mid[0]);
    expect(mid[0]).toBeCloseTo(mid[2], 12);
  });

  it('times a latch-only column to the head passing its row, so lower letters latch as the head passes', () => {
    const S = sched(lay('AB\nCD'));
    const [head, low] = S.columns.filter(c => c.lane === S.columns[0].lane);
    expect(low.flags & FLAG_LATCH_ONLY).toBe(FLAG_LATCH_ONLY);
    expect(low.tWrite).toBeCloseTo(head.tWrite + (head.topY - low.topY) / head.speed, 9);
    expect(low.tErase).toBeCloseTo(head.tErase + (head.topY - low.topY) / head.speed, 9);
    expect(low.trail).toBe(head.trail);
    expect(low.speed).toBe(head.speed);
  });

  it('sets tHold to the latest latch time including row offsets', () => {
    const L = lay('HI', { letterForm: 'dot' });
    const S = sched(L);
    let latest = 0;
    for (const c of S.columns) {
      for (let k = 0; k < MASK_ROWS; k++) if ((c.mask >> k) & 1) latest = Math.max(latest, c.tWrite + k * L.rowUnit / c.speed);
    }
    expect(S.tHold).toBeCloseTo(latest, 12);
  });

  it('lets no erase head enter the view before tHold + holdDuration', () => {
    const S = sched(lay('WAKE UP\nNEO'));
    for (const c of S.columns) expect(c.tErase - c.fall).toBeGreaterThanOrEqual(S.tHold + 4.0 - 1e-9);
  });

  it('ends when the last erase trail end passes y(1), so onComplete does not cut a visible trail', () => {
    const L = lay('NEO');
    const S = sched(L);
    const yBottom = L.originY + L.yBottomLocal;
    const tails = S.columns.map(c => {
      const t = c.tErase + c.tailTime;
      return writerHeadY(L.originY, c.topY, c.tErase, c.speed, t) + trailRows(c.trail, 120) * L.rowUnit;
    });
    for (const y of tails) expect(y).toBeCloseTo(yBottom, 9);
    expect(S.tEnd).toBeCloseTo(Math.max(...S.columns.map(c => c.tErase + c.tailTime)), 12);
  });

  it("varies speed in [0.8, 1.2] · writeSpeed only for cascade 'rain'", () => {
    const rain = sched(lay('WAKE UP NEO'), { cascade: 'rain' }).columns.map(c => c.speed);
    for (const v of rain) {
      expect(v).toBeGreaterThanOrEqual(3.2);
      expect(v).toBeLessThan(4.8);
    }
    expect(new Set(rain).size).toBeGreaterThan(1);
    expect(sched(lay('WAKE UP NEO'), { exitCascade: 'rain' }).columns.every(c => c.speed === 4)).toBe(true);
  });

  it('uses tag 5 for dot jitter, separate from the trail hash, per lane with a head column', () => {
    const L = lay('HI', { letterForm: 'dot' });
    const S = sched(L, { cascade: 'left' });
    // 'left' with two characters: H has order 0, I has order 1.
    S.columns.forEach((c, l) => {
      const order = c.laneChar;
      expect(c.tWrite - c.fall - 10).toBeCloseTo(Math.min(order * 2.0 + DOT_JITTER * hash(42, l, 5), 2.0), 9);
    });
  });

  it('replays the same schedule for the same seed so seeded demos are reproducible', () => {
    const a = sched(lay('WAKE UP'), { cascade: 'random' }, 10, 7);
    const b = sched(lay('WAKE UP'), { cascade: 'random' }, 10, 7);
    expect(a.columns.map(c => c.tWrite)).toEqual(b.columns.map(c => c.tWrite));
    expect(a.columns.map(c => c.trail)).toEqual(b.columns.map(c => c.trail));
  });

  it('clamps writeSpeed to at least 0.1 and durations to at least 0 (spec §4)', () => {
    const S = sched(lay('NEO'), { writeSpeed: 0, revealDuration: -1, holdDuration: -5, releaseSpread: -2 });
    for (const c of S.columns) {
      expect(c.speed).toBe(0.1);
      expect(c.tWrite).toBeCloseTo(10 + c.fall, 9);
      expect(c.tErase).toBeCloseTo(S.tHold + c.fall, 9);
    }
  });
});

// ── Rain clear ──────────────────────────────────────────────────────────────

describe('applyRainClear', () => {
  it('marks columns whose write head has not entered the view as unused', () => {
    const S = sched(lay('WAKE UP NEO'), { cascade: 'left' });
    const now = 10.5;
    applyRainClear(S, now);
    for (const c of S.columns) {
      const entered = c.tWrite - c.fall <= now;
      expect(Boolean(c.flags & FLAG_UNUSED)).toBe(!entered);
    }
  });

  it('never makes an erase head or tEnd later, so a clear cannot extend the message', () => {
    const S = sched(lay('WAKE UP NEO'));
    const before = S.columns.map(c => c.tErase);
    const tEnd = S.tEnd;
    applyRainClear(S, 13);
    S.columns.forEach((c, i) => {
      expect(c.tErase).toBeLessThanOrEqual(before[i]);
      if (!(c.flags & FLAG_UNUSED)) expect(c.tErase).toBeCloseTo(Math.min(before[i], 13 + c.fall + c.orderExit * 0.3), 12);
    });
    expect(S.tEnd).toBeLessThanOrEqual(tEnd);
  });

  it('keeps a latch-only column in step with its head under a clear', () => {
    const S = sched(lay('AB\nCD'));
    applyRainClear(S, 13);
    const [head, low] = S.columns.filter(c => c.lane === S.columns[0].lane);
    expect(low.tErase).toBeCloseTo(head.tErase + (head.topY - low.topY) / head.speed, 9);
  });

  it('sets tEnd to now when no column has entered the view', () => {
    const S = sched(lay('NEO'));
    applyRainClear(S, 5);
    expect(S.columns.every(c => c.flags & FLAG_UNUSED)).toBe(true);
    expect(S.tEnd).toBe(5);
  });
});

// ── Packing ─────────────────────────────────────────────────────────────────

describe('packColumnData', () => {
  it('writes texels A, B, C per slot in the §3.5 layout the shader reads', () => {
    const S = sched(lay('AB\nCD'));
    const data = packColumnData(S.columns, 8);
    expect(data).toHaveLength(8 * 12);
    S.columns.forEach((c, slot) => {
      const o = slot * 12;
      expect(Array.from(data.subarray(o, o + 12))).toEqual(Array.from(new Float32Array([
        c.laneX, c.topY, c.mask, c.glyph,
        c.tWrite, c.tErase, c.speed, c.scale,
        c.flags, c.colSeed, c.r0, c.trail,
      ])));
    });
  });

  it('flags every slot past the message as unused so leftover columns cull', () => {
    const S = sched(lay('NEO'));
    const data = packColumnData(S.columns, 6);
    for (let slot = 3; slot < 6; slot++) expect(data[slot * 12 + 8]).toBe(FLAG_UNUSED);
  });

  it('stores a full 24-bit mask exactly in float32', () => {
    const data = packColumnData([{ laneX: 0, topY: 0, mask: (1 << 24) - 1, glyph: -1, tWrite: 0, tErase: 0, speed: 1, scale: 1, flags: 0, colSeed: 0, r0: 0, trail: 0 }], 1);
    expect(data[2]).toBe((1 << 24) - 1);
  });
});
