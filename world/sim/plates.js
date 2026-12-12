// Plate tectonics on the cube-sphere. Each plate is a rigid rotation about its
// own Euler pole. Plates move in whole-cell hops: a plate's accumulator gains
// its angular speed every step, and when it reaches one cell's angle the whole
// plate is scattered forward by that angle. Where plates land on each other
// they collide (mountains, arcs, subduction); where they leave gaps, new ocean
// floor forms at a ridge.
import { cellOf, rotate } from "./grid.js";

export const EMPTY = 255;

export function randomAxis(rng) {
  const z = rng() * 2 - 1, t = rng() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return [r * Math.cos(t), z, r * Math.sin(t)];
}

export function newPlate(rng, cellAngle) {
  return { axis: randomAxis(rng), speed: (0.12 + rng() * 0.3) * cellAngle, acc: rng() * cellAngle };
}

export function stepPlates(s) {
  const { g, plates } = s;
  const cellAngle = s.cellAngle;
  const moving = new Uint8Array(256);
  let any = false;
  for (let k = 0; k < plates.length; k++) {
    const p = plates[k];
    p.acc += p.speed;
    if (p.acc >= cellAngle) { p.acc -= cellAngle; moving[k] = 1; any = true; }
  }
  if (!any) return;

  const { C, pos, nbr } = g;
  const { plate, elev, cont, age, ice, veg } = s;
  const nP = s.tmpPlate, nE = s.tmpA, nC = s.tmpB, nA = s.tmpC, nI = s.tmpD, nV = s.tmpE;
  nP.set(plate); nE.set(elev); nC.set(cont); nA.set(age); nI.set(ice); nV.set(veg);
  for (let i = 0; i < C; i++) if (moving[plate[i]]) nP[i] = EMPTY;

  const v = [0, 0, 0], o = [0, 0, 0];
  const write = (j, i) => {
    nP[j] = plate[i]; nE[j] = elev[i]; nC[j] = cont[i]; nA[j] = age[i]; nI[j] = ice[i]; nV[j] = veg[i];
  };
  for (let i = 0; i < C; i++) {
    const k = plate[i];
    if (!moving[k]) continue;
    v[0] = pos[i * 3]; v[1] = pos[i * 3 + 1]; v[2] = pos[i * 3 + 2];
    rotate(v, plates[k].axis, cellAngle, o);
    const j = cellOf(g, o[0], o[1], o[2]);
    if (nP[j] === EMPTY) { write(j, i); continue; }
    if (nP[j] === k) { if (cont[i] > nC[j]) write(j, i); continue; }
    // Collision between plates.
    const aC = nC[j] > 0.5, bC = cont[i] > 0.5;
    if (aC && bC) {
      // Continent meets continent: crust piles up into a range.
      nE[j] = Math.max(nE[j], elev[i]) + 0.22 + 0.12 * s.rng();
      nV[j] *= 0.7;
    } else if (aC && !bC) {
      nE[j] += 0.06; // ocean dives under: volcanic arc on the continent
    } else if (!aC && bC) {
      write(j, i); nE[j] += 0.06;
    } else {
      // Ocean meets ocean: the older, denser slab sinks; island arc on the other.
      if (age[i] < nA[j]) write(j, i);
      nE[j] += 0.12;
    }
  }

  // Gaps: interior rounding holes are filled from neighbours; real gaps open
  // a mid-ocean ridge on the plate that left.
  for (let i = 0; i < C; i++) {
    if (nP[i] !== EMPTY) continue;
    // A gap is a rift only where it touches another plate; otherwise it is a
    // rounding hole inside the plate that just moved.
    const own = plate[i];
    let rift = false, e = 0, c = 0, ag = 0, ic = 0, vg = 0, n = 0;
    for (let a = 0; a < 4; a++) {
      const j = nbr[i * 4 + a];
      const pj = nP[j];
      if (pj === EMPTY) continue;
      if (pj !== own) { rift = true; break; }
      e += nE[j]; c += nC[j]; ag += nA[j]; ic += nI[j]; vg += nV[j]; n++;
    }
    nP[i] = own;
    if (rift) {
      // Continents mostly stretch (a sunken rift valley) before they tear
      // open into a new ocean.
      let cn = 0, ce = 0;
      for (let a = 0; a < 4; a++) { const j = nbr[i * 4 + a]; if (nP[j] !== EMPTY && nC[j] > 0.5) { cn++; ce += nE[j]; } }
      if (cont[i] > 0.5 && cn >= 2 && s.rng() < 0.9) { nE[i] = ce / cn - 0.25; nC[i] = 1; nA[i] = 0; nI[i] = 0; nV[i] = veg[i] * 0.5; }
      else { nE[i] = -1.6; nC[i] = 0; nA[i] = 0; nI[i] = 0; nV[i] = 0; }
    }
    else if (n) { nE[i] = e / n; nC[i] = c / n > 0.5 ? 1 : 0; nA[i] = ag / n; nI[i] = ic / n; nV[i] = vg / n; }
    else { nE[i] = elev[i]; nC[i] = cont[i]; nA[i] = age[i]; nI[i] = ice[i]; nV[i] = veg[i]; }
  }

  plate.set(nP); elev.set(nE); cont.set(nC); age.set(nA); ice.set(nI); veg.set(nV);
}

// Every few hundred steps the plates reorganise: a big plate rifts in two
// (continents break up), tiny plates are absorbed, and poles wander.
export function reorganise(s) {
  const { g, plates, plate, rng } = s;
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
      plates[id] = { axis: ax.map((x) => -x), speed: sp, acc: 0 };
      plates[big] = { axis: ax, speed: sp * (0.5 + rng() * 0.5), acc: 0 };
    }
  }

  // Wander a couple of poles so drift directions change over the ages.
  for (let n = 0; n < 2; n++) {
    const k = Math.floor(rng() * plates.length);
    if (plates[k]) plates[k].axis = norm(plates[k].axis.map((x) => x + (rng() - 0.5) * 0.8));
  }
}

function relabel(s, from, to, counts) {
  for (let i = 0; i < s.g.C; i++) if (s.plate[i] === from) s.plate[i] = to;
  counts[to] += counts[from]; counts[from] = 0;
}

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
