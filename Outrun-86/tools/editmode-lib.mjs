// Shared helpers for the edit-mode step tests (build-plan §0 harness layout).
// Recipe: tools/audit-drawcalls.mjs / tools/smoke-boot.mjs — puppeteer-core +
// headless Edge on swiftshader against the vite dev server (:5199).
// Repro: npm i --no-save puppeteer-core   (dev server: npm run dev -- --port 5199 --strictPort)
import puppeteer from 'puppeteer-core';

export const EDGE = process.env.EDGE
  ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
export const PORT = process.env.PORT ?? '5199';
export const URL = `http://localhost:${PORT}/`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passes = 0;
let failures = 0;

export function assert(cond, msg) {
  if (cond) { passes += 1; console.log(`  ok   ${msg}`); }
  else { failures += 1; console.error(`  FAIL ${msg}`); }
}

export function summary(label) {
  console.log(`${label}: ${passes} passed, ${failures} failed`);
  if (failures > 0) process.exitCode = 1;
}

/** Launch Edge + open the game, wait the FULL ready gate (__outrun + title +
 *  #loading removed — main.ts removes #loading ~700 ms after the first frame),
 *  and collect page/console errors. The favicon 404 is benign dev noise and
 *  filtered (there is no favicon file in the repo). */
export async function launch() {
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
    if (/favicon/i.test(text)) return; // benign: dev server has no favicon
    errors.push(text);
  };
  page.on('pageerror', (e) => record(String(e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // Network resource failures surface as this generic console error whose
    // text carries no URL; the response listener below records them WITH the
    // URL, so skip the duplicate here.
    if (/^Failed to load resource/i.test(text)) return;
    record(text);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) record(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
    { timeout: 90000, polling: 500 },
  );
  return { browser, page, errors };
}

/** waitForFunction with a readable failure message (swiftshader is ~7% real
 *  time — generous timeouts everywhere per build-plan rule 6). */
export async function waitFor(page, fn, msg, timeout = 20000) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 250 });
    return true;
  } catch {
    assert(false, `${msg} (timeout ${timeout} ms)`);
    return false;
  }
}

// ── Page-reset guard (build-plan risk 11: Vite optimize-reloads / swiftshader
// resets happen mid-test; every multi-phase test re-asserts state) ──────────
const MARK = '__editTestMark';

/** Stamp the current page instance (call once after launch). Reset-tolerant
 *  (S4 review finding 2 / build-plan risk 11): a Vite dep-optimize reload can
 *  land between launch()'s ready gate and this stamp — re-check the gate and
 *  retry instead of dying on "Execution context was destroyed". */
export async function setMark(page) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await page.waitForFunction(
        () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
        { timeout: 30000, polling: 250 },
      );
      await page.evaluate((m) => { window[m] = (window[m] || 0) + 1; }, MARK);
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error('setMark: page kept resetting (6 attempts)');
}

/** If the page silently reset (window globals gone), re-wait the ready gate
 *  and re-mark. Returns true when a reset was detected and absorbed. */
export async function guardReset(page) {
  const alive = await page.evaluate((m) => !!window[m], MARK).catch(() => false);
  if (alive) return false;
  console.log('  (page reset detected — re-waiting ready gate)');
  await page.waitForFunction(
    () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
    { timeout: 90000, polling: 500 },
  );
  await setMark(page);
  return true;
}
