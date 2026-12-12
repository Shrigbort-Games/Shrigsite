/* Valleys cut by running water, into the land's height (levelize.js).

   The generated elevation and the ranges give the land its large shape, but
   on their own every hill is a smooth swell: nothing has drained off them.
   Real ground is shaped by where its water goes. This pass works that out
   and cuts the ground to match, on a coarse copy of the heights (one sample
   every CELL world units), then adds the change back onto every cell:

     1. Water runs downhill from every cell to the sea. Hollows with no way
        out are routed over their lowest rim, as a lake would spill.
     2. Each cell drains the area upstream of it.
     3. Each stream bed is cut down to a graded profile: it rises from the
        sea at a slope that falls with the area it drains, so a big river
        runs nearly level and a gully on a ridge is steep. Ground already
        below the profile is left alone; nothing is raised.
     4. A slope never stands steeper than its material's angle of repose
        over the cell it drains to. The ground beside a cut drains into it,
        so on the next pass it is cut back too: each cut opens into a V with
        walls of loose soil or bare rock.

   Repeated a few times, since a cut moves where the water goes. The change
   is softened over one coarse sample before it is added, so the eight
   directions water can take on a grid do not show as straight facets. Pure typed
   array code, like levelize.js. */
import { MATERIAL, WATER } from "./relief.js";

// World units between the coarse samples.
export const CELL = 8;
// The bed slope of a stream draining REF_AREA square units, and how fast it
// falls as the area grows (slope ~ area^-CONCAVITY, as real rivers have).
export const BED_SLOPE = 0.45;
export const REF_AREA = 256;
export const CONCAVITY = 0.45;
export const PASSES = 4;

// Per material (relief.js MATERIAL order): how readily its beds cut (the
// bed slope is divided by it) and the steepest slope it stands at.
// soil, rock, sand, snow, forest, wetland, badlands, built
const CUTS = [1.0, 0.7, 0.25, 0.45, 0.9, 0.0, 1.4, 0.1];
const REPOSE = [0.45, 1.1, 0.3, 0.6, 0.5, 0.15, 0.8, 0.3];

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

/* A binary min-heap of cell ids keyed by height, in typed arrays. */
function makeHeap(capacity) {
  const ids = new Int32Array(capacity);
  const keys = new Float32Array(capacity);
  let n = 0;
  return {
    get size() { return n; },
    push(id, key) {
      let i = n++;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (keys[parent] <= key) break;
        ids[i] = ids[parent];
        keys[i] = keys[parent];
        i = parent;
      }
      ids[i] = id;
      keys[i] = key;
    },
    pop() {
      const top = ids[0];
      n--;
      if (n > 0) {
        const id = ids[n];
        const key = keys[n];
        let i = 0;
        for (;;) {
          let child = 2 * i + 1;
          if (child >= n) break;
          if (child + 1 < n && keys[child + 1] < keys[child]) child++;
          if (keys[child] >= key) break;
          ids[i] = ids[child];
          keys[i] = keys[child];
          i = child;
        }
        ids[i] = id;
        keys[i] = key;
      }
      return top;
    },
  };
}

/* One pass over the coarse grid `h` (w x hgt), outlets flagged in `outlet`.
   `cut` and `repose` per cell. Changes `h` in place. */
function carve(h, w, hgt, outlet, cut, repose, cell, scratch) {
  const size = w * hgt;
  const { filled, order, receiver, rdist, area, heap } = scratch;
  const eps = 1e-4 * cell;

  // 1. Priority flood from the outlets: the order water is reached in, and
  // a surface with every hollow filled to its spill point, to route over.
  const seen = new Uint8Array(size);
  let count = 0;
  for (let i = 0; i < size; i++) {
    if (!outlet[i]) continue;
    filled[i] = h[i];
    seen[i] = 1;
    heap.push(i, h[i]);
  }
  while (heap.size) {
    const at = heap.pop();
    order[count++] = at;
    const x = at % w;
    const y = (at - x) / w;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= hgt) continue;
      const n = ny * w + nx;
      if (seen[n]) continue;
      seen[n] = 1;
      filled[n] = Math.max(h[n], filled[at] + eps);
      heap.push(n, filled[n]);
    }
  }

  // Each cell drains to its steepest neighbour down the filled surface.
  for (let o = 0; o < count; o++) {
    const at = order[o];
    receiver[at] = at;
    if (outlet[at]) continue;
    const x = at % w;
    const y = (at - x) / w;
    let best = 0;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= hgt) continue;
      const n = ny * w + nx;
      const drop = (filled[at] - filled[n]) / DIST[k];
      if (drop > best) { best = drop; receiver[at] = n; rdist[at] = DIST[k] * cell; }
    }
  }

  // 2. The area each cell drains, gathered from the top of every slope down.
  const cellArea = cell * cell;
  for (let i = 0; i < size; i++) area[i] = cellArea;
  for (let o = count - 1; o >= 0; o--) {
    const at = order[o];
    const r = receiver[at];
    if (r !== at) area[r] += area[at];
  }

  // 3. Beds cut to the graded profile, from the sea upstream.
  for (let o = 0; o < count; o++) {
    const at = order[o];
    const r = receiver[at];
    if (r === at || cut[at] <= 0) continue;
    const slope = (BED_SLOPE / cut[at]) * Math.pow(area[at] / REF_AREA, -CONCAVITY);
    const bed = h[r] + Math.min(slope, repose[at]) * rdist[at];
    if (bed < h[at]) h[at] = bed;
  }

}

