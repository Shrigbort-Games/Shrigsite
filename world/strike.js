// Missile strikes: each missile flies straight away from the viewer into a
// random spot on the face of the planet and blows out a ragged crater. Fire
// as fast as you like: several missiles can be in the air and several
// craters open at once. A missile that lands in an open crater digs it
// deeper and wider; enough of them break through to the core. After each
// hit a crew of tiny workers climbs out of the ground, raises a wireframe
// scaffold in the hole from the bottom up, then refills it with blocks from
// the bottom up until the planet has its old shape back.
//
// Everything here is the timeline and the geometry; the shader draws it from
// the uniforms that frame() returns. All positions are in planet space
// (unit sphere = sea level), so craters turn with the planet.

export const NC = 6;                   // craters open at once (shaders.js NC)
export const NM = 8;                   // missiles in the air at once (shaders.js NM)
const PER = 8;                         // workers per crater
export const NW = NC * PER;            // shaders.js NW
export const CORE_R = 0.34;            // shaders.js CORE_R
const DEPTH_PER = 0.15;                // how deep one missile digs (planet radius = 1)
const MAX_DEPTH = 0.8;                 // past the core's top (1 - 0.34)
const FLIGHT = 1.1;                    // seconds from launch to impact
const DIG = 0.45;                      // seconds the blast takes to open the crater
const AIM = 0.08;                      // spread of the aim: one standard deviation, in radians off the planet's face
const SCAF = 0.04;                     // scaffold lattice spacing (shaders.js SCAF)
const WALK = 0.07;                     // worker speed, planet radii per second
const G = 24;                          // scaffold columns per side, per crater (shaders.js uScafH)
const BRUSH = 0.07;                    // how far round a worker its struts go up
const LAG = 0.12;                      // columns this far behind schedule catch up on their own
// The orbital laser: fixed on screen, so the planet turns under it and it
// cuts a trench.
const LASER_T = 4;                     // seconds it fires
const TW = 0.12;                       // trench half-width at the surface (shaders.js TRENCH_W)
const LASER_RATE = 1.1;                // how fast it digs where it lingers (radius per second)
const LASER_MAX = 0.6;                 // deepest it cuts
const STEP = 0.06;                     // path spacing (radians)
const NP = 16;                         // trench path points (shaders.js pathPt: 3 texture rows of 6)
const LASER_FROM = [0, -0.035, 2.85];  // view space: just in front of the camera, a touch low, like the bombs
const LASER_AT = ((v) => v.map((x) => x / Math.hypot(...v)))([0.03, 0.02, 1]); // view space: the spot on the planet it aims at
// Where the beam's line first meets the ground (view space): the trench is
// cut there; past it the beam runs on into the rock, and the depth test
// ends it wherever it really hits.
const [LASER_HIT, LASER_END] = (() => {
  const F = LASER_FROM, v = LASER_AT.map((x, i) => x - F[i]), L = Math.hypot(...v), u = v.map((x) => x / L);
  const b = F[0] * u[0] + F[1] * u[1] + F[2] * u[2], cc = F[0] ** 2 + F[1] ** 2 + F[2] ** 2 - 1;
  const t = -b - Math.sqrt(Math.max(0, b * b - cc));
  return [F.map((x, i) => x + u[i] * t), F.map((x, i) => x + u[i] * (t + 0.7))];
})();

