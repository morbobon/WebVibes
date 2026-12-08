/* ============================================================
   physics.js — CarPhysics: arcade-sim rally vehicle model
   Splits velocity into long/lateral components, applies grip,
   self-aligning torque, handbrake drift, gears & RPM.
   ============================================================ */
(function (global) {
  'use strict';

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function CarPhysics(spec) {
    this.spec = spec;
    this.accelPower = 8.4 * spec.stats.accel;
    this.topSpeed = 60 * spec.stats.top;
    this.gripBase = 10.56 * spec.stats.grip;
    this.brakeDecel = 11.5 * spec.stats.brake;
    this.wheelbase = spec.dims.wb;
    this.steerMax = 0.60 * spec.agility;
    this.dragK = 0.34 * this.accelPower / (this.topSpeed * this.topSpeed);
    this.rr = 0.03;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.reset(0, 0, 0);
  }

  CarPhysics.prototype.reset = function (x, z, heading) {
    this.pos.set(x, 0, z);
    this.heading = heading;
    this.vel.set(0, 0, 0);
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.slip = 0;
    this.slide = 0;
    this.rpm01 = 0.12;
    this.gear = 1;
    this.accelLong = 0;
    this.latG = 0;
    this.wheelSpin = 0;
    this.offroad = false;
    this.surfaceGrip = 1;
    this._gearUp = false;
    this._gearDown = false;
  };

  CarPhysics.prototype.speed = function () {
    return Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
  };

  CarPhysics.prototype.forward = function (out) {
    out = out || new THREE.Vector3();
    out.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    return out;
  };

  var _tmpF = new THREE.Vector3();

  /* input: {throttle, brake, steer (-1..1, + = right), handbrake}
     surface: {gripMul, offroad} */
  CarPhysics.prototype.step = function (dt, input, surface) {
    var fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    var rx = -fz, rz = fx;

    var vLong = this.vel.x * fx + this.vel.z * fz;
    var vLat = this.vel.x * rx + this.vel.z * rz;

    /* --- steering --- */
    var steerTarget = clamp(input.steer, -1, 1) *
      this.steerMax / (1 + Math.abs(vLong) * 0.030);
    this.steerAngle += (steerTarget - this.steerAngle) * Math.min(1, dt * 10);

    /* --- longitudinal forces --- */
    var engineF = input.throttle * this.accelPower *
      Math.max(0, 1 - Math.max(0, vLong) / this.topSpeed);
    var brakeF = 0;
    if (input.brake > 0) {
      if (vLong > 0.6) brakeF = input.brake * this.brakeDecel;
      else if (input.throttle < 0.1) vLong = Math.max(vLong - input.brake * 3.4 * dt, -9);
    }
    var drag = this.dragK * vLong * Math.abs(vLong) + this.rr * vLong;
    if (surface.offroad) drag += vLong * 0.28 + (vLong > 0 ? 0.9 : (vLong < 0 ? -0.9 : 0));

    var prevVLong = vLong;
    vLong += (engineF - brakeF * (vLong >= 0 ? 1 : -1) - drag) * dt;
    if (Math.abs(vLong) < 0.08 && input.throttle < 0.05) vLong = 0;

    /* --- lateral grip / drift --- */
    var gripFactor = surface.gripMul *
      (surface.offroad ? 0.60 : 1) *
      (input.handbrake ? 0.26 : 1);
    var latAccel = this.gripBase * gripFactor;

    /* kinematic yaw demand from steering, capped by available grip:
       beyond the cap the front pushes wide (understeer) instead of rotating */
    var baseYaw = -(vLong / this.wheelbase) * Math.tan(this.steerAngle);
    if (input.handbrake) baseYaw *= 1.55;
    var yawMax = (latAccel / Math.max(3.0, Math.abs(vLong))) *
      (input.handbrake ? 4.0 : 1.6);
    var desiredYaw = clamp(baseYaw, -yawMax, yawMax);
    var gripUse = Math.abs(baseYaw) / Math.max(0.05, yawMax);

    /* slide intensity: real slip angle + handbrake; power oversteer and
       tire saturation show up in the slip angle emergently */
    var slipAngle = Math.atan2(Math.abs(vLat), Math.max(2.5, Math.abs(vLong)));
    var slide = clamp(slipAngle * 2.4 + (input.handbrake ? 0.4 : 0), 0, 1.4);
    this.slide = slide;

    /* --- yaw --- */
    var yawDamp = Math.min(1, dt * (3.5 + latAccel * 0.28));
    this.yawRate += (desiredYaw - this.yawRate) * yawDamp;

    /* power oversteer: throttle mid-corner on low grip swings the tail out */
    if (vLong > 3.5 && !input.handbrake && input.throttle > 0.4 &&
        Math.abs(this.steerAngle) > 0.08) {
      var pw = (1 - gripFactor) * input.throttle * clamp((vLong - 3.5) / 6, 0, 1);
      this.yawRate += (baseYaw >= 0 ? 1 : -1) * pw * 2.4 * dt;
    }

    /* self-aligning torque: nose pulled toward velocity vector,
       weakened while sliding so drifts don't snap straight instantly */
    var spd2 = Math.sqrt(vLong * vLong + vLat * vLat);
    if (spd2 > 2.2 && vLong > 0.5) {
      var velAngle = Math.atan2(fx * vLong + rx * vLat, fz * vLong + rz * vLat);
      var diff = wrapAngle(velAngle - this.heading);
      var align = clamp(latAccel * 0.115, 0, 2.6) *
        (input.handbrake ? 0.35 : 1) *
        Math.min(1, spd2 / 5) / (1 + Math.abs(vLat) * 0.5);
      this.heading += diff * align * dt;
    }
    this.heading = wrapAngle(this.heading + this.yawRate * dt);

    /* re-project: world velocity keeps its direction through the heading
       change; the mismatch is real slip — this is what makes drifts */
    var reWX = fx * vLong + rx * vLat;
    var reWZ = fz * vLong + rz * vLat;
    fx = Math.sin(this.heading); fz = Math.cos(this.heading);
    rx = -fz; rz = fx;
    vLong = reWX * fx + reWZ * fz;
    vLat = reWX * rx + reWZ * rz;
    /* tires bleed off the fresh slip component, slower while already sliding */
    vLat *= Math.exp(-dt * (1.5 + latAccel * 0.9) / (1 + slide * 0.8));
    this.vel.set(fx * vLong + rx * vLat, 0, fz * vLong + rz * vLat);

    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    this.vLong = vLong;
    this.vLat = vLat;
    this.offroad = !!surface.offroad;
    this.surfaceGrip = surface.gripMul;

    /* derived telemetry */
    this.accelLong += ((vLong - this._prevVL || 0) / Math.max(dt, 1e-4) - this.accelLong) * Math.min(1, dt * 8);
    this._prevVL = vLong;
    this.latG = this.yawRate * vLong;
    this.slip = clamp(slide * 0.55 + Math.abs(vLat) / 9, 0, 1);
    this.wheelSpin += (vLong / this.spec.dims.wr) * dt;

    /* gears & rpm */
    if (vLong < -0.4) { this.gear = 0; this.rpm01 = clamp(0.2 + Math.abs(vLong) / 9, 0, 1); }
    else if (spd2 < 0.4 && input.throttle < 0.1) { this.gear = -1; this.rpm01 = 0.12; }
    else {
      var g = 1;
      while (g < 6 && vLong > CAR_GEAR_SPEEDS[g]) g++;
      this.gear = g;
      var lo = CAR_GEAR_SPEEDS[g - 1], hi = CAR_GEAR_SPEEDS[g];
      var band = clamp((vLong - lo) / (hi - lo), 0, 1);
      this.rpm01 = 0.22 + 0.78 * band;
      if (spd2 < 1.5 && input.throttle > 0.3) this.rpm01 = Math.max(this.rpm01, 0.45 + 0.4 * input.throttle);
    }
  };

  var CAR_GEAR_SPEEDS = [0, 13, 23, 34, 46, 59, 999]; // m/s upper bounds per gear

  global.CarPhysics = CarPhysics;
  global.wrapAngle = wrapAngle;
})(window);