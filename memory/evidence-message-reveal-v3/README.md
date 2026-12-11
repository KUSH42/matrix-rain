# Message reveal v3 — browser evidence (T7)

Run on 2026-12-11 in headful Chrome 146 (Playwright `chromium-1212`) on an NVIDIA RTX 4070
SUPER, WebGPU backend and forced WebGL2 backend (`navigator.gpu` removed before page load).
Revision: `2d17638`. Spec: `specs/SPEC-message-reveal-v3.md` §6–§7.

The scripts need a served copy of the repo in which `matrix-rain-webgpu.js` sets
`window.__u = uniforms` after `makeUniforms`; the tests freeze the clock and step `uTime`.

```bash
python3 -m http.server 8773              # in the patched copy
node t7.mjs 8773 webgpu out              # AC-1, AC-2, AC-4, AC-6, AC-9 screenshots
node t7.mjs 8773 webgl2 out
node ac3b.mjs 8773 webgpu ac3b           # AC-3 frames + projected head positions
python3 ac3b.py                          # AC-3 measurement (expects ac3b/ beside it)
node ac2latin.mjs 8773 webgpu            # Latin glyph and dot form (optional 3rd arg: text)
```

| File | Content |
|---|---|
| `t7-<backend>-ac1-ac2-ac4.jpg` | Hold frames: `WAKE UP NEO` on matrixcode, matrix1999, latin, ascii; two lines; CJK glyph form; CJK dot form (crop) |
| `t7-webgpu-ac2-dot-full.jpg` | CJK dot form, full frame |
| `t7-<backend>-ac6-ac9.jpg` | World anchor before/after 30° orbit; camera anchor before/after; motion effects off/max |
| `t7-webgpu-ac3-head-overlay.jpg` | Reveal and rain-clear frames with projected head (red) and ±1 row (yellow) marks |
| `t7-ac2-both-backends.jpg` | CJK glyph and dot form, WebGPU and WebGL2 |
| `t7-latin-both-forms.jpg` | `WAKE UP NEO` glyph and dot form, WebGPU and WebGL2; owner accepted AC-2 from this and the CJK sheet 2026-12-11 |
| `s8-letter-sharpness.jpg` | Glyph-form `N` at letterHeight 0.08/0.15/0.25/0.40, 960×540, 2× nearest; right: 0.40 at 1920×1080, 1:1 (`sharp.mjs`) |
| `cost-webgpu.json`, `cost-webgl2.json` | §8 frame-time runs (`cost.mjs`; needs the `1483c73` tree served on 8774) |
| `s8-dot-pitch.jpg` | Dot form at dotPitch 1.0/1.25/1.5/1.78: `NEO` mid-write, `NEO` hold, `WAKE UP NEO` hold (`pitch.mjs`; owner chose 1.25) |
| `fix-glyph-index-before-after.jpg` | After commits `08145a2` and `2d17638`: `NEOXYZ` then `NEO`, and `NEO` after a mid-message `setCharSet` |
