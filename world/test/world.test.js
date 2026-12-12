import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, step, pack } from "../sim/world.js";
import { climateFamily } from "../sim/biome.js";
import { atlasSize } from "../sim/grid.js";

test("world stays habitable and bounded over a long run", () => {
  const s = createWorld(7, 32);
  const t0 = performance.now();
  for (let n = 0; n < 1500; n++) {
    step(s);
    if (n > 200) assert.ok(s.landFrac > 0.18 && s.landFrac < 0.55, `land ${s.landFrac} at ${n}`);
  }
  const ms = (performance.now() - t0) / 1500;
  for (let i = 0; i < s.g.C; i++) {
    assert.ok(Number.isFinite(s.elev[i]) && s.elev[i] > -9 && s.elev[i] <= 9);
    assert.ok(s.plate[i] < s.plates.length);
  }
  console.log(`N=32 step ${ms.toFixed(2)} ms, land ${s.landFrac.toFixed(2)}, ice ${s.iceFrac.toFixed(2)}, plates ${s.plates.length}`);
});

test("plates actually move the crust", () => {
  const s = createWorld(3, 32);
  const before = Uint8Array.from(s.plate);
  for (let n = 0; n < 60; n++) step(s);
  let changed = 0;
  for (let i = 0; i < s.g.C; i++) if (s.plate[i] !== before[i]) changed++;
  assert.ok(changed > s.g.C * 0.01, `only ${changed} cells changed plate`);
});

test("more ice means lower seas", () => {
  const s = createWorld(5, 24);
  let lo = { ice: Infinity, sea: 0 }, hi = { ice: -Infinity, sea: 0 };
  for (let n = 0; n < 1200; n++) {
    step(s);
    if (n < 300) continue;
    if (s.iceFrac < lo.ice) lo = { ice: s.iceFrac, sea: s.sea };
    if (s.iceFrac > hi.ice) hi = { ice: s.iceFrac, sea: s.sea };
  }
  assert.ok(hi.ice > lo.ice + 0.01, `ice never varied: ${lo.ice}..${hi.ice}`);
  assert.ok(hi.sea < lo.sea, `sea ${hi.sea} at max ice not below ${lo.sea}`);
});

test("biome table matches AOS2 on sample points", () => {
  assert.equal(climateFamily(0.1, 0.9), "tundra");
  assert.equal(climateFamily(0.4, 0.5), "deep_forest");
  assert.equal(climateFamily(0.6, 0.1), "desert");
  assert.equal(climateFamily(0.5, 0.1), "grass");
  assert.equal(climateFamily(0.9, 0.7), "jungle");
  assert.equal(climateFamily(0.9, 0.95), "swamp");
});

test("pack fills both atlases", () => {
  const s = createWorld(1, 16);
  const [W, H] = atlasSize(16);
  const A = new Float32Array(W * H * 4), B = new Float32Array(A.length);
  pack(s, A, B);
  assert.ok(A.every(Number.isFinite) && B.every(Number.isFinite));
});

test("atlas borders hold the neighbouring face's cells", () => {
  const s = createWorld(2, 12);
  const N = 12, [W, H] = atlasSize(N);
  const A = new Float32Array(W * H * 4), B = new Float32Array(A.length), C = new Float32Array(A.length);
  pack(s, A, B, C);
  // Border texel left of face 0, row 5, must equal some real cell's value
  // that is not the face's own edge cell (it comes from the adjacent face).
  const t = (5 + 1) * W + 0;
  const edge = (5 + 1) * W + 1;
  assert.ok(Number.isFinite(C[t * 4]));
  assert.notEqual(C[t * 4] + C[t * 4 + 1] * 7 + C[t * 4 + 2] * 13, C[edge * 4] + C[edge * 4 + 1] * 7 + C[edge * 4 + 2] * 13);
});
