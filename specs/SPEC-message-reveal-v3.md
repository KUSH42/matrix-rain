# SPEC — Message Reveal v3 ("writer columns")

**Status**: IMPLEMENTED 2026-12-11. Approved 2026-12-10 by the owner after pass 9 (see §10); implementation complete (§7); owner accepted AC-2 dot form 2026-12-11
**Date**: 2026-11-27
**Supersedes**: `SPEC-rain-message-reveal.md`, `SPEC-message-reveal-reference.md`,
`SPEC-message-reveal-improvements.md`. Earlier history: `SPEC-text-reveal.md`,
`SPEC-message-reveal.md`.

## Owner decisions (2026-11-27)

| ID | Question | Decision |
|---|---|---|
| D1 | Letter form | Both: `letterForm: 'glyph'` (one letter glyph per cell) and `'dot'` (dot-matrix of rain cells). Default `'glyph'`. |
| D2 | Anchor | Both: `anchor: 'world'` (default) and `'camera'`. |
| D3 | CJK text | Delegated. Decision: glyph form draws letters into a canvas letter atlas at show time (§3.7), so any script that the browser font renders works. Dot form uses a built-in 5×7 font for ASCII and a 12×12 canvas raster for other characters. |
| D4 | Where writer columns live | Delegated. Decision: a block appended after the rain columns in the existing instanced geometry, in place of the ring reserve pool. |

---

## 1. Intent

The rain writes the text. Columns fall in as ordinary rain. As a head passes a letter
position, it leaves that cell lit: the letter cell scrambles, settles into the letter, glows,
and holds while rain keeps falling through and below it. Later a second head falls down the
same lane and washes the letter back into rain. There is no overlay: letter cells are rain
cells in the same scene, with the same material, depth, and post-processing.

## 2. Problems with the current implementation

| # | Problem | Evidence |
|---|---|---|
| P1 | Latin text does not resolve on katakana charsets (default `matrixcode`); CJK resolves on none. | `charToGlyphIdx` returns `-1` (`matrix-rain-glyphs.js:198`). |
| P2 | Reserve letters teleport: `aYOff` is rewritten so the head sits on the slot now, and the whole column jumps. | `_yOffForHead`, `matrix-rain-webgpu.js:764` |
| P3 | Other letters snap up to 18 cells (≈3.5 world units ≈22 % of `uWorldH`) when the lock pins `headY`. | `tolMultMax = 18`, `matrix-rain-webgpu.js:1908` |
| P4 | JS head prediction ignores parts of motion stack layers 3–4 (cluster speed bias, breathing, burst, zone, entrainment) and all of layers 5, 7, 8, and 9, so lock timing and position are wrong. | `_headYjs`, `matrix-rain-webgpu.js:1551` |
| P5 | Letter size and spacing follow random column depths; the slot width follows a canvas font, not the cell size. | 7 matcher commits on 2026-04-05 (`b74120c` … `9f49ad6`) |
| P6 | Reserves sit on a full ring, so few serve the view; long messages call `rebuildGeom()` at show time. | `matrix-rain-geometry.js:282`, `matrix-rain-webgpu.js:1931` |
| P7 | Random columns at different depths drift apart and reorder under orbit or flythrough. | `trackCamera` tracks camera Y only |
| P8 | Each lock rewrites 120 rows of the per-cell `aLockState` and uploads the whole attribute (≈1.1 MB at 600 × 120). | `_writeLockRows`, `matrix-rain-webgpu.js:1304` |
| P9 | Dead options: the demo passes `spawnChance`, which nothing reads; `showMessage` returns nothing. | `matrix-3d.html:1965`, `matrix-rain-webgpu.js:2930` |

Root cause of P2–P7: the design searches for random 3D columns that line up with a 2D text
grid. This spec places and times the columns instead.

---

## 3. Design

### 3.1 Terms

| Term | Meaning |
|---|---|
| writer column | A column in the writer block, placed and timed by the message system. |
| lane | A writer column's horizontal position on the message plane. |
| write head | The head that falls down a lane and latches its letter cells. |
| erase head | A second head that falls down the same lane later and unlatches them. |
| latched cell | A cell that the write head has passed and the erase head has not. |
| head column | The writer column that draws the write and erase heads of a lane. |
| latch-only column | A writer column that draws only its latched cell, timed to another column's head (§3.4.3). |
| message clock | `uniforms.uTime.value`. All message times use it, so `setFrozen` freezes messages with the shader; on unfreeze the message clock jumps with the shader clock. |
| row unit | One writer row step, `rs · scale` world units. Writer trail distances use it. |

### 3.2 Writer block

- `buildClusterArrays` and `buildGeometry` (`matrix-rain-geometry.js`) build every per-instance
  array, and set the instance count, for `nCols + msgCapacity` columns of `nRows` cells each. Columns
  `[0, nCols)` are rain; columns `[nCols, nCols + msgCapacity)` are the writer block, and
  `uMsgStart = nCols`. This replaces the ring reserve pool, which sat inside `nCols`.
- `msgCapacity`: `initMatrixRain` option and `setMessageCapacity(n)`, default 128, clamped to
  16–256, independent of `nCols`. It replaces the `_geomParams.spawnReserves` field.
- Every site that derives `nRows` as instance count ÷ `nCols` uses `N_ROWS` from
  `matrix-rain-geometry.js` instead. The surviving site is `CameraController.updateFrustumCull`
  (`matrix-rain-geometry.js:586`); the others are in code this change deletes.
- The writer branch reads no per-instance attribute except `aColIdx` and `aRowIdx`; the
  geometry fills every other attribute with zeros for writer columns. Writer alpha is 1 and writer trail comes from texel C (§3.5).
- `showMessage` never calls `rebuildGeom()`. `setMessageCapacity(n)` rebuilds the geometry
  and the column data texture (§3.5); it is a no-op with `console.warn` while a message is
  active.
- Other `rebuildGeom()` calls (for example `setColumnCount`) keep an active message: the
  rebuild sets `uMsgStart` to the new `nCols`, and the column data texture is unchanged.

### 3.3 Message plane and anchor

- The message plane is vertical (rain falls along world Y). `fwdXZ` is the camera forward
  vector projected on XZ and normalized; `right` is the camera right vector projected on XZ
  and normalized.
- Plane origin: `origin.xz = camPos.xz + fwdXZ · msgDepth`; `origin.y` is the requested
  block centre height `y(yFrac)` (below); §3.4.4 can shift the block off it. `msgDepth` (default 5.0) is the horizontal distance from the
  camera, past the near-fade range (`camDist3D` 1.5–3.5, `matrix-rain-tsl.js`).
