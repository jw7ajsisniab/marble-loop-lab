/* Marble Loop Lab - small deterministic 2D physics engine.
   No dependencies. Works in a browser and in Node for tuning. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MarbleSim = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEG = Math.PI / 180;
  const WORLD = { w: 1000, h: 760 };
  const FLOOR_Y = 692;
  const G = 900;
  const PX_PER_CM = 10;

  const CFG = {
    g: G,
    floorY: FLOOR_Y,
    trackHalf: 9,
    funnelX: 186,
    funnelHeight: 132,
    loop: {
      x: 858,
      y: 476,
      Rm: 43,
      half: 8,
      gapStartDeg: 90,
      gapEndDeg: 258,
      targetDx: -22,
      targetHalf: 58
    },
    bounds: {
      dropMin: 24, dropMax: 100, dropDefault: 56,
      frictionMin: 0, frictionMax: 10, frictionDefault: 5,
      lossMin: 0, lossMax: 50, lossDefault: 8,
      sizeMin: 20, sizeMax: 32, sizeDefault: 26
    },
    physics: {
      dt: 1 / 240,
      maxTime: 12,
      trackRestitution: 0.02,
      loopRestitution: 0.06,
      floorRestitution: 0.22,
      muTrackBase: 0.006,
      muTrackPerUnit: 0.011,
      muLoopBase: 0.01,
      muLoopPerUnit: 0.004,
      loopDrag: 0.05,
      floorMu: 0.9,
      settleSpeed: 11,
      settleTime: 0.4,
      loopSettleSpeed: 16,
      loopSettleTime: 0.45
    }
  };

  // ---------- geometry helpers ----------
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function hypot(x, y) { return Math.sqrt(x * x + y * y); }

  function cubicPoint(p0, c1, c2, p1, t) {
    const u = 1 - t;
    const b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
    return {
      x: b0 * p0.x + b1 * c1.x + b2 * c2.x + b3 * p1.x,
      y: b0 * p0.y + b1 * c1.y + b2 * c2.y + b3 * p1.y
    };
  }

  function denseTrack() {
    const pts = [];
    const P0 = { x: 158, y: 285 };
    const P1 = { x: 258, y: 458 };
    const B = { x: 434, y: 598 };
    const Q = { x: 712, y: 504 };
    const E = { x: 790, y: 484.3 };
    pts.push(P0);
    pts.push(P1);
    // P1 -> valley bottom B (tangent continuous)
    const c1 = { x: P1.x + 68, y: P1.y + 117.7 };
    const c2 = { x: B.x - 112, y: B.y };
    for (let i = 1; i <= 70; i++) pts.push(cubicPoint(P1, c1, c2, B, i / 70));
    // B -> lip start Q (tangent continuous, gentle rise)
    const q1 = { x: B.x + 112, y: B.y };
    const q2 = { x: Q.x - 108, y: Q.y + 27.4 };
    for (let i = 1; i <= 70; i++) pts.push(cubicPoint(B, q1, q2, Q, i / 70));
    // straight lip, angled slightly up to the right
    for (let i = 1; i <= 18; i++) {
      pts.push({ x: Q.x + (E.x - Q.x) * i / 18, y: Q.y + (E.y - Q.y) * i / 18 });
    }
    // remove near-duplicate points
    const clean = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (hypot(pts[i].x - clean[clean.length - 1].x, pts[i].y - clean[clean.length - 1].y) > 0.6) clean.push(pts[i]);
    }
    return clean;
  }

  // Uniform arc-length resampling keeps collisions even along the whole track.
  function resample(points, spacing) {
    const out = [{ x: points[0].x, y: points[0].y }];
    let carry = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = hypot(dx, dy);
      let pos = spacing - carry;
      while (pos <= len) {
        const t = pos / len;
        out.push({ x: a.x + dx * t, y: a.y + dy * t });
        pos += spacing;
      }
      carry = (carry + len) % spacing;
    }
    const last = points[points.length - 1];
    const tail = out[out.length - 1];
    if (hypot(last.x - tail.x, last.y - tail.y) > 0.05) out.push({ x: last.x, y: last.y });
    return out;
  }

  function decorateTrack(points) {
    const n = points.length;
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    const tangents = [];
    for (let i = 0; i < n; i++) {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l = hypot(dx, dy) || 1;
      tangents.push({ x: dx / l, y: dy / l });
    }
    const radical = (v) => (v < 0 ? -v : v);
    const curv = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const t0 = tangents[i - 1], t1 = tangents[i + 1];
      let dphi = Math.atan2(t1.y, t1.x) - Math.atan2(t0.y, t0.x);
      while (dphi > Math.PI) dphi -= 2 * Math.PI;
      while (dphi < -Math.PI) dphi += 2 * Math.PI;
      const ds = Math.max(1e-6, cum[i + 1] - cum[i - 1]);
      // Screen coords: tangent angle decreases through an upward-concave valley,
      // so positive curvature here means "concave" (normal points up).
      curv[i] = clamp(-dphi / ds, -0.03, 0.03);
    }
    curv[0] = curv[1] || 0;
    curv[n - 1] = curv[n - 2] || 0;
    return { points, cum, tangents, curv, length: cum[n - 1] };
  }

  const TRACK = decorateTrack(resample(denseTrack(), 3));
  const LOOP = CFG.loop;

  function loopArc() {
    const a0 = LOOP.gapEndDeg * DEG;
    const a1 = (LOOP.gapStartDeg + 360) * DEG;
    const segs = 68;
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (a1 - a0) * i / segs;
      pts.push({ x: LOOP.x + Math.cos(a) * LOOP.Rm, y: LOOP.y + Math.sin(a) * LOOP.Rm });
    }
    return pts;
  }
  const LOOP_PTS = loopArc();

  function normalizeParams(input) {
    const b = CFG.bounds;
    const p = input || {};
    return {
      drop: clamp(Number.isFinite(+p.drop) ? +p.drop : b.dropDefault, b.dropMin, b.dropMax),
      friction: clamp(Number.isFinite(+p.friction) ? +p.friction : b.frictionDefault, b.frictionMin, b.frictionMax),
      loss: clamp(Number.isFinite(+p.loss) ? +p.loss : b.lossDefault, b.lossMin, b.lossMax),
      size: clamp(Number.isFinite(+p.size) ? +p.size : b.sizeDefault, b.sizeMin, b.sizeMax)
    };
  }

  function makeGeometry(params) {
    const p = normalizeParams(params);
    const r = p.size / 2;
    const halfT = CFG.trackHalf;
    const Rtrack = halfT + r;
    const P0 = TRACK.points[0], P1 = TRACK.points[TRACK.points.length - 1];
    // First straight piece (P0 -> first corner) is used to find the catch height
    // under the funnel spout. Find the corner at ~175px along the track.
    const corner = TRACK.points.reduce((best, pt, i) => {
      return TRACK.cum[i] < 170 || !best ? pt : best;
    }, null);
    const lx = corner.x - P0.x, ly = corner.y - P0.y;
    const ll = hypot(lx, ly);
    const nx = ly / ll, ny = -lx / ll; // points to the upper side of the track
    // Ball center at contact: ballX = footX + nx * Rtrack = funnelX
    const footX = CFG.funnelX - nx * Rtrack;
    const footY = P0.y + (footX - P0.x) * (ly / lx);
    const landY = footY + ny * Rtrack;
    const startY = landY - p.drop;
    const spoutY = startY + r; // ball starts tucked into the spout mouth
    const funnelTop = spoutY - CFG.funnelHeight;
    const lip = TRACK.points[TRACK.points.length - 1];
    const prev = TRACK.points[TRACK.points.length - 2];
    const dl = hypot(lip.x - prev.x, lip.y - prev.y);
    const lipDx = (lip.x - prev.x) / dl, lipDy = (lip.y - prev.y) / dl;
    const lipN = { x: lipDy, y: -lipDx };
    return {
      params: p, r, Rtrack, Rloop: LOOP.half + r,
      funnel: { x: CFG.funnelX, top: funnelTop, spoutY, mouthHalf: 82, bowlH: 86, spoutHalf: 22 },
      ballStart: { x: CFG.funnelX, y: startY },
      landY,
      lip: { x: lip.x, y: lip.y, dx: lipDx, dy: lipDy, nx: lipN.x, ny: lipN.y, angleDeg: Math.atan2(lipDy, lipDx) / DEG },
      targetX: LOOP.x + LOOP.targetDx,
      targetHalf: LOOP.targetHalf
    };
  }

  // Resolve ball against one capsule segment. Mutates ball {x,y,vx,vy}; returns contact or null.
  function collideSegment(ball, r, ax, ay, bx, by, half, restitution, skipEndCap, out) {
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy || 1e-9;
    const rawT = ((ball.x - ax) * dx + (ball.y - ay) * dy) / L2;
    if (skipEndCap && rawT > 1) return null;
    const t = rawT < 0 ? 0 : (rawT > 1 ? 1 : rawT);
    const cx = ax + dx * t, cy = ay + dy * t;
    const rx = ball.x - cx, ry = ball.y - cy;
    const R = half + r;
    const d2 = rx * rx + ry * ry;
    if (d2 >= R * R) return null;
    let d = Math.sqrt(d2);
    let nx, ny;
    if (d > 1e-6) { nx = rx / d; ny = ry / d; }
    else { nx = 0; ny = -1; d = 0; } // deep fallback: push upward
    ball.x += nx * (R - d);
    ball.y += ny * (R - d);
    const vn = ball.vx * nx + ball.vy * ny;
    if (vn < 0) {
      const j = -(1 + restitution) * vn;
      ball.vx += nx * j;
      ball.vy += ny * j;
    }
    if (out) {
      out.nx = nx; out.ny = ny; out.px = cx; out.py = cy; out.t = t;
    }
    return out || true;
  }

  function frictionScale(ball, decel, dt) {
    const sp = hypot(ball.vx, ball.vy);
    if (sp < 1e-6) return;
    const f = Math.max(0, sp - decel * dt) / sp;
    ball.vx *= f; ball.vy *= f;
  }

  function simulate(input) {
    const p = normalizeParams(input);
    const geo = makeGeometry(p);
    const r = geo.r;
    const phys = CFG.physics;
    const dt = phys.dt;
    const muTrack = phys.muTrackBase + p.friction * phys.muTrackPerUnit;
    const muLoop = phys.muLoopBase + p.friction * phys.muLoopPerUnit;
    const RcLoop = (LOOP.Rm - LOOP.half) - r;
    const ball = { x: geo.ballStart.x, y: geo.ballStart.y, vx: 0, vy: 0 };
    const startBall = { x: ball.x, y: ball.y };

    let t = 0;
    let onTrack = false, onLoop = false, onFloor = false;
    let trackC = null, loopC = null;
    let everTrack = false, firstTrackTime = null;
    let leftLip = false;
    let floorHit = false, firstFloor = null, floorHits = 0;
    let loopEverEntered = false, loopEnteredTime = null;
    let loopRun = 0, loopRunMax = 0, loopTotal = 0, prevAngle = null, prevInLoop = false;
    let loopExitedTime = null;
    let lastLoopPhase = -1;
    let lipEvent = null;

    let slowTime = 0, loopSlowTime = 0;
    let stopReason = null;
    let loopImpactCount = 0;
    const tmp = {};

    const frames = [];
    const events = [];
    const mark = (name) => { if (events.length < 24) events.push({ t, name }); };

    function distLoop() { return hypot(ball.x - LOOP.x, ball.y - LOOP.y); }

    frames.push({ t: 0, x: ball.x, y: ball.y, phase: 'drop' });

    const maxSteps = Math.ceil(phys.maxTime / dt);
    for (let step = 0; step < maxSteps; step++) {
      // 1. forces
      ball.vy += G * dt;

      if (onTrack && trackC) {
        const sp2 = ball.vx * ball.vx + ball.vy * ball.vy;
        const N = G * Math.max(0, -trackC.ny) + sp2 * Math.max(0, trackC.curv);
        frictionScale(ball, muTrack * N, dt);
      }
      if (onFloor) {
        const sp = hypot(ball.vx, ball.vy);
        if (sp > 0) {
          const dec = phys.floorMu * G * dt;
          const f = Math.max(0, sp - dec) / sp;
          ball.vx *= f; ball.vy *= f;
        }
      }
      if (onLoop) {
        const sp2 = ball.vx * ball.vx + ball.vy * ball.vy;
        const N = Math.max(0, sp2 / RcLoop - G * (loopC ? loopC.ny : 0));
        const dec = muLoop * N + phys.loopDrag * Math.sqrt(sp2);
        frictionScale(ball, dec, dt);
      }

      // 2. integrate
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;
      t = (step + 1) * dt;

      // 3. collide with the track (no end cap at the open lip)
      let hitTrack = false;
      let hitLoop = false;
      let hitFloor = false;
      const trackCNew = { nx: 0, ny: -1, curv: 0, idx: 0 };
      for (let pass = 0; pass < 2; pass++) {
        let changed = false;
        for (let i = 0; i < TRACK.points.length - 1; i++) {
          const a = TRACK.points[i], b = TRACK.points[i + 1];
          const isLast = i === TRACK.points.length - 2;
          if (collideSegment(ball, r, a.x, a.y, b.x, b.y, CFG.trackHalf, phys.trackRestitution, isLast, tmp)) {
            changed = true;
            hitTrack = true;
            trackCNew.nx = tmp.nx; trackCNew.ny = tmp.ny;
            trackCNew.curv = TRACK.curv[i + 1] !== undefined ? TRACK.curv[i + 1] : 0;
            trackCNew.idx = i;
          }
        }
        if (!changed) break;
      }

      // 4. collide with the C-shaped loop
      const loopCNew = { nx: 0, ny: 1, idx: 0 };
      for (let pass = 0; pass < 2; pass++) {
        let changed = false;
        for (let i = 0; i < LOOP_PTS.length - 1; i++) {
          const a = LOOP_PTS[i], b = LOOP_PTS[i + 1];
          if (collideSegment(ball, r, a.x, a.y, b.x, b.y, LOOP.half, phys.loopRestitution, false, tmp)) {
            changed = true;
            hitLoop = true;
            loopCNew.nx = tmp.nx; loopCNew.ny = tmp.ny; loopCNew.idx = i;
            if (pass === 0) {
              loopImpactCount++;
              // Tangential scraping loss at each new impact; keeps a looped marble from
              // rocketing out sideways forever, without changing a clean roll much.
              const tx = -tmp.ny, ty = tmp.nx;
              const vt = ball.vx * tx + ball.vy * ty;
              const loss = clamp(muLoop * 0.85, 0, 0.28);
              ball.vx -= tx * vt * loss;
              ball.vy -= ty * vt * loss;
            }
          }
        }
        if (!changed) break;
      }

      // 5. floor
      if (ball.y + r > FLOOR_Y) {
        ball.y = FLOOR_Y - r;
        if (ball.vy > 0) {
          const impact = ball.vy;
          ball.vy = impact > 26 ? -impact * phys.floorRestitution : 0;
          ball.vx *= 0.9;
          if (!floorHit) {
            floorHit = true; floorHits = 1;
            firstFloor = { t, x: ball.x, y: FLOOR_Y };
            mark('floor-impact');
          } else {
            floorHits++;
          }
          hitFloor = true;
        } else if (ball.vy === 0) {
          hitFloor = true;
        }
      }

      // 6. contact bookkeeping for the next step
      onTrack = hitTrack;
      onLoop = hitLoop;
      onFloor = hitFloor;
      if (hitTrack) { trackC = { nx: trackCNew.nx, ny: trackCNew.ny, curv: trackCNew.curv, idx: trackCNew.idx }; if (!everTrack) { everTrack = true; firstTrackTime = t; mark('track-start'); } }
      else trackC = null;
      if (hitLoop) { loopC = { nx: loopCNew.nx, ny: loopCNew.ny, idx: loopCNew.idx }; }
      else loopC = null;

      // 7. lip departure
      if (!leftLip && everTrack && !hitTrack && ball.x > geo.lip.x - 3 && ball.y < geo.lip.y + 18) {
        leftLip = true;
        const factor = 1 - p.loss / 100;
        lipEvent = { t, x: ball.x, y: ball.y, angleDeg: geo.lip.angleDeg, speed: hypot(ball.vx, ball.vy) * factor };
        // "Launch speed loss": the marble loses a share of its speed as it leaves the lip.
        ball.vx *= factor; ball.vy *= factor;
        mark('lip');
      }

      // 8. cumulative loop wrap tracking (clockwise in screen coords = increasing angle)
      const dO = distLoop();
      const inLoopZone = dO < (LOOP.Rm + LOOP.half + r + 6);
      if (leftLip && !floorHit && inLoopZone) {
        const ang = Math.atan2(ball.y - LOOP.y, ball.x - LOOP.x);
        if (!prevInLoop || prevAngle === null) {
          prevAngle = ang;
          if (!loopEverEntered && dO < LOOP.Rm + LOOP.half + 2) {
            loopEverEntered = true; loopEnteredTime = t; mark('loop-enter');
          }
        } else {
          let da = ang - prevAngle;
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          if (dO < LOOP.Rm + LOOP.half + 2 || hitLoop) {
            if (da > 0) { loopRun += da; loopTotal += da; }
            else if (da < -0.02) { loopRun = Math.max(0, loopRun + da * 0.25); }
            if (loopRun > loopRunMax) loopRunMax = loopRun;
            if (!loopEverEntered) { loopEverEntered = true; loopEnteredTime = t; mark('loop-enter'); }
          }
          prevAngle = ang;
        }
        prevInLoop = true;
      } else {
        if (prevInLoop && leftLip && !floorHit) {
          loopRun = 0;
          if (loopEverEntered && loopExitedTime === null) { loopExitedTime = t; mark('loop-exit'); }
        }
        prevInLoop = false; prevAngle = null;
      }

      // 9. phase for playback
      let phase;
      if (floorHit) phase = 'floor';
      else if (!leftLip) phase = everTrack ? 'track' : 'drop';
      else if (inLoopZone && loopEverEntered) phase = 'loop';
      else phase = 'flight';
      lastLoopPhase = phase;

      if (step % 2 === 0) frames.push({ t, x: ball.x, y: ball.y, phase });

      // 10. stopping rules
      const speed = hypot(ball.vx, ball.vy);
      if (hitFloor && speed < phys.settleSpeed) slowTime += dt; else if (!hitFloor) slowTime = 0;
      if (hitLoop && loopEverEntered && speed < phys.loopSettleSpeed) loopSlowTime += dt; else loopSlowTime = 0;
      if (slowTime >= phys.settleTime) { stopReason = 'floor-rest'; break; }
      if (loopSlowTime >= phys.loopSettleTime) { stopReason = 'loop-rest'; break; }
      if (hitTrack && !hitLoop && !hitFloor && !leftLip && t > (firstTrackTime || 0) + 0.8 && speed < 9) {
        slowTime += dt;
        if (slowTime >= 0.5) { stopReason = 'track-rest'; break; }
      }
      if (ball.x < -80 || ball.x > WORLD.w + 80 || ball.y > WORLD.h + 80) { stopReason = 'out'; break; }
    }

    if (!stopReason) stopReason = 'timeout';
    frames.push({ t, x: ball.x, y: ball.y, phase: floorHit ? 'floor' : lastLoopPhase });

    const looped = loopRunMax >= 3.6; // ~206 degrees around the inside
    const finalX = ball.x, finalY = ball.y;
    const targetX = geo.targetX;
    const dxTarget = finalX - targetX;
    const inGap = Math.abs(dxTarget) <= geo.targetHalf;

    // Where is the ball at the end?
    let place;
    if (stopReason === 'out') place = 'out';
    else if (stopReason === 'track-rest' || (!floorHit && !leftLip)) place = 'track';
    else if (floorHit) place = 'floor';
    else if (distLoop() < LOOP.Rm + LOOP.half) place = 'loop';
    else place = 'air';

    let kind;
    if (place === 'out') kind = 'out';
    else if (place === 'track' || place === 'air') kind = 'track';
    else if (place === 'loop') kind = 'stuck';
    else if (looped && floorHit && inGap) kind = 'loop';
    else if (looped && floorHit) kind = dxTarget < 0 ? 'loop-left' : 'loop-right';
    else if (floorHit && inGap) kind = 'noloop';
    else if (floorHit && dxTarget < 0) kind = 'short';
    else if (floorHit) kind = 'long';
    else kind = 'short';

    const flightPx = floorHit && firstFloor ? firstFloor.x - geo.lip.x : 0;
    const missPx = Math.abs(dxTarget);
    const flightCm = Math.round(Math.abs(flightPx) / PX_PER_CM);
    const missCm = Math.round(missPx / PX_PER_CM);
    const rest = { x: finalX, y: finalY };
    const target = { x: targetX, y: FLOOR_Y, half: geo.targetHalf };

    const result = {
      params: p, geo, frames, events,
      duration: t, stopReason, place, kind, looped,
      loopRunMaxDeg: loopRunMax / DEG, loopTotalDeg: loopTotal / DEG,
      loopEverEntered, loopEnteredTime, loopExitedTime,
      leftLip, lip: lipEvent,
      everTrack, firstTrackTime,
      floorHit, firstFloor, rest, target,
      flightPx, flightCm, dxTarget, missPx, missCm, inGap,
      start: startBall,
      ballRadius: r
    };
    result.verdict = makeVerdict(result);
    return result;
  }

  function makeVerdict(sim) {
    const cm = sim.missCm;
    const gapPhrase = cm <= 0 ? 'right at the gap below the loop' : 'about ' + cm + ' cm ' + (sim.dxTarget < 0 ? 'short of' : 'past') + ' the gap';
    switch (sim.kind) {
      case 'loop':
        return {
          badge: 'Loops and drops!',
          tone: 'good',
          headline: 'It loops the green piece and drops out the bottom.',
          text: 'The marble rolls down the white track and climbs into the green guide. It wraps around the inside, drops through the gap below the loop and lands on the floor beneath it.',
          ends: 'Floor below the loop'
        };
      case 'loop-left':
        return {
          badge: 'Loops, but misses',
          tone: 'miss',
          headline: 'It loops, then flies out too fast.',
          text: 'The marble wraps around the green guide, but it comes out of the bottom with too much sideways speed. It ends up on the floor ' + gapPhrase + '.',
          ends: 'Floor, left of the gap'
        };
      case 'loop-right':
        return {
          badge: 'Loops, but misses',
          tone: 'miss',
          headline: 'It loops, then flies past the gap.',
          text: 'The marble wraps around the green guide, but it comes out with too much sideways speed. It ends up on the floor ' + gapPhrase + '.',
          ends: 'Floor, right of the gap'
        };
      case 'short':
        return {
          badge: 'Falls short',
          tone: 'miss',
          headline: 'It does not make it around the green piece.',
          text: 'The marble does not have enough speed to loop the green guide. It ends up on the floor ' + gapPhrase + '.',
          ends: 'Floor, short of the gap'
        };
      case 'long':
        return {
          badge: 'Flies past',
          tone: 'miss',
          headline: 'It flies past the green piece.',
          text: 'The marble has too much speed and shoots past the green guide. It ends up on the floor ' + gapPhrase + '.',
          ends: 'Floor, past the gap'
        };
      case 'noloop': {
        let hint = 'Try a small change to the drop height or friction.';
        const lipSpeed = sim.lip ? sim.lip.speed : 0;
        if (lipSpeed > 490) hint = 'It has a lot of speed. Try a smaller funnel drop, a bigger marble, or more friction.';
        else if (lipSpeed < 330) hint = 'It needs a little more speed. Try a bigger funnel drop, less friction, or less speed loss.';
        return {
          badge: 'No full loop',
          tone: 'miss',
          headline: 'It drops out, but it does not loop.',
          text: 'The marble lands in the gap below the loop, but it falls out of the green guide before it wraps all the way around the inside. ' + hint,
          ends: 'Floor below the loop'
        };
      }
      case 'stuck':
        return {
          badge: 'Stuck in the loop',
          tone: 'miss',
          headline: 'It gets stuck inside the green piece.',
          text: 'The marble loses its speed inside the green guide and stops there. It does not drop through the gap.',
          ends: 'Inside the green loop'
        };
      case 'track':
        return {
          badge: 'Stops on the track',
          tone: 'miss',
          headline: 'It stops on the track.',
          text: 'The marble runs out of speed before it reaches the green guide. Try more funnel drop height or less friction.',
          ends: 'On the white track'
        };
      case 'out':
      default:
        return {
          badge: 'Out of the frame',
          tone: 'miss',
          headline: 'It flies out of the frame.',
          text: 'The marble leaves the play area before it can land. Try less funnel drop height or more friction.',
          ends: 'Out of the frame'
        };
    }
  }

  return {
    CFG, WORLD, FLOOR_Y, TRACK, LOOP_PTS, LOOP,
    normalizeParams, makeGeometry, simulate, makeVerdict,
    _internals: { denseTrack, resample, decorateTrack }
  };
});
