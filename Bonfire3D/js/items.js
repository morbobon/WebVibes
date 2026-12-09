/* Bonfire3D — ITEMS: fuel definitions and procedural meshes for everything
   the player can toss on the fire. Each def carries burn behaviour (ignition
   delay, burn time, flame/smoke/spark multipliers, mass) and a mesh builder.
   Solids shrink, char and glow as embers while burning; liquids become
   puddle decals; firecrackers fuse then detonate. */
(function () {
  'use strict';

  function rnd(a, b) { return a + Math.random() * (b - a); }

  /* inline SVG wood icons — the 🪵 emoji is too new for many systems */
  var SVG_TWIGS = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<rect x="2" y="9.5" width="18" height="3.2" rx="1.6" fill="#a06c3d" transform="rotate(-9 11 11)"/>' +
    '<rect x="3.5" y="13" width="17" height="2.8" rx="1.4" fill="#7a4f2c" transform="rotate(7 12 14)"/>' +
    '<rect x="4" y="16" width="15" height="2.4" rx="1.2" fill="#8f5f36" transform="rotate(-4 11 17)"/></svg>';
  var SVG_LOG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<rect x="2.5" y="8.6" width="17" height="7" rx="3.5" fill="#8a5a34"/>' +
    '<ellipse cx="19.2" cy="12.1" rx="2.7" ry="3.5" fill="#c89a62"/>' +
    '<ellipse cx="19.2" cy="12.1" rx="1.2" ry="1.7" fill="#8a5a34"/></svg>';
  var SVG_BEAM = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<rect x="1.5" y="8.2" width="20" height="8.4" rx="4.2" fill="#7c4f2a"/>' +
    '<ellipse cx="20.2" cy="12.4" rx="3" ry="4.2" fill="#c89a62"/>' +
    '<ellipse cx="20.2" cy="12.4" rx="1.4" ry="2.1" fill="#7c4f2a"/></svg>';
  var SVG_POWDER = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<path d="M4 19c1-4.5 4-6.5 8-6.5s7 2 8 6.5z" fill="#3a3a40"/>' +
    '<circle cx="15" cy="8.5" r="1.1" fill="#ffb347"/><circle cx="18" cy="5.5" r="0.8" fill="#ff8c42"/>' +
    '<circle cx="12" cy="6" r="0.7" fill="#ffd166"/></svg>';
  var SVG_PAPER = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="8" fill="#e6e0d2"/>' +
    '<path d="M7 9l4 3-2 4M13 6l1 5 4 1M9 16l4-1" stroke="#b5ae9e" fill="none" stroke-width="1"/></svg>';
  var SVG_CHARCOAL = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<path d="M5 15l3-7 6-2 5 4-2 6-8 2z" fill="#1b1815"/>' +
    '<path d="M9 10l3 2 3-1" stroke="#4a443c" fill="none" stroke-width="1"/>' +
    '<circle cx="15.5" cy="15" r="1" fill="#ff6a2a"/></svg>';
  var SVG_SPIRIT = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    '<path d="M10 3h4v5l4 8a3 3 0 0 1-3 4H9a3 3 0 0 1-3-4l4-8z" fill="#dfe8f2" opacity="0.9"/>' +
    '<path d="M12 8c1.5 2 2 3 2 4a2 2 0 1 1-4 0c0-1 .5-2 2-4z" fill="#5aa7ff"/></svg>';

  /* Wobble vertices with a smooth function of position rather than random
     per-vertex offsets: coincident vertices (cylinder cap/side seams, the
     wrap seam, non-indexed icosahedron corners) get identical offsets, so
     the mesh stays watertight — random jitter tore holes you could see
     straight through the logs */
  function jitterGeometry(geo, amount) {
    var pos = geo.attributes.position;
    var p1 = rnd(0, 6.283), p2 = rnd(0, 6.283), p3 = rnd(0, 6.283);
    function w(x, y, z, f, p) {
      return Math.sin(x * f + p) * 0.5 + Math.sin(y * f * 1.63 + p * 1.7) * 0.3 +
        Math.sin((x + z) * f * 0.71 + p * 2.3) * 0.45;
    }
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      pos.setXYZ(i,
        x + w(x, y, z, 9.3, p1) * amount,
        y + w(x, y, z, 7.7, p2) * amount * 0.6,
        z + w(x, y, z, 8.4, p3) * amount);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  }

  /* Charring: every wood material carries an ember-crack emissive map —
     black crust stays dark while the crack network glows red as char
     climbs. applyChar drives emissiveIntensity; at char 0 it stays 0, so
     unlit wood never gets the old yellow wash. */
  function emberMat(opts) {
    opts.emissive = 0xff4a10;
    opts.emissiveMap = TEX.emberVeins();
    opts.emissiveIntensity = 0;
    return new THREE.MeshStandardMaterial(opts);
  }

  function barkMaterial() {
    return emberMat({
      map: TEX.bark(),
      normalMap: TEX.barkNormal(),
      normalScale: new THREE.Vector2(0.6, 0.6),
      color: 0x7d6547,
      roughness: 0.92,
      metalness: 0
    });
  }

  function endMaterial() {
    return emberMat({
      map: TEX.barkEnd(),
      color: 0xa8876a,
      roughness: 0.85,
      metalness: 0
    });
  }

  /* ------------------------------------------------------------- builders */

  function buildKindling() {
    var g = new THREE.Group();
    var n = 3;
    for (var i = 0; i < n; i++) {
      var len = rnd(0.45, 0.7), r = rnd(0.014, 0.022);
      var geo = jitterGeometry(new THREE.CylinderGeometry(r * 0.8, r, len, 6, 2), 0.008);
      var m = new THREE.Mesh(geo, barkMaterial());
      m.rotation.z = Math.PI / 2 + rnd(-0.25, 0.25);
      m.rotation.y = rnd(0, 6.283);
      m.position.set(rnd(-0.08, 0.08), r + rnd(0, 0.05), rnd(-0.08, 0.08));
      g.add(m);
    }
    return { group: g, radius: 0.09, length: 0.6, restY: 0.02, mats: collectMats(g) };
  }

  function buildLog() {
    var len = rnd(0.95, 1.25), r = rnd(0.075, 0.105);
    var geo = jitterGeometry(new THREE.CylinderGeometry(r * 0.92, r * 1.08, len, 9, 4), 0.016);
    var mesh = new THREE.Mesh(geo, [barkMaterial(), endMaterial(), endMaterial()]);
    mesh.rotation.z = Math.PI / 2;
    var g = new THREE.Group();
    g.add(mesh);
    return { group: g, radius: r * 1.35, length: len, restY: r, mats: collectMats(g) };
  }

  function buildBeam() {
    var len = rnd(1.5, 1.85), r = rnd(0.14, 0.18);
    var geo = jitterGeometry(new THREE.CylinderGeometry(r * 0.88, r * 1.1, len, 10, 6), 0.03);
    var mesh = new THREE.Mesh(geo, [barkMaterial(), endMaterial(), endMaterial()]);
    mesh.rotation.z = Math.PI / 2;
    var g = new THREE.Group();
    g.add(mesh);
    /* branch stubs + knot for silhouette interest */
    for (var i = 0; i < 2; i++) {
      var bl = rnd(0.18, 0.3);
      var stub = new THREE.Mesh(
        jitterGeometry(new THREE.CylinderGeometry(0.02, 0.035, bl, 6, 2), 0.01),
        barkMaterial());
      stub.position.set(rnd(-len * 0.35, len * 0.35), r * 0.55, rnd(-0.05, 0.05));
      stub.rotation.z = rnd(-0.9, 0.9);
      stub.rotation.x = rnd(-0.4, 0.4);
      g.add(stub);
    }
    var knot = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.42, 1), barkMaterial());
    knot.position.set(rnd(-len * 0.3, len * 0.3), r * 0.75, rnd(-r * 0.4, r * 0.4));
    g.add(knot);
    return { group: g, radius: r * 1.5, length: len, restY: r, mats: collectMats(g) };
  }

  function buildPlastic() {
    /* outer group is free for the game to rotate; the bottle itself lies
       on its side inside an inner group */
    var g = new THREE.Group();
    var inner = new THREE.Group();
    /* bottle via lathe profile */
    var pts = [];
    var profile = [
      [0.004, 0], [0.085, 0], [0.095, 0.02], [0.095, 0.20],
      [0.062, 0.27], [0.034, 0.30], [0.032, 0.345], [0.042, 0.36], [0.004, 0.372]
    ];
    for (var i = 0; i < profile.length; i++) {
      pts.push(new THREE.Vector2(profile[i][0], profile[i][1]));
    }
    var body = new THREE.Mesh(
      new THREE.LatheGeometry(pts, 14),
      new THREE.MeshStandardMaterial({
        color: 0xbfd8e6, roughness: 0.18, metalness: 0.05,
        transparent: true, opacity: 0.55, side: THREE.DoubleSide
      }));
    inner.add(body);
    var cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.036, 0.03, 10),
      new THREE.MeshStandardMaterial({ color: 0xd23b2f, roughness: 0.5 }));
    cap.position.y = 0.372;
    inner.add(cap);
    inner.rotation.z = Math.PI / 2 + rnd(-0.4, 0.4);
    inner.rotation.y = rnd(0, 6.283);
    inner.position.y = 0.095;
    g.add(inner);
    return { group: g, radius: 0.12, length: 0.37, restY: 0.095, mats: collectMats(g), melt: true };
  }

  function buildCrackers() {
    var g = new THREE.Group();
    var redMat = new THREE.MeshStandardMaterial({ color: 0xc92a1c, roughness: 0.45 });
    var bandMat = new THREE.MeshStandardMaterial({ color: 0xf0e6d2, roughness: 0.6 });
    var fuseMat = new THREE.MeshStandardMaterial({ color: 0x8a7a58, roughness: 0.9 });
    for (var i = 0; i < 3; i++) {
      var stick = new THREE.Group();
      var body = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.15, 7), redMat);
      stick.add(body);
      var band = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.03, 7), bandMat);
      band.position.y = 0.04;
      stick.add(band);
      stick.rotation.z = Math.PI / 2;
      stick.rotation.y = rnd(-0.3, 0.3);
      stick.position.set(rnd(-0.02, 0.02), 0.021 + i * 0.004, rnd(-0.03, 0.03));
      g.add(stick);
    }
    /* fuse on top stick */
    var fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.08, 5), fuseMat);
    fuse.position.set(0.10, 0.05, 0);
    fuse.rotation.z = -0.9;
    g.add(fuse);
    return {
      group: g, radius: 0.1, length: 0.18, restY: 0.012, mats: collectMats(g),
      fuseTip: new THREE.Vector3(0.135, 0.085, 0)
    };
  }

  function collectMats(group) {
    var mats = [];
    group.traverse(function (o) {
      if (o.material) {
        var list = Array.isArray(o.material) ? o.material : [o.material];
        for (var i = 0; i < list.length; i++) {
          if (mats.indexOf(list[i]) < 0) {
            list[i].userData.baseColor = list[i].color ? list[i].color.clone() : null;
            mats.push(list[i]);
          }
        }
      }
    });
    return mats;
  }

  var BUILDERS = {
    kindling: buildKindling,
    log: buildLog,
    beam: buildBeam,
    plastic: buildPlastic,
    firecracker: buildCrackers,
    powder: buildPowder,
    paper: buildPaper,
    charcoal: buildCharcoal
  };

  /* ------------------------------------------------------------- puddles */

  function makePuddle(kind) {
    var r = kind === 'gasoline' ? rnd(0.95, 1.25) : rnd(0.8, 1.05);
    var geo = new THREE.CircleGeometry(r, 26);
    /* irregular edge */
    var pos = geo.attributes.position;
    for (var i = 1; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i);
      var d = Math.sqrt(x * x + y * y);
      if (d > 0.001) {
        var k = 1 + (Math.random() - 0.5) * 0.35;
        pos.setXY(i, x * k, y * k);
      }
    }
    pos.needsUpdate = true;
    var mat = new THREE.MeshStandardMaterial({
      color: kind === 'gasoline' ? 0x171006 : 0x0a0a0e,
      roughness: kind === 'gasoline' ? 0.32 : 0.22,
      metalness: 0.15,
      transparent: true,
      opacity: 0.92,
      depthWrite: false
    });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.015;
    mesh.renderOrder = 3;
    return { mesh: mesh, radius: r };
  }

  /* jerrycan shown briefly while pouring */
  function buildCan(color) {
    var g = new THREE.Group();
    var bodyMat = new THREE.MeshStandardMaterial({ color: color || 0xb3202a, roughness: 0.42, metalness: 0.25 });
    var body = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.32, 0.15), bodyMat);
    g.add(body);
    var spout = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.14, 8),
      new THREE.MeshStandardMaterial({ color: 0x8f1a22, roughness: 0.5 }));
    spout.position.set(0.09, 0.2, 0);
    spout.rotation.z = -0.7;
    g.add(spout);
    var cap = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.03, 8),
      new THREE.MeshStandardMaterial({ color: 0x333333, roughness: 0.6 }));
    cap.position.set(-0.07, 0.175, 0);
    g.add(cap);
    return g;
  }

  function buildPowder() {
    var g = new THREE.Group();
    var mat = new THREE.MeshStandardMaterial({ color: 0x33333a, roughness: 1 });
    for (var i = 0; i < 3; i++) {
      var r = rnd(0.07, 0.12);
      var mound = new THREE.Mesh(jitterGeometry(new THREE.IcosahedronGeometry(r, 1), 0.02), mat);
      mound.position.set(rnd(-0.08, 0.08), r * 0.3, rnd(-0.08, 0.08));
      mound.scale.y = 0.4;
      g.add(mound);
    }
    return { group: g, radius: 0.16, length: 0.24, restY: 0.01, mats: collectMats(g) };
  }

  function buildPaper() {
    var g = new THREE.Group();
    var mat = new THREE.MeshStandardMaterial({ color: 0xded8ca, roughness: 0.9 });
    for (var i = 0; i < 3; i++) {
      var r = rnd(0.06, 0.1);
      var ball = new THREE.Mesh(jitterGeometry(new THREE.IcosahedronGeometry(r, 1), r * 0.45), mat);
      ball.position.set(rnd(-0.1, 0.1), r * 0.8, rnd(-0.1, 0.1));
      ball.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      g.add(ball);
    }
    return { group: g, radius: 0.14, length: 0.24, restY: 0.02, mats: collectMats(g) };
  }

  function buildCharcoal() {
    var g = new THREE.Group();
    /* charcoal is pre-charred wood: the ember veins glow from the start */
    var mat = emberMat({
      color: 0x171411, roughness: 0.55, metalness: 0.15
    });
    for (var i = 0; i < 3; i++) {
      var r = rnd(0.06, 0.1);
      var lump = new THREE.Mesh(jitterGeometry(new THREE.IcosahedronGeometry(r, 0), r * 0.3), mat);
      lump.position.set(rnd(-0.1, 0.1), r * 0.7, rnd(-0.1, 0.1));
      lump.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      g.add(lump);
    }
    return { group: g, radius: 0.14, length: 0.26, restY: 0.02, mats: collectMats(g) };
  }

  /* ------------------------------------------------------------ defs table */

  var DEFS = {
    kindling: {
      label: 'Kindling', icon: SVG_TWIGS, key: '1',
      ignite: [2.5, 5], burnTime: 9, fuel: 1.0, mass: 0.35, teepee: true, ca: true,
      /* [rate, lift, spread, rise]: vapour given off per second, how far it
         rises above the surface, spawn spread and its upward speed */
      evap: [0.5, 0.12, 0.3, 0.3],
      flameMul: 0.65, smokeMul: 0.55, sparkMul: 0.7,
      tip: 'twigs — catches quickly, burns fast'
    },
    log: {
      label: 'Split log', icon: SVG_LOG, key: '2',
      ignite: [6, 10], burnTime: 26, fuel: 3.2, mass: 1.6, teepee: true, ca: true,
      evap: [0.45, 0.15, 0.35, 0.3],
      flameMul: 1.0, smokeMul: 0.8, sparkMul: 0.9,
      tip: 'splits kindling after a while'
    },
    beam: {
      label: 'Oak beam', icon: SVG_BEAM, key: '3',
      ignite: [11, 18], burnTime: 55, fuel: 9.0, mass: 6.0, teepee: true, ca: true,
      evap: [0.4, 0.18, 0.4, 0.35],
      flameMul: 1.7, smokeMul: 1.0, sparkMul: 1.2,
      tip: 'slow to catch, a roaring blaze once lit'
    },
    plastic: {
      label: 'Plastic', icon: '\u{1F9F4}', key: '4',
      ignite: [3, 6], burnTime: 11, fuel: 0.8, mass: 0.2,
      evap: [1.1, 0.3, 0.3, 0.55],
      flameMul: 0.85, smokeMul: 2.4, sparkMul: 0.04,
      melt: true, tip: 'melts and burns hot — thick black smoke'
    },
    gasoline: {
      label: 'Gasoline', icon: '\u{26FD}', key: '5',
      liquid: true, ignite: [0.15, 0.4], burnTime: 4.5, fuel: 1.6, mass: 0,
      evap: [3.0, 1.5, 0.9, 1.8],
      flameMul: 2.3, smokeMul: 0.35, sparkMul: 0.15,
      surge: 1.7, surgeDecay: 2.0, tip: 'instant WHOOSH — brief, furious flare'
    },
    oil: {
      label: 'Oil', icon: '\u{1F6E2}', key: '6',
      liquid: true, ignite: [1.6, 3.0], burnTime: 13, fuel: 2.6, mass: 0,
      evap: [0.9, 0.7, 0.6, 0.8],
      flameMul: 1.25, smokeMul: 2.9, sparkMul: 0.05,
      surge: 0.7, surgeDecay: 5.0, tip: 'smoulders first, then a dirty steady burn'
    },
    firecracker: {
      label: 'Firecrackers', icon: '\u{1F9E8}', key: '7',
      fuse: [1.3, 2.3], fuel: 0, mass: 0.05,
      evap: [0.2, 0.25, 0.2, 0.4],
      flameMul: 0, smokeMul: 0.3, sparkMul: 0,
      tip: 'fuse hisses… BANG!'
    },
    powder: {
      label: 'Gunpowder', icon: SVG_POWDER, key: '8',
      /* ignite ≈ 0: powder goes off the instant anything reaches it, and
         the whole pile ignites on the same frame */
      ignite: [0, 0.02], burnTime: 1.3, fuel: 0.5, mass: 0.1,
      evap: [1.4, 0.03, 0.7, 0.02],
      flameMul: 0.5, smokeMul: 0.4, sparkMul: 2.2,
      powder: true, noCoal: true,
      tip: 'ignites instantly — chain-detonates nearby powder'
    },
    paper: {
      label: 'Paper', icon: SVG_PAPER, key: '9',
      ignite: [1, 2.5], burnTime: 7, fuel: 0.5, mass: 0.15, ca: true,
      evap: [0.8, 0.25, 0.3, 0.5],
      flameMul: 1.15, smokeMul: 0.5, sparkMul: 0.1,
      noCoal: true, tip: 'flares bright and burns away to nothing'
    },
    charcoal: {
      label: 'Charcoal', icon: SVG_CHARCOAL, key: '0',
      ignite: [4, 8], burnTime: 45, fuel: 3.0, mass: 1.2, ca: true,
      evap: [0.15, 0.1, 0.25, 0.15],
      flameMul: 0.35, smokeMul: 0.25, sparkMul: 1.7,
      emberGlow: 2.2, coalLife: [40, 70],
      tip: 'hard to light, glows for ages with little flame'
    },
    spirit: {
      label: 'Spirit', icon: SVG_SPIRIT, key: 'E',
      liquid: true, ignite: [0.5, 1.2], burnTime: 7, fuel: 1.2, mass: 0,
      evap: [1.2, 1.1, 0.6, 1.3],
      flameMul: 1.5, smokeMul: 0.15, sparkMul: 0.04,
      blue: true, surge: 0.9, surgeDecay: 2.5,
      tip: 'pale blue flame, almost no smoke'
    }
  };

  var ORDER = ['kindling', 'log', 'beam', 'plastic', 'gasoline', 'oil',
    'firecracker', 'powder', 'paper', 'charcoal', 'spirit'];

  window.ITEMS = {
    DEFS: DEFS,
    ORDER: ORDER,
    build: function (type) {
      var b = BUILDERS[type];
      return b ? b() : null;
    },
    makePuddle: makePuddle,
    buildCan: buildCan,
    rnd: rnd
  };
})();
