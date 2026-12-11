import { launch } from './launch.mjs';
// Dot form at several lane pitches: mid-write and hold frames. Needs the __dotPitch hook. args: port gpu
const [port, gpu] = process.argv.slice(2);
const b = await launch(gpu);
const p = await b.newPage(); await p.setViewport({ width: 960, height: 540 });
if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto(`http://127.0.0.1:${port}/matrix-3d.html`);
await p.waitForSelector('#backend-badge', { timeout: 60000 });
const be = await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false); r.setFrozen(true);
  document.getElementById('controls').style.display = 'none'; return r.backend; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(3000);
const info = [];
for (const pitch of [1.0, 1.25, 1.5, 1.78]) for (const text of ['NEO', 'WAKE UP NEO']) {
  const sc = await p.evaluate((pitch, text) => {
    globalThis.__dotPitch = pitch; const u = window.__u; u.uTime.value += 1;
    window._rain.showMessage(text, { seed: 11, letterForm: 'dot' });
    const d = u.uMsgColTex.value.image.data, tw = [], te = []; let sc = 0;
    for (let s = 0; s < u.uMsgColTex.value.image.height && !(d[s * 12 + 8] & 2); s++) { tw.push(d[s * 12 + 4]); te.push(d[s * 12 + 5]); sc = d[s * 12 + 7]; }
    tw.sort((a, b) => a - b);
    return { mid: tw[tw.length >> 1] + 0.25, hold: Math.min(...te) - 0.6, scale: sc, n: tw.length };
  }, pitch, text);
  info.push({ pitch, text, scale: +sc.scale.toFixed(3), cols: sc.n });
  const tag = `${pitch}-${text === 'NEO' ? 'neo' : 'wake'}`;
  if (text === 'NEO') { await p.evaluate(t => { window.__u.uTime.value = t; }, sc.mid); await sleep(2000); await p.screenshot({ path: `pitch-${tag}-mid.png` }); }
  await p.evaluate(t => { window.__u.uTime.value = t; }, sc.hold); await sleep(2000); await p.screenshot({ path: `pitch-${tag}-hold.png` });
}
console.log(JSON.stringify({ be, errs, info }));
await b.close();
