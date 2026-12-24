/* ==========================================================================
   하루숨 (Harusum) — app.js
   UI logic for the three modes:
     1. sleep  — white noise mixer + auto fade-out
     2. timer  — color-draining visual timer + today's focus log
     3. clock  — big flip desk clock + white noise mini toggle
   Sound synthesis lives in noise.js. Text lives in i18n.js.
   ========================================================================== */
(function () {
  'use strict';

  var CFG = window.HARUSUM_CONFIG || {};
  var I18N = window.HARUSUM_I18N || { ko: {}, en: {} };
  var noise = window.HarusumNoise;
  var chime = window.HarusumAudio;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clampVol(v) { v = Number(v); if (!isFinite(v)) return 0; return Math.max(0, Math.min(100, Math.round(v))); }

  /* ------------------------------ storage --------------------------------- */

  var KEY = 'harusum.v1.';
  var store = {
    get: function (k, d) {
      try { var raw = localStorage.getItem(KEY + k); return raw == null ? d : JSON.parse(raw); } catch (e) { return d; }
    },
    set: function (k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del: function (k) { try { localStorage.removeItem(KEY + k); } catch (e) { /* ignore */ } }
  };

  /* ------------------------------ constants ------------------------------- */

  var SOUND_IDS = ['white', 'pink', 'brown', 'rain', 'waves', 'heart', 'shh'];
  var SOUND_COLORS = { white: '#E9E2FF', pink: '#FFA9C6', brown: '#E4A574', rain: '#7FCBFF', waves: '#6FE0CE', heart: '#FF8FA3', shh: '#FFD27D' };
  var DEFAULT_VOLUMES = { white: 0, pink: 45, brown: 0, rain: 0, waves: 0, heart: 0, shh: 0 };
  var MIXES = {
    rainy: { rain: 70, waves: 35 },
    cozy: { pink: 50, heart: 35 },
    deep: { brown: 60 },
    calm: { shh: 55, pink: 20 }
  };
  var TAGS = ['study', 'work', 'kids', 'read', 'other'];
  var MODES = ['sleep', 'timer', 'clock'];

  /* --------------------------------- i18n --------------------------------- */

  var lang = store.get('lang', 'ko');
  if (!I18N[lang]) lang = 'ko';

  function t(key, vars) {
    var dict = I18N[lang] || {};
    var s = dict[key];
    if (s == null) s = (I18N.ko || {})[key];
    if (s == null) s = key;
    if (vars) {
      s = s.replace(/\{(\w+)\}/g, function (m, name) { return vars[name] != null ? vars[name] : m; });
    }
    return s;
  }

  function applyI18n() {
    $$('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    $$('[data-i18n-attr]').forEach(function (el) {
      el.getAttribute('data-i18n-attr').split(',').forEach(function (pair) {
        var bits = pair.split(':');
        var attr = (bits[0] || '').trim();
        var key = (bits[1] || '').trim();
        if (attr && key) el.setAttribute(attr, t(key));
      });
    });
    document.documentElement.lang = lang;
    if (window.A2HS && typeof window.A2HS.setLang === 'function') window.A2HS.setLang(lang);
    document.title = t('meta.title');
    var md = $('meta[name="description"]');
    if (md) md.setAttribute('content', t('meta.description'));
    $('#lang-btn').textContent = lang === 'ko' ? 'EN' : '한국어';
    refreshDynamicTexts();
  }

  function refreshDynamicTexts() {
    onNoiseState(noise.getState());
    syncMixerUI();
    syncFadeChips();
    renderTimer();
    renderLog();
    updateWakeUI();
    updateFullscreenUI();
    renderClock(true);
  }

  /* ------------------------------- toast ---------------------------------- */

  var toastTimer = null;
  function showToast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, 2600);
  }

  /* ------------------------------ wake lock ------------------------------- */

  var wake = { supported: !!(navigator.wakeLock && typeof navigator.wakeLock.request === 'function'), sentinel: null, want: false };

  function updateWakeUI() {
    var on = !!wake.sentinel;
    $$('.js-wake').forEach(function (btn) {
      if (btn.id === 'wake-btn') {
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        $('#wake-label').textContent = t(wake.supported ? (on ? 'header.wakeOn' : 'header.wake') : 'header.wakeUnsupported');
        btn.classList.toggle('is-unsupported', !wake.supported);
        btn.setAttribute('aria-label', t(wake.supported ? (on ? 'header.wakeOn' : 'header.wake') : 'header.wakeUnsupported'));
      } else {
        btn.textContent = on ? t('header.wakeOn') : t('sleep.note.wake');
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    });
  }

  function acquireWake(quiet) {
    if (!wake.supported) { if (!quiet) showToast(t('toast.wake.unsupported')); wake.want = false; updateWakeUI(); return; }
    wake.want = true;
    navigator.wakeLock.request('screen').then(function (sentinel) {
      wake.sentinel = sentinel;
      try { sentinel.addEventListener('release', function () { wake.sentinel = null; updateWakeUI(); }); } catch (e) { /* ignore */ }
      updateWakeUI();
      if (!quiet) showToast(t('toast.wake.on'));
    }).catch(function () {
      wake.want = false; wake.sentinel = null; updateWakeUI();
      if (!quiet) showToast(t('toast.wake.fail'));
    });
  }

  function releaseWake() {
    wake.want = false;
    var s = wake.sentinel;
    wake.sentinel = null;
    updateWakeUI();
    if (s) { try { s.release(); } catch (e) { /* ignore */ } }
    showToast(t('toast.wake.off'));
  }

  function toggleWake() {
    if (wake.sentinel || wake.want) releaseWake();
    else acquireWake(false);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && wake.want && !wake.sentinel && wake.supported) acquireWake(true);
  });

  /* ----------------------------- full screen ------------------------------ */

  function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        if (document.exitFullscreen) document.exitFullscreen().catch(function () {});
      } else if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(function () { showToast(t('toast.fullscreen.fail')); });
      } else {
        showToast(t('toast.fullscreen.fail'));
      }
    } catch (e) { showToast(t('toast.fullscreen.fail')); }
  }

  function updateFullscreenUI() {
    var on = !!document.fullscreenElement;
    var label = $('#fullscreen-btn .h-label');
    if (label) label.textContent = t(on ? 'header.fullscreenExit' : 'header.fullscreen');
    $('#fullscreen-btn').setAttribute('aria-label', t(on ? 'header.fullscreenExit' : 'header.fullscreen'));
    $('#clock-fullscreen').setAttribute('aria-label', t(on ? 'header.fullscreenExit' : 'clock.fullscreen'));
  }

  /* -------------------------- mode tab navigation ------------------------- */

  var currentMode = 'timer';

  function setMode(mode, opts) {
    if (MODES.indexOf(mode) === -1) mode = 'timer';
    currentMode = mode;
    document.body.dataset.mode = mode;
    $$('.tab').forEach(function (tab) {
      var on = tab.dataset.mode === mode;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
    });
    $$('.panel').forEach(function (p) { p.hidden = p.id !== ('panel-' + mode); });
    if (!(opts && opts.noHash)) {
      try { history.replaceState(null, '', '#' + mode); } catch (e) { /* ignore */ }
    }
    if (mode === 'clock') renderClock(true);
    if (mode === 'timer') renderTimer();
    if (!(opts && opts.noScroll)) {
      try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
    }
  }

  /* ============================ SLEEP / NOISE ============================= */

  var mix = Object.assign({}, DEFAULT_VOLUMES,
    (function () { var s = store.get('mix', null); return (s && typeof s === 'object') ? s : {}; })());
  SOUND_IDS.forEach(function (id) { mix[id] = clampVol(mix[id]); });

  var lastVol = Object.assign({}, DEFAULT_VOLUMES, store.get('lastVol', {}) || {});
  SOUND_IDS.forEach(function (id) { lastVol[id] = clampVol(lastVol[id]) || (DEFAULT_VOLUMES[id] || 45); });

  var fadeMinutes = Number(store.get('fade', 30));
  if ([0, 15, 30, 60].indexOf(fadeMinutes) === -1) fadeMinutes = 30;

  function buildMixer() {
    var grid = $('#mixer-grid');
    grid.innerHTML = '';
    SOUND_IDS.forEach(function (id) {
      var card = document.createElement('div');
      card.className = 'sound-card';
      card.dataset.sound = id;
      card.style.setProperty('--sc', SOUND_COLORS[id]);
      card.innerHTML =
        '<div class="sound-top">' +
          '<button class="sound-toggle" type="button" data-sound="' + id + '" aria-pressed="false">' +
            '<span class="sound-dot" aria-hidden="true"></span>' +
            '<span class="sound-name" data-i18n="sound.' + id + '.name"></span>' +
          '</button>' +
          '<output class="sound-val" for="vol-' + id + '">0%</output>' +
        '</div>' +
        '<p class="sound-desc" data-i18n="sound.' + id + '.desc"></p>' +
        '<input class="sound-range" id="vol-' + id + '" type="range" min="0" max="100" step="1" value="0" data-sound="' + id + '" data-i18n-attr="aria-label:sound.' + id + '.name">';
      grid.appendChild(card);
    });

    $$('.sound-range', grid).forEach(function (inp) {
      inp.addEventListener('input', function () {
        setMixVolume(inp.dataset.sound, Number(inp.value), true);
      });
    });
    $$('.sound-toggle', grid).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.sound;
        if (mix[id] > 0) {
          lastVol[id] = mix[id];
          setMixVolume(id, 0, true);
        } else {
          setMixVolume(id, lastVol[id] || 45, true);
          if (!noise.playing) startNoise();
        }
      });
    });
  }

  function setMixVolume(id, v, persist) {
    v = clampVol(v);
    if (mix[id] > 0 && v === 0) lastVol[id] = mix[id];
    mix[id] = v;
    if (persist) { store.set('mix', mix); store.set('lastVol', lastVol); }
    noise.setVolume(id, v);
    syncMixerUI();
  }

  function syncMixerUI() {
    SOUND_IDS.forEach(function (id) {
      var card = $('.sound-card[data-sound="' + id + '"]');
      if (!card) return;
      var range = $('.sound-range', card), val = $('.sound-val', card), btn = $('.sound-toggle', card);
      if (range && Number(range.value) !== mix[id]) range.value = String(mix[id]);
      if (val) val.textContent = mix[id] + '%';
      if (btn) btn.setAttribute('aria-pressed', mix[id] > 0 ? 'true' : 'false');
      card.classList.toggle('is-on', mix[id] > 0);
    });
  }

  function syncFadeChips() {
    $$('.fade-chip').forEach(function (b) {
      b.setAttribute('aria-pressed', Number(b.dataset.fade) === fadeMinutes ? 'true' : 'false');
    });
  }

  function anyMixOn() {
    return SOUND_IDS.some(function (id) { return mix[id] > 0; });
  }

  function ensureAnyMix() {
    if (!anyMixOn()) setMixVolume('pink', lastVol.pink || 45, true);
  }

  function startNoise() {
    if (!noise) { showToast(t('toast.audio.fail')); return false; }
    ensureAnyMix();
    var ok = noise.play();
    if (!ok) { showToast(t('toast.audio.fail')); return false; }
    return true;
  }

  function onNoiseState(st) {
    document.body.dataset.noise = st.playing ? 'on' : 'off';
    var toggle = $('#noise-toggle');
    if (toggle) toggle.setAttribute('aria-pressed', st.playing ? 'true' : 'false');
    var pill = $('#np-pill');
    if (pill) pill.hidden = !st.playing;

    var stateEl = $('#noise-state');
    if (stateEl) {
      var stateKey = 'sleep.state.off';
      if (st.playing) stateKey = st.fading ? 'sleep.state.fading' : 'sleep.state.on';
      stateEl.textContent = t(stateKey);
    }
    var remEl = $('#fade-remaining');
    if (remEl) {
      if (st.playing) {
        if (st.fadeMinutes > 0 && st.remainingMs > 0) {
          var totalSec = Math.max(0, Math.ceil(st.remainingMs / 1000));
          remEl.textContent = t('sleep.fade.remaining', { m: Math.floor(totalSec / 60), s: totalSec % 60 });
        } else {
          remEl.textContent = t('sleep.fade.continuous');
        }
      } else {
        remEl.textContent = t('sleep.fade.off');
      }
    }
    var clockBtn = $('#clock-noise');
    if (clockBtn) {
      clockBtn.setAttribute('aria-pressed', st.playing ? 'true' : 'false');
      var clockLabel = $('#clock-noise-label');
      if (clockLabel) clockLabel.textContent = t(st.playing ? 'clock.noise.off' : 'clock.noise.on');
    }
  }

  /* ============================= VISUAL TIMER ============================= */

  var DIAL = { cx: 160, cy: 160, r: 132 };
  var DIAL_GRADS = [
    { min: 0.60, a: '#FF9FB8', b: '#FFB58F' },   // rose → peach
    { min: 0.30, a: '#FFC27A', b: '#FFE28A' },   // peach → butter
    { min: 0.12, a: '#8FE3C8', b: '#8FD6F5' },   // mint → sky
    { min: 0.00, a: '#B9A7FF', b: '#9FD9FF' }    // lilac → sky
  ];

  var timer = {
    total: 300, remaining: 300, kind: 'kid', preset: 'kid-5',
    running: false, done: false, endAt: 0,
    timeoutId: null, rafId: null
  };
  var flashTimer = null;

  function fmtClock(sec) {
    var s = Math.max(0, Math.ceil(sec - 0.000001));
    return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60);
  }

  function describeArc(fraction) {
    var cx = DIAL.cx, cy = DIAL.cy, r = DIAL.r;
    if (fraction >= 0.9995) {
      return 'M ' + cx + ' ' + (cy - r) + ' A ' + r + ' ' + r + ' 0 1 1 ' + cx + ' ' + (cy + r) +
        ' A ' + r + ' ' + r + ' 0 1 1 ' + cx + ' ' + (cy - r) + ' Z';
    }
    if (fraction <= 0.0005) return '';
    var ang = fraction * Math.PI * 2;
    var ex = cx + r * Math.sin(ang);
    var ey = cy - r * Math.cos(ang);
    var large = fraction > 0.5 ? 1 : 0;
    return 'M ' + cx + ' ' + cy + ' L ' + cx + ' ' + (cy - r) +
      ' A ' + r + ' ' + r + ' 0 ' + large + ' 1 ' + ex.toFixed(2) + ' ' + ey.toFixed(2) + ' Z';
  }

  function renderTimer() {
    var arc = $('#dial-remaining');
    if (!arc) return;
    var f = timer.total > 0 ? Math.max(0, Math.min(1, timer.remaining / timer.total)) : 0;
    if (f <= 0.0005) {
      arc.setAttribute('d', '');
      arc.style.opacity = '0';
    } else {
      arc.style.opacity = '1';
      arc.setAttribute('d', describeArc(f));
    }
    var grad = DIAL_GRADS[DIAL_GRADS.length - 1];
    for (var i = 0; i < DIAL_GRADS.length; i++) {
      if (f >= DIAL_GRADS[i].min) { grad = DIAL_GRADS[i]; break; }
    }
    $('#dialStopA').setAttribute('stop-color', grad.a);
    $('#dialStopB').setAttribute('stop-color', grad.b);

    $('#timer-display').textContent = fmtClock(timer.remaining);
    var statusKey = 'timer.status.ready';
    if (timer.running) statusKey = 'timer.status.running';
    else if (timer.done || timer.remaining <= 0.0005) statusKey = 'timer.status.done';
    else if (timer.remaining < timer.total - 0.0005) statusKey = 'timer.status.paused';
    $('#timer-status').textContent = t(statusKey);

    $('#timer-sub').textContent = t('timer.subLabel', { n: Math.round(timer.total / 60) }) + ' · ' + t('timer.kind.' + timer.kind);

    var startBtn = $('#timer-start');
    if (startBtn) {
      startBtn.textContent = timer.running ? t('timer.pause')
        : ((timer.remaining > 0.0005 && timer.remaining < timer.total - 0.0005) ? t('timer.resume') : t('timer.start'));
    }
    $$('.preset-chip').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.preset === timer.preset ? 'true' : 'false');
    });
  }

  function persistTimer() {
    store.set('timer', {
      total: timer.total, kind: timer.kind, preset: timer.preset,
      tag: selectedTag, sound: soundOn, flash: flashOn
    });
  }

  function stopTimerLoop() {
    if (timer.timeoutId) { clearTimeout(timer.timeoutId); timer.timeoutId = null; }
    if (timer.rafId) { cancelAnimationFrame(timer.rafId); timer.rafId = null; }
  }

  function selectPreset(btn) {
    stopTimerLoop();
    timer.total = Number(btn.dataset.seconds) || 300;
    timer.remaining = timer.total;
    timer.kind = btn.dataset.kind === 'focus' ? 'focus' : 'kid';
    timer.preset = btn.dataset.preset || 'custom';
    timer.running = false;
    timer.done = false;
    if (customInput) customInput.classList.remove('is-invalid');
    persistTimer();
    renderTimer();
  }

  function startTimer() {
    if (timer.running) { pauseTimer(); return; }
    if (timer.remaining <= 0.0005) timer.remaining = timer.total;
    timer.done = false;
    timer.running = true;
    timer.endAt = Date.now() + timer.remaining * 1000;
    if (chime) chime.prepare();
    timer.timeoutId = setTimeout(finishTimer, timer.remaining * 1000 + 40);
    tickTimer();
    renderTimer();
  }

  function tickTimer() {
    if (!timer.running) return;
    timer.remaining = Math.max(0, (timer.endAt - Date.now()) / 1000);
    if (timer.remaining <= 0.0005) { finishTimer(); return; }
    renderTimer();
    timer.rafId = requestAnimationFrame(tickTimer);
  }

  function pauseTimer() {
    if (!timer.running) return;
    timer.remaining = Math.max(0, (timer.endAt - Date.now()) / 1000);
    timer.running = false;
    stopTimerLoop();
    renderTimer();
  }

  function resetTimer() {
    stopTimerLoop();
    timer.running = false;
    timer.done = false;
    timer.remaining = timer.total;
    renderTimer();
  }

  function addMinute() {
    timer.total += 60;
    if (timer.running) {
      timer.endAt += 60000;
      timer.remaining = Math.max(0, (timer.endAt - Date.now()) / 1000);
      if (timer.timeoutId) clearTimeout(timer.timeoutId);
      timer.timeoutId = setTimeout(finishTimer, timer.remaining * 1000 + 40);
    } else {
      timer.remaining += 60;
      if (timer.done) { timer.done = false; }
    }
    renderTimer();
  }

  function triggerFlash() {
    document.body.classList.remove('is-flashing');
    void document.body.offsetWidth;
    document.body.classList.add('is-flashing');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { document.body.classList.remove('is-flashing'); }, 4800);
  }

  function liveMessage(msg) {
    var el = $('#timer-live');
    if (el) el.textContent = msg;
  }

  function finishTimer() {
    if (!timer.running) return;
    timer.running = false;
    timer.done = true;
    timer.remaining = 0;
    stopTimerLoop();
    renderTimer();
    if (soundOn && chime) chime.play();
    if (flashOn) triggerFlash();
    var minutes = Math.max(1, Math.round(timer.total / 60));
    if (timer.kind === 'focus') {
      addFocusLog(minutes, selectedTag);
      liveMessage(t('timer.doneMessage', { n: minutes }));
    } else {
      liveMessage(t('timer.doneMessageKid'));
    }
  }

  /* ------------------------------ focus log ------------------------------- */

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function readLog() {
    var all = store.get('log', {});
    return (all && typeof all === 'object') ? all : {};
  }

  function addFocusLog(minutes, tag) {
    var all = readLog();
    var key = todayKey();
    var day = all[key] || { minutes: 0, sessions: 0, tags: {} };
    day.minutes = (Number(day.minutes) || 0) + minutes;
    day.sessions = (Number(day.sessions) || 0) + 1;
    day.tags = day.tags || {};
    day.tags[tag] = (Number(day.tags[tag]) || 0) + minutes;
    all[key] = day;
    var keys = Object.keys(all).sort();
    while (keys.length > 60) { delete all[keys.shift()]; }
    store.set('log', all);
    renderLog();
  }

  function renderLog() {
    var all = readLog();
    var day = all[todayKey()] || { minutes: 0, sessions: 0, tags: {} };
    var minutes = Number(day.minutes) || 0;
    var sessions = Number(day.sessions) || 0;
    $('#log-minutes').textContent = String(minutes);
    $('#log-sessions').textContent = String(sessions);
    var tagsEl = $('#log-tags');
    tagsEl.innerHTML = '';
    Object.keys(day.tags || {}).forEach(function (tag) {
      var m = Number(day.tags[tag]) || 0;
      if (m <= 0) return;
      var span = document.createElement('span');
      span.className = 'log-tag';
      span.dataset.tag = tag;
      span.textContent = t('log.tagItem', { tag: t('timer.tag.' + tag), m: m });
      tagsEl.appendChild(span);
    });
    $('#log-empty').hidden = sessions > 0;
    try {
      $('#log-date').textContent = new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', {
        month: 'long', day: 'numeric', weekday: 'short'
      }).format(new Date());
    } catch (e) { $('#log-date').textContent = todayKey(); }
    var clearBtn = $('#log-clear');
    clearBtn.disabled = sessions === 0;
    clearBtn.style.opacity = sessions === 0 ? '0.45' : '1';
  }

  /* ============================== FLIP CLOCK ============================== */

  var FLIP = { slots: {}, built: false };
  var reduceMotion = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? function () { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } : function () { return false; };

  function buildFlipClock() {
    var root = $('#flip-clock');
    root.innerHTML = '';
    function card(slot) {
      var c = document.createElement('div');
      c.className = 'flip-card';
      c.dataset.slot = slot;
      c.dataset.value = '';
      c.innerHTML =
        '<div class="fc-half fc-top"><span>0</span></div>' +
        '<div class="fc-half fc-bottom"><span>0</span></div>' +
        '<div class="fc-flap fc-flap-top" aria-hidden="true"><span>0</span></div>' +
        '<div class="fc-flap fc-flap-bottom" aria-hidden="true"><span>0</span></div>';
      return c;
    }
    var hours = document.createElement('div');
    hours.className = 'flip-group'; hours.dataset.unit = 'hours';
    hours.appendChild(card('h1')); hours.appendChild(card('h2'));
    var colon = document.createElement('div');
    colon.className = 'flip-colon'; colon.setAttribute('aria-hidden', 'true');
    colon.innerHTML = '<i></i><i></i>';
    var minutes = document.createElement('div');
    minutes.className = 'flip-group'; minutes.dataset.unit = 'minutes';
    minutes.appendChild(card('m1')); minutes.appendChild(card('m2'));
    root.appendChild(hours); root.appendChild(colon); root.appendChild(minutes);
    $$('.flip-card', root).forEach(function (c) { FLIP.slots[c.dataset.slot] = c; });
    FLIP.built = true;
  }

  function setFlipDigit(card, val, instant) {
    if (!card) return;
    var cur = card.dataset.value;
    if (cur === val) return;
    card.dataset.value = val;
    var top = $('.fc-top span', card), bottom = $('.fc-bottom span', card);
    var fTop = $('.fc-flap-top span', card), fBottom = $('.fc-flap-bottom span', card);
    if (cur === '' || instant || reduceMotion()) {
      top.textContent = val; bottom.textContent = val;
      fTop.textContent = val; fBottom.textContent = val;
      card.classList.remove('flipping');
      return;
    }
    top.textContent = val;      // revealed as the top flap falls
    bottom.textContent = cur;   // stays until the lower flap lands
    fTop.textContent = cur;
    fBottom.textContent = val;
    card.classList.remove('flipping');
    void card.offsetWidth;
    card.classList.add('flipping');
    clearTimeout(card._flipTimer);
    card._flipTimer = setTimeout(function () {
      card.classList.remove('flipping');
      bottom.textContent = val;
      fTop.textContent = val;
    }, 560);
  }

  function renderClock(instant) {
    if (!FLIP.built) buildFlipClock();
    var now = new Date();
    var hh = pad2(now.getHours()), mm = pad2(now.getMinutes());
    setFlipDigit(FLIP.slots.h1, hh.charAt(0), instant);
    setFlipDigit(FLIP.slots.h2, hh.charAt(1), instant);
    setFlipDigit(FLIP.slots.m1, mm.charAt(0), instant);
    setFlipDigit(FLIP.slots.m2, mm.charAt(1), instant);
    var secEl = $('#clock-seconds');
    if (secEl) secEl.textContent = pad2(now.getSeconds());
    var dateEl = $('#clock-date');
    if (dateEl) {
      try {
        dateEl.textContent = new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', {
          year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
        }).format(now);
      } catch (e) { dateEl.textContent = now.toDateString(); }
    }
  }

  /* ------------------------- optional footer slots ------------------------ */

  function buildFooterCards() {
    var slot = $('#monetization-slot');
    if (!slot) return;
    var cards = [];
    [CFG.monetization, CFG.guideSlot].forEach(function (item) {
      if (!item || !item.enabled || !item.url) return;
      cards.push(item);
    });
    if (!cards.length) { slot.hidden = true; slot.innerHTML = ''; return; }
    slot.innerHTML = '';
    cards.forEach(function (item) {
      var card = document.createElement('div');
      card.className = 'mono-card';
      var tag = document.createElement('span'); tag.className = 'mono-tag'; tag.textContent = item.tag || '';
      var title = document.createElement('h3'); title.textContent = item.title || '';
      var desc = document.createElement('p'); desc.textContent = item.description || '';
      var link = document.createElement('a');
      link.href = item.url; link.target = '_blank'; link.rel = item.rel || 'noopener sponsored';
      link.textContent = item.ctaLabel || item.title || '';
      card.appendChild(tag); card.appendChild(title); card.appendChild(desc); card.appendChild(link);
      if (item.disclosure) {
        var note = document.createElement('span'); note.className = 'mono-note'; note.textContent = item.disclosure;
        card.appendChild(note);
      }
      slot.appendChild(card);
    });
    slot.hidden = false;
  }

  /* ----------------------------- settings state --------------------------- */

  var selectedTag = store.get('tag', (store.get('timer', {}) || {}).tag || 'study');
  if (TAGS.indexOf(selectedTag) === -1) selectedTag = 'study';
  var soundOn = (store.get('optSound', true) !== false);
  var flashOn = (store.get('optFlash', true) !== false);
  var customInput = null;

  /* --------------------------------- init --------------------------------- */

  function init() {
    customInput = $('#custom-min');

    buildMixer();
    applyI18n();

    var saved = store.get('timer', null);
    if (saved && typeof saved === 'object' && Number(saved.total) > 0) {
      timer.total = Math.round(Number(saved.total));
      timer.remaining = timer.total;
      timer.kind = saved.kind === 'focus' ? 'focus' : 'kid';
      timer.preset = saved.preset || 'custom';
    }
    if (saved && typeof saved === 'object') {
      if (typeof saved.tag === 'string' && TAGS.indexOf(saved.tag) !== -1) selectedTag = saved.tag;
      if (typeof saved.sound === 'boolean') soundOn = saved.sound;
      if (typeof saved.flash === 'boolean') flashOn = saved.flash;
    }
    $('#opt-sound').checked = soundOn;
    $('#opt-flash').checked = flashOn;

    noise.onState = onNoiseState;
    noise.setVolumes(mix);
    noise.setFadeMinutes(fadeMinutes);

    /* tabs */
    $$('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () { setMode(tab.dataset.mode); });
      tab.addEventListener('keydown', function (ev) {
        var idx = MODES.indexOf(tab.dataset.mode);
        var next = null;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = MODES[(idx + 1) % MODES.length];
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = MODES[(idx + MODES.length - 1) % MODES.length];
        if (next) {
          ev.preventDefault();
          setMode(next);
          var btn = $('#tab-' + next);
          if (btn) btn.focus();
        }
      });
    });

    /* header buttons */
    $$('.js-wake').forEach(function (btn) { btn.addEventListener('click', toggleWake); });
    $('#fullscreen-btn').addEventListener('click', toggleFullscreen);
    $('#clock-fullscreen').addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', updateFullscreenUI);
    $('#lang-btn').addEventListener('click', function () {
      lang = (lang === 'ko') ? 'en' : 'ko';
      store.set('lang', lang);
      applyI18n();
    });
    $('#np-pill').addEventListener('click', function () { noise.stop(); });

    /* sleep controls */
    $('#noise-toggle').addEventListener('click', function () {
      if (noise.playing) noise.stop();
      else startNoise();
    });
    $$('.fade-chip').forEach(function (b) {
      b.addEventListener('click', function () {
        fadeMinutes = Number(b.dataset.fade);
        store.set('fade', fadeMinutes);
        noise.setFadeMinutes(fadeMinutes);
        syncFadeChips();
      });
    });
    $$('.mix-chip').forEach(function (b) {
      b.addEventListener('click', function () {
        var m = MIXES[b.dataset.mix];
        if (!m) return;
        SOUND_IDS.forEach(function (id) {
          mix[id] = m[id] || 0;
          noise.setVolume(id, mix[id]);
        });
        store.set('mix', mix);
        syncMixerUI();
        if (!noise.playing) startNoise();
        showToast(t('toast.mix', { name: t('sleep.mix.' + b.dataset.mix) }));
      });
    });

    /* timer controls */
    $$('.preset-chip').forEach(function (b) { b.addEventListener('click', function () { selectPreset(b); }); });
    $('#timer-start').addEventListener('click', startTimer);
    $('#timer-reset').addEventListener('click', resetTimer);
    $('#timer-plus').addEventListener('click', addMinute);
    $('#custom-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var n = Number(customInput.value);
      if (!isFinite(n) || n < 1 || n > 180) {
        customInput.classList.add('is-invalid');
        customInput.setAttribute('aria-invalid', 'true');
        showToast(t('timer.custom.invalid'));
        customInput.focus();
        return;
      }
      customInput.classList.remove('is-invalid');
      customInput.removeAttribute('aria-invalid');
      stopTimerLoop();
      timer.total = Math.round(n * 60);
      timer.remaining = timer.total;
      timer.kind = 'focus';
      timer.preset = 'custom';
      timer.running = false;
      timer.done = false;
      persistTimer();
      renderTimer();
    });
    customInput.addEventListener('input', function () {
      customInput.classList.remove('is-invalid');
      customInput.removeAttribute('aria-invalid');
    });

    $$('.tag-chip').forEach(function (b) {
      b.addEventListener('click', function () {
        selectedTag = b.dataset.tag;
        $$('.tag-chip').forEach(function (x) {
          x.setAttribute('aria-pressed', x.dataset.tag === selectedTag ? 'true' : 'false');
        });
        persistTimer();
      });
    });
    $$('.tag-chip').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.tag === selectedTag ? 'true' : 'false');
    });

    $('#opt-sound').addEventListener('change', function (ev) { soundOn = ev.target.checked; persistTimer(); });
    $('#opt-flash').addEventListener('change', function (ev) { flashOn = ev.target.checked; persistTimer(); });

    $('#log-clear').addEventListener('click', function () {
      var all = readLog();
      delete all[todayKey()];
      store.set('log', all);
      renderLog();
      showToast(t('log.cleared'));
    });

    /* clock mini white-noise button */
    $('#clock-noise').addEventListener('click', function () {
      if (noise.playing) noise.stop();
      else startNoise();
    });

    /* initial mode from the hash */
    var hash = (location.hash || '').replace('#', '');
    setMode(MODES.indexOf(hash) !== -1 ? hash : 'timer', { noHash: true, noScroll: true });

    buildFooterCards();
    onNoiseState(noise.getState());
    syncMixerUI();
    syncFadeChips();
    renderTimer();
    renderLog();
    updateWakeUI();
    updateFullscreenUI();
    renderClock(true);

    /* clock heartbeat: 250 ms is light and keeps the minute flip snappy */
    setInterval(function () {
      if (currentMode === 'clock') renderClock(false);
    }, 250);

    /* PWA service worker on the deployed HTTPS site only */
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      try { navigator.serviceWorker.register('./sw.js').catch(function () {}); } catch (e) { /* ignore */ }
    }
  }

  /* read-only state helper for diagnostics / automated checks */
  window.HarusumDebug = {
    mode: function () { return currentMode; },
    timerState: function () {
      return { total: timer.total, remaining: timer.remaining, running: timer.running, done: timer.done, kind: timer.kind, preset: timer.preset };
    },
    noiseState: function () { return noise.getState(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
