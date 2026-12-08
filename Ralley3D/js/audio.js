/* ============================================================
   audio.js — RallyAudio: fully synthesized engine & SFX
   Engine = layered oscillators driven by RPM, plus noise-based
   tyre screech, gravel rumble, wind, impacts and UI beeps.
   ============================================================ */
(function (global) {
  'use strict';

  function RallyAudio() {
    this.ctx = null;
    this.started = false;
    this.muted = false;
  }

  RallyAudio.prototype.init = function () {
    if (this.started) { this.resume(); return; }
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return;
    var ctx = this.ctx = new AC();
    this.started = true;

    this.master = ctx.createGain();
    this.master.gain.value = 0.7;
    this.master.connect(ctx.destination);

    // shared noise buffer
    var len = ctx.sampleRate * 2;
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    /* ---- engine ---- */
    this.oscA = ctx.createOscillator(); this.oscA.type = 'sawtooth';
    this.oscB = ctx.createOscillator(); this.oscB.type = 'square';
    this.oscC = ctx.createOscillator(); this.oscC.type = 'sawtooth';
    this.gainB = ctx.createGain(); this.gainB.gain.value = 0.4;
    this.gainC = ctx.createGain(); this.gainC.gain.value = 0.25;
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 400; this.engFilter.Q.value = 1.2;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.oscA.connect(this.engFilter);
    this.oscB.connect(this.gainB); this.gainB.connect(this.engFilter);
    this.oscC.connect(this.gainC); this.gainC.connect(this.engFilter);
    this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
    this.oscA.start(); this.oscB.start(); this.oscC.start();

    // subtle engine wobble (idle rumble)
    this.lfo = ctx.createOscillator(); this.lfo.type = 'sine'; this.lfo.frequency.value = 9;
    this.lfoGain = ctx.createGain(); this.lfoGain.gain.value = 6;
    this.lfo.connect(this.lfoGain); this.lfoGain.connect(this.oscA.frequency);
    this.lfo.start();

    /* ---- looping noise channels ---- */
    function noiseChannel(filterType, freq, q) {
      var src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      var f = ctx.createBiquadFilter();
      f.type = filterType; f.frequency.value = freq; if (q) f.Q.value = q;
      var g = ctx.createGain(); g.gain.value = 0;
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start();
      return { filter: f, gain: g };
    }
    this.scr = noiseChannel.call(this, 'bandpass', 900, 1.4);   // tyre screech
    this.rum = noiseChannel.call(this, 'lowpass', 150);          // gravel / offroad rumble
    this.wnd = noiseChannel.call(this, 'bandpass', 500, 0.6);    // wind
    this.grr = noiseChannel.call(this, 'lowpass', 320);          // snow slurry

    this._t = function () { return ctx.currentTime; };
  };

  RallyAudio.prototype.resume = function () {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  };

  RallyAudio.prototype.setMuted = function (m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this._t(), 0.05);
  };

  function fin(v, d) { return isFinite(v) ? v : (d === undefined ? 0 : d); }

  /* rpm01: 0..1 engine speed, throttle 0..1, load 0..1 */
  RallyAudio.prototype.setEngine = function (rpm01, throttle, active) {
    if (!this.started) return;
    rpm01 = fin(rpm01); throttle = fin(throttle);
    var t = this._t();
    var f = 42 + rpm01 * 235;
    this.oscA.frequency.setTargetAtTime(f, t, 0.035);
    this.oscB.frequency.setTargetAtTime(f * 0.5, t, 0.035);
    this.oscC.frequency.setTargetAtTime(f * 2.02, t, 0.035);
    this.engFilter.frequency.setTargetAtTime(220 + rpm01 * 3600 + throttle * 900, t, 0.05);
    var g = active ? (0.05 + throttle * 0.12 + rpm01 * 0.07) : 0.0;
    this.engGain.gain.setTargetAtTime(g, t, 0.06);
    this.lfoGain.gain.setTargetAtTime(3 + rpm01 * 8, t, 0.1);
  };

  RallyAudio.prototype.setScreech = function (amount) {
    if (!this.started) return;
    amount = fin(amount);
    var t = this._t();
    this.scr.gain.gain.setTargetAtTime(amount * 0.30, t, 0.05);
    this.scr.filter.frequency.setTargetAtTime(650 + amount * 1500, t, 0.08);
  };

  RallyAudio.prototype.setRumble = function (amount) {
    if (!this.started) return;
    amount = fin(amount);
    this.rum.gain.gain.setTargetAtTime(amount * 0.55, this._t(), 0.07);
  };

  RallyAudio.prototype.setSnow = function (amount) {
    if (!this.started) return;
    amount = fin(amount);
    this.grr.gain.gain.setTargetAtTime(amount * 0.30, this._t(), 0.09);
  };

  RallyAudio.prototype.setWind = function (amount) {
    if (!this.started) return;
    amount = fin(amount);
    var t = this._t();
    this.wnd.gain.gain.setTargetAtTime(0.015 + amount * 0.20, t, 0.1);
    this.wnd.filter.frequency.setTargetAtTime(280 + amount * 1300, t, 0.1);
  };

  RallyAudio.prototype.thud = function (intensity) {
    if (!this.started) return;
    var ctx = this.ctx, t = ctx.currentTime;
    var v = Math.min(1, fin(intensity));
    var src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 260;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.55 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + 0.25);

    var o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(85, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.18);
    var og = ctx.createGain();
    og.gain.setValueAtTime(0.5 * v, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(og); o.connect(this.master);
    o.start(t); o.stop(t + 0.22);
  };

  RallyAudio.prototype.gearPop = function () {
    if (!this.started) return;
    var ctx = this.ctx, t = ctx.currentTime;
    var src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 2;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + 0.08);
  };

  RallyAudio.prototype.beep = function (freq, dur, vol, type) {
    if (!this.started) return;
    var ctx = this.ctx, t = ctx.currentTime;
    var o = ctx.createOscillator(); o.type = type || 'square'; o.frequency.value = freq;
    var g = ctx.createGain();
    g.gain.setValueAtTime(vol || 0.22, t);
    g.gain.setValueAtTime(vol || 0.22, t + dur - 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  };

  RallyAudio.prototype.countdown = function (n) {
    if (n > 0) this.beep(440, 0.16, 0.25);
    else { this.beep(880, 0.5, 0.3); this.beep(1320, 0.5, 0.12); }
  };

  window.RallyAudio = RallyAudio;
})(window);