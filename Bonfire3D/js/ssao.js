/* Bonfire3D — MiniSSAO: a small, dependency-free screen-space ambient
   occlusion post chain. The scene renders once into an (optionally MSAA)
   colour target that owns a depth texture; AO is then reconstructed in view
   space from depth alone (normals from depth derivatives), blurred at half
   resolution and multiplied over the colour buffer. Sky / particle pixels
   (depth = 1, sprites never write depth) stay fully lit. */
(function () {
  'use strict';

  var QUAD_VS = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = vec4(position.xy, 0.0, 1.0);',
    '}'
  ].join('\n');

  var AO_FS = [
    'uniform sampler2D tDepth;',
    'uniform mat4 uProj;',
    'uniform mat4 uInvProj;',
    'uniform vec2 uTexel;',
    'uniform float uNear;',
    'uniform float uFar;',
    'uniform float uRadius;',
    'uniform float uStrength;',
    'uniform vec3 uKernel[16];',
    'varying vec2 vUv;',
    'float depthAt(vec2 uv) { return texture2D(tDepth, uv).x; }',
    'float viewZAt(vec2 uv) {',
    '  float pd = depthAt(uv);',
    '  return (uNear * uFar) / ((uFar - uNear) * pd - uFar);',
    '}',
    'vec3 viewPosAt(vec2 uv, float pd) {',
    '  vec4 clip = vec4(uv * 2.0 - 1.0, pd * 2.0 - 1.0, 1.0);',
    '  vec4 vp = uInvProj * clip;',
    '  return vp.xyz / vp.w;',
    '}',
    'float hash12(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    'void main() {',
    '  float pd = depthAt(vUv);',
    '  if (pd >= 1.0) { gl_FragColor = vec4(1.0); return; }',
    '  vec3 vp = viewPosAt(vUv, pd);',
    '  vec2 tx = vec2(uTexel.x, 0.0), ty = vec2(0.0, uTexel.y);',
    '  vec3 dx = viewPosAt(vUv + tx, depthAt(vUv + tx)) - viewPosAt(vUv - tx, depthAt(vUv - tx));',
    '  vec3 dy = viewPosAt(vUv + ty, depthAt(vUv + ty)) - viewPosAt(vUv - ty, depthAt(vUv - ty));',
    '  vec3 n = cross(dx, dy);',
    '  float nl = length(n);',
    '  if (nl < 1e-8) { gl_FragColor = vec4(1.0); return; }',
    '  n /= nl;',
    '  if (dot(n, normalize(-vp)) < 0.0) n = -n;',
    '  vec3 helper = abs(n.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);',
    '  vec3 t = normalize(cross(helper, n));',
    '  vec3 b = cross(n, t);',
    '  float a = hash12(vUv * 917.0) * 6.28318;',
    '  float ca = cos(a), sa = sin(a);',
    '  vec3 rt = t * ca + b * sa;',
    '  vec3 rb = -t * sa + b * ca;',
    '  float occ = 0.0;',
    '  for (int i = 0; i < 16; i++) {',
    '    vec3 k = uKernel[i];',
    '    vec3 sp = vp + (rt * k.x + rb * k.y + n * k.z) * uRadius;',
    '    vec4 clip = uProj * vec4(sp, 1.0);',
    '    if (clip.w <= 0.0) continue;',
    '    vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;',
    '    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;',
    '    float sz = viewZAt(suv);',
    '    float rangeCheck = smoothstep(0.0, 1.0, uRadius / max(1e-4, abs(vp.z - sz)));',
    '    occ += step(sp.z, sz - 0.02) * rangeCheck;',
    '  }',
    '  float ao = clamp(1.0 - uStrength * occ / 16.0, 0.25, 1.0);',
    '  gl_FragColor = vec4(ao);',
    '}'
  ].join('\n');

  var BLUR_FS = [
    'uniform sampler2D tAO;',
    'uniform vec2 uTexel;',
    'varying vec2 vUv;',
    'void main() {',
    '  float s = 0.0;',
    '  for (int y = -1; y <= 1; y++) {',
    '    for (int x = -1; x <= 1; x++) {',
    '      s += texture2D(tAO, vUv + vec2(float(x), float(y)) * uTexel).r;',
    '    }',
    '  }',
    '  gl_FragColor = vec4(vec3(s / 9.0), 1.0);',
    '}'
  ].join('\n');

  /* The colour target is tagged sRGBEncoding, so three bakes the same
     encode+tonemap curve into the scene pass as it would for the canvas,
     and raw shader materials pass through untouched. The composite can
     therefore just multiply the AO straight onto the stored colour. */
  var COMP_FS = [
    'uniform sampler2D tColor;',
    'uniform sampler2D tAO;',
    'varying vec2 vUv;',
    'void main() {',
    '  vec3 c = texture2D(tColor, vUv).rgb;',
    '  float ao = texture2D(tAO, vUv).r;',
    '  gl_FragColor = vec4(c * ao, 1.0);',
    '}'
  ].join('\n');

  window.MiniSSAO = function (renderer, scene, camera) {
    var self = this;
    var radius = 0.7;
    var strength = 1.6;

    /* hemisphere kernel, randomized per load */
    var kernel = [];
    for (var i = 0; i < 16; i++) {
      var v = new THREE.Vector3(
        Math.random() * 2 - 1, Math.random() * 2 - 1,
        0.15 + Math.random() * 0.85
      ).normalize().multiplyScalar(0.35 + Math.random() * 0.65);
      kernel.push(v);
    }

    var quadScene = new THREE.Scene();
    var quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
    quadMesh.frustumCulled = false;
    quadScene.add(quadMesh);

    var aoMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null },
        uProj: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uNear: { value: 0.1 },
        uFar: { value: 100 },
        uRadius: { value: radius },
        uStrength: { value: strength },
        uKernel: { value: kernel }
      },
      vertexShader: QUAD_VS,
      fragmentShader: AO_FS,
      depthTest: false,
      depthWrite: false
    });
    var blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tAO: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) }
      },
      vertexShader: QUAD_VS,
      fragmentShader: BLUR_FS,
      depthTest: false,
      depthWrite: false
    });
    var compMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null },
        tAO: { value: null }
      },
      vertexShader: QUAD_VS,
      fragmentShader: COMP_FS,
      depthTest: false,
      depthWrite: false
    });
    /* last step: copy the finished buffer to the screen untouched */
    var presentMat = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null } },
      vertexShader: QUAD_VS,
      fragmentShader: [
        'uniform sampler2D tColor;',
        'varying vec2 vUv;',
        'void main() {',
        '  gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0);',
        '}'
      ].join('\n'),
      depthTest: false,
      depthWrite: false
    });

    var colorRT = null, aoRT = null, blurRT = null, compRT = null;
    var bufW = 2, bufH = 2;

    function disposeTargets() {
      if (colorRT) {
        colorRT.depthTexture && colorRT.depthTexture.dispose();
        colorRT.dispose();
        aoRT.dispose();
        blurRT.dispose();
        compRT.dispose();
      }
    }

    this.setSize = function (cssW, cssH) {
      var pr = renderer.getPixelRatio();
      var w = Math.max(2, Math.floor(cssW * pr));
      var h = Math.max(2, Math.floor(cssH * pr));
      if (w === bufW && h === bufH && colorRT) return;
      bufW = w; bufH = h;
      disposeTargets();
      colorRT = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      });
      colorRT.texture.encoding = THREE.sRGBEncoding;
      colorRT.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
      var aw = Math.max(2, w >> 1), ah = Math.max(2, h >> 1);
      aoRT = new THREE.WebGLRenderTarget(aw, ah, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      });
      blurRT = new THREE.WebGLRenderTarget(aw, ah, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      });
      /* full-res composite target; it shares the resolved depth texture so
         the fx pass depth-tests against the solid pass */
      compRT = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      });
      compRT.texture.encoding = THREE.sRGBEncoding;
      compRT.depthTexture = colorRT.depthTexture;
      aoMat.uniforms.tDepth.value = colorRT.depthTexture;
      aoMat.uniforms.uTexel.value.set(1 / w, 1 / h);
      blurMat.uniforms.uTexel.value.set(1 / aw, 1 / ah);
    };

    this.setStrength = function (s) {
      strength = s;
      aoMat.uniforms.uStrength.value = s;
    };

    /* Pass order matters: the occlusion term must reach the screen *before*
       the additive/transparent fx (fire, smoke, sparks, glow, stars) are
       blended on top, otherwise the AO would darken the fire itself.
       Layer 1 holds the fx objects (main.js tags them), layer 0 the solids. */
    this.render = function () {
      if (!colorRT) return;
      var invProj = new THREE.Matrix4().copy(camera.projectionMatrix).invert();

      /* 1 — solids into the MSAA colour target + depth */
      camera.layers.mask = 1;
      renderer.setRenderTarget(colorRT);
      renderer.render(scene, camera);

      /* 2 — occlusion from depth, half resolution, blurred */
      aoMat.uniforms.uProj.value.copy(camera.projectionMatrix);
      aoMat.uniforms.uInvProj.value.copy(invProj);
      aoMat.uniforms.uNear.value = camera.near;
      aoMat.uniforms.uFar.value = camera.far;
      quadMesh.material = aoMat;
      renderer.setRenderTarget(aoRT);
      renderer.render(quadScene, quadCam);

      blurMat.uniforms.tAO.value = aoRT.texture;
      quadMesh.material = blurMat;
      renderer.setRenderTarget(blurRT);
      renderer.render(quadScene, quadCam);

      /* 3 — composite AO over the solids, then blend the fx on top with the
             shared depth buffer; no clears in between. The scene background
             colour would force a clear on every render() call, so it is
             parked while the composite and fx passes share compRT. */
      compMat.uniforms.tColor.value = colorRT.texture;
      compMat.uniforms.tAO.value = blurRT.texture;
      renderer.autoClear = false;
      quadMesh.material = compMat;
      renderer.setRenderTarget(compRT);
      renderer.render(quadScene, quadCam);

      var bg = scene.background;
      scene.background = null;
      camera.layers.mask = 2;
      renderer.setRenderTarget(compRT);
      renderer.render(scene, camera);
      scene.background = bg;
      renderer.autoClear = true;

      /* 4 — present */
      presentMat.uniforms.tColor.value = compRT.texture;
      quadMesh.material = presentMat;
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCam);
      camera.layers.mask = 1;
    };
  };
})();
