// The living world: state, one simulation step, and packing for the renderer.
// Units: elevation in km against a fixed datum; sea level `sea` moves with ice.
// Temperature and moisture are 0..1, as in AOS2's climate model.
import { makeGrid, packAtlas, cellOf } from "./grid.js";
import { stepPlates, reorganise, riftContinent, newPlate, randomAxis, growPlates, suture, aimPoles, initPlates, writeBack, rebase, REBASE } from "./plates.js";
import { climateFamily, PALETTE } from "./biome.js";

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth random field on the sphere: a sum of random plane waves.
function waves(rng, count, fmin, fmax) {
  const w = [];
  for (let n = 0; n < count; n++) {
    const k = randomAxis(rng), f = fmin + rng() * (fmax - fmin);
    w.push([k[0] * f, k[1] * f, k[2] * f, rng() * 6.283, 1 / Math.sqrt(f)]);
  }
  return (x, y, z) => {
    let s = 0, a = 0;
    for (const [kx, ky, kz, ph, amp] of w) { s += Math.sin(kx * x + ky * y + kz * z + ph) * amp; a += amp; }
    return s / a;
  };
}

export const YEARS_PER_STEP = 1e6;

export function createWorld(seed = 1, N = 80) {
  const rng = mulberry32(seed);
  const g = makeGrid(N);
  const C = g.C;
  const F = () => new Float32Array(C);
  const s = {
    g, rng, seed, step: 0,
    cellAngle: Math.PI / 2 / N,
    plate: new Uint8Array(C), elev: F(), cont: F(), age: F(), ox: F(), oy: F(), oz: F(), oro: F(),
    temp: F(), moist: F(), ice: F(), veg: F(),
    tmpPlate: new Uint8Array(C), tmpA: F(), tmpB: F(), tmpC: F(), tmpD: F(), tmpE: F(),
    upwind: new Int32Array(C), mEff: F(), wobble: F(), wet: F(),
    sea: 0, landFrac: 0, iceFrac: 0, globalT: 0,
    nextReorg: 250, plates: [],
  };

  // Continents first: 5-8 separate landmasses of mixed size. Each grows
  // from its own centre inside its share of the globe (a weighted Voronoi
  // region, warped so coasts wander), with an ocean channel along every
  // region border so they start apart. Together ~36-40% of the surface.
  const P = 9 + Math.floor(rng() * 3);
  for (let k = 0; k < P; k++) s.plates.push(newPlate(rng, s.cellAngle));
  const K = 5 + Math.floor(rng() * 4);
  const centres = [], weights = [];
  for (let tries = 0; centres.length < K && tries < 2000; tries++) {
    const c = randomAxis(rng);
    if (centres.every((q) => q[0] * c[0] + q[1] * c[1] + q[2] * c[2] < Math.cos(0.75))) {
      centres.push(c); weights.push(0.6 + rng() * 0.9);
    }
  }
  const warp = [waves(rng, 12, 1.5, 4), waves(rng, 12, 1.5, 4), waves(rng, 12, 1.5, 4)];
  const shape = waves(rng, 24, 2.5, 8);
  const detail = waves(rng, 40, 6, 18);
  const warpAmt = 0.3 + rng() * 0.25;
  const cv = new Float32Array(C);
  for (let i = 0; i < C; i++) {
    let x = g.pos[i * 3], y = g.pos[i * 3 + 1], z = g.pos[i * 3 + 2];
    const wx = x + warp[0](x, y, z) * warpAmt, wy = y + warp[1](x, y, z) * warpAmt, wz = z + warp[2](x, y, z) * warpAmt;
    const wl = Math.hypot(wx, wy, wz);
    let b1 = Infinity, b2 = Infinity;
    for (let k = 0; k < centres.length; k++) {
      const c = centres[k];
      const a = Math.acos(Math.max(-1, Math.min(1, (wx * c[0] + wy * c[1] + wz * c[2]) / wl))) / weights[k];
      if (a < b1) { b2 = b1; b1 = a; } else if (a < b2) b2 = a;
    }
    // High near a centre, ragged at the edge; forced down near a border.
    const v = -b1 + shape(x, y, z) * 0.35;
    cv[i] = b2 - b1 < 0.12 ? v - 2 : v;
  }
  const landShare = 0.36 + rng() * 0.04;
  const sorted = Float32Array.from(cv).sort();
  const thr = sorted[Math.floor(C * (1 - landShare))];
  for (let i = 0; i < C; i++) {
    const x = g.pos[i * 3], y = g.pos[i * 3 + 1], z = g.pos[i * 3 + 2];
    const d = detail(x, y, z);
    if (cv[i] > thr) {
      s.cont[i] = 1;
      s.elev[i] = 0.25 + (cv[i] - thr) * 2.2 + d * 0.5;
    } else {
      s.cont[i] = 0;
      s.age[i] = 160;
      s.elev[i] = -4.2 + d * 0.3;
    }
    s.moist[i] = 0.5;
  }
  floodSpecks(s, 0.002);
  // Then plates grow out from seeds; crossing continent is costly, so plate
  // borders mostly settle in the oceans, though big continents can straddle two.
  // Climate wobble: bends biome borders off the lines of latitude.
  const wob = waves(rng, 20, 2, 7);
  for (let i = 0; i < C; i++) s.wobble[i] = wob(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]) * 0.09;
  // Broad wet and dry provinces, so forests and deserts sprawl.
  const wetf = waves(rng, 14, 1.5, 4);
  for (let i = 0; i < C; i++) s.wet[i] = wetf(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]) * 0.38;
  growPlates(s, P, rng);
  suture(s);
  aimPoles(s);
  for (let i = 0; i < C; i++) { s.ox[i] = g.pos[i * 3]; s.oy[i] = g.pos[i * 3 + 1]; s.oz[i] = g.pos[i * 3 + 2]; }
  s.strainField = [waves(rng, 8, 2, 5), waves(rng, 8, 2, 5), waves(rng, 8, 2, 5)];
  initPlates(s);
  // Coastal character, laid out on the crust: where it is low the shore
  // drowns into gulfs and bays, where it is high headlands stand. Its own
  // generator, so existing seeds keep their continents.
  s.coastField = waves(mulberry32(seed ^ 0x5bd1e995), 16, 5, 16);

  // Prevailing winds by latitude band: trades and polar easterlies blow
  // west, the mid-latitude westerlies blow east. Moisture comes from upwind.
  const da = s.cellAngle * 1.6;
  for (let i = 0; i < C; i++) {
    const x = g.pos[i * 3], y = g.pos[i * 3 + 1], z = g.pos[i * 3 + 2];
    let ex = z, ez = -x;
    const el = Math.hypot(ex, ez);
    if (el < 1e-4) { s.upwind[i] = i; continue; }
    ex /= el; ez /= el;
    const L = Math.abs(g.lat[i]);
    const dir = L < 0.52 || L > 1.05 ? 1 : -1; // upwind side: east for easterlies
    s.upwind[i] = cellOf(g, x + ex * da * dir, y, z + ez * da * dir);
  }

  for (let n = 0; n < 40; n++) climate(s);
  return s;
}

