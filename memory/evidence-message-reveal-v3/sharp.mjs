import { launch } from './launch.mjs';
// Glyph-form hold frames at several letterHeight values. args: port gpu
const [port, gpu] = process.argv.slice(2);
const b = await launch(gpu);
const p = await b.newPage(); await p.setViewport({ width: 960, height: 540 });
if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
await p.goto(`http://127.0.0.1:${port}/matrix-3d.html`);
await p.waitForSelector('#backend-badge', { timeout: 60000 });
const be = await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false); r.setFrozen(true);
  document.getElementById('controls').style.display = 'none'; return r.backend; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(3000);
for (const [form, hs] of [['glyph', [0.08, 0.15, 0.25, 0.40]], ['dot', [0.25]]]) for (const h of hs) {
  const hold = await p.evaluate((form, h) => {
    const u = window.__u; u.uTime.value += 1;
    window._rain.showMessage(form === 'glyph' ? 'NEO 7' : 'NEO', { seed: 11, letterForm: form, letterHeight: h });
    const d = u.uMsgColTex.value.image.data; let m = 1e9;
    for (let s = 0; s < u.uMsgColTex.value.image.height && !(d[s * 12 + 8] & 2); s++) m = Math.min(m, d[s * 12 + 5]);
    return m - 0.6;
  }, form, h);
  await p.evaluate(t => { window.__u.uTime.value = t; }, hold); await sleep(2500);
  await p.screenshot({ path: `sharp-${gpu}-${form}-${h}.png` });
}
console.log(JSON.stringify({ gpu, be, errs }));
await b.close();
