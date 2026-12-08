/* ============================================================
   textures.js — TEX: procedural, tileable canvas textures.
   Value-noise fBm fields are rendered once per surface into
   albedo / normal / roughness maps and cached; every texture
   is flagged __shared so scene disposal never destroys them.
   ============================================================ */
(function (global) {
  'use strict';

  var S = 256;
  var cache = {};

  function rng(seed) {
    var a = (seed * 2654435761) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function grid(cells, seed) {
    var r = rng(seed), g = new Float32Array(cells * cells);
    for (var i = 0; i < g.length; i++) g[i] = r();
    return { g: g, c: cells };
  }

  function sample(f, x, y) {
    var c = f.c, g = f.g;
    var xi = Math.floor(x), yi = Math.floor(y);
    var fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    var x0 = ((xi % c) + c) % c, y0 = ((yi % c) + c) % c;
    var x1 = (x0 + 1) % c, y1 = (y0 + 1) % c;
    var t0 = g[y0 * c + x0] + (g[y0 * c + x1] - g[y0 * c + x0]) * fx;
    var t1 = g[y1 * c + x0] + (g[y1 * c + x1] - g[y1 * c + x0]) * fx;
    return t0 + (t1 - t0) * fy;
  }

  /* fbm with seamless wrapping: octave frequencies are exact
     multiples of the grid, so coordinates wrap at the borders */
  function fbm(f, u, v, oct) {
    var x = u * f.c, y = v * f.c, sum = 0, amp = 1, tot = 0;
    for (var o = 0; o < oct; o++) {
      sum += sample(f, x, y) * amp;
      tot += amp;
      x *= 2; y *= 2;
      amp *= 0.5;
    }
    return sum / tot;
  }

  /* p: {
       seed, cellsA (broad), cellsB (medium), cellsC (fine),
       lum: [lo, hi],     luminance range driven by the height field
       tint: [r, g, b],   base hue (0..255)
       hueJit,            hue modulation by the broad field
       streak,            >1 stretches the medium field (wind rows)
       speckle,           0..1 pebble / grain dots
       crack,             0..1 dark ridged cracks
       rough: [base, var],roughness base and field-driven variation
       polish,            0..1 low-roughness shiny patches
       normal             bump strength
     } */
  function makeSet(p) {
    var S = p.size || 256;
    var fA = grid(p.cellsA, p.seed);
    var fB = grid(p.cellsB, p.seed + 7919);
    var fC = grid(p.cellsC, p.seed + 104729);
    var fD = grid(p.cellsB, p.seed + 15485863);
    var x, y, i, j, u, v;

    var H = new Float32Array(S * S);
    for (y = 0; y < S; y++) {
      for (x = 0; x < S; x++) {
        u = x / S; v = y / S;
        H[y * S + x] = 0.60 * fbm(fA, u, v, 4) + 0.40 * fbm(fB, u * p.streak, v, 3);
        if (p.detail) H[y * S + x] += p.detail * (fbm(fC, u, v, 2) - 0.5);
        if (p.clump) H[y * S + x] += p.clump * Math.max(0, fbm(fC, u * 2, v * 2, 2) - 0.42) * 2.4;
      }
    }

    var alb = new Uint8ClampedArray(S * S * 4);
    var rgh = new Uint8ClampedArray(S * S * 4);
    var tR = p.tint[0] / 255, tG = p.tint[1] / 255, tB = p.tint[2] / 255;
    var lumLo = p.lum[0], lumSpan = p.lum[1] - p.lum[0];

    for (y = 0; y < S; y++) {
      for (x = 0; x < S; x++) {
        i = y * S + x;
        u = x / S; v = y / S;
        var h = H[i];
        var lum = lumLo + lumSpan * h;
        var hj = (h - 0.5) * p.hueJit;

        if (p.speckle > 0) {
          var sp = sample(fC, u * fC.c, v * fC.c);
          if (sp > 1 - 0.14 * p.speckle) lum *= 1.16;
          else if (sp < 0.12 * p.speckle) lum *= 0.82;
        }
        if (p.crack > 0) {
          var rd = 1 - Math.abs(2 * fbm(fD, u, v, 3) - 1);
          if (rd > 1 - 0.05 * p.crack) lum *= 0.6;
        }

        j = i * 4;
        alb[j] = lum * tR * (1 + hj) * 255;
        alb[j + 1] = lum * tG * (1 - hj * 0.6) * 255;
        alb[j + 2] = lum * tB * (1 - hj * 0.2) * 255;
        alb[j + 3] = 255;

        var ro = p.rough[0] + (h - 0.5) * p.rough[1];
        if (p.polish > 0) {
          var pm = fbm(fB, u, v, 2);
          if (pm > 0.72) ro -= p.polish * (pm - 0.72) * 1.6;
        }
        if (ro < 0.12) ro = 0.12;
        rgh[j] = rgh[j + 1] = rgh[j + 2] = ro * 255;
        rgh[j + 3] = 255;
      }
    }

    var nrm = new Uint8ClampedArray(S * S * 4);
    var ns = p.normal;
    for (y = 0; y < S; y++) {
      var yu = ((y - 1 + S) % S) * S, yd = ((y + 1) % S) * S, yr = y * S;
      for (x = 0; x < S; x++) {
        var nx = (H[yr + ((x - 1 + S) % S)] - H[yr + ((x + 1) % S)]) * ns;
        var ny = (H[yu + x] - H[yd + x]) * ns;
        var inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        i = yr + x; j = i * 4;
        nrm[j] = (nx * inv * 0.5 + 0.5) * 255;
        nrm[j + 1] = (ny * inv * 0.5 + 0.5) * 255;
        nrm[j + 2] = (inv * 0.5 + 0.5) * 255;
        nrm[j + 3] = 255;
      }
    }

    function toTex(data, srgb) {
      var cv = document.createElement('canvas');
      cv.width = S; cv.height = S;
      var ctx = cv.getContext('2d');
      var img = ctx.createImageData(S, S);
      img.data.set(data);
      ctx.putImageData(img, 0, 0);
      var t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.encoding = THREE.sRGBEncoding;
      t.__shared = true;
      return t;
    }
    return {
      map: toTex(alb, true),
      normalMap: toTex(nrm, false),
      roughnessMap: toTex(rgh, false)
    };
  }

  function grassTexture() {
    var cv = document.createElement('canvas');
    cv.width = 128; cv.height = 128;
    var g = cv.getContext('2d');
    var rnd = rng(777);
    g.lineCap = 'round';
    for (var b = 0; b < 30; b++) {
      var bx = 6 + rnd() * 116;
      var bh = 40 + rnd() * 76;
      var bend = (rnd() - 0.5) * 34;
      var shade = 95 + rnd() * 75;
      g.strokeStyle = 'rgb(' + Math.round(shade * 0.55) + ',' +
        Math.round(shade) + ',' + Math.round(shade * 0.38) + ')';
      g.lineWidth = 2 + rnd() * 3;
      g.beginPath();
      g.moveTo(bx, 126);
      g.quadraticCurveTo(bx + bend * 0.35, 126 - bh * 0.6, bx + bend, 126 - bh);
      g.stroke();
    }
    var t = new THREE.CanvasTexture(cv);
    t.anisotropy = 4;
    t.encoding = THREE.sRGBEncoding;
    t.__shared = true;
    return t;
  }

  function orangePeelTexture() {
    var cv = document.createElement('canvas');
    cv.width = 128; cv.height = 128;
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(128, 128);
    var f = grid(24, 909);
    var hf = new Float32Array(128 * 128);
    var x, y, i;
    for (y = 0; y < 128; y++) for (x = 0; x < 128; x++) {
      hf[y * 128 + x] = fbm(f, x / 128, y / 128, 3);
    }
    var K = 3.0;
    for (y = 0; y < 128; y++) for (x = 0; x < 128; x++) {
      var xl = hf[y * 128 + ((x + 127) % 128)];
      var xr = hf[y * 128 + ((x + 1) % 128)];
      var yu = hf[((y + 127) % 128) * 128 + x];
      var yd = hf[((y + 1) % 128) * 128 + x];
      var nx = (xl - xr) * K, ny = (yu - yd) * K, nz = 1;
      var inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      i = (y * 128 + x) * 4;
      img.data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    var t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.__shared = true;
    return t;
  }

  function impostorTexture(kind) {
    var cv = document.createElement('canvas');
    cv.width = 128; cv.height = 192;
    var g = cv.getContext('2d');
    var rnd = rng(977 + kind.charCodeAt(0) * 131 + kind.length * 7919);
    var fD = grid(40, 5507);
    function dapple(x0, y0, x1, y1, n, cols) {
      for (var i = 0; i < n; i++) {
        var px = x0 + rnd() * (x1 - x0), py = y0 + rnd() * (y1 - y0);
        var nn = sample(fD, px * 0.32, py * 0.32);
        g.fillStyle = cols[nn > 0.60 ? 2 : nn < 0.40 ? 0 : 1];
        g.globalAlpha = 0.35 + rnd() * 0.55;
        g.beginPath();
        g.arc(px, py, 1.5 + rnd() * 3.5, 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
    }
    if (kind === 'pine' || kind === 'snowpine') {
      g.fillStyle = '#4a382a';
      g.fillRect(59, 146, 10, 46);
      var tiers = [[180, 54, 44], [144, 46, 42], [110, 38, 40], [78, 29, 36], [50, 20, 32], [24, 10, 26]];
      g.fillStyle = '#2e4d31';
      tiers.forEach(function (t) {
        g.beginPath();
        g.moveTo(64, t[2] - 36);
        g.lineTo(64 + t[1], t[0]);
        g.lineTo(64 - t[1], t[0]);
        g.closePath();
        g.fill();
      });
      dapple(12, 8, 116, 186, 260, ['#22391f', '#2e4d31', '#3f5f3d']);
      if (kind === 'snowpine') dapple(16, 6, 112, 116, 180, ['#dfe9f0', '#eef4f8', '#ffffff']);
    } else if (kind === 'birch') {
      g.fillStyle = '#d9d2c2';
      g.fillRect(60, 84, 8, 108);
      g.fillStyle = '#3a3a3a';
      for (var di = 0; di < 7; di++) g.fillRect(60, 90 + di * 14 + rnd() * 5, 8, 2.5);
      g.fillStyle = '#8fa05a';
      [[64, 50, 34], [40, 64, 26], [90, 62, 27], [52, 32, 22], [80, 34, 21], [64, 76, 24]].forEach(function (b) {
        g.beginPath(); g.arc(b[0], b[1], b[2], 0, Math.PI * 2); g.fill();
      });
      dapple(10, 6, 118, 102, 240, ['#7a8c4a', '#8fa05a', '#a6b771']);
    } else if (kind === 'olive') {
      g.fillStyle = '#6b4f35';
      g.fillRect(57, 114, 14, 78);
      g.strokeStyle = '#6b4f35';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(64, 128); g.lineTo(44, 102);
      g.moveTo(64, 124); g.lineTo(86, 98);
      g.stroke();
      g.fillStyle = '#87986b';
      [[64, 82, 32], [40, 94, 24], [90, 92, 25], [52, 64, 21], [80, 66, 20]].forEach(function (b) {
        g.beginPath(); g.arc(b[0], b[1], b[2], 0, Math.PI * 2); g.fill();
      });
      dapple(12, 42, 116, 124, 220, ['#75855c', '#87986b', '#9fb083']);
    } else if (kind === 'cactus') {
      g.strokeStyle = '#51793c';
      g.lineWidth = 13;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(56, 116); g.lineTo(34, 116); g.lineTo(34, 70);
      g.moveTo(72, 94); g.lineTo(94, 94); g.lineTo(94, 56);
      g.stroke();
      g.fillStyle = '#51793c';
      g.fillRect(54, 36, 20, 156);
      g.beginPath(); g.arc(64, 36, 10, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#3f5f2e';
      g.lineWidth = 2;
      [58.5, 64, 69.5].forEach(function (rx) {
        g.beginPath(); g.moveTo(rx, 42); g.lineTo(rx, 188); g.stroke();
      });
      dapple(28, 40, 100, 190, 100, ['#456a33', '#51793c', '#639049']);
    } else {
      g.fillStyle = '#4c6a3c';
      [[44, 148, 30], [84, 150, 28], [64, 136, 32], [98, 164, 20], [30, 162, 20]].forEach(function (b) {
        g.beginPath(); g.arc(b[0], b[1], b[2], 0, Math.PI * 2); g.fill();
      });
      dapple(10, 104, 118, 186, 160, ['#3e5730', '#4c6a3c', '#5d7f49']);
    }
    var t = new THREE.CanvasTexture(cv);
    t.__shared = true;
    return t;
  }

  var SETS = {
    water: {
      seed: 5501, cellsA: 12, cellsB: 48, cellsC: 12,
      lum: [0.9, 1.0], tint: [64, 118, 138], hueJit: 0.08,
      streak: 2, speckle: 0, crack: 0,
      rough: [0.14, 0.08], polish: 0, normal: 7
    },
    gravel: {
      seed: 1101, cellsA: 6, cellsB: 24, cellsC: 64,
      lum: [0.76, 1.0], tint: [235, 222, 205], hueJit: 0.10,
      streak: 1, speckle: 1, crack: 0,
      rough: [0.95, 0.08], polish: 0, normal: 30
    },
    snow: {
      seed: 2202, cellsA: 5, cellsB: 18, cellsC: 14,
      lum: [0.86, 1.0], tint: [240, 244, 252], hueJit: 0.04,
      streak: 3, speckle: 0.25, crack: 0,
      rough: [0.55, 0.30], polish: 0.55, normal: 12
    },
    asphalt: {
      seed: 3303, size: 512, cellsA: 10, cellsB: 44, cellsC: 150,
      lum: [0.62, 1.0], tint: [190, 192, 200], hueJit: 0.05,
      streak: 1, speckle: 0.85, crack: 1,
      rough: [0.70, 0.34], polish: 0.55, normal: 26
    },
    terrain: {
      seed: 4404, cellsA: 6, cellsB: 28, cellsC: 72,
      detail: 0.20, clump: 0.16,
      hueJit: 0.12, streak: 1, speckle: 0.35, crack: 0,
      lum: [0.80, 1.0], tint: [238, 234, 224],
      rough: [0.92, 0.10], polish: 0, normal: 26
    }
  };

  global.TEX = {
    road: function (surface) {
      var surf = SETS[surface] ? surface : 'gravel';
      var k = 'road_' + surf;
      return cache[k] || (cache[k] = makeSet(SETS[surf]));
    },
    terrain: function () {
      return cache.terrain || (cache.terrain = makeSet(SETS.terrain));
    },
    water: function () {
      return cache.water || (cache.water = makeSet(SETS.water));
    },
    grass: function () {
      return cache.grass || (cache.grass = grassTexture());
    },
    orangePeel: function () {
      return cache.peel || (cache.peel = orangePeelTexture());
    },
    impostor: function (kind) {
      var k = 'imp_' + kind;
      return cache[k] || (cache[k] = impostorTexture(kind));
    }
  };
})(window);