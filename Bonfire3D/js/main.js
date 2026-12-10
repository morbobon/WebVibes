/* Bonfire3D — main: scene, night world, orbit camera, the burn simulation
   (tossing, ignition delays, charring, shrinking, coals, ash), fire intensity
   aggregation, flickering light, UI and the frame loop. */
(function () {
  'use strict';

  var DEFS = window.ITEMS.DEFS;
  var ORDER = window.ITEMS.ORDER;

  function rnd(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* ------------------------------------------------------------- renderer */

  var canvas = document.getElementById('scene');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x04070c);
  scene.fog = new THREE.FogExp2(0x081018, 0.05);

  var camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 160);

  /* SSAO post-chain (toggleable from the settings panel) */
  var ssao = window.MiniSSAO ? new window.MiniSSAO(renderer, scene, camera) : null;
  if (ssao) ssao.setSize(window.innerWidth, window.innerHeight);

  /* --------------------------------------------------------------- world */

  /* environment: displaced terrain, sky dome, stars, tree line, rocks, litter */
  var env = window.Env.build(scene);

  /* warm light bleed pooled on the ground around the pit */
  var bleed = new THREE.Mesh(
    new THREE.PlaneGeometry(7, 7),
    new THREE.MeshBasicMaterial({
      map: TEX.ringGlow(), color: 0xff6a26, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0
    }));
  bleed.rotation.x = -Math.PI / 2;
  bleed.position.y = 0.03;
  bleed.renderOrder = 8;
  bleed.layers.set(1);
  scene.add(bleed);

  /* Dark history scorch: the shadow spot under the fire — near-black
     charcoal dust that deepens with every fire that burns here (driven in
     updateFire, capped inside the stone ring). Basic material — the
     standard variant silently never draws over the ground */
  var ashPile = new THREE.Mesh(
    new THREE.CircleGeometry(1, 32),
    new THREE.MeshBasicMaterial({
      map: TEX.ash(), color: 0x0c0906, transparent: true, opacity: 0.6,
      depthWrite: false
    }));
  ashPile.rotation.x = -Math.PI / 2;
  ashPile.position.set(0.08, 0.045, 0.05);
  ashPile.renderOrder = 4;
  scene.add(ashPile);

  /* Red-hot ground core: additive glow hugging the coal bed while wood
     burns, like the reference pile's glowing ground between the logs */
  var coreGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, 2.4),
    new THREE.MeshBasicMaterial({
      map: TEX.glow(), color: 0xff2600, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0
    }));
  coreGlow.rotation.x = -Math.PI / 2;
  coreGlow.position.y = 0.035;
  coreGlow.renderOrder = 6;
  coreGlow.layers.set(1);
  scene.add(coreGlow);

  /* char-coal bed under the fire: a dense crust of rounded char chunks —
     dark crust crossed by glowing fissures — sitting in a continuous ember
     glow, so the gaps between chunks read as hot seams like a real coal
     bed. Wakes with the wood fire, climbs as heat rises, and flattens,
     greys and fades as the fire dies */
  var bed = new THREE.Group();
  var bedChunks = [];
  var bedGlowPlane = null;
  (function buildBed() {
    bedGlowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: TEX.glow(), color: 0xff5510, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0
      }));
    bedGlowPlane.rotation.x = -Math.PI / 2;
    bedGlowPlane.position.y = 0.02;
    bedGlowPlane.renderOrder = 3;
    bedGlowPlane.layers.set(1);
    bed.add(bedGlowPlane);
    var geo = new THREE.IcosahedronGeometry(1, 1);
    for (var i = 0; i < 60; i++) {
      var m = new THREE.MeshStandardMaterial({
        color: 0x241206, roughness: 0.9, flatShading: true,
        emissive: 0xff5a00, emissiveMap: TEX.emberVeins(),
        emissiveIntensity: 0,
        transparent: true, opacity: 0
      });
      var chunk = new THREE.Mesh(geo, m);
      var a = rnd(0, 6.283), d = Math.sqrt(Math.random()) * 0.9;
      var s = rnd(0.04, 0.09);
      /* half-sunk and packed close so they read as a crust, not tokens */
      chunk.position.set(Math.cos(a) * d, s * rnd(0.2, 0.45), Math.sin(a) * d);
      chunk.scale.set(s * rnd(0.9, 1.5), s * rnd(0.5, 0.8), s * rnd(0.9, 1.5));
      chunk.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
      bed.add(chunk);
      bedChunks.push({ mesh: chunk, mat: m, seed: rnd(0, 10) });
    }
    bed.visible = false;
    scene.add(bed);
  })();
  var bedGlow = 0;
  var lastWoodHeat = 0;   /* wood-only heat, set by updateBed each frame */
  var coreAcc = 0;
  /* scorch history starts pre-used — the pit has seen fires before — and
     deepens with every burn (R resets it back to this baseline) */
  var scorchAmount = 0.55;

  /* lights */
  scene.add(new THREE.HemisphereLight(0x1c2a40, 0x05060a, 0.34));
  var rim = new THREE.DirectionalLight(0x2a3a55, 0.22);
  rim.position.set(-5, 7, -4);
  scene.add(rim);
  var fireLight = new THREE.PointLight(0xff8a3c, 1.4, 8, 1.6);
  fireLight.position.set(0, 0.9, 0);
  scene.add(fireLight);
  var fireWide = new THREE.PointLight(0xff5a1e, 0.55, 8, 1.8);
  fireWide.position.set(0, 0.35, 0);
  scene.add(fireWide);
  /* low red light in the coal bed: glows under the logs and through the
     gaps of the stack */
  var emberLight = new THREE.PointLight(0xff2e06, 0, 4.0, 2);
  emberLight.position.set(0, 0.24, 0);
  scene.add(emberLight);
  /* tight red core light: the pit floor and the log ends nearest the
     ground read red-hot while wood burns (driven by wood heat, not the
     global fire intensity) */
  var coreLight = new THREE.PointLight(0xff2200, 0, 2.8, 2);
  coreLight.position.set(0, 0.13, 0);
  scene.add(coreLight);
  var _tint = new THREE.Color();
  var _FIRE_COOL = new THREE.Color(1.0, 0.34, 0.08),
      _FIRE_HOT = new THREE.Color(0.72, 0.84, 1.0);
  var _FIREW_COOL = new THREE.Color(1.0, 0.20, 0.04),
      _FIREW_HOT = new THREE.Color(0.55, 0.72, 1.0);

  /* simulation settings (driven by the settings panel sliders) */
  var SETTINGS = {
    count: 36, opacity: 0.22,  /* particle-count multiplier, sprite opacity */
    pSize: 1.35, power: 1.25, smokeCount: 600, sparks: 0.05,
    coreCount: 50, spread: 1,  /* low core licks; column centre bias */
    smokeSize: 5.45, smokeOpacity: 0.2,  /* smoke size/opacity, independent of flame */
    pLife: 1.3, smokeLife: 1.65,  /* particle lifespan multipliers */
    evapFluct: 9.85, evapPeriod: 0.5,  /* fuel-fluctuation amplitude + period */
    wind: 0, glow: 0.5, autoRotate: true, ao: true, aoStrength: 2.2,
    autoLight: false,  /* newly added fuel catches on sight */
    flameScale: 0.25,  /* 0.25..10 — stretches the flame column */
    burnScale: 18.25,  /* 0.02..1000 — multiplies every fuel's burn time */
    temp: 1.1,         /* 0..2 — flame colour temperature / transition timing */
    exposure: 0.95     /* 0.3..2 — global image exposure */
  };

  /* fire particles */
  var fx = new window.FireFX(scene, SETTINGS);
  var field = new window.FireField(fx);

  /* AO split: everything transparent or additively blended (fire, sparks,
     smoke, glow, stars, decals) moves to layer 1 so the SSAO composite —
     which only sees the solid pass — can never darken the fire. */
  scene.traverse(function (o) {
    if (!o.material) return;
    var list = Array.isArray(o.material) ? o.material : [o.material];
    for (var i = 0; i < list.length; i++) {
      if (list[i].transparent || list[i].blending !== THREE.NormalBlending) {
        o.layers.set(1);
        return;
      }
    }
  });

  /* ------------------------------------------------------------ orbit cam */

  var orbit = {
    target: new THREE.Vector3(0, 1.25, 0),
    az: 0.65, pol: 1.22, rad: 8.0,
    tAz: 0.65, tPol: 1.22, tRad: 8.0,
    minRad: 3.4, maxRad: 16,
    minPol: 0.32, maxPol: 1.52,
    autoRotate: true,
    pointers: {},
    pinchDist: 0
  };

  function applyOrbit(dt) {
    if (orbit.autoRotate) orbit.tAz += 0.055 * dt;
    var k = 1 - Math.exp(-dt * 9);
    orbit.az += (orbit.tAz - orbit.az) * k;
    orbit.pol += (orbit.tPol - orbit.pol) * k;
    orbit.rad += (orbit.tRad - orbit.rad) * k;
    camera.position.set(
      orbit.target.x + orbit.rad * Math.sin(orbit.pol) * Math.cos(orbit.az),
      orbit.target.y + orbit.rad * Math.cos(orbit.pol),
      orbit.target.z + orbit.rad * Math.sin(orbit.pol) * Math.sin(orbit.az));
    camera.lookAt(orbit.target);
  }

  canvas.addEventListener('pointerdown', function (e) {
    orbit.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    canvas.classList.add('dragging');
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    orbit.autoRotate = false;
    audio.init();
    var ids = Object.keys(orbit.pointers);
    if (ids.length === 2) {
      var p1 = orbit.pointers[ids[0]], p2 = orbit.pointers[ids[1]];
      orbit.pinchDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    var p = orbit.pointers[e.pointerId];
    if (!p) return;
    var ids = Object.keys(orbit.pointers);
    if (ids.length === 1) {
      orbit.tAz -= (e.clientX - p.x) * 0.0052;
      orbit.tPol = clamp(orbit.tPol - (e.clientY - p.y) * 0.0042, orbit.minPol, orbit.maxPol);
    }
    p.x = e.clientX; p.y = e.clientY;
    if (ids.length === 2) {
      var p1 = orbit.pointers[ids[0]], p2 = orbit.pointers[ids[1]];
      var d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      if (orbit.pinchDist > 0) {
        orbit.tRad = clamp(orbit.tRad * (orbit.pinchDist / Math.max(1, d)), orbit.minRad, orbit.maxRad);
      }
      orbit.pinchDist = d;
    }
  });
  function endPointer(e) {
    delete orbit.pointers[e.pointerId];
    if (Object.keys(orbit.pointers).length === 0) canvas.classList.remove('dragging');
    orbit.pinchDist = 0;
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    orbit.autoRotate = false;
    orbit.tRad = clamp(orbit.tRad * Math.exp(e.deltaY * 0.0011), orbit.minRad, orbit.maxRad);
  }, { passive: false });

  /* ---------------------------------------------------------- sim state */

  var audio = new window.FireAudio();
  var items = [];      // every added thing (solid, liquid, firecracker)
  var coals = [];      // glowing coal meshes
  var surges = [];     // transient intensity boosts {v, decay}
  var flashes = [];    // explosion flash sprites
  var simTime = 0;
  var intensity = 0.3;
  var bedAcc = 0;
  var coalSparkAcc = 0;
  var emberAcc = 0;
  var deadTimer = 0;

  var CHAR_COLOR = new THREE.Color(0x100a07);
  var COOL_COLOR = new THREE.Color(0x35322d);

  function flameHeight() { return (0.7 + intensity * 1.05) * (SETTINGS.flameScale || 1); }

  /* emission throttle: as a pool nears saturation the spawn rate backs off so
     particles die of old age instead of being recycled mid-flight by the ring
     cursor, which pops visibly and hides what the particle-count slider is
     doing */
  function headroom(pool) {
    var f = pool.count / pool.max;
    return f < 0.65 ? 1 : Math.max(0.12, 1 - (f - 0.65) * 2.5);
  }

  /* ------------------------------------------------------------- items */

  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  var _teepeeN = 0;
  var _XAXIS = new THREE.Vector3(1, 0, 0);

  function restPose(type) {
    var a = rnd(0, Math.PI * 2), d = rnd(0.08, 0.72);
    return {
      /* wood leans into the teepee stack; everything else lies flat */
      teepee: !!(type && DEFS[type] && DEFS[type].teepee),
      pos: null, quat: null,
      x: Math.cos(a) * d, z: Math.sin(a) * d,
      yaw: a, tilt: rnd(-0.14, 0.14)
    };
  }

  /* finalize the pose once the mesh exists: the teepee leans each log from a
     base on the ground ring toward a shared apex above the coal bed */
  function finishPose(item) {
    var r = item.rest, b = item.built;
    if (!b) return;
    if (r.teepee) {
      var a = _teepeeN * 2.399963 + rnd(-0.3, 0.3);
      _teepeeN++;
      var L = b.length, rad = b.radius;
      /* a physically plausible cone: every piece aims its tip at one shared
         apex region above the coal bed, so the tips cross and lean on each
         other instead of hovering at random heights. The elevation comes
         from the piece's own length (short pieces steeper, beams shallow),
         and the base ring from where that length actually reaches the apex,
         clamped wide enough that nothing stands near-vertical. */
      var H = 0.5 + rad * 2.2 + rnd(-0.05, 0.05);
      /* elevation capped below vertical: short pieces stay a plausible
         leaning cone instead of becoming near-vertical struts */
      var s = clamp(H / L, 0.4, 0.78);
      var E = Math.asin(s);
      var Rb = clamp(L * Math.cos(E) + rnd(-0.12, 0.12), 0.34, 1.6);
      var ca = Math.cos(a), sa = Math.sin(a);
      var dir = new THREE.Vector3(-ca * Math.cos(E), Math.sin(E), -sa * Math.cos(E));
      /* sink the axis base so the lowest rim of the tilted log (rad*cos(E)
         below the base point) just kisses the ground — no floating logs */
      var base = new THREE.Vector3(ca * Rb, rad * (Math.cos(E) - 0.08), sa * Rb);
      r.pos = base.clone().addScaledVector(dir, L / 2);
      r.quat = new THREE.Quaternion().setFromUnitVectors(_XAXIS, dir);
      r.x = base.x; r.z = base.z; r.yaw = a;
    } else {
      r.pos = new THREE.Vector3(r.x, b.restY, r.z);
      r.quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r.yaw, 0));
    }
    /* seat on the ground with the mesh's true bounds: whatever the tilt,
       radius or vertex wobble, drop the lowest point to a hair below y=0
       so the log can never float above the coal bed */
    item.group.position.copy(r.pos);
    item.group.quaternion.copy(r.quat);
    item.group.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(item.group);
    r.pos.y -= box.min.y + 0.012;
    item.group.position.copy(r.pos);
  }

  function addItem(type, opts) {
    opts = opts || {};
    if (items.length >= 42) {
      toast('The pile is stacked — let it burn!');
      return null;
    }
    var def = DEFS[type];
    var item = {
      type: type, def: def,
      state: 'toss',
      fuel: def.fuel, fuel0: def.fuel,
      char: 0,
      flameAcc: 0, sparkAcc: 0, smokeAcc: 0, flakeAcc: 0, flashAcc: 0,
      jolt: 0, dieT: 0,
      fuseT: 0,
      built: null, group: null, puddle: null, can: null,
      rest: restPose(type),
      toss: null
    };

    if (def.liquid) {
      item.puddle = window.ITEMS.makePuddle(type);
      item.puddle.mesh.scale.setScalar(0.12);
      scene.add(item.puddle.mesh);
      item.state = opts.instant ? 'wait' : 'pour';
      item.pourT = 0;
      if (opts.instant) {
        item.puddle.mesh.scale.setScalar(1);
      } else {
        item.can = window.ITEMS.buildCan(type === 'spirit' ? 0xc9d2da : 0xb3202a);
        item.can.position.set(0.82, 1.55, 0.28);
        scene.add(item.can);
        audio.pour(0.85);
      }
    } else {
      item.built = window.ITEMS.build(type);
      item.group = item.built.group;
      scene.add(item.group);
      finishPose(item);
      if (opts.instant) {
        item.group.position.copy(item.rest.pos);
        item.group.quaternion.copy(item.rest.quat);
        item.state = 'wait';
        if (opts.burning) {
          item.state = 'burn';
          item.char = opts.char || 0;
          item.fuel = def.fuel * (1 - item.char);
          applyChar(item);
        }
      } else {
        var az = orbit.az;
        item.toss = {
          t: 0, dur: 0.55,
          from: new THREE.Vector3(Math.cos(az) * 3.6, 2.7, Math.sin(az) * 3.6),
          to: item.rest.pos.clone(),
          arc: rnd(1.1, 1.7),
          spin: new THREE.Vector3(rnd(-6, 6), rnd(-6, 6), rnd(-6, 6))
        };
        item.group.position.copy(item.toss.from);
      }
    }

    /* autolight: freshly added fuel catches on sight instead of waiting
       out its natural ignition window; explicit unlit (presets) wins */
    item.igniteAt = opts.unlit ? Infinity :
      (SETTINGS.autoLight ? simTime :
        simTime + rnd(def.ignite ? def.ignite[0] : 0, def.ignite ? def.ignite[1] : 0));
    if (def.fuse) {
      item.fuseT = rnd(def.fuse[0], def.fuse[1]);
      item.fuseLeft = item.fuseT;
    }

    items.push(item);

    if (!opts.silent) {
      if (type === 'gasoline') toast('Gasoline poured — it will whoosh in a heartbeat!');
      else if (type === 'oil') toast('Oil slick added — it smoulders, then burns dirty.');
      else if (type === 'firecracker') toast('Firecracker fuse lit…');
      else if (type === 'powder') toast('Gunpowder spilled — mind the chain reaction.');
      else if (type === 'paper') toast('Paper tossed — it will flare fast.');
      else if (type === 'charcoal') toast('Charcoal on the pile — slow to catch, long glow.');
      else if (type === 'spirit') toast('Spirit poured — blue flame incoming.');
      else if (def.ignite) toast(def.label + ' on the pile — catches fire in ~' +
        Math.round((def.ignite[0] + def.ignite[1]) / 2) + 's');
    }
    return item;
  }

  function removeItem(item) {
    if (item.group) scene.remove(item.group);
    if (item.puddle) scene.remove(item.puddle.mesh);
    if (item.can) scene.remove(item.can);
    var i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
  }

  function ignite(item) {
    var def = item.def;
    /* the catching fuel also ignites vapour hanging around it */
    var ip = item.group ? item.group.position : null;
    igniteVapor(ip ? ip.x : 0, (ip ? ip.y : 0.1) + 0.2, ip ? ip.z : 0, 2.4);
    if (def.liquid) {
      surges.push({ v: def.surge, decay: def.surgeDecay });
      if (item.type === 'gasoline') {
        audio.whoosh();
        fx.sparkBurst(0, 0.4, 0, { count: 26, speed: 4.5, ttl: 1.1, radius: 0.7, up: 1.1 });
        for (var i = 0; i < 10; i++) {
          fx.flamePuff(rnd(-0.6, 0.6), 0.15, rnd(-0.6, 0.6),
            { size: 0.5, speed: 3.4, radius: 0.5, ttl: 0.7 });
        }
        toast('WHOOOSH! The gasoline erupts!');
      } else if (def.blue) {
        audio.crackleBurst(5);
        toast('The spirit catches — a pale blue flame.');
      } else {
        audio.crackleBurst(10);
        audio.whoosh();
        toast('The oil catches — black smoke rolling.');
      }
    } else {
      audio.crackleBurst(8);
      fx.sparkBurst(item.group.position.x, item.built.restY + 0.1, item.group.position.z,
        { count: 7, speed: 2.2, ttl: 0.9 });
    }
    item.state = 'burn';
  }

  /* a flame reaching vapour ignites it in place: the gas bursts into
     flame where it hangs. Returns how much vapour was lit. */
  function igniteVapor(x, y, z, r) {
    var v = fx.vapor, r2 = r * r, lit = 0;
    for (var i = 0; i < v.hi; i++) {
      if (!v.alive[i]) continue;
      var i3 = i * 3;
      var dx = v.pos[i3] - x, dy = v.pos[i3 + 1] - y, dz = v.pos[i3 + 2] - z;
      if (dx * dx + dy * dy + dz * dz < r2) {
        v.alive[i] = 0; v.life[i] = 0; v.count--;
        lit++;
        fx.flamePuff(v.pos[i3], v.pos[i3 + 1], v.pos[i3 + 2],
          { size: 0.22, speed: 2.0, ttl: 0.45, radius: 0.08, spread: 0.5 });
      }
    }
    if (lit) {
      addFlash(x, y + 0.1, z, 0.25, 0.9, 0.16);
      audio.crackleBurst(Math.min(6, 2 + lit * 0.05));
    }
    return lit;
  }

  /* the Light: a small flame at the pit that ignites vapour in the air and
     pulls every fuse nearby forward, keeping the natural stagger so a big
     stack still catches kindling-first and grows */
  function zippo() {
    audio.crackleBurst(4);
    addFlash(0, 0.16, 0, 0.14, 0.45, 0.14);
    fx.flamePuff(0, 0.1, 0, { size: 0.1, speed: 1.1, ttl: 0.3, radius: 0.04, spread: 0.25 });
    var lit = igniteVapor(0, 0.5, 0, 4.5);
    var n = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.state !== 'wait') continue;
      var px = it.group ? it.group.position.x : 0;
      var pz = it.group ? it.group.position.z : 0;
      if (px * px + pz * pz > 20) continue;
      n++;
      if (it.def.powder) {
        /* powder is instantaneous: the whole pile catches on this frame */
        it.igniteAt = simTime;
      } else if (it.def.fuse) {
        it.fuseLeft = Math.min(it.fuseLeft, rnd(0.08, 0.25));
      } else {
        it.igniteAt = Math.min(it.igniteAt,
          simTime + (it.def.ignite ? it.def.ignite[0] * 0.25 : 0.1) + rnd(0, 0.2));
      }
    }
    toast(lit > 0 ? 'Light! ' + lit + ' vapour cloud ignites.' :
      n > 0 ? 'Light! The pile catches.' : 'A flick — nothing close enough to light.');
  }

  /* scene presets: gasoline pool evaporating unlit, bonfires in four sizes
     and a gunpowder mound that detonates the instant it lands */
  var BONFIRES = {
    S:  { kindling: 1, log: 3, beam: 0, coal: 2, twigs: 4, msg: 'Small bonfire stacked.' },
    M:  { kindling: 2, log: 3, beam: 1, coal: 3, twigs: 5, msg: 'Medium bonfire stacked.' },
    L:  { kindling: 3, log: 4, beam: 3, coal: 4, twigs: 6, msg: 'Large bonfire stacked — Light fires it kindling-first.' },
    XL: { kindling: 4, log: 6, beam: 5, coal: 6, twigs: 8, msg: 'Extra-large bonfire stacked — a proper campfire.' }
  };
  function applyPreset(name, tier) {
    resetFire(true);
    var i;
    if (name === 'gasoline') {
      for (i = 0; i < 4; i++) addItem('gasoline', { instant: true, unlit: true, silent: true });
      toast('Gasoline pooled, vapour rising — hit Light.');
    } else if (name === 'bonfire') {
      var b = BONFIRES[tier] || BONFIRES.L;
      for (i = 0; i < b.kindling; i++) addItem('kindling', { instant: true, unlit: true, silent: true });
      for (i = 0; i < b.log; i++) addItem('log', { instant: true, unlit: true, silent: true });
      for (i = 0; i < b.beam; i++) addItem('beam', { instant: true, unlit: true, silent: true });
      for (i = 0; i < b.coal; i++) makeCoal(rnd(-0.4, 0.4), rnd(-0.4, 0.4), rnd(20, 40));
      /* a twig layer lying over the coal bed: at first the bonfire reads
         as kindling on coals, not a bare glowing disc */
      for (i = 0; i < (b.twigs || 6); i++) {
        var tw = addItem('kindling', { instant: true, unlit: true, silent: true });
        if (tw && tw.group) {
          var ta = rnd(0, 6.283), td = Math.sqrt(Math.random()) * 0.38;
          tw.rest.x = Math.cos(ta) * td;
          tw.rest.z = Math.sin(ta) * td;
          tw.rest.yaw = ta;
          finishPose(tw);
          /* rest on the crust: chunk tops sit around 0.03–0.09 */
          tw.rest.pos.y += 0.035 + rnd(0, 0.02);
          tw.group.position.copy(tw.rest.pos);
        }
      }
      toast(b.msg);
    } else if (name === 'powder') {
      /* no unlit flag, no fuse delay: powder's ignite window is ~0, so
         the whole mound catches on the first frame after it lands */
      for (i = 0; i < 10; i++) addItem('powder', { instant: true, silent: true });
      toast('A mound of gunpowder — instantaneous detonation.');
    }
  }

  /* char + glow + shrink for one item */
  function applyChar(item) {
    var def = item.def;
    var char = item.char;
    if (item.built) {
      var mats = item.built.mats;
      /* ember flicker: three incommensurate sines summed and normalised —
         a slow irregular breathe, not the old regular sine pulse that read
         as a lamp being switched on and off */
      var ph = item.rest.yaw * 7;
      var fl = 0.74 + 0.26 * (
        Math.sin(simTime * 1.9 + ph) * 0.5 +
        Math.sin(simTime * 3.13 + ph * 1.7) * 0.3 +
        Math.sin(simTime * 0.73 + ph * 2.6) * 0.45) / 1.25;
      /* embers wake as the char sets in, burn hottest through the middle
         of the burn and crust over only at the very end */
      var glow = Math.pow(clamp(char * 1.8, 0, 1), 1.2) *
        (1 - clamp((char - 0.85) / 0.15, 0, 1)) * fl * (def.emberGlow || 1);
      for (var i = 0; i < mats.length; i++) {
        var m = mats[i];
        if (m.userData.baseColor) {
          m.color.lerpColors(m.userData.baseColor, CHAR_COLOR,
            clamp(char * 1.15, 0, 1));
        }
        /* the glow lives in the ember-crack map, not as a flat wash: only
           materials carrying the map light up, and only in their cracks */
        if (m.emissiveMap) m.emissiveIntensity = glow;
      }
      var s = 1 - 0.5 * char;
      item.group.scale.setScalar(s);
      /* keep the seat while shrinking: scaling about the group origin
         lifts the lowest point by centre·(1−s) unless the centre drop
         scales with it — that used to leave charred logs hovering */
      if (!item.fall) {
        var drop = (item.rest.pos ? item.rest.pos.y : item.built.restY) + 0.012;
        item.group.position.y = drop * s - 0.012;
      }
    }
  }

  function makeCoal(x, z, life) {
    if (coals.length > 36) {
      var old = coals.shift();
      scene.remove(old.mesh);
    }
    var r = rnd(0.035, 0.07);
    var mesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(r, 1),
      new THREE.MeshStandardMaterial({
        color: 0x1c130c, roughness: 0.85,
        emissive: 0xff3300, emissiveIntensity: 1.0
      }));
    mesh.position.set(x + rnd(-0.05, 0.05), r * 0.4, z + rnd(-0.05, 0.05));
    mesh.scale.y = 0.65;
    mesh.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3));
    scene.add(mesh);
    coals.push({ mesh: mesh, life: life || rnd(22, 42), max: 0, seed: rnd(0, 10) });
    coals[coals.length - 1].max = coals[coals.length - 1].life;
  }

  function addFlash(x, y, z, s0, s1, dur) {
    var fm = new THREE.SpriteMaterial({
      map: TEX.glow(), blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true, opacity: 0.95
    });
    var fl = new THREE.Sprite(fm);
    fl.position.set(x, y, z);
    fl.scale.setScalar(s0);
    fl.layers.set(1);   // additive flash: never occluded by the AO pass
    scene.add(fl);
    flashes.push({ sprite: fl, t: 0, dur: dur, s0: s0, s1: s1 });
  }

  function powderDetonate(item) {
    var p = item.group.position;
    audio.bang();
    igniteVapor(p.x, p.y + 0.2, p.z, 2.6);
    addFlash(p.x, p.y + 0.15, p.z, 0.35, 1.4, 0.2);
    fx.sparkBurst(p.x, p.y + 0.1, p.z,
      { count: 34, speed: 4.6, ttl: 1.0, tilt: 1, up: 0.9, radius: 0.2, size: 0.035 });
    fx.smokePuff(p.x, p.y + 0.25, p.z, { dark: 0.5, size: 0.4, speed: 1.1, ttl: 1.8 });
    surges.push({ v: 0.8, decay: 1.4 });
    /* chain-detonate nearby powder, jolt everything close */
    for (var j = 0; j < items.length; j++) {
      var o = items[j];
      if (o === item || !o.group) continue;
      var dx = o.group.position.x - p.x, dz = o.group.position.z - p.z;
      if (dx * dx + dz * dz < 5.8) {
        o.jolt = 1;
        if (o.def.powder) {
          /* chain reaction is instantaneous too */
          if (o.state === 'wait') o.igniteAt = simTime;
          else if (o.state === 'burn') o.fuel = Math.min(o.fuel, o.def.fuel * 0.35);
        }
      }
    }
    removeItem(item);
  }

  function bang(item) {
    var p = item.group.position;
    audio.bang();
    igniteVapor(p.x, p.y + 0.2, p.z, 2.6);
    addFlash(p.x, p.y + 0.25, p.z, 0.6, 3.2, 0.28);
    /* spark storm + smoke + surge */
    fx.sparkBurst(p.x, p.y + 0.15, p.z, { count: 46, speed: 5.5, ttl: 1.25, tilt: 1, up: 0.85, radius: 0.15 });
    for (var i = 0; i < 5; i++) {
      fx.smokePuff(p.x + rnd(-0.2, 0.2), p.y + 0.3, p.z + rnd(-0.2, 0.2),
        { dark: 0.4, size: 0.5, speed: 1.2, ttl: 2.2 });
    }
    surges.push({ v: 0.55, decay: 1.2 });
    /* jolt neighbours */
    for (var j = 0; j < items.length; j++) {
      var o = items[j];
      if (o !== item && o.group) {
        var dx = o.group.position.x - p.x, dz = o.group.position.z - p.z;
        if (dx * dx + dz * dz < 3.2) o.jolt = 1;
      }
    }
    removeItem(item);
  }

  /* ---------------------------------------------------------- per-frame */

  var _v = new THREE.Vector3();
  var _q = new THREE.Quaternion();
  var _ax = new THREE.Vector3();
  var _tv = new THREE.Vector3();
  var _box = new THREE.Box3();

  /* how many teepee neighbours still stand close enough to lean on — a
     piece that has toppled or lies flat supports nothing */
  function supportNear(item) {
    var n = 0, p = item.group.position;
    for (var j = 0; j < items.length; j++) {
      var o = items[j];
      if (o === item || !o.group) continue;
      if (o.state !== 'wait' && o.state !== 'burn') continue;
      if (o.def.liquid || o.fall) continue;
      if (!o.rest.teepee) continue;
      var dx = o.group.position.x - p.x, dz = o.group.position.z - p.z;
      if (dx * dx + dz * dz < 2.1) n++;
    }
    return n;
  }

  function updateItems(dt) {
    for (var i = items.length - 1; i >= 0; i--) {
      var item = items[i];
      var def = item.def;

      /* jolt shake from nearby blasts */
      if (item.jolt > 0.01 && item.group) {
        item.jolt *= Math.exp(-dt * 3.2);
        item.group.position.x += Math.sin(simTime * 43 + item.rest.yaw * 9) * 0.028 * item.jolt;
        item.group.position.z += Math.cos(simTime * 39 + item.rest.yaw * 5) * 0.028 * item.jolt;
      }

      /* fuel evaporation: every fuel gives off vapour above its surface —
         cold wood just a little and low, oil higher,
         gasoline far and fast, gunpowder potent but standing still. The
         rate fluctuates over time (fuel-fluctuation / variation-time
         sliders) and climbs with heat and charring; the fluctuation also
         modulates the flame rate so tongues vary in height locally. */
      if (def.evap && (item.state === 'wait' || item.state === 'burn')) {
        if (!item.evph) {
          item.evph = [rnd(0, 6.283), rnd(0, 6.283), rnd(0, 6.283)];
          item.evfw = [rnd(0.7, 1.3), rnd(1.6, 2.3), rnd(2.7, 3.5)];
          item.evapAcc = 0;
          item.evp = 0;
        }
        var wv = 6.283 / (SETTINGS.evapPeriod || 2.5);
        var evp = (Math.sin(simTime * wv * item.evfw[0] + item.evph[0]) +
          Math.sin(simTime * wv * item.evfw[1] + item.evph[1]) +
          Math.sin(simTime * wv * item.evfw[2] + item.evph[2])) / 3;
        item.evp = evp;
        var heat = 0.35 + 0.65 * clamp(intensity * 0.55 + item.char +
          (item.state === 'burn' ? 0.45 : 0), 0, 1);
        item.evapAcc += def.evap[0] * heat *
          Math.max(0.05, 1 + SETTINGS.evapFluct * evp) * dt;
        var ex = item.group ? item.group.position.x : 0;
        var ez = item.group ? item.group.position.z : 0;
        var ey = item.built ? item.built.radius * 0.6 : 0.05;
        if (item.puddle) { ex = 0; ez = 0; ey = 0.06; }
        while (item.evapAcc >= 1) {
          item.evapAcc -= 1;
          var pr = item.puddle ? item.puddle.radius * Math.sqrt(Math.random()) :
            (item.built ? item.built.radius * Math.random() : 0.15);
          var pa = rnd(0, 6.283);
          fx.vaporPuff(ex + Math.cos(pa) * pr, ey + def.evap[1] * Math.random(),
            ez + Math.sin(pa) * pr,
            { rise: def.evap[3], size: 0.22 + 0.08 * def.evap[0],
              radius: 0.12, ttl: 2.2 + def.evap[1] });
        }
      }

      switch (item.state) {

        case 'toss': {
          var T = item.toss;
          T.t += dt;
          var s = clamp(T.t / T.dur, 0, 1);
          var ease = s * s * (3 - 2 * s);
          item.group.position.lerpVectors(T.from, T.to, ease);
          item.group.position.y += T.arc * 4 * s * (1 - s);
          item.group.rotation.x += T.spin.x * dt;
          item.group.rotation.y += T.spin.y * dt;
          item.group.rotation.z += T.spin.z * dt;
          if (s >= 1) {
            item.group.position.copy(T.to);
            item.group.quaternion.copy(item.rest.quat);
            item.state = 'wait';
            audio.thud();
            fx.smokePuff(item.rest.x, 0.08, item.rest.z, { dark: 0.2, size: 0.28, speed: 0.5, ttl: 1.1, radius: 0.2 });
            for (var d = 0; d < 3; d++) fx.ashFlake(item.rest.x, 0.06, item.rest.z, { size: 0.035, speed: 0.6, ttl: 1.2 });
          }
          break;
        }

        case 'pour': {
          item.pourT += dt;
          var ps = clamp(item.pourT / 0.85, 0, 1);
          item.can.rotation.z = -1.15 * (ps * ps * (3 - 2 * ps));
          item.puddle.mesh.scale.setScalar(0.12 + 0.88 * ps);
          /* drips from the spout */
          if (Math.random() < dt * 30) {
            _v.set(0.14, 0.24, 0);
            item.can.localToWorld(_v);
            fx.liquidDrip(_v.x, _v.y, _v.z, rnd(-0.2, 0.2) - _v.x * 0.8, -1.2, rnd(-0.2, 0.2) - _v.z * 0.8);
          }
          if (ps >= 1) {
            scene.remove(item.can);
            item.can = null;
            item.state = 'wait';
          }
          break;
        }

        case 'wait': {
          if (def.fuse && !def.liquid) {
            /* firecracker: fuse hisses, then bang */
            item.fuseLeft -= dt;
            if (item.group && item.built.fuseTip) {
              _v.copy(item.built.fuseTip);
              item.group.localToWorld(_v);
              if (Math.random() < dt * 46) {
                fx.sparkBurst(_v.x, _v.y, _v.z, { count: 1, speed: 1.1, ttl: 0.5, size: 0.035, tilt: 0.9, up: 0.9 });
              }
              if (Math.random() < dt * 6) {
                fx.smokePuff(_v.x, _v.y, _v.z, { dark: 0.3, size: 0.16, speed: 0.5, ttl: 1.0, radius: 0.03 });
              }
            }
            if (item.fuseLeft <= 0) bang(item);
            break;
          }
          if (simTime >= item.igniteAt) ignite(item);
          break;
        }

        case 'burn': {
          var burnRate = def.fuel / def.burnTime;
          item.fuel -= burnRate * dt / (SETTINGS.burnScale || 1);
          item.char = clamp(1 - item.fuel / def.fuel, 0, 1);
          var burn01 = clamp(item.fuel / def.fuel, 0, 1);
          applyChar(item);

          var gx = item.group ? item.group.position.x : 0;
          var gz = item.group ? item.group.position.z : 0;
          var gy = item.group ? item.group.position.y : 0.1;

          if (def.liquid) {
            /* flames rise from the puddle surface */
            item.puddle.mesh.scale.setScalar(0.35 + 0.65 * burn01);
            item.puddle.mesh.material.opacity = 0.92 * clamp(burn01 * 2, 0, 1);
            gx = 0; gz = 0; gy = 0.06;
          }

          if (def.powder) {
            /* fuse hiss: a crawl of fast sparks plus micro-flash pops —
               the rate is the fuel's own sparkMul (powder: a storm) */
            item.sparkAcc += 25 * (def.sparkMul || 1) * SETTINGS.count *
              SETTINGS.sparks * headroom(fx.spark) * dt;
            while (item.sparkAcc >= 1) {
              item.sparkAcc -= 1;
              /* sparks seek up off the fuel, not sideways along the ground */
              fx.sparkBurst(gx + rnd(-0.14, 0.14), gy + 0.05, gz + rnd(-0.14, 0.14),
                { count: 1, speed: 1.7, ttl: rnd(0.25, 0.5), size: 0.028, tilt: 0.45, up: 1.1 });
            }
            item.flameAcc += 7 * SETTINGS.count * headroom(fx.flame) * dt;
            while (item.flameAcc >= 1) {
              item.flameAcc -= 1;
              fx.flamePuff(gx + rnd(-0.1, 0.1), gy + 0.04, gz + rnd(-0.1, 0.1),
                { size: 0.05, speed: 1.3, ttl: 0.28, radius: 0.1, spread: 0.4 });
            }
            item.flashAcc += dt;
            if (item.flashAcc > 0.22) {
              item.flashAcc = 0;
              addFlash(gx, 0.14, gz, 0.22, 0.6, 0.14);
              audio.crackleBurst(2);
            }
          } else if (def.ca) {
            /* cellular fire field: fuel is fed into the lattice along the
               item's axis and the flames/sparks/smoke emerge from the
               automaton's burning front, hugging the fuel instead of
               spawning in a uniform column above it. No headroom here —
               the field throttles its own emission budgets. */
            var fRate = (18 + 80 * intensity) * def.flameMul * (0.35 + 0.65 * burn01) *
              SETTINGS.count * Math.max(0.1, 1 + SETTINGS.evapFluct * 0.9 * (item.evp || 0));
            field.feed(item, fRate * dt);
          } else {
            /* flames along the item */
            var fRate = (18 + 80 * intensity) * def.flameMul * (0.35 + 0.65 * burn01) *
              SETTINGS.count * headroom(fx.flame) *
              Math.max(0.1, 1 + SETTINGS.evapFluct * 0.9 * (item.evp || 0));
            item.flameAcc += fRate * dt;
            while (item.flameAcc >= 1) {
              item.flameAcc -= 1;
              var lx, ly, lz;
              if (def.liquid) {
                var la = rnd(0, Math.PI * 2), lr = Math.sqrt(Math.random()) * item.puddle.radius * burn01;
                lx = Math.cos(la) * lr; lz = Math.sin(la) * lr; ly = 0.05;
              } else {
                lx = rnd(-item.built.length / 2, item.built.length / 2);
                ly = item.built.radius * rnd(0.4, 1.0);
                lz = rnd(-item.built.radius, item.built.radius);
                item.group.localToWorld(_v.set(lx, ly, lz));
                lx = _v.x; ly = _v.y; lz = _v.z;
              }
              fx.flamePuff(lx, ly, lz, {
                size: (0.055 + 0.075 * def.flameMul) * (0.5 + 0.5 * burn01) + 0.028,
                speed: 1.2 + 1.1 * intensity,
                radius: def.liquid ? 0.25 : item.built.radius * 1.2,
                ttl: 0.45 + 0.22 * burn01 + 0.18 * intensity,
                spread: 0.3,
                tint: def.blue ? 1 : 0
              });
            }

            /* sparks */
            var sRate = (4 + 18 * intensity) * def.sparkMul * (0.3 + 0.7 * burn01) *
              SETTINGS.count * SETTINGS.sparks * headroom(fx.spark);
            item.sparkAcc += sRate * dt;
            while (item.sparkAcc >= 1) {
              item.sparkAcc -= 1;
              fx.sparkBurst(gx, gy + (def.liquid ? 0.1 : 0.15), gz,
                { count: 1, speed: 2.6 + 1.6 * intensity, ttl: rnd(0.9, 1.9), radius: def.liquid ? 0.5 : 0.25, up: 1.05, size: 0.035 });
            }

            /* smoke — puffs are born at the fuel itself: on the burning
               surface of the log (tracked through tumbles via localToWorld)
               or on the puddle, never in a column of mid-air above it */
            var mRate = (3 + 16 * intensity) * def.smokeMul * 0.42 * (0.4 + 0.6 * burn01) *
              SETTINGS.count * headroom(fx.smoke);
            item.smokeAcc += mRate * dt;
            while (item.smokeAcc >= 1) {
              item.smokeAcc -= 1;
              var mx, my, mz;
              if (def.liquid) {
                var ma = rnd(0, Math.PI * 2);
                var mr = Math.sqrt(Math.random()) * item.puddle.radius * burn01;
                mx = Math.cos(ma) * mr;
                my = 0.05 + Math.random() * 0.08;
                mz = Math.sin(ma) * mr;
              } else {
                mx = rnd(-item.built.length / 2, item.built.length / 2);
                my = item.built.radius * rnd(0.7, 1.1);
                mz = rnd(-item.built.radius, item.built.radius);
                item.group.localToWorld(_v.set(mx, my, mz));
                mx = _v.x; my = _v.y; mz = _v.z;
              }
              fx.smokePuff(mx, my, mz, {
                dark: def.smokeMul > 1.5 ? 0.85 : 0.12,
                size: 0.28 + 0.18 * intensity,
                speed: 0.7 + 0.4 * intensity,
                ttl: 2.6 + rnd(0, 1.2),
                radius: 0.3
              });
            }
          }

          /* ash flakes late in the burn */
          if (item.char > 0.55 && !def.liquid) {
            item.flakeAcc += dt * 2.4 * item.char;
            while (item.flakeAcc >= 1) {
              item.flakeAcc -= 1;
              fx.ashFlake(gx + rnd(-0.2, 0.2), gy + rnd(0.05, 0.3), gz + rnd(-0.2, 0.2),
                { size: 0.04, speed: 0.4, up: 0.5, ttl: rnd(1.4, 2.6) });
            }
          }

          if (item.fuel <= 0) {
            if (def.powder) {
              powderDetonate(item);
              break;
            }
            /* solid turns to coal + ash */
            if (!def.liquid) {
              if (!def.noCoal) {
                makeCoal(gx, gz, def.coalLife ? rnd(def.coalLife[0], def.coalLife[1]) : undefined);
              }
              fx.sparkBurst(gx, gy + 0.1, gz, { count: 6, speed: 1.0, ttl: 2.4, up: 0.55, size: 0.03 });
              for (var af = 0; af < 9; af++) {
                fx.ashFlake(gx + rnd(-0.15, 0.15), gy + 0.1, gz + rnd(-0.15, 0.15),
                  { size: 0.03, speed: 0.7, up: 0.9, ttl: rnd(1.6, 3) });
              }
            }
            item.state = 'dying';
            item.dieT = 0;
          }
          break;
        }

        case 'dying': {
          item.dieT += dt;
          var k = clamp(item.dieT / 1.8, 0, 1);
          if (item.group) {
            item.group.scale.setScalar(Math.max(0.05, (1 - 0.5 * item.char) * (1 - k)));
            item.group.position.y = (item.rest.pos ? item.rest.pos.y : item.built.restY) * (1 - k);
          }
          if (item.puddle) {
            item.puddle.mesh.material.opacity = 0.92 * (1 - k);
            item.puddle.mesh.scale.multiplyScalar(1 - dt * 0.4);
          }
          if (k >= 1) removeItem(item);
          break;
        }
      }

      /* charring shortens the piece, so it slips down against its
         neighbours before it lets go: a bounded lean that tracks the char
         instead of a frozen mid-air pose with a growing gap at the tips */
      if (item.group && item.rest.teepee && !item.fall && item.char > 0.3 &&
          item.state === 'burn') {
        var slipTarget = clamp(item.char - 0.3, 0, 0.4) * 1.5;
        var slip = slipTarget - (item.slide || 0);
        if (slip > 0.0005) {
          var la = _v.set(1, 0, 0).applyQuaternion(item.group.quaternion);
          var td = _tv.set(-item.group.position.x, 0, -item.group.position.z);
          if (td.lengthSq() > 1e-6) {
            td.normalize();
            _ax.crossVectors(la, td);
            if (_ax.lengthSq() > 1e-6) {
              _ax.normalize();
              _q.setFromAxisAngle(_ax, Math.min(slip, 0.06));
              item.group.quaternion.premultiply(_q);
              item.slide = (item.slide || 0) + Math.min(slip, 0.06);
            }
          }
        }
      }
      /* lose support and topple: a teepee piece stands only while its
         neighbours stand. When they burn away — or it chars through — it
         tumbles down onto the coal bed instead of hovering mid-lean */
      if (item.group && item.rest.teepee && !item.fall &&
          (item.state === 'wait' || item.state === 'burn')) {
        if (item.char > 0.55 || supportNear(item) === 0) {
          var ax = rnd(0, 6.283);
          item.fall = {
            axis: new THREE.Vector3(Math.cos(ax), 0, Math.sin(ax)),
            w: 0.3, vy: 0
          };
        }
      }
      if (item.fall) {
        var F = item.fall;
        F.w = Math.min(F.w + dt * 1.1, 2.4);
        _q.setFromAxisAngle(F.axis, F.w * dt);
        item.group.quaternion.premultiply(_q);
        F.vy -= 3.2 * dt;
        item.group.position.y += F.vy * dt;
        item.group.updateMatrixWorld(true);
        _box.setFromObject(item.group);
        if (_box.min.y < -0.012) {
          item.group.position.y += -0.012 - _box.min.y;
          F.vy = F.vy < -0.4 ? -F.vy * 0.25 : 0;
          /* only settle once it actually lies flat — a log caught standing
             on end keeps tumbling until its axis is near horizontal */
          if (Math.abs(_v.set(1, 0, 0).applyQuaternion(item.group.quaternion).y) < 0.45) {
            /* bake the pose so char-shrink and the coal hand-off continue
               from where it landed */
            item.rest.pos.copy(item.group.position);
            item.rest.quat.copy(item.group.quaternion);
            item.rest.teepee = false;
            item.fall = null;
          }
        }
      }
    }
  }

  function updateCoals(dt) {
    for (var i = coals.length - 1; i >= 0; i--) {
      var c = coals[i];
      c.life -= dt;
      var heat = clamp(c.life / c.max, 0, 1);
      /* irregular coal breathe (sum of sines), not a regular pulse */
      var pulse = 0.62 + 0.38 * (
        Math.sin(simTime * 2.1 + c.seed * 9) * 0.5 +
        Math.sin(simTime * 3.7 + c.seed * 5) * 0.3 +
        Math.sin(simTime * 0.9 + c.seed * 13) * 0.45) / 1.25;
      c.mesh.material.emissiveIntensity = heat * pulse * 1.0;
      if (heat < 0.4) {
        /* cooling towards gray ash */
        var t = clamp((0.4 - heat) / 0.4, 0, 1);
        c.mesh.material.color.lerpColors(CHAR_COLOR, COOL_COLOR, t);
        c.mesh.material.emissive.setRGB(heat * 0.9, heat * 0.25, heat * 0.04);
      }
      if (c.life <= 0) {
        scene.remove(c.mesh);
        c.mesh.geometry.dispose();
        c.mesh.material.dispose();
        coals.splice(i, 1);
      }
    }
    /* ember bed glow: sparks rising from coals */
    if (coals.length) {
      emberAcc += Math.min(coals.length, 22) * (0.4 + intensity * 0.5) * dt;
      while (emberAcc >= 1) {
        emberAcc -= 1;
        var c2 = coals[(Math.random() * coals.length) | 0];
        fx.sparkBurst(c2.mesh.position.x, c2.mesh.position.y + 0.05, c2.mesh.position.z,
          { count: 1, speed: 1.6 + intensity, ttl: rnd(1, 2.2), up: 1.1, size: 0.04 });
      }
    }
  }

  function updateSurges(dt) {
    for (var i = surges.length - 1; i >= 0; i--) {
      surges[i].v -= surges[i].v * dt / surges[i].decay;
      if (surges[i].v < 0.01) surges.splice(i, 1);
    }
  }

  function updateFlashes(dt) {
    for (var i = flashes.length - 1; i >= 0; i--) {
      var f = flashes[i];
      f.t += dt;
      var s = clamp(f.t / f.dur, 0, 1);
      f.sprite.scale.setScalar(f.s0 + s * (f.s1 - f.s0));
      f.sprite.material.opacity = 0.95 * (1 - s);
      if (s >= 1) {
        scene.remove(f.sprite);
        f.sprite.material.dispose();
        flashes.splice(i, 1);
      }
    }
  }

  /* fire intensity aggregation + ambient emission from the coal bed */
  function updateFire(dt) {
    var target = 0.26;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.state === 'burn') {
        var burn01 = clamp(it.fuel / it.def.fuel, 0, 1);
        target += it.def.flameMul * 0.30 * (0.4 + 0.6 * burn01);
      }
    }
    for (var j = 0; j < surges.length; j++) target += surges[j].v;
    target = clamp(target * SETTINGS.power, 0, 3);

    var rate = target > intensity ? 1.7 : 0.55; /* fast attack, slow decay */
    intensity += (target - intensity) * (1 - Math.exp(-dt * rate));

    /* coal-bed flames — only while the bed is actually alive (coals present
       or a wood fire waking it); ungated, the embers popped on bare ground
       after a Clear and read as stray glowing dots */
    var bedScale = (coals.length || bedGlow > 0.02)
      ? 0.25 + Math.min(1, coals.length / 8) * 0.75 : 0;
    bedAcc += (12 + 52 * intensity) * bedScale * dt;
    while (bedAcc >= 1) {
      bedAcc -= 1;
      /* bed flames sit on the coals themselves when there are any, so every
         particle starts at fuel; the origin ring is only the fallback */
      var bc = coals.length ? coals[(Math.random() * coals.length) | 0] : null;
      var a = rnd(0, Math.PI * 2);
      /* the fallback ring tracks the spread slider so licks stay on the
         bed footprint instead of popping out beside it */
      var d = (0.2 + Math.sqrt(Math.random()) * 0.55) * (SETTINGS.spread || 0.7);
      fx.flamePuff(
        bc ? bc.mesh.position.x + rnd(-0.1, 0.1) : Math.cos(a) * d,
        bc ? bc.mesh.position.y + rnd(0.02, 0.14) : rnd(0.08, 0.28),
        bc ? bc.mesh.position.z + rnd(-0.1, 0.1) : Math.sin(a) * d, {
        size: 0.14 + 0.17 * intensity,
        speed: 1.4 + 1.2 * intensity,
        radius: 0.3,
        ttl: 0.5 + 0.22 * intensity + rnd(0, 0.3),
        spread: 0.26
      });
    }
    /* coal-bed spark pops */
    if (coals.length) {
      coalSparkAcc += (2 + 8 * intensity) * dt;
      while (coalSparkAcc >= 1) {
        coalSparkAcc -= 1;
        var c = coals[(Math.random() * coals.length) | 0];
        fx.sparkBurst(c.mesh.position.x, c.mesh.position.y + 0.06, c.mesh.position.z,
          { count: 1, speed: 2.4 + 2 * intensity, ttl: rnd(1, 2.4), up: 1.15, size: 0.045 });
      }
    }

    /* core licks: small low flames hugging the ground at the pile centre
       while the fire runs — the Core particles slider sets the budget and
       the spread slider keeps them stacked tight at the axis. Gated on
       actual burning fuel: the ambient intensity floor must not keep
       licks popping on an empty pit after a Clear */
    var anyBurn = 0;
    for (var bi = 0; bi < items.length; bi++) {
      if (items[bi].state === 'burn') { anyBurn = 1; break; }
    }
    if (anyBurn && intensity > 0.03) {
      var csprd = SETTINGS.spread || 0.7;
      coreAcc += SETTINGS.coreCount * (0.3 + 0.7 * intensity) *
        headroom(fx.flame) * dt;
      while (coreAcc >= 1) {
        coreAcc -= 1;
        var ca = rnd(0, Math.PI * 2);
        var cd = Math.sqrt(Math.random()) * 0.42 * csprd;
        fx.flamePuff(Math.cos(ca) * cd, rnd(0.03, 0.14), Math.sin(ca) * cd, {
          size: 0.06 + 0.07 * intensity,
          speed: 0.8 + 0.7 * intensity,
          radius: 0.12 * csprd,
          ttl: 0.28 + 0.25 * intensity,
          spread: 0.16
        });
      }
    }

    /* lights */
    var n = 0.5 + 0.5 * (0.6 * Math.sin(simTime * 9.7 + 1.3 * Math.sin(simTime * 3.3)) +
      0.4 * Math.sin(simTime * 13.1 + 0.7 * Math.sin(simTime * 5.1)));
    var flick = 0.75 + 0.25 * n;
    var fh = flameHeight();
    fireLight.intensity = (0.55 + 1.5 * intensity) * flick;
    fireLight.position.y = 0.55 + fh * 0.3;
    /* a taller flame sits higher and lights a wider pool of ground */
    var lReach = 0.75 + 0.25 * (SETTINGS.flameScale || 1);
    fireLight.distance = 8 * lReach;
    fireWide.distance = 9.5 * lReach;
    fireWide.intensity = (0.16 + 0.36 * intensity) * (0.85 + 0.15 * flick);

    /* per-sprite energy budget: the flame-opacity slider thins flame and
       spark sprites so stacked additive colour cannot clip into a white
       ball. It maps inversely onto the thinning scale — 100% = no thinning,
       20% = the old 27x-density thinning, 70% reproduces the old default
       look. cThin additionally thins with the particle count (sqrt curve,
       1x at the default 10) so raising count adds particles without
       brightening the column into a white blob. Smoke has its own
       opacity slider and is not thinned by either. */
    var dens = (1 - SETTINGS.opacity) * 33.3;
    var cThin = 1 / (0.55 + 0.45 * Math.sqrt((SETTINGS.count || 10) / 10));
    fx.mats.flame.uniforms.uAtten.value = Math.min(1, Math.max(0.12,
      1.25 / (0.75 + 0.045 * dens + 0.5 * intensity)) * cThin);
    fx.mats.spark.uniforms.uAtten.value = Math.min(1, Math.max(0.1,
      1.1 / (0.55 + 0.04 * dens)) * cThin);
    fx.mats.smoke.uniforms.uAtten.value = SETTINGS.smokeOpacity;

    /* temperature slider: palette + transition timing in the shaders,
       light and glow tint here */
    var tp = SETTINGS.temp || 1;
    fx.mats.flame.uniforms.uTemp.value = tp;
    fx.mats.spark.uniforms.uTemp.value = tp;
    var cool = Math.max(0, 1 - tp), hot = Math.max(0, tp - 1);
    _tint.setRGB(1.0, 0.54, 0.235);
    if (cool > 0) _tint.lerp(_FIRE_COOL, cool);
    if (hot > 0) _tint.lerp(_FIRE_HOT, hot);
    fireLight.color.copy(_tint);
    _tint.setRGB(1.0, 0.35, 0.12);
    if (cool > 0) _tint.lerp(_FIREW_COOL, cool);
    if (hot > 0) _tint.lerp(_FIREW_HOT, hot);
    fireWide.color.copy(_tint);

    /* ember bed glow under the stack + warm bleed pooled on the ground:
       the coal bed's own glow lifts both as the wood fire climbs */
    emberLight.intensity = (0.25 + 0.95 * intensity) * flick *
      (coals.length ? 1 : 0.55) + bedGlow * 1.1 * flick;
    var bs = 0.8 + 0.25 * (SETTINGS.flameScale || 1);
    bleed.scale.set(bs, bs, 1);
    bleed.material.opacity = (0.03 + 0.07 * intensity +
      0.02 * Math.min(1, coals.length / 6) + bedGlow * 0.015) * (0.85 + 0.15 * flick);
    bleed.material.color.copy(_tint);

    /* dark scorch history: the shadow spot under the fire deepens while
       wood burns and keeps the mark between fires; the spot stays well
       inside the stone ring (single basic-material decal — a pale fleck
       layer stacked on top washed the darkening out) */
    if (lastWoodHeat > 0.02) {
      scorchAmount = Math.min(1, scorchAmount +
        dt * 0.045 * clamp(lastWoodHeat, 0, 1.6));
    }
    ashPile.material.opacity = 0.8 + 0.2 * scorchAmount;
    /* radius covers the pit floor out to just inside the stone ring */
    var asc = 1.45 + 0.25 * scorchAmount;
    ashPile.scale.set(asc, asc, 1);

    /* red-hot ground core: the pit floor glows between the logs while wood
       burns, and the tight core light lifts the log ends near the ground */
    coreGlow.material.opacity = clamp(lastWoodHeat * 0.42, 0, 0.42) *
      (0.85 + 0.15 * flick);
    coreLight.intensity = clamp(lastWoodHeat * 0.85, 0, 1.15) * flick;

    /* in-smoke lighting: the fire's power drives the warm light and
       forward-scatter glow the smoke shader applies to each puff */
    fx.mats.smoke.uniforms.uFirePow.value = 0.5 + intensity * 0.9;

    /* exposure: tone mapping for solids, a shared uniform for the raw fx */
    var ex = SETTINGS.exposure || 1;
    renderer.toneMappingExposure = 1.05 * ex;
    for (var mk in fx.mats) fx.mats[mk].uniforms.uExposure.value = ex;

    fx.setGlow(intensity, simTime);

  }

  /* the coal bed tracks the wood fire: glow climbs with heat while wood
     burns, and once the wood is gone it cools slowly, flattens, greys and
     fades out instead of blinking off */
  function updateBed(dt) {
    var woodHeat = 0, i, it;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      if (it.state !== 'burn' || it.def.liquid || it.def.powder) continue;
      woodHeat += it.def.flameMul * 0.3 *
        (0.4 + 0.6 * clamp(it.fuel / it.def.fuel, 0, 1));
    }
    lastWoodHeat = woodHeat;
    var target = clamp(woodHeat * 1.5, 0, 1);
    if (woodHeat > 0.001) {
      bedGlow += (target - bedGlow) * (1 - Math.exp(-dt * 0.7));
    } else {
      bedGlow -= bedGlow * (1 - Math.exp(-dt * 0.1));
      if (bedGlow < 0.004) bedGlow = 0;
    }
    bed.visible = bedGlow > 0.004;
    if (!bed.visible) return;
    /* fixed footprint: the bed never grows with the fire, it only wakes
       and dies; the y-axis still sinks as it fades */
    var size = 0.55;
    bed.scale.set(size, 0.35 + 0.65 * bedGlow, size);
    /* continuous ember glow under the crust: the hot seams between chunks */
    var gs = 1.1;
    bedGlowPlane.scale.set(gs, gs, 1);
    bedGlowPlane.material.opacity = bedGlow * 0.6 *
      (0.88 + 0.12 * Math.sin(simTime * 5.3));
    for (i = 0; i < bedChunks.length; i++) {
      var c = bedChunks[i];
      var fl = 0.62 + 0.38 * (
        Math.sin(simTime * 2.3 + c.seed * 9) * 0.5 +
        Math.sin(simTime * 3.7 + c.seed * 5) * 0.3 +
        Math.sin(simTime * 1.1 + c.seed * 13) * 0.45) / 1.25;
      /* keep the fissure glow selective: dark char crust with occasional
         hot cracks, the bright seams come from the glow plane between */
      c.mat.emissiveIntensity = bedGlow * fl * 1.4;
      /* cooling coals grey out as the bed dies */
      var grey = 1 - bedGlow;
      c.mat.color.setRGB(0.14 + 0.1 * grey, 0.07 + 0.09 * grey, 0.024 + 0.09 * grey);
      c.mat.opacity = clamp(bedGlow * 2.4 - 0.15, 0, 1);
    }
  }

  /* ------------------------------------------------------------------ UI */

  /* fuel panel */
  var dockFuel = document.getElementById('body-fuel');
  ORDER.forEach(function (type) {
    var def = DEFS[type];
    var b = document.createElement('button');
    b.className = 'dock-btn';
    b.title = def.label + ' — ' + def.tip;
    b.innerHTML = '<span class="ico">' + def.icon + '</span>' +
      '<span class="lbl">' + def.label + '</span>' +
      '<span class="key">' + def.key + '</span>';
    b.addEventListener('click', function () {
      audio.init();
      addItem(type);
    });
    dockFuel.appendChild(b);
  });

  /* presets panel: scene presets in four bonfire sizes, the Light, Clear
     and the autolight switch */
  var dockPreset = document.getElementById('body-presets');
  var PRESETS = [
    { icon: '⛽', lbl: 'Gasoline', tip: 'preset: gasoline pooled and evaporating, unlit', run: function () { applyPreset('gasoline'); } },
    { icon: '🔥', lbl: 'Fire S', tip: 'preset: a small bonfire stack', run: function () { applyPreset('bonfire', 'S'); } },
    { icon: '🔥', lbl: 'Fire M', tip: 'preset: a medium bonfire stack', run: function () { applyPreset('bonfire', 'M'); } },
    { icon: '🔥', lbl: 'Fire L', tip: 'preset: a large bonfire stack', run: function () { applyPreset('bonfire', 'L'); } },
    { icon: '🔥', lbl: 'Fire XL', tip: 'preset: an extra-large campfire', run: function () { applyPreset('bonfire', 'XL'); } },
    { icon: '💥', lbl: 'Powder', tip: 'preset: a powder mound that detonates almost instantly', run: function () { applyPreset('powder'); } },
    { icon: '🎇', lbl: 'Light', tip: 'Light — ignite vapour and nearby fuses (Z)', run: function () { audio.init(); zippo(); } },
    { icon: '🧹', lbl: 'Clear', tip: 'clear every item, coal and particle', run: function () { audio.init(); resetFire(true); toast('Cleared.'); } }
  ];
  PRESETS.forEach(function (p) {
    var b = document.createElement('button');
    b.className = 'dock-btn';
    b.title = p.tip;
    b.innerHTML = '<span class="ico">' + p.icon + '</span>' +
      '<span class="lbl">' + p.lbl + '</span>';
    b.addEventListener('click', p.run);
    dockPreset.appendChild(b);
  });

  var autoWrap = document.createElement('label');
  autoWrap.className = 'dock-check';
  autoWrap.title = 'newly added fuel catches on sight';
  autoWrap.innerHTML = '<input type="checkbox" id="c-autolight"> autolight';
  dockPreset.appendChild(autoWrap);
  document.getElementById('c-autolight').addEventListener('change', function () {
    SETTINGS.autoLight = this.checked;
    toast(this.checked ? 'Autolight on — new fuel catches on sight.' :
      'Autolight off.');
  });

  /* collapsible panel headers */
  Array.prototype.forEach.call(document.querySelectorAll('.dock-toggle'), function (t) {
    t.addEventListener('click', function () {
      var p = t.parentNode.parentNode;
      p.classList.toggle('closed');
      t.textContent = p.classList.contains('closed') ? '▸' : '▾';
    });
  });

  /* the fire stats chip starts minimised; click its head to expand */
  var statsEl = document.getElementById('stats');
  document.getElementById('stats-head').addEventListener('click', function () {
    statsEl.classList.toggle('min');
  });

  var btnSound = document.getElementById('btn-sound');
  var btnReset = document.getElementById('btn-reset');
  var btnSettings = document.getElementById('btn-settings');
  var panel = document.getElementById('panel');

  btnSettings.addEventListener('click', function () { panel.hidden = !panel.hidden; });
  document.getElementById('panel-close').addEventListener('click', function () {
    panel.hidden = true;
  });

  /* settings panel: collapsible sections (Flames / Smoke / Environment /
     Effects) — clicking a section header folds its rows away */
  Array.prototype.forEach.call(document.querySelectorAll('.set-head'),
    function (head) {
      head.addEventListener('click', function () {
        head.parentNode.classList.toggle('closed');
      });
    });

  function bindSlider(id, labelId, apply, fmt) {
    var el = document.getElementById(id);
    var lbl = document.getElementById(labelId);
    function on() {
      var v = +el.value;
      apply(v);
      lbl.textContent = fmt ? fmt(v) : v + '%';
    }
    el.addEventListener('input', on);
    on();
  }

  bindSlider('s-count', 'v-count', function (v) { SETTINGS.count = v; },
    function (v) { return v + '\u00d7'; });
  bindSlider('s-opacity', 'v-opacity', function (v) { SETTINGS.opacity = v / 100; });
  bindSlider('s-smoket', 'v-smoket', function (v) {
    /* smoke tone lives on its own uniform — the flame temperature slider
       never tints the smoke */
    fx.mats.smoke.uniforms.uWarm.value = v / 100;
  });
  bindSlider('s-evap', 'v-evap', function (v) { SETTINGS.evapFluct = v / 100; });
  bindSlider('s-evapt', 'v-evapt', function (v) { SETTINGS.evapPeriod = v / 10; },
    function (v) { return (v / 10) + 's'; });
  bindSlider('s-smokesize', 'v-smokesize', function (v) { SETTINGS.smokeSize = v / 100; });
  bindSlider('s-smokeop', 'v-smokeop', function (v) { SETTINGS.smokeOpacity = v / 100; });
  bindSlider('s-plife', 'v-plife', function (v) { SETTINGS.pLife = v / 100; },
    function (v) { return (v / 100).toFixed(1) + '×'; });
  bindSlider('s-smlife', 'v-smlife', function (v) { SETTINGS.smokeLife = v / 100; },
    function (v) { return (v / 100).toFixed(1) + '×'; });
  bindSlider('s-size', 'v-size', function (v) { SETTINGS.pSize = v / 100; });
  bindSlider('s-flameh', 'v-flameh', function (v) { SETTINGS.flameScale = v / 100; },
    function (v) { return (v / 100) + '\u00d7'; });
  bindSlider('s-burnt', 'v-burnt', function (v) {
    /* exponential 0.02x (instant) .. 1000x (effectively endless), 1x mid-low */
    SETTINGS.burnScale = 0.02 * Math.pow(50000, v / 100);
  }, function (v) {
    var s = 0.02 * Math.pow(50000, v / 100);
    return (s < 1 ? s.toFixed(2) : s < 10 ? s.toFixed(1) : Math.round(s)) + '\u00d7';
  });
  bindSlider('s-power', 'v-power', function (v) { SETTINGS.power = v / 100; });
  bindSlider('s-temp', 'v-temp', function (v) { SETTINGS.temp = v / 100; });
  bindSlider('s-expo', 'v-expo', function (v) { SETTINGS.exposure = v / 100; });
  bindSlider('s-smoke', 'v-smoke', function (v) { SETTINGS.smokeCount = v; },
    function (v) { return v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(v); });
  bindSlider('s-sparks', 'v-sparks', function (v) { SETTINGS.sparks = v / 100; });
  bindSlider('s-core', 'v-core', function (v) { SETTINGS.coreCount = v; },
    function (v) { return v; });
  bindSlider('s-spread', 'v-spread', function (v) { SETTINGS.spread = v / 100; });
  bindSlider('s-wind', 'v-wind', function (v) { SETTINGS.wind = v / 100; },
    function (v) { return (v > 0 ? '+' : '') + v; });
  bindSlider('s-glow', 'v-glow', function (v) { SETTINGS.glow = v / 100; });

  document.getElementById('s-rotate').addEventListener('change', function () {
    SETTINGS.autoRotate = this.checked;
    orbit.autoRotate = this.checked;
  });

  bindSlider('s-aos', 'v-aos', function (v) {
    SETTINGS.aoStrength = v / 100;
    if (ssao) ssao.setStrength(SETTINGS.aoStrength);
  });

  document.getElementById('s-ao').addEventListener('change', function () {
    SETTINGS.ao = this.checked;
  });

  function toggleSound() {
    audio.init();
    var m = !audio.isMuted();
    audio.setMuted(m);
    btnSound.innerHTML = m ? '&#128263;' : '&#128266;';
    btnSound.title = m ? 'Sound off (M)' : 'Sound on (M)';
  }

  function resetFire(noSeed) {
    while (items.length) removeItem(items[0]);
    while (coals.length) {
      var c = coals.pop();
      scene.remove(c.mesh);
      c.mesh.geometry.dispose();
      c.mesh.material.dispose();
    }
    surges.length = 0;
    /* drop the flash sprites from the scene as well — emptying the array
       alone stranded their additive glow dots on the ground forever */
    while (flashes.length) {
      var fls = flashes.pop();
      scene.remove(fls.sprite);
      fls.sprite.material.dispose();
    }
    fx.clear();
    field.clear();
    intensity = 0.3;
    bedGlow = 0;
    scorchAmount = 0.55;
    bed.visible = false;
    if (noSeed) return;
    seedInitial(true);
    toast('Fire reset — a fresh pile is glowing.');
  }

  btnSound.addEventListener('click', toggleSound);
  btnReset.addEventListener('click', function () { audio.init(); resetFire(); });

  window.addEventListener('keydown', function (e) {
    if (e.repeat) return;
    var k = e.key.toLowerCase();
    var idx = ORDER.findIndex(function (t) { return DEFS[t].key.toLowerCase() === k; });
    if (idx >= 0) {
      audio.init();
      addItem(ORDER[idx]);
    } else if (k === 'm') {
      toggleSound();
    } else if (k === 'r') {
      audio.init();
      resetFire();
    } else if (k === 'z') {
      audio.init();
      zippo();
    }
  });

  /* ------------------------------------------------------------- seeding */

  function seedInitial(quiet) {
    addItem('kindling', { instant: true, burning: true, char: 0.5, silent: true });
    addItem('kindling', { instant: true, burning: true, char: 0.35, silent: true });
    addItem('kindling', { instant: true, burning: true, char: 0.2, silent: true });
    addItem('log', { instant: true, burning: true, char: 0.4, silent: true });
    addItem('log', { instant: true, burning: true, char: 0.55, silent: true });
    addItem('log', { instant: true, silent: true });
    addItem('log', { instant: true, silent: true });
    for (var i = 0; i < 4; i++) makeCoal(rnd(-0.5, 0.5), rnd(-0.5, 0.5), rnd(18, 40));
    if (!quiet) toast('A small fire is going. Add fuel to build it up!');
  }

  function seedDemo() {
    addItem('beam', { instant: true, burning: true, char: 0.5, silent: true });
    addItem('beam', { instant: true, burning: true, char: 0.22, silent: true });
    addItem('log', { instant: true, burning: true, char: 0.55, silent: true });
    addItem('kindling', { instant: true, burning: true, char: 0.5, silent: true });
    addItem('kindling', { instant: true, burning: true, char: 0.35, silent: true });
    addItem('log', { instant: true, silent: true });
    addItem('oil', { instant: true, silent: true });
    for (var i = 0; i < 8; i++) makeCoal(rnd(-0.7, 0.7), rnd(-0.7, 0.7), rnd(15, 40));
    intensity = 1.35;
  }

  /* --------------------------------------------------------------- loop */

  var clock = new THREE.Clock();
  var uiAcc = 0, fpsAcc = 0, fpsCount = 0;
  var elHeat = document.getElementById('stat-heat');
  var elHeatMini = document.getElementById('stat-mini');
  var elHeatFill = document.getElementById('heat-fill');
  var elFlame = document.getElementById('stat-flame');
  var elFuel = document.getElementById('stat-fuel');
  var elCoals = document.getElementById('stat-coals');
  var elFps = document.getElementById('fps');

  function updateStats() {
    var pct = Math.round(clamp(intensity / 3, 0, 1) * 100);
    elHeatFill.style.width = Math.max(4, pct) + '%';
    elHeat.textContent = pct + '%';
    elHeatMini.textContent = pct + '%';
    elFlame.textContent = flameHeight().toFixed(1) + ' m';
    var fuel = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.state === 'burn' || it.state === 'wait') fuel += it.def.fuel * (it.state === 'wait' ? 1 : clamp(it.fuel / it.def.fuel, 0, 1));
    }
    elFuel.textContent = fuel.toFixed(1) + ' kg';
    elCoals.textContent = String(coals.length);
  }

  function frame() {
    requestAnimationFrame(frame);
    var dt = Math.min(clock.getDelta(), 0.05);
    simTime += dt;


    /* if the whole pile burns out, quietly relight a fresh one */
    if (items.length === 0) {
      deadTimer += dt;
      if (deadTimer > 5) {
        deadTimer = 0;
        seedInitial(true);
        toast('The fire died out — a fresh pile is glowing.');
      }
    } else {
      deadTimer = 0;
    }

    updateItems(dt);
    updateCoals(dt);
    updateBed(dt);
    updateSurges(dt);
    updateFlashes(dt);
    updateFire(dt);
    field.step(dt, SETTINGS);
    fx.update(dt, simTime);
    env.tick(simTime);
    audio.update(intensity, dt);
    applyOrbit(dt);

    uiAcc += dt; fpsAcc += dt; fpsCount++;
    if (uiAcc > 0.25) { uiAcc = 0; updateStats(); }
    if (fpsAcc > 0.5) {
      elFps.textContent = Math.round(fpsCount / fpsAcc) + ' fps';
      fpsAcc = 0; fpsCount = 0;
    }

    if (SETTINGS.ao && ssao) ssao.render();
    else {
      camera.layers.mask = 3;   // direct path: solids + fx in one pass
      renderer.render(scene, camera);
    }
  }

  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (ssao) ssao.setSize(window.innerWidth, window.innerHeight);
    fx.setPointScale(renderer.domElement.height, camera.fov);
  });

  /* boot */
  var params = new URLSearchParams(window.location.search);
  fx.setPointScale(renderer.domElement.height, camera.fov);
  if (params.has('demo')) seedDemo();
  else seedInitial(false);
  applyOrbit(0.016);
  frame();
})();
