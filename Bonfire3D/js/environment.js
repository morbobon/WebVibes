/* Bonfire3D — environment: displaced terrain, gradient night-sky dome with
   clustered twinkling stars, a silhouetted bare-tree line, a richer stone
   ring and scattered ground life (pebbles, leaf litter, twigs, grass tufts,
   shrubs). Terrain height comes from layered fBm value noise (large uneven
   structures + fine bumps) with the fire pit kept flat; Worley/cellular
   noise drives the pebble-and-crack ground texture in textures.js. */
(function () {
  'use strict';

  function rnd(a, b) { return a + Math.random() * (b - a); }
  function smooth(a, b, x) {
    var t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  /* ------------------------------------------------------------ noise */

  function ihash(x, y) {
    var n = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  }

  function n2(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = ihash(xi, yi), b = ihash(xi + 1, yi);
    var c = ihash(xi, yi + 1), d = ihash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  /* fractal octave noise: several frequencies and amplitudes stacked */
  function fbm(x, y, oct, gain) {
    var s = 0, amp = 0.5, f = 1, norm = 0;
    for (var i = 0; i < oct; i++) {
      s += amp * n2(x * f, y * f);
      norm += amp;
      amp *= (gain || 0.55);
      f *= 2.03;
    }
    return s / norm;
  }

  /* terrain height — shared by the ground mesh and every prop placement */
  function groundH(x, z) {
    var d = Math.sqrt(x * x + z * z);
    var m = smooth(2.6, 6.0, d);    // fire pit stays flat
    var m2 = smooth(1.6, 3.4, d);   // fine bumps fade in a bit sooner
    return fbm(x * 0.055 + 7.3, z * 0.055 + 2.1, 5, 0.55) * 0.95 * m +
      fbm(x * 0.16 + 1.7, z * 0.16 + 9.2, 3, 0.5) * 0.20 * m +
      n2(x * 1.05, z * 1.05) * 0.05 * m2;
  }

  /* --------------------------------------------------------------- sky */

  function buildSky(scene) {
    var mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {},
      vertexShader: [
        'varying vec3 vDir;',
        'void main() {',
        '  vDir = normalize(position);',
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '}'
      ].join('\n'),
      fragmentShader: [
        'varying vec3 vDir;',
        'void main() {',
        '  float h = clamp(vDir.y, -0.05, 1.0);',
        '  vec3 zen = vec3(0.006, 0.010, 0.024);',
        '  vec3 mid = vec3(0.020, 0.042, 0.062);',
        '  vec3 hor = vec3(0.035, 0.070, 0.095);',
        '  vec3 c = mix(hor, mid, smoothstep(0.0, 0.16, h));',
        '  c = mix(c, zen, smoothstep(0.14, 0.62, h));',
        /* dither to kill gradient banding */
        '  float dth = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);',
        '  c += (dth - 0.5) * 0.006;',
        '  gl_FragColor = vec4(c, 1.0);',
        '}'
      ].join('\n')
    });
    var dome = new THREE.Mesh(new THREE.SphereGeometry(70, 32, 20), mat);
    dome.renderOrder = -10;
    scene.add(dome);
    return dome;
  }

  /* stars: uniform scatter plus clustered patches, gentle twinkle */
  function buildStars(scene) {
    var n = 1800;
    var pos = new Float32Array(n * 3);
    var size = new Float32Array(n);
    var phase = new Float32Array(n);
    var clusters = [];
    for (var c = 0; c < 7; c++) {
      var ca = rnd(0, Math.PI * 2), ce = rnd(0.3, 1.2);
      clusters.push(new THREE.Vector3(
        Math.cos(ca) * Math.cos(ce), Math.sin(ce), Math.sin(ca) * Math.cos(ce)));
    }
    var v = new THREE.Vector3();
    for (var i = 0; i < n; i++) {
      if (Math.random() < 0.65) {
        var cl = clusters[(Math.random() * clusters.length) | 0];
        v.set(cl.x + rnd(-0.22, 0.22), cl.y + rnd(-0.16, 0.22), cl.z + rnd(-0.22, 0.22));
      } else {
        var a = rnd(0, Math.PI * 2), el = rnd(0.1, 1.45);
        v.set(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el));
      }
      v.normalize();
      var r = rnd(52, 62);
      pos[i * 3] = v.x * r;
      pos[i * 3 + 1] = Math.abs(v.y) * r * 0.98 + 2;
      pos[i * 3 + 2] = v.z * r;
      var s = Math.random();
      size[i] = s > 0.96 ? rnd(2.6, 3.6) : (s > 0.75 ? rnd(1.6, 2.4) : rnd(1.0, 1.6));
      phase[i] = rnd(0, 6.283);
    }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    var mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: [
        'attribute float aSize;',
        'attribute float aPhase;',
        'varying float vPhase;',
        'void main() {',
        '  vPhase = aPhase;',
        '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
        '  gl_PointSize = aSize;',
        '  gl_Position = projectionMatrix * mv;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform float uTime;',
        'varying float vPhase;',
        'void main() {',
        '  vec2 uv = gl_PointCoord - 0.5;',
        '  float d = length(uv) * 2.0;',
        '  float a = smoothstep(1.0, 0.15, d);',
        '  float tw = 0.7 + 0.3 * sin(uTime * (1.2 + fract(vPhase) * 2.2) + vPhase * 7.0);',
        '  vec3 col = mix(vec3(0.72, 0.80, 1.0), vec3(1.0, 0.93, 0.80), fract(vPhase * 3.7));',
        '  gl_FragColor = vec4(col, a * tw * 0.95);',
        '}'
      ].join('\n')
    });
    var stars = new THREE.Points(geo, mat);
    stars.renderOrder = -9;
    scene.add(stars);
    return mat;
  }

  /* ------------------------------------------------------------- ground */

  function buildGround(scene) {
    var geo = new THREE.PlaneGeometry(76, 76, 160, 160);
    geo.rotateX(-Math.PI / 2);
    var pos = geo.attributes.position;
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), z = pos.getZ(i);
      pos.setY(i, groundH(x, z));
    }
    geo.computeVertexNormals();
    var map = TEX.ground();
    map.repeat.set(12, 12);
    var nrm = TEX.groundNormal();
    nrm.repeat.set(12, 12);
    var mat = new THREE.MeshStandardMaterial({
      map: map,
      normalMap: nrm,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 1,
      metalness:0
    });
    var mesh = new THREE.Mesh(geo, mat);
    scene.add(mesh);
    return mesh;
  }

  /* -------------------------------------------------------------- rocks */

  function jitterGeo(g, amt) {
    var p = g.attributes.position;
    for (var i = 0; i < p.count; i++) {
      p.setXYZ(i,
        p.getX(i) + rnd(-amt, amt),
        p.getY(i) + rnd(-amt, amt),
        p.getZ(i) + rnd(-amt, amt));
    }
    g.computeVertexNormals();
    return g;
  }

  /* smooth organic boulder: a subdivided sphere pushed around by noise,
     high enough resolution to read as rock up close */
  function boulderGeo(seed) {
    var g = new THREE.SphereGeometry(1, 16, 12);
    var p = g.attributes.position;
    for (var i = 0; i < p.count; i++) {
      var x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      var n = n2(x * 1.6 + seed, z * 1.6 + seed * 2.3) * 0.55 +
        n2(x * 3.7 + seed * 5.1, y * 3.7 + z * 2.9) * 0.25 +
        n2(x * 8.3 + seed * 9.7, y * 8.3 + z * 6.1) * 0.12;
      var r = 1 + (n - 0.46) * 0.62;
      p.setXYZ(i, x * r, y * r, z * r);
    }
    g.computeVertexNormals();
    return g;
  }

  function buildRocks(scene) {
    /* dark weathered albedo + relief from the shared rock textures; the
       per-stone tint only varies brightness around that base */
    var tints = [0xffffff, 0xd9d4cb, 0xc9c4bb, 0xe6e1d8, 0xd2cdc4];
    var rockMap = TEX.rock();
    var rockNrm = TEX.rockNormal();
    rockMap.repeat.set(2, 2);
    rockNrm.repeat.set(2, 2);
    var variants = [boulderGeo(3.7), boulderGeo(11.2), boulderGeo(27.9), boulderGeo(41.3)];

    function pickMat() {
      return new THREE.MeshStandardMaterial({
        color: tints[(Math.random() * tints.length) | 0],
        map: rockMap, normalMap: rockNrm,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.95
      });
    }

    /* the ring: a closed curve of big stones, half-buried so they sit in the
       soil instead of perching on it */
    var ringN = 34;
    for (var i = 0; i < ringN; i++) {
      var a = (i / ringN) * Math.PI * 2 + rnd(-0.07, 0.07);
      var d = rnd(1.85, 2.5);
      var s = rnd(0.2, 0.5);
      var flat = Math.random() < 0.3;
      var stone = new THREE.Mesh(
        variants[(Math.random() * variants.length) | 0], pickMat());
      stone.position.set(Math.cos(a) * d, -s * rnd(0.1, 0.2), Math.sin(a) * d);
      stone.scale.set(s * rnd(0.9, 1.3), s * (flat ? 0.42 : 0.62), s * rnd(0.9, 1.3));
      stone.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      scene.add(stone);
    }
    /* a loose inner scatter of small stones around the pit */
    for (var k = 0; k < 12; k++) {
      var ia = rnd(0, Math.PI * 2), id = rnd(0.9, 1.75), is = rnd(0.05, 0.13);
      var inner = new THREE.Mesh(
        variants[(Math.random() * variants.length) | 0], pickMat());
      inner.position.set(Math.cos(ia) * id, -is * 0.15, Math.sin(ia) * id);
      inner.scale.set(is * rnd(0.8, 1.3), is * 0.6, is * rnd(0.8, 1.3));
      inner.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      scene.add(inner);
    }
    /* pebbles scattered over the terrain (instanced) */
    var pn = 90;
    var peb = new THREE.InstancedMesh(variants[0], new THREE.MeshStandardMaterial({
      color: 0xbdb8ae, map: rockMap, normalMap: rockNrm,
      normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.95
    }), pn);
    var m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    var pv = new THREE.Vector3(), sv = new THREE.Vector3();
    for (var pi = 0; pi < pn; pi++) {
      var pa = rnd(0, Math.PI * 2), pd = rnd(2.7, 10), ps = rnd(0.03, 0.12);
      pv.set(Math.cos(pa) * pd, 0, Math.sin(pa) * pd);
      pv.y = groundH(pv.x, pv.z) + ps * 0.25;
      e.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      q.setFromEuler(e);
      sv.set(ps * rnd(0.8, 1.3), ps * 0.6, ps * rnd(0.8, 1.3));
      m.compose(pv, q, sv);
      peb.setMatrixAt(pi, m);
    }
    peb.instanceMatrix.needsUpdate = true;
    scene.add(peb);
  }

  /* ------------------------------------------------------------- trees */

  function buildTrees(scene) {
    var P = [], N = [], I = [], U = [];
    /* bark uv scale: whole texture repeats 3x around the circumference and
       half a tile per metre of length, so the grain keeps a world-consistent
       size on trunks, branches and fallen logs alike */
    var U_AROUND = 3, V_PER_M = 0.5;

    /* one tapered tube segment between two points; vBase is the arc length
       already accumulated along this branch chain, for continuous bark uv */
    function tube(p0, p1, r0, r1, rad, vBase) {
      var d = new THREE.Vector3().subVectors(p1, p0);
      if (d.lengthSq() < 1e-8) return;
      var segLen = d.length();
      d.normalize();
      var up = Math.abs(d.y) > 0.94 ?
        new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      var sx = new THREE.Vector3().crossVectors(d, up).normalize();
      var sy = new THREE.Vector3().crossVectors(d, sx).normalize();
      var base = P.length / 3;
      var v0 = vBase * V_PER_M, v1 = (vBase + segLen) * V_PER_M;
      for (var k = 0; k < rad; k++) {
        var a = (k / rad) * Math.PI * 2;
        var cx = Math.cos(a), cy = Math.sin(a);
        var nx = sx.x * cx + sy.x * cy;
        var ny = sx.y * cx + sy.y * cy;
        var nz = sx.z * cx + sy.z * cy;
        var uu = (k / rad) * U_AROUND;
        P.push(p0.x + nx * r0, p0.y + ny * r0, p0.z + nz * r0);
        N.push(nx, ny, nz);
        U.push(uu, v0);
        P.push(p1.x + nx * r1, p1.y + ny * r1, p1.z + nz * r1);
        N.push(nx, ny, nz);
        U.push(uu, v1);
      }
      for (var k2 = 0; k2 < rad; k2++) {
        var a0 = base + k2 * 2;
        var b0 = base + ((k2 + 1) % rad) * 2;
        I.push(a0, a0 + 1, b0, b0, a0 + 1, b0 + 1);
      }
    }

    /* recursive bare tree: trunk, branches, sub-branches, twigs */
    function grow(pos, dir, len, rad, depth, vBase) {
      var segs = depth === 0 ? 4 : 3;
      var p = pos.clone(), d = dir.clone();
      var v = vBase || 0;
      var attach = [];
      for (var s = 0; s < segs; s++) {
        var l = len / segs;
        var r0 = rad * (1 - (s / segs) * 0.4);
        var r1 = rad * (1 - ((s + 1) / segs) * 0.4);
        var p1 = p.clone().addScaledVector(d, l);
        tube(p, p1, r0, r1, depth === 0 ? 5 : 4, v);
        v += l;
        attach.push([p1.clone(), d.clone(), v]);
        d.x += rnd(-0.14, 0.14);
        d.z += rnd(-0.14, 0.14);
        d.y += rnd(-0.04, 0.09);
        d.normalize();
        p = p1;
      }
      if (depth >= 3 || rad < 0.016) return;
      var nB = depth === 0 ? 5 + (Math.random() < 0.5 ? 1 : 0) :
        3 + (Math.random() < 0.6 ? 1 : 0);
      for (var b = 0; b < nB; b++) {
        var t = depth === 0 ? rnd(0.4, 0.97) : rnd(0.45, 1.0);
        var idx = Math.min(segs - 1, Math.floor(t * segs));
        var ap = attach[idx][0], ad = attach[idx][1];
        var side = new THREE.Vector3(rnd(-1, 1), 0, rnd(-1, 1)).normalize();
        var bd = ad.clone().multiplyScalar(0.55)
          .addScaledVector(side, rnd(0.55, 1.05))
          .add(new THREE.Vector3(0, rnd(0.12, 0.5), 0))
          .normalize();
        grow(ap, bd, len * rnd(0.4, 0.65) * (depth === 0 ? 1 : 0.8),
          rad * 0.55, depth + 1, attach[idx][2]);
      }
    }

    /* a forest wall: 112 trees in three depth bands, tall and heavy — the
       first row stands 15% farther from the fire than the original 10-16 m,
       and half of all trees run 30% taller and thicker */
    var bands = [
      [40, 11.5, 18.4, 0.0],
      [40, 14, 22, 0.7],
      [32, 18, 28, 1.9]
    ];
    for (var bi = 0; bi < bands.length; bi++) {
      var count = bands[bi][0], d0 = bands[bi][1], d1 = bands[bi][2];
      var off = bands[bi][3];
      for (var i = 0; i < count; i++) {
        var a = (i / count) * Math.PI * 2 + off + rnd(-0.28, 0.28);
        var dist = rnd(d0, d1);
        var x = Math.cos(a) * dist, z = Math.sin(a) * dist;
        var y = groundH(x, z) - 0.2;
        var lean = new THREE.Vector3(rnd(-0.13, 0.13), 1, rnd(-0.13, 0.13)).normalize();
        var ts = Math.random() < 0.5 ? 1.3 : 1;
        grow(new THREE.Vector3(x, y, z), lean, rnd(9, 18) * ts, rnd(0.18, 0.34) * ts, 0);
      }
    }

    /* a few fallen logs lying on the terrain */
    for (var f = 0; f < 5; f++) {
      var fa = rnd(0, Math.PI * 2), fd = rnd(5.5, 13);
      var fx = Math.cos(fa) * fd, fz = Math.sin(fa) * fd;
      var yaw = rnd(0, Math.PI * 2);
      var len2 = rnd(1.6, 3.4), r2 = rnd(0.06, 0.13);
      var p0 = new THREE.Vector3(fx, groundH(fx, fz) + r2 * 0.7, fz);
      var p2 = new THREE.Vector3(fx + Math.cos(yaw) * len2, 0, fz + Math.sin(yaw) * len2);
      p2.y = groundH(p2.x, p2.z) + r2 * 0.7;
      var mid = p0.clone().lerp(p2, 0.5);
      mid.y += rnd(-0.04, 0.1);
      var l1 = p0.distanceTo(mid), l2 = mid.distanceTo(p2);
      tube(p0, mid, r2, r2 * 0.85, 5, 0);
      tube(mid, p2, r2 * 0.85, r2 * 0.7, 5, l1);
    }

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    geo.setIndex(I);
    /* Standard, not Lambert: r128's Lambert ignores normalMap, and the bark
       relief needs it */
    var mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: 0x191512,
      map: TEX.bark(),
      normalMap: TEX.barkNormal(),
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.95
    }));
    scene.add(mesh);
  }

  /* -------------------------------------------------------- undergrowth */

  function buildUndergrowth(scene) {
    var m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    var pv = new THREE.Vector3(), sv = new THREE.Vector3();
    var col = new THREE.Color();

    function scatter(geo, mat, count, place, colorFn) {
      var im = new THREE.InstancedMesh(geo, mat, count);
      for (var i = 0; i < count; i++) {
        place(i, pv, sv, e);
        pv.y = groundH(pv.x, pv.z) + (pv.y || 0);
        q.setFromEuler(e);
        m.compose(pv, q, sv);
        im.setMatrixAt(i, m);
        if (colorFn) im.setColorAt(i, colorFn(col, i));
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      scene.add(im);
      return im;
    }

    function ringPos(d0, d1) {
      return function (i, pv) {
        var a = rnd(0, Math.PI * 2), d = rnd(d0, d1);
        pv.set(Math.cos(a) * d, 0, Math.sin(a) * d);
      };
    }

    /* low grass / weed mounds near the tree line — catch the firelight edge */
    var grassGeo = boulderGeo(63.1);
    scatter(grassGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), 70,
      function (i, pv, sv, e) {
        ringPos(4.0, 12)(i, pv);
        e.set(0, rnd(0, 3), 0);
        var s = rnd(0.12, 0.3);
        sv.set(s * rnd(0.9, 1.5), s * rnd(0.28, 0.45), s * rnd(0.9, 1.5));
      },
      function (c) { return c.setHSL(rnd(0.07, 0.12), rnd(0.25, 0.45), rnd(0.03, 0.06)); });

    /* leaf litter */
    var leafGeo = new THREE.PlaneGeometry(0.075, 0.05);
    leafGeo.rotateX(-Math.PI / 2);
    scatter(leafGeo, new THREE.MeshLambertMaterial({
      color: 0xffffff, side: THREE.DoubleSide
    }), 220,
      function (i, pv, sv, e) {
        ringPos(1.8, 10)(i, pv);
        pv.y = 0.012;
        e.set(rnd(-0.2, 0.2), rnd(0, 3), rnd(-0.2, 0.2));
        var s = rnd(0.7, 1.5);
        sv.set(s, 1, s);
      },
      function (c) {
        return c.setHSL(rnd(0.05, 0.09), rnd(0.45, 0.7), rnd(0.06, 0.13));
      });

    /* twigs */
    var twigGeo = new THREE.CylinderGeometry(0.006, 0.011, 1, 3);
    twigGeo.translate(0, 0.5, 0);
    scatter(twigGeo, new THREE.MeshLambertMaterial({ color: 0x1a1208 }), 90,
      function (i, pv, sv, e) {
        ringPos(2.0, 12)(i, pv);
        pv.y = 0.012;
        e.set(0, rnd(0, 3.14), Math.PI / 2 + rnd(-0.12, 0.12));
        sv.set(1, rnd(0.2, 0.6), 1);
      });

    /* dark shrub mounds along the tree line */
    var shrubGeo = boulderGeo(88.4);
    scatter(shrubGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), 30,
      function (i, pv, sv, e) {
        ringPos(8.5, 20)(i, pv);
        e.set(0, rnd(0, 3), 0);
        var s = rnd(0.25, 0.85);
        sv.set(s * rnd(0.9, 1.4), s * rnd(0.4, 0.6), s * rnd(0.9, 1.4));
      },
      function (c) { return c.setHSL(rnd(0.2, 0.3), rnd(0.2, 0.4), rnd(0.03, 0.06)); });
  }

  /* ---------------------------------------------------------------- api */

  window.Env = {
    heightAt: groundH,
    build: function (scene) {
      buildSky(scene);
      var starMat = buildStars(scene);
      buildGround(scene);
      buildRocks(scene);
      buildTrees(scene);
      buildUndergrowth(scene);
      return {
        tick: function (t) { starMat.uniforms.uTime.value = t; }
      };
    }
  };
})();
