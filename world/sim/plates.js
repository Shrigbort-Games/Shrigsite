// Plate tectonics on the cube-sphere.
//
// Each plate is rigid: it carries a reference copy of its crust (taken at the
// last rebase) and an angle it has turned since, about its own Euler pole.
// Every step each cell asks "which plate's reference lands here now?" by
// rotating its position back by that plate's angle. Motion is exact and
// continuous, so nothing drifts or shears from rounding.
//   one plate lands   -> that crust
//   several plates    -> a collision: continent rides over ocean, two
//                        continents pile up into a range, older ocean sinks
//   none              -> a gap: new ocean floor at a ridge
// Every REBASE steps the current state becomes the new reference (sunken
// crust is dropped, welded continents join one plate) and the angles reset.
import { cellOf } from "./grid.js";

export const EMPTY = 255;
export const REBASE = 25;

export function randomAxis(rng) {
  const z = rng() * 2 - 1, t = rng() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return [r * Math.cos(t), z, r * Math.sin(t)];
}

export function newPlate(rng, cellAngle) {
  return { axis: randomAxis(rng), speed: (0.1 + rng() * 0.22) * cellAngle, theta: 0 };
}

// Carried with the crust. ox/oy/oz: where this crust was born, so terrain
// detail rides along with it; oro: mountain building from collisions.
const FIELDS = ["elev", "cont", "age", "ice", "veg", "ox", "oy", "oz", "oro"];
const EXTRA = ["ox", "oy", "oz", "oro"];

export function initPlates(s) {
  const C = s.g.C;
  s.ref = { plate: new Uint8Array(C) };
  for (const f of FIELDS) s.ref[f] = new Float32Array(C);
  s.src = new Int32Array(C).fill(-1);
  s.gap = new Uint8Array(C);
  rebase(s);
}

export function rebase(s) {
  const { ref } = s;
  ref.plate.set(s.plate);
  for (const f of FIELDS) ref[f].set(s[f]);
  for (const p of s.plates) if (p) p.theta = 0;
  for (let i = 0; i < s.g.C; i++) s.src[i] = i;
  s.gap.fill(0);
}

// Rotation matrix about unit axis k by angle t (row-major).
function rotm(k, t) {
  const c = Math.cos(t), sn = Math.sin(t), C1 = 1 - c, [x, y, z] = k;
  return [
    c + x * x * C1, x * y * C1 - z * sn, x * z * C1 + y * sn,
    y * x * C1 + z * sn, c + y * y * C1, y * z * C1 - x * sn,
    z * x * C1 - y * sn, z * y * C1 + x * sn, c + z * z * C1,
  ];
}

export function stepPlates(s) {
  const { g, plates, ref, src, gap } = s;
  const { C, pos, nbr } = g;
  const { plate, elev, cont, age, ice, veg } = s;
  for (const p of plates) if (p) p.theta += p.speed;
  const back = plates.map((p) => (p ? rotm(p.axis, -p.theta) : null));

  const last = s.tmpPlate;
  last.set(plate);
  const cand = [0, 0, 0, 0, 0];
  for (let i = 0; i < C; i++) {
    // Candidate plates: this cell's and its neighbours' from last step.
    let nc = 0;
    cand[nc++] = last[i];
    for (let a = 0; a < 4; a++) {
      const k = last[nbr[i * 4 + a]];
      let seen = false;
      for (let m = 0; m < nc; m++) if (cand[m] === k) { seen = true; break; }
      if (!seen) cand[nc++] = k;
    }
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    let win = -1, winK = EMPTY, hits = 0, contHits = 0, oceanHits = 0;
    for (let m = 0; m < nc; m++) {
      const k = cand[m], R = back[k];
      if (!R) continue;
      const j = cellOf(g, R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z);
      if (ref.plate[j] !== k) continue;
      hits++;
      const jc = ref.cont[j] > 0.5;
      if (jc) contHits++; else oceanHits++;
      if (win < 0) { win = j; winK = k; continue; }
      // Collision: continent beats ocean; between equals, the incumbent stays
      // (or, for ocean, the younger and lighter slab stays on top).
      const wc = ref.cont[win] > 0.5;
      if ((jc && !wc) || (jc === wc && !jc && ref.age[j] < ref.age[win])) { win = j; winK = k; }
    }
    if (win >= 0) {
      const fresh = src[i] !== win || gap[i];
      src[i] = win; gap[i] = 0; plate[i] = winK;
      if (fresh) {
        elev[i] = ref.elev[win]; cont[i] = ref.cont[win]; age[i] = ref.age[win];
        ice[i] = ref.ice[win]; veg[i] = ref.veg[win];
        for (const f of EXTRA) s[f][i] = ref[f][win];
      }
      if (hits > 1) {
        const oro = s.oro;
        if (contHits > 1) { elev[i] += 0.09; oro[i] = Math.min(1, oro[i] + 0.06); }   // continents collide: mountains
        else if (contHits === 1) { elev[i] += 0.03; oro[i] = Math.min(1, oro[i] + 0.03); } // ocean dives under: volcanic arc
        else { elev[i] += 0.012; oro[i] = Math.min(1, oro[i] + 0.02); }                  // ocean-ocean: island arc
      }
    } else if (!gap[i]) {
      // Nothing here any more: a ridge opens and new sea floor forms.
      gap[i] = 1; src[i] = -1;
      elev[i] = -1.6; cont[i] = 0; age[i] = 0; ice[i] = 0; veg[i] = 0;
      s.ox[i] = pos[i * 3]; s.oy[i] = pos[i * 3 + 1]; s.oz[i] = pos[i * 3 + 2]; s.oro[i] = 0;
    }
  }
}

