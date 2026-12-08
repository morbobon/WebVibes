'use strict';
/* Headless build test: loads the real three.js (UMD, vendored) plus the game
   modules into a VM sandbox with DOM stubs, builds every stage and car, and
   asserts key invariants. No WebGL required — geometry/material construction
   only. Run: node tests/headless_build.js */
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var THREE = require(path.join(__dirname, 'vendor', 'three.min.js'));

function ctxStub() {
  var grad = { addColorStop: function () {} };
  return {
    lineCap: '', strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1, font: '',
    createImageData: function (w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    createLinearGradient: function () { return grad; },
    createRadialGradient: function () { return grad; },
    putImageData: function () {}, beginPath: function () {}, closePath: function () {},
    moveTo: function () {}, lineTo: function () {}, quadraticCurveTo: function () {},
    bezierCurveTo: function () {}, arc: function () {}, ellipse: function () {}, rect: function () {},
    fill: function () {}, stroke: function () {}, fillRect: function () {}, strokeRect: function () {},
    clearRect: function () {}, fillText: function () {}, strokeText: function () {},
    save: function () {}, restore: function () {}, translate: function () {}, rotate: function () {},
    scale: function () {}, setTransform: function () {}, drawImage: function () {},
    measureText: function () { return { width: 0 }; }
  };
}

var sandbox = {
  console: console,
  THREE: THREE,
  document: {
    createElement: function (tag) {
      if (tag !== 'canvas') throw new Error('unexpected element ' + tag);
      return { width: 0, height: 0, getContext: function () { return ctxStub(); } };
    }
  },
  Math: Math, Date: Date, JSON: JSON, parseFloat: parseFloat, parseInt: parseInt,
  isNaN: isNaN, isFinite: isFinite,
  performance: { now: function () { return Date.now(); } }
};
sandbox.window = sandbox;
vm.createContext(sandbox);

['js/physics.js', 'js/textures.js', 'js/tracks.js', 'js/cars.js'].forEach(function (f) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), sandbox, { filename: f });
});

var failures = 0;
function ok(cond, msg) {
  if (!cond) { failures++; console.error('FAIL: ' + msg); }
  else { console.log('ok: ' + msg); }
}

ok(typeof sandbox.TEX.orangePeel === 'function', 'TEX.orangePeel exposed');

sandbox.TRACKS.forEach(function (cfg, ti) {
  var scene = new THREE.Scene();
  var t0 = Date.now();
  var track = sandbox.buildTrack(scene, cfg);
  var ms = Date.now() - t0;
  ok(!!track && !!track.group, 'stage ' + ti + ' (' + cfg.name + ') builds in ' + ms + 'ms');

  ok(track.sun.position.length() > 100, 'stage ' + ti + ': sun positioned along sunDir');
  ok(!!track.fill && !!track.fillDir, 'stage ' + ti + ': fill light present');
  ok(track.fillDir.y > 0.2, 'stage ' + ti + ': fill light above horizon');
  ok(!!track.skyMat && !!track.sunSprite, 'stage ' + ti + ': sky material + sun sprite exported for env capture');

  var inst = 0, meshes = 0;
  track.group.traverse(function (o) {
    if (o.isInstancedMesh) inst += o.count;
    else if (o.isMesh) meshes++;
  });
  ok(inst > 100, 'stage ' + ti + ': instanced decor present (' + inst + ' instances, ' + meshes + ' static meshes)');

  /* road elevation continuity: sample heightAt every ~0.5 m along the
     centerline; with nearest-sample snapping this jumps ~0.3-1.0 m at every
     sample boundary, with segment interpolation it stays ~slope*0.5 m */
  var J = 5000, maxJump = 0, prevH = null;
  for (var s = 0; s < J; s++) {
    var u = s / J;
    var i0 = Math.floor(u * track.N) % track.N;
    var i1 = (i0 + 1) % track.N;
    var f = u * track.N - Math.floor(u * track.N);
    var x = track.px[i0] + (track.px[i1] - track.px[i0]) * f;
    var z = track.pz[i0] + (track.pz[i1] - track.pz[i0]) * f;
    var h = track.heightAt(x, z);
    if (prevH !== null) maxJump = Math.max(maxJump, Math.abs(h - prevH));
    prevH = h;
  }
  ok(maxJump < 0.2, 'stage ' + ti + ': road elevation continuous (max step ' + maxJump.toFixed(3) + ' m per ~0.5 m)');

  /* regression: main.js groundY calls roadElevAt with 2 args (no q hint) —
     must not throw, and must agree with the 3-arg form */
  var reOk = true;
  for (var s3 = 0; s3 < 200; s3++) {
    var i2 = Math.floor(s3 / 200 * track.N) % track.N;
    var rx = track.px[i2] + 1.5, rz = track.pz[i2] - 2.0;
    var h2 = track.roadElevAt(rx, rz);
    var h3 = track.roadElevAt(rx, rz, track.queryNearest(rx, rz));
    if (!isFinite(h2) || Math.abs(h2 - h3) > 1e-9) reOk = false;
  }
  ok(reOk, 'stage ' + ti + ': roadElevAt consistent with/without q (2-arg regression)');

  /* off-road height is finite and sane everywhere we might drive */
  var badH = 0;
  for (var s2 = 0; s2 < 50; s2++) {
    var ang = s2 / 50 * Math.PI * 2;
    var rr = 60 + (s2 % 7) * 45;
    var hh = track.heightAt(Math.cos(ang) * rr, Math.sin(ang) * rr);
    if (!isFinite(hh) || Math.abs(hh) > 120) badH++;
  }
  ok(badH === 0, 'stage ' + ti + ': off-road heights finite/sane');

  ok(!!track.roadMat, 'stage ' + ti + ': roadMat exported (wet-road hook)');
  var expStripes = cfg.surface === 'asphalt' ? 2 : 0;
  ok(track.stripes && track.stripes.length === expStripes,
    'stage ' + ti + ': ' + expStripes + ' edge stripe ribbon(s) for ' + cfg.surface);
  ok(track.bollardCount > 100, 'stage ' + ti + ': roadside bollards (' + track.bollardCount + ')');
  if (cfg.id === 'city') {
    ok(!!track.buildingMat && !!track.lampMat, 'city stage: buildings + lamps exported');
  } else {
    ok(!track.buildingMat && !track.lampMat, 'stage ' + ti + ': no city buildings/lamps');
  }

  sandbox.CARS.forEach(function (spec) {
    var car = sandbox.buildCar(spec);
    ok(!!car.root && car.wheels.length === 4, 'car builds');
    ok(!!car.lightMat && !!car.glowMat && !!car.spots && car.spots.length === 2 &&
      car.spots[0].isSpotLight, 'car ' + spec.id + ': light materials + headlight spots exported');
    ok(!!car.wheels[0].caliper, 'car ' + spec.id + ': wheel calipers exported');
  });
});