/* The change erosion makes, on the coarse grid levelize.js coarseField
   reads: one sample every `factor` cells, at (cx * factor, cy * factor).
   `world` is the land's drawn height, `kind` each cell's material or water
   kind. Returns { delta, cw, ch, factor }. */
export function erosionDelta(world, kind, width, height, step) {
  const factor = Math.max(1, Math.round(CELL / step));
  const cell = factor * step;
  const cw = Math.ceil((width - 1) / factor) + 1;
  const ch = Math.ceil((height - 1) / factor) + 1;
  const size = cw * ch;
  const h = new Float32Array(size);
  const outlet = new Uint8Array(size);
  const cut = new Float32Array(size);
  const repose = new Float32Array(size);
  const half = factor >> 1;

  // Each sample the mean of the cells round it; sea where most of them are.
  let anyOutlet = false;
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      const s = cy * cw + cx;
      let sum = 0;
      let land = 0;
      let sea = 0;
      let cuts = 0;
      let rest = 0;
      const y0 = Math.max(0, cy * factor - half);
      const y1 = Math.min(height - 1, cy * factor + half);
      const x0 = Math.max(0, cx * factor - half);
      const x1 = Math.min(width - 1, cx * factor + half);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * width + x;
          const k = kind[i];
          if (k >= WATER.sea) {
            if (k === WATER.sea) sea++;
            // Rivers and lakes are ground water drains to: soft, low.
            else { sum += world[i]; land++; cuts += 1.0; rest += REPOSE[MATERIAL.soil]; }
            continue;
          }
          sum += world[i];
          land++;
          cuts += CUTS[k] ?? 1;
          rest += REPOSE[k] ?? 0.5;
        }
      }
      if (sea >= land) {
        outlet[s] = 1;
        anyOutlet = true;
        h[s] = 0;
        cut[s] = 0;
        repose[s] = 1;
      } else {
        h[s] = sum / land;
        cut[s] = cuts / land;
        repose[s] = rest / land;
      }
    }
  }
  // A window with no sea in it drains off its edges.
  if (!anyOutlet) {
    for (let cx = 0; cx < cw; cx++) { outlet[cx] = 1; outlet[(ch - 1) * cw + cx] = 1; }
    for (let cy = 0; cy < ch; cy++) { outlet[cy * cw] = 1; outlet[cy * cw + cw - 1] = 1; }
  }

  const before = new Float32Array(h);
  const scratch = {
    filled: new Float32Array(size),
    order: new Int32Array(size),
    receiver: new Int32Array(size),
    rdist: new Float32Array(size),
    area: new Float32Array(size),
    heap: makeHeap(size),
  };
  for (let pass = 0; pass < PASSES; pass++) carve(h, cw, ch, outlet, cut, repose, cell, scratch);

  const raw = scratch.filled;
  for (let i = 0; i < size; i++) raw[i] = outlet[i] ? 0 : h[i] - before[i];
  const delta = before;
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      const s = cy * cw + cx;
      if (outlet[s]) { delta[s] = 0; continue; }
      let sum = 0;
      let weight = 0;
      for (let j = Math.max(0, cy - 1); j <= Math.min(ch - 1, cy + 1); j++) {
        for (let k = Math.max(0, cx - 1); k <= Math.min(cw - 1, cx + 1); k++) {
          const wgt = (j === cy ? 2 : 1) * (k === cx ? 2 : 1);
          sum += raw[j * cw + k] * wgt;
          weight += wgt;
        }
      }
      delta[s] = sum / weight;
    }
  }
  return { delta, cw, ch, factor };
}
