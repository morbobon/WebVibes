/* Bonfire3D — FireFX: GPU-point particle systems for flames, sparks, smoke,
   embers and debris. Each system is a pooled THREE.Points cloud with a custom
   ShaderMaterial; the CPU integrates simple physics (buoyancy, turbulence,
   gravity, drag) and writes positions/life into buffer attributes each frame.
   Additive blending on black night sky gives the fire its glow for free. */
(function () {
  'use strict';

  /* ---------------------------------------------------------------- shaders */

  var FLAME_VS = [
    'uniform float uScale;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aSeed;',
    'attribute float aTint;',
    'varying float vLife;',
    'varying float vSeed;',
    'varying float vTint;',
    'varying float vPix;',
    'void main() {',
    '  vLife = aLife;',
    '  vSeed = aSeed;',
    '  vTint = aTint;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    /* spawn-in: particles pop out tiny and swell to full size over the
       first slice of their life instead of appearing at full size */
    '  float born = smoothstep(0.0, 0.16, 1.0 - aLife);',
    '  float grow = (1.0 + (1.0 - aLife) * 0.5) * mix(0.3, 1.0, born);',
    '  float s = aSize * grow * uScale / max(0.12, -mv.z);',
    '  gl_PointSize = clamp(s, 1.0, 2100.0);',
    '  vPix = gl_PointSize;',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  /* value-noise helpers — ported from the technique in BlendSwap's
     "procedural flame and sparks" (CC0, id 28835): scrolling fbm noise
     erodes the flame silhouette so tongues tear and flicker */
  var NOISE_GLSL = [
    'float hash21(vec2 p) {',
    '  p = fract(p * vec2(234.34, 435.345));',
    '  p += dot(p, p + 34.23);',
    '  return fract(p.x * p.y);',
    '}',
    'float vnoise(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  float a = hash21(i);',
    '  float b = hash21(i + vec2(1.0, 0.0));',
    '  float c = hash21(i + vec2(0.0, 1.0));',
    '  float d = hash21(i + vec2(1.0, 1.0));',
    '  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);',
    '}',
    'float fbm3(vec2 p) {',
    '  float v = 0.0, a = 0.55;',
    '  for (int i = 0; i < 3; i++) {',
    '    v += a * vnoise(p);',
    '    p *= 2.13;',
    '    a *= 0.5;',
    '  }',
    '  return v;',
    '}'
  ].join('\n');

  var FLAME_FS = [
    'uniform sampler2D uMap;',
    'uniform float uTime;',
    'uniform float uAtten;',
    'uniform float uTemp;',
    'uniform float uExposure;',
    'varying float vLife;',
    'varying float vSeed;',
    'varying float vTint;',
    'varying float vPix;',
    NOISE_GLSL,
    'void main() {',
    '  if (vLife <= 0.0) discard;',
    '  vec4 t = texture2D(uMap, gl_PointCoord);',
    '  float l = vLife;',
    /* temperature: uTemp<1 pulls the ramp toward deep red embers and delays
       the white-hot transitions; uTemp>1 pushes it toward white/blue and
       makes them happen earlier in each particle's life */
    '  float tp = clamp(uTemp, 0.0, 2.0);',
    '  float cool = clamp(1.0 - tp, 0.0, 1.0);',
    '  float hot = clamp(tp - 1.0, 0.0, 1.0);',
    '  float lt = clamp(l * tp, 0.0, 1.0);',
    '  vec3 cDark = mix(vec3(0.38, 0.07, 0.02), vec3(0.13, 0.02, 0.00), cool);',
    '  vec3 cLow  = mix(vec3(0.94, 0.33, 0.06), vec3(0.70, 0.12, 0.02), cool);',
    '  cLow = mix(cLow, vec3(1.00, 0.46, 0.10), hot);',
    '  vec3 cMid  = mix(vec3(1.00, 0.72, 0.20), vec3(0.95, 0.40, 0.06), cool);',
    '  cMid = mix(cMid, vec3(1.00, 0.90, 0.62), hot);',
    '  vec3 cHot  = mix(vec3(1.00, 0.90, 0.58), vec3(1.00, 0.72, 0.32), cool);',
    '  cHot = mix(cHot, vec3(0.70, 0.85, 1.00), hot);',
    '  vec3 c = mix(cDark, cLow,  smoothstep(0.00, 0.30, lt));',
    '  c = mix(c, cMid, smoothstep(0.35, 0.70, lt));',
    '  c = mix(c, cHot, smoothstep(0.86, 1.00, lt));',
    '  vec3 bDeep = vec3(0.10, 0.28, 0.95);',
    '  vec3 bPale = vec3(0.45, 0.75, 1.00);',
    '  vec3 bCore = vec3(0.88, 0.96, 1.00);',
    '  vec3 cb = mix(bDeep, bPale, smoothstep(0.00, 0.55, l));',
    '  cb = mix(cb, bCore, smoothstep(0.65, 0.97, l));',
    '  c = mix(c, cb, vTint);',
    /* noise erosion: young particles (base of the plume) stay solid, old
       ones (top) get eaten away so the column breaks into flickering
       tongues; noise scrolls upward like rising gas */
    '  vec2 pc = gl_PointCoord;',
    /* keep erosion detail per-pixel: big sprites (tall flames) get finer
       noise so tongues stay torn instead of stretching into blobs */
    '  float ns = clamp(vPix * 0.014, 1.0, 5.0);',
    '  vec2 np = pc * ns;',
    '  float n1 = fbm3(np * 2.6 + vec2(vSeed * 41.0, uTime * -1.9 + vSeed * 17.0));',
    '  float n2 = vnoise(np * 6.5 - vec2(uTime * 2.4, vSeed * 23.0));',
    '  float erosion = n1 * 0.74 + n2 * 0.26;',
    '  float mask = smoothstep(0.24, 0.62, erosion + l * 0.55 - 0.12);',
    /* fade in over the first moments of life, fade out at the end */
    '  float born = smoothstep(0.0, 0.14, 1.0 - l);',
    '  float a = t.a * mask * born * smoothstep(0.0, 0.12, l) * (0.22 + 0.60 * l) * mix(1.0, 0.72, vTint) * uAtten;',
    '  gl_FragColor = vec4(c * (0.68 + 0.40 * vSeed) * uExposure, a);',
    '}'
  ].join('\n');

  var SPARK_VS = [
    'uniform float uScale;',
    'uniform float uTime;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aSeed;',
    'varying float vLife;',
    'varying float vSeed;',
    'void main() {',
    '  vLife = aLife;',
    '  vSeed = aSeed;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  float born = smoothstep(0.0, 0.12, 1.0 - aLife);',
    '  float s = aSize * mix(0.35, 1.0, born) * uScale / max(0.12, -mv.z);',
    '  gl_PointSize = clamp(s, 1.0, 60.0);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  var SPARK_FS = [
    'uniform sampler2D uMap;',
    'uniform float uTime;',
    'uniform float uAtten;',
    'uniform float uTemp;',
    'uniform float uExposure;',
    'varying float vLife;',
    'varying float vSeed;',
    NOISE_GLSL,
    /* voronoi grain — from the "Sparkles" material in BlendSwap 28835:
       each spark reads as a cluster of tiny glowing grains */
    'float voronoi(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  float d = 1.0;',
    '  for (int y = -1; y <= 1; y++) {',
    '    for (int x = -1; x <= 1; x++) {',
    '      vec2 g = vec2(float(x), float(y));',
    '      vec2 o = vec2(hash21(i + g), hash21(i + g + 57.0));',
    '      d = min(d, length(g + o - f));',
    '    }',
    '  }',
    '  return d;',
    '}',
    'void main() {',
    '  if (vLife <= 0.0) discard;',
    '  vec4 t = texture2D(uMap, gl_PointCoord);',
    '  float fl = 0.55 + 0.45 * sin(uTime * (22.0 + vSeed * 34.0) + vSeed * 91.0);',
    '  float grain = smoothstep(0.42, 0.02, voronoi(gl_PointCoord * 3.0 + vSeed * 29.0));',
    '  vec3 c = mix(vec3(1.0, 0.52, 0.10), vec3(1.0, 0.92, 0.58), vSeed * 0.75);',
    '  float tp = clamp(uTemp, 0.0, 2.0);',
    '  c = mix(c, vec3(0.88, 0.26, 0.04), clamp(1.0 - tp, 0.0, 1.0) * 0.85);',
    '  c = mix(c, vec3(0.82, 0.92, 1.00), clamp(tp - 1.0, 0.0, 1.0) * 0.7);',
    '  float born = smoothstep(0.0, 0.10, 1.0 - vLife);',
    '  float a = t.a * max(0.0, fl) * born * smoothstep(0.0, 0.07, vLife) * (0.25 + 0.75 * vLife) * uAtten;',
    '  gl_FragColor = vec4(c * (1.35 + 1.15 * grain) * uExposure, a);',
    '}'
  ].join('\n');

  var SMOKE_VS = [
    'uniform float uScale;',
    'uniform vec3 uFirePos;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aSeed;',
    'attribute float aDark;',
    'varying float vLife;',
    'varying float vSeed;',
    'varying float vDark;',
    'varying vec3 vWorld;',
    /* view-space position, the fire as seen in view space and the view-space
       up vector: the fragment shader lights every puff as a little volume */
    'varying vec3 vViewPos;',
    'varying vec3 vFireView;',
    'varying vec3 vUpView;',
    'void main() {',
    '  vLife = aLife;',
    '  vSeed = aSeed;',
    '  vDark = aDark;',
    '  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  vViewPos = mv.xyz;',
    '  vFireView = (viewMatrix * vec4(uFirePos, 1.0)).xyz;',
    '  vUpView = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;',
    '  float grow = 0.3 + (1.0 - aLife) * 1.5;',
    '  float s = aSize * grow * uScale / max(0.12, -mv.z);',
    '  gl_PointSize = clamp(s, 1.0, 1600.0);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  var SMOKE_FS = [
    'uniform sampler2D uMap;',
    'uniform float uOpacity;',
    'uniform float uAtten;',
    'uniform float uWarm;',
    'uniform float uExposure;',
    'uniform float uFirePow;',
    'varying float vLife;',
    'varying float vSeed;',
    'varying float vDark;',
    'varying vec3 vWorld;',
    'varying vec3 vViewPos;',
    'varying vec3 vFireView;',
    'varying vec3 vUpView;',
    'void main() {',
    '  if (vLife <= 0.0) discard;',
    '  vec4 t = texture2D(uMap, gl_PointCoord);',
    /* pseudo-normal from the sprite coords: each puff is shaded like a small
       sphere instead of a flat grey blob, so the column reads volumetric */
    '  vec2 pc = gl_PointCoord * 2.0 - 1.0;',
    '  vec3 n = vec3(pc.x, -pc.y, sqrt(max(0.0, 1.0 - dot(pc, pc))));',
    '  vec3 base = mix(vec3(0.30, 0.30, 0.32), vec3(0.60, 0.61, 0.65), smoothstep(0.25, 0.95, vLife));',
    '  vec3 gray = mix(base, vec3(0.10, 0.095, 0.09), vDark);',
    /* two lights: warm fire from below (weighted by proximity to the
       burning column) and cool sky/moonlight from above */
    '  float prox = exp(-length(vWorld.xz) * 1.15) * smoothstep(2.6, 0.3, vWorld.y);',
    '  float reach = exp(-length(vWorld.xz) * 0.85) * smoothstep(4.6, 0.6, vWorld.y);',
    '  vec3 L = normalize(vFireView - vViewPos);',
    '  float lam = max(dot(n, L), 0.0);',
    '  float sky = 0.55 + 0.45 * max(dot(n, vUpView), 0.0);',
    /* Mie forward scattering: the plume glows from within when the fire
       sits behind it from the camera's point of view */
    '  float mie = pow(max(dot(normalize(vViewPos - vFireView), -normalize(vViewPos)), 0.0), 5.0);',
    '  vec3 c = gray * sky;',
    '  c += vec3(1.0, 0.40, 0.13) * lam * prox * uWarm * uFirePow * 1.5;',
    '  c += vec3(1.0, 0.45, 0.16) * mie * reach * uWarm * uFirePow * 1.2;',
    '  float a = t.a * uOpacity * smoothstep(1.0, 0.90, vLife) * smoothstep(0.0, 0.38, vLife) * uAtten;',
    '  gl_FragColor = vec4(c * uExposure, a);',
    '}'
  ].join('\n');

  var DEBRIS_VS = [
    'uniform float uScale;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aSeed;',
    'varying float vLife;',
    'varying float vSeed;',
    'void main() {',
    '  vLife = aLife;',
    '  vSeed = aSeed;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  float born = smoothstep(0.0, 0.18, 1.0 - aLife);',
    '  float s = aSize * mix(0.4, 1.0, born) * uScale / max(0.12, -mv.z);',
    '  gl_PointSize = clamp(s, 1.0, 40.0);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  var DEBRIS_FS = [
    'uniform sampler2D uMap;',
    'uniform vec3 uColor;',
    'uniform float uOpacity;',
    'uniform float uExposure;',
    'varying float vLife;',
    'varying float vSeed;',
    'void main() {',
    '  if (vLife <= 0.0) discard;',
    '  vec4 t = texture2D(uMap, gl_PointCoord);',
    '  vec3 c = uColor * (0.65 + 0.7 * vSeed);',
    '  float born = smoothstep(0.0, 0.18, 1.0 - vLife);',
    '  float a = t.a * uOpacity * born * smoothstep(0.0, 0.05, vLife) * smoothstep(0.0, 0.22, vLife);',
    '  gl_FragColor = vec4(c * uExposure, a);',
    '}'
  ].join('\n');

  /* fuel vapour: a barely-visible pale haze rising off every fuel. Light
     fuels (gasoline, spirit) throw it high and fast; gunpowder vapour
     barely moves. When a flame reaches it, main.js ignites it in place. */
  var VAPOR_VS = [
    'uniform float uScale;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aSeed;',
    'varying float vLife;',
    'varying float vSeed;',
    'void main() {',
    '  vLife = aLife;',
    '  vSeed = aSeed;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  float born = smoothstep(0.0, 0.25, 1.0 - aLife);',
    '  float grow = (0.4 + (1.0 - aLife) * 1.4) * mix(0.4, 1.0, born);',
    '  float s = aSize * grow * uScale / max(0.12, -mv.z);',
    '  gl_PointSize = clamp(s, 1.0, 220.0);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  var VAPOR_FS = [
    'uniform sampler2D uMap;',
    'uniform float uOpacity;',
    'uniform float uExposure;',
    'varying float vLife;',
    'varying float vSeed;',
    'void main() {',
    '  if (vLife <= 0.0) discard;',
    '  vec4 t = texture2D(uMap, gl_PointCoord);',
    '  float born = smoothstep(0.0, 0.2, 1.0 - vLife);',
    '  float a = t.a * uOpacity * born * smoothstep(1.0, 0.8, vLife) * (0.6 + 0.4 * vSeed);',
    '  gl_FragColor = vec4(vec3(0.62, 0.68, 0.78) * uExposure, a);',
    '}'
  ].join('\n');

  /* ------------------------------------------------------------------ pool */

  function Pool(max, material, extraAttr) {
    this.max = max;
    this.cursor = 0;
    this.hi = 0;         // high-water index: update loops stop here, so
                         // sparse pools stay cheap even when max is huge
    this.count = 0;      // alive particles, maintained for headroom throttling
    this.dirty = false;

    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);   // 1 -> 0
    this.ttl = new Float32Array(max);    // seconds
    this.size = new Float32Array(max);
    this.seed = new Float32Array(max);
    this.extra = new Float32Array(max);  // heat (flame) / dark (smoke)
    this.alive = new Uint8Array(max);

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(this.seed, 1));
    if (extraAttr) geo.setAttribute(extraAttr, new THREE.BufferAttribute(this.extra, 1));
    this.geo = geo;
    this.extraName = extraAttr || null;

    this.points = new THREE.Points(geo, material);
    this.points.frustumCulled = false;
  }

  Pool.prototype.spawn = function (x, y, z, vx, vy, vz, ttl, size, seed, extra) {
    var i = this.cursor;
    if (!this.alive[i]) this.count++;
    this.cursor = (this.cursor + 1) % this.max;
    var nw = this.cursor === 0 ? this.max : this.cursor;
    if (nw > this.hi) this.hi = nw;
    var i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.life[i] = 1;
    this.ttl[i] = ttl;
    this.size[i] = size;
    this.seed[i] = seed;
    this.extra[i] = extra || 0;
    this.alive[i] = 1;
    this.dirty = true;
  };

  Pool.prototype.flush = function () {
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aLife.needsUpdate = true;
    if (this.dirty) {
      this.geo.attributes.aSize.needsUpdate = true;
      this.geo.attributes.aSeed.needsUpdate = true;
      if (this.extraName) this.geo.attributes[this.extraName].needsUpdate = true;
      this.dirty = false;
    }
  };

  Pool.prototype.clear = function () {
    this.alive.fill(0);
    this.life.fill(0);
    this.count = 0;
    this.hi = 0;
    this.flush();
  };

  /* --------------------------------------------------------------- FireFX */

  window.FireFX = function (scene, settings) {
    var self = this;
    settings = settings || {};

    function additive(map, vs, fs, uniforms) {
      return new THREE.ShaderMaterial({
        uniforms: uniforms,
        vertexShader: vs,
        fragmentShader: fs,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true
      });
    }

    var flameMat = additive(TEX.flame(0), FLAME_VS, FLAME_FS, {
      uMap: { value: TEX.flame(0) },
      uScale: { value: 400 },
      uTime: { value: 0 },
      uAtten: { value: 1 },
      uTemp: { value: 1 },
      uExposure: { value: 1 }
    });
    var sparkMat = additive(TEX.spark(), SPARK_VS, SPARK_FS, {
      uMap: { value: TEX.spark() },
      uScale: { value: 400 },
      uTime: { value: 0 },
      uAtten: { value: 1 },
      uTemp: { value: 1 },
      uExposure: { value: 1 }
    });
    var smokeMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: TEX.smoke() },
        uScale: { value: 400 },
        uOpacity: { value: 0.5 },
        uAtten: { value: 1 },
        uWarm: { value: 0.35 },
        uExposure: { value: 1 },
        uFirePos: { value: new THREE.Vector3(0, 0.45, 0) },
        uFirePow: { value: 1 }
      },
      vertexShader: SMOKE_VS,
      fragmentShader: SMOKE_FS,
      depthWrite: false,
      transparent: true
    });
    var debrisMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: TEX.flake() },
        uScale: { value: 400 },
        uColor: { value: new THREE.Color(0x77716a) },
        uOpacity: { value: 0.9 },
        uExposure: { value: 1 }
      },
      vertexShader: DEBRIS_VS,
      fragmentShader: DEBRIS_FS,
      depthWrite: false,
      transparent: true
    });
    var dripMat = debrisMat.clone();
    dripMat.uniforms.uColor.value = new THREE.Color(0x191006);
    dripMat.uniforms.uOpacity.value = 0.95;
    var vaporMat = additive(TEX.smoke(), VAPOR_VS, VAPOR_FS, {
      uMap: { value: TEX.smoke() },
      uScale: { value: 400 },
      uOpacity: { value: 0.085 },
      uExposure: { value: 1 }
    });

    /* pools are sized for the particle-count slider's full 1..1000x range;
       the headroom throttle plateaus gracefully at whatever the machine
       can render instead of recycling particles mid-flight */
    this.flame = new Pool(120000, flameMat, 'aTint');
    this.spark = new Pool(40000, sparkMat, null);
    this.smoke = new Pool(36000, smokeMat, 'aDark');
    this.debris = new Pool(10000, debrisMat, null);
    this.drip = new Pool(4000, dripMat, null);
    this.vapor = new Pool(8000, vaporMat, null);

    this.flame.points.renderOrder = 11;
    this.spark.points.renderOrder = 12;
    this.smoke.points.renderOrder = 10;
    this.debris.points.renderOrder = 9;
    this.drip.points.renderOrder = 9;
    this.vapor.points.renderOrder = 8;

    /* material handles so main can drive atten/temp/exposure uniforms */
    this.mats = {
      flame: flameMat, spark: sparkMat, smoke: smokeMat,
      debris: debrisMat, drip: dripMat, vapor: vaporMat
    };

    scene.add(this.flame.points, this.spark.points, this.smoke.points,
      this.debris.points, this.drip.points, this.vapor.points);

    /* fire haze: layered additive glow sprites faking bloom around the core */
    this.glows = [];
    var glowDefs = [
      { scale: 1.0, opacity: 0.5, y: 0.7 },
      { scale: 1.9, opacity: 0.22, y: 1.3 },
      { scale: 3.4, opacity: 0.10, y: 2.2 }
    ];
    for (var gi = 0; gi < glowDefs.length; gi++) {
      var gm = new THREE.SpriteMaterial({
        map: TEX.glow(),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: glowDefs[gi].opacity
      });
      var sp = new THREE.Sprite(gm);
      sp.renderOrder = 13;
      sp.userData.def = glowDefs[gi];
      scene.add(sp);
      this.glows.push(sp);
    }

    this.setPointScale = function (heightPx, fovDeg) {
      var s = heightPx / (2 * Math.tan(fovDeg * Math.PI / 360));
      flameMat.uniforms.uScale.value = s;
      sparkMat.uniforms.uScale.value = s;
      smokeMat.uniforms.uScale.value = s;
      debrisMat.uniforms.uScale.value = s;
      dripMat.uniforms.uScale.value = s;
      vaporMat.uniforms.uScale.value = s;
    };

    /* ------------------------------------------------------------ emitters */

    this.flamePuff = function (x, y, z, o) {
      o = o || {};
      /* flameScale stretches the whole flame: launch speed drives the rise
         height (~linear), size and spawn radius widen the column with it */
      var fs = settings.flameScale || 1;
      var size = (o.size || 0.4) * (0.75 + Math.random() * 0.6) *
        (settings.pSize || 1) * (0.7 + 0.3 * fs);
      var speed = (o.speed || 2.0) * fs * (0.7 + Math.random() * 0.7);
      /* the spread slider biases the whole column: spawn ring and lateral
         kick scale together, so low values stack the flames tight at the
         fire axis instead of splaying over the pile */
      var spr = settings.spread === undefined ? 1 : settings.spread;
      var spread = (o.spread === undefined ? 0.35 : o.spread) * spr;
      var ttl = (o.ttl || 0.9) * (0.7 + Math.random() * 0.7) * (settings.pLife || 1);
      var a = Math.random() * 6.283;
      var r = Math.random() * (o.radius || 0.25) * (0.7 + 0.3 * fs) * spr;
      this.flame.spawn(
        x + Math.cos(a) * r, y + Math.random() * (o.yJitter || 0.12), z + Math.sin(a) * r,
        Math.cos(a) * spread * Math.random(), speed, Math.sin(a) * spread * Math.random(),
        ttl, size, Math.random(), o.tint || 0
      );
    };

    this.sparkBurst = function (x, y, z, o) {
      o = o || {};
      var n = o.count || 1;
      for (var i = 0; i < n; i++) {
        var a = Math.random() * 6.283;
        var el = (o.up === undefined ? 1 : o.up);
        var speed = (o.speed || 3.5) * (0.4 + Math.random() * 0.9);
        var tilt = o.tilt === undefined ? 0.55 : o.tilt;
        this.spark.spawn(
          x + (Math.random() - 0.5) * (o.radius || 0.2),
          y + Math.random() * 0.15,
          z + (Math.random() - 0.5) * (o.radius || 0.2),
          Math.cos(a) * speed * tilt * Math.random(),
          speed * el * (0.55 + Math.random() * 0.7),
          Math.sin(a) * speed * tilt * Math.random(),
          (o.ttl || 1.6) * (0.5 + Math.random()) * (settings.pLife || 1),
          (o.size || 0.05) * (0.6 + Math.random() * 0.9) * (settings.pSize || 1),
          Math.random(), 0
        );
      }
    };

    this.smokePuff = function (x, y, z, o) {
      o = o || {};
      /* smoke amount is an absolute particle count: once the pool holds
         that many alive puffs, further spawning waits for one to die */
      if (settings.smokeCount !== undefined && this.smoke.count >= settings.smokeCount) return;
      var a = Math.random() * 6.283;
      var r = Math.random() * (o.radius || 0.3);
      this.smoke.spawn(
        x + Math.cos(a) * r, y + Math.random() * 0.2, z + Math.sin(a) * r,
        (Math.random() - 0.5) * 0.3, (o.speed || 0.9) * (0.7 + Math.random() * 0.6),
        (Math.random() - 0.5) * 0.3,
        /* smoke lingers: every puff lives ~3x longer than the raw ttl (and
           scales with its own lifespan slider) so the plume builds a tall,
           slowly dissipating column */
        (o.ttl || 4.0) * 3.0 * (0.7 + Math.random() * 0.7) * (settings.smokeLife || 1),
        /* smoke size is independent of the flame size slider */
        (o.size || 0.7) * (0.7 + Math.random() * 0.7) * (settings.smokeSize || 1),
        Math.random(), o.dark || 0
      );
    };

    this.ashFlake = function (x, y, z, o) {
      o = o || {};
      var a = Math.random() * 6.283;
      this.debris.spawn(
        x, y, z,
        Math.cos(a) * (o.speed || 0.5) * Math.random(), (o.up || 0.7) * Math.random(),
        Math.sin(a) * (o.speed || 0.5) * Math.random(),
        (o.ttl || 2.2) * (0.6 + Math.random() * 0.9) * (settings.pLife || 1),
        (o.size || 0.05) * (0.6 + Math.random() * 0.9) * (settings.pSize || 1),
        Math.random(), 0
      );
    };

    this.liquidDrip = function (x, y, z, vx, vy, vz) {
      this.drip.spawn(x, y, z, vx, vy, vz,
        0.55 + Math.random() * 0.3, (0.035 + Math.random() * 0.03) * (settings.pSize || 1), Math.random(), 0);
    };

    /* fuel vapour: o.rise sets how high the gas climbs (gasoline far and
       fast, gunpowder almost not at all) */
    this.vaporPuff = function (x, y, z, o) {
      o = o || {};
      var a = Math.random() * 6.283;
      var r = Math.random() * (o.radius || 0.2);
      this.vapor.spawn(
        x + Math.cos(a) * r, y, z + Math.sin(a) * r,
        (Math.random() - 0.5) * 0.12, (o.rise || 0.5) * (0.7 + Math.random() * 0.6),
        (Math.random() - 0.5) * 0.12,
        (o.ttl || 2.6) * (0.7 + Math.random() * 0.8) * (settings.pLife || 1),
        (o.size || 0.3) * (0.7 + Math.random() * 0.8) * (settings.pSize || 1),
        Math.random(), 0);
    };

    /* glow sprites follow fire size; called from main each frame */
    this.setGlow = function (intensity, time) {
      /* glow sprites follow the temperature slider's tint */
      var tp = settings.temp === undefined ? 1 : settings.temp;
      var cool = Math.max(0, 1 - tp), hot = Math.max(0, tp - 1);
      var gr = 1 - 0.22 * hot, gg = 1 - 0.48 * cool - 0.12 * hot, gb = 1 - 0.72 * cool;
      for (var i = 0; i < this.glows.length; i++) {
        var sp = this.glows[i];
        var def = sp.userData.def;
        sp.material.color.setRGB(gr, gg, gb);
        var flick = 0.85 + 0.15 * Math.sin(time * (7 + i * 3.3) + i * 2.1)
          * Math.sin(time * (3.1 + i) + 1.3);
        var s = def.scale * (0.55 + intensity * 0.75) * flick;
        sp.scale.set(s, s * (0.85 + intensity * 0.25), 1);
        sp.position.y = def.y * (0.5 + intensity * 0.55);
        sp.material.opacity = def.opacity * (0.22 + 0.50 * Math.min(1, intensity)) * flick * (settings.glow || 1);
      }
    };

    this.clear = function () {
      this.flame.clear();
      this.spark.clear();
      this.smoke.clear();
      this.debris.clear();
      this.drip.clear();
      this.vapor.clear();
    };

    /* -------------------------------------------------------------- update */

    this.update = function (dt, time) {
      sparkMat.uniforms.uTime.value = time;
      flameMat.uniforms.uTime.value = time;

      /* flames: buoyancy + swirl + converge toward the fire axis. Lateral
         motion is gentle turbulence only — flames always rise; sideways
         drift comes from the wind slider. */
      var f = this.flame, i, i3, x, y, z, s;
      var fw = (settings.wind || 0) * 0.8;
      for (i = 0; i < f.hi; i++) {
        if (!f.alive[i]) continue;
        f.life[i] -= dt / f.ttl[i];
        if (f.life[i] <= 0) { f.alive[i] = 0; f.life[i] = 0; f.count--; continue; }
        i3 = i * 3; x = f.pos[i3]; y = f.pos[i3 + 1]; z = f.pos[i3 + 2];
        s = f.seed[i] * 6.283;
        /* turbulence calms with height: low licks wrap and lick around the
           wood, the column tightens as it climbs instead of spraying
           outward into loose blobs */
        var tb = y < 0.7 ? 0.4 : 0.62;
        f.vel[i3] += (Math.sin(time * 2.3 + s + y * 1.9) * 0.55 +
          Math.sin(time * 5.9 + s * 2.7 + y * 3.1) * 0.28) * tb * dt + fw * dt;
        f.vel[i3 + 2] += (Math.cos(time * 1.9 + s * 1.31 + y * 1.4) * 0.55 +
          Math.cos(time * 4.7 + s * 3.3 + y * 2.3) * 0.28) * tb * dt;
        /* convergence ramps up toward the stack apex — tongues seek the
           topmost point of the pile instead of flaring open at the top */
        var pt = (y - 0.3) / 1.3;
        if (pt < 0) pt = 0; else if (pt > 1) pt = 1;
        var pull = 0.12 + 0.85 * pt;
        f.vel[i3] -= x * pull * dt;
        f.vel[i3 + 2] -= z * pull * dt;
        f.vel[i3 + 1] += 1.6 * dt;
        var drag = 1 - 1.3 * dt;
        f.vel[i3] *= drag; f.vel[i3 + 1] *= drag; f.vel[i3 + 2] *= drag;
        if (f.vel[i3 + 1] < 0.15) f.vel[i3 + 1] = 0.15;
        f.pos[i3] += f.vel[i3] * dt;
        f.pos[i3 + 1] += f.vel[i3 + 1] * dt;
        f.pos[i3 + 2] += f.vel[i3 + 2] * dt;
      }
      f.flush();

      /* sparks: hot but heavy — mild gravity, gentle wind, flicker in shader */
      var k = this.spark;
      var sw = (settings.wind || 0) * 0.7 + 0.1;
      for (i = 0; i < k.hi; i++) {
        if (!k.alive[i]) continue;
        k.life[i] -= dt / k.ttl[i];
        if (k.life[i] <= 0) { k.alive[i] = 0; k.life[i] = 0; k.count--; continue; }
        i3 = i * 3;
        k.vel[i3 + 1] -= 1.5 * dt;
        k.vel[i3] += Math.sin(time * 0.9 + k.seed[i] * 20) * 0.5 * dt + sw * dt;
        k.vel[i3 + 1] *= 1 - 0.25 * dt;
        k.pos[i3] += k.vel[i3] * dt;
        k.pos[i3 + 1] += k.vel[i3 + 1] * dt;
        k.pos[i3 + 2] += k.vel[i3 + 2] * dt;
      }
      k.flush();

      /* smoke: buoyant, swirls, drifts with a slow wind */
      var m = this.smoke;
      var wind = 0.12 + (settings.wind || 0) * 0.9 + 0.18 * Math.sin(time * 0.21);
      for (i = 0; i < m.hi; i++) {
        if (!m.alive[i]) continue;
        m.life[i] -= dt / m.ttl[i];
        if (m.life[i] <= 0) { m.alive[i] = 0; m.life[i] = 0; m.count--; continue; }
        i3 = i * 3;
        /* the longer a puff lives, the harder it climbs: buoyancy ramps
           with age so long-lived smoke carries the plume high instead of
           stalling near the fire (terminal rise ~3x faster at end of life) */
        m.vel[i3 + 1] += (0.25 + 0.55 * Math.min(1 - m.life[i], 1)) * dt;
        m.vel[i3] += (Math.sin(time * 1.1 + m.seed[i] * 14) * 0.35 + wind) * dt;
        m.vel[i3 + 2] += Math.cos(time * 0.8 + m.seed[i] * 17) * 0.3 * dt;
        m.vel[i3] *= 1 - 0.8 * dt;
        m.vel[i3 + 1] *= 1 - 0.8 * dt;
        m.vel[i3 + 2] *= 1 - 0.8 * dt;
        m.pos[i3] += m.vel[i3] * dt;
        m.pos[i3 + 1] += m.vel[i3 + 1] * dt;
        m.pos[i3 + 2] += m.vel[i3 + 2] * dt;
      }
      m.flush();

      /* debris (ash flakes): gravity, settle and fade */
      var d = this.debris;
      for (i = 0; i < d.hi; i++) {
        if (!d.alive[i]) continue;
        d.life[i] -= dt / d.ttl[i];
        if (d.life[i] <= 0) { d.alive[i] = 0; d.life[i] = 0; d.count--; continue; }
        i3 = i * 3;
        d.vel[i3 + 1] -= 2.6 * dt;
        d.vel[i3] *= 1 - 1.4 * dt;
        d.vel[i3 + 2] *= 1 - 1.4 * dt;
        d.pos[i3] += d.vel[i3] * dt;
        d.pos[i3 + 1] += d.vel[i3 + 1] * dt;
        d.pos[i3 + 2] += d.vel[i3 + 2] * dt;
        if (d.pos[i3 + 1] < 0.02) { d.pos[i3 + 1] = 0.02; d.vel[i3 + 1] = 0; }
      }
      d.flush();

      /* liquid drips: fall fast, die on the ground */
      var p = this.drip;
      for (i = 0; i < p.hi; i++) {
        if (!p.alive[i]) continue;
        p.life[i] -= dt / p.ttl[i];
        if (p.life[i] <= 0) { p.alive[i] = 0; p.life[i] = 0; p.count--; continue; }
        i3 = i * 3;
        p.vel[i3 + 1] -= 6.5 * dt;
        p.pos[i3] += p.vel[i3] * dt;
        p.pos[i3 + 1] += p.vel[i3 + 1] * dt;
        p.pos[i3 + 2] += p.vel[i3 + 2] * dt;
        if (p.pos[i3 + 1] < 0.03) { p.alive[i] = 0; p.life[i] = 0; p.count--; }
      }
      p.flush();

      /* fuel vapour: rises with its own launch speed, drifts with wind */
      var vg = this.vapor;
      var vwind = 0.08 + (settings.wind || 0) * 0.7;
      for (i = 0; i < vg.hi; i++) {
        if (!vg.alive[i]) continue;
        vg.life[i] -= dt / vg.ttl[i];
        if (vg.life[i] <= 0) { vg.alive[i] = 0; vg.life[i] = 0; vg.count--; continue; }
        i3 = i * 3;
        vg.vel[i3 + 1] += 0.25 * dt;
        vg.vel[i3] += (vwind + Math.sin(time * 0.7 + vg.seed[i] * 12) * 0.1) * dt;
        vg.vel[i3 + 2] += Math.cos(time * 0.6 + vg.seed[i] * 15) * 0.08 * dt;
        var vdrag = 1 - 0.5 * dt;
        vg.vel[i3] *= vdrag; vg.vel[i3 + 1] *= vdrag; vg.vel[i3 + 2] *= vdrag;
        vg.pos[i3] += vg.vel[i3] * dt;
        vg.pos[i3 + 1] += vg.vel[i3 + 1] * dt;
        vg.pos[i3 + 2] += vg.vel[i3 + 2] * dt;
      }
      vg.flush();
    };
  };
})();
