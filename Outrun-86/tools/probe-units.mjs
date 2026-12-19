// Ad-hoc probe: fragment-program TEXTURE-UNIT CENSUS (operator 2026-12-18:
// real-GPU Firefox reported "FRAGMENT shader texture image units count
// exceeds MAX_TEXTURE_IMAGE_UNITS(16)" and the terrain/road textures never
// showed). SwiftShader's higher unit limit hides the overflow in every other
// headless probe, so this one counts what the driver would bind: it captures
// every gl.shaderSource() call BEFORE the page scripts run (three deletes the
// shader handles after link, so the source must be intercepted), keeps the
// FRAGMENT shaders, and counts distinct (sampler, index) fetch keys — an
// upper bound on the fragment texture units (CSE only reduces).
// Asserts every shader stays <= 16 (the GLES3 floor real GPUs ship).
// Usage: node tools/probe-units.mjs [url]   (default: dev :5199)
import puppeteer from 'puppeteer-core';

const EDGE = process.env.EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.argv[2] ?? 'http://localhost:5199/';
const LIMIT = 16;
const FRAGMENT = 0x8b30; // gl.FRAGMENT_SHADER
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: EDGE, headless: true, protocolTimeout: 240000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-gpu'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });

// Capture every shader source before the app boots.
await page.evaluateOnNewDocument(() => {
  const srcs = [];
  window.__glslSources = srcs;
  const types = new WeakMap();
  const patch = (proto) => {
    if (!proto) return;
    const cs = proto.createShader;
    proto.createShader = function (t) { const s = cs.call(this, t); types.set(s, t); return s; };
    const ss = proto.shaderSource;
    proto.shaderSource = function (sh, src) { srcs.push({ t: types.get(sh), src }); return ss.call(this, sh, src); };
  };
  patch(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
  patch(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
});

const TRACK = process.argv[3] ?? 'minimal';
const url = BASE + (BASE.includes('?') ? '&' : '?') + 'track=' + TRACK;
console.log('URL:', url);
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__outrun !== undefined, { timeout: 90000 });
await sleep(4000);

const census = () => page.evaluate((FRAGMENT) => {
  // three's prefix emits the #define lines (flags AND numeric NUM_* values),
  // so the source alone tells us which #ifdef/#if branches are live. Simulate
  // the preprocessor line-wise, then count distinct (sampler, index) fetch
  // keys in the ACTIVE lines only — an upper bound on fragment texture units.
  const countUnits = (src) => {
    const defines = new Map();
    for (const m of src.matchAll(/^#define\s+([A-Za-z0-9_]+)(?:\s+(\d+))?/gm)) {
      defines.set(m[1], m[2] === undefined ? 1 : Number(m[2]));
    }
    const evalCond = (expr) => {
      const e = expr
        .replace(/defined\s*\(\s*([A-Za-z0-9_]+)\s*\)/g, (_, n) => (defines.has(n) ? '1' : '0'))
        .replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (n) => (defines.has(n) ? String(defines.get(n)) : '0'));
      // eslint-disable-next-line no-new-func
      return new Function(`return (${e});`)();
    };
    const keys = new Set();
    const stack = []; // frames: {taken, seenElse}
    const enclosingTaken = () => stack.slice(0, -1).every((f) => f.taken);
    for (const raw of src.split('\n')) {
      const t = raw.trim();
      if (t.startsWith('#ifdef') || t.startsWith('#ifndef') || t.startsWith('#if')) {
        const enc = stack.every((f) => f.taken);
        const name = t.split(/\s+/)[1];
        const cond = t.startsWith('#ifdef') ? defines.has(name)
          : t.startsWith('#ifndef') ? !defines.has(name)
          : evalCond(t.slice(3));
        stack.push({ taken: enc && cond, seenElse: false });
      } else if (t.startsWith('#elif')) {
        const f = stack[stack.length - 1];
        f.taken = !f.seenElse && enclosingTaken() && evalCond(t.slice(5));
        f.seenElse = true;
      } else if (t.startsWith('#else')) {
        const f = stack[stack.length - 1];
        f.taken = !f.seenElse && enclosingTaken();
        f.seenElse = true;
      } else if (t.startsWith('#endif')) {
        stack.pop();
      } else if (stack.every((f) => f.taken)) {
        const re = /texture[A-Za-z0-9_]*\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[\s*(\d+)\s*\])?/g;
        let m;
        while ((m = re.exec(raw))) keys.add(m[1] + (m[2] === undefined ? '' : `[${m[2]}]`));
      }
    }
    return keys;
  };
  const out = [];
  for (const { t, src } of window.__glslSources) {
    if (t !== FRAGMENT) continue;
    const keys = countUnits(src);
    if (keys.size > 0) out.push({ units: keys.size, names: [...keys].sort() });
  }
  return out;
}, FRAGMENT);

let worst = 0;
const rows = [];
for (const stage of ['title', 'edit', 'race']) {
  if (stage === 'edit') {
    await page.evaluate(() => window.__outrun.enterEdit());
    await page.waitForFunction(() => window.__outrun.mode === 'edit', { timeout: 60000 });
  }
  if (stage === 'race') {
    await page.evaluate(() => window.__outrun.exitEdit());
    await sleep(900);
    await page.evaluate(() => window.__outrun.start('quickRace'));
  }
  await sleep(3000);
  const c = await census();
  const max = c.length ? Math.max(...c.map((x) => x.units)) : 0;
  worst = Math.max(worst, max);
  console.log(`${stage}: ${c.length} fragment shaders, max units ${max}`);
  for (const x of c.filter((x) => x.units > 0)) rows.push(`  ${String(x.units).padStart(2)} ${x.names.join(' ')}`);
}
console.log(rows.sort().join('\n'));
if (worst > LIMIT) {
  console.log(`FAIL: a fragment shader binds ${worst} texture units (limit ${LIMIT})`);
  process.exit(1);
}
console.log(`OK: worst fragment shader binds ${worst} units <= ${LIMIT}`);
await browser.close();