// TDD §7 Week 11 — payload audit: sum every byte a first load would ship
// (dist/index.html + dist/assets/**) against the 150 MB budget (25 → 50 → 150,
// all on 2026-12-14; operator: "increase budget to 150mb" — car-model drops).
// Exit 0 green.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist');
const BUDGET = 150 * 1024 * 1024;
const rows = [];
let total = 0;
const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else { total += st.size; rows.push([p.slice(dist.length + 1), st.size]); }
  }
};
walk(dist);
rows.sort((a, b) => b[1] - a[1]);
for (const [name, size] of rows.slice(0, 8)) {
  console.log(`${(size / 1024).toFixed(0).padStart(7)} kB  ${name}`);
}
const mb = total / 1024 / 1024;
console.log(`files: ${rows.length} · total: ${mb.toFixed(2)} MB · budget: 150 MB · verdict: ${total < BUDGET ? 'GREEN' : 'RED'}`);
process.exit(total < BUDGET ? 0 : 1);