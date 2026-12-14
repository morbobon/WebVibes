// Phase 23 — car-model drop pipeline (operator: traffic/opponents/police model
// picks from C:\git\Assets\models\sketchfab-*). The raw drops total ~69 MB and
// the dist budget is 50 MB (raised from 25 on 2026-12-14), so each file gets:
//   • texture shrink: embedded images downscaled to MAX_DIM and re-encoded
//     (JPEG q78 when opaque, lossless PNG when alpha-carrying; opaque PNGs
//     over 64 kB convert to JPEG even without resizing — the charger's were
//     2k PNGs),
//   • geometry shrink: weld — the FBX exports duplicate vertices per face, so
//     dedup alone took 34.8 → 16.3 MB together with the texture pass (meshopt
//     was tried and is a silent no-op on these files; dropped).
// Draw cost is NOT this script's job — runtime merging in glbCars.ts owns it.
//
// Source licences: Sketchfab downloads, operator-provided 2026-12-14, per-model
// licence UNVERIFIED (C:\git\Assets\models\<folder>\asset.json). Every output
// is credited in-game via public/manifest.json (TDD risk §4).
//
// Repro: npm i --no-save sharp @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions
// (one command — npm prunes earlier --no-save packages on each install)
// Run:   node tools/prepare-car-models.mjs
// Outputs land in public/models/cars/*.glb and are committed with dist/.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO, Texture } from '@gltf-transform/core';
import { weld } from '@gltf-transform/functions';
import {
  KHRMaterialsSpecular, KHRMaterialsClearcoat, KHRMaterialsEmissiveStrength,
  KHRMaterialsTransmission, KHRTextureTransform,
} from '@gltf-transform/extensions';

const SRC = 'C:/git/Assets/models';
const OUT = 'public/models/cars';
const MAX_DIM = 1024;
// Operator picks (2026-12-14): traffic = passenger pack + cars kit, police =
// Gallo 99 Interceptor, opponents = Porsche GT3 RS + DeLorean Alpha5. The
// Aston Vantage GTE and Dodge Charger drops were pulled from the roster the
// same day ("drop the aston and the charger") — their library folders stay
// registered in C:\git\Assets, they just never reach public/ or dist.
const JOBS = [
  { src: `${SRC}/sketchfab-generic-passenger-cars/generic_passenger_car_pack.glb`, out: 'generic-pack.glb' },
  { src: `${SRC}/sketchfab-generic-cars-kit/generic_cars_kit.glb`, out: 'generic-kit.glb' },
  { src: `${SRC}/sketchfab-gallo-99-interceptor/gallo_99_interceptor_-_low_poly_model.glb`, out: 'gallo-99.glb' },
  { src: `${SRC}/sketchfab-porsche-991-2-gt3-rs/2019_porsche_911_991.2_gt3_rs.glb`, out: 'porsche-gt3rs.glb' },
  { src: `${SRC}/sketchfab-delorean-alpha5/2024_delorean_alpha5.glb`, out: 'delorean-alpha5.glb' },
];

fs.mkdirSync(OUT, { recursive: true });
// gltf-transform v4: registerExtensions takes the extension CLASSES (the reader
// instantiates them per document; register() is static). Without these the
// writer DROPS KHR_materials_transmission & friends ("Some extensions were not
// registered for I/O") and the glass paints come out opaque.
const io = new NodeIO().registerExtensions([
  KHRMaterialsSpecular, KHRMaterialsClearcoat,
  KHRMaterialsEmissiveStrength, KHRMaterialsTransmission,
  KHRTextureTransform,
]);
let totalIn = 0, totalOut = 0;
let rc = 0;
try {
  for (const job of JOBS) {
    const inBytes = fs.statSync(job.src).size;
    const doc = await io.read(job.src);
    let resized = 0, converted = 0, kept = 0, texDelta = 0;
    for (const tex of doc.getRoot().listTextures()) {
      if (!(tex instanceof Texture)) continue;
      const buf = tex.getImage();
      if (!buf || buf.length === 0) { kept++; continue; }
      const meta = await sharp(buf).metadata();
      const w = meta.width ?? 0, h = meta.height ?? 0;
      const needResize = w > MAX_DIM || h > MAX_DIM;
      // Alpha probe: force an alpha channel and read its min — 255 everywhere
      // means the source is opaque (JPEG-safe), below means real transparency.
      const stats = await sharp(buf).ensureAlpha().stats();
      const hasAlpha = (stats.channels[3]?.min ?? 255) < 255;
      const isPng = (meta.format ?? '') === 'png';
      const convertOpaquePng = isPng && !hasAlpha && buf.length > 64 * 1024;
      if (!needResize && !convertOpaquePng) { kept++; continue; }
      let pipeline = sharp(buf);
      if (needResize) pipeline = pipeline.resize({ width: MAX_DIM, height: MAX_DIM, fit: 'inside', withoutEnlargement: true });
      let outBuf, mime;
      if (hasAlpha) {
        outBuf = await pipeline.png({ compressionLevel: 9 }).toBuffer();
        mime = 'image/png';
      } else {
        outBuf = await pipeline.jpeg({ quality: 78 }).toBuffer();
        mime = 'image/jpeg';
      }
      if (needResize) resized++;
      if (mime !== (tex.getMimeType() ?? mime)) converted++;
      texDelta += buf.length - outBuf.length;
      tex.setImage(outBuf);
      tex.setMimeType(mime);
    }
    await doc.transform(weld());
    const outPath = path.join(OUT, job.out);
    await io.write(outPath, doc);
    const outBytes = fs.statSync(outPath).size;
    totalIn += inBytes; totalOut += outBytes;
    console.log(
      `${job.out.padEnd(22)} ${(inBytes / 1048576).toFixed(2).padStart(6)} → ${(outBytes / 1048576).toFixed(2).padStart(6)} MB` +
      `  (tex: resized ${resized}, converted ${converted}, kept ${kept}, Δ −${(texDelta / 1048576).toFixed(2)})`,
    );
  }
  console.log(`TOTAL ${(totalIn / 1048576).toFixed(2)} → ${(totalOut / 1048576).toFixed(2)} MB`);
} catch (e) {
  rc = 1;
  console.error('prepare-car-models FAILED:', e);
}
process.exit(rc);
