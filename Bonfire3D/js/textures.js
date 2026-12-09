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

    /* Tree bark: dark vertical fibrous streaks. */
    bark: function () {
      return cached('bark', function () {
        var c = makeCanvas(256), ctx = c.getContext('2d');
        ctx.fillStyle = '#2c1f14';
        ctx.fillRect(0, 0, 256, 256);
        var shades = ['#241811', '#38281a', '#1a110a', '#453122', '#312215', '#171009'];
        for (var i = 0; i < 170; i++) {
          ctx.fillStyle = pick(shades);
          ctx.globalAlpha = rnd(0.25, 0.7);
          var x = rnd(0, 256), w = rnd(1, 5), y0 = rnd(-20, 200), h = rnd(60, 280);
          ctx.fillRect(x, y0, w, h);
        }
        /* a few deep cracks */
        ctx.globalAlpha = 0.8;
        ctx.strokeStyle = '#0d0805';
        for (var j = 0; j < 7; j++) {
          ctx.lineWidth = rnd(1, 2.5);
          ctx.beginPath();
          var cx = rnd(0, 256);
          ctx.moveTo(cx, 0);
          for (var y = 0; y <= 256; y += 16) ctx.lineTo(cx + rnd(-4, 4), y);
          ctx.stroke();
        }
        /* fine speckle */
        ctx.globalAlpha = 1;
        for (var k = 0; k < 900; k++) {
          ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.16)' : 'rgba(120,90,60,0.10)';
          ctx.fillRect(rnd(0, 256), rnd(0, 256), rnd(1, 2), rnd(1, 3));
        }
        return toTex(c, true);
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

    /* Night ground: near-black soil with subtle mottling and grit. */
    ground: function () {
      return cached('ground', function () {
        var c = makeCanvas(512), ctx = c.getContext('2d');
        ctx.fillStyle = '#161009';
        ctx.fillRect(0, 0, 512, 512);
        for (var i = 0; i < 70; i++) {
          var g = ctx.createRadialGradient(0, 0, 0, 0, 0, rnd(20, 90));
          var x = rnd(0, 512), y = rnd(0, 512), r = rnd(20, 90);
          ctx.save();
          ctx.translate(x, y);
          g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
          var col = pick(['#1c150c', '#100b06', '#221a10', '#191009']);
          g.addColorStop(0, col);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.globalAlpha = rnd(0.15, 0.4);
          ctx.fillStyle = g;
          ctx.fillRect(-r, -r, r * 2, r * 2);
          ctx.restore();
        }
        for (var k = 0; k < 2600; k++) {
          var v = Math.random();
          ctx.fillStyle = v < 0.4 ? 'rgba(0,0,0,0.22)' : (v < 0.75 ? 'rgba(90,70,45,0.10)' : 'rgba(130,120,105,0.08)');
          ctx.fillRect(rnd(0, 512), rnd(0, 512), rnd(1, 2.4), rnd(1, 2.4));
        }
        /* scattered pebbles */
        for (var p = 0; p < 46; p++) {
          ctx.fillStyle = pick(['#2e2a24', '#3a352c', '#242018']);
          ctx.globalAlpha = rnd(0.4, 0.8);
          ctx.beginPath();
          ctx.ellipse(rnd(0, 512), rnd(0, 512), rnd(1.5, 4), rnd(1, 3), rnd(0, 3.14), 0, 6.283);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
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
