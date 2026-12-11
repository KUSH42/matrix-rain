// AC-3: project expected writer head Y of 3 lanes per frame and save frames for measurement.
import { launch } from './launch.mjs';
import fs from 'node:fs';
const [port, gpu, out] = process.argv.slice(2);
const b = await launch(gpu); const p = await b.newPage();
if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
await p.goto(`http://127.0.0.1:${port}/matrix-3d.html`);
await p.waitForSelector('#backend-badge', { timeout: 60000 });
await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false); r.setFrozen(true);
  document.getElementById('controls').style.display = 'none'; window.__u.uDensity.value = 0; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sc = await p.evaluate(() => { const u = window.__u; const t0 = u.uTime.value + 1; u.uTime.value = t0;
  window._rain.showMessage('WAKE UP', { seed: 11 }); const d = u.uMsgColTex.value.image.data, cols = [];
  for (let s = 0; s < 64 && !(d[s * 12 + 8] & 2); s++) { const o = s * 12; cols.push({ laneX: d[o], topY: d[o + 1], tW: d[o + 4], tE: d[o + 5], speed: d[o + 6], scale: d[o + 7] }); }
  return { t0, cols, rs: u.uMsgCellH.value, o: u.uMsgOrigin.value.toArray(), r: u.uMsgRight.value.toArray() }; });
const lanes = [0, Math.floor(sc.cols.length / 2), sc.cols.length - 1];
const proj = (lane, y) => p.evaluate((c, o, r, y) => { const cam = window._rain.camera; const v = cam.position.clone();
  v.set(o[0] + r[0] * c.laneX, y, o[2] + r[2] * c.laneX).project(cam);
  return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; }, sc.cols[lane], sc.o, sc.r, y);
const frames = [];
const shoot = async (tag, t, head) => { await p.evaluate(t => { window.__u.uTime.value = t; }, t); await sleep(600);
  await p.screenshot({ path: `${out}/${gpu}-${tag}.png` }); const exp = [];
  for (const l of lanes) { const c = sc.cols[l]; const hy = sc.o[1] + c.topY + ((head === 'w' ? c.tW : c.tE) - t) * c.speed;
    const row = sc.rs * c.scale; exp.push({ lane: l, head: await proj(l, hy), up: await proj(l, hy + row), dn: await proj(l, hy - row) }); }
  frames.push({ tag, t, exp }); };
for (let i = 0; i < 10; i++) await shoot(`rev-${i}`, sc.t0 + 0.3 + i * 0.12, 'w');
await p.evaluate(t => { window.__u.uTime.value = t; }, Math.min(...sc.cols.map(c => c.tE)) - 1); await sleep(600);
const tc = await p.evaluate(() => { window._rain.clearMessage({ exit: 'rain' }); return window.__u.uTime.value; });
const sc2 = await p.evaluate(() => { const d = window.__u.uMsgColTex.value.image.data, e = []; for (let s = 0; s < 64 && !(d[s * 12 + 8] & 2); s++) e.push(d[s * 12 + 5]); return e; });
sc2.forEach((tE, i) => { sc.cols[i].tE = tE; });
for (let i = 0; i < 10; i++) await shoot(`clr-${i}`, tc + 0.1 + i * 0.12, 'e');
fs.writeFileSync(`${out}/${gpu}-ac3b.json`, JSON.stringify({ sc, lanes, frames, tc, backend: await p.evaluate(() => window._rain.backend) }));
await b.close();
