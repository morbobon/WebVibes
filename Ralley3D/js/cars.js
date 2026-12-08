/* ============================================================
   cars.js — procedural WRC car models, specs & liveries
   Cars are built facing +X in "build space"; the root group is
   rotated -90deg around Y (main.js) so the car faces +Z.

   The lower body is a LOFTED surface: rounded (super-ellipse)
   cross-sections swept along the length with varying width and
   height, which reads far more like a real car than a flat
   extruded silhouette. The greenhouse is an extruded raked
   profile (windscreen + rear glass rake) with a painted roof
    panel and a dark interior. Returns the same public API the
    rest of the game consumes, plus real SpotLight headlights
    that pool light on the road ahead at night.
   ============================================================ */
(function (global) {
  'use strict';

  var CARS = [
    {
      id: 'peugeot206',
      name: 'Peugeot 206 WRC',
      era: '2000 · Group A era hatchback',
      desc: 'The agile underdog. Razor-sharp turn-in and rotate-on-demand handling make it the driver’s car.',
      stats: { accel: 0.86, top: 0.92, grip: 1.00, brake: 0.95 },
      dims: { L: 3.82, W: 1.74, wb: 2.44, wr: 0.315, ww: 0.245 },
      colors: { body: 0xf98f22, accent1: 0x0a58ca, accent2: 0xe03c31, roof: 0xf98f22, rim: 0xf2c14e, glass: 0x0c1420 },
      agility: 1.08,
      shape: { hoodH: 0.63, beltH: 0.74, roofH: 0.99, ghFront: 0.14, ghRear: -0.30, taper: 0.80, tumble: 0.36, flare: 1.0, noseDrop: 0.78, tailDrop: 0.84, ride: 0.15 }
    },
    {
      id: 'citroenc4',
      name: 'Citroën C4 WRC',
      era: '2008 · The domination machine',
      desc: 'Hydraulics-and-pace flagship. Monster top speed and rock-solid stability at limit.',
      stats: { accel: 0.93, top: 1.00, grip: 0.97, brake: 0.92 },
      dims: { L: 4.02, W: 1.85, wb: 2.64, wr: 0.33, ww: 0.27 },
      colors: { body: 0xc8102e, accent1: 0xffffff, accent2: 0xffd200, roof: 0xffffff, rim: 0xd8dde2, glass: 0x0c1420 },
      agility: 0.94,
      shape: { hoodH: 0.65, beltH: 0.75, roofH: 0.98, ghFront: 0.12, ghRear: -0.27, taper: 0.82, tumble: 0.33, flare: 1.06, noseDrop: 0.80, tailDrop: 0.86, ride: 0.16 }
    },
    {
      id: 'fordfiesta',
      name: 'Ford Fiesta WRC',
      era: '2018 · Modern hybrid-era missile',
      desc: 'The all-rounder. Explosive acceleration, huge grip and forgiving drift recovery.',
      stats: { accel: 1.00, top: 0.95, grip: 1.03, brake: 1.00 },
      dims: { L: 3.98, W: 1.80, wb: 2.60, wr: 0.325, ww: 0.26 },
      colors: { body: 0x0e63d8, accent1: 0xffffff, accent2: 0xe03c31, roof: 0xffffff, rim: 0x22262c, glass: 0x0c1420 },
      agility: 1.0,
      shape: { hoodH: 0.64, beltH: 0.745, roofH: 0.985, ghFront: 0.13, ghRear: -0.285, taper: 0.81, tumble: 0.35, flare: 1.04, noseDrop: 0.79, tailDrop: 0.85, ride: 0.155 }
    }
  ];

  function sgn(v) { return v < 0 ? -1 : (v > 0 ? 1 : 0); }

  /* Catmull-Rom interpolation of a control list [[x,y],...] sorted by x. */
  function catmull(pts, x) {
    var n = pts.length;
    if (x <= pts[0][0]) return pts[0][1];
    if (x >= pts[n - 1][0]) return pts[n - 1][1];
    var i = 0;
    while (i < n - 2 && pts[i + 1][0] < x) i++;
    var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    var t = (x - p1[0]) / (p2[0] - p1[0]);
    var t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t +
      (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
      (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
  }

  var _glowTex = null;
  function glowTexture() {
    if (_glowTex) return _glowTex;
    var cv = document.createElement('canvas');
    cv.width = 64; cv.height = 64;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
    gr.addColorStop(0, 'rgba(255,246,220,1)');
    gr.addColorStop(0.4, 'rgba(255,238,190,0.45)');
    gr.addColorStop(1, 'rgba(255,200,120,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    _glowTex = new THREE.CanvasTexture(cv);
    _glowTex.__shared = true;
    return _glowTex;
  }

  /* One rounded (super-ellipse) cross-section ring in the YZ plane at x=0.
     hw = half width, yBottom/yTop = vertical extent, crown lifts the deck
     centre, tumble pulls the upper sides in (tumblehome). */
  function superRing(hw, yBottom, yTop, crown, tumble, M) {
    var pts = [];
    var yc = (yBottom + yTop) / 2;
    var hh = Math.max(0.02, (yTop - yBottom) / 2);
    var e = 2 / 3.2;
    for (var k = 0; k < M; k++) {
      var t = (k / M) * Math.PI * 2;
      var cz = Math.cos(t), sy = Math.sin(t);
      var z = hw * sgn(cz) * Math.pow(Math.abs(cz), e);
      var y = yc + hh * sgn(sy) * Math.pow(Math.abs(sy), e);
      if (y > yc) {
        var f = (y - yc) / hh;
        y += crown * (1 - Math.abs(z) / Math.max(0.001, hw)) * f;
        z *= (1 - tumble * f * f);
      }
      pts.push(new THREE.Vector3(0, y, z));
    }
    return pts;
  }

  /* Loft a list of equal-length rings (arrays of Vector3) into a closed
     tube with capped ends. */
  function loftGeometry(rings) {
    var R = rings.length, M = rings[0].length;
    var pos = [], uv = [], idx = [];
    var i, j;
    for (i = 0; i < R; i++) {
      for (j = 0; j < M; j++) {
        var p = rings[i][j];
        pos.push(p.x, p.y, p.z);
        uv.push(i / (R - 1), j / M);
      }
    }
    for (i = 0; i < R - 1; i++) {
      for (j = 0; j < M; j++) {
        var j2 = (j + 1) % M;
        var a = i * M + j, b = i * M + j2, c = (i + 1) * M + j2, d = (i + 1) * M + j;
        idx.push(a, c, b, a, d, c);
      }
    }
    function cap(ringIndex, flip) {
      var ring = rings[ringIndex];
      var cx = 0, cy = 0, cz = 0;
      for (j = 0; j < M; j++) { cx += ring[j].x; cy += ring[j].y; cz += ring[j].z; }
      cx /= M; cy /= M; cz /= M;
      var ci = pos.length / 3;
      pos.push(cx, cy, cz); uv.push(0.5, 0.5);
      for (j = 0; j < M; j++) {
        var k2 = (j + 1) % M;
        var v1 = ringIndex * M + j, v2 = ringIndex * M + k2;
        if (flip) idx.push(ci, v2, v1); else idx.push(ci, v1, v2);
      }
    }
    cap(0, false);
    cap(R - 1, true);
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  function buildCar(spec, withSpots) {
    var d = spec.dims, c = spec.colors;
    var L = d.L, W = d.W, wb = d.wb, wr = d.wr, ww = d.ww;
    var sh = {
      hoodH: 0.64, beltH: 0.74, roofH: 0.985, ghFront: 0.13, ghRear: -0.28,
      taper: 0.80, tumble: 0.35, flare: 1.0, noseDrop: 0.79, tailDrop: 0.85, ride: 0.15
    };
    if (spec.shape) {
      for (var sk in spec.shape) {
        if (Object.prototype.hasOwnProperty.call(spec.shape, sk)) sh[sk] = spec.shape[sk];
      }
    }

    var root = new THREE.Group();
    var body = new THREE.Group();
    root.add(body);

    var carH = wr * 2 + 0.80;
    var bodyBottom = carH * sh.ride;
    var hoodY = carH * sh.hoodH;
    var beltY = carH * sh.beltH;
    var roofY = carH * sh.roofH;
    var crown = carH * 0.016;

    var peel = TEX.orangePeel();
    var paintMat = new THREE.MeshPhysicalMaterial({
      color: c.body, metalness: 0.5, roughness: 0.34,
      clearcoat: 1.0, clearcoatRoughness: 0.09, envMapIntensity: 1.5,
      normalMap: peel, normalScale: new THREE.Vector2(0.09, 0.09)
    });
    var accentMat = new THREE.MeshPhysicalMaterial({
      color: c.accent1, metalness: 0.45, roughness: 0.30,
      clearcoat: 0.8, clearcoatRoughness: 0.12, envMapIntensity: 1.2
    });
    var accent2Mat = new THREE.MeshStandardMaterial({ color: c.accent2, metalness: 0.45, roughness: 0.38 });
    var roofMat = new THREE.MeshPhysicalMaterial({
      color: c.roof, metalness: 0.55, roughness: 0.30,
      clearcoat: 1.0, clearcoatRoughness: 0.08,
      normalMap: peel, normalScale: new THREE.Vector2(0.09, 0.09)
    });
    var glassMat = new THREE.MeshPhysicalMaterial({
      color: c.glass, metalness: 0.0, roughness: 0.06,
      clearcoat: 1.0, clearcoatRoughness: 0.03,
      transparent: true, opacity: 0.9, side: THREE.DoubleSide, envMapIntensity: 2.6
    });
    var trimMat = new THREE.MeshStandardMaterial({ color: 0x14161a, metalness: 0.3, roughness: 0.75 });
    var interiorMat = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, metalness: 0.1, roughness: 0.9 });
    var chromeMat = new THREE.MeshStandardMaterial({ color: 0xb9c0c7, metalness: 0.95, roughness: 0.22, envMapIntensity: 1.8 });
    var tireMat = new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0.0, roughness: 0.88 });
    var wallMat = new THREE.MeshStandardMaterial({ color: 0x2a2c31, metalness: 0.0, roughness: 0.85 });
    var rimMat = new THREE.MeshStandardMaterial({ color: c.rim, metalness: 0.85, roughness: 0.28, envMapIntensity: 1.6 });
    var discMat = new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.8, roughness: 0.45 });
    var lightMat = new THREE.MeshStandardMaterial({
      color: 0xfff6dd, emissive: 0xffedb8, emissiveIntensity: 0.55, roughness: 0.2
    });
    var glowMat = new THREE.SpriteMaterial({
      map: glowTexture(), blending: THREE.AdditiveBlending,
      transparent: true, opacity: 0.12, depthWrite: false
    });
    var tailMat = new THREE.MeshStandardMaterial({
      color: 0x7a0d0d, emissive: 0xff1a1a, emissiveIntensity: 0.25, roughness: 0.3
    });
    /* ---- lower body: lofted rounded cross-sections ---- */
    var deckPts = [
      [-0.50, hoodY * sh.tailDrop],
      [-0.38, hoodY * 1.03],
      [sh.ghRear, beltY],
      [sh.ghFront, beltY],
      [0.30, hoodY * 1.02],
      [0.50, hoodY * sh.noseDrop]
    ];
    deckPts.sort(function (a, b) { return a[0] - b[0]; });
    var widPts = [
      [-0.50, W * 0.32], [-0.38, W * 0.46], [-0.10, W * 0.43],
      [0.12, W * 0.43], [0.38, W * 0.46], [0.50, W * 0.34]
    ];
    widPts.sort(function (a, b) { return a[0] - b[0]; });

    var RINGS = 30, MSEG = 26;
    var rings = [];
    for (var ri = 0; ri < RINGS; ri++) {
      var xn = -0.5 + ri / (RINGS - 1);
      var x = xn * L;
      var deckY = catmull(deckPts, xn);
      var hw = catmull(widPts, xn);
      var ring = superRing(hw, bodyBottom, deckY, crown, sh.tumble * 0.4, MSEG);
      for (var pi = 0; pi < MSEG; pi++) ring[pi].x = x;
      rings.push(ring);
    }
    var bodyMesh = new THREE.Mesh(loftGeometry(rings), paintMat);
    body.add(bodyMesh);

    /* ---- greenhouse: extruded raked profile (dark glass cabin) ---- */
    var ghFrontX = sh.ghFront * L, ghRearX = sh.ghRear * L;
    var wsRun = L * 0.13, rgRun = L * 0.10;
    var roofFrontX = ghFrontX - wsRun, roofRearX = ghRearX + rgRun;
    var ghBaseY = beltY - 0.05;
    var bodyHWmid = catmull(widPts, (sh.ghFront + sh.ghRear) / 2);
    var ghWidth = bodyHWmid * 2 * sh.taper;

    var ghShape = new THREE.Shape();
    ghShape.moveTo(ghFrontX, ghBaseY);
    ghShape.lineTo(roofFrontX, roofY);
    ghShape.lineTo(roofRearX, roofY);
    ghShape.lineTo(ghRearX, ghBaseY);
    ghShape.lineTo(ghFrontX, ghBaseY);
    var ghGeo = new THREE.ExtrudeGeometry(ghShape, {
      depth: ghWidth - 0.05, bevelEnabled: true, bevelThickness: 0.03,
      bevelSize: 0.035, bevelSegments: 3, steps: 1, curveSegments: 6
    });
    ghGeo.computeBoundingBox();
    var gb = ghGeo.boundingBox;
    ghGeo.translate(0, 0, -(gb.min.z + gb.max.z) / 2);
    body.add(new THREE.Mesh(ghGeo, glassMat));

    /* dark interior block so the cabin does not read through */
    var interior = new THREE.Mesh(
      new THREE.BoxGeometry(roofFrontX - roofRearX + 0.3, roofY - ghBaseY - 0.1, ghWidth * 0.7),
      interiorMat
    );
    interior.position.set((roofFrontX + roofRearX) / 2, (ghBaseY + roofY) / 2, 0);
    body.add(interior);

    /* painted roof panel over the glass cabin */
    var roofPanel = new THREE.Mesh(
      new THREE.BoxGeometry(roofFrontX - roofRearX + 0.16, 0.05, ghWidth * 0.88),
      roofMat
    );
    roofPanel.position.set((roofFrontX + roofRearX) / 2, roofY + 0.02, 0);
    body.add(roofPanel);

    /* ---- accent stripes along the flanks ---- */
    [-1, 1].forEach(function (s) {
      var stripe = new THREE.Mesh(new THREE.BoxGeometry(L * 0.6, 0.11, 0.03), accentMat);
      stripe.position.set(-0.04, hoodY * 0.98, s * (catmull(widPts, 0) + 0.005));
      body.add(stripe);
      var stripe2 = new THREE.Mesh(new THREE.BoxGeometry(L * 0.28, 0.05, 0.03), trimMat);
      stripe2.position.set(L * 0.26, hoodY * 0.82, s * (catmull(widPts, 0.26) + 0.005));
      body.add(stripe2);
    });

    /* ---- splitter / skirts / diffuser / underbody ---- */
    var splitter = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.05, W * 0.94), trimMat);
    splitter.position.set(L / 2 - 0.12, bodyBottom + 0.02, 0);
    body.add(splitter);
    var skirt = new THREE.Mesh(new THREE.BoxGeometry(wb - 0.5, 0.13, W * 0.8), trimMat);
    skirt.position.set(0, bodyBottom + 0.03, 0);
    body.add(skirt);
    var diffuser = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, W * 0.78), trimMat);
    diffuser.position.set(-L / 2 + 0.14, bodyBottom + 0.04, 0);
    body.add(diffuser);
    var underbody = new THREE.Mesh(new THREE.BoxGeometry(wb * 0.94, 0.05, W * 0.6), trimMat);
    underbody.position.set(0, bodyBottom - 0.01, 0);
    body.add(underbody);

    /* ---- head/tail lights, grille, scoops ---- */
    var spots = [];
    var hlX = L / 2 - 0.05, hlY = hoodY * 0.92;
    [-1, 1].forEach(function (s) {
      var housing = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.3), trimMat);
      housing.position.set(hlX - 0.02, hlY, s * W * 0.3);
      body.add(housing);
      var lens = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.24), lightMat);
      lens.position.set(hlX + 0.02, hlY, s * W * 0.3);
      body.add(lens);
      var hglow = new THREE.Sprite(glowMat);
      hglow.position.set(hlX + 0.08, hlY, s * W * 0.3);
      hglow.scale.set(0.55, 0.55, 1);
      body.add(hglow);

      var tl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.26), tailMat);
      tl.position.set(-L / 2 + 0.03, hoodY * 0.98, s * W * 0.32);
      body.add(tl);

      /* real headlight (player cars only): origin sits clear of the
         housing/lens, aim throws the light pool ~30 m down the road.
         AI cars skip SpotLight objects entirely — 12 extra spot lights
         in one forward shader can blow the driver's uniform limit and
         black out every lit material. */
      if (withSpots !== false) {
        var sl = new THREE.SpotLight(0xfff1d6, 0, 150, 0.46, 0.55, 1.0);
        sl.position.set(hlX + 0.14, hlY, s * W * 0.28);
        var slTgt = new THREE.Object3D();
        slTgt.position.set(hlX + 45, -0.4, s * W * 0.12);
        body.add(sl);
        body.add(slTgt);
        sl.target = slTgt;
        spots.push(sl);
      }
    });

    var grille = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.15, W * 0.46), trimMat);
    grille.position.set(L / 2 - 0.03, hoodY * 0.72, 0);
    body.add(grille);
    var scoop = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.3), trimMat);
    scoop.position.set(L * 0.26, hoodY * 1.02, 0);
    scoop.rotation.z = -0.05;
    body.add(scoop);
    var towHook = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, 0.05), accent2Mat);
    towHook.position.set(L / 2 - 0.02, bodyBottom + 0.1, W * 0.16);
    body.add(towHook);

    /* ---- rear wing ---- */
    var wing = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.045, W * 0.92), accent2Mat);
    wing.position.set(-L / 2 + 0.2, roofY * 0.82, 0);
    wing.rotation.z = 0.12;
    body.add(wing);
    [-1, 1].forEach(function (s) {
      var strut = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.04), trimMat);
      strut.position.set(-L / 2 + 0.2, roofY * 0.72, s * W * 0.3);
      body.add(strut);
      var ep = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, 0.025), accent2Mat);
      ep.position.set(-L / 2 + 0.2, roofY * 0.8, s * W * 0.46);
      ep.rotation.z = 0.12;
      body.add(ep);
    });

    /* ---- mirrors, antenna, exhaust ---- */
    [-1, 1].forEach(function (s) {
      var mirStem = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.1), chromeMat);
      mirStem.position.set(ghFrontX - 0.1, beltY + 0.06, s * (ghWidth / 2 + 0.05));
      body.add(mirStem);
      var mir = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.09, 0.16), trimMat);
      mir.position.set(ghFrontX - 0.1, beltY + 0.1, s * (ghWidth / 2 + 0.12));
      body.add(mir);
    });
    var ant = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.42, 6), trimMat);
    ant.position.set(ghRearX + 0.2, roofY + 0.2, 0.16);
    body.add(ant);
    var ex = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.18, 12), chromeMat);
    ex.rotation.z = Math.PI / 2;
    ex.position.set(-L / 2 + 0.02, bodyBottom + 0.06, -W * 0.24);
    body.add(ex);

    /* ---- wheels ---- */
    var wheels = [];
    var tireGeo = new THREE.CylinderGeometry(wr, wr, ww, 26);
    tireGeo.rotateX(Math.PI / 2);
    var shoulderGeo = new THREE.TorusGeometry(wr * 0.94, ww * 0.16, 8, 26);
    var rimLipGeo = new THREE.TorusGeometry(wr * 0.62, 0.028, 8, 24);
    var rimBarrelGeo = new THREE.CylinderGeometry(wr * 0.6, wr * 0.6, ww * 0.62, 20);
    rimBarrelGeo.rotateX(Math.PI / 2);
    var hubGeo = new THREE.CylinderGeometry(wr * 0.2, wr * 0.2, ww * 0.5, 14);
    hubGeo.rotateX(Math.PI / 2);
    var spokeGeo = new THREE.BoxGeometry(wr * 1.16, 0.05, 0.04);
    var discGeo = new THREE.CylinderGeometry(wr * 0.55, wr * 0.55, 0.03, 20);
    discGeo.rotateX(Math.PI / 2);
    var lugGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.03, 6);
    lugGeo.rotateX(Math.PI / 2);
    var calGeo = new THREE.BoxGeometry(0.08, 0.16, 0.06);

    function makeWheel(isFront, out) {
      var g = new THREE.Group();
      var spin = new THREE.Group();
      g.add(spin);

      var tire = new THREE.Mesh(tireGeo, tireMat);
      spin.add(tire);
      var sh1 = new THREE.Mesh(shoulderGeo, wallMat);
      sh1.position.z = ww * 0.42;
      var sh2 = new THREE.Mesh(shoulderGeo, wallMat);
      sh2.position.z = -ww * 0.42;
      spin.add(sh1); spin.add(sh2);

      var barrel = new THREE.Mesh(rimBarrelGeo, rimMat);
      spin.add(barrel);
      var lip = new THREE.Mesh(rimLipGeo, rimMat);
      lip.position.z = out * ww * 0.3;
      spin.add(lip);
      var hub = new THREE.Mesh(hubGeo, rimMat);
      hub.position.z = out * ww * 0.2;
      spin.add(hub);
      for (var i = 0; i < 6; i++) {
        var sp = new THREE.Mesh(spokeGeo, rimMat);
        sp.rotation.z = i * Math.PI / 3;
        sp.position.z = out * ww * 0.22;
        spin.add(sp);
      }
      for (var li = 0; li < 5; li++) {
        var la = li * Math.PI * 2 / 5;
        var lug = new THREE.Mesh(lugGeo, chromeMat);
        lug.position.set(Math.cos(la) * wr * 0.12, Math.sin(la) * wr * 0.12, out * ww * 0.26);
        spin.add(lug);
      }
      var disc = new THREE.Mesh(discGeo, discMat);
      disc.position.z = -out * ww * 0.16;
      spin.add(disc);

      var cal = new THREE.Mesh(calGeo, accent2Mat);
      cal.position.set(-wr * 0.32, wr * 0.3, -out * ww * 0.16);
      g.add(cal);

      return { group: g, front: isFront, spin: spin, spinAngle: 0, caliper: cal };
    }

    var trackZ = W / 2 - ww / 2 - 0.015;
    var axles = [
      { x: wb / 2, z: trackZ, f: true }, { x: wb / 2, z: -trackZ, f: true },
      { x: -wb / 2, z: trackZ, f: false }, { x: -wb / 2, z: -trackZ, f: false }
    ];
    axles.forEach(function (a) {
      var out = sgn(a.z) || 1;
      var w = makeWheel(a.f, out);
      w.group.position.set(a.x, wr, a.z);
      root.add(w.group);
      wheels.push(w);

      var flare = new THREE.Mesh(
        new THREE.TorusGeometry(wr + 0.06 * sh.flare, 0.06 * sh.flare, 8, 18, Math.PI),
        trimMat
      );
      flare.position.set(a.x, wr, a.z + out * (ww / 2 + 0.02));
      body.add(flare);
    });

    root.traverse(function (o) {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    });

    return {
      spec: spec,
      root: root,
      body: body,
      wheels: wheels,
      tailMat: tailMat,
      lightMat: lightMat,
      glowMat: glowMat,
      spots: spots,
      wheelRadius: d.wr,
      rearAxleLocal: new THREE.Vector3(-d.wb / 2, 0.05, 0)
    };
  }

  /* ---------- 2D icon for menu cards ---------- */
  function drawCarIcon(canvas, spec) {
    var ctx = canvas.getContext('2d');
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    var c = spec.colors, d = spec.dims;
    var s = W / 5.4;
    var ox = W / 2, oy = H * 0.8;
    function P(px, py) { return [ox + px * s, oy - py * s]; }

    var carH = d.wr * 2 + 0.8;
    var hoodY = carH * 0.64, beltY = carH * 0.74, roofY = carH * 0.985;

    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(ox, oy + 4, d.L * s * 0.52, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    /* body side silhouette */
    ctx.beginPath();
    var steps = 24;
    for (var i = 0; i <= steps; i++) {
      var xn = -0.5 + i / steps;
      var deckY = (xn < -0.38) ? hoodY * 0.9 : (xn > 0.3 ? hoodY : beltY);
      if (xn < -0.44) deckY = hoodY * 0.8;
      if (xn > 0.44) deckY = hoodY * 0.76;
      var q = P(xn * d.L, deckY);
      if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
    }
    var bq = P(0.5 * d.L, carH * 0.16);
    ctx.lineTo(bq[0], bq[1]);
    var bq2 = P(-0.5 * d.L, carH * 0.16);
    ctx.lineTo(bq2[0], bq2[1]);
    ctx.closePath();
    ctx.fillStyle = '#' + c.body.toString(16).padStart(6, '0');
    ctx.fill();

    /* greenhouse */
    ctx.beginPath();
    var g1 = P(0.13 * d.L, beltY), g2 = P((0.13 - 0.17) * d.L, roofY),
      g3 = P((-0.28 + 0.11) * d.L, roofY), g4 = P(-0.28 * d.L, beltY);
    ctx.moveTo(g1[0], g1[1]); ctx.lineTo(g2[0], g2[1]);
    ctx.lineTo(g3[0], g3[1]); ctx.lineTo(g4[0], g4[1]);
    ctx.closePath();
    ctx.fillStyle = '#' + c.glass.toString(16).padStart(6, '0');
    ctx.fill();

    ctx.fillStyle = '#' + c.accent1.toString(16).padStart(6, '0');
    var st = P(-1.1, hoodY * 0.95); ctx.fillRect(st[0], st[1], 2.2 * s, 0.11 * s);
    ctx.fillStyle = '#' + c.accent2.toString(16).padStart(6, '0');
    var wg = P(-2.0, roofY * 0.82); ctx.fillRect(wg[0], wg[1], 0.44 * s, 0.06 * s);

    ctx.fillStyle = 'rgba(255,240,200,0.9)';
    var hq = P(0.46 * d.L, hoodY * 0.92);
    ctx.beginPath(); ctx.arc(hq[0], hq[1], Math.max(2, 0.07 * s), 0, Math.PI * 2); ctx.fill();

    [-d.wb / 2, d.wb / 2].forEach(function (wx) {
      var q = P(wx, d.wr);
      ctx.beginPath(); ctx.arc(q[0], q[1], d.wr * s * 1.08, 0, Math.PI * 2);
      ctx.fillStyle = '#141518'; ctx.fill();
      ctx.beginPath(); ctx.arc(q[0], q[1], d.wr * s * 0.62, 0, Math.PI * 2);
      ctx.fillStyle = '#' + c.rim.toString(16).padStart(6, '0'); ctx.fill();
      ctx.beginPath(); ctx.arc(q[0], q[1], d.wr * s * 0.18, 0, Math.PI * 2);
      ctx.fillStyle = '#0e0f12'; ctx.fill();
    });
  }

  global.CARS = CARS;
  global.buildCar = buildCar;
  global.drawCarIcon = drawCarIcon;
})(window);