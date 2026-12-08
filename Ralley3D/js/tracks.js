/* ============================================================
   tracks.js — TRACKS config + buildTrack(): parametric stage
   generator, road/terrain meshes, decor, lights, sky, colliders
   ============================================================ */
(function (global) {
  'use strict';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function smoothstep(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
  function hash(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  function hash2(x, y) { var s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
  function vnoise2(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    var a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  function fbm2(x, y, oct) {
    var sum = 0, amp = 1, tot = 0;
    for (var o = 0; o < oct; o++) {
      sum += vnoise2(x, y) * amp;
      tot += amp;
      x = x * 2.03 + 11.3; y = y * 1.97 - 7.1;
      amp *= 0.5;
    }
    return sum / tot;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var TRACKS = [
    {
      id: 'finland',
      name: 'Finland',
      sub: 'Jyväskylä · Gravel Forest',
      surface: 'gravel',
      grip: 1.0,
      roadW: 11,
      difficulty: 2,
      desc: 'Fast gravel through dense pine forest. Blind crests and rhythm sections punish a greedy right foot.',
      elevAmp: 5,
      gen: {
        R: 290, seed: 11,
        harm: [[62, 2, 0.6], [38, 3, 1.9], [16, 5, 0.4], [9, 8, 2.2]],
        feats: [[Math.PI * 0.72, 0.20, -72], [Math.PI * 1.55, 0.14, 46]]
      },
      theme: {
        skyTop: 0x3e7cd0, skyHorizon: 0xd9e8f4, skySun: 0xfff0d0,
        sunDir: [0.45, 0.62, 0.35], sunColor: 0xfff3da, sunIntensity: 1.15,
        hemiSky: 0xbdd7f5, hemiGround: 0x5d6b48, hemiIntensity: 0.75,
        fogColor: 0xd3e2ee, fogNear: 60, fogFar: 540, exposure: 1.05,
        terrain: { amp: 9, a: 0x5f7a46, b: 0x4a6238, c: 0x8a8a55, shoulder: 0x6d5638, mountain: 0x46584e, shore: 0x5d4c33 },
        lake: { count: 2 },
        trees: 6200, treeType: 'pine', rocks: 110, bales: 0,
        particles: { color: 0x8a6b4a, size: 0.55 },
        clouds: true, snowfall: false
      }
    },
    {
      id: 'sweden',
      name: 'Sweden',
      sub: 'Torsby · Packed Snow',
      surface: 'snow',
      grip: 0.72,
      roadW: 12,
      difficulty: 3,
      desc: 'White-knuckle snow stage. The car slides constantly — feather the throttle and dance the handbrake.',
      theme: {},
      elevAmp: 7,
      gen: {
        R: 305, seed: 23,
        harm: [[70, 2, 2.2], [42, 3, 0.7], [18, 5, 1.4]],
        feats: [[0.9, 0.26, -55], [3.9, 0.26, 58]]
      }
    },
    {
      id: 'spain',
      name: 'Spain',
      sub: 'Salou · Mountain Asphalt',
      surface: 'asphalt',
      grip: 1.12,
      roadW: 10.5,
      difficulty: 2,
      desc: 'Gripping asphalt mountain pass. Huge speed, tight hairpins and dramatic elevation — commitment is everything.',
      elevAmp: 16,
      gen: {
        R: 255, seed: 37,
        harm: [[64, 3, 0.4], [34, 5, 2.6], [16, 7, 0.4], [12, 11, 2.2]],
        feats: [[0.6, 0.15, -70], [2.8, 0.13, 66], [4.6, 0.15, 60]]
      },
      theme: {
        skyTop: 0x3572cf, skyHorizon: 0xf5dfb4, skySun: 0xffe0a0,
        sunDir: [0.60, 0.45, 0.35], sunColor: 0xffe8c0, sunIntensity: 1.30,
        hemiSky: 0x9fc4e8, hemiGround: 0xb09a6a, hemiIntensity: 0.70,
        fogColor: 0xf0e2c6, fogNear: 70, fogFar: 580, exposure: 1.12,
        terrain: { amp: 16, a: 0xb09a5e, b: 0x94814d, c: 0x9a8f78, shoulder: 0x8f7c52, mountain: 0x8a7a62, shore: 0x8a744e },
        lake: { count: 1 },
        trees: 4000, treeType: 'olive', rocks: 130, bales: 0,
        particles: { color: 0xc9a877, size: 0.5 },
        clouds: true, snowfall: false
      }
    },
    {
      id: 'city',
      name: 'Porto Vela',
      sub: 'Harbour City · Street Circuit',
      surface: 'asphalt',
      grip: 1.05,
      roadW: 9,
      difficulty: 3,
      desc: 'Tight street circuit through the old harbour. Concrete walls, bollards and blind junctions — precision over pace.',
      elevAmp: 3,
      gen: {
        R: 215, seed: 53,
        harm: [[52, 2, 1.1], [32, 3, 2.3], [15, 5, 0.7], [9, 8, 2.6], [5, 11, 1.4]],
        feats: [[1.1, 0.10, -36], [3.5, 0.12, 30]]
      },
      theme: {
        skyTop: 0x3d6494, skyHorizon: 0xe9d9bd, skySun: 0xffe9c4,
        sunDir: [-0.4, 0.6, 0.55], sunColor: 0xfff0d4, sunIntensity: 1.15,
        hemiSky: 0xb4c8e2, hemiGround: 0x6e675e, hemiIntensity: 0.72,
        fogColor: 0xd6cfc2, fogNear: 55, fogFar: 620, exposure: 1.05,
        terrain: { amp: 4, a: 0x7d766c, b: 0x6c665d, c: 0x625e59, shoulder: 0x57534d, mountain: 0x625e59 },
        trees: 340, treeType: 'city', rocks: 0, bales: 0,
        tuftCount: 700, bushCount: 350,
        buildings: true, lamps: true, bollardSpacing: 7,
        particles: { color: 0x9c968c, size: 0.5 },
        clouds: true, snowfall: false
      }
    }
  ];

  /* fill sweden theme (kept separate for readability) */
  TRACKS[1].theme = {
    skyTop: 0x9fb2c4, skyHorizon: 0xdfe7ef, skySun: 0xf5f8ff,
    sunDir: [-0.35, 0.55, -0.50], sunColor: 0xeef4ff, sunIntensity: 0.85,
    hemiSky: 0xdfe8f5, hemiGround: 0xb9c2cc, hemiIntensity: 0.95,
    fogColor: 0xe6ecf3, fogNear: 45, fogFar: 400, exposure: 0.98,
    terrain: { amp: 8, a: 0xe9eff5, b: 0xd7e1ea, c: 0xc4d1dd, shoulder: 0xdfe8f1, mountain: 0xcfd9e2 },
    trees: 5600, treeType: 'snowpine', rocks: 140, bales: 0,
    particles: { color: 0xf2f7ff, size: 0.45 },
    clouds: false, snowfall: true
  };

  TRACKS.forEach(function (t) {
    t.theme.s1 = t.gen.seed * 1.7; t.theme.s2 = t.gen.seed * 2.9; t.theme.s3 = t.gen.seed * 4.3;
  });

  /* ---------------- time-of-day presets ---------------- */

  var TOD = {
    dawn: {
      sunElev: 8, sunColor: 0xffc4b0, sunIntensity: 1.0, exposure: 1.0,
      skyTop: 0x4a6fb8, skyHorizon: 0xf2d3c8, skySun: 0xffe4d6,
      hemiSky: 0xa8c0e0, hemiGround: 0x55604a, hemiIntensity: 0.6,
      ambColor: 0x8fa0c0, ambIntensity: 0.28,
      fogColor: 0xe6d8d2, fogNear: 45, fogFar: 520, starOpacity: 0.06, moonOpacity: 0.1
    },
    day: {
      sunElev: 55, sunColor: 0xfff6e8, sunIntensity: 1.25, exposure: 1.05,
      skyTop: 0x3a76d2, skyHorizon: 0xddeaf6, skySun: 0xfff4dc,
      hemiSky: 0xbdd7f5, hemiGround: 0x5d6b48, hemiIntensity: 0.78,
      ambColor: 0xcfe0f5, ambIntensity: 0.22,
      fogColor: 0xc9dcee, fogNear: 60, fogFar: 700, starOpacity: 0, moonOpacity: 0
    },
    sunset: {
      sunElev: 12, sunColor: 0xffb46b, sunIntensity: 1.15, exposure: 1.08,
      skyTop: 0x2e5fa8, skyHorizon: 0xf7c98a, skySun: 0xffd9a0,
      hemiSky: 0x8fb4e8, hemiGround: 0x6b5a42, hemiIntensity: 0.62,
      ambColor: 0xa08898, ambIntensity: 0.25,
      fogNear: 45, fogFar: 620,
      fogColor: 0xe8c49a, starOpacity: 0.18, moonOpacity: 0.35
    },
    night: {
      sunElev: 35, sunColor: 0xa8bce8, sunIntensity: 4.5, exposure: 1.8,
      skyTop: 0x1a2850, skyHorizon: 0x334573, skySun: 0xcdd8f5,
      hemiSky: 0x4f6499, hemiGround: 0x2c3549, hemiIntensity: 4.0,
      ambColor: 0x5a6db0, ambIntensity: 1.2,
      fogColor: 0x0d1424, fogNear: 100, fogFar: 700, starOpacity: 0.95, moonOpacity: 1
    }
  };

  /* Returns a copy of the theme with time-of-day lighting/sky/fog overrides
     applied. The stage's own sun azimuth is preserved; elevation comes from
     the preset. Unknown names fall back to sunset. */
  function lerpHex(a, b, t) {
    return new THREE.Color(a).lerp(new THREE.Color(b), t).getHex();
  }

  function applyTimeOfDay(theme, name, sunElevOverride) {
    var p = TOD[name] || TOD.sunset;
    var th = {};
    for (var k in theme) {
      if (Object.prototype.hasOwnProperty.call(theme, k)) th[k] = theme[k];
    }
    var az = Math.atan2(theme.sunDir[2], theme.sunDir[0]);
    var elev = (name === 'sunset' && sunElevOverride != null) ? sunElevOverride : p.sunElev;
    elev = clamp(elev, 1, 60);
    var er = elev * Math.PI / 180;
    var ce = Math.cos(er);
    th.sunDir = [Math.cos(az) * ce, Math.sin(er), Math.sin(az) * ce];
    th.sunElev = elev;
    th.sunColor = p.sunColor;
    th.sunIntensity = p.sunIntensity;
    th.skyTop = p.skyTop;
    th.skyHorizon = p.skyHorizon;
    th.skySun = p.skySun;
    th.hemiSky = p.hemiSky;
    th.hemiGround = p.hemiGround;
    th.hemiIntensity = p.hemiIntensity;
    th.ambColor = p.ambColor != null ? p.ambColor : 0x000000;
    th.ambIntensity = p.ambIntensity != null ? p.ambIntensity : 0;
    th.fogColor = p.fogColor;
    th.fogNear = p.fogNear;
    th.fogFar = p.fogFar;
    th.exposure = p.exposure;
    th.starOpacity = p.starOpacity || 0;
    th.moonOpacity = p.moonOpacity != null ? p.moonOpacity : th.starOpacity;
    /* low sun → red/pink sky: warm-blend horizon, glow, zenith, light */
    var warm = clamp((22 - elev) / 20, 0, 1);
    if (warm > 0.01) {
      th.skyHorizon = lerpHex(th.skyHorizon, 0xff7d5c, warm * 0.75);
      th.skySun = lerpHex(th.skySun, 0xff9db4, warm * 0.6);
      th.skyTop = lerpHex(th.skyTop, 0x513a68, warm * 0.45);
      th.sunColor = lerpHex(th.sunColor, 0xff9a5c, warm * 0.5);
      th.fogColor = lerpHex(th.fogColor, 0xd89a80, warm * 0.3);
      th.hemiSky = lerpHex(th.hemiSky, 0xe0a890, warm * 0.25);
    }
    return th;
  }

  /* ---------------- geometry helpers ---------------- */

  function mergeGeos(items) {
    var pos = [], norm = [], uvs = [];
    var hasUv = items.length > 0 && items.every(function (it) { return !!it.geo.attributes.uv; });
    items.forEach(function (it) {
      var g = it.geo.index ? it.geo.toNonIndexed() : it.geo;
      if (it.mat) g = g.clone().applyMatrix4(it.mat);
      var p = g.attributes.position.array, n = g.attributes.normal.array;
      for (var i = 0; i < p.length; i++) { pos.push(p[i]); norm.push(n[i]); }
      if (hasUv) {
        var u = g.attributes.uv.array;
        for (i = 0; i < u.length; i++) uvs.push(u[i]);
      }
    });
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    if (hasUv) out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    return out;
  }

  function tr(x, y, z) { return new THREE.Matrix4().makeTranslation(x, y, z); }
  function rotZ(a) { return new THREE.Matrix4().makeRotationZ(a); }

  function pineGeos(v) {
    var rnd = mulberry32(9100 + v * 137);
    var shape = [
      { tiers: 3, rad: 1.32, trunk: 1.2, lean: 0 },
      { tiers: 4, rad: 1.16, trunk: 1.45, lean: 0 },
      { tiers: 3, rad: 1.56, trunk: 1.0, lean: 0.1 },
      { tiers: 5, rad: 1.0, trunk: 1.75, lean: 0 },
      { tiers: 4, rad: 1.38, trunk: 1.25, lean: -0.09 }
    ][v % 5];
    var tiers = shape.tiers;
    var parts = [], baseY = shape.trunk * 0.72, rad = shape.rad;
    for (var t = 0; t < tiers; t++) {
      var h = (1.5 + rnd() * 0.95) * (1 + t * 0.05);
      var rr = rad * (0.86 + rnd() * 0.3);
      var ox = (rnd() - 0.5) * 0.24 + shape.lean * t * 0.55, oz = (rnd() - 0.5) * 0.24;
      parts.push({ geo: new THREE.ConeGeometry(rr, h, 7), mat: tr(ox, baseY + h * 0.5, oz) });
      baseY += h * 0.5;
      rad *= 0.74;
    }
    return {
      trunk: mergeGeos([{ geo: new THREE.CylinderGeometry(0.09, 0.17, shape.trunk, 6), mat: tr(shape.lean * 0.3, shape.trunk * 0.5, 0) }]),
      foliage: mergeGeos(parts),
      snowcap: mergeGeos([{ geo: new THREE.ConeGeometry(rad * 1.2, 1.0, 7), mat: tr(0, baseY + 0.1, 0) }])
    };
  }

  function oliveGeos() {
    return {
      trunk: mergeGeos([{ geo: new THREE.CylinderGeometry(0.13, 0.20, 1.35, 6), mat: tr(0, 0.67, 0) }]),
      foliage: mergeGeos([
        { geo: new THREE.IcosahedronGeometry(0.85, 0), mat: tr(0, 2.05, 0) },
        { geo: new THREE.IcosahedronGeometry(0.6, 0), mat: tr(0.55, 1.72, 0.3) },
        { geo: new THREE.IcosahedronGeometry(0.5, 0), mat: tr(-0.5, 1.8, -0.28) }
      ])
    };
  }

  function birchGeos() {
    return {
      trunk: mergeGeos([
        { geo: new THREE.CylinderGeometry(0.06, 0.11, 2.3, 6), mat: tr(0, 1.15, 0) },
        { geo: new THREE.CylinderGeometry(0.035, 0.05, 0.9, 5), mat: rotZ(0.42).premultiply(tr(0.22, 1.95, 0)) }
      ]),
      foliage: mergeGeos([
        { geo: new THREE.IcosahedronGeometry(0.66, 0), mat: tr(0, 2.62, 0) },
        { geo: new THREE.IcosahedronGeometry(0.5, 0), mat: tr(0.38, 2.2, 0.18) },
        { geo: new THREE.IcosahedronGeometry(0.5, 0), mat: tr(-0.33, 2.28, -0.22) }
      ])
    };
  }

  function cityTreeGeos() {
    return {
      trunk: mergeGeos([{ geo: new THREE.CylinderGeometry(0.11, 0.16, 1.8, 6), mat: tr(0, 0.9, 0) }]),
      foliage: mergeGeos([
        { geo: new THREE.IcosahedronGeometry(0.95, 1), mat: tr(0, 2.4, 0) },
        { geo: new THREE.IcosahedronGeometry(0.62, 1), mat: tr(0.42, 1.98, -0.3) }
      ])
    };
  }

  var _bolTex = null;
  function bollardTexture() {
    if (_bolTex) return _bolTex;
    var cv = document.createElement('canvas'); cv.width = 16; cv.height = 64;
    var g = cv.getContext('2d');
    g.fillStyle = '#e9e9e3'; g.fillRect(0, 0, 16, 64);
    g.fillStyle = '#23262c'; g.fillRect(0, 57, 16, 7);
    g.fillStyle = '#d8342c'; g.fillRect(0, 10, 16, 12);
    g.fillStyle = '#15181c'; g.fillRect(0, 0, 16, 5);
    _bolTex = new THREE.CanvasTexture(cv);
    _bolTex.__shared = true;
    return _bolTex;
  }

  var _starTex = null;
  function starTexture() {
    if (_starTex) return _starTex;
    var cv = document.createElement('canvas'); cv.width = 32; cv.height = 32;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(16, 16, 0, 16, 16, 15);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.6)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
    _starTex = new THREE.CanvasTexture(cv);
    _starTex.__shared = true;
    return _starTex;
  }

  var _moonTex = null;
  function moonTexture() {
    if (_moonTex) return _moonTex;
    var cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(64, 64, 8, 64, 64, 62);
    gr.addColorStop(0, 'rgba(240,244,255,0.95)');
    gr.addColorStop(0.32, 'rgba(214,224,250,0.45)');
    gr.addColorStop(0.62, 'rgba(190,205,240,0.13)');
    gr.addColorStop(1, 'rgba(180,195,235,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    g.fillStyle = 'rgba(238,242,255,0.95)';
    g.beginPath(); g.arc(64, 64, 26, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(196,205,228,0.55)';
    g.beginPath(); g.arc(56, 57, 7, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(73, 70, 5.5, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(60, 77, 4, 0, Math.PI * 2); g.fill();
    _moonTex = new THREE.CanvasTexture(cv);
    _moonTex.__shared = true;
    return _moonTex;
  }

  var _haloTex = null;
  function haloTexture() {
    if (_haloTex) return _haloTex;
    var cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(206,218,246,0.5)');
    gr.addColorStop(0.45, 'rgba(178,198,240,0.16)');
    gr.addColorStop(1, 'rgba(160,180,230,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    _haloTex = new THREE.CanvasTexture(cv);
    _haloTex.__shared = true;
    return _haloTex;
  }

  var _bldTex = null;
  function buildingTexture() {
    if (_bldTex) return _bldTex;
    var cv = document.createElement('canvas'); cv.width = 128; cv.height = 256;
    var g = cv.getContext('2d');
    g.fillStyle = '#b7b0a4'; g.fillRect(0, 0, 128, 256);
    for (var f = 0; f < 10; f++) {
      g.fillStyle = 'rgba(0,0,0,0.16)';
      g.fillRect(0, Math.round(f * 25.6) + 23, 128, 2);
    }
    for (var n = 0; n < 700; n++) {
      g.fillStyle = 'rgba(0,0,0,' + (Math.random() * 0.07).toFixed(3) + ')';
      g.fillRect(Math.random() * 128, Math.random() * 256, 2, 2);
    }
    var ce = document.createElement('canvas'); ce.width = 128; ce.height = 256;
    var ge = ce.getContext('2d');
    ge.fillStyle = '#000000'; ge.fillRect(0, 0, 128, 256);
    for (var ry = 0; ry < 10; ry++) {
      for (var rx = 0; rx < 6; rx++) {
        var wx = 7 + rx * 20, wy = Math.round(ry * 25.6) + 5, ww = 12, wh = 15;
        var lit = Math.random() < 0.45;
        g.fillStyle = lit ? '#454b57' : '#22262e';
        g.fillRect(wx, wy, ww, wh);
        if (lit) {
          ge.fillStyle = 'rgba(255,205,120,' + (0.55 + Math.random() * 0.45).toFixed(2) + ')';
          ge.fillRect(wx, wy, ww, wh);
        }
      }
    }
    _bldTex = { map: new THREE.CanvasTexture(cv), emis: new THREE.CanvasTexture(ce) };
    _bldTex.map.__shared = true;
    _bldTex.emis.__shared = true;
    return _bldTex;
  }

  function cactusGeo() {
    return mergeGeos([
      { geo: new THREE.CylinderGeometry(0.17, 0.22, 1.8, 7), mat: tr(0, 0.9, 0) },
      { geo: new THREE.CylinderGeometry(0.10, 0.11, 0.8, 6), mat: tr(-0.42, 1.25, 0) },
      { geo: new THREE.CylinderGeometry(0.09, 0.09, 0.36, 6), mat: rotZ().premultiply(tr(-0.24, 0.9, 0)) },
      { geo: new THREE.CylinderGeometry(0.09, 0.10, 0.6, 6), mat: tr(0.38, 1.05, 0) },
      { geo: new THREE.CylinderGeometry(0.08, 0.08, 0.30, 6), mat: rotZ().premultiply(tr(0.22, 0.78, 0)) }
    ]);
    function rotZ() { return new THREE.Matrix4().makeRotationZ(Math.PI / 2); }
  }

  function rockGeo() {
    var g = new THREE.DodecahedronGeometry(1, 0);
    var p = g.attributes.position;
    for (var i = 0; i < p.count; i++) {
      var x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      var h = hash2(Math.round(x * 97) * 1.7 + Math.round(y * 89) * 3.1, Math.round(z * 83) * 5.3);
      p.setXYZ(i, x * (0.78 + h * 0.44), y * (0.82 + h * 0.36), z * (0.78 + h * 0.44));
    }
    g.computeVertexNormals();
    return g;
  }

  function bladePlane(rotY) {
    var g = new THREE.PlaneGeometry(1.1, 0.85);
    g.translate(0, 0.42, 0);
    if (rotY) g.rotateY(rotY);
    return g;
  }

  function bannerTexture(cfg) {
    var cv = document.createElement('canvas'); cv.width = 1024; cv.height = 160;
    var g = cv.getContext('2d');
    g.fillStyle = '#12161d'; g.fillRect(0, 0, 1024, 160);
    g.fillStyle = '#ff5a1f'; g.fillRect(0, 0, 1024, 10); g.fillRect(0, 150, 1024, 10);
    for (var s = 0; s < 2; s++) {
      var bx = s ? 1024 - 96 : 0;
      for (var yy = 0; yy < 4; yy++) for (var xx = 0; xx < 4; xx++) {
        g.fillStyle = ((xx + yy) % 2) ? '#e8e8e8' : '#101010';
        g.fillRect(bx + xx * 24, 20 + yy * 30, 24, 30);
      }
    }
    g.fillStyle = '#ffffff';
    g.font = 'italic 900 58px Arial';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(cfg.name.toUpperCase() + '  ·  FINISH', 512, 84);
    return new THREE.CanvasTexture(cv);
  }

  function chevronTexture(pointRight) {
    var cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
    var g = cv.getContext('2d');
    g.fillStyle = '#ffd400'; g.fillRect(0, 0, 256, 128);
    g.strokeStyle = '#151515'; g.lineWidth = 10; g.strokeRect(5, 5, 246, 118);
    g.fillStyle = '#151515';
    for (var k = 0; k < 3; k++) {
      var cx = 66 + k * 62;
      g.beginPath();
      if (pointRight) { g.moveTo(cx - 16, 26); g.lineTo(cx + 20, 64); g.lineTo(cx - 16, 102); }
      else { g.moveTo(cx + 16, 26); g.lineTo(cx - 20, 64); g.lineTo(cx + 16, 102); }
      g.closePath(); g.fill();
    }
    return new THREE.CanvasTexture(cv);
  }

  function cloudTexture() {
    var cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
    var g = cv.getContext('2d');
    for (var i = 0; i < 7; i++) {
      var x = 40 + Math.random() * 176, y = 45 + Math.random() * 40, r = 22 + Math.random() * 30;
      var gr = g.createRadialGradient(x, y, 2, x, y, 34);
      gr.addColorStop(0, 'rgba(255,255,255,0.85)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.beginPath(); g.arc(x, y, 26 + r * 0.3, 0, Math.PI * 2); g.fill();
    }
    var t = new THREE.CanvasTexture(cv);
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    return t;
  }

  function sunTexture() {
    var cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    gr.addColorStop(0, 'rgba(255,252,240,1)');
    gr.addColorStop(0.22, 'rgba(255,240,205,0.38)');
    gr.addColorStop(1, 'rgba(255,240,205,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  }

  /* ---------------- track builder ---------------- */

  function buildTrack(scene, cfg) {
    var th = cfg.theme, gen = cfg.gen, hw = cfg.roadW / 2;
    var group = new THREE.Group();
    var colliders = [];
    function collidersPush(x, z, r) { colliders.push({ x: x, z: z, r: r }); }

    /* ---- centerline ---- */
    var s1 = th.s1, s2 = th.s2, s3 = th.s3;
    function elevFn(u) {
      return cfg.elevAmp * (0.55 * Math.sin(2 * Math.PI * 3 * u + s1) +
        0.30 * Math.sin(2 * Math.PI * 7 * u + s2) +
        0.15 * Math.sin(2 * Math.PI * 13 * u + s3));
    }
    function radiusAt(a) {
      var r = gen.R, i;
      for (i = 0; i < gen.harm.length; i++)
        r += gen.harm[i][0] * Math.sin(gen.harm[i][1] * a + gen.harm[i][2]);
      for (i = 0; i < gen.feats.length; i++) {
        var f = gen.feats[i];
        var d = a - f[0];
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        r += f[2] * Math.exp(-(d * d) / (2 * f[1] * f[1]));
      }
      return r;
    }
    var M = 360, ctrl = [];
    for (var i = 0; i < M; i++) {
      var a = i / M * Math.PI * 2, r = radiusAt(a);
      ctrl.push(new THREE.Vector3(Math.cos(a) * r, elevFn(i / M), Math.sin(a) * r));
    }
    var curve = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal', 0.5);
    var length = curve.getLength();
    var N = clamp(Math.round(length / 2.0), 500, 1500);
    var ds = length / N;

    var px = new Float32Array(N), pz = new Float32Array(N), py = new Float32Array(N);
    var tx = new Float32Array(N), tz = new Float32Array(N);
    var sx = new Float32Array(N), sz = new Float32Array(N);
    var curv = new Float32Array(N), maxSpeed = new Float32Array(N);
    var p = new THREE.Vector3(), t = new THREE.Vector3();

    for (i = 0; i < N; i++) {
      var u = i / N;
      curve.getPointAt(u, p); curve.getTangentAt(u, t);
      px[i] = p.x; py[i] = p.y; pz[i] = p.z;
      var tl = Math.sqrt(t.x * t.x + t.z * t.z) || 1;
      tx[i] = t.x / tl; tz[i] = t.z / tl;
      sx[i] = tz[i]; sz[i] = -tx[i];
    }
    for (i = 0; i < N; i++) {
      var j = (i + 2) % N, k = (i - 1 + N) % N;
      var cy = tz[j] * tx[k] - tx[j] * tz[k];
      var dt2 = tx[j] * tx[k] + tz[j] * tz[k];
      var ang = Math.atan2(Math.abs(cy), dt2);
      curv[i] = (ang / (3 * ds)) * (cy >= 0 ? 1 : -1);
    }
    var latA = 11.5 * cfg.grip;
    for (i = 0; i < N; i++) {
      var c = Math.abs(curv[i]);
      maxSpeed[i] = c > 1e-4 ? Math.sqrt(latA / c) : 60;
      maxSpeed[i] = clamp(maxSpeed[i], 11, 58);
    }
    for (var pass = 0; pass < 2; pass++)
      for (i = N - 1; i >= 0; i--) {
        var j2 = (i + 1) % N;
        maxSpeed[i] = Math.min(maxSpeed[i], Math.sqrt(maxSpeed[j2] * maxSpeed[j2] + 2 * 8.0 * ds));
      }

    /* ---- spatial grid over samples ---- */
    var cell = 26, grid = new Map();
    function gkey(x, z) { return Math.floor(x / cell) + ',' + Math.floor(z / cell); }
    for (i = 0; i < N; i++) {
      var kk = gkey(px[i], pz[i]);
      if (!grid.has(kk)) grid.set(kk, []);
      grid.get(kk).push(i);
    }
    function queryNearest(x, z) {
      var cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      var best = Infinity, bi = -1;
      for (var dx = -1; dx <= 1; dx++) for (var dz = -1; dz <= 1; dz++) {
        var arr = grid.get((cx + dx) + ',' + (cz + dz));
        if (!arr) continue;
        for (var m = 0; m < arr.length; m++) {
          var id = arr[m];
          var ddx = px[id] - x, ddz = pz[id] - z;
          var d2 = ddx * ddx + ddz * ddz;
          if (d2 < best) { best = d2; bi = id; }
        }
      }
      if (bi < 0 || best > 3600) {
        best = Infinity;
        var fi;
        for (fi = 0; fi < N; fi += 5) {
          var ddx2 = px[fi] - x, ddz2 = pz[fi] - z;
          var d2b = ddx2 * ddx2 + ddz2 * ddz2;
          if (d2b < best) { best = d2b; bi = fi; }
        }
        var lo = Math.max(0, bi - 5), hi = Math.min(N - 1, bi + 5);
        for (fi = lo; fi <= hi; fi++) {
          var ddx3 = px[fi] - x, ddz3 = pz[fi] - z;
          var d2c = ddx3 * ddx3 + ddz3 * ddz3;
          if (d2c < best) { best = d2c; bi = fi; }
        }
      }
      return { idx: bi, d: Math.sqrt(best) };
    }

    /* ---- terrain height ---- */
    function baseH(x, z) {
      return th.terrain.amp * (
        0.55 * Math.sin(x * 0.011 + s1) * Math.cos(z * 0.013 - s2) +
        0.38 * Math.sin(x * 0.027 - s3) * Math.sin(z * 0.021 + s1) +
        0.15 * Math.sin((x + z) * 0.05 + s2)) +
        0.22 * Math.sin(x * 0.13 + s2) * Math.cos(z * 0.11 - s3);
    }
    /* interpolate road elevation between spline samples: py[] alone is
       piecewise-constant (nearest sample), which makes the car bounce every
       time the nearest sample switches (~2 m apart) */
    function roadElev(x, z, q) {
      if (!q) q = queryNearest(x, z);
      var i0 = q.idx, i1 = (i0 + 1) % N, im = (i0 - 1 + N) % N;
      var bestE = py[i0], bestD2 = Infinity;
      var abx = px[i1] - px[i0], abz = pz[i1] - pz[i0];
      var l2 = abx * abx + abz * abz;
      if (l2 > 1e-9) {
        var t = clamp(((x - px[i0]) * abx + (z - pz[i0]) * abz) / l2, 0, 1);
        var dx = px[i0] + abx * t - x, dz = pz[i0] + abz * t - z;
        var d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestE = py[i0] + (py[i1] - py[i0]) * t; }
      }
      abx = px[i0] - px[im]; abz = pz[i0] - pz[im];
      var l2b = abx * abx + abz * abz;
      if (l2b > 1e-9) {
        var t2 = clamp(((x - px[im]) * abx + (z - pz[im]) * abz) / l2b, 0, 1);
        dx = px[im] + abx * t2 - x; dz = pz[im] + abz * t2 - z;
        var d2b = dx * dx + dz * dz;
        if (d2b < bestD2) { bestE = py[im] + (py[i0] - py[im]) * t2; }
      }
      return bestE;
    }
    function heightAt(x, z) {
      var q = queryNearest(x, z);
      var e = roadElev(x, z, q);
      var blend = smoothstep(hw + 3.5, hw + 40, q.d);
      var bowl = 1 - smoothstep(hw + 0.5, hw + 7, q.d);
      return e + (terrainH(x, z) - e) * blend - bowl * 0.25 - lakeDip(x, z);
    }

    /* ---- terrain shaping: sine base + fBm detail + masked outcrops ---- */
    function terrainH(x, z) {
      var amp = th.terrain.amp;
      var h = baseH(x, z);
      h += amp * 0.5 * (fbm2(x * 0.006 + s1, z * 0.006 - s2, 4) - 0.5) * 2;
      h += amp * 0.16 * (fbm2(x * 0.028 - s3, z * 0.026 + s1, 3) - 0.5) * 2;
      return h;
    }

    /* ---- lakes: seeded basins carved away from the centerline ---- */
    var lakes = [];
    if (th.lake) {
      var lrng = mulberry32(gen.seed * 7919 + 17);
      for (var li = 0; li < th.lake.count; li++) {
        for (var ltr = 0; ltr < 80; ltr++) {
          var la = lrng() * Math.PI * 2;
          var lrr = 130 + lrng() * 240;
          var lx = Math.cos(la) * lrr, lz = Math.sin(la) * lrr;
          var lrad = 34 + lrng() * 40;
          var lok = true;
          for (var lj = 0; lj < lakes.length; lj++) {
            var lo = lakes[lj];
            var ldx = lx - lo.x, ldz = lz - lo.z;
            if (Math.sqrt(ldx * ldx + ldz * ldz) < lrad + lo.r + 30) { lok = false; break; }
          }
          if (!lok) continue;
          if (queryNearest(lx, lz).d < lrad + hw + 30) continue;
          lakes.push({ x: lx, z: lz, r: lrad, depth: 5 + lrng() * 6 });
        }
      }
    }
    function lakeDip(x, z) {
      var dip = 0;
      for (var k = 0; k < lakes.length; k++) {
        var L = lakes[k];
        var dx = x - L.x, dz = z - L.z;
        var d = Math.sqrt(dx * dx + dz * dz);
        if (d < L.r) {
          var t = 1 - d / L.r;
          dip = Math.max(dip, L.depth * t * t * (3 - 2 * t));
        }
      }
      return dip;
    }
    function lakeWaterY(L) {
      var rimMin = Infinity;
      for (var k = 0; k < 10; k++) {
        var a = k / 10 * Math.PI * 2;
        var rx = L.x + Math.cos(a) * L.r, rz = L.z + Math.sin(a) * L.r;
        var rh = terrainH(rx, rz);
        if (rh < rimMin) rimMin = rh;
      }
      var floor = terrainH(L.x, L.z) - L.depth;
      return Math.max(rimMin - 0.35, floor + 0.5);
    }

    /* ---- road mesh ---- */
    var ringOff = [-hw - 1.8, -hw, 0, hw, hw + 1.8];
    var crown = [0.0, 0.03, 0.10, 0.03, 0.0];
    /* N+1 columns: the last duplicates the first with u = tilesU so the
       closed loop has no UV seam (RepeatWrapping makes u=tilesU ≡ 0) */
    var rVN = (N + 1) * 5;
    var rPos = new Float32Array(rVN * 3);
    var rCol = new Float32Array(rVN * 3);
    var rUv = new Float32Array(rVN * 2);
    var roadTex = TEX.road(cfg.surface);
    var tilesU = Math.max(1, Math.round(length / 3.5));
    var tilesV = Math.max(1, Math.round((2 * hw + 3.6) / 3.5));
    var rIdx = [];
    var cA = new THREE.Color(), cB = new THREE.Color(), cC = new THREE.Color(), col = new THREE.Color();

    function roadColor(ring, uOff, x, z, ii) {
      var u = uOff / hw;
      var n1 = hash(ii * 0.618 + ring * 13.7 + gen.seed * 3.3);
      var patch = 0.5 + 0.5 * Math.sin(x * 0.05 + s1) * Math.cos(z * 0.043 - s2);
      var n = 0.62 * patch + 0.38 * n1;
      if (cfg.surface === 'gravel') {
        cA.setHex(0x8a6a48); cB.setHex(0x6f5236);
        col.copy(cA).lerp(cB, n);
        if (Math.abs(u) < 0.30 && ring >= 1 && ring <= 3) col.multiplyScalar(0.90);
        if (ring === 0 || ring === 4) { cC.setHex(0x5d7a45); col.lerp(cC, 0.50 + 0.32 * n); }
      } else if (cfg.surface === 'snow') {
        cA.setHex(0xe9eff6); cB.setHex(0xd8e2ec);
        col.copy(cA).lerp(cB, n);
        if (n1 > 0.82) { cC.setHex(0xb9c7d4); col.lerp(cC, 0.7); }
        if (Math.abs(u) < 0.35 && ring >= 1 && ring <= 3) { cC.setHex(0xc6d2de); col.lerp(cC, 0.55); }
        if (ring === 0 || ring === 4) { cC.setHex(0xdde6ef); col.lerp(cC, 0.5); }
      } else {
        cA.setHex(0x3c3f45); cB.setHex(0x32353a);
        col.copy(cA).lerp(cB, n);
        if (Math.abs(u) < 0.25 && ring === 2) col.multiplyScalar(0.92);
        if (ring === 0 || ring === 4) { cC.setHex(0x8f8878); col.lerp(cC, 0.6 + 0.28 * n); }
      }
      return col;
    }

    for (i = 0; i <= N; i++) {
      var ii = i % N;
      for (var ring = 0; ring < 5; ring++) {
        var vi = (i * 5 + ring) * 3;
        var x2 = px[ii] + sx[ii] * ringOff[ring];
        var z2 = pz[ii] + sz[ii] * ringOff[ring];
        rPos[vi] = x2; rPos[vi + 1] = py[ii] + crown[ring]; rPos[vi + 2] = z2;
        var ui = (i * 5 + ring) * 2;
        rUv[ui] = (i / N) * tilesU;
        rUv[ui + 1] = (ringOff[ring] + hw + 1.8) / (2 * hw + 3.6) * tilesV;
        var cc = roadColor(ring, ringOff[ring], x2, z2, ii);
        rCol[vi] = cc.r; rCol[vi + 1] = cc.g; rCol[vi + 2] = cc.b;
      }
    }
    for (i = 0; i < N; i++) {
      var i2 = i + 1;
      for (ring = 0; ring < 4; ring++) {
        var A = i * 5 + ring, B = A + 1, C = i2 * 5 + ring + 1, D = i2 * 5 + ring;
        rIdx.push(A, C, B, A, D, C);
      }
    }
    var roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
    roadGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
    roadGeo.setAttribute('uv', new THREE.BufferAttribute(rUv, 2));
    roadGeo.setIndex(rIdx);
    roadGeo.computeVertexNormals();
    var roadMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: roadTex.map,
      normalMap: roadTex.normalMap,
      roughnessMap: roadTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.0
    });
    roadMat.normalScale.set(0.8, 0.8);
    var road = new THREE.Mesh(roadGeo, roadMat);
    road.receiveShadow = true;
    /* white edge stripes on asphalt — real geometry ribbons; vertex colours
       cannot resolve a crisp line at this ring density */
    var stripeMat = null, stripeMeshes = [];
    if (cfg.surface === 'asphalt') {
      stripeMat = new THREE.MeshStandardMaterial({
        color: 0xe9e7dd, roughness: 0.7, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
      });
      [-1, 1].forEach(function (side) {
        var sPos = new Float32Array((N + 1) * 2 * 3);
        var sIdx = [];
        for (var stI = 0; stI <= N; stI++) {
          var sti = stI % N;
          for (var stE = 0; stE < 2; stE++) {
            var stU = side > 0 ? 0.865 + stE * 0.065 : 0.93 - stE * 0.065;
            var stO = side * hw * stU;
            var stY = 0.10 - 0.07 * stU;
            var pos3 = (stI * 2 + stE) * 3;
            sPos[pos3] = px[sti] + sx[sti] * stO;
            sPos[pos3 + 1] = py[sti] + stY + 0.02;
            sPos[pos3 + 2] = pz[sti] + sz[sti] * stO;
          }
          if (stI < N) {
            var sA = stI * 2, sB = sA + 1, sC = sA + 2, sD = sA + 3;
            sIdx.push(sA, sC, sB, sA, sD, sC);
          }
        }
        var sGeo = new THREE.BufferGeometry();
        sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
        sGeo.setIndex(sIdx);
        sGeo.computeVertexNormals();
        var stripe = new THREE.Mesh(sGeo, stripeMat);
        stripe.receiveShadow = true;
        group.add(stripe);
        stripeMeshes.push(stripe);
      });
    }
    group.add(road);

    /* ---- terrain mesh ---- */
    var tSeg = 256, tSize = 1400;
    var tGeo = new THREE.PlaneGeometry(tSize, tSize, tSeg, tSeg);
    tGeo.rotateX(-Math.PI / 2);
    var tp = tGeo.attributes.position;
    var tuv = tGeo.attributes.uv;
    var uvScale = tSize / 14;
    for (i = 0; i < tuv.array.length; i++) tuv.array[i] *= uvScale;
    var vCount = tp.count;
    var tH = new Float32Array(vCount);
    var tQD = new Float32Array(vCount);
    for (i = 0; i < vCount; i++) {
      var vx = tp.getX(i), vz = tp.getZ(i);
      var vy = heightAt(vx, vz);
      tp.setY(i, vy);
      tH[i] = vy;
      tQD[i] = queryNearest(vx, vz).d;
    }
    var terTex = TEX.terrain();
    var rowW = tSeg + 1, tStep = tSize / tSeg;
    var ta = new THREE.Color(), tb = new THREE.Color(), tc = new THREE.Color(), tsh = new THREE.Color();
    ta.setHex(th.terrain.a); tb.setHex(th.terrain.b); tc.setHex(th.terrain.c); tsh.setHex(th.terrain.shoulder);
    var tshor = new THREE.Color();
    tshor.setHex(th.terrain.shore || th.terrain.shoulder);
    var tCol = new Float32Array(vCount * 3);
    for (i = 0; i < vCount; i++) {
      var ix = i % rowW, iz = (i / rowW) | 0;
      vx = tp.getX(i); vz = tp.getZ(i);
      var hx = (tH[iz * rowW + Math.min(ix + 1, tSeg)] - tH[iz * rowW + Math.max(ix - 1, 0)]) / (2 * tStep);
      var hz = (tH[Math.min(iz + 1, tSeg) * rowW + ix] - tH[Math.max(iz - 1, 0) * rowW + ix]) / (2 * tStep);
      var slope = Math.sqrt(hx * hx + hz * hz);
      var np = 0.5 + 0.5 * Math.sin(vx * 0.021 + s1) * Math.cos(vz * 0.017 - s2);
      var nj = hash(vx * 3.7 + vz * 9.1 + gen.seed);
      var nn = 0.7 * np + 0.3 * nj;
      col.copy(ta).lerp(tb, nn);
      var np2 = 0.5 + 0.5 * Math.sin(vx * 0.045 - s3) * Math.cos(vz * 0.05 + s1);
      if (np2 > 0.72) col.lerp(tc, smoothstep(0.72, 0.95, np2) * 0.8);
      if (slope > 0.25) col.lerp(tc, clamp((slope - 0.25) * 1.4, 0, 0.75));
      var wS = 1 - smoothstep(hw + 1.5, hw + 9, tQD[i]);
      if (wS > 0) col.lerp(tsh, wS * 0.85);
      for (var lk = 0; lk < lakes.length; lk++) {
        var LK = lakes[lk];
        var sdx = vx - LK.x, sdz = vz - LK.z;
        var shW = 1 - smoothstep(LK.r * 0.7, LK.r * 1.08, Math.sqrt(sdx * sdx + sdz * sdz));
        if (shW > 0) col.lerp(tshor, shW * 0.85);
      }
      col.toArray(tCol, i * 3);
    }
    tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    tGeo.computeVertexNormals();
    var terMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: terTex.map,
      normalMap: terTex.normalMap,
      roughnessMap: terTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.0
    });
    terMat.normalScale.set(0.6, 0.6);
    var terrain = new THREE.Mesh(tGeo, terMat);
    terrain.receiveShadow = true;
    group.add(terrain);

    /* ---- lake water ---- */
    var waterNormal = null;
    if (lakes.length) {
      var wTex = TEX.water();
      waterNormal = wTex.normalMap;
      lakes.forEach(function (L) {
        var wGeo = new THREE.CircleGeometry(L.r * 0.99, 44);
        wGeo.rotateX(-Math.PI / 2);
        var wuv = wGeo.attributes.uv;
        for (var wi = 0; wi < wuv.array.length; wi++) wuv.array[wi] *= L.r / 7;
        var wMat = new THREE.MeshStandardMaterial({
          map: wTex.map, normalMap: wTex.normalMap, roughnessMap: wTex.roughnessMap,
          roughness: 1.0, metalness: 0.05, envMapIntensity: 1.5,
          transparent: true, opacity: 0.94
        });
        var wMesh = new THREE.Mesh(wGeo, wMat);
        wMesh.position.set(L.x, lakeWaterY(L), L.z);
        wMesh.receiveShadow = true;
        group.add(wMesh);
      });
    }

    /* ---- start line + gantry ---- */
    var lineMat = new THREE.MeshBasicMaterial({ color: 0xf2f2ee, transparent: true, opacity: 0.92 });
    var lineGeo = new THREE.PlaneGeometry(cfg.roadW, 1.5);
    lineGeo.rotateX(-Math.PI / 2);
    var line = new THREE.Mesh(lineGeo, lineMat);
    line.position.set(px[2], py[2] + 0.05, pz[2]);
    line.rotation.y = Math.atan2(-sz[2], sx[2]);
    group.add(line);

    var poleMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.6, roughness: 0.4 });
    var poleGeo = new THREE.CylinderGeometry(0.16, 0.2, 6.4, 10);
    [-1, 1].forEach(function (s) {
      var pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(px[0] + sx[0] * s * (hw + 1.3), py[0] + 3.2, pz[0] + sz[0] * s * (hw + 1.3));
      pole.castShadow = true;
      group.add(pole);
      collidersPush(pole.position.x, pole.position.z, 0.45);
    });
    var beam = new THREE.Mesh(new THREE.BoxGeometry(2 * (hw + 1.5), 0.55, 0.55), poleMat);
    beam.position.set(px[0], py[0] + 6.1, pz[0]);
    beam.rotation.y = Math.atan2(-sz[0], sx[0]);
    beam.castShadow = true;
    group.add(beam);
    var banner = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * hw + 2.4, 1.8),
      new THREE.MeshBasicMaterial({ map: bannerTexture(cfg), side: THREE.DoubleSide })
    );
    banner.position.set(px[0], py[0] + 4.9, pz[0]);
    banner.rotation.y = Math.atan2(-tx[0], -tz[0]);
    group.add(banner);

    /* ---- corner chevrons & tire stacks ---- */
    var chevL = chevronTexture(false), chevR = chevronTexture(true);
    var chevMatL = new THREE.MeshBasicMaterial({ map: chevL, side: THREE.DoubleSide });
    var chevMatR = new THREE.MeshBasicMaterial({ map: chevR, side: THREE.DoubleSide });
    var postGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6);
    var postMat = new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.8 });
    var panelGeo = new THREE.PlaneGeometry(2.2, 1.1);
    var corners = [];
    for (i = 0; i < N; i += 7) if (Math.abs(curv[i]) > 0.045) corners.push(i);
    corners.sort(function (m, n) { return Math.abs(curv[n]) - Math.abs(curv[m]); });
    var picked = [];
    corners.forEach(function (ci) {
      if (picked.length >= 12) return;
      for (var pi = 0; pi < picked.length; pi++)
        if (Math.min(Math.abs(picked[pi] - ci), N - Math.abs(picked[pi] - ci)) < 34) return;
      picked.push(ci);
    });
    picked.forEach(function (ci) {
      var sgn = curv[ci] > 0 ? 1 : -1;
      var off = -sgn * (hw + 3.2);
      var cx2 = px[ci] + sx[ci] * off, cz2 = pz[ci] + sz[ci] * off;
      var cy2 = heightAt(cx2, cz2);
      var post = new THREE.Mesh(postGeo, postMat);
      post.position.set(cx2, cy2 + 0.55, cz2);
      group.add(post);
      var panel = new THREE.Mesh(panelGeo, sgn > 0 ? chevMatL : chevMatR);
      panel.position.set(cx2, cy2 + 1.55, cz2);
      panel.rotation.y = Math.atan2(-tx[ci], -tz[ci]);
      group.add(panel);
      if (Math.abs(curv[ci]) > 0.06) {
        var toff = -sgn * (hw + 2.0);
        var ttx = px[ci] + sx[ci] * toff, ttz = pz[ci] + sz[ci] * toff;
        var tire = new THREE.Mesh(
          new THREE.CylinderGeometry(0.55, 0.6, 0.62, 12),
          new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.95 })
        );
        tire.position.set(ttx, heightAt(ttx, ttz) + 0.31, ttz);
        tire.castShadow = true;
        group.add(tire);
        collidersPush(ttx, ttz, 0.75);
      }
    });

    /* ---- decor scatter ---- */
    function scatter(count, minOff, maxOff, cb, cluster) {
      var out = [], tries = 0, maxTries = count * 40;
      while (out.length < count && tries < maxTries) {
        tries++;
        var si = (Math.random() * N) | 0;
        var side = Math.random() < 0.5 ? -1 : 1;
        var off = hw + minOff + Math.random() * (maxOff - minOff);
        var jit = (Math.random() - 0.5) * ds * 3;
        var sxp = px[si] + sx[si] * off * side + tx[si] * jit;
        var szp = pz[si] + sz[si] * off * side + tz[si] * jit;
        if (sxp * sxp + szp * szp > 428 * 428) continue;
        var q3 = queryNearest(sxp, szp);
        if (q3.d < hw + 4.5) continue;
        var dx0 = sxp - px[0], dz0 = szp - pz[0];
        if (dx0 * dx0 + dz0 * dz0 < 34 * 34) continue;
        if (cluster) {
          if (vnoise2(sxp * 0.012 + s1 * 2.3, szp * 0.012 - s2 * 1.7) < 0.5) continue;
          if (q3.d < hw + 22 && hash(sxp * 3.1 + szp * 7.7) < 0.55) continue;
        }
        var item = cb(sxp, heightAt(sxp, szp), szp, q3.d);
        if (item) out.push(item);
      }
      return out;
    }

    function instFrom(list, geo, mat, shadow, jit) {
      if (!list.length) return null;
      var mesh = new THREE.InstancedMesh(geo, mat, list.length);
      var dummy = new THREE.Object3D();
      var ic = new THREE.Color(), hsl = { h: 0, s: 0, l: 0 };
      list.forEach(function (pl, idx) {
        dummy.position.set(pl.x, pl.y, pl.z);
        dummy.rotation.set(0, pl.ry || 0, 0);
        dummy.scale.set(pl.sx || pl.s, pl.sy || pl.s, pl.sz || pl.s);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
        if (jit) {
          mat.color.getHSL(hsl);
          ic.setHSL(
            ((hsl.h + (Math.random() - 0.5) * 0.05) % 1 + 1) % 1,
            clamp(hsl.s + (Math.random() - 0.5) * 0.08, 0.02, 1),
            clamp(hsl.l + (Math.random() - 0.5) * jit * 0.14, 0.03, 0.97)
          );
          mesh.setColorAt(idx, ic);
        }
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (shadow !== false) mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    }

    var treePlacements = th.treeType === 'city' ? [] : scatter(Math.round(th.trees * 1.5), 6, 75, function (x, y, z, d) {
      var s = 0.62 + Math.random() * 1.5;
      var tall = Math.random() < 0.16;
      if (tall) s *= 1.12;
      if (d < hw + 16) collidersPush(x, z, 0.55 * s);
      return { x: x, y: y - 0.06, z: z, s: s, sx: s * (0.9 + Math.random() * 0.2) * (tall ? 0.84 : 1), sy: s * (0.88 + Math.random() * 0.24) * (tall ? 1.4 + Math.random() * 0.35 : 1), ry: Math.random() * Math.PI * 2 };
    }, true);
    var rockPlacements = scatter(th.rocks, 4, 60, function (x, y, z, d) {
      var s = 0.5 + Math.random() * 1.7;
      if (d < hw + 14) collidersPush(x, z, 0.85 * s);
      return { x: x, y: y - 0.25 * s, z: z, s: s, sx: s * (0.85 + Math.random() * 0.3), sy: s * (0.6 + Math.random() * 0.5), sz: s * (0.85 + Math.random() * 0.3), ry: Math.random() * Math.PI * 2 };
    }, true);

    var rockColors = { gravel: 0x77797c, snow: 0x98a2ab, asphalt: 0x93826a };
    if (th.treeType === 'city') {
      var ctg = cityTreeGeos();
      var streetTrees = [];
      for (var sti = 10; sti < N - 10; sti += Math.max(1, Math.round(6 / ds))) {
        (function (idx, side) {
          var off = hw + 3.0 + Math.random() * 1.4;
          var x = px[idx] + sx[idx] * off * side, z = pz[idx] + sz[idx] * off * side;
          var s = 0.85 + Math.random() * 0.5;
          streetTrees.push({ x: x, y: heightAt(x, z), z: z, s: s, sx: s * (0.9 + Math.random() * 0.2), sy: s * (0.95 + Math.random() * 0.2), ry: Math.random() * Math.PI * 2 });
          collidersPush(x, z, 0.4 * s);
        })(sti, streetTrees.length % 2 ? 1 : -1);
      }
      instFrom(streetTrees, ctg.trunk, new THREE.MeshStandardMaterial({ color: 0x5d4a38, roughness: 0.95 }), true, 0.3);
      instFrom(streetTrees, ctg.foliage, new THREE.MeshStandardMaterial({ color: 0x59784a, roughness: 0.9, flatShading: true }), true, 0.7);
    } else if (th.treeType === 'olive') {
      var og = oliveGeos();
      instFrom(treePlacements, og.trunk, new THREE.MeshStandardMaterial({ color: 0x6b4f35, roughness: 0.95 }), true, 0.45);
      var olives = treePlacements.map(function (pl) {
        return { x: pl.x, y: pl.y, z: pl.z, s: pl.s, sx: pl.s * (0.9 + Math.random() * 0.2), sy: pl.s * (0.72 + Math.random() * 0.16), ry: pl.ry };
      });
      instFrom(olives, og.foliage, new THREE.MeshStandardMaterial({ color: 0x87986b, roughness: 0.9, flatShading: true }), true, 0.9);
      var cacti = scatter(1400, 5, 50, function (x, y, z, d) {
        var s = 0.6 + Math.random() * 1.0;
        if (d < hw + 13) collidersPush(x, z, 0.4 * s);
        return { x: x, y: y, z: z, s: s, sx: s * (0.9 + Math.random() * 0.2), sy: s * (0.9 + Math.random() * 0.25), ry: Math.random() * Math.PI * 2 };
      }, true);
      instFrom(cacti, cactusGeo(), new THREE.MeshStandardMaterial({ color: 0x51793c, roughness: 0.85, flatShading: true }), true, 0.65);
      var bushes = scatter((th.bushCount || 2400) * 3, 3, 45, function (x, y, z) {
        var s = 0.45 + Math.random() * 0.95;
        return { x: x, y: y + 0.1, z: z, s: s, sx: s * (0.85 + Math.random() * 0.3), sy: s * (0.45 + Math.random() * 0.25), ry: Math.random() * Math.PI * 2 };
      }, true);
      instFrom(bushes, new THREE.IcosahedronGeometry(0.55, 0),
        new THREE.MeshStandardMaterial({ color: 0x8f7f4f, roughness: 1, flatShading: true }), false, 0.9);
    } else {
      var variants = [pineGeos(0), pineGeos(1), pineGeos(2), pineGeos(3), pineGeos(4)];
      var trunkMat = new THREE.MeshStandardMaterial({
        color: th.treeType === 'snowpine' ? 0x54433a : 0x4a382a, roughness: 0.95
      });
      var foliageMat = new THREE.MeshStandardMaterial({
        color: th.treeType === 'snowpine' ? 0x3d5c49 : 0x2e4d31, roughness: 0.9, flatShading: true
      });
      var capMat = new THREE.MeshStandardMaterial({ color: 0xf2f6fa, roughness: 0.8 });
      instFrom(treePlacements, variants[0].trunk, trunkMat, true, 0.45);
      for (var pv = 0; pv < 5; pv++) {
        var subset = treePlacements.filter(function (_, idx) { return idx % 5 === pv; });
        if (!subset.length) continue;
        instFrom(subset, variants[pv].foliage, foliageMat, true, 0.9);
        if (th.treeType === 'snowpine')
          instFrom(subset, variants[pv].snowcap, capMat, false, 0);
      }
      var pineBushes = scatter((th.bushCount || 2400) * 3, 3, 50, function (x, y, z) {
        var s = 0.45 + Math.random() * 0.95;
        return { x: x, y: y + 0.08, z: z, s: s, sx: s * (0.85 + Math.random() * 0.3), sy: s * (0.7 + Math.random() * 0.5), ry: Math.random() * Math.PI * 2 };
      }, true);
      instFrom(pineBushes, new THREE.IcosahedronGeometry(0.55, 0),
        new THREE.MeshStandardMaterial({
          color: th.treeType === 'snowpine' ? 0x6a7d64 : 0x46603e, roughness: 1, flatShading: true
        }), false, 0.9);
        if (th.treeType === 'pine') {
          var brg = birchGeos();
          var birches = scatter(Math.round(th.trees * 1.5 * 0.14), 7, 70, function (x, y, z, d) {
            var s = 0.7 + Math.random() * 0.9;
            if (d < hw + 15) collidersPush(x, z, 0.4 * s);
            return { x: x, y: y - 0.05, z: z, s: s, sx: s * (0.9 + Math.random() * 0.2), sy: s * (1.0 + Math.random() * 0.5), ry: Math.random() * Math.PI * 2 };
          }, true);
          instFrom(birches, brg.trunk, new THREE.MeshStandardMaterial({ color: 0xd9d2c2, roughness: 0.9 }), true, 0.1);
          instFrom(birches, brg.foliage, new THREE.MeshStandardMaterial({ color: 0x8fa05a, roughness: 0.95, flatShading: true }), true, 0.6);
        }
    }
    instFrom(rockPlacements, rockGeo(),
      new THREE.MeshStandardMaterial({ color: rockColors[cfg.surface], roughness: 0.95, flatShading: true }), true, 0.35);

    /* ---- grass tufts + lakeside reeds ---- */
    var tuftGeo = mergeGeos([
      { geo: bladePlane(0) },
      { geo: bladePlane(Math.PI / 2) }
    ]);
    var tuftMat = new THREE.MeshStandardMaterial({
      map: TEX.grass(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1
    });
    var tufts = scatter((th.tuftCount || 5600) * 3, 3, 55, function (x, y, z) {
      var s = 0.6 + Math.random() * 1.0;
      return { x: x, y: y, z: z, s: s, sx: s * (0.85 + Math.random() * 0.3), ry: Math.random() * Math.PI };
    }, true);
    instFrom(tufts, tuftGeo, tuftMat, false, 0.7);
    if (lakes.length) {
      var reeds = [];
      lakes.forEach(function (L) {
        for (var k = 0; k < 26; k++) {
          var ang = Math.random() * Math.PI * 2;
          var rr = L.r * (0.86 + Math.random() * 0.16);
          var rx = L.x + Math.cos(ang) * rr, rz = L.z + Math.sin(ang) * rr;
          reeds.push({ x: rx, y: heightAt(rx, rz), z: rz, s: 0.8 + Math.random() * 0.7, ry: Math.random() * Math.PI });
        }
      });
      instFrom(reeds, tuftGeo, tuftMat, false, 0.4);
    }

    /* ---- distant impostor vegetation (billboard cross-quads) ---- */
    function impostorQuadGeo() {
      var qg = new THREE.BufferGeometry();
      var wq = 0.5;
      qg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
        -wq, 0, 0, wq, 0, 0, wq, 1, 0, -wq, 1, 0,
        0, 0, -wq, 0, 0, wq, 0, 1, wq, 0, 1, -wq
      ]), 3));
      qg.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
        0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1
      ]), 2));
      qg.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
      qg.computeVertexNormals();
      return qg;
    }
    function impostorField(count, minOff, maxOff) {
      var out = [];
      var per = Math.max(1, Math.ceil(count / Math.ceil(N / 3)));
      for (var si2 = 0; si2 < N && out.length < count; si2 += 3) {
        for (var k2 = 0; k2 < per && out.length < count; k2++) {
          var h1 = hash(si2 * 7.13 + k2 * 3.71 + s1);
          var h2 = hash(si2 * 3.37 + k2 * 9.19 + s2);
          var h3 = hash(si2 * 9.71 + k2 * 5.23 + s3);
          var side2 = h1 < 0.5 ? -1 : 1;
          var off2 = hw + minOff + h2 * (maxOff - minOff);
          var along2 = (h3 - 0.5) * 26;
          var x2 = px[si2] + sx[si2] * off2 * side2 + tx[si2] * along2;
          var z2 = pz[si2] + sz[si2] * off2 * side2 + tz[si2] * along2;
          if (x2 * x2 + z2 * z2 > 425 * 425) continue;
          var bad2 = false;
          for (var li2 = 0; li2 < lakes.length; li2++) {
            var ldx = x2 - lakes[li2].x, lz2 = z2 - lakes[li2].z;
            if (ldx * ldx + lz2 * lz2 < (lakes[li2].r + 8) * (lakes[li2].r + 8)) { bad2 = true; break; }
          }
          if (bad2) continue;
          out.push({ x: x2, y: heightAt(x2, z2) - 0.25, z: z2, ry: h3 * Math.PI * 2, hv: h1 });
        }
      }
      return out;
    }
    var impQuad = impostorQuadGeo();
    function impostorBatch(list, kind, tint) {
      if (!list.length) return;
      instFrom(list, impQuad, new THREE.MeshStandardMaterial({
        map: TEX.impostor(kind), alphaTest: 0.5, side: THREE.DoubleSide,
        roughness: 1, metalness: 0
      }), false, 0.55);
    }
    var impAll = th.buildings
      ? impostorField(15000, 45, 130)
      : impostorField(cfg.surface === 'asphalt' ? 130000 : 150000, 60, 420);
    if (th.buildings) {
      impostorBatch(impAll, 'birch', 0xffffff);
    } else if (th.treeType === 'olive') {
      impostorBatch(impAll.filter(function (p) { return p.hv < 0.52; }), 'olive', 0xffffff);
      impostorBatch(impAll.filter(function (p) { return p.hv >= 0.52 && p.hv < 0.8; }), 'cactus', 0xffffff);
      impostorBatch(impAll.filter(function (p) { return p.hv >= 0.8; }), 'bush', 0xffffff);
    } else if (th.treeType === 'snowpine') {
      impostorBatch(impAll.filter(function (p) { return p.hv < 0.8; }), 'snowpine', 0xffffff);
      impostorBatch(impAll.filter(function (p) { return p.hv >= 0.8; }), 'bush', 0xdde8ee);
    } else {
      impostorBatch(impAll.filter(function (p) { return p.hv < 0.7; }), 'pine', 0xffffff);
      impostorBatch(impAll.filter(function (p) { return p.hv >= 0.7; }), 'birch', 0xf4f8f0);
    }

    if (th.snowfall) {
      var mounds = scatter(90, 3, 40, function (x, y, z) {
        var s = 0.8 + Math.random() * 1.6;
        return { x: x, y: y + 0.05, z: z, s: s, sy: s * 0.22, ry: Math.random() * Math.PI * 2 };
      });
      instFrom(mounds, new THREE.SphereGeometry(1, 7, 5),
        new THREE.MeshStandardMaterial({ color: 0xf4f8fc, roughness: 0.9 }), false);
    }

    /* ---- start-area marshal props ---- */
    function nearStart(si, side, off, cb) {
      var x = px[si] + sx[si] * off * side, z = pz[si] + sz[si] * off * side;
      cb(x, heightAt(x, z), z);
    }
    var tentMatA = new THREE.MeshStandardMaterial({ color: 0xd84335, roughness: 0.8, flatShading: true });
    var tentMatB = new THREE.MeshStandardMaterial({ color: 0xefefea, roughness: 0.8, flatShading: true });
    [[N - 26, 1, hw + 10, tentMatA], [N - 12, -1, hw + 11, tentMatB]].forEach(function (cfgT) {
      nearStart(cfgT[0], cfgT[1], cfgT[2], function (x, y, z) {
        var tent = new THREE.Mesh(new THREE.ConeGeometry(2.6, 1.9, 4), cfgT[3]);
        tent.position.set(x, y + 0.95, z);
        tent.rotation.y = Math.PI / 4;
        tent.castShadow = true;
        group.add(tent);
        collidersPush(x, z, 2.2);
      });
    });
    var baleList = [];
    for (i = 0; !th.buildings && i < 10; i++) {
      (function () {
        var si = N - 40 + ((Math.random() * 38) | 0);
        var side = Math.random() < 0.5 ? -1 : 1;
        var off = hw + 4.5 + Math.random() * 10;
        var x = px[si] + sx[si] * off * side, z = pz[si] + sz[si] * off * side;
        baleList.push({ x: x, y: heightAt(x, z) + 0.42, z: z, s: 1, ry: Math.random() * Math.PI });
        collidersPush(x, z, 0.65);
      })();
    }
    var baleGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.9, 10);
    baleGeo.rotateZ(Math.PI / 2);
    instFrom(baleList, baleGeo, new THREE.MeshStandardMaterial({ color: 0xc9b26a, roughness: 1 }), false);

    /* ---- city: street walls, skyline, street lamps & bollards ---- */
    var buildingMat = null, lampMat = null;
    if (th.buildings) {
      var bTex = buildingTexture();
      buildingMat = new THREE.MeshStandardMaterial({
        map: bTex.map, emissiveMap: bTex.emis, emissive: 0xffce7d,
        emissiveIntensity: 0, roughness: 0.88, metalness: 0.06
      });
      var bGeo = new THREE.BoxGeometry(1, 1, 1);
      bGeo.translate(0, 0.5, 0);
      var bodyPl = [], antPl = [], cylPl = [];
      var addTower = function (x, z, baseY, w, d, h, near, ry) {
        var isCyl = Math.random() < 0.16;
        var towerList = isCyl ? cylPl : bodyPl;
        towerList.push({ x: x, y: baseY, z: z, s: 1, ry: ry, sx: w, sy: h, sz: isCyl ? w : d });
        if (near) collidersPush(x, z, Math.max(w, d) * 0.55);
        if (Math.random() < 0.4) {
          var tierH = 9 + Math.random() * 20;
          var tierSz = isCyl ? w * 0.58 : d * 0.58;
          towerList.push({ x: x, y: baseY + h, z: z, s: 1, ry: ry, sx: w * 0.58, sy: tierH, sz: tierSz });
          baseY += h; h = tierH; w *= 0.58; d *= 0.58;
        }
        if (Math.random() < 0.35) bodyPl.push({ x: x, y: baseY + h, z: z, s: 1, ry: ry, sx: 2, sy: 1.5 + Math.random() * 2.5, sz: 2 + Math.random() * 3 });
        if (Math.random() < 0.3) antPl.push({ x: x, y: baseY + h, z: z, s: 1, sy: 9 + Math.random() * 15, ry: 0 });
      };
      var sideFlip = 1;
      for (i = 10; i < N - 10; i += Math.max(3, Math.round(10 / ds))) {
        (function (idx, side) {
          if (idx > N - 60) return;
          if (Math.random() < 0.35) return;
          var off = hw + 11 + Math.random() * 31;
          var x = px[idx] + sx[idx] * off * side, z = pz[idx] + sz[idx] * off * side;
          addTower(x, z, heightAt(x, z) - 0.2, 7 + Math.random() * 8, 7 + Math.random() * 8, 8 + Math.random() * Math.random() * 40, true, Math.atan2(tx[idx], tz[idx]));
        })(i, sideFlip *= -1);
      }
      for (i = 0; i < 700; i++) {
        var mra = Math.random() * Math.PI * 2;
        var mrr = 90 + Math.random() * 240;
        var mx2 = Math.cos(mra) * mrr, mz2 = Math.sin(mra) * mrr;
        if (queryNearest(mx2, mz2).d < hw + 20) continue;
        addTower(mx2, mz2, heightAt(mx2, mz2) - 0.2, 8 + Math.random() * 10, 8 + Math.random() * 10, true, Math.random() * Math.PI);
      }
      for (i = 0; i < 1200; i++) {
        var ka = (i / 1200) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
        var kr = 380 + Math.random() * 200;
        addTower(Math.cos(ka) * kr, Math.sin(ka) * kr, -14, 15 + Math.random() * 22, 15 + Math.random() * 22, 45 + Math.random() * Math.random() * 190, false, Math.round(Math.random() * 8) * Math.PI / 4);
      }
      var antGeo = new THREE.CylinderGeometry(0.09, 0.22, 1, 5);
      antGeo.translate(0, 0.5, 0);
      var cylGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
      cylGeo.translate(0, 0.5, 0);
      instFrom(bodyPl, bGeo, buildingMat, true, 1.1);
      instFrom(cylPl, cylGeo, buildingMat, true, 1.1);
      instFrom(antPl, antGeo, new THREE.MeshStandardMaterial({ color: 0x3a3e45, roughness: 0.55, metalness: 0.45 }), false, 0);

      var lampPoleGeo = mergeGeos([
        { geo: new THREE.CylinderGeometry(0.09, 0.13, 5.4, 6), mat: tr(0, 2.7, 0) },
        { geo: new THREE.BoxGeometry(1.3, 0.09, 0.09), mat: tr(0.65, 5.32, 0) }
      ]);
      var lampHeadGeo = new THREE.BoxGeometry(0.52, 0.14, 0.24);
      lampHeadGeo.translate(1.18, 5.2, 0);
      lampMat = new THREE.MeshStandardMaterial({ color: 0xffe9c4, emissive: 0xffd9a0, emissiveIntensity: 0.05, roughness: 0.4 });
      var lampPoleMat = new THREE.MeshStandardMaterial({ color: 0x33373d, roughness: 0.5, metalness: 0.55 });
      var lamps = [];
      for (i = 12; i < N - 12; i += Math.max(6, Math.round(17 / ds))) {
        (function (idx) {
          var side = lamps.length % 2 ? 1 : -1;
          var lx = px[idx] + sx[idx] * (hw + 1.5) * side;
          var lz = pz[idx] + sz[idx] * (hw + 1.5) * side;
          lamps.push({ x: lx, y: heightAt(lx, lz), z: lz, s: 1, ry: Math.atan2(side * sz[idx], -side * sx[idx]) });
          collidersPush(lx, lz, 0.22);
        })(i);
      }
      instFrom(lamps, lampPoleGeo, lampPoleMat, true, 0);
      instFrom(lamps, lampHeadGeo, lampMat, false, 0);
    }
    var bollardGap = th.bollardSpacing || 11;
    var bollards = [];
    for (i = 8; i < N - 8; i += Math.max(3, Math.round(bollardGap / ds))) {
      [-1, 1].forEach(function (side) {
        var bx = px[i] + sx[i] * (hw + 0.75) * side;
        var bz = pz[i] + sz[i] * (hw + 0.75) * side;
        bollards.push({ x: bx, y: heightAt(bx, bz) - 0.04, z: bz, s: 1, ry: Math.random() * Math.PI });
      });
    }
    if (bollards.length) {
      var bolGeo = new THREE.CylinderGeometry(0.09, 0.12, 0.95, 6);
      bolGeo.translate(0, 0.44, 0);
      instFrom(bollards, bolGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, map: bollardTexture(), roughness: 0.5, metalness: 0.2 }), true, 0);
    }

    /* ---- distant mountains: merged multi-peak massifs ---- */
    function mountainGeo(seedOff) {
      var hash = function (k) {
        var s = Math.sin(seedOff * 12.9898 + k * 78.233);
        return s - Math.floor(s);
      };
      var peaks = 3 + Math.floor(hash(1) * 3);
      var items = [], pk, vi, pos, x, y, z, ang, rr, t, n;
      for (pk = 0; pk < peaks; pk++) {
        var ph = 0.62 + hash(pk * 3 + 2) * 0.38;
        var pr = 0.40 + hash(pk * 5 + 7) * 0.32;
        var pa = hash(pk * 7 + 11) * Math.PI * 2;
        var pd = hash(pk * 11 + 3) * 0.62;
        var g = new THREE.ConeGeometry(1, 1, 12, 6);
        pos = g.attributes.position;
        for (vi = 0; vi < pos.count; vi++) {
          x = pos.getX(vi); y = pos.getY(vi); z = pos.getZ(vi);
          ang = Math.atan2(z, x);
          rr = Math.sqrt(x * x + z * z);
          t = y + 0.5;
          if (rr > 1e-4 && t < 0.999) {
            n = Math.sin(ang * 2 + seedOff) * 0.40 +
                Math.sin(ang * 3 - seedOff * 1.7) * 0.28 +
                Math.sin(ang * 5 + seedOff * 0.6) * 0.18 +
                (hash(vi * 0.37 + pk * 5) - 0.5) * 0.16;
            var disp = 1 + n * 0.24 * (1 - t * 0.55);
            pos.setX(vi, x * disp);
            pos.setZ(vi, z * disp);
          }
        }
        items.push({
          geo: g,
          mat: new THREE.Matrix4().makeTranslation(Math.cos(pa) * pd, ph * 0.5 - 0.5, Math.sin(pa) * pd)
            .multiply(new THREE.Matrix4().makeScale(pr, ph, pr))
        });
      }
      var mg = mergeGeos(items);
      pos = mg.attributes.position;
      var colors = new Float32Array(pos.count * 3);
      var rockC = new THREE.Color(), snowC = new THREE.Color(0xdfe8f2);
      var snowLine = 0.36 + 0.16 * hash(21);
      for (vi = 0; vi < pos.count; vi++) {
        x = pos.getX(vi); y = pos.getY(vi); z = pos.getZ(vi);
        ang = Math.atan2(z, x);
        t = clamp(y + 0.5, 0, 1);
        var facet = 0.11 * Math.sin(ang * 4 + seedOff * 2.1) +
                    0.08 * Math.sin(x * 3.1 + z * 2.7 + seedOff * 1.3);
        var sf = clamp((t - snowLine + facet) / 0.16, 0, 1);
        var shade = 0.70 + 0.30 * t;
        rockC.setHex(th.terrain.mountain).multiplyScalar(shade).lerp(snowC, sf);
        colors[vi * 3] = rockC.r;
        colors[vi * 3 + 1] = rockC.g;
        colors[vi * 3 + 2] = rockC.b;
      }
      mg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      mg.computeVertexNormals();
      return mg;
    }
    var mtnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true });
    var mtnGeos = [mountainGeo(0.7), mountainGeo(2.9), mountainGeo(5.3)];
    for (i = 0; !th.buildings && i < 30; i++) {
      var ma = (i / 30) * Math.PI * 2 + (Math.random() - 0.5) * 0.12;
      var mr = 520 + (i % 3) * 85 + Math.random() * 60;
      var mh = 90 + Math.random() * 120;
      var mbr = mh * (0.75 + Math.random() * 0.5);
      var mtn = new THREE.Mesh(mtnGeos[i % 3], mtnMat);
      mtn.scale.set(mbr, mh, mbr);
      mtn.position.set(Math.cos(ma) * mr, mh / 2 - 10, Math.sin(ma) * mr);
      group.add(mtn);
    }

    /* ---- sky, sun, clouds, fog, lights ---- */
    var sunDir = new THREE.Vector3(th.sunDir[0], th.sunDir[1], th.sunDir[2]).normalize();
    var skyMat = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(th.skyTop) },
        horizonColor: { value: new THREE.Color(th.skyHorizon) },
        sunColor: { value: new THREE.Color(th.skySun) },
        sunDir: { value: sunDir },
        splitColor: { value: new THREE.Color(th.skyHorizon).lerp(new THREE.Color(th.skySun), 0.5) }
      },
      vertexShader:
        'varying vec3 vDir;\nvoid main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:
        'uniform vec3 topColor;uniform vec3 horizonColor;uniform vec3 sunColor;uniform vec3 splitColor;uniform vec3 sunDir;\nvarying vec3 vDir;\n' +
        'void main(){vec3 d=normalize(vDir);float h=d.y;' +
        'vec3 col=mix(horizonColor,topColor,pow(max(h,0.0)+1e-4,0.55));' +
        'vec3 dh=normalize(vec3(d.x,0.0,d.z)+1e-5);vec3 sh=normalize(vec3(sunDir.x,0.0,sunDir.z)+1e-5);' +
        'float az=max(dot(dh,sh),0.0);float band=1.0-smoothstep(0.0,0.55,abs(d.y));' +
        'col=mix(col,mix(horizonColor,splitColor,az*az),band*0.7);' +
        'col=mix(col,horizonColor*0.82,1.0-smoothstep(-0.3,0.0,d.y));' +
        'float s=max(dot(d,normalize(sunDir)),0.0)+1e-6;' +
        'col+=sunColor*(pow(s,300.0)*1.5+pow(s,9.0)*0.12+pow(s,5.0)*band*0.10);' +
        'gl_FragColor=vec4(col,1.0);}',
      side: THREE.BackSide, depthWrite: false, fog: false
    });
    var sky = new THREE.Mesh(new THREE.SphereGeometry(1400, 32, 20), skyMat);
    sky.renderOrder = -1000;
    group.add(sky);

    var sunSpr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: sunTexture(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true
    }));
    sunSpr.position.copy(sunDir).multiplyScalar(1200);
    sunSpr.scale.set(170, 170, 1);
    sunSpr.material.color.set(th.skySun);
    group.add(sunSpr);

    var cloudSprs = [];
    if (th.clouds) {
      var cloudTex = cloudTexture();
      var cloudTint = new THREE.Color(th.skyTop).lerp(new THREE.Color(th.skySun), 0.4);
      for (i = 0; i < 12; i++) {
        var cm = new THREE.SpriteMaterial({ map: cloudTex, color: cloudTint, transparent: true, opacity: 0.5, depthWrite: false, fog: false });
        var cs = new THREE.Sprite(cm);
        var ca = Math.random() * Math.PI * 2, cr = 300 + Math.random() * 420;
        cs.position.set(Math.cos(ca) * cr, 280 + Math.random() * 140, Math.sin(ca) * cr);
        var cw = 130 + Math.random() * 150;
        cs.scale.set(cw, cw * 0.45, 1);
        group.add(cs);
        cloudSprs.push(cs);
      }
    }

    /* ---- stars + moon (night sky) ---- */
    var stars = null, moonSpr = null;
    var starOp = th.starOpacity || 0;
    if (starOp > 0) {
      var stN = 850;
      var stPos = new Float32Array(stN * 3);
      for (i = 0; i < stN; i++) {
        var angS = Math.random() * Math.PI * 2;
        var elevS = 0.05 + Math.random() * 0.95;
        var radS = Math.sqrt(Math.max(0, 1 - elevS * elevS));
        stPos[i * 3] = Math.cos(angS) * radS * 900;
        stPos[i * 3 + 1] = elevS * 900;
        stPos[i * 3 + 2] = Math.sin(angS) * radS * 900;
      }
      var stGeo = new THREE.BufferGeometry();
      stGeo.setAttribute('position', new THREE.BufferAttribute(stPos, 3));
      stars = new THREE.Points(stGeo, new THREE.PointsMaterial({
        color: 0xf4f6ff, size: 2.2, transparent: true, opacity: starOp,
        depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
        sizeAttenuation: false, map: starTexture()
      }));
      stars.renderOrder = -999;
      stars.frustumCulled = false;
      group.add(stars);
      var moonOp = th.moonOpacity != null ? th.moonOpacity : starOp;
      if (moonOp > 0) {
        moonSpr = new THREE.Sprite(new THREE.SpriteMaterial({
          map: moonTexture(), transparent: true, opacity: moonOp,
          depthWrite: false, fog: false, blending: THREE.AdditiveBlending
        }));
        moonSpr.position.copy(sunDir).multiplyScalar(1150);
        moonSpr.scale.set(105, 105, 1);
        moonSpr.renderOrder = -998;
        group.add(moonSpr);
        var moonHalo = new THREE.Sprite(new THREE.SpriteMaterial({
          map: haloTexture(), transparent: true, opacity: moonOp * 0.9,
          depthWrite: false, fog: false, blending: THREE.AdditiveBlending
        }));
        moonHalo.position.copy(moonSpr.position);
        moonHalo.scale.set(320, 320, 1);
        moonHalo.renderOrder = -999;
        group.add(moonHalo);
        if (starOp > 0.5) sunSpr.visible = false;
      }
    }

    scene.fog = new THREE.Fog(th.fogColor, th.fogNear, th.fogFar);
    scene.background = new THREE.Color(th.fogColor);

    var sun = new THREE.DirectionalLight(th.sunColor, th.sunIntensity);
    sun.castShadow = true;
    sun.position.copy(sunDir).multiplyScalar(200);
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -80; sun.shadow.camera.right = 80;
    sun.shadow.camera.top = 80; sun.shadow.camera.bottom = -80;
    sun.shadow.camera.near = 30; sun.shadow.camera.far = 420;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    var fillDir = new THREE.Vector3(-sunDir.x, Math.max(sunDir.y * 0.8, 0.35), -sunDir.z).normalize();
    var fill = new THREE.DirectionalLight(
      new THREE.Color(th.hemiSky).lerp(new THREE.Color(0xffffff), 0.3), th.hemiIntensity * 0.3
    );
    fill.position.copy(fillDir).multiplyScalar(260);
    fill.castShadow = true;
    fill.shadow.mapSize.set(1024, 1024);
    fill.shadow.camera.left = -240; fill.shadow.camera.right = 240;
    fill.shadow.camera.top = 240; fill.shadow.camera.bottom = -240;
    fill.shadow.camera.near = 30; fill.shadow.camera.far = 600;
    fill.shadow.bias = -0.0012;
    fill.shadow.normalBias = 0.05;
    scene.add(sun);
    scene.add(sun.target);
    scene.add(fill);
    scene.add(fill.target);
    var hemi = new THREE.HemisphereLight(th.hemiSky, th.hemiGround, th.hemiIntensity);
    scene.add(hemi);
    /* flat ambient floor: guarantees a visible base level on every surface
       regardless of normals, shadow maps or light direction (night fix) */
    var amb = new THREE.AmbientLight(
      th.ambColor != null ? th.ambColor : 0x000000, th.ambIntensity || 0
    );
    scene.add(amb);

    scene.add(group);

    /* ---- collider grid ---- */
    var ccell = 18, cgrid = new Map();
    colliders.forEach(function (c, ci) {
      var key = Math.floor(c.x / ccell) + ',' + Math.floor(c.z / ccell);
      if (!cgrid.has(key)) cgrid.set(key, []);
      cgrid.get(key).push(ci);
    });
    function queryColliders(x, z, r) {
      var out = [];
      var span = Math.ceil((r + 2) / ccell);
      var cx3 = Math.floor(x / ccell), cz3 = Math.floor(z / ccell);
      for (var dx = -span; dx <= span; dx++) for (var dz = -span; dz <= span; dz++) {
        var arr = cgrid.get((cx3 + dx) + ',' + (cz3 + dz));
        if (arr) for (var m = 0; m < arr.length; m++) out.push(colliders[arr[m]]);
      }
      return out;
    }

    /* ---- minimap ---- */
    var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (i = 0; i < N; i++) {
      if (px[i] < minX) minX = px[i]; if (px[i] > maxX) maxX = px[i];
      if (pz[i] < minZ) minZ = pz[i]; if (pz[i] > maxZ) maxZ = pz[i];
    }
    var span2 = Math.max(maxX - minX, maxZ - minZ);
    var mcx = (minX + maxX) / 2, mcz = (minZ + maxZ) / 2;
    var miniPts = [];
    for (i = 0; i < N; i += 3) {
      miniPts.push([0.5 + (px[i] - mcx) / span2 * 0.92, 0.5 + (pz[i] - mcz) / span2 * 0.92]);
    }

    return {
      cfg: cfg, theme: th, group: group,
      N: N, ds: ds, length: length, hw: hw,
      px: px, pz: pz, py: py, tx: tx, tz: tz, sx: sx, sz: sz,
      curv: curv, maxSpeed: maxSpeed,
      heightAt: heightAt, roadElevAt: roadElev, queryNearest: queryNearest,
      queryColliders: queryColliders, colliders: colliders,
      fill: fill, fillDir: fillDir,
    sun: sun, hemi: hemi, amb: amb, sunDir: sunDir,
      skyMat: skyMat, sunSprite: sunSpr, clouds: cloudSprs,
      waterNormal: waterNormal,
      roadMat: roadMat, stripes: stripeMeshes,
      buildingMat: buildingMat, lampMat: lampMat, bollardCount: bollards.length,
      stars: stars, moon: moonSpr,
      minimap: miniPts,
      headingAt: function (i) { return Math.atan2(tx[i], tz[i]); }
    };
  }

  global.TRACKS = TRACKS;
  global.buildTrack = buildTrack;
  global.TOD = TOD;
  global.applyTimeOfDay = applyTimeOfDay;
})(window);