- Screen-to-plane mapping at the screen's horizontal centre, with camera pitch `φ` (clamped
  to ±(90° − fov/2 − 5°)) and screen Y fraction `v` (0 = top):
  `y(v) = camPos.y + msgDepth · tan(φ + atan((1 − 2v) · tan(fov/2)))`.
  Visible plane height `H = y(0) − y(1)`.
- Letter size uses the pitch-free height `H0 = 2 · msgDepth · tan(fov/2)` and width
  `W0 = H0 · aspect`. The visible plane width at screen row angle `α` is
  `W0 · cos α / cos(φ + α)`. `Wfit` is the smallest of these values at the block's top and
  bottom edges (after the shift in §3.4.4). Horizontal fit and `xFrac` use `Wfit`. The `xFrac`
  mapping is exact only at `φ = 0`.
- `anchor: 'world'` (default): the plane stays fixed after show time. Orbiting shows the
  text in perspective; letter order and spacing on the plane do not change.
- `anchor: 'camera'`: the tick recomputes `origin` and `right` from the current camera every
  frame. All per-column data is plane-local, so the column data texture does not change.
- Writer quads lie in the message plane (they face along `−fwdXZ` at the time `right` was
  last computed). They have no yaw clamp, facing jitter, or Z rotation.

### 3.4 Layout

All layout runs in the pure module `matrix-rain-message.js` (no Three.js import, no DOM), so
unit tests cover it. Inputs: lines, `letterForm`, `layout`, `letterHeight`, `xFrac`, `yFrac`,
`lineSpacing`, camera FOV, aspect, and pitch, `msgDepth`, `uCellW`, `uCellH`, `nRows`,
`msgCapacity`, and the canvas data: per-character advances and `pxCellH` from `buildLetterAtlas` (§3.7), and 12×12
dot bitmaps from `rasterDots(chars)`. Both canvas helpers live in `matrix-rain-webgpu.js`;
tests pass synthetic canvas data.

Reference quad height `qH = uCellH · 2.2`; row step `rs = uCellH · 1.85`; both times the cell
scale `s` (these match `sY` and `cellStep` in `matrix-rain-tsl.js`, without jitter). The writer
branch in the shader computes `qH` and `rs` from `uMsgCellH` (and quad width from `uMsgCellW`).

Lines whose first strong character is right-to-left (U+0590–U+06FF) are reversed before
layout, for every `charSet`. This replaces the `_activeCharSet` check in
`_normalizeMessageLineForDisplay`.

Layout centres the block at plane X = 0 with `origin.y = y(yFrac)`. The last §3.4.4 step adds
the `xFrac` offset `(xFrac − 0.5) · Wfit`. Default `xFrac` 0.5, `yFrac` 0.5.

#### 3.4.1 Glyph form

- One latched cell per non-space character. Scale `s = letterHeight · H0 / qH`.
  Default `letterHeight = 0.08` gives `s ≈ 1.88` at the default FOV 45° and depth 5.
- Grid pitch `p = maxAdvance · s · qH / pxCellH`, where `maxAdvance` is the largest canvas
  advance among the message characters and `pxCellH` the atlas cell height (§3.7). All lines
  share one grid; each line starts at an integer grid offset that centres it within half a
  pitch.
- Line pitch `lineSpacing · s · rs`. `lineSpacing` is a whole number of rows (default 2;
  other values round to the nearest integer ≥ 1), so lower letters sit on the head column's
  row grid.

#### 3.4.2 Dot form

- Each character becomes a `cols × rows` bitmap. If every character is ASCII 32–126, all use
  the built-in 5×7 font (`matrix-rain-dotfont.js`); otherwise all use a 12×12 canvas raster
  thresholded at 35 % coverage.
- Each bitmap column is a lane; a 1-lane gap separates adjacent characters in a line. Lanes with no lit dot
  get no writer column.
- Scale `s = letterHeight · H0 / (rows · rs)`. Default `letterHeight = 0.25` gives `s ≈ 1.0`
  with the 5×7 font at FOV 45° and depth 5, so dots look like ordinary rain cells.
- Lane pitch `dotPitch · s · rs`. `dotPitch` is an internal constant in
  `matrix-rain-message.js`, value 1.25 (owner choice 2026-12-11, §8).
- Line gap: 2 rows. Lines share one lane grid as in §3.4.1.
- Latched dot cells show rain-atlas glyphs that change at `dotMutateHz` (default 2 Hz).

#### 3.4.3 Shared lanes

Two letter cells in the same lane (multi-line text, or `layout: 'vertical'`) share one write
head and one erase head:

- Each lane takes `order`, `order'`, and `speed` (§3.8) from its topmost character that has a
  lit dot (dot form) or a letter (glyph form) in the lane.
- Dot form: one head column per lane; its row mask covers all lines. Mask capacity is 24
  rows: 2 lines of the 5×7 font (16 rows) or 1 line of the 12×12 raster (12 rows).
- Glyph form: the topmost letter of a lane is the head column. Each lower letter in the lane
  is a latch-only column whose `tWrite` and `tErase` equal the head passage time at its row.
  The head column draws its trail cells over lower letters unchanged; with additive blending,
  a passing head brightens the letter it latches or erases.
- `layout: 'vertical'` is glyph form with each input line in its own lane, letters at row
  pitch; lanes go left to right at grid pitch `p`, and the block is centred at `xFrac`. A
  space keeps an empty row. With `letterForm: 'dot'`, vertical layout uses glyph form (and the
  glyph `letterHeight` default 0.08 when none is given) and warns once per `showMessage` call.
  This replaces `showVerticalMessage`.

#### 3.4.4 Fit and limits

- `sMin = H / ((nRows − 2) · rs)` (≈0.24 at defaults). With it, the row grid spans the
  visible plane even after `r0` rounds up by up to one row at the top (§3.6).
- Block size is measured on the grid, not on the quads: width = lane count × lane pitch
  (`p` for glyph form, `dotPitch · s · rs` for dot form); height = rows spanned × `s · rs`.
- Before fitting, drop dot-form lines past the 24-row mask, then drop whole characters from
  the end in reading order until the writer column count is at most `msgCapacity`.
- Fit loop, for both forms: first set `s ← max(sMin, s)`. At steep pitch or very small
  `letterHeight`, letters are therefore larger than `letterHeight` requests. Then repeat at
  most 8 times: (1) lay out at `s` with the block centred at plane X = 0; (2) shift every
  `topY` so the block lies inside `[y(1) − origin.y, y(0) − origin.y]` (`origin.y` stays `y(yFrac)`); (3) compute
  `Wfit`; (4) if the block is wider than `0.9 · Wfit` or taller than `0.9 · H`, set
  `s ← max(sMin, s · min(0.9 · Wfit / width, 0.9 · H / height))` and repeat, else stop.
