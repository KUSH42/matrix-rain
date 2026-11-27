# Handover — Message Reveal v3 spec

**Date**: 2026-11-27
**Spec**: `specs/SPEC-message-reveal-v3.md` (494 lines)
**State**: Draft, not approved, not implemented, not committed.

## Status

- The spec review loop ran 3 passes. The owner stopped the loop after pass 3 fixes.
- Every finding from passes 1–3 is fixed in the spec. No finding was rejected.
- Pass 3 fixes have not been reviewed by a fresh reviewer.
- No production code, tests, or docs were changed for v3.

| Pass | HIGH | MEDIUM | LOW | Total | Note |
|---|---|---|---|---|---|
| 1 | 7 | 20 | 7 | 34 | first pass |
| 2 | 7 | 8 | 6 | 21 | falling |
| 3 | 5 | 14 | 9 | 28 | rising; the reviewer read whole files (geometry, both test files), so this is coverage, not churn |

Pass allowance: 3 of 10 initial passes used. The allowance spans sessions.

## Owner decisions (recorded in spec, D1–D4)

- D1: both letter forms; `letterForm: 'glyph'` is the default, `'dot'` is optional.
- D2: both anchors; `anchor: 'world'` is the default, `'camera'` is optional.
- D3 (delegated): glyph form uses a canvas letter atlas built at show time, so text works on
  every `charSet` and CJK works.
- D4 (delegated): writer columns are a block appended after the rain columns.

## Design summary

- Dedicated writer columns on a vertical message plane at `msgDepth` (5.0) in front of the
  camera. Each lane has a linear write head and a later linear erase head.
- A cell is latched between the write head and the erase head passing it. No head stops,
  snaps, or teleports.
- Per-column data lives in a 3 × `msgCapacity` RGBA float `DataTexture` (`uMsgColTex`), not in
  per-cell attributes and not in a `uniformArray`.
- All layout and schedule formulas are owned by the new pure module `matrix-rain-message.js`;
  the TSL shader holds a cited copy.

## Areas that changed most in pass 3 fixes (review first)

1. §3.6 fragment rules for latched cells: head values for colour and alpha, `form` field in
   `vMsgCell`, and the rain-atlas passes that glyph-form cells skip.
2. §3.9 callbacks and queue: the queue advances only on the transition to `idle`; replacement
   fires `onComplete` and resets `uMsgFade`.
3. §3.4 layout: canvas data enters the pure module as inputs (`rasterDots`, advances);
   `lineSpacing` is now whole rows (default 2); vertical fit and drop rules.
4. §3.5: show-time cell size (`uMsgCellW`, `uMsgCellH`); trail formula in texel C.
5. §6 AC-3 is redefined on the continuous head and one row step per frame.

## Open items

- **Unverified**: `textureLoad` on a float `DataTexture` in the vertex stage on the WebGL2
  backend (spec §8). A half-float fallback is described.
- **Unverified**: letter atlas sharpness above `letterHeight` 0.15.
- **Visual tuning**: quad width exceeds lane pitch in both forms (1.8× dot, 3.3× glyph);
  adjacent write and erase passes overlap. Judge in T7.
- **Pre-existing, not blocking**: `CLAUDE.md` lists uniforms that do not exist
  (`uMsgCascadeMode`, `uMsgCenter`, `uMsgWorldXMin/Max`), gives a wrong `speedRange` default,
  and says `setSpeedRange`/`setTrailRange` rebuild geometry.

## Next actions

1. Decide whether to resume the review loop. If yes, run pass 4 as a full pass with a fresh
   `spec-reviewer` subagent, using the file list in spec §9, and record it in spec §10.
2. At zero findings, set the spec status to approved.
3. Implement only after approval and an explicit "implement" from the owner. Start with the
   baseline `npm test` run in spec §7, then T1.
4. Decide where to commit the spec and this file. The current branch is
   `feat/spessasynth-midi-player`, which is unrelated to this work. The working tree also holds
   uncommitted changes to `CLAUDE.md`, `PROGRESS.md`, `matrix-rain-tsl.js`, and
   `matrix-rain-webgpu.js` that are not part of this spec work.