// Sink any starting islet smaller than frac of the globe: land comes in
// proper landmasses, not specks.
function floodSpecks(s, frac) {
  const { C, nbr } = s.g, cont = s.cont, seen = new Uint8Array(C), st = [], members = [];
  for (let i0 = 0; i0 < C; i0++) {
    if (seen[i0] || cont[i0] <= 0.5) continue;
    st.push(i0); seen[i0] = 1; members.length = 0;
    while (st.length) {
      const i = st.pop(); members.push(i);
      for (let a = 0; a < 4; a++) { const j = nbr[i * 4 + a]; if (!seen[j] && cont[j] > 0.5) { seen[j] = 1; st.push(j); } }
    }
    if (members.length >= C * frac) continue;
    for (const i of members) { cont[i] = 0; s.age[i] = 160; s.elev[i] = -4.2; }
  }
}

function landFraction(s) {
  let n = 0;
  for (let i = 0; i < s.g.C; i++) if (s.elev[i] > s.sea) n++;
  return n / s.g.C;
}

// Global temperature: orbital-style cycles (ice ages) over a slow
// hothouse/icehouse swing. Compressed so they are visible in a minute.
function globalTemp(step) {
  const t = step;
  return 0.07 * Math.sin((t / 260) * 6.283) + 0.045 * Math.sin((t / 97) * 6.283 + 1) +
    0.025 * Math.sin((t / 41) * 6.283 + 2) + 0.05 * Math.sin((t / 1900) * 6.283 + 4);
}