- If the block still does not fit after the loop, drop characters (horizontal) or lanes
  (vertical) from the right until width ≤ `0.9 · Wfit`, and lines from the bottom (horizontal) or letters at
  the bottom of each lane (vertical) until height ≤ `0.9 · H`. Then repeat steps (1)–(3) once
  at the same `s`. Each message warns at most once for all drops.
- Last, every `laneX` gets the `xFrac` offset `(xFrac − 0.5) · Wfit` with the final `Wfit`;
  then the block shifts horizontally, if needed, so it lies inside `±Wfit / 2`.
- If no character remains (for example a message of only spaces), `showMessage` warns,
  changes nothing, fires no callback, and returns a no-op `cancel`; a queued empty message is
  skipped.

### 3.5 Column data

`uMsgColTex`: an RGBA float `DataTexture` of `3 × msgCapacity` texels (width 3, height
`msgCapacity`), nearest filtering, read with `textureLoad` at `(k, colIdx − uMsgStart)`. A
texture avoids per-instance dynamic `uniformArray` indexing and uniform-count limits on the
WebGL2 backend. `initMatrixRain` and `setMessageCapacity` allocate it at full size. JS writes
it only at show time and on `clearMessage({ exit: 'rain' })`.

Writer cells use `uMsgCellW` and `uMsgCellH`, which JS copies from `uCellW` and `uCellH` at
show time, so `setCellSize` during a message does not move the row grid away from the
schedule.

| texel | x | y | z | w |
|---|---|---|---|---|
| A (k=0) | `laneX` (plane-local) | `topY` (plane-local Y of mask row 0) | `mask` (bits, ≤ 24) | `glyph` (letter atlas index; −1 = dot form) |
| B (k=1) | `tWrite` (write head at mask row 0) | `tErase` (erase head at mask row 0) | `speed` (world units/s) | `scale` |
| C (k=2) | `flags` (bit 0 = latch-only, bit 1 = column not used by this message) | `colSeed = hash(seed, slot, 3)` | `r0` (grid row of mask row 0) | `trail` = `trailMin + hash(seed, slot, 2) · (trailMax − trailMin)`; a latch-only column copies its head column's `trail` |

`slot = colIdx − uMsgStart`. Slots follow lane order from left to right; within a lane the
head column comes first, then its latch-only columns from top to bottom. Writer columns that
the message does not use have flag bit 1 set. `trailMin` and `trailMax`
are the current trail bounds after `clampTrailRange` (§5), which owns the clamp.

### 3.6 Shader behaviour

Every column with `colIdx ≥ uMsgStart` takes the writer branch. The branch culls the cell
when `uMsgActive = 0` or flag bit 1 is set. Ordinary columns are unchanged except for the
backdrop dim (§3.10).

**Vertex (writer columns)**

- Lane position: `worldXZ = uMsgOrigin.xz + uMsgRight.xz · laneX`.
- Row grid: `cellY(r) = uMsgOrigin.y + topY + (r0 − r) · rs · scale`; mask row `k` is grid
  row `r = r0 + k`. The layout sets `r0` to the smallest value that puts grid row 0 at or
  above `y(0)`. No row jitter, spacing jitter, or scale jitter.
- Heads: `writeY(t) = uMsgOrigin.y + topY + (tWrite − t) · speed`, and the same with
  `tErase` for `eraseY(t)`. Both are linear in `t`.
- Trail distance `dist`: the smaller of the two head distances that are ≥ −0.5 (as the rain
  cull, `matrix-rain-tsl.js:557`), in row units. An unlatched cell is culled when neither head
  distance qualifies or `dist > trailRows(trail)` (§3.8).
  Latched cells skip the trail-window cull and the fragment trail discards
  (`matrix-rain-tsl.js:716`, `:724–726`).
- Latch: mask row `k` is latched when `mask` bit `k` is set and
  `tWrite + k·rs·scale/speed ≤ t < tErase + k·rs·scale/speed`.
- Latch-only columns draw only latched cells.
- Writer columns bypass: boot cascade, density, frustum flag, spawn wave, sector and height
  masks, reverse, speed modulation (breathing, burst, zone, entrainment, `uSpeedMul`), scan
  phase lock, head wave and category-C transforms, sway, shimmer, gravity, spiral, Z rotation,
  drip, head overshoot, perspective skew, Morse, and end-of-life freeze, fade, and flash.
- Reduced motion does not change `writeSpeed`; the default 4.0 is inside the rain speed range.
- Varying `vMsgCell` (replaces `vLockState`): `(latched, glyphIdx, latchAge, form)`, with
  `form` 0 = rain cell, 1 = glyph-form writer cell, 2 = dot-form writer cell.
  `glyphIdx` is the letter atlas index for glyph form; for dot form the vertex shader sets it
  to the rain-atlas index
  `floor(h2(vec2(colSeed · 97 + k, floor(t · uMsgDotHz))) · uGlyphCount)`, with the existing
  `h2` (`matrix-rain-tsl.js:27`).

**Fragment (writer cells)**

- Not latched: ordinary rain glyph and trail brightness from `dist`.
- Latched: colour and alpha use head values (`dist = 0`, trail factor 1, head colour), times
  `uMsgBoost`, with the existing 1.5× flare decaying over 1 s from latch.
- Latched, glyph form: for `latchAge < uMsgSettleTime` the cell shows the mutating rain
  glyph; after that it samples `uMsgAtlas` and uses its alpha as coverage, and it skips POM,
  glyph chromatic aberration, edge glow, and normal mapping (these sample the rain atlas).
- Latched, dot form: rain-atlas glyph `glyphIdx` with the ordinary rain glyph passes.
- Latched cells skip hue drift, glyph spin, inversion, and glyph flash.
- When the erase head passes, the cell becomes that head's trail, so the letter turns back
  into rain without a separate fade.
- All writer cells multiply alpha by `1 − uMsgFade` (§3.9).
- `uMsgTrailBoost` and `uMsgTrailDecay` keep their meaning, applied to writer trails.

**One formula, two copies.** `matrix-rain-message.js` owns the head, row, and latch formulas
(`writerHeadY`, `writerCellY`, `latchWindow`). The TSL copy in `matrix-rain-tsl.js` cannot
import JS at shader run time. Each copy cites the other by name. Node tests cover the JS copy;
the browser check AC-3 covers the TSL copy.

### 3.7 Letter atlas

- At show time `buildLetterAtlas(chars, font)` draws the unique characters of the message
  into a canvas grid: white glyph on transparent. Cell height `pxCellH = 128` px, width
  `round(128 · uCellW / uCellH)` px, so the cell matches the quad aspect. Font default
  `bold 96px monospace`, option `font`.
