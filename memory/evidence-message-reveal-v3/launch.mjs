import puppeteer from 'puppeteer';
// Headful Chrome 146 on the host GPU. gpu = 'webgpu' | 'webgl2' (WebGPU disabled).
export async function launch(gpu) {
  const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--window-size=980,640'];
  if (gpu !== 'webgpu') args.push('--disable-features=WebGPU');
  return puppeteer.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1212/chrome-linux64/chrome',
    args, protocolTimeout: 900000, defaultViewport: { width: 960, height: 540 } });
}
