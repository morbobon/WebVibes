// Baseline headless boot check (test-harness recipe validation).
// Usage: node tools/smoke-boot.mjs [port]
import puppeteer from 'puppeteer-core';

const EDGE = process.env.EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = process.argv[2] ?? '5199';
const URL = `http://localhost:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  protocolTimeout: 120000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-gpu'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
const record = (text) => {
  if (/favicon/i.test(text)) return; // benign: the repo has no favicon file
  errors.push(text);
};
page.on('pageerror', (e) => record(String(e)));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  if (/^Failed to load resource/i.test(m.text())) return; // URL carries the truth (response listener)
  record(m.text());
});
page.on('response', (r) => { if (r.status() >= 400) record(`HTTP ${r.status()} ${r.url()}`); });
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
  { timeout: 90000, polling: 500 },
);
const state = await page.evaluate(() => ({
  mode: window.__outrun.mode,
  track: window.__outrun.spine?.def?.id,
  keys: Object.keys(window.__outrun).length,
}));
console.log('boot OK:', JSON.stringify(state), 'errors:', errors.length);
if (errors.length) console.log(errors.slice(0, 5).join('\n'));
await browser.close();
process.exit(errors.length ? 1 : 0);