- Texture: `CanvasTexture`, linear filtering, mipmaps, `flipY = false` (the shader uses the rain atlas cell UV mapping). `uMsgAtlas` hot-swaps `.value`
  (same pattern as `phosphorPrevTex`); a 1×1 transparent texture is bound while idle.
  `uMsgAtlasGrid` holds the grid size. The previous atlas texture is disposed on swap.
- The letter atlas is independent of `charSet`. Dot form does not use it.

### 3.8 Schedule

`matrix-rain-message.js` computes all times once at show time (`t0` = message clock now).
`hash(...ints)` is the deterministic `[0, 1)` hash of uint32 inputs, exported from
`matrix-rain-message.js`; it owns every JS-side `hash` in §3.5 and §3.8, and tests pin its
values. `seed` is a uint32: a given number is converted with `Math.floor(seed) >>> 0`; the
default is a random uint32 per call.

Subscripts: `c` is the non-space character index in input order (line index, then character
index within the line after any right-to-left reversal); `l` is the index, from left to right, of the lanes that have a head column; `i`
is the writer slot (§3.5). Column `i` takes `order`, `order'`, and `speed` of its character
(for a shared lane, its topmost character, §3.4.3); `order_i`, `order'_i`, and `speed_i` are
those values for column `i`.

- `order_c ∈ [0, 1]` from `cascade`, using the lane centre X `x` of the character's first lane:
  `u = (x − xMin) / (xMax − xMin)` over the first lanes of all characters (`u = 0.5` with one lane). `'left'` u,
  `'right'` 1 − u, `'center-out'` |u − 0.5| · 2, `'random'` and `'rain'` `hash(seed, c)`.
- `speed_c = writeSpeed`, except `'rain'`: `writeSpeed · (0.8 + 0.4 · hash(seed, c, 1))`.
- `fall_i = (y(0) − (origin.y + topY_i)) / speed_i`: time for the write head to fall from the
  visible plane top to mask row 0.
- `tWrite_i = t0 + fall_i + min(order_i · revealDuration + j_i, revealDuration)`. The jitter
  `j_i = 0.15 · hash(seed, l, 5)` s for a dot form column in lane `l`, and 0 for glyph form. A
  head with order 0 and no jitter enters the view at `t0`.
- `tHold` = the latest latch time of any cell, including row offsets `k·rs·scale_i/speed_i`.
  `onHold` fires at `tHold`.
- `tErase_i = tHold + holdDuration + fall_i + order'_i · releaseSpread`. `order'_c` comes
  from `exitCascade` by the `order_c` rules, except that `'random'` and `'rain'` use
  `hash(seed, c, 4)`; `exitCascade` takes the `cascade` values, and `'rain'` there changes no
  speed. No erase head enters the view before `tHold + holdDuration`.
- `trailRows(trail) = min(4.42 / trail, 1.2 · nRows)`, the same bound as the rain
  trail-window cull (`matrix-rain-tsl.js:556`; each copy cites the other).
- `tEnd` is the time the last erase trail end passes `y(1)`; over an empty set of used
  columns, `tEnd = now`:

  ```
  tEnd = max_i (tErase_i + (topY_i − (y(1) − origin.y) + trailRows(trail_i) · rs · scale_i) / speed_i)
  ```

Defaults: `writeSpeed` 4.0, `revealDuration` 2.0, `holdDuration` 4.0, `releaseSpread` 0.6,
`cascade` `'left'`, `exitCascade` `'random'`.

### 3.9 State machine (JS)

`idle → writing → holding → erasing → idle`. Transitions compare the message clock with
`tHold`, `tHold + holdDuration`, and `tEnd`; the tick does no per-column work. Per-frame
message work: the camera-anchor plane update (camera anchor only), the `uMsgFade` ramp
(`exit: 'fade'` only), and the backdrop rectangle and dim envelope (§3.10).

- `clearMessage({ exit, fadeDuration })` from `writing` or `holding` moves to `erasing`; in
  `erasing` it applies the same rules and stays in `erasing`; from `idle` it does nothing. A
  clear never makes `tEnd` later.
  - `exit: 'rain'` (default): a column whose write head has not entered the view
    (`tWrite_i − fall_i > now`) gets flag bit 1 (unused). Every other column gets
    `tErase_i = min(tErase_i, now + fall_i + order'_i · 0.3)`, so its erase head enters from
    `y(0)` like the write head; the `min` leaves erase heads already in view unchanged. `tEnd` becomes the smaller of its old value
    and the §3.8 value over the used columns. JS rewrites `uMsgColTex` once. While a fade
    runs, a rain clear does nothing.
  - `exit: 'fade'` starts the `uMsgFade` ramp 0 → 1 over `fadeDuration` (default 0.8 s) and
    sets `tEnd = min(tEnd, now + fadeDuration)`. It writes no texel. While a fade runs, a
    second fade clear does nothing.
  - At `idle`, `uMsgFade` returns to 0.
