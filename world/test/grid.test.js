import test from "node:test";
import assert from "node:assert/strict";
import { makeGrid, cellOf, dirToFace, faceToDir } from "../sim/grid.js";

test("face coords round-trip", () => {
  for (let f = 0; f < 6; f++)
    for (const [a, b] of [[0, 0], [0.5, -0.3], [-0.9, 0.9]]) {
      const d = faceToDir(f, a, b);
      const [f2, a2, b2] = dirToFace(...d);
      assert.equal(f2, f);
      assert.ok(Math.abs(a2 - a) < 1e-9 && Math.abs(b2 - b) < 1e-9);
    }
});

test("every cell maps to itself and has 4 distinct neighbours that point back", () => {
  const g = makeGrid(16);
  for (let i = 0; i < g.C; i++) {
    assert.equal(cellOf(g, g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]), i);
    const ns = new Set();
    for (let k = 0; k < 4; k++) {
      const j = g.nbr[i * 4 + k];
      assert.notEqual(j, i);
      ns.add(j);
      const back = [0, 1, 2, 3].some((m) => g.nbr[j * 4 + m] === i);
      assert.ok(back, `neighbour ${j} of ${i} does not point back`);
    }
    assert.equal(ns.size, 4);
  }
});
