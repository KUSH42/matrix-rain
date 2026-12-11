// Hold frames of a Latin message in glyph and dot form. Needs the window.__u debug hook (see README).
import { launch } from './launch.mjs';
const [port, gpu, text = 'WAKE UP NEO'] = process.argv.slice(2);
const b = await launch(gpu); const p = await b.newPage();
if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
await p.goto(`http://127.0.0.1:${port}/matrix-3d.html`);
await p.waitForSelector('#backend-badge', { timeout: 60000 });
await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false); r.setFrozen(true);
  document.getElementById('controls').style.display = 'none'; });
for (const form of ['glyph', 'dot']) {
  const tE = await p.evaluate((text, form) => { const u = window.__u; u.uTime.value += 1;
    window._rain.showMessage(text, { seed: 11, letterForm: form }); const d = u.uMsgColTex.value.image.data; let m = 1e9;
    for (let s = 0; s < d.length / 12 && !(d[s * 12 + 8] & 2); s++) m = Math.min(m, d[s * 12 + 5]); return m; }, text, form);
  await p.evaluate(t => { window.__u.uTime.value = t; }, tE - 0.6); await new Promise(r => setTimeout(r, 800));
  await p.screenshot({ path: `/tmp/claude-1000/s/163636350191/scratchpad/latin-${gpu}-${form}.png` });
}
await b.close();