- `exitGlitch: true` calls `_doGlitch(0.8, 0.3)` (today's defaults) on every entry to
  `erasing`.
- Callbacks: `onHold` fires once, only if the clock reaches `tHold` before a clear.
  `onComplete(reason)` gets `'done'` (ended by its schedule), `'cleared'` (by
  `clearMessage`), or `'replaced'`.
  `onComplete` fires once when the message ends: at `idle` by its schedule or by
  `clearMessage`, or when a new `showMessage` replaces it. On a replacement it fires after
  the new message is active.
- The queue advances only on the transition to `idle`, never on a replacement. At `idle` the
  tick fires `onComplete` first and then, in the same tick, starts the next queued message
  only if no message is active; if `onComplete` called `showMessage`, the queue waits for the
  next `idle`.
- A new `showMessage` while active replaces the message: the old one ends at once
  (`uMsgActive` stays 1, `uMsgColTex` is rewritten), and `uMsgFade` returns to 0 with any fade
  ramp cancelled. `queueMessage` waits for `idle`; called at `idle`, it acts as `showMessage`.
- `destroy()` ends the message without callbacks, drops the queue, and disposes the letter
  atlas and column data textures.

### 3.10 Backdrop dim

The tick projects the four plane corners of the text block and writes `uMsgRect` (screen UV
min/max) and `uMsgPlaneDist` (view depth of the plane at the block centre). For ordinary rain
cells, `rectMask` is 1 inside the rectangle and falls linearly to 0 over a 0.03 UV feather
outside it. A cell whose view depth (camera-space −z) exceeds `uMsgPlaneDist` multiplies its
brightness by `1 − uMsgDim · rectMask`. Cells in front of the plane are not dimmed. This
replaces the `Discard()` band suppression.

The tick writes `uMsgDim = dimBackdrop · e · (1 − uMsgFade)` (default `dimBackdrop` 0.6). The
envelope `e` rises linearly 0 → 1 over 0.5 s from `t0` and falls linearly 1 → 0 over the
last 0.5 s before `tEnd`: `e = clamp(min(e0 + (t − t0) / 0.5, (tEnd − t) / 0.5), 0, 1)`, where
`e0` is the value of `e` when the message was shown (0 from `idle`; a replacement keeps the
current value). During an `exit: 'fade'` ramp the `tEnd` term is 1, because the
`1 − uMsgFade` factor already ramps the dim. At `idle`,
and on any frame where a block corner is behind the camera (clip w ≤ 0), `uMsgDim = 0`.

### 3.11 New uniforms

| Uniform | Default | Note |
|---|---|---|
| `uMsgActive` | 0 | 1 while a message is not `idle` |
| `uMsgStart` | 1e9 | first writer column index; `initMatrixRain` and `rebuildGeom` set `nCols` |
| `uMsgColTex` | 1×1 zero texture | column data (§3.5); `initMatrixRain` binds the 3 × `msgCapacity` texture |
| `uMsgCellW`, `uMsgCellH` | 0.12, 0.08 | show-time cell size (§3.5) |
| `uMsgOrigin` | (0, 0, 0) | plane origin |
| `uMsgRight` | (1, 0, 0) | plane right vector |
| `uMsgAtlas` | 1×1 transparent texture | letter atlas (§3.7) |
| `uMsgAtlasGrid` | (1, 1) | letter atlas grid columns, rows |
| `uMsgSettleTime` | 0.25 | s, from `settleTime` |
| `uMsgDotHz` | 2.0 | from `dotMutateHz` |
| `uMsgFade` | 0 | `exit: 'fade'` ramp |
| `uMsgRect` | (0, 0, 0, 0) | backdrop rectangle, screen UV |
| `uMsgPlaneDist` | 0 | view depth of the plane |
| `uMsgDim` | 0 | tick-written dim (§3.10) |

`uMsgBoost`, `uMsgTrailBoost`, and `uMsgTrailDecay` keep their current defaults. The `boost`
option sets `uMsgBoost` at show time.

### 3.12 Motion stack

Writer columns are layer 10 (hard override) for their whole life, not only after a lock.
`CLAUDE.md` "Motion stack" changes "message lock" to "message writer columns" and states
that writer columns skip layers 2–9. Layer 2 drops "message reserve conditions".

---

## 4. API

```js
const cancel = handle.showMessage(textOrLines, {
  letterForm:     'glyph',      // 'glyph' | 'dot'
  layout:         'horizontal', // 'horizontal' | 'vertical'
  anchor:         'world',      // 'world' | 'camera'
  xFrac:          0.5,          // block centre, screen UV (0 = left)
  yFrac:          0.5,          // block centre, screen UV (0 = top)
  letterHeight:   undefined,    // fraction of screen height; default 0.08 glyph, 0.25 dot
  lineSpacing:    2,            // whole rows between line tops (glyph); dot uses a 2-row gap
  msgDepth:       5.0,          // horizontal world units in front of the camera
  font:           'bold 96px monospace', // glyph form letter atlas font
  cascade:        'left',       // 'left' | 'right' | 'center-out' | 'random' | 'rain'
  exitCascade:    'random',
  revealDuration: 2.0,          // s
  holdDuration:   4.0,          // s
  releaseSpread:  0.6,          // s
  writeSpeed:     4.0,          // world units/s
  settleTime:     0.25,         // s, glyph form scramble before settle
  dotMutateHz:    2.0,          // dot form glyph change rate
  boost:          2.0,
  dimBackdrop:    0.6,
  exitGlitch:     false,
  seed:           undefined,    // number; default random per call
  onHold,
  onComplete,                   // onComplete(reason): 'done' | 'cleared' | 'replaced'
}); // returns cancel(): clearMessage({ exit: 'rain' }) if this message is still active

handle.clearMessage({ exit: 'rain' | 'fade', fadeDuration });
handle.queueMessage(textOrLines, opts); // returns nothing
handle.clearQueue();
handle.setMessageCapacity(n);       // rebuilds geometry; no-op + warn while active
handle.setMsgTrailBoost(boost, decay);
```

`showMessage` clamps `writeSpeed` to at least 0.1 world units/s, and `revealDuration`,
`holdDuration`, and `releaseSpread` to at least 0.

**Removed** (no compatibility layer; the callers are `matrix-3d.html` and the slogan cycles in
`matrix-rain-webgpu.js`, which this change updates): `showVerticalMessage`,
`setMessageReserves`, `setMsgBandSuppress`, `setMsgSettleSharpness`, `setSettleSetBlend`,
`setMsgFadeSpread`, and the `showMessage` options `tolMultMin`, `tolMultMax`, `tolMinScale`,
`spawnChance`, `trackCamera`, `freezeTrailDuration`, `fadeSpread`, `fadeDir`, `fadeDuration`,
`exitGlitchIntensity`, `exitGlitchDuration`.

**Changed**: `cascadeDir` is renamed `cascade`; `lineSpacing` changes unit from screen UV
(default 0.12) to whole rows (default 2); the geometry option `spawnReserves` becomes
`msgCapacity`.

## 5. Code and callers changed

| Location | Change |
|---|---|
| `matrix-rain-message.js` (new) | Layout, lanes, schedule, mask packing, formula owners. Pure JS. |
| `matrix-rain-dotfont.js` (new) | 5×7 ASCII 32–126 bitmap table. |
| `matrix-rain-geometry.js` | Appended writer block replaces ring reserves, `reserveOrigYOff`, `_reservePool`; remove `aLockState` and `aFreezeUntil`. |
| `matrix-rain-tsl.js` | New uniforms (§3.11); writer branch; remove lock path, band suppression, the old fade path (`uMsgFadeStart`, `uMsgFading`, `uMsgRevealProgress`), the dead stub `_removedBuildMsgColumnMaterial`, and uniforms `uMsgRevealProgress`, `uMsgRevealY`, `uMsgRevealBand`, `uMsgRevealActive`, `uMsgXMin`, `uMsgXMax`, `uMsgBandSuppress`, `uMsgSettleSharpness`, `uSettleSetBlend`, `uMsgFadeStart`, `uMsgFadeDuration`, `uMsgFading`, and the freeze-trail path (`aFreezeUntilAttr`, `vMsgMeta.w`, `isFrozenF`). |
| `matrix-rain-webgpu.js` | New `_doShowMessage`, letter atlas, plane update, backdrop rect, state machine, `rasterDots`; `N_ROWS` at the surviving `nRows` site (§3.2). Remove the message tick block, `_assignOrderedLineSlots`, `_slotCanUseColumnScreenX`, `_neighborAssignedBounds`, `_claimReserve`, `_releaseReserve`, `_projectVisibleColumnsAtWorldY`, `_yOffForHead`, `_writeLockRows`, `_writeFreezeUntilRows`, `_clearAllLocks`, `_headYjs`, `_assignMsgSlotColumn`, `_h2js`, and every other helper called only from removed code. |
| `matrix-rain-webgpu.js` slogan cycles (`:1832–1886`) | Each slogan still uses `showMessage`; the next one starts from a 1.5 s timer set in `onComplete`, instead of a fixed `rv + hd + fd + 1.5` period; it forwards every §4 option present in `msgOpts` and drops removed options. Each mode (Mossad, CCP) keeps its own timer and its own generation counter, which each cycle start increments. `onComplete` and the timer callback act only if their generation is still current, and `onComplete` schedules the next slogan only for reason `'done'` or `'cleared'`. A slogan that another message replaces ends its chain, so two modes (`matrix-3d.html` allows both at once) never alternate every 1.5 s. |
| `matrix-3d.html` | Message panel: form and anchor selects, letter height, cascade, exit cascade, with snapshot keys `msgForm`, `msgAnchor`, `msgLetterHeight`, `msgCascade`, `msgExitCascade`. Remove the tolerance, spawn, band-suppress, settle-sharpness, and Fade (`ctl-msg-fade`) controls and their snapshot keys (`msgBandSuppress`, `msgSettle`, `msgSpawn`, `msgTolMultMin`, `msgTolMultMax`, `msgTolScale`, `msgFade`), also in the snapshots `def.json` and `latest.json`. `_getMsgOpts()` returns only §4 options. The show handler (`:1962–1971`) passes only §4 options; the snapshot restore (`:2681–2682`) drops the removed setters; the bindings at `:1977` and `:1979` go with their controls. |
| `matrix-rain-webgpu.js` `rebuildGeom` (`:1606–1615`) | Remove the `aLockState`/`aFreezeUntil` re-attach and the message clear at `:1620`; set `uMsgStart`. |
| `matrix-rain-geometry.js` and `matrix-rain-webgpu.js` trail clamp | Add exported `clampTrailRange(min, max)` (returns `[tMin, tMax]`) in `matrix-rain-geometry.js`; it replaces the two copies at `matrix-rain-geometry.js:117–118` and `matrix-rain-webgpu.js:2237–2238`, and the writer code calls it. |
| `tests/matrix-rain-message.test.js` (new) | T1 tests (AC-11). |
| `tests/matrix-rain-tsl.test.js:118–120` | Replace removed-uniform default tests with §3.11 defaults. |
| `tests/cluster-geometry.test.js` | Replace `spawnReserves` reserve tests with writer block tests on `buildClusterArrays` (column count `nCols + msgCapacity`, writer columns at indices `[nCols, nCols + msgCapacity)`, zero attributes). |
| `CLAUDE.md`, `PROGRESS.md` | API table, uniform table, motion stack, file structure. |
| Superseded specs | Add a "Superseded by SPEC-message-reveal-v3" line under each status. |

## 6. Acceptance criteria

| ID | Criterion | Verification |
|---|---|---|
| AC-1 | Glyph form shows the correct Latin letters on `matrixcode`, `matrix1999`, `latin`, and `ascii`. | Browser screenshot per charset, message `WAKE UP NEO`. |
| AC-2 | `为人民服务` renders correctly in glyph form and as 12×12 dots in dot form. | Browser screenshot. |
| AC-3 | No writer head jumps: `writerHeadY` is linear and continuous in `t`; on screen, each head's (write and erase) drawn cell, measured on screen in plane-local Y, never moves up and stays within one row of `writerHeadY(t) − uMsgOrigin.y` in every frame. | Unit test on `writerHeadY`; browser frame capture of 3 columns over the reveal and over a `clearMessage({ exit: 'rain' })`. |
| AC-4 | Letter cells sit on a constant pitch on the plane; lines align to one lane grid. | Unit tests on layout output; screenshot at rest. |
| AC-5 | Each lane's write head passes mask row 0 inside `[t0 + fall_i, t0 + fall_i + revealDuration]`; `onHold` fires within one frame of `tHold`; `onComplete('done')` within one frame of `tEnd`. | Unit tests on the schedule; browser console timestamps. |
| AC-6 | After a 30° azimuthal orbit (about world Y, pitch unchanged) during hold: world anchor keeps letter order and plane spacing; camera anchor moves letter screen positions by ≤ 1 px. | Browser screenshots before and after orbit. |
| AC-7 | `showMessage` never calls `rebuildGeom()`. | Code search on the show path; browser counter. |
| AC-8 | No per-cell attribute write or upload for messages; `uMsgColTex` writes only at show and on `clearMessage({ exit: 'rain' })`. | Code search: no `needsUpdate` in message code except the two textures. |
| AC-9 | With head wave, speed entrainment, scan phase lock, gravity, spiral, and shimmer at maximum, writer columns keep their lanes and timing. | Browser check. |
| AC-10 | No reference to removed names (§4, §5) or to the renamed options `cascadeDir` and `spawnReserves` remains in `*.js`, `*.html`, root `*.json`, `tests/`, or `CLAUDE.md`. `fadeDuration` as a `clearMessage` option is allowed. | `rg -w` for each removed name; `fadeDuration` hits are checked by hand; `vMsgMeta.w` is checked as part of the `isFrozenF` path. |
| AC-11 | Full suite passes; new tests cover layout, lanes, schedule, mask packing, fit limits, and the dot font table (95 entries, 7 rows, 5 bits). | `npm test`. |
| AC-12 | Forced WebGL2 backend renders both forms. | Browser check with WebGPU disabled. |
| AC-13 | Docs updated per §5. | Review of `CLAUDE.md` and `PROGRESS.md` diff. |

## 7. Execution plan

Baseline before T1 (2026-12-10, revision `1483c73`): `npm test` passed 132 tests in 4 files. From T2 until T5, the old
message path is broken (it derives `nRows` from the instance count, which the writer block
changes); rain without messages must keep working.

| ID | Task | Criteria | Depends | Verification | State |
|---|---|---|---|---|---|
| T1 | `matrix-rain-message.js` + `matrix-rain-dotfont.js` with tests | AC-3, AC-4, AC-5, AC-11 | — | `npx vitest run tests/matrix-rain-message.test.js` | complete 2026-12-10: 59 tests pass; full suite 191 pass in 5 files; a mutation check of 4 logic changes failed the tests each time. AC-3/AC-4/AC-5 unit parts only; browser parts stay with T5/T7 |
| T2 | Appended writer block in geometry, `N_ROWS` in `updateFrustumCull`; remove ring reserves; `clampTrailRange`; update `tests/cluster-geometry.test.js` | AC-11 | — | `npm test`; browser: rain unchanged | complete 2026-12-10: `npm test` 194 pass in 5 files (writer block, `clampTrailRange`, `clampMsgCapacity` tests). Browser: `matrix-3d.html` in puppeteer headless Chrome, SwiftShader, both backends; same console warnings and no errors before (HEAD `e5864a9`) and after; rain renders, writer block stays culled (`aFrustumVis` 0, `_resetFrustumVis` covers rain only). Lit-pixel fraction over 4 seeds per arm overlaps (WebGPU 0.018–0.032 before, 0.015–0.037 after); mean is 14–20 % lower after, which the removed 48 inner-ring reserve columns can explain. Hardware GPU not checked |
| T3 | TSL uniforms, column data texture, vertex writer branch | — | T1, T2 | Browser: shader compiles on both backends, rain unchanged | complete 2026-12-10: `npm test` 198 pass in 5 files (§3.11 default tests). Browser: same harness as T2, both backends, no console errors, same warnings as before; lit fraction 0.026 (WebGPU) and 0.037 (WebGL2), inside the T2 ranges. `uMsgActive` stays 0, so the writer branch compiled but did not draw; T5 checks it draws |
| T4 | TSL fragment: latch, letter atlas, dot glyphs, erase, fade, backdrop; remove `aLockState` and `aFreezeUntil` from geometry and shader together; remove every shader read of an old uniform (§5 `matrix-rain-tsl.js` row) | — | T3 | Browser: shader compiles on both backends, rain unchanged | complete 2026-12-10: `npm test` 198 pass in 5 files. Browser: same harness as T2, both backends, no console errors, same warnings; lit fraction 0.029 (WebGPU) and 0.026 (WebGL2), inside the T2 ranges. `rebuildGeom` no longer re-attaches the two attributes (from the §5 `rebuildGeom` row). Old uniforms stay in `makeUniforms` for T5. Writer fragment not yet drawn; T5 checks it |
| T5 | `matrix-rain-webgpu.js`: show/clear/queue, atlas build, plane, state machine, slogan cycles; remove old code, the old uniforms in `makeUniforms` together with the JS that writes them, and every `matrix-3d.html` call of a removed method (`:1962–1971`, `:1977`, `:1979`, `:2681–2682`) | AC-3, AC-5, AC-6, AC-7, AC-8 | T1–T4 | Browser: writer heads fall in lanes, both forms latch; `rg` | complete 2026-12-10: `npm test` 195 tests, 194 pass; the 1 failure is the pre-existing random test `adjacent squads in the same cluster have different phase seeds` (squad phases clamp to 0), which passed 2 of 2 reruns alone. Browser (puppeteer headless Chrome, SwiftShader, `matrix-3d.html` with a scratch debug hook `window.__u = uniforms`, clock frozen and stepped): on both backends glyph form `WAKE UP` and dot form `HI 42` show falling write heads, partial write, full hold, and erase at the scheduled times; dot masks match the 5×7 font. API run on both backends: `onHold`, fade clear (`uMsgFade` 0.40 at 0.2 s of 0.5 s), `'cleared'`, queue start at idle, `'replaced'`, rain clear, empty message no-op, `setMessageCapacity(64)`; no page errors. `rg -w` over `*.js`/`*.html` finds removed options only in `_getMsgOpts` (T6). Screenshots in a session scratch folder, not stored. Unverified: letter atlas mipmaps (this Chrome rejects three's mipmap shader, `@interpolate(flat, either)`); faint letter ghosts after the end, probably phosphor at the low SwiftShader frame rate |
| T6 | Demo panel, settings snapshot, `_getMsgOpts` | — | T5 | `rg`; manual demo run | complete 2026-12-10: `rg` finds no removed control ID or snapshot key in `matrix-3d.html`, `def.json`, `latest.json`. Browser (headless, WebGPU, SwiftShader): panel set to dot form, cascade right, letter height 0.3, text `OK`, SHOW gives an active message with 10 dot-form writer columns, no errors. `npm test` not rerun: no tested file changed. Snapshot save/restore not run in the browser |
| T7 | Browser verification on WebGPU and WebGL2 | AC-1, AC-2, AC-3, AC-4, AC-6, AC-9, AC-12 | T6 | Screenshots stored under `memory/` or linked here | complete 2026-12-11. Environment: headful Chrome 146 on an RTX 4070 SUPER, WebGPU and forced WebGL2 (`navigator.gpu` removed), revision `2d17638`; evidence and scripts in `memory/evidence-message-reveal-v3/`. Two shader defects found and fixed: `08145a2` (interpolated `vMsgCell.y` arrived as n − ε, so the letter atlas cell was wrong) and `2d17638` (glyph chroma added the rain glyph to letter cells). AC-1: correct letters on all four charsets, both backends; rain cells in front of the plane overlap some letters, as §3.10 allows. AC-2: glyph form correct; dot form renders 12×12 rasters; the owner accepted dot form on 2026-12-11 from `t7-ac2-both-backends.jpg` and `t7-latin-both-forms.jpg` (5×7 Latin, `ac2latin.mjs`). AC-3: 17 samples per backend over reveal and rain clear, measured head cell centre within 1 row of the projected head except one WebGPU sample (−2.5 rows) where the head glyph was a blank `ascii` glyph; no upward move at thresholds 90–170. AC-4: one lane grid, pitch 0.1496 wu, line gap 2 rows. AC-6: world anchor keeps order and spacing; camera anchor letter bounding box moves ≤ 1 px, centroid ≤ 0.57 px. AC-9: lanes, `topY` and `tWrite − t0` identical with motion effects at maximum. AC-12: both forms render on WebGL2 on hardware. AC-5 browser part: `onHold` 1.6 ms after `tHold` (frame 16.7 ms) on both backends; `onComplete('done')` fires, its `tEnd` offset is covered by unit tests only. Headless SwiftShader results from 2026-12-10 are superseded: mipmaps load without errors and no ghost letters remain 1 s after the end at 60 fps. |
| T8 | Docs and superseded-spec notes | AC-10, AC-13 | T7 | Diff review | complete 2026-12-11: `CLAUDE.md` (motion stack, API table, `showMessage` options, uniform table, file structure), `PROGRESS.md`, superseded notes in five specs. AC-10 `rg -w` over `*.js`, `*.html`, root `*.json`, `tests/`, `CLAUDE.md`: no removed name; `fadeDuration` only as the `clearMessage` option; `vMsgMeta.w` unused. `npm test` 195/195. |

## 8. Risks and unverified items

- **Verified 2026-12-10 (software renderer only)**: `textureLoad` on an RGBA float
  `DataTexture` in the vertex stage returns exact float32 values (largest relative error
  4.5e-8 for values 1234.5678, 16777215, −13, 0.00049) on the WebGL2 backend
  (`forceWebGL: true`) and on the WebGPU backend. Environment: three 0.183.2, puppeteer
  21.11.0 headless Chrome with SwiftShader; throwaway page, not committed. A hardware GPU check
  passed on 2026-12-11 (AC-12, RTX 4070 SUPER, WebGL2 and WebGPU). The fallback below is kept only for a hardware failure there. Fallback: a half-float texture with times stored relative to a fallback-only uniform
  `uMsgT0` (= `t0`), each time split into a whole-seconds half and a fraction half (step
  ≤ 0.0005 s). Half-float holds integers exactly only up to 2048, so the fallback supports
  messages up to 2048 s (there `showMessage` shortens `holdDuration` so `tEnd − t0 ≤ 2048` and
  warns; if a hold of 0 still exceeds 2048 s, it warns and ignores the message as it does an
  empty one) and splits `mask` into three 8-bit parts; the extra halves go in a fourth texel.
- **Accepted by the owner 2026-12-11 (no SDF bake)**: canvas letter atlas sharpness at
  `letterHeight` above 0.15 with linear filtering; an SDF bake is the fallback if edges look
  soft. The letter atlas cell is 128 px high. At 960×540 a 0.40 letter is about 135 px high
  (1.05× magnification); at 1920×1080 it is about 235 px (1.8×). The 10–90 % rise across the
  left stem of `N` at 1920×1080 is 12 px at 0.15 and 28 px at 0.40, so the edge widens with
  letter size; this metric is not calibrated and includes bloom. Evidence:
  `memory/evidence-message-reveal-v3/s8-letter-sharpness.jpg` (`sharp.mjs`).
- **Visual tuning, done 2026-12-11**: quad width (`uCellW · 2.2 · s` = 0.264 s) is larger
  than the lane pitch in both forms, so rain glyphs on adjacent lanes overlap during write and
  erase passes. The owner chose `dotPitch` 1.25 (lane pitch 0.185 s, 1.4× overlap) from 1.0,
  1.25, 1.5 and 1.78: glyphs stop touching, the 5×7 letter keeps a width/height of 0.89, and
  long text shrinks 20 % more to fit (`WAKE UP NEO` scale 0.65 → 0.52). Evidence:
  `memory/evidence-message-reveal-v3/s8-dot-pitch.jpg` (`pitch.mjs`, needs a
  `globalThis.__dotPitch` hook in `pitchOf`). Glyph-form passes were judged in T7.
- **Cost**: the writer block adds `msgCapacity · nRows` instances (15,360 at defaults, +21 %
  vertex invocations at `nCols` 600); idle writer cells cull at the first branch. Measured
  2026-12-11 (headful Chrome 146, RTX 4070 SUPER, 960×540, vsync and frame-rate limit off,
  3 repeats of 8 s, alternate order; `cost.mjs`, `cost-*.json` in the evidence folder). WebGPU
  mean frame time: `1483c73` (before T2) 1.277–1.299 ms; HEAD idle capacity 128
  1.255–1.322 ms; HEAD with a two-line message held 1.292–1.315 ms; HEAD idle capacity 256
  1.262–1.306 ms. The difference is inside the repeat spread (about 0.07 ms). WebGL2 stayed
  capped at 60 fps with the same flags, so its cost is not measured; all four cases hold a
  mean of 16.6–18.0 ms.
- The trail-window cull now takes the minimum of two head distances. Checked 2026-12-11 by
  reading `matrix-rain-tsl.js` (writer branch): `dist` is the distance to the nearest head
  that has passed the cell, so `dist ≤ maxVisible` keeps the union of the two trail windows
  and culls rows ahead of both heads, rows between the heads beyond the write trail, and rows
  beyond the erase trail.

## 9. Reviewer file list

`specs/SPEC-message-reveal-v3.md`, `matrix-rain-webgpu.js` (message state, `_doShowMessage`,
slogan cycles, `rebuildGeom`, handle message methods, tick message block),
`matrix-rain-tsl.js` (uniforms, vertex lock and placement path, fragment lock and POM path),
`matrix-rain-geometry.js` (reserve block, attribute layout), `matrix-rain-glyphs.js`
(`charToGlyphIdx`), `matrix-3d.html` (message panel, settings snapshot, `_getMsgOpts`),
`tests/cluster-geometry.test.js`, `tests/matrix-rain-tsl.test.js`, `CLAUDE.md` (motion stack,
API, uniforms, accessibility).

## 10. Review log

| Pass | HIGH | MEDIUM | LOW | Trend | Lines after fix |
|---|---|---|---|---|---|
| 1 | 7 | 20 | 7 | first pass | 440 |
| 2 | 7 | 8 | 6 | 34 → 21, falling | 463 |
| 3 | 5 | 14 | 9 | 21 → 28, rising; reader read more files (coverage) | 487 |
| 4 | 1 | 15 | 7 | 28 → 23, falling | 518 |
| 5 | 2 | 9 | 7 | 23 → 18, falling | 530 |
| 6 | 1 | 8 | 5 | 18 → 14, falling | 550 |
| 7 | 0 | 11 | 7 | 14 → 18, rising; reader read `def.json` and `latest.json` (coverage) | 563 |
| 8 | 0 | 6 | 7 | 18 → 13, falling | 570 |
| 9 | 0 | 2 | 5 | 13 → 7, falling | 573 |

Pass 1 rejected findings: none. Pre-existing, not blocking: `CLAUDE.md` uniform table lists
`uMsgCascadeMode`, `uMsgCenter`, `uMsgWorldXMin/Max`, which `makeUniforms()` does not define.
Passes 2–9 rejected findings: none. Pre-existing, not blocking (passes 2–3): `CLAUDE.md` gives
the `speedRange` default as `[1.2, 8.0]` (code: `[0.8, 4.0]`, `matrix-rain-webgpu.js:145–146`)
and says `setSpeedRange`/`setTrailRange` rebuild geometry (code updates attributes in place,
`:2220–2247`). Pre-existing, not blocking (pass 4): `CLAUDE.md` names `demo.html` (the demo is
`matrix-3d.html`), and its file structure omits `matrix-rain-geometry.js`,
`matrix-rain-glyphs.js`, and `matrix-3d.html`. Pre-existing, not blocking (pass 5): `CLAUDE.md`
describes `trailRange` in world units; in code `aTrail` is a per-row decay rate
(`matrix-rain-tsl.js:551`, `:715`).

Loop state: 9 passes used, loop ended. The owner paused the loop after pass 3 on 2026-11-27, resumed it
with "continue" on 2026-12-10 (passes 4–8), and on the same day raised the limit to pass 12.
On 2026-12-10 the owner decided: "ok, approve after pass 9 if no HIGH, and start impl". Pass 9 found no HIGH,
so the spec is approved without a zero-issue pass. All pass 9 findings are fixed; the pass 9
fixes have not been reviewed. Findings that implementation finds are fixed in this spec.
