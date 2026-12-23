/* ==========================================================================
   하루숨 (Harusum) — noise.js
   --------------------------------------------------------------------------
   Zero audio files. Every sound is synthesized live with the Web Audio API:

     white  — uniform random noise
     pink   — Paul Kellet's filter approximation
     brown  — leaky integrator of white noise, low-passed
     rain   — filtered noise bed + wrapped random droplets
     waves  — brown noise through a low-pass swelled by a slow LFO
     heart  — scheduled two-thump heartbeat (lub-dub, ~63 bpm)
     shh    — band-passed noise shaped by a slow shush envelope

   Public API: window.HarusumNoise (instance) + window.HarusumAudio (chime)
   ========================================================================== */
(function () {
  'use strict';

  var SOUND_IDS = ['white', 'pink', 'brown', 'rain', 'waves', 'heart', 'shh'];
  var FADE_SECONDS = 20;       // gentle fade-out length before the timer ends
  var MASTER_LEVEL = 0.9;

  /* ---------------- buffer generators (pure JS, run once per context) ----- */

  function rmsNormalize(data, target) {
    var sum = 0, i, v;
    for (i = 0; i < data.length; i++) sum += data[i] * data[i];
    var rms = Math.sqrt(sum / data.length) || 1;
    var k = target / rms;
    for (i = 0; i < data.length; i++) {
      v = data[i] * k;
      data[i] = v > 0.97 ? 0.97 : (v < -0.97 ? -0.97 : v);
    }
    return data;
  }

  function genWhite(sr, seconds) {
    var n = Math.floor(sr * seconds), out = new Float32Array(n);
    for (var i = 0; i < n; i++) out[i] = Math.random() * 2 - 1;
    return rmsNormalize(out, 0.18);
  }

  function genPink(sr, seconds) {
    var n = Math.floor(sr * seconds), out = new Float32Array(n);
    var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (var i = 0; i < n; i++) {
      var w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    return rmsNormalize(out, 0.18);
  }

  function genBrown(sr, seconds) {
    var n = Math.floor(sr * seconds), out = new Float32Array(n);
    var last = 0, mean = 0;
    for (var i = 0; i < n; i++) {
      var w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      out[i] = last;
      mean += last;
    }
    mean /= n;
    for (var j = 0; j < n; j++) out[j] -= mean;
    return rmsNormalize(out, 0.18);
  }

  function genRain(sr, seconds) {
    var n = Math.floor(sr * seconds), out = new Float32Array(n), i;
    // soft noise bed: white through one-pole low-pass + high-pass
    var lp = 0, hpState = 0, prev = 0;
    var lpCoef = 1 - Math.exp(-2 * Math.PI * 3200 / sr);
    var hpCoef = Math.exp(-2 * Math.PI * 380 / sr);
    for (i = 0; i < n; i++) {
      var w = Math.random() * 2 - 1;
      lp += lpCoef * (w - lp);
      hpState = hpCoef * (hpState + lp - prev);
      prev = lp;
      out[i] = hpState * 0.55;
    }
    // droplets, wrapped around the buffer end so the loop stays seamless
    var drops = Math.floor(seconds * 68);
    var maxLen = Math.floor(sr * 0.024);
    for (var d = 0; d < drops; d++) {
      var pos = Math.floor(Math.random() * n);
      var f = 1400 + Math.random() * 3200;
      var amp = 0.12 + Math.random() * 0.6;
      var tau = 0.0018 + Math.random() * 0.0034;
      var len = maxLen;
      for (var k = 0; k < len; k++) {
        var t = k / sr;
        out[(pos + k) % n] += amp * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * t);
      }
    }
    return rmsNormalize(out, 0.19);
  }

  function genShh(sr) {
    var dur = 3.6, n = Math.floor(sr * dur), out = new Float32Array(n), i;
    function smooth(x) { x = x < 0 ? 0 : (x > 1 ? 1 : x); return x * x * (3 - 2 * x); }
    for (i = 0; i < n; i++) {
      var t = i / sr, env;
      if (t < 0.45) env = smooth(t / 0.45);
      else if (t < 1.95) env = 1;
      else if (t < 2.90) env = 1 - smooth((t - 1.95) / 0.95);
      else env = 0;
      out[i] = (Math.random() * 2 - 1) * env;
    }
    return rmsNormalize(out, 0.20);
  }

  /* ------------------------------- engine --------------------------------- */

  function NoiseEngine() {
    this.ctx = null;
    this.master = null;
    this.comp = null;
    this.volumes = { white: 0, pink: 45, brown: 0, rain: 0, waves: 0, heart: 0, shh: 0 };
    this.active = {};
    this.nodes = {};
    this.buffers = {};
    this.playing = false;
    this.fading = false;
    this.fadeMinutes = 30;      // 0 = continuous
    this.fadeEndAt = 0;
    this._fadeTimers = [];
    this._tickTimer = null;
    this._recoverTries = 0;
    this.onState = null;
  }

  NoiseEngine.prototype.ensureContext = function () {
    if (this.ctx) return this.ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctx = new AC({ latencyHint: 'playback' });
    } catch (e) {
      try { this.ctx = new AC(); } catch (e2) { return null; }
    }
    this.master = this.ctx.createGain();
    this.master.gain.value = MASTER_LEVEL;
    this.comp = this.ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14;
    this.comp.knee.value = 18;
    this.comp.ratio.value = 8;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.25;
    this.master.connect(this.comp);
    this.comp.connect(this.ctx.destination);
    return this.ctx;
  };

  NoiseEngine.prototype._getBuffer = function (kind) {
    if (this.buffers[kind]) return this.buffers[kind];
    var sr = this.ctx.sampleRate, data;
    if (kind === 'white') data = genWhite(sr, 7);
    else if (kind === 'pink') data = genPink(sr, 7);
    else if (kind === 'brown') data = genBrown(sr, 8);
    else if (kind === 'rain') data = genRain(sr, 8);
    else if (kind === 'shh') data = genShh(sr);
    else data = genWhite(sr, 5);
    var buf = this.ctx.createBuffer(1, data.length, sr);
    buf.getChannelData(0).set(data);
    this.buffers[kind] = buf;
    return buf;
  };

  NoiseEngine.prototype._gainFor = function (v) {
    v = Math.max(0, Math.min(100, v));
    return Math.pow(v / 100, 1.6) * 0.42;
  };

  NoiseEngine.prototype._emit = function () {
    if (typeof this.onState === 'function') {
      try { this.onState(this.getState()); } catch (e) { /* ignore */ }
    }
  };

  NoiseEngine.prototype._startSound = function (id) {
    if (this.active[id] || !this.ctx) return;
    var ctx = this.ctx, t = ctx.currentTime;
    var out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.master);
    var target = this._gainFor(this.volumes[id]);
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(Math.max(0.0001, target), t + 0.12);

    var node = { out: out, sources: [], timers: [] };
    this.nodes[id] = node;
    this.active[id] = true;

    var self = this;
    function loopSource(kind) {
      var src = ctx.createBufferSource();
      src.buffer = self._getBuffer(kind);
      src.loop = true;
      return src;
    }

    if (id === 'white' || id === 'pink') {
      var src0 = loopSource(id);
      src0.connect(out);
      src0.start(t);
      node.sources.push(src0);
    } else if (id === 'brown') {
      var srcB = loopSource('brown');
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.5;
      srcB.connect(lp); lp.connect(out);
      srcB.start(t);
      node.sources.push(srcB);
    } else if (id === 'rain') {
      var srcR = loopSource('rain');
      var hp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 300;
      srcR.connect(hp); hp.connect(out);
      srcR.start(t);
      node.sources.push(srcR);
    } else if (id === 'shh') {
      var srcS = loopSource('shh');
      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 2100; bp.Q.value = 0.6;
      srcS.connect(bp); bp.connect(out);
      srcS.start(t);
      node.sources.push(srcS);
    } else if (id === 'waves') {
      var srcW = loopSource('brown');
      var lpW = ctx.createBiquadFilter();
      lpW.type = 'lowpass'; lpW.frequency.value = 420; lpW.Q.value = 0.7;
      var swell = ctx.createGain();
      swell.gain.value = 0.55;
      var lfo = ctx.createOscillator();
      lfo.type = 'sine'; lfo.frequency.value = 0.085;   // ~11.8 s cycle
      var lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.45;
      lfo.connect(lfoGain); lfoGain.connect(swell.gain);
      var lfoFreq = ctx.createGain();
      lfoFreq.gain.value = 220;
      lfo.connect(lfoFreq); lfoFreq.connect(lpW.frequency);
      srcW.connect(lpW); lpW.connect(swell); swell.connect(out);
      srcW.start(t); lfo.start(t);
      node.sources.push(srcW, lfo);
    } else if (id === 'heart') {
      this._scheduleHeart(node);
    }
  };

  NoiseEngine.prototype._thump = function (node, t, freq, amp, dur) {
    var ctx = this.ctx;
    var osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.35, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.8, t + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, amp * 0.55), t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(node.out);
    osc.start(t); osc.stop(t + dur + 0.06);

    // a quiet harmonic so the beat stays audible on small phone speakers
    var osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2.6, t);
    osc2.frequency.exponentialRampToValueAtTime(freq * 1.8, t + dur * 0.8);
    var g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.exponentialRampToValueAtTime(Math.max(0.001, amp * 0.16), t + 0.012);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.8);
    osc2.connect(g2); g2.connect(node.out);
    osc2.start(t); osc2.stop(t + dur);
  };

  NoiseEngine.prototype._scheduleHeart = function (node) {
    var self = this;
    function beat() {
      if (!self.active.heart || !self.ctx) return;
      var t0 = self.ctx.currentTime + 0.03;
      self._thump(node, t0, 64, 1.0, 0.19);
      self._thump(node, t0 + 0.30, 54, 0.72, 0.16);
    }
    function loop() {
      if (!self.active.heart) return;
      beat();
      node.timers.push(setTimeout(loop, 950));   // ~63 bpm
    }
    loop();
  };

  NoiseEngine.prototype._stopSound = function (id, fadeSec) {
    var node = this.nodes[id];
    if (!node) { this.active[id] = false; return; }
    this.active[id] = false;
    var f = typeof fadeSec === 'number' ? fadeSec : 0.08;
    (node.timers || []).forEach(function (tm) { clearTimeout(tm); });
    try {
      var t = this.ctx.currentTime;
      node.out.gain.cancelScheduledValues(t);
      node.out.gain.setValueAtTime(Math.max(0.0001, node.out.gain.value), t);
      node.out.gain.linearRampToValueAtTime(0, t + f);
    } catch (e) { /* ignore */ }
    var sources = node.sources || [];
    setTimeout(function () {
      sources.forEach(function (s) { try { s.stop(); } catch (e) { /* ignore */ } });
      try { node.out.disconnect(); } catch (e) { /* ignore */ }
    }, f * 1000 + 80);
    delete this.nodes[id];
  };

  NoiseEngine.prototype.setVolume = function (id, v) {
    if (SOUND_IDS.indexOf(id) === -1) return;
    v = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    this.volumes[id] = v;
    if (!this.ctx || !this.playing) { this._emit(); return; }
    if (v > 0) {
      if (!this.active[id]) {
        this._startSound(id);
      } else if (this.nodes[id]) {
        var t = this.ctx.currentTime;
        var g = this.nodes[id].out.gain;
        g.cancelScheduledValues(t);
        g.setTargetAtTime(Math.max(0.0001, this._gainFor(v)), t, 0.05);
      }
    } else if (this.active[id]) {
      this._stopSound(id, 0.12);
    }
    this._emit();
  };

  NoiseEngine.prototype.setVolumes = function (vols) {
    var self = this;
    Object.keys(vols || {}).forEach(function (id) { self.setVolume(id, vols[id]); });
  };

  NoiseEngine.prototype.play = function () {
    var ctx = this.ensureContext();
    if (!ctx) return false;
    if (this.playing) return true;
    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
    this.playing = true;
    this.fading = false;
    var t = ctx.currentTime;
    try {
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
      this.master.gain.linearRampToValueAtTime(MASTER_LEVEL, t + 0.2);
    } catch (e) { /* ignore */ }
    this.fadeEndAt = 0;
    this._clearFade();
    var self = this;
    SOUND_IDS.forEach(function (id) { if (self.volumes[id] > 0) self._startSound(id); });
    if (this.fadeMinutes > 0) this._scheduleFade();
    if (this._tickTimer) clearInterval(this._tickTimer);
    this._tickTimer = setInterval(function () { self._emit(); }, 500);
    this._recoverTries = 0;
    this._watchAudio();
    this._emit();
    return true;
  };

  /* Some devices (and container headless browsers) occasionally fail the first
     audio renderer start. If the context is still not running shortly after a
     user gesture, rebuild the context once or twice. */
  NoiseEngine.prototype._watchAudio = function () {
    var self = this;
    setTimeout(function () {
      if (self.playing && self.ctx && self.ctx.state !== 'running' && self._recoverTries < 2) self._recoverAudio();
    }, 450);
  };

  NoiseEngine.prototype._recoverAudio = function () {
    if (!this.playing) return;
    this._recoverTries += 1;
    try { if (this.ctx && this.ctx.close) this.ctx.close(); } catch (e) { /* ignore */ }
    this.nodes = {};
    this.active = {};
    this.buffers = {};
    this.ctx = null;
    this.master = null;
    this.comp = null;
    var ctx = this.ensureContext();
    if (!ctx) return;
    try { if (ctx.resume) ctx.resume(); } catch (e) { /* ignore */ }
    try { this.master.gain.setValueAtTime(MASTER_LEVEL, ctx.currentTime); } catch (e) { /* ignore */ }
    var self = this;
    SOUND_IDS.forEach(function (id) { if (self.volumes[id] > 0) self._startSound(id); });
    if (this.fadeMinutes > 0) this._scheduleFade(true);
    this._watchAudio();
    this._emit();
  };

  NoiseEngine.prototype.stop = function () {
    if (!this.playing && !Object.keys(this.active).length) { this._emit(); return; }
    this.playing = false;
    this.fading = false;
    this._clearFade();
    var self = this;
    SOUND_IDS.forEach(function (id) { if (self.active[id]) self._stopSound(id, 0.1); });
    if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; }
    this.fadeEndAt = 0;
    this._emit();
  };

  NoiseEngine.prototype._clearFade = function () {
    this._fadeTimers.forEach(function (t) { clearTimeout(t); });
    this._fadeTimers = [];
  };

  NoiseEngine.prototype._scheduleFade = function (keepEnd) {
    var self = this;
    this._clearFade();
    if (!this.playing || !this.fadeMinutes) return;
    var totalMs = this.fadeMinutes * 60000;
    var fadeMs = Math.min(FADE_SECONDS * 1000, Math.round(totalMs * 0.3));
    if (!keepEnd || !this.fadeEndAt) this.fadeEndAt = Date.now() + totalMs;
    var remain = Math.max(1000, this.fadeEndAt - Date.now());
    this.fading = false;
    var t1 = setTimeout(function () { self._beginRamp(fadeMs); }, Math.max(0, remain - fadeMs));
    var t2 = setTimeout(function () { self._finishFade(); }, remain);
    this._fadeTimers = [t1, t2];
    this._emit();
  };

  NoiseEngine.prototype._beginRamp = function (fadeMs) {
    if (!this.playing || !this.ctx) return;
    this.fading = true;
    var t = this.ctx.currentTime;
    var sec = Math.max(0.5, fadeMs / 1000);
    try {
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
      this.master.gain.linearRampToValueAtTime(0.0001, t + sec);
    } catch (e) { /* ignore */ }
    this._emit();
  };

  NoiseEngine.prototype._finishFade = function () {
    this.fading = false;
    this.stop();
  };

  NoiseEngine.prototype.setFadeMinutes = function (m) {
    m = Number(m) || 0;
    this.fadeMinutes = m;
    if (this.playing && this.ctx) {
      this._clearFade();
      this.fading = false;
      try {
        var t = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(t);
        this.master.gain.setValueAtTime(MASTER_LEVEL, t);
      } catch (e) { /* ignore */ }
      if (m > 0) this._scheduleFade();
      else this.fadeEndAt = 0;
    }
    this._emit();
  };

  NoiseEngine.prototype.getState = function () {
    var active = [];
    var self = this;
    SOUND_IDS.forEach(function (id) { if (self.active[id]) active.push(id); });
    return {
      playing: this.playing,
      fading: !!this.fading,
      volumes: Object.assign({}, this.volumes),
      fadeMinutes: this.fadeMinutes,
      remainingMs: (this.playing && this.fadeEndAt) ? Math.max(0, this.fadeEndAt - Date.now()) : 0,
      active: active,
      audioState: this.ctx ? this.ctx.state : 'none',
      sampleRate: this.ctx ? this.ctx.sampleRate : 0
    };
  };

  /* ---------------------------- timer chime ------------------------------- */

  function Chime() {
    this.ctx = null;
    this.bus = null;
  }

  Chime.prototype._ensure = function () {
    if (this.ctx) return this.ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { this.ctx = new AC(); } catch (e) { return null; }
    this.bus = this.ctx.createGain();
    this.bus.gain.value = 0.8;
    this.bus.connect(this.ctx.destination);
    return this.ctx;
  };

  /* Call from a click so the context is unlocked before it is needed. */
  Chime.prototype.prepare = function () {
    var ctx = this._ensure();
    if (!ctx) return false;
    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
    return true;
  };

  Chime.prototype.play = function () {
    var ctx = this._ensure();
    if (!ctx) return false;
    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
    var now = ctx.currentTime + 0.06;
    var notes = [[523.25, 0], [659.25, 0.17], [783.99, 0.34], [1046.50, 0.52]];
    var self = this;
    notes.forEach(function (pair) {
      var f = pair[0], d = pair[1];
      var t = now + d;
      var osc = ctx.createOscillator();
      osc.type = 'sine'; osc.frequency.value = f;
      var osc2 = ctx.createOscillator();
      osc2.type = 'triangle'; osc2.frequency.value = f * 2;
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.20, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.7);
      var g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.0001, t);
      g2.gain.exponentialRampToValueAtTime(0.045, t + 0.02);
      g2.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
      osc.connect(g); g.connect(self.bus);
      osc2.connect(g2); g2.connect(self.bus);
      osc.start(t); osc.stop(t + 1.8);
      osc2.start(t); osc2.stop(t + 1.2);
    });
    return true;
  };

  window.HarusumNoise = new NoiseEngine();
  window.HarusumAudio = new Chime();
})();
