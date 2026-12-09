/* Bonfire3D — FireAudio: fully synthesized fire sound with the Web Audio API.
   A filtered noise loop for the roar (gain/tracking follows fire intensity),
   random crackle/pop bursts scheduled per frame, plus one-shots for bangs,
   whooshes, pours and landing thuds. Zero samples; context is created lazily
   on the first user gesture. Every method is a safe no-op before init. */
(function () {
  'use strict';

  window.FireAudio = function () {
    var ctx = null;
    var master = null;
    var roarGain = null;
    var roarFilter = null;
    var hissGain = null;
    var noiseBuf = null;
    var muted = false;
    var started = false;

    function makeNoiseBuffer() {
      var len = ctx.sampleRate * 1.2;
      var buf = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return buf;
    }

    function ensure() {
      if (ctx) {
        if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
        return true;
      }
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.8;
        master.connect(ctx.destination);

        noiseBuf = makeNoiseBuffer();

        /* roar: looped noise -> lowpass */
        var src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        roarFilter = ctx.createBiquadFilter();
        roarFilter.type = 'lowpass';
        roarFilter.frequency.value = 300;
        roarFilter.Q.value = 0.6;
        roarGain = ctx.createGain();
        roarGain.gain.value = 0;
        src.connect(roarFilter);
        roarFilter.connect(roarGain);
        roarGain.connect(master);
        src.start();

        /* hiss: brighter air noise, follows intensity more weakly */
        var src2 = ctx.createBufferSource();
        src2.buffer = noiseBuf;
        src2.loop = true;
        src2.playbackRate.value = 1.4;
        var bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1400;
        bp.Q.value = 0.5;
        hissGain = ctx.createGain();
        hissGain.gain.value = 0;
        src2.connect(bp);
        bp.connect(hissGain);
        hissGain.connect(master);
        src2.start();

        started = true;
        return true;
      } catch (e) {
        ctx = null;
        return false;
      }
    }

    function noiseShot(dur, filterType, freq, q, gainVal, attack) {
      if (!ctx || muted) return;
      try {
        var src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        src.playbackRate.value = 0.7 + Math.random() * 0.6;
        var f = ctx.createBiquadFilter();
        f.type = filterType;
        f.frequency.value = freq;
        f.Q.value = q || 1;
        var g = ctx.createGain();
        var t = ctx.currentTime;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainVal), t + (attack || 0.008));
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(f); f.connect(g); g.connect(master);
        src.start(t, Math.random());
        src.stop(t + dur + 0.05);
      } catch (e) { /* ignore */ }
    }

    function tone(type, f0, f1, dur, gainVal) {
      if (!ctx || muted) return;
      try {
        var o = ctx.createOscillator();
        o.type = type;
        var g = ctx.createGain();
        var t = ctx.currentTime;
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
        g.gain.setValueAtTime(gainVal, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(master);
        o.start(t);
        o.stop(t + dur + 0.05);
      } catch (e) { /* ignore */ }
    }

    var api = {
      init: function () { ensure(); },

      setMuted: function (m) {
        muted = m;
        if (master && ctx) {
          try { master.gain.setTargetAtTime(m ? 0 : 0.8, ctx.currentTime, 0.05); } catch (e) { /* ignore */ }
        }
      },

      isMuted: function () { return muted; },

      /* per-frame: roar level + random crackles */
      update: function (intensity, dt) {
        if (!ctx || !started) return;
        try {
          var level = Math.min(1, intensity / 2.6);
          roarGain.gain.setTargetAtTime(muted ? 0 : 0.05 + 0.30 * level, ctx.currentTime, 0.15);
          roarFilter.frequency.setTargetAtTime(240 + 220 * level, ctx.currentTime, 0.2);
          hissGain.gain.setTargetAtTime(muted ? 0 : 0.012 + 0.05 * level, ctx.currentTime, 0.2);
          /* crackle scheduler */
          if (!muted && Math.random() < dt * (1.5 + intensity * 5)) {
            if (Math.random() < 0.72) {
              noiseShot(0.03 + Math.random() * 0.06, 'bandpass',
                1200 + Math.random() * 3200, 2.5, 0.05 + Math.random() * 0.12 * (0.4 + level));
            } else {
              noiseShot(0.09 + Math.random() * 0.1, 'bandpass',
                300 + Math.random() * 500, 1.4, 0.06 + Math.random() * 0.1 * (0.4 + level));
            }
          }
        } catch (e) { /* ignore */ }
      },

      crackleBurst: function (n) {
        if (!ctx || muted) return;
        for (var i = 0; i < (n || 6); i++) {
          noiseShot(0.03 + Math.random() * 0.07, 'bandpass',
            1000 + Math.random() * 3500, 2.5, 0.08 + Math.random() * 0.12);
        }
      },

      bang: function () {
        if (!ctx || muted) return;
        noiseShot(0.14, 'highpass', 700, 0.8, 0.5, 0.002);
        noiseShot(0.05, 'bandpass', 2500, 1.5, 0.3, 0.001);
        tone('sine', 130, 38, 0.28, 0.45);
      },

      whoosh: function () {
        if (!ctx || muted) return;
        try {
          var src = ctx.createBufferSource();
          src.buffer = noiseBuf;
          src.loop = true;
          var f = ctx.createBiquadFilter();
          f.type = 'lowpass';
          f.Q.value = 1.1;
          var g = ctx.createGain();
          var t = ctx.currentTime;
          f.frequency.setValueAtTime(160, t);
          f.frequency.exponentialRampToValueAtTime(1100, t + 0.18);
          f.frequency.exponentialRampToValueAtTime(220, t + 0.7);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.4, t + 0.12);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
          src.connect(f); f.connect(g); g.connect(master);
          src.start(t, Math.random());
          src.stop(t + 0.85);
        } catch (e) { /* ignore */ }
      },

      pour: function (dur) {
        noiseShot(dur || 0.7, 'lowpass', 750, 0.7, 0.16, 0.05);
      },

      thud: function () {
        tone('sine', 90, 48, 0.1, 0.22);
        noiseShot(0.03, 'lowpass', 500, 1, 0.1, 0.004);
      },

      fuse: function (dur) {
        noiseShot(dur || 1.5, 'highpass', 3200, 0.7, 0.045, 0.03);
      }
    };

    return api;
  };
})();