const smooth = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const sc = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => sc(a, 1 / (Math.hypot(...a) || 1));
const mulR = (R, v) => R.map((row) => dot(row, v));            // planet -> view
const mulT = (R, v) => [0, 1, 2].map((c) => R[0][c] * v[0] + R[1][c] * v[1] + R[2][c] * v[2]); // view -> planet
const frame3 = (P) => { const T1 = nrm(cross(P, Math.abs(P[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); return [T1, cross(P, T1)]; };
const dirAt = (P, T1, T2, ang, phi) => nrm(add(sc(P, Math.cos(ang)), sc(add(sc(T1, Math.cos(phi)), sc(T2, Math.sin(phi))), Math.sin(ang))));

// A crater is a ragged paraboloid bowl round its impact axis, wider the
// deeper it goes (shaders.js craterW / biteEdge).
const craterW = (depth) => 0.16 + 0.16 * smooth(depth / 0.7);
// Rough half-angle of the hole on the sphere of radius f.
function capAngle(f, depth) {
  const bottom = 1 - depth;
  const rad = craterW(depth) * Math.sqrt(Math.max(0, Math.min(1, (f - bottom) / depth)));
  return Math.asin(Math.min(1, rad / f));
}

// The timeline after each impact, stretched for deeper holes (seconds).
function timeline(depth) {
  const scaf = 7 + 16 * depth, fill = 4 + 10 * depth;
  const OUT = 1.4, SCAF_A = 2.0, SCAF_B = SCAF_A + scaf, FILL_A = SCAF_B + 0.6, FILL_B = FILL_A + fill;
  return { OUT, SCAF_A, SCAF_B, FILL_A, FILL_B, HOME: FILL_B + 0.3, END: FILL_B + 2.1 };
}

export function createStrike() {
  const craters = new Array(NC).fill(null);
  const missiles = [];
  const out = {
    crA: new Float32Array(NC * 4), crB: new Float32Array(NC * 4), crC: new Float32Array(NC * 4), crD: new Float32Array(NC),
    blastP: new Float32Array(NC * 4), // where each crater's last missile actually hit
    misA: new Float32Array(NM * 4), misB: new Float32Array(NM * 4),
    wk: new Float32Array(NW * 4), wkT: new Float32Array(NW * 4), hole: new Float32Array(NW * 4),
    scafH: new Float32Array(NC * G * (G + 3)), // + 3 rows: trench paths // scaffold height per column: row j, then crater k, column i
    shake: [0, 0], clock: 0,
    laserA: new Float32Array(4), laserB: new Float32Array(4), laserC: new Float32Array(4), // beam from (xyz, intensity), to (xyz, width)
  };
  let laser = null;

  const canLaunch = () => missiles.length < NM;

  // R: planet -> view rows. Aims at a random spot on the face turned to us.
  function launch(R) {
    if (!canLaunch()) return false;
    const face = mulT(R, [0, 0, 1]);
    const [t1, t2] = frame3(face);
    // A normal spread round the middle, the tail clipped at two sigma so no
    // missile ever strays far.
    let x, y;
    do {
      const r = Math.sqrt(-2 * Math.log(1 - Math.random())), th = Math.random() * Math.PI * 2;
      x = r * Math.cos(th); y = r * Math.sin(th);
    } while (x * x + y * y > 4);
    const ang = Math.hypot(x, y) * AIM, phi = Math.atan2(y, x);
    missiles.push({ t: 0, P: dirAt(face, t1, t2, ang, phi), seed: Math.random() * 10 });
    return true;
  }

  // How much of a crater is still open (its refill may be part way up).
  const openDepth = (c) => c.a < c.tl.FILL_A ? c.depth : Math.max(0, Math.min(c.depth, 1 - c.fillF));

  function impact(P) {
    // Into an open crater: dig it deeper. Otherwise a fresh one, in a free
    // slot or in place of the one nearest done.
    let c = craters.find((k) => k && !k.trench && Math.acos(Math.min(1, dot(k.P, P))) < Math.asin(craterW(k.depth)) * 0.85);
    if (c) {
      c.fromDepth = openDepth(c);
      c.depth = Math.min(MAX_DEPTH, c.fromDepth + DEPTH_PER);
      c.P = nrm(add(sc(c.P, 0.75), sc(P, 0.25)));
    } else {
      const slot = freeSlot();
      const [T1] = frame3(P);
      c = craters[slot] = {
        P, fromDepth: 0, depth: DEPTH_PER, fillF: 0, workers: [],
        // Shape: squashed along a random axis (an oval crater), and a seed
        // for its ragged outline and uneven floor.
        squash: sc(dirAt(P, T1, cross(P, T1), Math.PI / 2, Math.random() * Math.PI), 0.55 + Math.random() * 0.4),
        seed: Math.random() * 50,
      };
      for (let i = 0; i < PER; i++) c.workers.push({ pos: null, tgt: null, next: 0, speed: 3 + Math.random() * 3, delay: Math.random() * 0.8 });
    }
    c.hit = P;
    restart(c);
  }

  // A free crater slot, or the one nearest done (never a trench being cut).
  function freeSlot() {
    let slot = craters.indexOf(null);
    if (slot < 0) slot = craters.reduce((b, k, i) => (!k.lasing && (craters[b].lasing || k.a / k.tl.END > craters[b].a / craters[b].tl.END) ? i : b), 0);
    return slot;
  }

  // Start (or restart) a crater's repair: timeline, scaffold, crew.
  function restart(c) {
    c.a = 0;
    c.tl = timeline(c.depth);
    c.H = new Float32Array(G * G); // the scaffold starts over
    c.level = 1 - c.depth + SCAF;  // the layer the crew is on now
    const [T1, T2] = frame3(c.P);
    c.T1 = T1; c.T2 = T2;
    // Each worker has its own hatch at a random spot round the hole.
    const W = c.trench ? TW : craterW(c.depth);
    c.workers.forEach((w) => {
      if (!w.home) {
        const Q = c.trench ? pathPoint(c).d : c.P, [q1, q2] = frame3(Q);
        w.home = dirAt(Q, q1, q2, W * (1.6 + Math.random() * 1.2), Math.random() * Math.PI * 2);
      }
      if (!w.pos) w.pos = sc(w.home, 0.99);
      w.tgt = null; w.seg = null; w.next = 0; w.homing = false; w.sink = 0;
    });
  }

  // Trenches: a path of points on the sphere, each with its own depth.
  // The nearest point of the path to direction d, and the depth there.
  function trenchAt(c, d) {
    const p = c.path;
    let best = { dist: 9, depth: p[0].depth };
    for (let k = 0; k < Math.max(1, p.length - 1); k++) {
      const A = p[k], B = p[Math.min(k + 1, p.length - 1)], e = sub(B.d, A.d);
      const t = Math.max(0, Math.min(1, dot(sub(d, A.d), e) / Math.max(dot(e, e), 1e-8)));
      const dist = Math.hypot(...sub(d, add(A.d, sc(e, t))));
      if (dist < best.dist) best = { dist, depth: lerp(A.depth, B.depth, t) };
    }
    return best;
  }
  // A random point along the trench's path.
  function pathPoint(c) {
    const p = c.path, k = Math.floor(Math.random() * Math.max(1, p.length - 1));
    const A = p[k], B = p[Math.min(k + 1, p.length - 1)], t = Math.random();
    return { d: nrm(add(sc(A.d, 1 - t), sc(B.d, t))), depth: lerp(A.depth, B.depth, t) };
  }
  // Half-width of a hole at radius f, given the depth there.
  const holeRad = (W, depth, f) => W * Math.sqrt(Math.max(0, Math.min(1, (f - (1 - depth)) / depth)));

  const lasing = () => !!laser;
  const canLaser = () => !laser;
  function fireLaser() {
    if (!canLaser()) return false;
    laser = { t: 0, c: null };
    return true;
  }

  // Which scaffold column of crater c the point x stands in.
  function colOf(c, x) {
    const i = Math.max(0, Math.min(G - 1, Math.floor(dot(x, c.T1) / SCAF) + G / 2));
    const j = Math.max(0, Math.min(G - 1, Math.floor(dot(x, c.T2) / SCAF) + G / 2));
    return j * G + i;
  }
  // Raise the scaffold round a worker to just above where it stands, but
  // never past the layer the crew is on.
  function build(c, w) {
    const r = Math.min(c.level, Math.hypot(...w.pos) + SCAF * 0.6);
    const u = dot(w.pos, c.T1) / SCAF + G / 2, v = dot(w.pos, c.T2) / SCAF + G / 2, br = BRUSH / SCAF;
    for (let j = Math.max(0, Math.floor(v - br)); j <= Math.min(G - 1, Math.ceil(v + br)); j++)
      for (let i = Math.max(0, Math.floor(u - br)); i <= Math.min(G - 1, Math.ceil(u + br)); i++)
        if (Math.hypot(i + 0.5 - u, j + 0.5 - v) <= br) c.H[j * G + i] = Math.max(c.H[j * G + i], r);
  }
  // The crew works layer by layer: once nearly every column inside the hole
  // at this layer is built up to it, they move up one.
  function nextLevel(c) {
    if (c.level >= 1.03) return;
    const reach = Math.sin(capAngle(c.level, c.depth)) * c.level * 0.7 / SCAF;
    let n = 0, done = 0;
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      if (c.trench) {
        const x = add(sc(c.P, c.level), add(sc(c.T1, (i + 0.5 - G / 2) * SCAF), sc(c.T2, (j + 0.5 - G / 2) * SCAF)));
        const t = trenchAt(c, nrm(x));
        if (t.dist * c.level > holeRad(TW, t.depth, c.level) * 0.7) continue;
      } else if (Math.hypot(i + 0.5 - G / 2, j + 0.5 - G / 2) > reach) continue;
      n++;
      if (c.H[j * G + i] >= c.level - 1e-4) done++;
    }
    if (!n || done / n >= 0.85) c.level = Math.min(1.03, c.level + SCAF);
  }
  // The spot at the work front the scaffold is furthest behind, of a few.
  function laggingSpot(c, f) {
    let best = null, low = Infinity;
    for (let n = 0; n < 6; n++) {
      const x = spotIn(c, f), h = c.H[colOf(c, x)];
      if (h < low) { low = h; best = x; }
    }
    return best;
  }
  // Roughly inside crater c's hole (strike.js keeps no exact shape).
  function biteIn(c, x) {
    const r = Math.hypot(...x);
    if (!c.trench) return Math.acos(Math.min(1, dot(nrm(x), c.P))) < capAngle(r, c.depth) * 1.3;
    const t = trenchAt(c, nrm(x));
    return t.dist * r < holeRad(TW, t.depth, r) * 1.3 + 0.01;
  }
  // A random lattice node inside crater c on the shell of radius f.
  function spotIn(c, f) {
    if (c.trench) {
      const Q = pathPoint(c), [q1, q2] = frame3(Q.d);
      const ang = holeRad(TW, Q.depth, f) / f * 0.6 * Math.sqrt(Math.random());
      return sc(dirAt(Q.d, q1, q2, ang, Math.random() * Math.PI * 2), f).map((v) => Math.round(v / SCAF) * SCAF);
    }
    const amax = capAngle(f, c.depth) * 0.6;
    const ang = Math.acos(lerp(1, Math.cos(amax), Math.random()));
    return sc(dirAt(c.P, c.T1, c.T2, ang, Math.random() * Math.PI * 2), f).map((v) => Math.round(v / SCAF) * SCAF);
  }
  // Walk toward w.tgt along the lattice, one axis at a time, laying a strut
  // as it goes; w.seg.from is where the strut being laid began.
  function walk(w, dt) {
    if (!w.seg) {
      const d = sub(w.tgt, w.pos).map(Math.abs);
      const ax = d.indexOf(Math.max(...d));
      if (d[ax] < 1e-4) return true; // there
      w.seg = { ax, from: w.pos.slice() };
    }
    const ax = w.seg.ax, left = w.tgt[ax] - w.pos[ax], stepL = WALK * dt;
    if (Math.abs(left) <= stepL) { w.pos[ax] = w.tgt[ax]; w.seg = null; }
    else w.pos[ax] += Math.sign(left) * stepL;
    return false;
  }

  // Advance by dt seconds (0 while paused) and return the shader uniforms.
  function frame(dt, R) {
    out.clock += dt;

    // Missiles: straight lines from just in front of the camera to their
    // targets, along our line of sight, so they drop away from us.
    out.misA.fill(0);
    for (let i = missiles.length - 1; i >= 0; i--) {
      const m = missiles[i];
      m.t += dt;
      if (m.t >= FLIGHT) { missiles.splice(i, 1); impact(m.P); }
    }
    missiles.forEach((m, i) => {
      const cam = [0, 0, 3.2];
      const tgt = mulR(R, m.P);
      const start = add(cam, add(sc(nrm(sub(tgt, cam)), 0.35), [0, -0.012, 0]));
      const at = (e) => add(start, sc(sub(tgt, start), e));
      const e = Math.min(1, Math.pow(m.t / FLIGHT, 1.6)); // speeding up
      out.misA.set([...mulT(R, at(e)), 1], i * 4);
      out.misB.set([...mulT(R, at(Math.max(0, e - 0.12))), m.seed], i * 4); // w: its own spin, kept for life
    });

    // The laser: a beam from a fixed point off screen to a fixed spot on
    // screen. The planet turns under it, so it cuts along a path.
    out.laserA[3] = 0;
    if (laser) {
      laser.t += dt;
      const I = smooth(laser.t / 0.3) * (1 - smooth((laser.t - LASER_T) / 0.3));
      const d = nrm(mulT(R, LASER_HIT));
      if (I > 0.5) {
        let c = laser.c;
        const last = c && c.path[c.path.length - 1];
        const gap = last ? Math.acos(Math.min(1, dot(d, last.d))) : 0;
        // A new trench when the path is full or the beam jumped (a fast
        // drag): the old one is handed to its crew.
        if (c && (gap > 0.25 || (c.path.length >= NP && gap > STEP))) { c.lasing = false; restart(c); c = laser.c = null; }
        if (!c) {
          const slot = freeSlot();
          c = laser.c = craters[slot] = {
            trench: true, lasing: true, P: d, path: [{ d, depth: 0.08 }], fromDepth: 0.08, depth: 0.08, fillF: 0,
            workers: [], squash: [0, 0, 0], seed: 0, hit: d,
          };
          for (let i = 0; i < PER; i++) c.workers.push({ pos: null, tgt: null, next: 0, speed: 3 + Math.random() * 3, delay: Math.random() * 0.8 });
          restart(c);
        } else if (gap > STEP) {
          c.path.push({ d, depth: Math.min(0.15, last.depth) });
        }
        const tip = c.path[c.path.length - 1];
        tip.depth = Math.min(LASER_MAX, tip.depth + dt * LASER_RATE);
        c.depth = c.fromDepth = Math.max(...c.path.map((q) => q.depth));
        c.P = nrm(c.path.reduce((acc, q) => add(acc, q.d), [0, 0, 0]));
        c.a = 0; // the repair waits until the beam is off
      }
      const c = laser.c;
      out.laserA.set([...mulT(R, LASER_FROM), I]);
      out.laserB.set([...mulT(R, LASER_END), TW]);
      out.laserC.set([...d, 0]);
      if (laser.t > LASER_T + 0.3) {
        if (c) { c.lasing = false; restart(c); }
        laser = null;
      }
    }

    let shake = 0;
    for (let i = 0; i < NC; i++) {
      const c = craters[i];
      if (!c) {
        out.crA.fill(0, i * 4, i * 4 + 4); out.crD[i] = -1;
        for (const arr of [out.wk, out.wkT, out.hole]) arr.fill(0, i * PER * 4, (i + 1) * PER * 4);
        for (let j = 0; j < G; j++) out.scafH.fill(0, j * NC * G + i * G, j * NC * G + i * G + G);
        continue;
      }
      c.a += dt;
      const { a, P, tl, depth } = c;
      if (!c.trench) shake += Math.exp(-a * 6);
      const bottom = 1 - depth;
      const dug = lerp(c.fromDepth, depth, 1 - Math.pow(1 - Math.min(1, a / DIG), 3));
      // Both rise from the floor: the scaffold first, then the fill.
      const scafF = a < tl.SCAF_A ? 0 : lerp(bottom - 0.05, 1.03, smooth((a - tl.SCAF_A) / (tl.SCAF_B - tl.SCAF_A)));
      c.fillF = a < tl.FILL_A ? 0 : lerp(bottom - 0.06, 1.12, smooth((a - tl.FILL_A) / (tl.FILL_B - tl.FILL_A)));
      const scafAlpha = a < tl.SCAF_A ? 0 : 1 - smooth((a - tl.FILL_B) / 1.0);
      // Raised, scorched rim: fades as the fill reaches the surface.
      const fl = tl.FILL_B - tl.FILL_A;
      const rim = smooth(a / 0.2) * (1 - smooth((a - (tl.FILL_A + fl * 0.6)) / (fl * 0.4)));
      out.crA.set([...P, a > tl.FILL_B + 0.3 ? 0 : Math.max(dug, 1e-3)], i * 4);
      if (c.trench) {
        // For a trench, crB is its bounding sphere; the path goes in its own array.
        const ext = Math.max(...c.path.map((q) => Math.hypot(...sub(q.d, c.P))));
        out.crB.set([...sc(c.P, 1 - depth * 0.5), ext + TW * 2.8 + depth * 0.5 + 0.1], i * 4);
        c.path.forEach((q, k) => out.scafH.set([...q.d, q.depth], (G + Math.floor(k / 6)) * NC * G + i * G + (k % 6) * 4));
      } else out.crB.set([...c.squash, c.seed], i * 4);
      out.crC.set([scafF, c.fillF, scafAlpha, rim], i * 4);
      out.crD[i] = c.trench ? -10 - c.path.length : a < 3 ? a : -1;
      out.blastP.set([...sc(c.hit, 1.02), 0], i * 4);

      // Workers: out of their hatches, along the lattice laying struts at
      // the work front, then back down their hatches.
      c.workers.forEach((w, j) => {
        let alpha = 0, open = 0;
        const t0 = tl.OUT + w.delay, back = tl.HOME + w.delay * 0.6;
        const surf = sc(w.home, 1.012), under = sc(w.home, 0.99);
        if (a > t0 - 0.5 && a < t0) open = smooth((a - t0 + 0.5) / 0.3); // hatch opens
        if (a >= t0 && a < tl.END) {
          alpha = smooth((a - t0) / 0.3);
          if (a < t0 + 0.6) { // climbing out
            w.pos = add(under, sc(sub(surf, under), smooth((a - t0) / 0.6)));
            open = 1 - smooth((a - t0 - 0.3) / 0.3);
            w.seg = null;
          } else if (a < back) { // working
            const f = Math.min(Math.max(a < tl.FILL_A ? c.level - SCAF * 0.5 : c.fillF, bottom + 0.02), 1.0);
            const pick = () => (a < tl.FILL_A ? laggingSpot(c, f) : spotIn(c, f));
            if (!w.tgt || Math.abs(Math.hypot(...w.tgt) - f) > 0.04) { w.tgt = pick(); w.seg = null; }
            if (walk(w, dt * w.speed / 3) && a > w.next) { w.tgt = pick(); w.next = a + 0.2 + Math.random() * 0.6; }
            if (a < tl.FILL_A && biteIn(c, w.pos)) build(c, w);
          } else { // heading home, then down the hatch
            if (w.tgt !== surf && !w.homing) { w.tgt = surf; w.seg = null; w.homing = true; }
            if (walk(w, dt * 1.6)) {
              w.sink = (w.sink || 0) + dt / 0.6;
              w.pos = add(surf, sc(sub(under, surf), smooth(w.sink)));
              open = w.sink < 1 ? smooth(w.sink * 3) : 1 - smooth((w.sink - 1) * 3);
              alpha = 1 - smooth(w.sink);
            } else if (Math.hypot(...sub(w.pos, surf)) < 0.08) open = 1 - Math.hypot(...sub(w.pos, surf)) / 0.08;
          }
        }
        if (a >= tl.END) { w.homing = false; w.sink = 0; }
        const k4 = (i * PER + j) * 4;
        out.wk.set([...w.pos, alpha], k4);
        out.wkT.set([...(w.seg && alpha > 0 ? w.seg.from : w.pos), w.seg ? 1 : 0], k4);
        out.hole.set([...w.home, open], k4);
      });

      // The scaffold goes up where the crew works; anything left far behind
      // the schedule catches up on its own so the job still finishes.
      if (a >= tl.SCAF_A) {
        // Behind schedule: the layer moves up anyway, and columns left far
        // below it fill in.
        if (c.level < scafF - LAG) c.level = Math.min(1.03, c.level + SCAF);
        const floorH = Math.min(c.level - SCAF, scafF - LAG);
        for (let n = 0; n < G * G; n++) if (c.H[n] < floorH) c.H[n] = floorH;
        if (a < tl.FILL_A) nextLevel(c);
      }
      for (let j = 0; j < G; j++) out.scafH.set(c.H.subarray(j * G, j * G + G), j * NC * G + i * G);

      if (a >= tl.END && !c.lasing) { craters[i] = null; }
    }
    const k = 0.007 * Math.min(1.5, shake);
    out.shake = [(Math.random() - 0.5) * k, (Math.random() - 0.5) * k];
    return out;
  }

  return { launch, fireLaser, canLaser, lasing, frame, canLaunch, inFlight: () => missiles.length, active: () => missiles.length > 0 || craters.some(Boolean) || !!laser };
}