/* time-of-day presets: sanity all combos, then build stage 0 in each */
var todNames = ['dawn', 'day', 'sunset', 'night'];
var todOk = true;
todNames.forEach(function (tod) {
  sandbox.TRACKS.forEach(function (cfg) {
    var th = sandbox.applyTimeOfDay(cfg.theme, tod);
    var d = th.sunDir;
    var len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if (Math.abs(len - 1) > 1e-6 || !(d[1] > 0)) todOk = false;
    if (!(th.sunIntensity > 0) || !(th.exposure > 0)) todOk = false;
    if (typeof th.fogColor !== 'number') todOk = false;
    if (th.trees !== cfg.theme.trees || th.terrain !== cfg.theme.terrain) todOk = false;
  });
});
ok(todOk, 'applyTimeOfDay: sunDir normalised above horizon, decor preserved');
sandbox.TRACKS.slice(0, 1).forEach(function (cfg) {
  todNames.forEach(function (tod) {
    var cfg2 = {};
    for (var k in cfg) cfg2[k] = cfg[k];
    cfg2.theme = sandbox.applyTimeOfDay(cfg.theme, tod);
    var scene = new THREE.Scene();
    var t = sandbox.buildTrack(scene, cfg2);
    ok(!!t && t.sun.position.length() > 100, 'TOD ' + tod + ': stage builds, sun positioned');
    if (tod === 'night') ok(!!t.stars && !!t.moon, 'TOD night: stars + moon present');
    else if (tod === 'day') ok(!t.stars && !t.moon, 'TOD day: no stars/moon');
  });
});

/* sunset elevation override (slider hook): 3deg must sit below the default
   sunset elevation but stay above the horizon */
var thA = sandbox.applyTimeOfDay(sandbox.TRACKS[0].theme, 'sunset');
var yDef = thA.sunDir[1];
var thB = sandbox.applyTimeOfDay(sandbox.TRACKS[0].theme, 'sunset', 3);
ok(thB.sunDir[1] < yDef && thB.sunDir[1] > 0,
  'sunset override: elevation 3deg below default (' + yDef.toFixed(3) + ' -> ' + thB.sunDir[1].toFixed(3) + ')');

/* physics smoke test */
var phys = new sandbox.CarPhysics(sandbox.CARS[0]);
phys.reset(0, 0, 0);
var input = { throttle: 1, brake: 0, steer: 0.3, handbrake: false };
var surf = { gripMul: 1, offroad: false };
for (var k = 0; k < 300; k++) phys.step(1 / 60, input, surf);
ok(isFinite(phys.pos.x) && isFinite(phys.pos.z) && isFinite(phys.heading), 'physics step stable');
ok(phys.speed() > 5, 'physics accelerates (speed ' + phys.speed().toFixed(1) + ')');

console.log(failures ? failures + ' FAILURE(S)' : 'ALL GREEN');
process.exit(failures ? 1 : 0);