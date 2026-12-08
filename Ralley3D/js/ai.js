/* ============================================================
   ai.js — AIDriver: waypoint-following opponents with
   curvature-aware braking, car avoidance and subtle rubber-band.
   ============================================================ */
(function (global) {
  'use strict';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function AIDriver(track, skill, seedOffset) {
    this.track = track;
    this.skill = skill;                       // 0.85 .. 1.0
    this.lateral = (Math.random() - 0.5) * 4; // preferred racing-line offset
    this.offsetTarget = this.lateral;
    this.speedNoise = 1;
    this.noiseT = Math.random() * 3;
    this.msTarget = 12;
    this.stuckT = 0;
    this.seed = seedOffset || 0;
  }

  AIDriver.prototype.update = function (dt, phys, allCars, playerProgress) {
    var track = this.track;
    var N = track.N;
    var idx = phys.trackIdx || 0;
    var v = phys.speed();

    /* --- choose lookahead & target point --- */
    var la = clamp(Math.round(v / track.ds * 0.85), 5, 26);
    var ti = (idx + la) % N;

    /* avoidance: shift line when a car is close ahead */
    var fx = Math.sin(phys.heading), fz = Math.cos(phys.heading);
    var rx = -fz, rz = fx;
    for (var i = 0; i < allCars.length; i++) {
      var o = allCars[i];
      if (o === phys) continue;
      var dx = o.pos.x - phys.pos.x, dz = o.pos.z - phys.pos.z;
      var fwdD = dx * fx + dz * fz;
      var latD = dx * rx + dz * rz;
      if (fwdD > 1 && fwdD < 17 && Math.abs(latD) < 2.8) {
        this.offsetTarget += (latD > 0 ? 1 : -1) * dt * 7;
      }
    }
    this.offsetTarget = clamp(this.offsetTarget, -track.hw + 1.6, track.hw - 1.6);
    this.lateral += (this.offsetTarget - this.lateral) * Math.min(1, dt * 1.6);

    var tx = track.px[ti] + track.sx[ti] * this.lateral;
    var tz = track.pz[ti] + track.sz[ti] * this.lateral;
    var desired = Math.atan2(tx - phys.pos.x, tz - phys.pos.z);
    var steer = clamp(global.wrapAngle(phys.heading - desired) * 2.1, -1, 1);

    /* --- speed target from upcoming curvature --- */
    var minMs = 999;
    var scan = Math.round(la * 1.4) + 8;
    for (var s = 0; s < scan; s += 2) {
      var ms = track.maxSpeed[(idx + s) % N];
      if (ms < minMs) minMs = ms;
    }
    this.msTarget += (minMs - this.msTarget) * Math.min(1, dt * 2.2);

    /* subtle rubber-band toward player */
    if (playerProgress !== undefined && phys.progress !== undefined) {
      var band = clamp(1 + (playerProgress - phys.progress) / 700 * 0.10, 0.93, 1.06);
      var msBand = this.msTarget * band;
    } else {
      var msBand = this.msTarget;
    }

    /* random pace noise per driver personality */
    this.noiseT -= dt;
    if (this.noiseT <= 0) {
      this.noiseT = 2.5 + Math.random() * 4;
      this.speedNoise = 0.93 + Math.random() * 0.10;
    }
    msBand *= this.speedNoise * (0.9 + 0.1 * this.skill);

    var throttle = clamp((msBand - v) * 0.30, 0, 1);
    var brake = clamp((v - msBand * 1.06) * 0.22, 0, 1);
    if (Math.abs(steer) > 0.85 && v > 14) throttle *= 0.75; // scrub speed in big corners

    /* stuck detection */
    if (v < 1.3 && throttle > 0.4) this.stuckT += dt; else this.stuckT = 0;
    var needsReset = this.stuckT > 3.0 ||
      (phys.pos.x * phys.pos.x + phys.pos.z * phys.pos.z) > 445 * 445;

    return { throttle: throttle, brake: brake, steer: steer, handbrake: false, _reset: needsReset };
  };

  global.AIDriver = AIDriver;
})(window);