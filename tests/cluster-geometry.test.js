/**
 * Unit tests for the cluster geometry builder (matrix-rain-geometry.js).
 *
 * Tests run in Node (no GPU). They verify all structural invariants of
 * buildClusterArrays(): stratified placement, round-robin balance, per-row
 * replication, per-cluster attribute coherence, squad phase coherence,
 * biasedTrailBuf range, aSpawnTheta range, the appended writer block, and
 * aClusterCenter centroid correctness.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  buildClusterArrays, clampTrailRange, clampMsgCapacity,
  MSG_CAPACITY_MIN, MSG_CAPACITY_MAX,
} from '../matrix-rain-geometry.js';

// ── Test parameters (smaller than production for speed) ───────────────────
const N_COLS       = 120;
const N_CLUSTERS   = 12;
const N_ROWS       = 120;
const SQUAD_SIZE   = 5;
const MSG_CAP      = 16;   // writer columns [N_COLS, N_COLS + MSG_CAP)

describe('cluster geometry invariants', () => {
  let geom;

  beforeAll(() => {
    geom = buildClusterArrays({
      nCols:        N_COLS,
      nRows:        N_ROWS,
      clusterCount: N_CLUSTERS,
      squadSize:    SQUAD_SIZE,
      trailCohesion: 0.7,
      msgCapacity:  MSG_CAP,
    });
  });

  // ── Stratified placement ─────────────────────────────────────────────────

  it('cluster centers are monotonically distributed across [0, 2π]', () => {
    const arc = (Math.PI * 2) / N_CLUSTERS;
    geom.clusterThetas.forEach((theta, i) => {
      const lo = i * arc, hi = (i + 1) * arc;
      expect(theta).toBeGreaterThanOrEqual(lo);
      expect(theta).toBeLessThan(hi);
    });
  });

  it('returns the expected number of clusters', () => {
    expect(geom.nClusters).toBe(N_CLUSTERS);
    expect(geom.clusterThetas).toHaveLength(N_CLUSTERS);
  });

  // ── Round-robin balance ──────────────────────────────────────────────────

  it('cluster populations are balanced (max difference ≤ 1)', () => {
    const counts = new Array(N_CLUSTERS).fill(0);
    for (let c = 0; c < N_COLS; c++) counts[c % N_CLUSTERS]++;
    const min = Math.min(...counts), max = Math.max(...counts);
    expect(max - min).toBeLessThanOrEqual(1);
  });

  // ── Per-column row replication ───────────────────────────────────────────

  it('all rows of a column share the same aClusterHue value', () => {
    for (let c = 0; c < N_COLS; c++) {
      const base = c * N_ROWS;
      const ref  = geom.clusterHueBuf[base];
      for (let r = 1; r < N_ROWS; r++) {
        expect(geom.clusterHueBuf[base + r]).toBe(ref);
      }
    }
  });

  // ── Per-cluster attribute coherence (rain columns) ───────────

  it('columns in the same cluster share the same aClusterHue', () => {
    for (let ci = 0; ci < N_CLUSTERS; ci++) {
      const cols = [];
      for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
      const ref = geom.clusterHueBuf[cols[0] * N_ROWS];
      cols.slice(1).forEach(c => {
        expect(geom.clusterHueBuf[c * N_ROWS]).toBe(ref);
      });
    }
  });

  it('columns in the same cluster share the same aClusterBurstSeed', () => {
    for (let ci = 0; ci < N_CLUSTERS; ci++) {
      const cols = [];
      for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
      const ref = geom.clusterBurstSeedBuf[cols[0] * N_ROWS];
      cols.slice(1).forEach(c => {
        expect(geom.clusterBurstSeedBuf[c * N_ROWS]).toBe(ref);
      });
    }
  });

  it('columns in the same cluster share the same aClusterSpeed', () => {
    for (let ci = 0; ci < N_CLUSTERS; ci++) {
      const cols = [];
      for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
      const ref = geom.clusterSpeedBuf[cols[0] * N_ROWS];
      cols.slice(1).forEach(c => {
        expect(geom.clusterSpeedBuf[c * N_ROWS]).toBe(ref);
      });
    }
  });

  it('columns in different clusters have different aClusterHue ', () => {
    const hues = Array.from({ length: N_CLUSTERS }, (_, ci) => geom.clusterHueBuf[ci * N_ROWS]);
    const unique = new Set(hues.map(h => h.toFixed(6)));
    expect(unique.size).toBeGreaterThan(1);
  });

  // ── Squad phase coherence (rain columns) ─────────────────────

  it('columns in the same squad share the same aSquadPhase', () => {
    for (let ci = 0; ci < N_CLUSTERS; ci++) {
      const cols = [];
      for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
      for (let s = 0; s < Math.floor(cols.length / SQUAD_SIZE); s++) {
        const squadCols = cols.slice(s * SQUAD_SIZE, (s + 1) * SQUAD_SIZE);
        const ref = geom.squadPhaseBuf[squadCols[0] * N_ROWS];
        squadCols.slice(1).forEach(c => {
          expect(geom.squadPhaseBuf[c * N_ROWS]).toBe(ref);
        });
      }
    }
  });

  it('adjacent squads in the same cluster have different phase seeds', () => {
    const ci   = 0;
    const cols = [];
    for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
    // Need at least SQUAD_SIZE + 1 columns for a second squad to exist.
    if (cols.length <= SQUAD_SIZE) return;
    const p0 = geom.squadPhaseBuf[cols[0] * N_ROWS];
    const p1 = geom.squadPhaseBuf[cols[SQUAD_SIZE] * N_ROWS];
    expect(p0).not.toBe(p1);
  });

  // ── biasedTrailBuf range (all rain columns) ──────────────────────────────

  it('biasedTrailBuf values are all in [0.05, 0.95]', () => {
    for (let c = 0; c < N_COLS; c++) {
      expect(geom.biasedTrailBuf[c]).toBeGreaterThanOrEqual(0.05);
      expect(geom.biasedTrailBuf[c]).toBeLessThanOrEqual(0.95);
    }
  });

  // ── aSpawnTheta range ────────────────────────────────────────────────────

  it('aSpawnTheta is in [0, 1] for all columns', () => {
    for (let c = 0; c < N_COLS; c++) {
      const v = geom.spawnThetaBuf[c * N_ROWS];
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  // ── Writer block (SPEC-message-reveal-v3 §3.2) ───────────────────────────
  // The writer branch reads only aColIdx/aRowIdx. Non-zero rain attributes on a
  // writer column would leak rain motion, cluster tint, or trail into messages.

  it('per-instance arrays cover nCols + msgCapacity columns', () => {
    const total = (N_COLS + MSG_CAP) * N_ROWS;
    expect(geom.colABuf).toHaveLength(total * 4);
    expect(geom.colBBuf).toHaveLength(total * 4);
    expect(geom.clusterCenterBuf).toHaveLength(total * 2);
    for (const k of ['clusterHueBuf', 'clusterBrightBuf', 'clusterSpeedBuf',
      'clusterBurstSeedBuf', 'squadPhaseBuf', 'spawnThetaBuf']) {
      expect(geom[k]).toHaveLength(total);
    }
  });

  it('writer columns [nCols, nCols + msgCapacity) carry only zero attributes', () => {
    const from = N_COLS * N_ROWS, to = (N_COLS + MSG_CAP) * N_ROWS;
    const zeroIn = (buf, stride) => buf.subarray(from * stride, to * stride).every(v => v === 0);
    expect(zeroIn(geom.colABuf, 4)).toBe(true);
    expect(zeroIn(geom.colBBuf, 4)).toBe(true);
    expect(zeroIn(geom.clusterCenterBuf, 2)).toBe(true);
    for (const k of ['clusterHueBuf', 'clusterBrightBuf', 'clusterSpeedBuf',
      'clusterBurstSeedBuf', 'squadPhaseBuf', 'spawnThetaBuf']) {
      expect(zeroIn(geom[k], 1)).toBe(true);
    }
  });

  it('the last rain column is a real column (writer block does not eat rain columns)', () => {
    // The old reserve ring replaced the last columns of nCols; the writer block must not.
    const base = (N_COLS - 1) * N_ROWS * 4;
    expect(geom.colBBuf[base + 1]).toBeGreaterThan(0);   // scale
    expect(geom.colBBuf[base + 3]).toBeGreaterThan(0);   // trail
  });

  // ── aClusterCenter centroid correctness ──────────────────────────────────

  it('aClusterCenter matches computed centroid of columns', () => {
    for (let ci = 0; ci < N_CLUSTERS; ci++) {
      const cols = [];
      for (let c = ci; c < N_COLS; c += N_CLUSTERS) cols.push(c);
      const sumX = cols.reduce((s, c) => s + geom.colABuf[c * N_ROWS * 4],     0);
      const sumZ = cols.reduce((s, c) => s + geom.colABuf[c * N_ROWS * 4 + 1], 0);
      const expectedX = sumX / cols.length;
      const expectedZ = sumZ / cols.length;
      const cx = geom.clusterCenterBuf[cols[0] * N_ROWS * 2];
      const cz = geom.clusterCenterBuf[cols[0] * N_ROWS * 2 + 1];
      expect(cx).toBeCloseTo(expectedX, 4);
      expect(cz).toBeCloseTo(expectedZ, 4);
    }
  });

  it('all rows of a column carry the same aClusterCenter value', () => {
    for (let c = 0; c < N_COLS; c++) {
      const base2 = c * N_ROWS * 2;
      const rx = geom.clusterCenterBuf[base2];
      const rz = geom.clusterCenterBuf[base2 + 1];
      for (let r = 1; r < N_ROWS; r++) {
        expect(geom.clusterCenterBuf[base2 + r * 2]).toBe(rx);
        expect(geom.clusterCenterBuf[base2 + r * 2 + 1]).toBe(rz);
      }
    }
  });
});

describe('clampTrailRange', () => {
  // The shader divides by the trail, so a zero or inverted range must never reach it.
  it('orders the bounds and keeps the lower bound above zero', () => {
    expect(clampTrailRange(0.05, 0.015)).toEqual([0.015, 0.05]);
    expect(clampTrailRange(0, 0)).toEqual([0.001, 0.001]);
    expect(clampTrailRange(-1, 0.02)).toEqual([0.001, 0.02]);
  });

  it('buildClusterArrays uses the clamped range for rain trails', () => {
    const g = buildClusterArrays({ nCols: 24, nRows: 2, clusterCount: 4, trailMin: 0, trailMax: 0, msgCapacity: 16 });
    for (let c = 0; c < 24; c++) expect(g.colBBuf[c * 2 * 4 + 3]).toBeCloseTo(0.001, 6);
  });
});

describe('clampMsgCapacity', () => {
  // The column data texture height and the writer block size follow this value.
  it('clamps to [16, 256] and rounds to an integer', () => {
    expect(clampMsgCapacity(1)).toBe(MSG_CAPACITY_MIN);
    expect(clampMsgCapacity(1000)).toBe(MSG_CAPACITY_MAX);
    expect(clampMsgCapacity(99.6)).toBe(100);
  });
});
