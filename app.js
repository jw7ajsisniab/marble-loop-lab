/* Marble Loop Lab - page controller and canvas drawing. */
(function () {
  'use strict';

  const SIM = window.MarbleSim;
  if (!SIM) return;

  const { CFG, WORLD, FLOOR_Y, TRACK, LOOP } = SIM;
  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;
  const DEFAULTS = Object.freeze({ drop: 56, friction: 5, loss: 8, size: 26 });
  const SLOW_FACTOR = 0.36;
  const FONT_STACK = '"Trebuchet MS", "Avenir Next", "Segoe UI", system-ui, sans-serif';
  const SKETCH_FONT = '"Bradley Hand", "Chalkboard SE", "Segoe Print", "Comic Sans MS", cursive';
  const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const $ = (id) => document.getElementById(id);
  const els = {
    canvas: $('scene'),
    canvasWrap: $('canvasWrap'),
    runState: $('runState'),
    runStateText: $('runStateText'),
    sketchToggle: $('sketchToggle'),
    slowBtn: $('slowBtn'),
    runBtn: $('runBtn'),
    runLabel: $('runLabel'),
    resetBtn: $('resetBtn'),
    resetDefaults: $('resetDefaults'),
    resultCard: $('resultCard'),
    resultBadge: $('resultBadge'),
    resultTitle: $('resultTitle'),
    resultText: $('resultText'),
    flightValue: $('flightValue'),
    endsValue: $('endsValue'),
    dropRange: $('dropRange'),
    dropOut: $('dropOut'),
    frictionRange: $('frictionRange'),
    frictionOut: $('frictionOut'),
    lossRange: $('lossRange'),
    lossOut: $('lossOut'),
    sizeRange: $('sizeRange'),
    sizeOut: $('sizeOut')
  };
  const ctx = els.canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const sliders = {
    drop: { el: els.dropRange, out: els.dropOut, fmt: (v) => (v / 10).toFixed(1) + ' cm' },
    friction: { el: els.frictionRange, out: els.frictionOut, fmt: (v) => Number(v).toFixed(1) },
    loss: { el: els.lossRange, out: els.lossOut, fmt: (v) => Math.round(v) + '%' },
    size: { el: els.sizeRange, out: els.sizeOut, fmt: (v) => Math.round(v) + ' mm' }
  };

  let params = Object.assign({}, DEFAULTS);
  let pred = SIM.simulate(params);
  let geo = pred.geo;

  let phase = 'idle'; // idle | playing | done
  let playT = 0;
  let slowmo = false;
  let showSketch = true;
  let trail = [];
  let spin = 0;
  let burstAt = 0;
  let currentPhase = '';
  let displayBall = { x: pred.frames[0].x, y: pred.frames[0].y };
  let prevBall = { x: displayBall.x, y: displayBall.y };
  let lastNow = 0;
  let metrics = { cssW: 0, cssH: 0, dpr: 1, scale: 1, offX: 0, offY: 0 };
  let dotPattern = null;

  // ---------- UI helpers ----------
  function syncSlider(key) {
    const s = sliders[key];
    const min = Number(s.el.min), max = Number(s.el.max);
    const v = Number(s.el.value);
    s.out.textContent = s.fmt(v);
    s.el.style.setProperty('--fill', (((v - min) / (max - min)) * 100).toFixed(1) + '%');
  }

  function syncControls() {
    Object.keys(sliders).forEach((key) => {
      sliders[key].el.value = String(params[key]);
      syncSlider(key);
    });
  }

  function readControls() {
    Object.keys(sliders).forEach((key) => { params[key] = Number(sliders[key].el.value); });
  }

  function setRunLabel(text) {
    els.runLabel.textContent = text;
  }

  function setRunState(text, tone) {
    if (els.runStateText.textContent !== text) els.runStateText.textContent = text;
    if (els.runState.dataset.tone !== tone) els.runState.dataset.tone = tone;
  }

  function updateResult() {
    const v = pred.verdict;
    els.resultBadge.textContent = v.badge;
    els.resultBadge.className = 'badge ' + (v.tone === 'good' ? 'good' : 'miss');
    els.resultTitle.textContent = v.headline;
    els.resultText.textContent = v.text;

    let flightText;
    if (pred.firstFloor) flightText = pred.flightCm <= 0 ? 'under 1 cm' : 'about ' + pred.flightCm + ' cm';
    else if (pred.kind === 'track' || !pred.leftLip) flightText = '0 cm';
    else flightText = 'None';
    els.flightValue.textContent = flightText;
    els.endsValue.textContent = v.ends;

    els.canvas.setAttribute('aria-label',
      'Marble run apparatus. Prediction: ' + v.headline + ' ' + v.text +
      (pred.firstFloor ? ' Flight distance is about ' + Math.max(1, pred.flightCm) + ' centimeters.' : ''));
  }

  function phaseState(p, time) {
    if (p === 'drop') return { text: 'Dropping from the funnel', tone: 'moving' };
    if (p === 'track') return { text: 'Rolling down the track', tone: 'moving' };
    if (p === 'loop') {
      return { text: pred.loopRunMaxDeg >= 100 ? 'Looping in the green guide' : 'At the green guide', tone: 'moving' };
    }
    if (p === 'floor') return { text: 'Landed on the floor', tone: 'moving' };
    if (pred.looped && pred.loopExitedTime !== null && time >= pred.loopExitedTime) {
      return { text: 'Dropping through the gap', tone: 'moving' };
    }
    return { text: 'Flying off the open lip', tone: 'moving' };
  }

  function doneState() {
    switch (pred.kind) {
      case 'loop': return { text: 'Loops and lands in the gap!', tone: 'good' };
      case 'loop-left':
      case 'loop-right': return { text: 'Looped, but missed the gap', tone: 'miss' };
      case 'noloop': return { text: 'Drops out, but no full loop', tone: 'miss' };
      case 'short':
      case 'long': return { text: 'Missed the gap', tone: 'miss' };
      case 'stuck': return { text: 'Stuck inside the green loop', tone: 'miss' };
      case 'track': return { text: 'Stopped on the white track', tone: 'miss' };
      default: return { text: 'Flew out of the frame', tone: 'miss' };
    }
  }

  // ---------- state changes ----------
  function resetClock() {
    phase = 'idle';
    playT = 0;
    trail = [];
    spin = 0;
    burstAt = 0;
    currentPhase = '';
    displayBall = { x: pred.frames[0].x, y: pred.frames[0].y };
    prevBall = { x: displayBall.x, y: displayBall.y };
  }

  function recompute() {
    pred = SIM.simulate(params);
    geo = pred.geo;
    resetClock();
    updateResult();
    setRunState('Ready to run', 'ready');
    setRunLabel('Run');
  }

  function addTrailPoint(x, y, force) {
    if (force || trail.length === 0) {
      trail.push({ x: x, y: y });
      return;
    }
    const last = trail[trail.length - 1];
    const gap = Math.max(4.1, geo.r * 0.38);
    if (Math.hypot(x - last.x, y - last.y) >= gap) trail.push({ x: x, y: y });
  }

  function runMarble() {
    resetClock();
    phase = 'playing';
    setRunLabel('Run again');
    addTrailPoint(displayBall.x, displayBall.y, true);
    const st = phaseState('drop', 0);
    setRunState(st.text, st.tone);
    currentPhase = 'drop';
  }

  function resetRun() {
    resetClock();
    updateResult();
    setRunState('Ready to run', 'ready');
    setRunLabel('Run');
  }

  function finishRun() {
    phase = 'done';
    playT = pred.duration;
    const last = pred.frames[pred.frames.length - 1];
    displayBall = { x: last.x, y: last.y };
    prevBall = { x: last.x, y: last.y };
    burstAt = performance.now();
    const st = doneState();
    setRunState(st.text, st.tone);
    setRunLabel('Run again');
    currentPhase = '';
  }

  // ---------- input wiring ----------
  Object.keys(sliders).forEach((key) => {
    sliders[key].el.addEventListener('input', () => {
      readControls();
      syncSlider(key);
      recompute();
    });
  });

  els.resetDefaults.addEventListener('click', () => {
    params = Object.assign({}, DEFAULTS);
    syncControls();
    recompute();
  });

  els.sketchToggle.addEventListener('click', () => {
    showSketch = !showSketch;
    els.sketchToggle.setAttribute('aria-pressed', showSketch ? 'true' : 'false');
  });

  els.slowBtn.addEventListener('click', () => {
    slowmo = !slowmo;
    els.slowBtn.setAttribute('aria-pressed', slowmo ? 'true' : 'false');
  });

  els.runBtn.addEventListener('click', runMarble);
  els.resetBtn.addEventListener('click', resetRun);

  window.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' && event.key !== ' ') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A') return;
    event.preventDefault();
    runMarble();
  });

  // ---------- small drawing helpers ----------
  function rr(c, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    c.beginPath();
    c.moveTo(x + rad, y);
    c.arcTo(x + w, y, x + w, y + h, rad);
    c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad);
    c.arcTo(x, y, x + w, y, rad);
    c.closePath();
  }

  function pathTrack(c) {
    const pts = TRACK.points;
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
  }

  function pathLoop(c) {
    const a0 = LOOP.gapEndDeg * DEG;
    const a1 = (LOOP.gapStartDeg + 360) * DEG;
    c.beginPath();
    c.arc(LOOP.x, LOOP.y, LOOP.Rm, a0, a1, false);
  }

  function trackFrameAt(distance) {
    const cum = TRACK.cum, pts = TRACK.points;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= distance) lo = mid; else hi = mid;
    }
    const seg = Math.max(1e-6, cum[hi] - cum[lo]);
    const t = Math.max(0, Math.min(1, (distance - cum[lo]) / seg));
    const a = pts[lo], b = pts[hi];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      x: a.x + dx * t,
      y: a.y + dy * t,
      tx: dx / len,
      ty: dy / len,
      nx: dy / len,   // points to the upper (riding) side of the track
      ny: -dx / len
    };
  }

  function sampleAt(frames, time) {
    let lo = 0, hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= time) lo = mid; else hi = mid;
    }
    const a = frames[lo], b = frames[hi];
    const span = b.t - a.t;
    const u = span > 1e-9 ? Math.max(0, Math.min(1, (time - a.t) / span)) : 0;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, phase: a.phase };
  }

  // ---------- canvas sizing ----------
  function resizeCanvas() {
    const wrap = els.canvasWrap;
    const cssW = Math.max(1, wrap.clientWidth);
    const cssH = Math.max(1, wrap.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
    if (els.canvas.width !== bw || els.canvas.height !== bh) {
      els.canvas.width = bw;
      els.canvas.height = bh;
    }
    const scale = Math.min(cssW / WORLD.w, cssH / WORLD.h);
    metrics = {
      cssW: cssW, cssH: cssH, dpr: dpr, scale: scale,
      offX: (cssW - WORLD.w * scale) / 2,
      offY: (cssH - WORLD.h * scale) / 2
    };
  }

  if (window.ResizeObserver) {
    const ro = new ResizeObserver(resizeCanvas);
    ro.observe(els.canvasWrap);
  }
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('orientationchange', () => setTimeout(resizeCanvas, 120));

  // ---------- scene drawing ----------
  function getDotPattern(c) {
    if (!dotPattern) {
      const tile = document.createElement('canvas');
      tile.width = 44; tile.height = 44;
      const p = tile.getContext('2d');
      p.fillStyle = 'rgba(96, 118, 128, 0.23)';
      p.beginPath(); p.arc(22, 22, 1.55, 0, TAU); p.fill();
      dotPattern = tile;
    }
    return c.createPattern(dotPattern, 'repeat');
  }

  function drawBackdrop(c) {
    const g = c.createLinearGradient(0, 0, 0, WORLD.h);
    g.addColorStop(0, '#fbfdff');
    g.addColorStop(0.6, '#f8faf6');
    g.addColorStop(1, '#f2f6ef');
    c.fillStyle = g;
    c.fillRect(0, 0, WORLD.w, WORLD.h);

    const glow = c.createRadialGradient(610, 380, 30, 610, 380, 470);
    glow.addColorStop(0, 'rgba(255,255,255,0.92)');
    glow.addColorStop(0.55, 'rgba(255,255,255,0.32)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, WORLD.w, WORLD.h);

    c.save();
    const blob = (cx, cy, r, color) => {
      const bg = c.createRadialGradient(cx, cy, 0, cx, cy, r);
      bg.addColorStop(0, color);
      bg.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
      c.fillStyle = bg;
      c.beginPath(); c.arc(cx, cy, r, 0, TAU); c.fill();
    };
    blob(928, 62, 210, 'rgba(205, 235, 95, 0.24)');
    blob(28, 604, 230, 'rgba(47, 120, 224, 0.09)');
    blob(520, 796, 230, 'rgba(255, 122, 77, 0.075)');
    c.restore();

    const pattern = getDotPattern(c);
    if (pattern) {
      c.fillStyle = pattern;
      c.fillRect(0, 0, WORLD.w, WORLD.h - 8);
    }
  }

  function drawFloor(c) {
    c.save();
    c.shadowColor = 'rgba(47, 66, 55, 0.10)';
    c.shadowBlur = 20;
    c.shadowOffsetY = 8;
    rr(c, 20, FLOOR_Y, 960, 62, 18);
    c.fillStyle = '#e7eee2';
    c.fill();
    c.restore();

    c.save();
    c.lineCap = 'round';
    c.strokeStyle = '#b9c9b6';
    c.lineWidth = 2.2;
    c.beginPath(); c.moveTo(35, FLOOR_Y + 1);
    c.lineTo(965, FLOOR_Y + 1);
    c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.8)';
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(44, FLOOR_Y + 8);
    c.lineTo(956, FLOOR_Y + 8);
    c.stroke();
    // small mat end marks
    c.fillStyle = 'rgba(121, 145, 122, 0.36)';
    [44, 956].forEach((x) => { c.beginPath(); c.arc(x, FLOOR_Y + 36, 2.6, 0, TAU); c.fill(); });
    c.restore();
  }

  function drawFrame(c) {
    const f = geo.funnel;
    const top = f.top, fx = f.x;
    const postL = fx - 116, postR = fx + 116;
    const yTop = top + 20;
    const bottom = FLOOR_Y;

    c.save();
    // contact shadows at the floor
    c.fillStyle = 'rgba(45, 66, 54, 0.09)';
    c.beginPath(); c.ellipse(postL, bottom + 1, 25, 6, 0, 0, TAU); c.fill();
    c.beginPath(); c.ellipse(postR, bottom + 1, 25, 6, 0, 0, TAU); c.fill();

    // crossbar, posts, and arms in white-grey so the bright track stays in front
    const stroke = '#c6d2db';
    c.lineJoin = 'round';
    rr(c, postL - 8, yTop - 7, postR - postL + 16, 14, 7);
    c.fillStyle = '#e2eaf0'; c.fill(); c.lineWidth = 1.8; c.strokeStyle = stroke; c.stroke();

    [postL, postR].forEach((x) => {
      rr(c, x - 8, yTop, 16, bottom - yTop, 8);
      c.fillStyle = '#e4ecf1'; c.fill(); c.lineWidth = 1.8; c.strokeStyle = stroke; c.stroke();
      c.strokeStyle = 'rgba(255,255,255,0.9)';
      c.lineWidth = 2.4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(x - 3, yTop + 18); c.lineTo(x - 3, bottom - 20); c.stroke();
    });

    rr(c, fx - 118, top + 62, 60, 10, 5);
    c.fillStyle = '#dfe8ee'; c.fill(); c.lineWidth = 1.6; c.strokeStyle = stroke; c.stroke();
    rr(c, fx + 58, top + 62, 60, 10, 5);
    c.fillStyle = '#dfe8ee'; c.fill(); c.lineWidth = 1.6; c.strokeStyle = stroke; c.stroke();

    // clip A mount arm, behind its blue disc
    c.lineCap = 'round';
    c.strokeStyle = stroke; c.lineWidth = 11;
    c.beginPath(); c.moveTo(postL + 2, 240); c.lineTo(112, 240); c.stroke();
    c.strokeStyle = '#e2eaf0'; c.lineWidth = 7.5;
    c.beginPath(); c.moveTo(postL + 2, 240); c.lineTo(112, 240); c.stroke();

    // clip B stand, behind its blue disc
    const bx = 641, by = 611;
    c.fillStyle = 'rgba(45, 66, 54, 0.08)';
    c.beginPath(); c.ellipse(bx, bottom + 1, 20, 5, 0, 0, TAU); c.fill();
    rr(c, bx - 6.5, by + 8, 13, bottom - by - 8, 6.5);
    c.fillStyle = '#e4ecf1'; c.fill(); c.lineWidth = 1.8; c.strokeStyle = stroke; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 2.2; c.lineCap = 'round';
    c.beginPath(); c.moveTo(bx - 2.2, by + 22); c.lineTo(bx - 2.2, bottom - 12); c.stroke();
    c.restore();
  }

  function drawClip(c, cx, cy, radius) {
    c.save();
    c.beginPath(); c.arc(cx + 1.5, cy + 3, radius + 1, 0, TAU);
    c.fillStyle = 'rgba(28, 62, 118, 0.18)'; c.fill();

    const g = c.createLinearGradient(cx, cy - radius, cx, cy + radius);
    g.addColorStop(0, '#77adff');
    g.addColorStop(0.5, '#3f87ef');
    g.addColorStop(1, '#2463c9');
    c.beginPath(); c.arc(cx, cy, radius, 0, TAU);
    c.fillStyle = g; c.fill();
    c.lineWidth = 2.6; c.strokeStyle = '#1c53af'; c.stroke();

    c.beginPath(); c.arc(cx, cy, radius * 0.62, 0, TAU);
    c.fillStyle = '#2b6fd6'; c.fill();
    c.lineWidth = 1.6; c.strokeStyle = 'rgba(20, 59, 138, 0.55)'; c.stroke();

    const pg = c.createRadialGradient(cx - radius * 0.12, cy - radius * 0.14, 1, cx, cy, radius * 0.42);
    pg.addColorStop(0, '#cfe4ff');
    pg.addColorStop(0.45, '#72aaff');
    pg.addColorStop(1, '#2d6fdb');
    c.beginPath(); c.arc(cx, cy, radius * 0.4, 0, TAU);
    c.fillStyle = pg; c.fill();
    c.lineWidth = 1.7; c.strokeStyle = '#1a4fa8'; c.stroke();

    c.beginPath(); c.arc(cx, cy, radius * 0.13, 0, TAU);
    c.fillStyle = '#17458f'; c.fill();

    c.beginPath(); c.arc(cx, cy, radius * 0.78, Math.PI * 1.08, Math.PI * 1.46);
    c.strokeStyle = 'rgba(255,255,255,0.68)'; c.lineWidth = 2.7; c.lineCap = 'round'; c.stroke();
    c.restore();
  }

  function drawClips(c) {
    drawClip(c, 110, 240, 20.5);
    drawClip(c, 641, 611, 20.5);
  }

  function drawTrack(c) {
    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';

    // soft cast shadow
    c.save();
    c.translate(0, 8);
    c.strokeStyle = 'rgba(42, 61, 74, 0.10)';
    c.lineWidth = 22;
    pathTrack(c); c.stroke();
    c.restore();

    // blue-grey casing
    c.strokeStyle = '#b6c4cf';
    c.lineWidth = 23;
    pathTrack(c); c.stroke();

    // white riding band
    const g = c.createLinearGradient(0, 270, 0, 610);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.6, '#fcfdfd');
    g.addColorStop(1, '#eef2f5');
    c.strokeStyle = g;
    c.lineWidth = 18.5;
    pathTrack(c); c.stroke();

    // segment joints: little cross ticks keep the "many small white segments" look
    c.strokeStyle = 'rgba(115, 136, 153, 0.55)';
    c.lineWidth = 1.9;
    c.lineCap = 'butt';
    const pts = TRACK.points, cum = TRACK.cum;
    let next = 21, i = 1;
    while (i < pts.length && next < TRACK.length) {
      if (cum[i] >= next) {
        const seg = Math.max(1e-6, cum[i] - cum[i - 1]);
        const t = (next - cum[i - 1]) / seg;
        const x = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t;
        const y = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t;
        const tx = TRACK.tangents[i].x, ty = TRACK.tangents[i].y;
        const nx = ty, ny = -tx;
        c.beginPath();
        c.moveTo(x + nx * 8.1, y + ny * 8.1);
        c.lineTo(x - nx * 8.1, y - ny * 8.1);
        c.stroke();
        next += 21;
      } else {
        i++;
      }
    }
    c.restore();
  }

  function drawLoop(c) {
    const a0 = LOOP.gapEndDeg * DEG;
    const a1 = (LOOP.gapStartDeg + 360) * DEG;
    c.save();
    c.lineCap = 'round';

    // shadow
    c.save();
    c.translate(3, 8);
    c.strokeStyle = 'rgba(42, 61, 74, 0.11)';
    c.lineWidth = 25;
    pathLoop(c); c.stroke();
    c.restore();

    // dark lime outline
    c.strokeStyle = '#6d8c1c';
    c.lineWidth = 25;
    pathLoop(c); c.stroke();

    // bright body
    const g = c.createLinearGradient(LOOP.x - 34, LOOP.y - 58, LOOP.x + 28, LOOP.y + 58);
    g.addColorStop(0, '#e4f877');
    g.addColorStop(0.38, '#cff150');
    g.addColorStop(0.74, '#b9dd32');
    g.addColorStop(1, '#a2c621');
    c.strokeStyle = g;
    c.lineWidth = 19;
    pathLoop(c); c.stroke();

    // inner edge shading for depth
    c.strokeStyle = 'rgba(90, 120, 15, 0.24)';
    c.lineWidth = 3;
    c.beginPath(); c.arc(LOOP.x, LOOP.y, LOOP.Rm - 5.5, a0 + 0.05, a1 - 0.05); c.stroke();

    // glossy rim highlights
    c.strokeStyle = 'rgba(255, 255, 255, 0.58)';
    c.lineWidth = 3.3;
    c.beginPath(); c.arc(LOOP.x, LOOP.y, LOOP.Rm + 4.4, a0 + 0.2, a0 + 1.42); c.stroke();
    c.beginPath(); c.arc(LOOP.x, LOOP.y, LOOP.Rm + 4.4, a0 + 2.72, a0 + 3.04); c.stroke();

    // little molded dots
    [0.78, 1.66, 2.55].forEach((off) => {
      const a = a0 + off;
      const x = LOOP.x + Math.cos(a) * LOOP.Rm, y = LOOP.y + Math.sin(a) * LOOP.Rm;
      c.beginPath(); c.arc(x, y, 2.5, 0, TAU);
      c.fillStyle = 'rgba(83, 112, 12, 0.32)'; c.fill();
      c.beginPath(); c.arc(x - 0.6, y - 0.8, 1, 0, TAU);
      c.fillStyle = 'rgba(255,255,255,0.35)'; c.fill();
    });
    c.restore();
  }

  function funnelBodyPath(c, f) {
    const top = f.top, fx = f.x, half = f.mouthHalf, neck = f.spoutHalf;
    const bowlBottom = top + f.bowlH, spoutY = f.spoutY;
    c.beginPath();
    c.moveTo(fx - half, top + 5);
    c.lineTo(fx + half, top + 5);
    c.bezierCurveTo(fx + half - 6, top + 36, fx + neck + 18, top + 62, fx + neck, bowlBottom);
    c.lineTo(fx + neck, spoutY - 7);
    c.quadraticCurveTo(fx + neck, spoutY, fx + neck - 7, spoutY);
    c.lineTo(fx - neck + 7, spoutY);
    c.quadraticCurveTo(fx - neck, spoutY, fx - neck, spoutY - 7);
    c.lineTo(fx - neck, bowlBottom);
    c.bezierCurveTo(fx - neck - 18, top + 62, fx - half + 6, top + 36, fx - half, top + 5);
    c.closePath();
  }

  function drawFunnel(c) {
    const f = geo.funnel;
    const top = f.top, fx = f.x, half = f.mouthHalf, neck = f.spoutHalf;
    const bowlBottom = top + f.bowlH, spoutY = f.spoutY;
    c.save();

    // a little shadow behind the funnel
    c.save();
    c.translate(5, 8);
    funnelBodyPath(c, f);
    c.fillStyle = 'rgba(42, 61, 74, 0.09)'; c.fill();
    c.restore();

    // body
    funnelBodyPath(c, f);
    const g = c.createLinearGradient(fx - half, 0, fx + half, 0);
    g.addColorStop(0, '#dcf462');
    g.addColorStop(0.35, '#cbe93f');
    g.addColorStop(0.72, '#b3d72f');
    g.addColorStop(1, '#9abf1f');
    c.fillStyle = g; c.fill();
    c.lineWidth = 3; c.strokeStyle = '#6b8918'; c.lineJoin = 'round'; c.stroke();

    // gloss stripes clipped to the funnel body
    c.save();
    funnelBodyPath(c, f);
    c.clip();
    c.strokeStyle = 'rgba(255,255,255,0.42)'; c.lineWidth = 8; c.lineCap = 'round';
    c.beginPath(); c.moveTo(fx - 62, top + 24);
    c.quadraticCurveTo(fx - 50, top + 58, fx - 18, bowlBottom + 4); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.2)'; c.lineWidth = 4;
    c.beginPath(); c.moveTo(fx - 44, top + 24);
    c.quadraticCurveTo(fx - 35, top + 52, fx - 10, bowlBottom - 2); c.stroke();
    // darker right side for roundness
    const side = c.createLinearGradient(fx + 20, 0, fx + half, 0);
    side.addColorStop(0, 'rgba(80, 110, 15, 0)');
    side.addColorStop(1, 'rgba(80, 110, 15, 0.24)');
    c.fillStyle = side; c.fillRect(fx + 18, top, half, spoutY - top);
    c.restore();

    // rolled rim
    c.beginPath(); c.ellipse(fx, top + 2, half + 3, 15, 0, 0, TAU);
    c.fillStyle = '#6b8918'; c.fill();
    c.beginPath(); c.ellipse(fx, top + 3, half - 2.2, 11.5, 0, 0, TAU);
    c.fillStyle = '#c4e43a'; c.fill();
    const inner = c.createLinearGradient(0, top - 8, 0, top + 14);
    inner.addColorStop(0, '#7f991e'); inner.addColorStop(1, '#5b7416');
    c.beginPath(); c.ellipse(fx, top + 5, half - 9, 8, 0, 0, TAU);
    c.fillStyle = inner; c.fill();
    c.beginPath(); c.ellipse(fx, top + 3, half - 4, 11, 0, Math.PI * 1.08, Math.PI * 1.72);
    c.strokeStyle = 'rgba(255,255,255,0.52)'; c.lineWidth = 3; c.lineCap = 'round'; c.stroke();

    // spout opening
    c.beginPath(); c.ellipse(fx, spoutY - 1.5, neck - 4.5, 5.6, 0, 0, TAU);
    c.fillStyle = '#44520f'; c.fill();
    c.lineWidth = 2; c.strokeStyle = 'rgba(71, 91, 15, 0.85)'; c.stroke();

    // tiny glint near the neck
    c.beginPath(); c.ellipse(fx - 12, spoutY - 14, 2.6, 7, 0.1, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,0.36)'; c.fill();
    c.restore();
  }

  function drawSketch(c) {
    const f = geo.funnel, fx = f.x, top = f.top;
    const O = LOOP;
    const pencil = '#586a78';
    const red = '#d65444';
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';

    // --- pencil: funnel, marble at the top of the track, and the track ---
    c.save();
    c.globalAlpha = 0.42;
    c.strokeStyle = pencil;
    c.lineWidth = 2.6;
    c.setLineDash([8, 8]);

    c.beginPath(); c.ellipse(fx + 1, top + 1, f.mouthHalf + 10, 21, -0.03, 0, TAU); c.stroke();
    c.beginPath(); c.ellipse(fx - 2, top + 3, f.mouthHalf - 13, 7, 0.02, 0, TAU); c.stroke();

    const wob = (x1, y1, x2, y2, bend) => {
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      c.beginPath(); c.moveTo(x1, y1);
      c.quadraticCurveTo(mx + (-dy / len) * bend, my + (dx / len) * bend, x2, y2);
      c.stroke();
    };
    wob(fx - f.mouthHalf + 4, top + 18, fx - 30, top + 87, -5);
    wob(fx + f.mouthHalf - 4, top + 18, fx + 30, top + 87, 5);
    wob(fx - 27, top + 88, fx - 23, top + 126, 2.5);
    wob(fx + 27, top + 88, fx + 23, top + 126, -2.5);

    // ghost marble sitting at the top of the track
    const gf = trackFrameAt(94);
    const gx = gf.x + gf.nx * (CFG.trackHalf + geo.r + 3);
    const gy = gf.y + gf.ny * (CFG.trackHalf + geo.r + 3);
    const gr = geo.r + 4.5;
    c.beginPath(); c.arc(gx, gy, gr, 0, TAU); c.stroke();
    c.beginPath(); c.arc(gx + 1.5, gy - 1.5, gr * 0.42, 0.4, 4.5); c.stroke();

    // ghost track line
    const pts = TRACK.points;
    c.beginPath();
    c.moveTo(pts[2].x, pts[2].y);
    for (let i = 6; i < pts.length; i += 4) c.lineTo(pts[i].x, pts[i].y);
    c.stroke();
    c.restore();

    // --- pencil ring around the green guide ---
    c.save();
    c.globalAlpha = 0.34;
    c.strokeStyle = pencil;
    c.lineWidth = 2.4;
    c.setLineDash([7, 8]);
    c.beginPath(); c.arc(O.x + 2, O.y - 2, O.Rm + O.half + 11, 0, TAU); c.stroke();
    c.restore();

    // --- red pencil: the path he drew, looping inside and dropping to the gap ---
    c.save();
    c.globalAlpha = 0.74;
    c.strokeStyle = red;
    c.lineWidth = 3.2;
    c.setLineDash([9, 8]);

    const a0 = (O.gapEndDeg - 6) * DEG;
    const a1 = (O.gapStartDeg - 6 + 360) * DEG;
    const Rc = O.Rm - O.half - geo.r - 0.5;
    const sx = O.x + Math.cos(a0) * Rc, sy = O.y + Math.sin(a0) * Rc;
    const entryX = geo.lip.x + 8, entryY = geo.lip.y + 8;
    c.beginPath();
    c.moveTo(entryX, entryY);
    c.bezierCurveTo(entryX + 44, entryY + 4, sx - 44, sy - 22, sx, sy);
    c.stroke();

    c.beginPath(); c.arc(O.x, O.y, Rc, a0, a1, false); c.stroke();

    const ex = O.x + Math.cos(a1) * Rc, ey = O.y + Math.sin(a1) * Rc;
    const tipX = O.x - 16, tipY = O.y + 92;
    c.beginPath();
    c.moveTo(ex, ey);
    c.quadraticCurveTo(ex - 3, ey + 36, tipX, tipY);
    c.stroke();

    c.setLineDash([]);
    c.lineWidth = 3.2;
    c.beginPath();
    c.moveTo(tipX - 9.5, tipY - 12);
    c.lineTo(tipX, tipY);
    c.lineTo(tipX + 11.5, tipY - 11);
    c.stroke();
    c.restore();

    // --- caption at the gap below the green piece ---
    c.save();
    c.globalAlpha = 0.86;
    c.fillStyle = red;
    c.strokeStyle = red;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    let fontSize = Math.min(40, Math.max(26, 13 / metrics.scale));
    c.font = '700 ' + fontSize.toFixed(1) + 'px ' + SKETCH_FONT;
    const text = 'Ball ends here';
    const maxWidth = 250;
    let width = c.measureText(text).width;
    if (width > maxWidth) {
      fontSize *= maxWidth / width;
      c.font = '700 ' + fontSize.toFixed(1) + 'px ' + SKETCH_FONT;
      width = c.measureText(text).width;
    }
    const capX = O.x - 44;
    const capY = O.y + 132;
    c.fillText(text, capX, capY);

    // hand-drawn underline squiggle
    c.globalAlpha = 0.56;
    c.lineWidth = 2.4;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(capX - width / 2 - 5, capY + fontSize * 0.62);
    c.quadraticCurveTo(capX - 14, capY + fontSize * 0.62 - 5, capX + 8, capY + fontSize * 0.62 + 1);
    c.quadraticCurveTo(capX + width / 4, capY + fontSize * 0.62 + 5, capX + width / 2 + 6, capY + fontSize * 0.62 - 2);
    c.stroke();
    c.restore();

    c.restore();
  }

  function drawMarkerWorld(c, now) {
    const t = now / 1000;
    const rest = pred.rest;
    if (pred.place === 'floor') {
      c.save();
      c.strokeStyle = '#2f78e0';
      c.lineWidth = 3.3;
      c.setLineDash([7, 6]);
      c.lineDashOffset = -((t * 16) % 13);
      c.beginPath(); c.ellipse(rest.x, FLOOR_Y, 29, 9.2, 0, 0, TAU); c.stroke();
      c.restore();
      c.save();
      c.fillStyle = '#2f78e0';
      c.beginPath(); c.arc(rest.x, FLOOR_Y, 3.4, 0, TAU); c.fill();
      c.restore();

      if (phase === 'done' && pred.kind === 'loop' && !reducedMotion) {
        const u = ((now - burstAt) % 1500) / 1500;
        c.save();
        c.strokeStyle = 'rgba(47, 120, 224, ' + (0.34 * (1 - u)).toFixed(3) + ')';
        c.lineWidth = 3;
        c.beginPath(); c.ellipse(rest.x, FLOOR_Y, 29 + u * 22, 9.2 + u * 7, 0, 0, TAU); c.stroke();
        c.restore();
      }
    } else if (pred.place === 'loop' || pred.place === 'track' || pred.place === 'air') {
      c.save();
      c.strokeStyle = '#d95833';
      c.lineWidth = 3.2;
      c.setLineDash([7, 6]);
      c.lineDashOffset = -((t * 16) % 13);
      c.beginPath(); c.arc(rest.x, rest.y, geo.r + 11, 0, TAU); c.stroke();
      c.restore();
    }
  }

  function drawTrail(c) {
    if (trail.length < 2) return;
    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(trail[0].x, trail[0].y);
    for (let i = 1; i < trail.length; i++) c.lineTo(trail[i].x, trail[i].y);
    c.strokeStyle = 'rgba(255, 122, 77, 0.34)';
    c.lineWidth = 6.4;
    c.stroke();
    c.strokeStyle = 'rgba(255, 156, 116, 0.62)';
    c.lineWidth = 2.5;
    c.stroke();
    c.fillStyle = 'rgba(255, 122, 77, 0.64)';
    for (let i = 2; i < trail.length; i += 3) {
      c.beginPath(); c.arc(trail[i].x, trail[i].y, 1.7, 0, TAU); c.fill();
    }
    c.restore();
  }

  function drawBall(c) {
    const b = displayBall, r = geo.r;
    c.save();
    c.translate(b.x, b.y);

    // warm glow under the marble
    const glow = c.createRadialGradient(0, 0, r * 0.55, 0, 0, r * 1.85);
    glow.addColorStop(0, 'rgba(255, 122, 77, 0.20)');
    glow.addColorStop(1, 'rgba(255, 122, 77, 0)');
    c.fillStyle = glow;
    c.beginPath(); c.arc(0, 0, r * 1.85, 0, TAU); c.fill();

    c.save();
    c.rotate(spin);
    const g = c.createRadialGradient(-r * 0.34, -r * 0.38, r * 0.08, 0, 0, r * 1.15);
    g.addColorStop(0, '#ffe6d0');
    g.addColorStop(0.24, '#ffb083');
    g.addColorStop(0.62, '#ff7a4d');
    g.addColorStop(1, '#d94827');
    c.beginPath(); c.arc(0, 0, r, 0, TAU);
    c.fillStyle = g; c.fill();

    c.save();
    c.beginPath(); c.arc(0, 0, r - 0.4, 0, TAU); c.clip();
    c.lineCap = 'round';
    c.strokeStyle = 'rgba(255, 243, 230, 0.62)';
    c.lineWidth = Math.max(2.2, r * 0.2);
    c.beginPath(); c.arc(-r * 0.15, r * 0.18, r * 0.72, -2.35, -0.98); c.stroke();
    c.strokeStyle = 'rgba(167, 42, 18, 0.28)';
    c.lineWidth = Math.max(1.6, r * 0.13);
    c.beginPath(); c.arc(r * 0.42, -r * 0.08, r * 0.74, 1.65, 2.7); c.stroke();
    c.restore();
    c.restore();

    // crisp outline and glassy highlight stay in place while the swirl spins
    c.lineWidth = 2.2;
    c.strokeStyle = '#a62f18';
    c.beginPath(); c.arc(0, 0, r, 0, TAU); c.stroke();

    c.beginPath(); c.arc(-r * 0.36, -r * 0.4, r * 0.27, 0, TAU);
    c.fillStyle = 'rgba(255, 255, 255, 0.8)'; c.fill();
    c.beginPath(); c.arc(-r * 0.08, -r * 0.58, r * 0.1, 0, TAU);
    c.fillStyle = 'rgba(255, 255, 255, 0.62)'; c.fill();
    c.restore();
  }

  function drawPill(c, cx, cy, text, color, stroke, fill, small) {
    c.save();
    c.font = '700 ' + (small ? 10 : 11.5) + 'px ' + FONT_STACK;
    const textW = c.measureText(text).width;
    const padX = small ? 7 : 9;
    const w = Math.ceil(textW + padX * 2);
    const h = small ? 17 : 21;
    const x = Math.round(cx - w / 2), y = Math.round(cy - h / 2);
    c.shadowColor = 'rgba(31, 42, 51, 0.16)';
    c.shadowBlur = 6;
    c.shadowOffsetY = 2;
    rr(c, x, y, w, h, h / 2);
    c.fillStyle = fill; c.fill();
    c.shadowColor = 'transparent';
    c.lineWidth = 1.1;
    c.strokeStyle = stroke;
    c.stroke();
    c.fillStyle = color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, cx, cy + 0.5);
    c.restore();
    return w;
  }

  function drawScreenLabels(c) {
    const m = metrics;
    c.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
    const s = m.scale, offX = m.offX, offY = m.offY;
    const rest = pred.rest;

    if (pred.place === 'floor') {
      const x = offX + rest.x * s;
      const matTop = offY + FLOOR_Y * s;
      const matH = m.cssH - matTop;
      const compact = matH < 38;
      const label = 'ends here';
      c.font = '700 ' + (compact ? 10 : 11.5) + 'px ' + FONT_STACK;
      const pillW = Math.ceil(c.measureText(label).width + (compact ? 14 : 18));
      const cx = Math.max(pillW / 2 + 5, Math.min(m.cssW - pillW / 2 - 5, x));
      const h = compact ? 17 : 21;
      const cy = m.cssH - h / 2 - (compact ? 1.5 : Math.min(12, Math.max(2, (matH - h) / 2 - 2)));
      drawPill(c, cx, cy, label, '#225eae', '#c8daf5', '#ffffff', compact);
      return;
    }

    const label = pred.place === 'loop' ? 'stuck here' : (pred.place === 'track' || pred.place === 'air' ? 'stops here' : null);
    if (!label) return;
    const sx = offX + rest.x * s;
    const sy = offY + rest.y * s;
    const px = Math.max(42, Math.min(m.cssW - 42, sx));
    const py = Math.max(16, Math.min(m.cssH - 16, sy - geo.r * s - 17));
    drawPill(c, px, py, label, '#a6472b', '#f0c1b0', '#fff7f3', false);
  }

  function drawScene(now) {
    if (!metrics.cssW) resizeCanvas();
    const m = metrics;
    const c = ctx;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, els.canvas.width, els.canvas.height);
    c.setTransform(m.dpr * m.scale, 0, 0, m.dpr * m.scale, m.dpr * m.offX, m.dpr * m.offY);

    drawBackdrop(c);
    drawFloor(c);
    drawFrame(c);
    drawClips(c);
    drawTrack(c);
    drawLoop(c);
    drawFunnel(c);
    if (showSketch) drawSketch(c);
    drawMarkerWorld(c, now);
    drawTrail(c);
    drawBall(c);
    drawScreenLabels(c);
  }

  // ---------- animation loop ----------
  function tick(now) {
    requestAnimationFrame(tick);
    if (!metrics.cssW) resizeCanvas();
    const dtReal = lastNow ? Math.min(0.05, Math.max(0, (now - lastNow) / 1000)) : 0;
    lastNow = now;

    if (phase === 'playing') {
      playT += dtReal * (slowmo ? SLOW_FACTOR : 1);
      const t = Math.min(playT, pred.duration);
      const prevX = prevBall.x, prevY = prevBall.y;
      const b = sampleAt(pred.frames, t);
      spin += ((b.x - prevX) + (b.y - prevY) * 0.3) / geo.r * 0.9;
      prevBall = { x: b.x, y: b.y };
      displayBall = { x: b.x, y: b.y };
      addTrailPoint(b.x, b.y, false);
      if (b.phase !== currentPhase) {
        currentPhase = b.phase;
        const st = phaseState(b.phase, t);
        setRunState(st.text, st.tone);
      }
      if (playT >= pred.duration) finishRun();
    } else if (phase === 'idle') {
      const f = pred.frames[0];
      displayBall = { x: f.x, y: f.y };
    }

    drawScene(now);
  }

  // ---------- boot ----------
  syncControls();
  updateResult();
  setRunState('Ready to run', 'ready');
  setRunLabel('Run');
  resizeCanvas();
  requestAnimationFrame(tick);
})();