function climate(s) {
  const { g, elev, temp, moist, ice, mEff, upwind } = s;
  const { C, nbr, lat } = g;
  const sea = s.sea;
  s.globalT = globalTemp(s.step);
  for (let i = 0; i < C; i++) {
    const h = elev[i] - sea;
    const L = lat[i];
    let t = Math.pow(Math.cos(L), 1.5) * 1.05 - 0.04 + s.wobble[i] - Math.max(0, h) * 0.085 + s.globalT;
    if (h <= 0) t = t * 0.85 + 0.07; // oceans moderate
    if (ice[i] > 0.4) t -= 0.04;     // ice reflects sunlight
    temp[i] = t < 0 ? 0 : t > 1 ? 1 : t;

    let m;
    if (h <= 0) m = 1;
    else {
      const u = upwind[i];
      m = moist[u] * 0.968 - Math.max(0, elev[i] - elev[u]) * 0.22;
      let nb = 0;
      for (let a = 0; a < 4; a++) nb += moist[nbr[i * 4 + a]];
      m = m * 0.75 + nb * 0.0625;
    }
    moist[i] = m < 0 ? 0 : m > 1 ? 1 : m;
    const A = Math.abs(L);
    let me = s.wet[i] + moist[i] * (1 - 0.38 * Math.exp(-(((A - 0.47) / 0.15) ** 2))) + 0.22 * Math.exp(-((L / 0.16) ** 2));
    mEff[i] = me < 0 ? 0 : me > 1 ? 1 : me;
  }
}

