/* Bonfire3D — FireField: a cellular-automaton fire simulation over the pit.
   A coarse 3D lattice stores fuel, temperature and burn flux per cell.
   Burning items feed fuel into the cells their segment crosses; the automaton
   then diffuses heat sideways, advects it upwards, ignites fuel past a
   threshold and consumes it — so the burning front is irregular by
   construction. Flames, sparks and smoke are emitted from the front itself
   (weighted by each cell's flux), which replaces the old uniform per-item
   emitters and gives the fire its chaotic, patchy silhouette. */
(function () {
  'use strict';

  var NX = 20, NY = 20, NZ = 20;
  var SX = 0.24, SY = 0.25, SZ = 0.24;
  var OX = -2.4, OY = 0.0, OZ = -2.4;
  var N = NX * NY * NZ;

  /* emission budgets: spawns per second per unit of total burn flux
     (sparks use a per-cell probability instead — see _emit) */
  var K_FLAME = 40, K_SMOKE = 8;
  /* fuel fed per unit of the old per-item emission rate */
  var FEED = 0.15;

  /* occupancy throttle, same curve as main.js's headroom(): backs emission
     off as a pool nears its cap so the ring cursor never recycles a
     mid-flight particle */
  function room(pool) {
    var f = pool.count / pool.max;
    return f < 0.65 ? 1 : Math.max(0.12, 1 - (f - 0.65) * 2.5);
  }

  var _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3();

  window.FireField = function (fx) {
    this.fx = fx;
    this.fuel = new Float32Array(N);
    this.temp = new Float32Array(N);
    this.temp2 = new Float32Array(N);
    this.burn = new Float32Array(N);
    /* per-cell spark weight: the sparkMul of whichever item last fed the
       cell, so wood sparks some and the front honours each fuel's type */
    this.sparkW = new Float32Array(N);
    this.sparkW.fill(1);
    /* per-cell "has seen fuel": smoke may only be born where fuel actually
       was, never in the hot air column above the fire bed */
    this.fed = new Float32Array(N);
    this.acc = 0;
    this.burnTotal = 0;
  };

  /* add fuel along a world-space segment (an item's long axis) */
  window.FireField.prototype.depositSegment = function (p0, p1, amount, w) {
    var per = amount / 8;
    if (w === undefined) w = 1;
    for (var s = 0; s < 8; s++) {
      var t = (s + 0.5) / 8;
      var wx = p0.x + (p1.x - p0.x) * t;
      var wy = p0.y + (p1.y - p0.y) * t;
      var wz = p0.z + (p1.z - p0.z) * t;
      var ix = Math.floor((wx - OX) / SX);
      var iy = Math.floor((wy - OY) / SY);
      var iz = Math.floor((wz - OZ) / SZ);
      if (ix < 0) ix = 0; else if (ix >= NX) ix = NX - 1;
      if (iy < 0) iy = 0; else if (iy >= NY) iy = NY - 1;
      if (iz < 0) iz = 0; else if (iz >= NZ) iz = NZ - 1;
      var idx = (iy * NZ + iz) * NX + ix;
      if (this.fuel[idx] < 1.6) this.fuel[idx] += per;
      if (this.temp[idx] < 0.5) this.temp[idx] = 0.5;
      this.sparkW[idx] = w;
      this.fed[idx] = 1;
    }
  };

  /* feed one burning item: its segment, scaled by the emission rate it would
     have produced on its own */
  window.FireField.prototype.feed = function (item, rate) {
    var g = item.group, b = item.built;
    if (!g || !b) return;
    _p0.set(-b.length / 2, b.radius * 0.7, 0);
    g.localToWorld(_p0);
    _p1.set(b.length / 2, b.radius * 0.7, 0);
    g.localToWorld(_p1);
    this.depositSegment(_p0, _p1, rate * FEED, item.def.sparkMul || 1);
  };

  window.FireField.prototype.clear = function () {
    this.fuel.fill(0);
    this.temp.fill(0);
    this.temp2.fill(0);
    this.burn.fill(0);
    this.sparkW.fill(1);
    this.fed.fill(0);
    this.burnTotal = 0;
  };

  /* one automaton step at fixed h: combustion, then diffusion + rise */
  window.FireField.prototype._sim = function (h) {
    var fuel = this.fuel, temp = this.temp, burn = this.burn,
        t2 = this.temp2, i, b, e;
    for (i = 0; i < N; i++) {
      var t = temp[i], f = fuel[i];
      if (f > 0.002 && t > 0.32) {
        b = f * 6; e = (t - 0.32) * 4;
        if (b > 1) b = 1;
        if (e < b) b = e;
        if (b < 0) b = 0;
        burn[i] = b;
        fuel[i] = f - b * 1.15 * h;
        temp[i] = t + b * 3.2 * h;
      } else {
        burn[i] *= 0.72;
      }
    }
    /* diffuse sideways, advect upwards: heat climbs out of the fuel bed and
       the front wrinkles instead of staying a smooth dome */
    var y, z, x, idx, s, c, nt, tb;
    for (y = 0; y < NY; y++) {
      for (z = 0; z < NZ; z++) {
        for (x = 0; x < NX; x++) {
          idx = (y * NZ + z) * NX + x;
          var t0 = temp[idx];
          s = 0; c = 0;
          if (x > 0) { s += temp[idx - 1]; c++; }
          if (x < NX - 1) { s += temp[idx + 1]; c++; }
          if (z > 0) { s += temp[idx - NX]; c++; }
          if (z < NZ - 1) { s += temp[idx + NX]; c++; }
          if (y > 0) { s += temp[idx - NX * NZ]; c++; }
          if (y < NY - 1) { s += temp[idx + NX * NZ]; c++; }
          nt = t0 + 0.14 * (s - c * t0) / 6;
          if (y > 0) {
            tb = temp[idx - NX * NZ];
            if (tb > t0) nt += 0.25 * (tb - t0);
          }
          nt *= 0.984;
          t2[idx] = nt < 0 ? 0 : (nt > 1.2 ? 1.2 : nt);
        }
      }
    }
    var sw = this.temp; this.temp = this.temp2; this.temp2 = sw;
  };

  /* emit particles from the burning front, weighted by per-cell flux */
  window.FireField.prototype._emit = function (dt, settings) {
    var fuel = this.fuel, temp = this.temp, burn = this.burn, i;
    var B = 0, S = 0;
    for (i = 0; i < N; i++) {
      B += burn[i];
      if (fuel[i] < 0.06 && temp[i] > 0.45) S += temp[i];
    }
    this.burnTotal = B;
    if (B < 0.002 && S < 0.002) return;

    var fx = this.fx;
    /* the particle-count slider scales every budget (10 = 1x, up to 100x at
       the 1000x setting); room() throttles each pool near saturation so
       particles die of old age instead of being recycled mid-flight */
    var cScale = (settings.count === undefined ? 10 : settings.count) / 10;
    var fBudget = B * K_FLAME * cScale * dt * room(fx.flame);
    /* the absolute smoke-particle cap lives in smokePuff(); the budget
       below only distributes spawns across the burning front */
    var mBudget = S * K_SMOKE * cScale * dt * room(fx.smoke);
    var sparkP = Math.min(0.85, 1.8 * cScale *
      (settings.sparks === undefined ? 1 : settings.sparks)) * room(fx.spark);
    var y, z, x, idx, wx, wy, wz, e, k;

    for (y = 0; y < NY; y++) {
      for (z = 0; z < NZ; z++) {
        for (x = 0; x < NX; x++) {
          idx = (y * NZ + z) * NX + x;
          var b = burn[idx];
          if (b > 0.02 && fBudget > 0) {
            e = (b / B) * fBudget;
            if (e > 1) { e = Math.floor(e) + (Math.random() < e % 1 ? 1 : 0); }
            else if (Math.random() >= e) { e = 0; }
            wx = OX + (x + 0.5) * SX + (Math.random() - 0.5) * 0.14;
            wy = OY + (y + 0.5) * SY + (Math.random() - 0.5) * 0.14;
            wz = OZ + (z + 0.5) * SZ + (Math.random() - 0.5) * 0.14;
            for (k = 0; k < e; k++) {
              fx.flamePuff(wx, wy, wz, {
                size: 0.2, speed: 1.5, ttl: 0.75, radius: 0.06, spread: 0.3
              });
            }
          }
          if (b > 0.05 && Math.random() < b * dt * sparkP * (this.sparkW[idx] || 1)) {
            fx.sparkBurst(
              OX + (x + 0.5) * SX, OY + (y + 0.5) * SY, OZ + (z + 0.5) * SZ,
              { count: 1, speed: 2.6, ttl: 1.2, radius: 0.06, up: 1.05, size: 0.032 });
          }
          if (mBudget > 0 && this.fed[idx] && fuel[idx] < 0.06 && temp[idx] > 0.45) {
            /* fractional spawn like the flames, so the smoke-amount slider
               scales the rate linearly instead of saturating at one per
               cell per frame; the fed[] gate keeps puffs born at fuel,
               never in the risen hot-air column above it */
            e = (temp[idx] / S) * mBudget;
            if (e > 1) { e = Math.floor(e) + (Math.random() < e % 1 ? 1 : 0); }
            else if (Math.random() >= e) { e = 0; }
            for (k = 0; k < e; k++) {
              fx.smokePuff(
                OX + (x + 0.5) * SX, OY + (y + 0.5) * SY, OZ + (z + 0.5) * SZ,
                { dark: 0.55, size: 0.3, speed: 0.8, ttl: 2.4, radius: 0.1 });
            }
          }
        }
      }
    }
  };

  window.FireField.prototype.step = function (dt, settings) {
    var h = 1 / 30, n = 0;
    this.acc += dt;
    while (this.acc >= h && n < 4) { this._sim(h); this.acc -= h; n++; }
    if (this.acc > h) this.acc = h;
    this._emit(dt, settings);
  };
})();
