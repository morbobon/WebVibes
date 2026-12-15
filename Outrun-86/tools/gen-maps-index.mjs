// tools/gen-maps-index.mjs — regenerate public/maps/maps.json from the
// directory listing (build plan S10; plan §3.12 / R2-15). The index is the
// ONLY merge-conflict point for committed maps: conflicts resolve by
// REGENERATING (last-writer-wins), never hand-merging.
//
// Usage: node tools/gen-maps-index.mjs [mapsDir]   (default: public/maps)
// Writes <mapsDir>/maps.json — files sorted by name, byte-stable across runs
// (the S10 auto-test asserts exactly that).
//
// The slug rule is DUPLICATED from src/edit/mapDoc.ts (slugify) and the
// built-in id list mirrors src/world/trackDef.ts (TRACKS keys) because this
// tool runs under plain node (no TS pipeline) — keep the two in sync. The
// runtime registration path re-derives slugs from its OWN taken set (TRACKS
// keys + slot keys), so a hand-edited index `id` is informational only; the
// file fetch + parse is the source of truth.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BUILTIN_IDS = ['mountains', 'city', 'metropol', 'bay', 'highland', 'nordic', 'desert', 'drag'];

/** Mirror of src/edit/mapDoc.ts slugify — keep in sync. */
function slugify(name, taken) {
  let base = name.toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  if (base === '') base = 'map';
  let candidate = base;
  for (let n = 2; taken.has(candidate); n++) {
    const suffix = `-${n}`;
    candidate = base.slice(0, 32 - suffix.length) + suffix;
  }
  return candidate;
}

const mapsDir = process.argv[2] ?? 'public/maps';
const taken = new Set(BUILTIN_IDS);
const files = readdirSync(mapsDir)
  .filter((f) => f.endsWith('.json') && f !== 'maps.json')
  .sort();
const maps = [];
for (const file of files) {
  let meta = null;
  try {
    const doc = JSON.parse(readFileSync(join(mapsDir, file), 'utf8'));
    meta = doc?.meta ?? null;
  } catch {
    // A broken file is skipped, never fatal — the boot fetch degrades per file.
  }
  const name = typeof meta?.name === 'string' && meta.name !== ''
    ? meta.name
    : file.replace(/\.json$/, '');
  const slug = slugify(name, taken);
  taken.add(slug);
  maps.push({
    file,
    id: `custom:${slug}`,
    name,
    title: typeof meta?.title === 'string' ? meta.title : '',
  });
}
writeFileSync(join(mapsDir, 'maps.json'), JSON.stringify({ version: 1, maps }, null, 2) + '\n');
console.log(`gen-maps-index: ${maps.length} map(s) -> ${join(mapsDir, 'maps.json')}`);