function surface(s) {
  const { g, elev, cont, age, ice, veg, temp, mEff } = s;
  const { C, nbr } = g;
  const sea = s.sea;
  const E = s.tmpA;

  // Continents hold together, Game of Life style: a lone speck of crust
  // sinks, a hole ringed by continent fills in. Coves surrounded on two
  // sides accrete new crust when collisions have eaten too much.
  const K = s.tmpE;
  K.set(cont);
  let contCells = 0;
  for (let i = 0; i < C; i++) if (K[i] > 0.5) contCells++;
  const accrete = Math.max(0, 0.34 * C - contCells) / (C * 0.04) * 0.2;
  for (let i = 0; i < C; i++) {
    let n = 0, ne = 0;
    for (let a = 0; a < 4; a++) { const j = nbr[i * 4 + a]; if (K[j] > 0.5) { n++; ne += elev[j]; } }
    if (K[i] > 0.5) {
      if (n === 0 || (n === 1 && s.rng() < 0.15)) { cont[i] = 0; age[i] = 60; elev[i] = Math.min(elev[i], sea - 0.9); }
    } else if (n === 4 || (n >= 2 && s.rng() < accrete)) {
      cont[i] = 1; elev[i] = Math.max(elev[i], n === 4 ? ne / n : sea + 0.1 + s.rng() * 0.2);
    }
  }
  E.set(elev);
  for (let i = 0; i < C; i++) {
    const h = elev[i];
    const isCont = cont[i] > 0.5;
    // Land and sea floor weather separately: a coast is a shelf, not a
    // slope down to the abyss.
    let lap = 0, shelf = false;
    for (let a = 0; a < 4; a++) {
      const j = nbr[i * 4 + a];
      if (isCont) lap += (cont[j] > 0.5 ? E[j] : Math.max(E[j], sea - 0.4)) - h;
      else if (cont[j] > 0.5) shelf = true;
      else lap += E[j] - h;
    }
    let e = h;
    if (isCont) {
      // Rain and frost wear land down; high peaks faster.
      e += lap * (h > sea ? 0.022 : 0.02);
      // Shorelines wander: ground next to the sea settles toward a height
      // set by the crust's coastal field, so straight runs of coast break
      // into drowned gulfs and standing headlands that travel with the plate.
      let wet = false;
      for (let a = 0; a < 4; a++) if (E[nbr[i * 4 + a]] <= sea) { wet = true; break; }
      if (wet) {
        const cf = s.coastField(s.ox[i], s.oy[i], s.oz[i]);
        e += (sea + 0.6 + 2.0 * cf - e) * 0.04;
      }
      e += (0.7 - e) * (e > 1.8 ? 0.0025 : 0.004);
      if (e > 9) e = 9;
    } else {
      age[i] += 1;
      e += lap * 0.015;
      const target = shelf ? -0.7 : -1.6 - 3.0 * Math.min(1, Math.sqrt(age[i] / 160));
      e += (target - e) * 0.05;
      if (e > sea + 0.05) cont[i] = 1; // islands that reach air become land
    }
    elev[i] = e;
  }

  // Keep the planet from drowning or drying out: continents rise or settle.
  s.landFrac = landFraction(s);
  const push = s.landFrac < 0.35 ? 0.02 : s.landFrac > 0.46 ? -0.012 : 0;
  if (push) for (let i = 0; i < C; i++) if (cont[i] > 0.5) elev[i] += push;
  // Collisions destroy crust (only one of two overlapping slabs survives),
  // so when land runs short the margins grow: sea floor along a continent's
  // edge is now and then added onto it, as real continents grow at their
  // margins. This keeps land near its share instead of wasting away.
  if (s.landFrac < 0.37) {
    const nbr = s.g.nbr, rate = (0.37 - s.landFrac) * 0.5;
    for (let i = 0; i < C; i++) {
      if (cont[i] > 0.5 || s.rng() > rate) continue;
      for (let a = 0; a < 4; a++) if (cont[nbr[i * 4 + a]] > 0.5) { cont[i] = 1; elev[i] = Math.max(elev[i], s.sea + 0.15); break; }
    }
  }

  // Ice sheets grow in the cold, melt in the warm, and creep outward.
  const I = s.tmpB;
  I.set(ice);
  let vol = 0, iceCells = 0, seaIceCells = 0;
  for (let i = 0; i < C; i++) {
    if (elev[i] <= sea) {
      // Sea ice and ice shelves: freeze over cold ocean, fed by glaciers
      // flowing off the land; they float, so they don't move sea level.
      const t = temp[i];
      let v = I[i];
      if (t < 0.2) v += 0.025 * ((0.2 - t) / 0.2);
      else v -= 0.06 * ((t - 0.2) / 0.2) + 0.004;
      let flow = 0;
      for (let a = 0; a < 4; a++) flow += I[nbr[i * 4 + a]] - I[i];
      v += flow * 0.05;
      v = v < 0 ? 0 : v > 1.2 ? 1.2 : v;
      ice[i] = v;
      if (v > 0.05) seaIceCells++;
      continue;
    }
    const t = temp[i];
    let v = I[i];
    if (t < 0.3) v += 0.035 * ((0.3 - t) / 0.3) * (0.25 + mEff[i]);
    else v -= 0.05 * ((t - 0.3) / 0.3) + 0.002;
    let flow = 0;
    for (let a = 0; a < 4; a++) flow += I[nbr[i * 4 + a]] - I[i];
    v += flow * 0.06;
    v = v < 0 ? 0 : v > 3 ? 3 : v;
    ice[i] = v;
    vol += v;
    if (v > 0.05) iceCells++;
  }
  s.iceFrac = iceCells / C;
  s.seaIceFrac = seaIceCells / C;
  // Water locked in ice comes out of the sea.
  const target = 0.05 - (vol / C) * 1.6;
  s.sea += (target - s.sea) * 0.08;

  // Life: spreads from neighbours into suitable ground, dies back where the
  // climate turns. Bare new land greens over from its edges.
  const V = s.tmpC;
  V.set(veg);
  for (let i = 0; i < C; i++) {
    if (elev[i] <= sea || ice[i] > 0.15) { veg[i] = V[i] * 0.6; continue; }
    const t = temp[i], m = mEff[i];
    const suit = sstep(0.14, 0.4, t) * sstep(0.05, 0.42, m) * (1 - sstep(3.0, 4.5, elev[i] - sea));
    let nb = 0;
    for (let a = 0; a < 4; a++) nb += V[nbr[i * 4 + a]];
    let v = V[i];
    v += 0.12 * (0.01 + nb * 0.25) * suit * (1 - v);
    v -= 0.04 * (1 - suit) * v;
    veg[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    s.oro[i] *= 0.997; // old ranges slowly wear smooth
  }
}

function sstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function step(s) {
  stepPlates(s);
  surface(s);
  climate(s);
  writeBack(s);
  s.step++;
  // Rebase often (keeps motion exact) but weld collided continents only
  // every ~200 steps, so ranges keep rising while they converge.
  // A fresh rift is left alone for a while, or the halves (still touching)
  // would be welded straight back together.
  if (s.step % REBASE === 0) {
    if (s.step % (REBASE * 8) === 0 && s.step - (s.riftAt ?? -1e9) > 150) suture(s);
    // A big continent on one plate doesn't stay whole for long.
    if (s.step - (s.riftAt ?? -1e9) > 120) riftContinent(s);
    rebase(s);
  }
  if (s.step >= s.nextReorg) {
    reorganise(s);
    s.nextReorg = s.step + 150 + Math.floor(s.rng() * 250);
  }
}

// Two atlases for the renderer:
//   A = [height above sea (km), temperature, moisture, ice (km)]
//   B = [r, g, b, vegetation]
export function pack(s, outA, outB, outC, outD) {
  const { g, elev, temp, mEff, ice, veg } = s;
  const C = g.C;
  const h = s.tmpA, r = s.tmpB, gg = s.tmpC, b = s.tmpD;
  for (let i = 0; i < C; i++) {
    h[i] = elev[i] - s.sea;
    // Average a few nearby climates so biome borders blend, not snap.
    let cr = 0, cg = 0, cb = 0;
    for (const [dt, dm] of JIT) {
      const c = cellColour(h[i], temp[i] + dt, mEff[i] + dm, veg[i]);
      cr += c[0]; cg += c[1]; cb += c[2];
    }
    r[i] = cr / JIT.length; gg[i] = cg / JIT.length; b[i] = cb / JIT.length;
  }
  packAtlas(g, [h, temp, mEff, ice], outA);
  const v = s.tmpE;
  v.set(veg);
  packAtlas(g, [r, gg, b, v], outB);
  //   C = [crust birth position xyz, mountain building]
  if (outC) packAtlas(g, [s.ox, s.oy, s.oz, s.oro], outC);
  //   D = [plate tint rgb, tectonic heat] for the plate view
  if (outD) packPlates(s, outD);
}

// Tectonic heat: how hard neighbouring plates grind against or pull away
// from each other at their boundaries (relative surface velocity), plus the
// mountain building the sim has recorded, spread a couple of cells so belts
// read as bands. Each plate gets its own muted tint underneath.
function packPlates(s, out) {
  const { g, plate, plates } = s;
  const { C, nbr, pos } = g;
  const heat = s.tmpA, tmp = s.tmpB, pr = s.tmpC, pg = s.tmpD, pb = s.tmpE;
  const vmax = 0.64 * s.cellAngle; // two of the fastest plates head-on
  for (let i = 0; i < C; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const P = plates[plate[i]];
    let act = 0;
    if (P) {
      for (let a = 0; a < 4; a++) {
        const j = nbr[i * 4 + a], Q = plates[plate[j]];
        if (!Q || plate[j] === plate[i]) continue;
        // Surface velocity of each plate here: speed * (axis x p).
        const [ax, ay, az] = P.axis, [bx, by, bz] = Q.axis;
        const vx = P.speed * (ay * z - az * y) - Q.speed * (by * z - bz * y);
        const vy = P.speed * (az * x - ax * z) - Q.speed * (bz * x - bx * z);
        const vz = P.speed * (ax * y - ay * x) - Q.speed * (bx * y - by * x);
        act = Math.max(act, 0.35 + 0.65 * Math.min(1, Math.hypot(vx, vy, vz) / vmax));
      }
    }
    // Old ranges stay a dim violet; only live boundaries burn bright.
    heat[i] = Math.max(act, 0.3 * Math.min(1, s.oro[i] * 1.6));
    // A muted tint per plate, spread around the colour wheel.
    const hue = ((plate[i] * 0.618034) % 1) * 6;
    const c = [0, 0, 0];
    for (let k = 0; k < 3; k++) { const d = Math.abs(((hue - k * 2 + 9) % 6) - 3); c[k] = Math.min(1, Math.max(0, d - 1)); }
    pr[i] = 0.08 + 0.22 * c[0]; pg[i] = 0.08 + 0.22 * c[1]; pb[i] = 0.1 + 0.22 * c[2];
  }
  // Spread the boundaries into bands that fade with distance.
  for (let pass = 0; pass < 3; pass++) {
    tmp.set(heat);
    for (let i = 0; i < C; i++) {
      let m = tmp[i];
      for (let a = 0; a < 4; a++) m = Math.max(m, tmp[nbr[i * 4 + a]] * 0.62);
      heat[i] = m;
    }
  }
  packAtlas(g, [pr, pg, pb, heat], out);
}

const JIT = [[-0.05, -0.05], [0.05, -0.05], [-0.05, 0.05], [0.05, 0.05], [0, 0]];
const tmpC = [0, 0, 0];
export function cellColour(h, t, m, v) {
  if (h <= 0) return mix(PALETTE.sand, PALETTE.rock, Math.min(1, -h / 2), tmpC);
  let bare;
  if (h < 0.08) bare = PALETTE.sand;
  else if (t > 0.5 && m < 0.35) bare = PALETTE.desert;
  else if (t < 0.24) bare = PALETTE.tundra;
  else bare = PALETTE.rock;
  const life = PALETTE[climateFamily(t, m)];
  const c = mix(bare, life, Math.min(1, v * 1.15), tmpC);
  if (h > 2.6) mix(c, PALETTE.mountain, Math.min(1, (h - 2.6) / 1.2) * (1 - v * 0.6), c);
  return c;
}

function mix(a, b, k, out) {
  out[0] = a[0] + (b[0] - a[0]) * k;
  out[1] = a[1] + (b[1] - a[1]) * k;
  out[2] = a[2] + (b[2] - a[2]) * k;
  return out;
}
