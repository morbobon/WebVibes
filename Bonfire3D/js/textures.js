/* Bonfire3D — procedural canvas textures.
   Every texture is drawn at runtime; the project ships zero image assets.
   All canvases are generated once and cached; THREE.CanvasTexture wraps them. */
(function () {
  'use strict';

  var cache = {};

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h || w;
    return c;
  }

  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }

  function strokePath(g, pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke();
  }

  function toTex(canvas, repeat) {
    var t = new THREE.CanvasTexture(canvas);
    if (repeat) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
    }
    t.anisotropy = 4;
    return t;
  }

  function cached(key, fn) {
    if (!cache[key]) cache[key] = fn();
    return cache[key];
  }

  /* ------------------------------------------------- noise toolkit (2D)
     Integer-lattice value noise, fBm and Worley/cellular noise. The wrapped
     variants tile seamlessly over an integer period so ground textures can
     repeat without seams. */

  function ihash(x, y) {
    var n = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  }

  function smooth01(t) {
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    return t * t * (3 - 2 * t);
  }

  function n2w(x, y, px, py) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var x0 = ((xi % px) + px) % px, x1 = (((xi + 1) % px) + px) % px;
    var y0 = ((yi % py) + py) % py, y1 = (((yi + 1) % py) + py) % py;
    var a = ihash(x0, y0), b = ihash(x1, y0);
    var c = ihash(x0, y1), d = ihash(x1, y1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  function fbm2w(x, y, oct, px, py) {
    var s = 0, amp = 0.5, f = 1, norm = 0;
    for (var i = 0; i < oct; i++) {
      s += amp * n2w(x * f, y * f, px * f, py * f);
      norm += amp;
      amp *= 0.55;
      f *= 2;
    }
    return s / norm;
  }

  /* Worley/cellular noise over a torus of P×P cells; returns [f1, f2-f1]
     (distance to nearest point, distance to the cell border). */
  var _wo = [0, 0];
  function worleyT(x, y, P) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var f1 = 8, f2 = 8;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var cx = xi + dx, cy = yi + dy;
        var wx = ((cx % P) + P) % P, wy = ((cy % P) + P) % P;
        var ox = ihash(wx, wy), oy = ihash(wy + 131, wx + 271);
        var ddx = cx + ox - x, ddy = cy + oy - y;
        var d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
      }
    }
    _wo[0] = f1;
    _wo[1] = f2 - f1;
    return _wo;
  }

  /* Worley with independent wrap periods per axis: anisotropic cells
     (vertically stretched bark fissures) that still tile over the uv square. */
  function worleyXY(x, y, Px, Py) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var f1 = 8, f2 = 8;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var cx = xi + dx, cy = yi + dy;
        var wx = ((cx % Px) + Px) % Px, wy = ((cy % Py) + Py) % Py;
        var ox = ihash(wx, wy), oy = ihash(wy + 131, wx + 271);
        var ddx = cx + ox - x, ddy = cy + oy - y;
        var d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
      }
    }
    _wo[0] = f1;
    _wo[1] = f2 - f1;
    return _wo;
  }

  /* Sobel a float heightfield into a tangent-space normal map texture. */
  var barkH = null, rockH = null;
  function heightToNormal(h, S, str) {
    var c = makeCanvas(S), ctx = c.getContext('2d');
    var img = ctx.createImageData(S, S), d = img.data;
    function H(x, y) {
      return h[(((y % S) + S) % S) * S + (((x % S) + S) % S)];
    }
    for (var y = 0; y < S; y++) {
      for (var x = 0; x < S; x++) {
        var dx = (H(x + 1, y) - H(x - 1, y)) * str;
        var dy = (H(x, y + 1) - H(x, y - 1)) * str;
        var len = Math.sqrt(dx * dx + dy * dy + 1);
        var i = (y * S + x) * 4;
        d[i] = ((-dx / len) * 0.5 + 0.5) * 255;
        d[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
        d[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return toTex(c, true);
  }

  /* Soft radial blob, white with alpha falloff — used with additive blending
     and tinted per material/sprite. */
  function radialBlob(size, stops) {
    var c = makeCanvas(size), ctx = c.getContext('2d');
    var g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (var i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return c;
  }

  var TEX = {

    /* Tree bark, following the classic procedural recipe: cylindrical uv with
       domain-warped fbm bending the grain, vertically stretched worley fissures
       (F2-F1 edge distance) as primary ridges, plate + micro-flake noise
       breaking them into smaller flakes, crevice-to-plate colour blend and a
       hint of lichen. Tileable in both axes. */
    bark: function () {
      return cached('bark', function () {
        var S = 512, c = makeCanvas(S), ctx = c.getContext('2d');
        var img = ctx.createImageData(S, S), d = img.data;
        barkH = new Float32Array(S * S);
        for (var y = 0; y < S; y++) {
          for (var x = 0; x < S; x++) {
            var u = x / S, v = y / S;
            /* domain warp: bend the vertical grain organically */
            var wx = fbm2w(u * 2, v * 2, 3, 2, 2);
            var wy = fbm2w(u * 2 + 5.2, v * 2 + 1.3, 3, 2, 2);
            var wu = u + (wx - 0.5) * 0.22, wv = v + (wy - 0.5) * 0.07;
            /* primary fissures: cells stretched vertically along the trunk */
            var w = worleyXY(wu * 6, wv * 2, 6, 2);
            var t = (w[1] - 0.02) / 0.33;
            t = t < 0 ? 0 : (t > 1 ? 1 : t);
            var ridges = t * t * (3 - 2 * t);
            /* secondary horizontal cracks and flakes break up the ridges */
            var plate = fbm2w(u * 6, v * 3, 4, 6, 3);
            var micro = fbm2w(u * 24, v * 8, 3, 24, 8);
            var h = ridges * (0.65 + 0.25 * plate + 0.10 * micro);
            barkH[y * S + x] = h;
            /* damp inner bark in the crevices, weathered plates on the ridges */
            var ct = (h - 0.1) / 0.6;
            ct = ct < 0 ? 0 : (ct > 1 ? 1 : ct);
            ct = ct * ct * (3 - 2 * ct);
            var fl = 0.85 + 0.3 * micro;
            var r = (28 + ct * 53) * fl, g = (20 + ct * 49) * fl, b = (15 + ct * 41) * fl;
            /* sparse lichen on the plate tops */
            var moss = smooth01((plate + (ihash(x + 31, y + 7) - 0.5) * 0.3 - 0.62) / 0.25) * 0.35;
            r += (46 - r) * moss; g += (72 - g) * moss; b += (26 - b) * moss;
            var i = (y * S + x) * 4;
            d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
        return toTex(c, true);
      });
    },

    /* Tangent-space normal map of the bark fissures. */
    barkNormal: function () {
      return cached('barkNormal', function () {
        TEX.bark();
        return heightToNormal(barkH, 512, 2.4);
      });
    },

    /* Boulder surface: fbm weathering mottle with worley pebble domes and
       hairline cracks; dark so tinted stone materials stay night-dark. */
    rock: function () {
      return cached('rock', function () {
        var S = 512, c = makeCanvas(S), ctx = c.getContext('2d');
        var img = ctx.createImageData(S, S), d = img.data;
        rockH = new Float32Array(S * S);
        for (var y = 0; y < S; y++) {
          for (var x = 0; x < S; x++) {
            var u = x / S, v = y / S;
            var m = fbm2w(u * 4, v * 4, 4, 4, 4);
            var g2 = fbm2w(u * 12 + 3.7, v * 12 + 8.1, 3, 12, 12);
            var w = worleyT(u * 7, v * 7, 7);
            var peb = Math.max(0, 1 - w[0] / 0.34);
            var crack = Math.max(0, 1 - w[1] / 0.05);
            crack *= crack;
            rockH[y * S + x] = m * 0.6 + peb * peb * 0.35 - crack * 0.25;
            var t = m * 0.6 + g2 * 0.4;
            var r = 30 + t * 26, g = 28 + t * 24, b = 24 + t * 20;
            var pb = peb * 0.5;
            r += pb * 14; g += pb * 13; b += pb * 11;
            r *= 1 - 0.28 * crack; g *= 1 - 0.28 * crack; b *= 1 - 0.26 * crack;
            var i = (y * S + x) * 4;
            d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
        return toTex(c, true);
      });
    },

    /* Normal map of the boulder weathering. */
    rockNormal: function () {
      return cached('rockNormal', function () {
        TEX.rock();
        return heightToNormal(rockH, 512, 2.2);
      });
    },

    /* Log end-cap: growth rings + radial cracks. */
    barkEnd: function () {
      return cached('barkEnd', function () {
        var c = makeCanvas(128), ctx = c.getContext('2d');
        ctx.fillStyle = '#6b4e30';
        ctx.fillRect(0, 0, 128, 128);
        var cx = 64 + rnd(-6, 6), cy = 64 + rnd(-6, 6);
        for (var r = 6; r < 62; r += rnd(3.5, 7)) {
          ctx.strokeStyle = Math.random() < 0.5 ? '#54391f' : '#7d5c39';
          ctx.lineWidth = rnd(1, 2.6);
          ctx.beginPath();
          ctx.ellipse(cx, cy, r, r * rnd(0.92, 1.0), rnd(0, 3.14), 0, 6.283);
          ctx.stroke();
        }
        ctx.strokeStyle = '#3a2614';
        for (var i = 0; i < 4; i++) {
          ctx.lineWidth = rnd(1, 2);
          var a = rnd(0, 6.283);
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * 8, cy + Math.sin(a) * 8);
          ctx.lineTo(cx + Math.cos(a) * 62, cy + Math.sin(a) * 62);
          ctx.stroke();
        }
        ctx.fillStyle = '#2e1d0e';
        ctx.beginPath();
        ctx.arc(cx, cy, 5, 0, 6.283);
        ctx.fill();
        return toTex(c);
      });
    },

    /* Night ground: dark humus soil mottled by fBm, cracked and pebbled by
       Worley cells, with grit speckle and leaf-litter flecks. Tileable. */
    ground: function () {
      return cached('ground', function () {
        var S = 512, c = makeCanvas(S), ctx = c.getContext('2d');
        var img = ctx.createImageData(S, S), d = img.data;
        for (var y = 0; y < S; y++) {
          for (var x = 0; x < S; x++) {
            var u = x / S, v = y / S;
            /* layered soil tones: big fbm blotches + medium grain */
            var m = fbm2w(u * 5, v * 5, 4, 5, 5);
            var g2 = fbm2w(u * 14 + 3.1, v * 14 + 7.7, 3, 14, 14);
            var t = m * 0.72 + g2 * 0.28;
            var r = 13 + t * 22, g = 10 + t * 15, b = 7 + t * 9;
            /* worley: faint cell borders (cracked earth) + lit pebble centres,
               broken up by the fbm mottling so no regular net shows */
            var w = worleyT(u * 18, v * 18, 18);
            var crack = Math.max(0, 1 - w[1] / 0.035);
            crack *= crack * smooth01((m - 0.35) / 0.3);
            r *= 1 - 0.16 * crack; g *= 1 - 0.16 * crack; b *= 1 - 0.15 * crack;
            var peb = Math.max(0, 1 - w[0] / 0.30);
            var pb = peb * 0.55 + (ihash(x * 3 + 11, y * 3 + 17) - 0.5) * 0.3;
            if (pb > 0) { r += pb * 12; g += pb * 10; b += pb * 7; }
            /* fine grit */
            var sp = ihash(x, y);
            if (sp > 0.994) { r += 48; g += 42; b += 34; }
            else if (sp < 0.02) { r *= 0.6; g *= 0.6; b *= 0.6; }
            var i = (y * S + x) * 4;
            d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
        /* leaf litter + twig flecks (kept away from the tile edges) */
        for (var L = 0; L < 150; L++) {
          ctx.save();
          ctx.translate(rnd(10, S - 10), rnd(10, S - 10));
          ctx.rotate(rnd(0, 3.14));
          ctx.globalAlpha = rnd(0.25, 0.6);
          ctx.fillStyle = pick(['#3a2410', '#2c1a0c', '#4a2c12', '#241608', '#54341a']);
          ctx.beginPath();
          ctx.ellipse(0, 0, rnd(2.5, 6), rnd(1, 2.2), 0, 0, 6.283);
          ctx.fill();
          ctx.restore();
        }
        ctx.globalAlpha = 1;
        return toTex(c, true);
      });
    },

    /* Tangent-space normal map for the ground: the same worley pebbles and
       fbm lumps as bumps, so raking firelight reveals fine surface relief. */
    groundNormal: function () {
      return cached('groundNormal', function () {
        var S = 512;
        var h = new Float32Array(S * S);
        for (var y = 0; y < S; y++) {
          for (var x = 0; x < S; x++) {
            var u = x / S, v = y / S;
            var big = fbm2w(u * 6, v * 6, 4, 6, 6);
            var med = fbm2w(u * 18 + 5.3, v * 18 + 1.9, 3, 18, 18);
            var w = worleyT(u * 18, v * 18, 18);
            var peb = Math.max(0, 1 - w[0] / 0.30);
            var crack = Math.max(0, 1 - w[1] / 0.03);
            h[y * S + x] = big * 0.55 + med * 0.25 + peb * peb * 0.45 -
              crack * 0.18 * smooth01((big - 0.35) / 0.3) +
              ihash(x * 7 + 3, y * 7 + 5) * 0.06;
          }
        }
        var c = makeCanvas(S), ctx = c.getContext('2d');
        var img = ctx.createImageData(S, S), d = img.data;
        var str = 1.5;
        function H(x, y) {
          return h[(((y % S) + S) % S) * S + (((x % S) + S) % S)];
        }
        for (var y2 = 0; y2 < S; y2++) {
          for (var x2 = 0; x2 < S; x2++) {
            var dx = (H(x2 + 1, y2) - H(x2 - 1, y2)) * str;
            var dy = (H(x2, y2 + 1) - H(x2, y2 - 1)) * str;
            var len = Math.sqrt(dx * dx + dy * dy + 1);
            var i = (y2 * S + x2) * 4;
            d[i] = ((-dx / len) * 0.5 + 0.5) * 255;
            d[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
            d[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
            d[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
        return toTex(c, true);
      });
    },

    /* Flame puff: soft noisy blob, 3 variants. Additive sprites. */
    flame: function (variant) {
      variant = variant || 0;
      return cached('flame' + variant, function () {
        var size = 128, c = makeCanvas(size), ctx = c.getContext('2d');
        var R = size / 2;
        ctx.globalCompositeOperation = 'lighter';
        var g = ctx.createRadialGradient(R, R, 0, R, R, R * 0.62);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
        /* lumpy edges */
        for (var i = 0; i < 16; i++) {
          var a = rnd(0, 6.283), d = rnd(0, R * 0.42);
          var x = R + Math.cos(a) * d, y = R + Math.sin(a) * d;
          var r = rnd(R * 0.16, R * 0.34);
          var g2 = ctx.createRadialGradient(x, y, 0, x, y, r);
          g2.addColorStop(0, 'rgba(255,255,255,0.20)');
          g2.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g2;
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
        /* erode the rim so it isn't a clean circle */
        ctx.globalCompositeOperation = 'destination-out';
        for (var j = 0; j < 10; j++) {
          var a2 = rnd(0, 6.283), d2 = rnd(R * 0.5, R * 0.75);
          var x2 = R + Math.cos(a2) * d2, y2 = R + Math.sin(a2) * d2;
          var r2 = rnd(R * 0.14, R * 0.3);
          var g3 = ctx.createRadialGradient(x2, y2, 0, x2, y2, r2);
          g3.addColorStop(0, 'rgba(0,0,0,0.5)');
          g3.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g3;
          ctx.fillRect(x2 - r2, y2 - r2, r2 * 2, r2 * 2);
        }
        ctx.globalCompositeOperation = 'source-over';
        return toTex(c);
      });
    },

    /* Smoke puff: overlapping soft blobs, puffy and irregular. */
    smoke: function () {
      return cached('smoke', function () {
        var size = 128, c = makeCanvas(size), ctx = c.getContext('2d');
        var R = size / 2;
        ctx.globalCompositeOperation = 'lighter';
        for (var i = 0; i < 11; i++) {
          var a = rnd(0, 6.283), d = rnd(0, R * 0.34);
          var x = R + Math.cos(a) * d, y = R + Math.sin(a) * d;
          var r = rnd(R * 0.28, R * 0.5);
          var g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, 'rgba(255,255,255,0.24)');
          g.addColorStop(0.6, 'rgba(255,255,255,0.10)');
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
        ctx.globalCompositeOperation = 'destination-out';
        for (var j = 0; j < 7; j++) {
          var a2 = rnd(0, 6.283), d2 = rnd(R * 0.55, R * 0.85);
          var x2 = R + Math.cos(a2) * d2, y2 = R + Math.sin(a2) * d2;
          var r2 = rnd(R * 0.16, R * 0.34);
          var g3 = ctx.createRadialGradient(x2, y2, 0, x2, y2, r2);
          g3.addColorStop(0, 'rgba(0,0,0,0.55)');
          g3.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g3;
          ctx.fillRect(x2 - r2, y2 - r2, r2 * 2, r2 * 2);
        }
        ctx.globalCompositeOperation = 'source-over';
        return toTex(c);
      });
    },

    /* Spark: tight bright core with a soft halo. */
    spark: function () {
      return cached('spark', function () {
        return toTex(radialBlob(32, [
          [0, 'rgba(255,255,255,1)'],
          [0.18, 'rgba(255,240,200,0.95)'],
          [0.45, 'rgba(255,160,60,0.35)'],
          [1, 'rgba(255,120,30,0)']
        ]));
      });
    },

    /* Generic warm glow (fire haze, coal glow, flash). */
    glow: function () {
      return cached('glow', function () {
        return toTex(radialBlob(128, [
          [0, 'rgba(255,220,160,0.95)'],
          [0.25, 'rgba(255,160,60,0.55)'],
          [0.55, 'rgba(255,90,20,0.18)'],
          [1, 'rgba(255,60,10,0)']
        ]));
      });
    },

    /* Soft neutral blob — tinted per use (scorch, ash, contact shadow). */
    soft: function () {
      return cached('soft', function () {
        return toTex(radialBlob(128, [
          [0, 'rgba(255,255,255,0.85)'],
          [0.5, 'rgba(255,255,255,0.38)'],
          [1, 'rgba(255,255,255,0)']
        ]));
      });
    },

    /* Charred ground crust for the scorch decal: blackened soil crossed by
       cracked fissures, dusted with ash, fading out radially. Used as both
       map and bumpMap so the burnt patch catches the firelight in relief. */
    charGround: function () {
      return cached('charGround', function () {
        var c = makeCanvas(256), g = c.getContext('2d');
        g.clearRect(0, 0, 256, 256);
        var grad = g.createRadialGradient(128, 128, 14, 128, 128, 126);
        grad.addColorStop(0, 'rgba(16,10,7,0.96)');
        grad.addColorStop(0.5, 'rgba(11,8,6,0.85)');
        grad.addColorStop(0.78, 'rgba(9,7,5,0.4)');
        grad.addColorStop(1, 'rgba(9,7,5,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 256, 256);
        /* cracked fissures radiating through the crust */
        g.lineCap = 'round';
        var v, s, x, y, a, pts;
        for (v = 0; v < 26; v++) {
          a = rnd(0, 6.283);
          x = 128 + Math.cos(a) * rnd(6, 40);
          y = 128 + Math.sin(a) * rnd(6, 40);
          pts = [[x, y]];
          var steps = 4 + ((Math.random() * 7) | 0);
          for (s = 0; s < steps; s++) {
            a += rnd(-0.8, 0.8);
            x += Math.cos(a) * rnd(7, 18);
            y += Math.sin(a) * rnd(7, 18);
            pts.push([x, y]);
          }
          g.strokeStyle = 'rgba(0,0,0,0.85)';
          g.lineWidth = rnd(1.2, 2.6);
          strokePath(g, pts);
          g.strokeStyle = 'rgba(90,82,74,0.28)';
          g.lineWidth = rnd(0.5, 1.1);
          strokePath(g, pts);
        }
        /* ash dust speckles toward the rim */
        var i2, ax, ay, ar;
        for (i2 = 0; i2 < 130; i2++) {
          ax = rnd(20, 236); ay = rnd(20, 236); ar = rnd(0.6, 2.2);
          var d2 = Math.hypot(ax - 128, ay - 128);
          if (d2 < 60) continue;
          g.fillStyle = 'rgba(126,118,110,' + rnd(0.08, 0.3).toFixed(2) + ')';
          g.beginPath();
          g.arc(ax, ay, ar, 0, 6.283);
          g.fill();
        }
        return toTex(c);
      });
    },

    /* Pale ash bloom for the pile under the fire: soft grey blotches and
       fine speckle, radially faded. */
    ash: function () {
      return cached('ash', function () {
        var c = makeCanvas(128), g = c.getContext('2d');
        g.clearRect(0, 0, 128, 128);
        var grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
        grad.addColorStop(0, 'rgba(150,144,138,0.75)');
        grad.addColorStop(0.55, 'rgba(120,114,108,0.4)');
        grad.addColorStop(1, 'rgba(110,104,98,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
        var i, x, y, r;
        for (i = 0; i < 90; i++) {
          x = rnd(10, 118); y = rnd(10, 118); r = rnd(0.5, 1.6);
          g.fillStyle = 'rgba(190,184,176,' + rnd(0.1, 0.4).toFixed(2) + ')';
          g.beginPath();
          g.arc(x, y, r, 0, 6.283);
          g.fill();
        }
        return toTex(c);
      });
    },

    /* Small gray flake for ash / debris. */
    flake: function () {
      return cached('flake', function () {
        return toTex(radialBlob(24, [
          [0, 'rgba(255,255,255,0.9)'],
          [0.6, 'rgba(255,255,255,0.4)'],
          [1, 'rgba(255,255,255,0)']
        ]));
      });
    },

    /* Ember-crack emissive map for charring wood: a black crust crossed by
       a network of glowing veins. Multiplied by the material's emissive
       colour in applyChar, so only the cracks glow red as the fuel chars —
       the crust itself stays dark instead of washing yellow. */
    emberVeins: function () {
      return cached('emberVeins', function () {
        var c = makeCanvas(256), g = c.getContext('2d');
        g.fillStyle = '#000000';
        g.fillRect(0, 0, 256, 256);
        g.lineCap = 'round';
        g.lineJoin = 'round';
        var v, s, x, y, a, pts;
        for (v = 0; v < 30; v++) {
          x = rnd(0, 256); y = rnd(0, 256); a = rnd(0, 6.283);
          pts = [[x, y]];
          var steps = 6 + ((Math.random() * 9) | 0);
          for (s = 0; s < steps; s++) {
            a += rnd(-0.9, 0.9);
            x += Math.cos(a) * rnd(8, 22);
            y += Math.sin(a) * rnd(8, 22);
            pts.push([x, y]);
          }
          /* wide dim halo, then a bright thin core */
          g.shadowColor = 'rgba(255,110,20,0.9)';
          g.shadowBlur = 7;
          g.strokeStyle = 'rgba(255,120,35,0.5)';
          g.lineWidth = rnd(2.2, 3.6);
          strokePath(g, pts);
          g.shadowBlur = 0;
          g.strokeStyle = 'rgba(255,205,120,0.95)';
          g.lineWidth = rnd(0.8, 1.6);
          strokePath(g, pts);
        }
        /* hot blobs where veins cross */
        var b, bx, by, br, grad;
        for (b = 0; b < 14; b++) {
          bx = rnd(0, 256); by = rnd(0, 256); br = rnd(3, 9);
          grad = g.createRadialGradient(bx, by, 0, bx, by, br);
          grad.addColorStop(0, 'rgba(255,190,110,0.9)');
          grad.addColorStop(1, 'rgba(255,120,30,0)');
          g.fillStyle = grad;
          g.beginPath();
          g.arc(bx, by, br, 0, 6.283);
          g.fill();
        }
        return toTex(c, true);
      });
    },

    /* Tiny star dot. */
    star: function () {
      return cached('star', function () {
        return toTex(radialBlob(16, [
          [0, 'rgba(255,255,255,1)'],
          [0.4, 'rgba(200,215,255,0.5)'],
          [1, 'rgba(160,180,255,0)']
        ]));
      });
    }
  };

  window.TEX = TEX;
})();