// After the surface has eroded, frozen and grown, carry the changes back
// onto the crust that is here, so they travel with it.
export function writeBack(s) {
  const { ref, src } = s;
  for (let i = 0; i < s.g.C; i++) {
    const j = src[i];
    if (j < 0) continue;
    ref.elev[j] = s.elev[i]; ref.cont[j] = s.cont[i]; ref.age[j] = s.age[i];
    ref.ice[j] = s.ice[i]; ref.veg[j] = s.veg[i];
    for (const f of EXTRA) ref[f][j] = s[f][i];
  }
}

// Every few hundred steps the plates reorganise: a big plate rifts in two
// (continents break up), tiny plates are absorbed, and poles wander.
export function reorganise(s) {
  const { g, plates, plate, rng } = s;
  suture(s);
  const counts = new Int32Array(plates.length);
  for (let i = 0; i < g.C; i++) counts[plate[i]]++;

  // Absorb plates under 1.5% of the globe into a neighbour.
  for (let k = 0; k < plates.length; k++) {
    if (counts[k] === 0 || counts[k] > g.C * 0.015) continue;
    for (let i = 0; i < g.C; i++) {
      if (plate[i] !== k) continue;
      for (let a = 0; a < 4; a++) {
        const pk = plate[g.nbr[i * 4 + a]];
        if (pk !== k) { relabel(s, k, pk, counts); break; }
      }
      break;
    }
  }

  // Rift the largest plate along a random great circle through its centre.
  let big = 0;
  for (let k = 1; k < plates.length; k++) if (counts[k] > counts[big]) big = k;
  if (counts[big] > g.C * 0.12) {
    let id = counts.findIndex((c, k) => c === 0 && k < plates.length);
    if (id < 0 && plates.length < 16) { id = plates.length; plates.push(null); }
    if (id >= 0) {
      const c = [0, 0, 0];
      for (let i = 0; i < g.C; i++) if (plate[i] === big) { c[0] += g.pos[i * 3]; c[1] += g.pos[i * 3 + 1]; c[2] += g.pos[i * 3 + 2]; }
      const cl = Math.hypot(...c) || 1;
      c[0] /= cl; c[1] /= cl; c[2] /= cl;
      // Cut plane normal: random, made perpendicular to the centre.
      const r = randomAxis(rng);
      const d = r[0] * c[0] + r[1] * c[1] + r[2] * c[2];
      const nrm = [r[0] - d * c[0], r[1] - d * c[1], r[2] - d * c[2]];
      // A rift wanders: bend the cut with a few random waves.
      const w = [0, 1, 2].map(() => [randomAxis(rng), 4 + rng() * 10, rng() * 6.28, 0.18 / (1 + rng())]);
      for (let i = 0; i < g.C; i++) {
        if (plate[i] !== big) continue;
        const x = g.pos[i * 3], y = g.pos[i * 3 + 1], z = g.pos[i * 3 + 2];
        let side = x * nrm[0] + y * nrm[1] + z * nrm[2];
        for (const [k, f, ph, a] of w) side += Math.sin((x * k[0] + y * k[1] + z * k[2]) * f + ph) * a;
        if (side > 0) plate[i] = id;
      }
      // The halves move apart: each rotates about an axis that carries it
      // away from the cut (axis = ±centre × normal).
      const ax = norm([c[1] * nrm[2] - c[2] * nrm[1], c[2] * nrm[0] - c[0] * nrm[2], c[0] * nrm[1] - c[1] * nrm[0]]);
      const sp = (0.2 + rng() * 0.2) * s.cellAngle;
      plates[id] = { axis: ax.map((x) => -x), speed: sp, theta: 0 };
      plates[big] = { axis: ax, speed: sp * (0.5 + rng() * 0.5), theta: 0 };
    }
  }

  // A couple of plates change heading, so drift directions shift over the ages.
  aimPoles(s, [Math.floor(rng() * plates.length), Math.floor(rng() * plates.length)]);
  rebase(s);
}

