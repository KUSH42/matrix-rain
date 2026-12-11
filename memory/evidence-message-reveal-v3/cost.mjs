import puppeteer from 'puppeteer';
// Uncapped frame rate per case. args: gpu repeats
const [gpu, reps = '3'] = process.argv.slice(2);
const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--window-size=980,640',
  '--disable-gpu-vsync', '--disable-frame-rate-limit'];
const b = await puppeteer.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1212/chrome-linux64/chrome',
  args, protocolTimeout: 900000, defaultViewport: { width: 960, height: 540 } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cases = [
  { name: 'pre-1483c73', port: 8774 },
  { name: 'head-idle-128', port: 8773 },
  { name: 'head-active-128', port: 8773, msg: true },
  { name: 'head-idle-256', port: 8773, cap: 256 },
];
const res = {};
for (let r = 0; r < +reps; r++) {
  const order = r % 2 ? [...cases].reverse() : cases;
  for (const c of order) {
    const p = await b.newPage();
    if (gpu !== 'webgpu') await p.evaluateOnNewDocument(() => { delete Navigator.prototype.gpu; });
    await p.goto(`http://127.0.0.1:${c.port}/matrix-3d.html`);
    await p.waitForSelector('#backend-badge', { timeout: 60000 });
    const be = await p.evaluate(() => window._rain.backend);
    await p.evaluate(() => { const r = window._rain; r.setAutoOrbit?.(false); r.setFlythrough?.(false);
      document.getElementById('controls').style.display = 'none'; });
    if (c.cap) { await p.evaluate(n => window._rain.setMessageCapacity(n), c.cap); }
    await sleep(4000);
    if (c.msg) await p.evaluate(() => window._rain.showMessage('WAKE UP NEO\nFOLLOW THE WHITE RABBIT', { holdDuration: 60, seed: 11 }));
    await sleep(3000);
    const fr = await p.evaluate(() => new Promise(res => { const ts = []; const f = t => { ts.push(t); if (t - ts[0] < 8000) requestAnimationFrame(f); else res(ts); }; requestAnimationFrame(f); }));
    const dts = fr.slice(1).map((t, i) => t - fr[i]).sort((a, b) => a - b);
    const med = dts[dts.length >> 1], mean = (fr.at(-1) - fr[0]) / dts.length;
    (res[c.name] ??= []).push({ be, mean: +mean.toFixed(3), med: +med.toFixed(3), p95: +dts[Math.floor(dts.length * 0.95)].toFixed(3), n: dts.length });
    await p.close();
  }
}
console.log(JSON.stringify({ gpu, res }, null, 1));
await b.close();
