// Edit-mode suite runner (build-plan §0 harness layout): spawns each
// tools/test-edit-step*.mjs in numeric order; the first failure aborts with
// the failing step named. Ends with the baseline boot smoke (build-plan S11
// test #8 contract: "the runner invokes it once at the end of the suite").
// Run: node tools/editmode-test.mjs
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? '5199';
const files = readdirSync(HERE)
  .filter((f) => /^test-edit-step\d+\.mjs$/.test(f))
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

const run = (script, args = []) => new Promise((resolve) => {
  const p = spawn(process.execPath, [join(HERE, script), ...args], { stdio: 'inherit' });
  p.on('close', resolve);
});

for (const f of files) {
  console.log(`\n=== ${f} ===`);
  const code = await run(f);
  if (code !== 0) {
    console.error(`\nrunner: ${f} FAILED — aborting suite`);
    process.exit(1);
  }
}

console.log('\n=== smoke-boot.mjs (baseline regression) ===');
const smoke = await run('smoke-boot.mjs', [PORT]);
if (smoke !== 0) {
  console.error('runner: smoke-boot FAILED');
  process.exit(1);
}

console.log(`\neditmode suite: ${files.length} step script(s) green + smoke-boot green`);