function relabel(s, from, to, counts) {
  for (let i = 0; i < s.g.C; i++) if (s.plate[i] === from) s.plate[i] = to;
  counts[to] += counts[from]; counts[from] = 0;
}

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// Grow P plates from random seeds by cheapest path, where stepping through
// continental crust costs far more than through ocean floor.
export function growPlates(s, P, rng) {
  const { g, plate, cont } = s;
  const C = g.C;
  const cost = new Float32Array(C).fill(Infinity);
  plate.fill(EMPTY);
  const heap = [];
  const push = (c, i, k) => {
    heap.push([c, i, k]);
    let n = heap.length - 1;
    while (n > 0) { const p = (n - 1) >> 1; if (heap[p][0] <= heap[n][0]) break; [heap[p], heap[n]] = [heap[n], heap[p]]; n = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let n = 0;
      for (;;) {
        const l = 2 * n + 1, r = l + 1;
        let m = n;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === n) break;
        [heap[m], heap[n]] = [heap[n], heap[m]]; n = m;
      }
    }
    return top;
  };
  for (let k = 0; k < P; k++) { const i = Math.floor(rng() * C); push(0, i, k); }
  while (heap.length) {
    const [c, i, k] = pop();
    if (plate[i] !== EMPTY) continue;
    plate[i] = k;
    for (let a = 0; a < 4; a++) {
      const j = g.nbr[i * 4 + a];
      if (plate[j] !== EMPTY) continue;
      const nc = c + 1 + (cont[j] > 0.5 ? 8 : 0) + rng() * 0.8;
      if (nc < cost[j]) { cost[j] = nc; push(nc, j, k); }
    }
  }
}

// Each connected landmass goes wholly to the plate most of it rides on: a
// continent never shears in two, and continents that collide weld together.
export function suture(s) {
  const { g, plate, cont } = s;
  const C = g.C;
  const seen = new Uint8Array(C);
  const stack = [], members = [];
  for (let i0 = 0; i0 < C; i0++) {
    if (seen[i0] || cont[i0] <= 0.5) continue;
    stack.push(i0); seen[i0] = 1; members.length = 0;
    const votes = new Map();
    while (stack.length) {
      const i = stack.pop();
      members.push(i);
      votes.set(plate[i], (votes.get(plate[i]) || 0) + 1);
      for (let a = 0; a < 4; a++) {
        const j = g.nbr[i * 4 + a];
        if (!seen[j] && cont[j] > 0.5) { seen[j] = 1; stack.push(j); }
      }
    }
    let best = plate[i0], bv = -1;
    for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
    for (const i of members) plate[i] = best;
  }
}

// Point each plate's Euler pole 90° away from the plate's centre, so the
// plate glides across the globe instead of spinning in place about a pole
// inside itself (which tears rings and shear lines into the crust).
export function aimPoles(s, only = null) {
  const { g, plate, plates, rng } = s;
  const cen = plates.map(() => [0, 0, 0]);
  for (let i = 0; i < g.C; i++) {
    const c = cen[plate[i]];
    if (!c) continue;
    c[0] += g.pos[i * 3]; c[1] += g.pos[i * 3 + 1]; c[2] += g.pos[i * 3 + 2];
  }
  for (let k = 0; k < plates.length; k++) {
    if (!plates[k] || (only && !only.includes(k))) continue;
    const c = norm(cen[k]);
    const r = randomAxis(rng);
    const ax = norm([c[1] * r[2] - c[2] * r[1], c[2] * r[0] - c[0] * r[2], c[0] * r[1] - c[1] * r[0]]);
    plates[k].axis = ax;
  }
}
