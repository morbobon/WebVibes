/* ============================================================
   main.js — game orchestration: menus, race loop, camera,
   particles, HUD, minimap, AI coordination, race logic
   ============================================================ */
(function () {
  'use strict';

  var canvas = document.getElementById('game-canvas');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  var camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 2600);

  function makeEnvMap() {
    var cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
    var g = cv.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, '#a8c8ec'); gr.addColorStop(0.48, '#dfe8f0');
    gr.addColorStop(0.54, '#8a8f78'); gr.addColorStop(1, '#4a4f42');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
    var sg = g.createRadialGradient(72, 30, 2, 72, 30, 30);
    sg.addColorStop(0, 'rgba(255,252,235,1)');
    sg.addColorStop(1, 'rgba(255,252,235,0)');
    g.fillStyle = sg; g.fillRect(0, 0, 256, 128);
    return new THREE.CanvasTexture(cv);
  }
  var envMap = makeEnvMap();
  envMap.mapping = THREE.EquirectangularReflectionMapping;
  var envMapRT = null;

  /* A dark sky capture poisons the half-float PMREM chain on some GPUs — every
     PBR fragment renders black while unlit materials stay fine, and ±1 colour
     tweaks flip the outcome because dark half-float values sit on the edge of
     driver-defined behaviour. Night skies reflect almost nothing anyway, so
     below a luminance floor skip the capture and run without IBL — the state
     proven to render correctly. */
  function skyTooDark(th) {
    try {
      var a = new THREE.Color(th && th.skyTop), b = new THREE.Color(th && th.skyHorizon);
      return 0.2126 * (a.r + b.r) + 0.7152 * (a.g + b.g) + 0.0722 * (a.b + b.b) < 0.6;
    } catch (e) { return false; }
  }

  /* PMREM environment captured from the actual sky dome + sun/cloud sprites,
     so cars and water reflect the real sky instead of a painted gradient */
  function makeSkyEnvironment(tr) {
    if (!THREE.PMREMGenerator || !tr || !tr.skyMat) return null;
    if (skyTooDark(tr.theme)) return null;
    /* PMREM captures into half-float targets; without a float colour-buffer
       extension the capture is incomplete and the env texture poisons every
       PBR fragment (black scene) — fall back to the painted env map */
    try {
      var glx = renderer.getContext();
      if (!glx.getExtension('EXT_color_buffer_float') &&
          !glx.getExtension('EXT_color_buffer_half_float')) {
        console.warn('no float colour-buffer extension — skipping PMREM sky env');
        return null;
      }
    } catch (e) { /* assume supported */ }
    try {
      var pmrem = new THREE.PMREMGenerator(renderer);
      var es = new THREE.Scene();
      var R = 50;
      var dome = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 16), tr.skyMat);
      es.add(dome);
      if (tr.sunSprite) {
        var ss = tr.sunSprite.clone();
        var sl = tr.sunSprite.position.length();
        ss.position.copy(tr.sunSprite.position).multiplyScalar((R - 4) / sl);
        ss.scale.multiplyScalar((R - 4) / sl);
        es.add(ss);
      }
      (tr.clouds || []).forEach(function (cs) {
        var cl = cs.clone();
        var l = cs.position.length();
        cl.position.copy(cs.position).multiplyScalar((R - 6) / l);
        cl.scale.multiplyScalar((R - 6) / l);
        es.add(cl);
      });
      var rt = pmrem.fromScene(es, 0, 0.1, R * 2);
      pmrem.dispose();
      dome.geometry.dispose();
      return rt;
    } catch (e) {
      console.warn('sky environment generation failed — using painted env map', e);
      return null;
    }
  }

  var composer = null, composerTried = false;

  /* Phase 5 — cheap vignette + colour grade, appended after gamma
     correction so contrast/saturation work on perceptual sRGB values.
     No LUT assets; grade lives entirely in this shader. */
  var RallyGradeShader = {
    uniforms: {
      tDiffuse: { value: null },
      vignette: { value: 0.34 },
      saturation: { value: 1.06 },
      contrast: { value: 1.03 },
      tint: { value: new THREE.Color(1.0, 0.995, 0.985) }
    },
    vertexShader:
      'varying vec2 vUv;\nvoid main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:
      'uniform sampler2D tDiffuse;uniform float vignette;uniform float saturation;uniform float contrast;uniform vec3 tint;\nvarying vec2 vUv;\n' +
      'void main(){vec4 c=texture2D(tDiffuse,vUv);' +
      'vec2 p=vUv-0.5;float d=length(p);' +
      'c.rgb*=1.0-vignette*smoothstep(0.32,0.72,d);' +
      'float l=dot(c.rgb,vec3(0.2126,0.7152,0.0722));' +
      'c.rgb=mix(vec3(l),c.rgb,saturation);' +
      'c.rgb=(c.rgb-0.5)*contrast+0.5;' +
      'c.rgb*=tint;' +
      'gl_FragColor=vec4(clamp(c.rgb,0.0,1.0),c.a);}'
  };

  /* SSAOPass removed from the chain: its depth-based occlusion saturated to
     full black on near geometry at this scene scale (near-black foreground,
     brighter distance). Scene now renders through RenderPass; gamma + grade
     are kept. */
  function makeComposer(sc, cam) {
    if (!THREE.EffectComposer || !THREE.RenderPass || !THREE.ShaderPass || !THREE.GammaCorrectionShader) {
      console.warn('postprocessing scripts not loaded — rendering without composer');
      return null;
    }
    try {
      var c = new THREE.EffectComposer(renderer);
      c.addPass(new THREE.RenderPass(sc, cam));
      c.addPass(new THREE.ShaderPass(THREE.GammaCorrectionShader));
      c.addPass(new THREE.ShaderPass(RallyGradeShader));
      return c;
    } catch (e) {
      console.warn('composer setup failed — rendering without post-processing', e);
      return null;
    }
  }

  function radialTex(size, stops) {
    var cv = document.createElement('canvas'); cv.width = size; cv.height = size;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(size / 2, size / 2, size * 0.03, size / 2, size / 2, size / 2);
    stops.forEach(function (s) { gr.addColorStop(s[0], s[1]); });
    g.fillStyle = gr; g.fillRect(0, 0, size, size);
    return new THREE.CanvasTexture(cv);
  }
  var softTex = radialTex(64, [[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
  var rainTex = (function () {
    var cv = document.createElement('canvas');
    cv.width = 8; cv.height = 32;
    var g = cv.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 0, 32);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.9)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(2, 0, 4, 32);
    var t = new THREE.CanvasTexture(cv);
    t.__shared = true;
    return t;
  })();
  var shadowTex = radialTex(128, [[0, 'rgba(0,0,0,0.85)'], [0.55, 'rgba(0,0,0,0.25)'], [1, 'rgba(0,0,0,0)']]);

  var PART_VS =
    'attribute float size;attribute float alpha;attribute vec3 pcolor;' +
    'varying float vA;varying vec3 vC;' +
    'void main(){vC=pcolor;vA=alpha;vec4 mv=modelViewMatrix*vec4(position,1.0);' +
    'gl_PointSize=size*(260.0/-mv.z);gl_Position=projectionMatrix*mv;}';
  var PART_FS =
    'varying float vA;varying vec3 vC;' +
    'void main(){gl_FragColor=vec4(vC,vA*smoothstep(0.5,0.12,length(gl_PointCoord-0.5))*0.85);}';

  function ParticlePool(max) {
    this.max = max; this.ring = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.grow = new Float32Array(max);
    for (var i = 0; i < max; i++) this.pos[i * 3 + 1] = -999;
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('pcolor', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    var mat = new THREE.ShaderMaterial({
      vertexShader: PART_VS, fragmentShader: PART_FS,
      transparent: true, depthWrite: false
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.geo = geo;
  }
  ParticlePool.prototype.spawn = function (x, y, z, vx, vy, vz, r, g, b, size, life, grow) {
    this.ring = (this.ring + 1) % this.max;
    var i = this.ring;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b;
    this.size[i] = size; this.alpha[i] = 1;
    this.life[i] = life; this.maxLife[i] = life; this.grow[i] = grow || 0;
  };
  ParticlePool.prototype.update = function (dt) {
    for (var i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.alpha[i] = 0; this.pos[i * 3 + 1] = -999; continue; }
      this.alpha[i] = this.life[i] / this.maxLife[i];
      if (this.grow[i]) this.size[i] += this.grow[i] * dt;
      this.vel[i * 3 + 1] -= 3.4 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
  };

  /* ---------------- skid marks ---------------- */
  var SKID_TINT = { asphalt: 0x131316, gravel: 0x2b241d, snow: 0x66727f };

  function SkidMarks(max) {
    this.max = max;
    this.head = 0;
    this.pos = new Float32Array(max * 12);
    this.col = new Float32Array(max * 16);
    this.live = new Uint8Array(max);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.base = new Float32Array(max);
    this.prev = [];
    this.tint = new THREE.Color(SKID_TINT.asphalt);
    var idx = new Uint16Array(max * 6);
    for (var q = 0; q < max; q++) {
      var b = q * 4;
      idx[q * 6] = b; idx[q * 6 + 1] = b + 1; idx[q * 6 + 2] = b + 2;
      idx[q * 6 + 3] = b; idx[q * 6 + 4] = b + 2; idx[q * 6 + 5] = b + 3;
    }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    var mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.geo = geo;
  }

  SkidMarks.prototype.setSurface = function (name) {
    this.tint.setHex(SKID_TINT[name] || SKID_TINT.asphalt);
  };

  SkidMarks.prototype.key = function (carIdx, side) {
    return carIdx * 2 + (side > 0 ? 1 : 0);
  };

  SkidMarks.prototype.track = function (carIdx, side, x, z) {
    this.prev[this.key(carIdx, side)] = { x: x, z: z };
  };

  SkidMarks.prototype.stamp = function (carIdx, side, x, z, strength) {
    var k = this.key(carIdx, side);
    var pv = this.prev[k];
    this.prev[k] = { x: x, z: z };
    if (!pv) return;
    var dx = x - pv.x, dz = z - pv.z;
    var len = Math.sqrt(dx * dx + dz * dz);
    if (len < 0.4 || len > 6) return;
    var qi = this.head;
    this.head = (this.head + 1) % this.max;
    var nx = -dz / len, nz = dx / len;
    var w = 0.12 + 0.07 * strength;
    var ox = nx * w, oz = nz * w;
    var y0 = groundY(pv.x, pv.z) + 0.05;
    var y1 = groundY(x, z) + 0.05;
    var o = qi * 12;
    this.pos[o] = pv.x + ox; this.pos[o + 1] = y0; this.pos[o + 2] = pv.z + oz;
    this.pos[o + 3] = pv.x - ox; this.pos[o + 4] = y0; this.pos[o + 5] = pv.z - oz;
    this.pos[o + 6] = x - ox; this.pos[o + 7] = y1; this.pos[o + 8] = z - oz;
    this.pos[o + 9] = x + ox; this.pos[o + 10] = y1; this.pos[o + 11] = z + oz;
    var a = clamp(0.16 + strength * 0.56, 0, 0.72);
    var r = this.tint.r, g = this.tint.g, b = this.tint.b;
    var c = qi * 16;
    for (var v = 0; v < 4; v++) {
      this.col[c + v * 4] = r;
      this.col[c + v * 4 + 1] = g;
      this.col[c + v * 4 + 2] = b;
      this.col[c + v * 4 + 3] = a;
    }
    this.age[qi] = 0;
    this.life[qi] = 4 + Math.random() * 2.5;
    this.base[qi] = a;
    this.live[qi] = 1;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  };

  SkidMarks.prototype.update = function (dt) {
    var col = this.col, dirty = false;
    for (var q = 0; q < this.max; q++) {
      if (!this.live[q]) continue;
      dirty = true;
      this.age[q] += dt;
      var t = this.age[q] / this.life[q];
      var c = q * 16;
      if (t >= 1) {
        this.live[q] = 0;
        col[c + 3] = 0; col[c + 7] = 0; col[c + 11] = 0; col[c + 15] = 0;
        continue;
      }
      var a = this.base[q] * (1 - t) * (1 - t);
      col[c + 3] = a; col[c + 7] = a; col[c + 11] = a; col[c + 15] = a;
    }
    if (dirty) this.geo.attributes.color.needsUpdate = true;
  };

  function Snowfall(count) {
    this.n = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count);
    for (var i = 0; i < count; i++) {
      this.pos[i * 3] = (Math.random() - 0.5) * 70;
      this.pos[i * 3 + 1] = Math.random() * 34;
      this.pos[i * 3 + 2] = (Math.random() - 0.5) * 70;
      this.vel[i] = 1.6 + Math.random() * 2.4;
    }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    var mat = new THREE.PointsMaterial({
      color: 0xffffff, size: 0.16, map: softTex,
      transparent: true, opacity: 0.85, depthWrite: false
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.geo = geo;
  }
  Snowfall.prototype.update = function (dt, cx, cy, cz) {
    for (var i = 0; i < this.n; i++) {
      this.pos[i * 3 + 1] -= this.vel[i] * dt;
      this.pos[i * 3] += Math.sin(this.pos[i * 3 + 1] * 0.6 + i) * 0.5 * dt;
      if (this.pos[i * 3 + 1] < cy - 8) this.pos[i * 3 + 1] += 34;
      if (this.pos[i * 3] - cx > 35) this.pos[i * 3] -= 70;
      if (this.pos[i * 3] - cx < -35) this.pos[i * 3] += 70;
      if (this.pos[i * 3 + 2] - cz > 35) this.pos[i * 3 + 2] -= 70;
      if (this.pos[i * 3 + 2] - cz < -35) this.pos[i * 3 + 2] += 70;
    }
    this.geo.attributes.position.needsUpdate = true;
  };

  function Rainfall(count) {
    this.n = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count);
    for (var i = 0; i < count; i++) {
      this.pos[i * 3] = (Math.random() - 0.5) * 90;
      this.pos[i * 3 + 1] = Math.random() * 40;
      this.pos[i * 3 + 2] = (Math.random() - 0.5) * 90;
      this.vel[i] = 16 + Math.random() * 12;
    }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    var mat = new THREE.PointsMaterial({
      color: 0xa9bccd, size: 0.34, map: rainTex,
      transparent: true, opacity: 0.5, depthWrite: false
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.geo = geo;
  }
  Rainfall.prototype.update = function (dt, cx, cy, cz) {
    for (var i = 0; i < this.n; i++) {
      this.pos[i * 3 + 1] -= this.vel[i] * dt;
      this.pos[i * 3] += 2.4 * dt;
      if (this.pos[i * 3 + 1] < cy - 10) {
        this.pos[i * 3 + 1] += 40;
        this.pos[i * 3] = cx + (Math.random() - 0.5) * 90;
        this.pos[i * 3 + 2] = cz + (Math.random() - 0.5) * 90;
      }
      if (this.pos[i * 3] - cx > 45) this.pos[i * 3] -= 90;
      if (this.pos[i * 3] - cx < -45) this.pos[i * 3] += 90;
      if (this.pos[i * 3 + 2] - cz > 45) this.pos[i * 3 + 2] -= 90;
      if (this.pos[i * 3 + 2] - cz < -45) this.pos[i * 3 + 2] += 90;
    }
    this.geo.attributes.position.needsUpdate = true;
  };

  var audio = new RallyAudio();
  var scene = null, track = null, physList = [];
  var state = 'menu', prevState = 'racing';
  var cars = [], player = null;
  var totalLaps = 3;
  var raceTime = 0, countdownT = 0, countdownLast = -1;
  var camMode = 0;
  var shake = 0;
  var keys = {};
  var prevTime = performance.now();
  var selectedTrack = null, selectedCar = CARS[0];
  var currentTOD = 'sunset';
  var muted = false;
  var particles = null, snow = null, rainFx = null, skids = null;
  var currentWeather = 'auto';
  var weatherGripMul = 1;
  var sunElevOverride = null;
  var currentHandling = 'arcade';
  var camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), camFov = 62;
  var miniCX = 0, miniCZ = 0, miniSpan = 1;
  var msgTimer = 0;

  var hud = {
    root: document.getElementById('hud'),
    speed: document.getElementById('speed-val'),
    gear: document.getElementById('gear-val'),
    pos: document.getElementById('pos-val'),
    lap: document.getElementById('lap-val'),
    time: document.getElementById('time-val'),
    surface: document.getElementById('hud-surface'),
    msg: document.getElementById('hud-msg'),
    minimap: document.getElementById('minimap')
  };
  var miniCtx = hud.minimap.getContext('2d');

  var wrongEl = document.createElement('div');
  wrongEl.textContent = 'WRONG WAY';
  wrongEl.style.cssText = 'position:absolute;left:50%;top:26%;transform:translateX(-50%);' +
    'font-size:42px;font-weight:900;font-style:italic;color:#ff4d4d;letter-spacing:.08em;' +
    'text-shadow:0 2px 18px rgba(0,0,0,.8);display:none';
  hud.root.appendChild(wrongEl);
  var blinkOn = true;
  setInterval(function () {
    if (wrongEl.style.display === 'block') {
      blinkOn = !blinkOn;
      wrongEl.style.opacity = blinkOn ? '1' : '0.3';
    }
  }, 350);

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function fmtTime(t) {
    var m = Math.floor(t / 60), s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  /* ---------------- world lifecycle ---------------- */
  function disposeScene(sc) {
    sc.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        var mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(function (m) {
          for (var k in m) {
            var v = m[k];
            if (v && v.isTexture && v !== envMap && v !== softTex && v !== shadowTex && !v.__shared) v.dispose();
          }
          m.dispose();
        });
      }
    });
  }

  function groundY(x, z) {
    var q = track.queryNearest(x, z);
    var h = track.heightAt(x, z);
    if (q.d < track.hw + 0.8) h = Math.max(h, track.roadElevAt(x, z, q) + 0.06);
    return h;
  }

  function makeContactShadow() {
    var geo = new THREE.PlaneGeometry(2.05, 4.2);
    geo.rotateX(-Math.PI / 2);
    var m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: shadowTex, transparent: true, opacity: 0.5, depthWrite: false
    }));
    m.renderOrder = 2;
    return m;
  }

  function aiSpecFrom(base) {
    var s = JSON.parse(JSON.stringify(base));
    var col = new THREE.Color(s.colors.body);
    col.offsetHSL((Math.random() - 0.5) * 0.09, 0, (Math.random() - 0.5) * 0.16);
    s.colors.body = col.getHex();
    s.stats.accel *= 0.95 + Math.random() * 0.08;
    s.stats.top *= 0.96 + Math.random() * 0.07;
    return s;
  }

  function createCar(spec, isPlayer, name) {
    var mesh = buildCar(spec, isPlayer);
    var phys = new CarPhysics(spec);
    /* headlight spots deliberately cast no shadows: they rake the road at a
       ~2° grazing angle, where shadow-map acne can swallow the whole pool */
    return {
      phys: phys, mesh: mesh, isPlayer: isPlayer, name: name,
      ai: null, trackIdx: 0, lastIdx: 0, traveled: 0, startIdx: 0,
      lapsDone: 0, lapStart: 0, bestLap: Infinity,
      finished: false, finishTime: 0, prevGear: 1,
      braking: false, dustAcc: 0, smokeAcc: 0, wrongT: 0, shadow: null, lastInput: null
    };
  }

  var AI_NAMES = ['S. OGIER', 'S. LOEB', 'O. TĀNAK', 'K. HIRVONEN', 'E. LAPPI'];
  var AI_SPECS = [1, 0, 2, 1, 0];

  function buildWorld(trackCfg, playerSpec) {
    if (scene) disposeScene(scene);
    scene = new THREE.Scene();
    track = buildTrack(scene, trackCfg);
    if (envMapRT) { envMapRT.dispose(); envMapRT = null; }
    envMapRT = makeSkyEnvironment(track);
    if (envMapRT) envMap = envMapRT.texture;
    else { envMap = makeEnvMap(); envMap.mapping = THREE.EquirectangularReflectionMapping; }
    scene.environment = skyTooDark(trackCfg.theme) ? null : envMap;
    renderer.toneMappingExposure = trackCfg.theme.exposure || 1.05;
    if (!composerTried) { composerTried = true; composer = makeComposer(scene, camera); }
    else if (composer) composer.passes[0].scene = scene;

    particles = new ParticlePool(3000);
    skids = new SkidMarks(1400);
    skids.setSurface(trackCfg.surface);
    scene.add(skids.mesh);
    scene.add(particles.points);
    snow = trackCfg.theme.snowfall ? new Snowfall(500) : null;
    if (snow) scene.add(snow.points);

    rainFx = null;
    var natW = trackCfg.surface === 'snow' ? 'snow' : 'clear';
    var weather = currentWeather === 'auto' ? natW : currentWeather;
    weatherGripMul = weather === 'rain' ? 0.8 : (weather === 'snow' && natW !== 'snow') ? 0.65 : 1;
    if (snow) snow.points.visible = weather !== 'clear';
    if (weather === 'rain') {
      if (track.roadMat) {
        var rm = track.roadMat;
        if (trackCfg.surface === 'asphalt') { rm.color.set(0x7c8894); rm.roughness = 0.24; rm.metalness = 0.14; }
        else if (trackCfg.surface === 'snow') { rm.color.set(0xb9c6d4); rm.roughness = 0.42; rm.metalness = 0.05; }
        else { rm.color.set(0x6e6355); rm.roughness = 0.5; rm.metalness = 0.04; }
        rm.envMapIntensity = 1.6;
        if (rm.normalScale) rm.normalScale.set(0.3, 0.3);
        rm.needsUpdate = true;
      }
      if (scene.fog) { scene.fog.color.lerp(new THREE.Color(0x626b74), 0.35); scene.background.copy(scene.fog.color); }
      rainFx = new Rainfall(1400);
      scene.add(rainFx.points);
    } else if (weather === 'snow' && natW !== 'snow') {
      if (track.roadMat) { track.roadMat.color.set(0xdde5ee); track.roadMat.roughness = 0.85; track.roadMat.needsUpdate = true; }
      if (!snow) { snow = new Snowfall(650); scene.add(snow.points); }
    }

    cars = [];

    cars = [];
    for (var i = 0; i < 5; i++) {
      var c = createCar(aiSpecFrom(CARS[AI_SPECS[i]]), false, AI_NAMES[i]);
      c.ai = new AIDriver(track, 0.86 + Math.random() * 0.13, i);
      cars.push(c);
    }
    player = createCar(playerSpec, true, 'YOU');
    cars.push(player);
    cars.forEach(function (c) {
      scene.add(c.mesh.root);
      c.shadow = makeContactShadow();
      scene.add(c.shadow);
    });
    if (currentTOD === 'night') {
      /* guaranteed local light source: a cool "moon glow" point light riding
         above the player car so the road around it can never render black */
      var moonGlow = new THREE.PointLight(0xa8bce8, 10, 65, 1.25);
      moonGlow.position.set(0, 5.5, 0);
      player.mesh.root.add(moonGlow);
    }

    var todLights = currentTOD === 'night'
      ? { head: 2.6, tail: 1.2, glow: 0.75, spot: 50, bldg: 0.9, lamp: 1.7 }
      : (currentTOD === 'sunset' || currentTOD === 'dawn')
        ? { head: 1.1, tail: 0.8, glow: 0.38, spot: 14, bldg: 0.35, lamp: 0.8 }
        : { head: 0.55, tail: 0.5, glow: 0.10, spot: 0, bldg: 0, lamp: 0.05 };
    cars.forEach(function (c) {
      c.tailBase = todLights.tail;
      c.mesh.lightMat.emissiveIntensity = todLights.head;
      if (c.mesh.glowMat) c.mesh.glowMat.opacity = todLights.glow;
      if (c.mesh.spots) c.mesh.spots.forEach(function (sl) { sl.intensity = todLights.spot; });
    });
    if (track.buildingMat) track.buildingMat.emissiveIntensity = todLights.bldg;
    if (track.lampMat) track.lampMat.emissiveIntensity = todLights.lamp;

    cars.forEach(function (c, slot) {
      var idx = ((track.N - 10 - slot * 7) % track.N + track.N) % track.N;
      var lat = (slot % 2 ? -2.8 : 2.8);
      var x = track.px[idx] + track.sx[idx] * lat;
      var z = track.pz[idx] + track.sz[idx] * lat;
      c.phys.reset(x, z, track.headingAt(idx));
      c.phys.progress = idx * track.ds;
      c.trackIdx = idx; c.lastIdx = idx;
      c.traveled = idx; c.startIdx = idx;
      c.lapsDone = 0; c.lapStart = 0; c.bestLap = Infinity;
      c.finished = false; c.wrongT = 0; c.prevGear = 1;
    });

    physList = cars.map(function (c) { return c.phys; });

    computeMiniBounds();
    syncCars();
    initCamera();

    state = 'countdown';
    countdownT = 3.0;
    countdownLast = -1;
    raceTime = 0;
    msgTimer = 0;
    hud.msg.classList.remove('show');
    wrongEl.style.display = 'none';
    wrongShown = false;
    hud.surface.textContent = trackCfg.sub;
    hud.root.classList.remove('hidden');
    hud.root.classList.remove('hidden');
    hideAllMenus();
  }

  /* ---------------- input ---------------- */
  var steerRamp = 0;

  window.addEventListener('keydown', function (e) {
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'Space') {
      e.preventDefault();
    }
    keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === 'KeyC') camMode = (camMode + 1) % 3;
    if (e.code === 'KeyM') toggleMute();
    if (e.code === 'KeyR' && (state === 'racing' || state === 'countdown')) respawnCar(player);
    if (e.code === 'Escape') {
      if (state === 'racing' || state === 'countdown') pauseGame();
      else if (state === 'paused') resumeGame();
    }
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { keys = {}; steerRamp = 0; });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && (state === 'racing' || state === 'countdown')) pauseGame();
  });

  function playerInput(dt) {
    var target = 0;
    if (keys['KeyA'] || keys['ArrowLeft']) target = -1;
    else if (keys['KeyD'] || keys['ArrowRight']) target = 1;
    var rate = target === 0 ? 7 : 3.2;
    steerRamp += clamp(target - steerRamp, -rate * dt, rate * dt);
    return {
      throttle: (keys['KeyW'] || keys['ArrowUp']) ? 1 : 0,
      brake: (keys['KeyS'] || keys['ArrowDown']) ? 1 : 0,
      steer: steerRamp,
      handbrake: !!(keys['Space'] || keys['ShiftLeft'])
    };
  }

  /* ---------------- surface & progress ---------------- */
  function surfaceFor(x, z) {
    var q = track.queryNearest(x, z);
    var off = q.d > track.hw + 1.2;
    var hm = currentHandling === 'sim' ? 0.6 : 1;
    return { gripMul: track.cfg.grip * weatherGripMul * hm * (off ? 0.55 : 1), offroad: off };
  }

  function updateCarProgress(c, dt) {
    var p = c.phys;
    var q = track.queryNearest(p.pos.x, p.pos.z);
    var N = track.N;
    var fwd = (q.idx - c.lastIdx + N) % N;
    var bwd = (c.lastIdx - q.idx + N) % N;
    c.traveled += (fwd <= N * 0.5) ? fwd : -bwd;
    c.lastIdx = q.idx;
    c.trackIdx = q.idx;
    p.trackIdx = q.idx;
    p.progress = c.traveled * track.ds;

    var fx = Math.sin(p.heading), fz = Math.cos(p.heading);
    var dot = fx * track.tx[q.idx] + fz * track.tz[q.idx];
    if (dot < -0.3 && p.speed() > 2.5) c.wrongT += dt; else c.wrongT = 0;

    var laps = Math.floor((c.traveled - c.startIdx) / N);
    if (laps > c.lapsDone) {
      if (laps >= 1) {
        var lapT = raceTime - c.lapStart;
        if (lapT < c.bestLap) c.bestLap = lapT;
        c.lapStart = raceTime;
      }
      c.lapsDone = laps;
      if (laps >= totalLaps && !c.finished) {
        c.finished = true;
        c.finishTime = raceTime;
        if (c.isPlayer) finishRace();
      }
    } else if (laps < 0) {
      c.lapsDone = 0;
    }
  }

  function respawnCar(c) {
    var idx = c.trackIdx;
    c.phys.reset(track.px[idx], track.pz[idx], track.headingAt(idx));
    c.lastIdx = idx;
  }

  /* ---------------- collisions ---------------- */
  function collideCars() {
    for (var i = 0; i < cars.length; i++) {
      for (var j = i + 1; j < cars.length; j++) {
        var a = cars[i].phys, b = cars[j].phys;
        var dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        var d2 = dx * dx + dz * dz;
        if (d2 > 9 || d2 < 1e-6) continue;
        var d = Math.sqrt(d2);
        var nx = dx / d, nz = dz / d;
        var push = (3 - d) * 0.5;
        a.pos.x -= nx * push; a.pos.z -= nz * push;
        b.pos.x += nx * push; b.pos.z += nz * push;
        var rel = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
        if (rel < 0) {
          var imp = -rel * 0.55;
          a.vel.x -= nx * imp; a.vel.z -= nz * imp;
          b.vel.x += nx * imp; b.vel.z += nz * imp;
          if (cars[i].isPlayer || cars[j].isPlayer) {
            shake = Math.min(1, shake + Math.min(0.5, -rel * 0.035));
            audio.thud(Math.min(1, -rel / 12));
          }
        }
      }
    }
  }

  function collideStatic() {
    for (var i = 0; i < cars.length; i++) {
      var c = cars[i], p = c.phys;
      var list = track.queryColliders(p.pos.x, p.pos.z, 3.5);
      for (var k = 0; k < list.length; k++) {
        var col = list[k];
        var dx = p.pos.x - col.x, dz = p.pos.z - col.z;
        var rr = col.r + 1.25;
        var d2 = dx * dx + dz * dz;
        if (d2 > rr * rr || d2 < 1e-6) continue;
        var d = Math.sqrt(d2);
        var nx = dx / d, nz = dz / d;
        p.pos.x = col.x + nx * rr;
        p.pos.z = col.z + nz * rr;
        var vn = p.vel.x * nx + p.vel.z * nz;
        if (vn < 0) {
          p.vel.x -= nx * vn * 1.6;
          p.vel.z -= vn * nz * 1.6;
          p.vel.x *= 0.8; p.vel.z *= 0.8;
          if (c.isPlayer && -vn > 3) {
            shake = Math.min(1, shake + Math.min(0.7, -vn * 0.05));
            audio.thud(Math.min(1, -vn / 10));
            flash('flash-crash');
          }
        }
      }
    }
  }

  function boundaryClamp(c) {
    var p = c.phys;
    var d = Math.sqrt(p.pos.x * p.pos.x + p.pos.z * p.pos.z);
    if (d <= 430) return;
    var nx = p.pos.x / d, nz = p.pos.z / d;
    p.pos.x = nx * 430; p.pos.z = nz * 430;
    var vn = p.vel.x * nx + p.vel.z * nz;
    if (vn > 0) { p.vel.x -= nx * vn; p.vel.z -= nz * vn; }
  }

  function stepPhysics(dt) {
    var sub = 2, h = dt / sub;
    for (var s = 0; s < sub; s++) {
      for (var i = 0; i < cars.length; i++) {
        var c = cars[i];
        var input;
        if (state !== 'racing') {
          input = { throttle: 0, brake: 0, steer: 0, handbrake: true };
        } else if (c.isPlayer) {
          input = playerInput(h);
        } else {
          input = c.ai.update(h, c.phys, physList, player.phys.progress);
          if (input._reset) respawnCar(c);
        }
        var surf = surfaceFor(c.phys.pos.x, c.phys.pos.z);
        c.phys.step(h, input, surf);
        updateCarProgress(c, h);
      }
      collideCars();
    }
    collideStatic();
    for (var b = 0; b < cars.length; b++) boundaryClamp(cars[b]);
  }

  /* ---------------- race state ---------------- */
  function updateCountdown(dt) {
    countdownT -= dt;
    var n = Math.ceil(countdownT);
    if (n !== countdownLast) {
      countdownLast = n;
      if (n >= 1) { announce(String(n), '', 0.95); audio.countdown(n); }
      else { announce('GO!', '', 1.1); audio.countdown(0); }
    }
    if (countdownT <= 0) {
      state = 'racing';
      raceTime = 0;
      for (var i = 0; i < cars.length; i++) cars[i].lapStart = 0;
    }
  }

  function raceOrder() {
    return cars.slice().sort(function (a, b) {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.finishTime - b.finishTime;
      return b.traveled - a.traveled;
    });
  }

  function finishRace() {
    state = 'finished';
    flash('flash-finish');
    audio.beep(660, 0.12, 0.5);
    setTimeout(function () { audio.beep(880, 0.25, 0.5); }, 130);
    var order = raceOrder();
    var html = '';
    for (var i = 0; i < order.length; i++) {
      var c = order[i];
      html += '<div class="result-row' + (c.isPlayer ? ' me' : '') + '">' +
        '<span>' + (i + 1) + '</span><span>' + c.name + '</span><span>' +
        (c.finished ? fmtTime(c.finishTime) : '&mdash;') + '</span></div>';
    }
    document.getElementById('finish-results').innerHTML = html;
    var myPos = order.indexOf(player) + 1;
    document.getElementById('finish-title').textContent =
      myPos === 1 ? 'STAGE WINNER!' : 'STAGE COMPLETE — P' + myPos;
    setTimeout(function () { showScreen('menu-finish'); }, 1600);
  }

  /* ---------------- camera ---------------- */
  function initCamera() {
    var p = player.phys;
    var gy = groundY(p.pos.x, p.pos.z);
    camPos.set(p.pos.x - Math.sin(p.heading) * 9, gy + 4, p.pos.z - Math.cos(p.heading) * 9);
    camLook.set(p.pos.x, gy + 1.4, p.pos.z);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
  }

  function updateCamera(dt) {
    var p = player.phys;
    var spd = p.speed();
    var fx = Math.sin(p.heading), fz = Math.cos(p.heading);
    var gy = groundY(p.pos.x, p.pos.z);

    if (camMode === 2) {
      camPos.set(p.pos.x + fx * 0.3, gy + 1.34, p.pos.z + fz * 0.3);
      camLook.set(p.pos.x + fx * 16, gy + 1.7, p.pos.z + fz * 16);
    } else {
      var dist = camMode === 1 ? 13.5 : 8.6;
      var height = camMode === 1 ? 6.4 : 3.7;
      var tx = p.pos.x - fx * dist;
      var tz = p.pos.z - fz * dist;
      var k = 1 - Math.pow(0.002, dt);
      camPos.x += (tx - camPos.x) * k;
      camPos.z += (tz - camPos.z) * k;
      var ty = Math.max(gy, groundY(tx, tz)) + height;
      camPos.y += (ty - camPos.y) * Math.min(1, k * 0.85);
      var cg = groundY(camPos.x, camPos.z) + 1.1;
      if (camPos.y < cg) camPos.y = cg;
      var la = 6 + spd * 0.28;
      camLook.x += (p.pos.x + fx * la - camLook.x) * k;
      camLook.y += (gy + 1.5 - camLook.y) * k;
      camLook.z += (p.pos.z + fz * la - camLook.z) * k;
    }

    if (shake > 0) {
      shake = Math.max(0, shake - dt * 1.7);
      var s = shake * shake * 0.6;
      camPos.x += (Math.random() - 0.5) * s;
      camPos.y += (Math.random() - 0.5) * s * 0.6;
      camPos.z += (Math.random() - 0.5) * s;
    }
    camera.position.copy(camPos);
    camera.lookAt(camLook);

    var targetFov = (camMode === 2 ? 68 : 60) + clamp(spd * 0.5, 0, 20);
    camFov += (targetFov - camFov) * Math.min(1, dt * 2.5);
    camera.fov = camFov;
    camera.updateProjectionMatrix();
  }

  /* ---------------- ui helpers ---------------- */
  function announce(big, small, dur) {
    hud.msg.innerHTML = '<span class="big">' + big + '</span>' +
      (small ? '<span class="small">' + small + '</span>' : '');
    hud.msg.classList.add('show');
    msgTimer = dur || 1.5;
  }

  function flash(id) {
    var el = document.getElementById(id);
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
  }

  /* ---------------- car visual sync ---------------- */
  function syncCars(dt) {
    var susK = Math.min(1, (dt || 0.016) * 16);
    for (var i = 0; i < cars.length; i++) {
      var c = cars[i];
      var p = c.phys;
      var m = c.mesh;
      if (c.suspY == null) c.suspY = groundY(p.pos.x, p.pos.z);
      var gy = groundY(p.pos.x, p.pos.z);
      c.suspY += (gy - c.suspY) * susK;
      m.root.position.set(p.pos.x, c.suspY, p.pos.z);
      m.root.rotation.y = p.heading - Math.PI / 2;

      m.body.rotation.x = clamp(p.latG * 0.040, -0.12, 0.12);
      m.body.rotation.z = clamp(p.accelLong * 0.032, -0.08, 0.08);

      for (var w = 0; w < m.wheels.length; w++) {
        var wh = m.wheels[w];
        if (wh.front) wh.group.rotation.y = -p.steerAngle;
        if (wh.spin) wh.spin.rotation.z = -p.wheelSpin;
        else wh.group.rotation.z = -p.wheelSpin;
      }

      var brake = c.isPlayer
        ? ((keys['KeyS'] || keys['ArrowDown']) ? 1 : 0)
        : (c.lastInput ? c.lastInput.brake : 0);
      m.tailMat.emissiveIntensity = (c.tailBase != null ? c.tailBase : 0.5) + brake * 2.6;

      c.shadow.position.set(p.pos.x, gy + 0.04, p.pos.z);
      c.shadow.rotation.y = p.heading;
    }
  }

  /* ---------------- shadow follow ---------------- */
  function updateShadowFollow() {
    if (!track || !player) return;
    var pp = player.phys.pos;
    var snap = 160 / 2048;
    var qx = Math.round(pp.x / snap) * snap;
    var qz = Math.round(pp.z / snap) * snap;
    var qy = Math.round(groundY(qx, qz) / snap) * snap;
    var sd = track.sunDir;
    track.sun.target.position.set(qx, qy, qz);
    track.sun.position.set(qx + sd.x * 200, qy + sd.y * 200, qz + sd.z * 200);
    if (track.fill) {
      var fd = track.fillDir;
      track.fill.target.position.set(qx, qy, qz);
      track.fill.position.set(qx + fd.x * 260, qy + fd.y * 260, qz + fd.z * 260);
    }
  }

  /* ---------------- dust & spray ---------------- */
  var _dc = new THREE.Color();

  function updateDust(dt) {
    var th = track.theme;
    _dc.set(th.particles.color);
    for (var i = 0; i < cars.length; i++) {
      var c = cars[i];
      var p = c.phys;
      var spd = p.speed();
      if (spd < 2.5) continue;
      var slip = clamp(Math.abs(p.slip) * 1.5, 0, 1);
      var rate = spd * (0.35 + slip * 1.8 + (p.offroad ? 0.9 : 0));
      c.dustAcc += rate * dt;
      var n = Math.min(3, Math.floor(c.dustAcc));
      c.dustAcc -= Math.floor(c.dustAcc);
      if (n <= 0) continue;
      var gy = groundY(p.pos.x, p.pos.z);
      var fx = Math.sin(p.heading), fz = Math.cos(p.heading);
      var rx = -fz, rz = fx;
      var dims = p.spec.dims;
      for (var j = 0; j < n; j++) {
        var side = (j % 2) ? 1 : -1;
        var lx = -dims.wb * 0.5;
        var lz = side * dims.W * 0.42;
        var wx = p.pos.x + fx * lx + rx * lz;
        var wz = p.pos.z + fz * lx + rz * lz;
        var back = 1.2 + Math.random() * 1.6;
        particles.spawn(
          wx, gy + 0.18, wz,
          -fx * back + (Math.random() - 0.5) * 1.6,
          0.9 + Math.random() * 1.7,
          -fz * back + (Math.random() - 0.5) * 1.6,
          _dc.r, _dc.g, _dc.b,
          th.particles.size * (0.7 + Math.random() * 0.7),
          0.45 + Math.random() * 0.5
        );
      }
    }
  }

  function updateSkids() {
    if (!skids) return;
    for (var i = 0; i < cars.length; i++) {
      var p = cars[i].phys;
      var slip = clamp((Math.abs(p.slip) - 0.16) * 2.4, 0, 1);
      var stamp = slip > 0.05 && p.speed() > 3;
      var fx = Math.sin(p.heading), fz = Math.cos(p.heading);
      var dims = p.spec.dims;
      var lx = -dims.wb * 0.5;
      for (var s = 0; s < 2; s++) {
        var side = s ? 1 : -1;
        var lz = side * dims.W * 0.42;
        var wx = p.pos.x + fx * lx - fz * lz;
        var wz = p.pos.z + fz * lx + fx * lz;
        if (stamp) skids.stamp(i, side, wx, wz, slip);
        else skids.track(i, side, wx, wz);
      }
    }
  }

  /* ---------------- audio ---------------- */
  function silenceAudio() {
    audio.setEngine(0, 0, false);
    audio.setScreech(0);
    audio.setRumble(0);
    audio.setSnow(0);
    audio.setWind(0);
  }

  function toggleMute() {
    muted = !muted;
    audio.setMuted(muted);
    announce(muted ? 'SOUND OFF' : 'SOUND ON', '', 0.8);
  }

  function updateAudio() {
    var p = player.phys;
    var active = state !== 'menu' && state !== 'paused';
    var thr = (keys['KeyW'] || keys['ArrowUp']) ? 1 : 0.15;
    audio.setEngine(p.rpm01, thr, active);
    var slip = clamp((Math.abs(p.slip) - 0.3) * 2.2, 0, 1) * clamp(p.speed() / 10, 0, 1);
    audio.setScreech(slip);
    audio.setRumble(p.offroad ? clamp(p.speed() / 18, 0, 1) : 0);
    audio.setSnow(track.cfg.surface === 'snow' ? clamp(p.speed() / 16, 0, 1) * (p.offroad ? 1 : 0.35) : 0);
    audio.setWind(clamp(p.speed() / 55, 0, 1));
    if (p.gear !== player.prevGear) {
      if (p.gear > player.prevGear) audio.gearPop();
      player.prevGear = p.gear;
    }
  }

  /* ---------------- HUD & minimap ---------------- */
  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return s[(v - 20) % 10] || s[v] || s[0];
  }

  var wrongShown = false;

  function updateHUD(dt) {
    var p = player.phys;
    var order = raceOrder();
    var pos = order.indexOf(player) + 1;
    hud.speed.textContent = Math.round(p.speed() * 3.6);
    hud.gear.textContent = p.gear === 0 ? 'R' : (p.gear < 1 ? 'N' : String(p.gear));
    hud.time.textContent = fmtTime(raceTime);
    hud.pos.innerHTML = pos + '<small>' + ordinal(pos) + '</small> / ' + cars.length;
    hud.lap.textContent = Math.min(player.lapsDone + 1, totalLaps) + ' / ' + totalLaps;
    hud.surface.textContent = track.cfg.surface + (p.offroad ? '  ·  off road' : '');
    hud.surface.style.color = p.offroad ? '#ffb01f' : '#9fb0c8';

    var ww = player.wrongT > 1.2 && state === 'racing';
    if (ww !== wrongShown) {
      wrongShown = ww;
      wrongEl.style.display = ww ? 'block' : 'none';
    }
    if (msgTimer > 0) {
      msgTimer -= dt;
      if (msgTimer <= 0) hud.msg.classList.remove('show');
    }
    drawMinimap();
  }

  function computeMiniBounds() {
    var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (var i = 0; i < track.N; i++) {
      if (track.px[i] < minX) minX = track.px[i];
      if (track.px[i] > maxX) maxX = track.px[i];
      if (track.pz[i] < minZ) minZ = track.pz[i];
      if (track.pz[i] > maxZ) maxZ = track.pz[i];
    }
    miniCX = (minX + maxX) / 2;
    miniCZ = (minZ + maxZ) / 2;
    miniSpan = Math.max(maxX - minX, maxZ - minZ) * 1.12 + 1;
  }

  function drawMinimap() {
    var w = hud.minimap.width, h = hud.minimap.height;
    miniCtx.clearRect(0, 0, w, h);
    var sc = Math.min(w, h) - 20;
    var span = miniSpan;
    function mx(x) { return w / 2 + (x - miniCX) * (sc / span); }
    function mz(z) { return h / 2 + (z - miniCZ) * (sc / span); }
    miniCtx.beginPath();
    for (var i = 0; i <= track.N; i += 2) {
      var j = i % track.N;
      var x = mx(track.px[j]), y = mz(track.pz[j]);
      if (i === 0) miniCtx.moveTo(x, y); else miniCtx.lineTo(x, y);
    }
    miniCtx.closePath();
    miniCtx.lineJoin = 'round';
    miniCtx.lineWidth = 5;
    miniCtx.strokeStyle = 'rgba(255,255,255,.22)';
    miniCtx.stroke();
    miniCtx.lineWidth = 1.5;
    miniCtx.strokeStyle = 'rgba(255,255,255,.6)';
    miniCtx.stroke();
    miniCtx.fillStyle = '#ffb01f';
    miniCtx.fillRect(mx(track.px[0]) - 3, mz(track.pz[0]) - 3, 6, 6);
    for (var k = 0; k < cars.length; k++) {
      var c = cars[k];
      miniCtx.beginPath();
      miniCtx.arc(mx(c.phys.pos.x), mz(c.phys.pos.z), c.isPlayer ? 5 : 3.5, 0, Math.PI * 2);
      miniCtx.fillStyle = c.isPlayer ? '#ff5a1f' : 'rgba(200,212,228,.85)';
      miniCtx.fill();
    }
  }

  /* ---------------- menus ---------------- */
  var menuEls = ['menu-main', 'menu-car', 'menu-pause', 'menu-finish', 'loading']
    .map(function (id) { return document.getElementById(id); });

  function hideAllMenus() {
    menuEls.forEach(function (el) { el.classList.add('hidden'); });
  }

  function showScreen(id) {
    hideAllMenus();
    if (id) document.getElementById(id).classList.remove('hidden');
  }

  function withTOD(cfg) {
    var c = {};
    for (var k in cfg) if (Object.prototype.hasOwnProperty.call(cfg, k)) c[k] = cfg[k];
    c.theme = applyTimeOfDay(cfg.theme, currentTOD, sunElevOverride);
    return c;
  }

  function startBuild() {
    if (!selectedTrack) selectedTrack = TRACKS[0];
    if (!selectedCar) selectedCar = CARS[0];
    showScreen('loading');
    setTimeout(function () {
      try {
        buildWorld(withTOD(selectedTrack), selectedCar);
      } catch (err) {
        announce('BUILD ERROR', String(err.message), 4);
        console.error(err);
        showScreen('menu-car');
      }
    }, 60);
  }

  function pauseGame() {
    if (state !== 'racing' && state !== 'countdown') return;
    prevState = state;
    state = 'paused';
    silenceAudio();
    showScreen('menu-pause');
  }

  function resumeGame() {
    if (state !== 'paused') return;
    state = prevState;
    showScreen(null);
    prevTime = performance.now();
  }

  function quitToMenu() {
    state = 'menu';
    silenceAudio();
    showScreen('menu-main');
    hud.root.classList.add('hidden');
  }

  function hashCode(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) {
      h = (h * 31 + s.charCodeAt(i)) | 0;
    }
    return Math.abs(h) || 1;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function drawTrackIcon(cv, cfg) {
    var g = cv.getContext('2d');
    var w = cv.width, h = cv.height;
    var th = cfg.theme;
    var sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#' + new THREE.Color(th.skyTop).getHexString());
    sky.addColorStop(1, '#' + new THREE.Color(th.skyHorizon).getHexString());
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#' + new THREE.Color(th.terrain.a).getHexString();
    g.beginPath();
    g.ellipse(w / 2, h * 0.62, w * 0.75, h * 0.5, 0, 0, Math.PI * 2);
    g.fill();
    var rnd = mulberry32(hashCode(cfg.id));
    var cx = w / 2, cy = h * 0.55;
    var R = Math.min(w * 0.34, h * 0.6);
    var a1 = 0.16 + rnd() * 0.18, a2 = 0.08 + rnd() * 0.12;
    var f1 = 2 + Math.floor(rnd() * 2), f2 = 3 + Math.floor(rnd() * 3);
    function radiusAt(t) {
      return R * (1 + a1 * Math.sin(f1 * t + rnd.p1) + a2 * Math.sin(f2 * t + rnd.p2));
    }
    rnd.p1 = rnd() * 6.283;
    rnd.p2 = rnd() * 6.283;
    g.beginPath();
    for (var i = 0; i <= 96; i++) {
      var t = (i / 96) * Math.PI * 2;
      var r = radiusAt(t);
      var x = cx + Math.cos(t) * r;
      var y = cy + Math.sin(t) * r * 0.62;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(15,17,21,.9)';
    g.lineWidth = h * 0.15;
    g.stroke();
    var roadCol = cfg.surface === 'snow' ? '#dfe8f2' : (cfg.surface === 'asphalt' ? '#5a6068' : '#c8b48c');
    g.strokeStyle = roadCol;
    g.lineWidth = h * 0.09;
    g.stroke();
    g.fillStyle = '#ffffff';
    var r0 = radiusAt(0);
    g.fillRect(cx + r0 - 2.5, cy - 2.5, 5, 5);
  }

  function makeStat(label, value) {
    var row = document.createElement('div');
    row.className = 'stat';
    var lab = document.createElement('span');
    lab.textContent = label;
    var bar = document.createElement('div');
    bar.className = 'bar';
    var fill = document.createElement('i');
    fill.style.width = Math.round(clamp(value, 0.05, 1) * 100) + '%';
    bar.appendChild(fill);
    row.appendChild(lab);
    row.appendChild(bar);
    return row;
  }

  function buildStageCards() {
    var box = document.getElementById('stage-select');
    box.innerHTML = '';
    TRACKS.forEach(function (t) {
      var card = document.createElement('div');
      card.className = 'card';
      var sw = document.createElement('div');
      sw.className = 'swatch';
      var cv = document.createElement('canvas');
      cv.width = 428; cv.height = 128;
      drawTrackIcon(cv, t);
      sw.appendChild(cv);
      card.appendChild(sw);
      var h = document.createElement('h3');
      h.textContent = t.name;
      card.appendChild(h);
      var sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = t.sub;
      card.appendChild(sub);
      var p = document.createElement('p');
      p.textContent = t.desc;
      card.appendChild(p);
      var stats = document.createElement('div');
      stats.className = 'stats';
      stats.appendChild(makeStat('Difficulty', t.difficulty / 5));
      stats.appendChild(makeStat('Grip', t.grip / 1.2));
      card.appendChild(stats);
      card.addEventListener('click', function () {
        selectedTrack = t;
        showScreen('menu-car');
      });
      box.appendChild(card);
    });
  }

  function buildCarCards() {
    var box = document.getElementById('car-select');
    box.innerHTML = '';
    CARS.forEach(function (spec) {
      var card = document.createElement('div');
      card.className = 'card' + (selectedCar === spec ? ' selected' : '');
      var sw = document.createElement('div');
      sw.className = 'swatch';
      var cv = document.createElement('canvas');
      cv.width = 428; cv.height = 128;
      drawCarIcon(cv, spec);
      sw.appendChild(cv);
      card.appendChild(sw);
      var h = document.createElement('h3');
      h.textContent = spec.name;
      card.appendChild(h);
      var sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = spec.era;
      card.appendChild(sub);
      var p = document.createElement('p');
      p.textContent = spec.desc;
      card.appendChild(p);
      var stats = document.createElement('div');
      stats.className = 'stats';
      stats.appendChild(makeStat('Accel', spec.stats.accel));
      stats.appendChild(makeStat('Top speed', spec.stats.top));
      stats.appendChild(makeStat('Grip', spec.stats.grip));
      card.appendChild(stats);
      card.addEventListener('click', function () {
        selectedCar = spec;
        var cards = box.querySelectorAll('.card');
        cards.forEach(function (c, i) {
          if (CARS[i] === spec) c.classList.add('selected');
          else c.classList.remove('selected');
        });
      });
      box.appendChild(card);
    });
  }

  function bindLapButtons() {
    var btns = document.querySelectorAll('#lap-select .lapbtn');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (o) { o.classList.remove('selected'); });
        b.classList.add('selected');
        totalLaps = parseInt(b.getAttribute('data-laps'), 10);
      });
    });
  }

  function bindTodButtons() {
    var btns = document.querySelectorAll('#tod-select .lapbtn');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (o) { o.classList.remove('selected'); });
        b.classList.add('selected');
        currentTOD = b.getAttribute('data-tod');
      });
    });
  }

  function bindWeatherButtons() {
    var btns = document.querySelectorAll('#weather-select .lapbtn');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (o) { o.classList.remove('selected'); });
        b.classList.add('selected');
        currentWeather = b.getAttribute('data-weather');
      });
    });
  }

  function bindHandlingButtons() {
    var btns = document.querySelectorAll('#handling-select .lapbtn');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (o) { o.classList.remove('selected'); });
        b.classList.add('selected');
        currentHandling = b.getAttribute('data-handling');
      });
    });
  }

  function bindSunSlider() {
    var sl = document.getElementById('sun-elev');
    var lab = document.getElementById('sun-elev-val');
    if (!sl) return;
    var apply = function () {
      sunElevOverride = parseFloat(sl.value);
      if (lab) lab.textContent = Math.round(sunElevOverride) + '°';
      if (currentTOD !== 'sunset') {
        currentTOD = 'sunset';
        document.querySelectorAll('#tod-select .lapbtn').forEach(function (b) {
          if (b.getAttribute('data-tod') === 'sunset') b.classList.add('selected');
          else b.classList.remove('selected');
        });
      }
    };
    sl.addEventListener('input', apply);
    sl.addEventListener('change', apply);
  }

  function bindButtons() {
    var startBtn = document.getElementById('btn-start-race');
    if (startBtn) startBtn.addEventListener('click', function () {
      audio.init();
      startBuild();
    });
    var backBtn = document.getElementById('btn-back-stage');
    if (backBtn) backBtn.addEventListener('click', function () { showScreen('menu-main'); });
    var resumeBtn = document.getElementById('btn-resume');
    if (resumeBtn) resumeBtn.addEventListener('click', resumeGame);
    var restartBtn = document.getElementById('btn-restart');
    if (restartBtn) restartBtn.addEventListener('click', function () { startBuild(); });
    var quitBtn = document.getElementById('btn-quit');
    if (quitBtn) quitBtn.addEventListener('click', quitToMenu);
    var retryBtn = document.getElementById('btn-finish-retry');
    if (retryBtn) retryBtn.addEventListener('click', function () { startBuild(); });
    var finishMenuBtn = document.getElementById('btn-finish-menu');
    if (finishMenuBtn) finishMenuBtn.addEventListener('click', quitToMenu);
  }

  function initUI() {
    buildStageCards();
    buildCarCards();
    bindLapButtons();
    bindTodButtons();
    bindWeatherButtons();
    bindSunSlider();
    bindHandlingButtons();
    bindButtons();
  }

  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    if (composer) composer.setSize(window.innerWidth, window.innerHeight);
  });

  /* ---------------- main loop ---------------- */
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - prevTime) / 1000);
    prevTime = now;
    if (rainFx) rainFx.update(dt, camera.position.x, camera.position.y, camera.position.z);

    if (scene) {
      if (state === 'countdown') {
        updateCountdown(dt);
        stepPhysics(dt);
        syncCars(dt);
        updateCamera(dt);
        updateAudio();
        updateHUD(dt);
      } else if (state === 'racing') {
        raceTime += dt;
        stepPhysics(dt);
        syncCars(dt);
        updateSkids();
        updateDust(dt);
        updateCamera(dt);
        updateAudio();
        updateHUD(dt);
      } else if (state === 'finished') {
        stepPhysics(dt);
        syncCars(dt);
        updateSkids();
        updateDust(dt);
        updateCamera(dt);
        updateAudio();
        updateHUD(dt);
      }
      updateShadowFollow();
      particles.update(dt);
      if (skids) skids.update(dt);
      if (snow) snow.update(dt, camera.position.x, camera.position.y, camera.position.z);
      if (track && track.waterNormal) {
        track.waterNormal.offset.x = (track.waterNormal.offset.x + dt * 0.02) % 1;
        track.waterNormal.offset.y = (track.waterNormal.offset.y + dt * 0.013) % 1;
      }
      if (composer) composer.render(dt);
      else renderer.render(scene, camera);
    }
  }

  initUI();
  showScreen('menu-main');
  prevTime = performance.now();
  requestAnimationFrame(frame);
})();