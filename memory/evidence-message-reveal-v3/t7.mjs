import { launch } from './launch.mjs';
import fs from 'node:fs';
const [port, gpu, outDir] = process.argv.slice(2);
const b = await launch(gpu);
const p = await b.newPage(); await p.setViewport({ width: 960, height: 540 });
const log = [];
if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
p.on('response', r => { if (r.status() >= 400) log.push('http ' + r.status() + ' ' + r.url()); });
p.on('pageerror', e => log.push('pageerror: ' + e.message));
p.on('console', m => { if (m.type() === 'error' || (m.type() === 'warning' && /matrix-rain:/.test(m.text()))) log.push(m.type() + ': ' + m.text().slice(0, 200)); });
await p.goto(`http://127.0.0.1:${port}/matrix-3d.html`);
await p.waitForSelector('#backend-badge', { timeout: 60000 });
await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false); r.setFrozen(true);
  document.getElementById('controls').style.display = 'none'; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setT = async (t, wait = 2500) => { await p.evaluate(t => { window.__u.uTime.value = t; }, t); await sleep(wait); };
const shot = async name => p.screenshot({ path: `${outDir}/${gpu}-${name}.png` });
// show and return schedule summary
const show = (text, opts) => p.evaluate((text, opts) => {
  const u = window.__u; const t0 = u.uTime.value + 1;  // move clock forward so a replacement starts clean
  u.uTime.value = t0;
  window._rain.showMessage(text, { seed: 11, ...opts });
  const d = u.uMsgColTex.value.image.data, cols = [];
  for (let s = 0; s < u.uMsgColTex.value.image.height && !(d[s * 12 + 8] & 2); s++) {
    const o = s * 12; cols.push({ laneX: d[o], topY: d[o + 1], mask: d[o + 2], tW: d[o + 4], tE: d[o + 5], speed: d[o + 6], scale: d[o + 7], r0: d[o + 10] });
  }
  return { t0, cols, origin: u.uMsgOrigin.value.toArray(), right: u.uMsgRight.value.toArray(), cellH: u.uMsgCellH.value };
}, text, opts);
const holdT = sc => Math.min(...sc.cols.map(c => c.tE)) - 0.6;

// AC-1: charsets
for (const cs of ['matrixcode', 'matrix1999', 'latin', 'ascii']) {
  await p.evaluate(cs => window._rain.setCharSet(cs), cs); await sleep(3000);
  const sc = await show('WAKE UP NEO', {});
  await setT(holdT(sc)); await shot(`ac1-${cs}`);
}
// AC-4: two lines
{ const sc = await show('WAKE UP\nNEO', {}); await setT(holdT(sc)); await shot('ac4-two-lines');
  fs.writeFileSync(`${outDir}/${gpu}-ac4.json`, JSON.stringify(sc)); }
// AC-2: CJK glyph and dot
for (const form of ['glyph', 'dot']) {
  const sc = await show('为人民服务', { letterForm: form }); await setT(holdT(sc)); await shot(`ac2-${form}`);
}
// AC-3: head track over reveal and over rain clear (3 lanes)
{ const sc = await show('WAKE UP', {});
  fs.writeFileSync(`${outDir}/${gpu}-ac3.json`, JSON.stringify(sc));
  const ts = []; for (let i = 0; i < 10; i++) ts.push(sc.t0 + 0.15 + i * 0.12);
  for (const [i, t] of ts.entries()) { await setT(t, 1800); await shot(`ac3-rev-${i}`); }
  await setT(holdT(sc) - 1, 1800);
  const tc = await p.evaluate(() => { window._rain.clearMessage({ exit: 'rain' }); return window.__u.uTime.value; });
  const sc2 = await p.evaluate(() => { const u = window.__u, d = u.uMsgColTex.value.image.data, cols = [];
    for (let s = 0; s < 7; s++) { const o = s * 12; cols.push({ tE: d[o + 5], flags: d[o + 8] }); } return cols; });
  fs.writeFileSync(`${outDir}/${gpu}-ac3-clear.json`, JSON.stringify({ tc, cols: sc2 }));
  for (let i = 0; i < 8; i++) { await setT(tc + 0.1 + i * 0.12, 1800); await shot(`ac3-clr-${i}`); }
  log.push('ac3 ts=' + JSON.stringify(ts) + ' tc=' + tc);
}
// AC-6: orbit 30° about world Y during hold, world and camera anchor
for (const anchor of ['world', 'camera']) {
  const sc = await show('WAKE UP', { anchor }); await setT(holdT(sc)); await shot(`ac6-${anchor}-before`);
  await p.evaluate(() => { const c = window._rain.camera, a = Math.PI / 6;
    c.position.applyAxisAngle({ x: 0, y: 1, z: 0, isVector3: true }, a); c.rotateOnWorldAxis({ x: 0, y: 1, z: 0, isVector3: true }, a); c.updateMatrixWorld(); });
  await setT(holdT(sc) + 0.01); await shot(`ac6-${anchor}-after`);
  await p.evaluate(() => { const c = window._rain.camera, a = -Math.PI / 6;
    c.position.applyAxisAngle({ x: 0, y: 1, z: 0, isVector3: true }, a); c.rotateOnWorldAxis({ x: 0, y: 1, z: 0, isVector3: true }, a); c.updateMatrixWorld(); });
}
// AC-9: motion effects at maximum
{ const sc0 = await show('WAKE UP', {}); await setT(holdT(sc0)); await shot('ac9-off');
  await p.evaluate(() => { const r = window._rain;
    r.setHeadWaveAmt?.(1); r.setEntrainment?.(0.8, 0.25, 3); r.setScanlineSync?.(1); r.setGravity?.(1.5, 0.5); r.setSpiral?.(1, 0.5); r.setShimmerAmt?.(0.15); });
  const sc1 = await show('WAKE UP', {}); await setT(holdT(sc1)); await shot('ac9-max');
  fs.writeFileSync(`${outDir}/${gpu}-ac9.json`, JSON.stringify({ sc0: sc0.cols.map(c => [c.laneX, c.topY, c.tW]), sc1: sc1.cols.map(c => [c.laneX, c.topY, c.tW]) })); }
log.push('backend ' + await p.evaluate(() => window._rain.backend));
fs.writeFileSync(`${outDir}/${gpu}-log.json`, JSON.stringify(log, null, 1));
await b.close();
