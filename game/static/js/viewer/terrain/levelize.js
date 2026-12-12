/* Turns a window's raw elevation/biome planes into the height the terrain
   surface is drawn at, one number per cell.

   The surface is one continuous mesh with a vertex at every cell's centre
   (mesh.js), so heights are kept as fractions of a level, never rounded to
   whole steps: a rounded height is a staircase, whatever draws it.

   What the pass adds to the generated elevation, in order:
     1. a light blur, so the elevation's byte steps do not show as terraces;
     2. the land kept above the sea, and the sea floor shelving away from the
        shore (the map stores no depth under the sea, only "ocean");
     3. each material's own shape and the gullies water cuts down slopes
        (relief.js), faded out on the shore so beaches stay smooth;
     4. lakes laid flat and rivers set into channels.

   Pure: typed arrays in, typed arrays out, no DOM, no WebGL, no three.js. It
   runs in a worker (levelize.worker.js) and is unit-tested in node. */
import { MATERIAL, WATER, materialShape, rangeHeight, ranges, erodibility, terrace } from "./relief.js";
import { erosionDelta } from "./erode.js";

// The level count is still the map's iso_height (raised for tall worlds by
// levelsFor): heightPerLevel divides the drawn relief by it, so it sets how
// many units one level is, not how finely the surface is cut.
export const MIN_LEVELS = 4;

export function levelCount(isoHeight) {
  return Math.max(MIN_LEVELS, Math.round(isoHeight));
}

// Drawn world units. The lowest land stands this far above the sea.
export const LAND_FLOOR = 0.3;
// The sea floor: this deep right at the shore, falling this much per unit
// out from it, and never deeper than SHELF_MAX (the open sea, which the sea
// plane draws on its own).
export const SHELF_DROP = 0.5;
export const SHELF_SLOPE = 0.22;
export const SHELF_MAX = 6;
// World units: the generated elevation is smoothed over about this radius.
export const BASE_BLUR = 18;
// World units: the longest gully the shader draws (terrain.glsl.js
// gullies). Gullies are shading, not geometry: the ground's shape is the
// generated elevation and the ranges, and what stands on it stands there.
export const GULLY_WAVE = 128;
// Material shapes fade in over this much height above the lowest land, so
// a beach is a smooth run down into the water.
export const SHORE_FADE = 2.5;
// A river runs this far below the lowest bank beside it; a lake lies this
// far below its outlet.
export const RIVER_CUT = 0.15;
// World units: the ranges and material shapes ease out over this distance
// toward a river, so its banks slope down to it.
export const RIVER_VALLEY = 40;
export const LAKE_CUT = 0.25;

/* Separable 3x3 box blur with in-bounds averaging. `out` and `scratch`,
   when given, are reused rather than allocated: on a large map each plane
   is tens of megabytes, and the pass must not hold a dozen at once. */
export function boxBlur3(source, width, height, out = null, scratch = null) {
  const horizontal = scratch ?? new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const low = Math.max(0, x - 1);
      const high = Math.min(width - 1, x + 1);
      let sum = 0;
      for (let k = low; k <= high; k++) sum += source[row + k];
      horizontal[row + x] = sum / (high - low + 1);
    }
  }
  const blurred = out ?? new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const low = Math.max(0, y - 1);
    const high = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = low; k <= high; k++) sum += horizontal[k * width + x];
      blurred[y * width + x] = sum / (high - low + 1);
    }
  }
  return blurred;
}

/* Box blur of any radius, by running sums along each axis; three passes
   come close to a Gaussian. `out` may be `source`. */
export function boxBlur(source, width, height, radius, out, scratch) {
  const row = scratch;
  for (let y = 0; y < height; y++) {
    const base = y * width;
    let sum = 0;
    let count = 0;
    for (let x = 0; x < Math.min(width, radius); x++) { sum += source[base + x]; count++; }
    for (let x = 0; x < width; x++) {
      const add = x + radius;
      const drop = x - radius - 1;
      if (add < width) { sum += source[base + add]; count++; }
      if (drop >= 0) { sum -= source[base + drop]; count--; }
      row[base + x] = sum / count;
    }
  }
  // Down the columns a whole row at a time, so memory is read in order.
  const sums = new Float64Array(width);
  let count = 0;
  for (let y = 0; y < Math.min(height, radius); y++) {
    for (let x = 0; x < width; x++) sums[x] += row[y * width + x];
    count++;
  }
  for (let y = 0; y < height; y++) {
    const add = y + radius;
    const drop = y - radius - 1;
    if (add < height) {
      for (let x = 0; x < width; x++) sums[x] += row[add * width + x];
      count++;
    }
    if (drop >= 0) {
      for (let x = 0; x < width; x++) sums[x] -= row[drop * width + x];
      count--;
    }
    const base = y * width;
    for (let x = 0; x < width; x++) out[base + x] = sums[x] / count;
  }
  return out;
}

/* Catmull-Rom weights for a point `t` (0..1) of the way between the
   second and third of four samples. */
function cubic(t, w) {
  const t2 = t * t;
  const t3 = t2 * t;
  w[0] = 0.5 * (-t3 + 2 * t2 - t);
  w[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  w[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  w[3] = 0.5 * (t3 - t2);
}

/* `sample(x, y, i)` on every `factor`-th cell, filled in between along a
   smooth curve (Catmull-Rom), into `out`, for the cells where `need(i)`;
   0 elsewhere. A straight fill would put a crease every `factor` cells, and
   the shader's lighting shows creases. */
export function coarseField(width, height, factor, sample, out, need = () => true) {
  if (factor <= 1) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        out[i] = need(i) ? sample(x, y, i) : 0;
      }
    }
    return out;
  }
  const cw = Math.ceil((width - 1) / factor) + 1;
  const ch = Math.ceil((height - 1) / factor) + 1;
  // Which coarse samples any needed cell reads: its block's 4 x 4
  // neighbourhood.
  const blocks = new Uint8Array(cw * ch);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / factor) * cw;
    for (let x = 0; x < width; x++) {
      if (need(y * width + x)) blocks[row + Math.floor(x / factor)] = 1;
    }
  }
  const wanted = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      if (!blocks[cy * cw + cx]) continue;
      for (let j = Math.max(0, cy - 1); j <= Math.min(ch - 1, cy + 2); j++) {
        for (let k = Math.max(0, cx - 1); k <= Math.min(cw - 1, cx + 2); k++) wanted[j * cw + k] = 1;
      }
    }
  }
  const coarse = new Float32Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    const y = Math.min(height - 1, cy * factor);
    for (let cx = 0; cx < cw; cx++) {
      if (!wanted[cy * cw + cx]) continue;
      const x = Math.min(width - 1, cx * factor);
      coarse[cy * cw + cx] = sample(x, y, y * width + x);
    }
  }
  const wx = new Float32Array(4);
  const wy = new Float32Array(4);
  const at = (cx, cy) => coarse[Math.min(ch - 1, Math.max(0, cy)) * cw + Math.min(cw - 1, Math.max(0, cx))];
  for (let y = 0; y < height; y++) {
    const cy = Math.floor(y / factor);
    cubic((y - cy * factor) / factor, wy);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!need(i)) { out[i] = 0; continue; }
      const cx = Math.floor(x / factor);
      cubic((x - cx * factor) / factor, wx);
      let sum = 0;
      for (let j = 0; j < 4; j++) {
        const row = wy[j];
        sum += row * (at(cx - 1, cy + j - 1) * wx[0] + at(cx, cy + j - 1) * wx[1]
          + at(cx + 1, cy + j - 1) * wx[2] + at(cx + 2, cy + j - 1) * wx[3]);
      }
      out[i] = sum;
    }
  }
  return out;
}

/* Distance in cells from every cell flagged in `seed` (0 on them), by a
   two-pass chamfer; capped at `cap`. */
export function distanceFrom(seed, width, height, cap, out = null) {
  const dist = out ?? new Float32Array(width * height);
  for (let i = 0; i < dist.length; i++) dist[i] = seed[i] ? 0 : cap;
  const relax = (at, from, cost) => {
    const d = dist[from] + cost;
    if (d < dist[at]) dist[at] = d;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (x > 0) relax(at, at - 1, 1);
      if (y > 0) {
        relax(at, at - width, 1);
        if (x > 0) relax(at, at - width - 1, Math.SQRT2);
        if (x < width - 1) relax(at, at - width + 1, Math.SQRT2);
      }
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const at = y * width + x;
      if (x < width - 1) relax(at, at + 1, 1);
      if (y < height - 1) {
        relax(at, at + width, 1);
        if (x < width - 1) relax(at, at + width + 1, Math.SQRT2);
        if (x > 0) relax(at, at + width - 1, Math.SQRT2);
      }
    }
  }
  return dist;
}

/* The per-biome table, from the older pair of tables when no relief table
   was given (every land biome soil). */
function kindsFrom(reliefLut, waterLut, seaLevelLut) {
  if (reliefLut) return reliefLut;
  const lut = new Uint8Array(256);
  for (let code = 0; code < 256; code++) {
    if (seaLevelLut?.[code]) lut[code] = WATER.sea;
    else if (waterLut?.[code]) lut[code] = WATER.river;
    else lut[code] = MATERIAL.soil;
  }
  return lut;
}

const isWaterKind = (kind) => kind >= WATER.sea;

/* Lakes: each connected patch of lake cells laid flat a little under the
   lowest land on its rim, where it would spill out. */
function flattenLakes(height, kind, width, size, floor) {
  const seen = new Uint8Array(size);
  const members = [];
  for (let seed = 0; seed < size; seed++) {
    if (seen[seed] || kind[seed] !== WATER.lake) continue;
    members.length = 0;
    const stack = [seed];
    seen[seed] = 1;
    let rim = Infinity;
    while (stack.length) {
      const at = stack.pop();
      members.push(at);
      const x = at % width;
      const neighbours = [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width];
      for (const next of neighbours) {
        if (next < 0 || next >= size) continue;
        if (kind[next] === WATER.lake) {
          if (!seen[next]) { seen[next] = 1; stack.push(next); }
        } else if (!isWaterKind(kind[next])) {
          rim = Math.min(rim, height[next]);
        }
      }
    }
    const surface = Number.isFinite(rim) ? Math.max(floor, rim - LAKE_CUT) : floor;
    for (const at of members) height[at] = surface;
  }
}

/* The whole pass. `waterLut`/`seaLevelLut`/`reliefLut` are 256-entry byte
   tables indexed by biome code (textures.js biomeLuts, relief.js reliefLut).
   `levelHeight` is the drawn height of one level (heightPerLevel), and
   originX/originY/step place the window in the world, so the materials'
   shapes are drawn in world units and do not move with the window. */
export function levelize({
  elevation, biome, width, height, waterLut, seaLevelLut, reliefLut, isoHeight,
  originX = 0, originY = 0, step = 1, levelHeight = 1,
}) {
  const levels = levelCount(isoHeight);
  const size = width * height;
  const kind = new Uint8Array(size);
  const lut = kindsFrom(reliefLut, waterLut, seaLevelLut);
  for (let i = 0; i < size; i++) kind[i] = lut[biome[i]];

  const scratch = new Float32Array(size);
  // The generated elevation is kept only for its large shape: where the land
  // rises into highlands and falls to the coast. Finer than BASE_BLUR it is
  // the generator's own noise (stripes, swirls), which no real ground has;
  // the ranges and gullies below draw that scale instead.
  const blurred = new Float32Array(elevation);
  const radius = Math.max(1, Math.round(BASE_BLUR / step));
  for (let pass = 0; pass < 2; pass++) boxBlur(blurred, width, height, radius, blurred, scratch);
  const toDrawn = (levels * levelHeight) / 255;
  const world = new Float32Array(size);
  const wx = (x) => originX + (x + 0.5) * step;
  const wy = (y) => originY + (y + 0.5) * step;
  const land = (i) => !isWaterKind(kind[i]);
  // The ranges and the materials' shapes are worked out on every
  // `factor`-th cell and filled in between: their finest waves are about 30
  // units long, so a sample every eighth of that loses nothing.
  const factor = Math.max(1, Math.min(4, Math.floor(4 / step)));
  const rangeFactor = Math.max(1, Math.min(8, Math.floor(8 / step)));

  // How tall the ranges stand, and the material's own fine shape -- both
  // blurred, so where one material meets the next the relief changes over a
  // few cells instead of stepping along the cell line between them.
  const range = new Float32Array(size);
  const rangeTable = new Float32Array(256 * 8);
  for (let m = 0; m < 8; m++) {
    for (let e = 0; e < 256; e++) rangeTable[m * 256 + e] = rangeHeight(m, e / 255);
  }
  for (let i = 0; i < size; i++) {
    world[i] = blurred[i] * toDrawn;
    if (land(i)) range[i] = rangeTable[kind[i] * 256 + Math.min(255, blurred[i] | 0)];
  }
  boxBlur(range, width, height, Math.max(1, Math.round(10 / step)), range, scratch);
  const shape = coarseField(width, height, factor,
    (x, y, i) => (land(i) ? materialShape(kind[i], wx(x), wy(y)) : 0), new Float32Array(size), land);
  boxBlur(shape, width, height, Math.max(1, Math.round(4 / step)), shape, scratch);

  // Ground lying flatter than its elevation says (marsh, snowfield), and
  // badland strata.
  // Each as a weight blurred over a few cells, so it eases in across the
  // material's edge instead of switching on at a cell line.
  const wide = new Float32Array(world);
  boxBlur(wide, width, height, Math.max(1, Math.round(8 / step)), wide, scratch);
  const flat = new Float32Array(size);
  const strata = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const material = kind[i];
    flat[i] = material === MATERIAL.wetland ? 0.85 : material === MATERIAL.snow ? 0.5 : 0;
    strata[i] = material === MATERIAL.badlands ? 1 : 0;
  }
  const ease = Math.max(1, Math.round(6 / step));
  boxBlur(flat, width, height, ease, flat, scratch);
  boxBlur(strata, width, height, ease, strata, scratch);
  for (let i = 0; i < size; i++) {
    if (flat[i] > 0) world[i] += (wide[i] - world[i]) * flat[i];
    if (strata[i] > 0) world[i] += (terrace(world[i]) - world[i]) * strata[i];
  }

  // The ranges, faded out on the shore so beaches stay smooth, and toward
  // every river, so a river runs on the floor of a valley; without it the
  // ranges stood up on both banks and the river lay in a slot a cell wide.
  const fadeOf = (h) => Math.min(1, Math.max(0, (h - LAND_FLOOR) / SHORE_FADE));
  const isRiver = new Uint8Array(size);
  for (let i = 0; i < size; i++) isRiver[i] = kind[i] === WATER.river ? 1 : 0;
  const valleyCells = RIVER_VALLEY / step;
  const fromRiver = distanceFrom(isRiver, width, height, Math.ceil(valleyCells) + 1, flat);
  const valley = (i) => {
    const t = Math.min(1, fromRiver[i] / valleyCells);
    return t * t * (3 - 2 * t);
  };
  coarseField(width, height, rangeFactor, (x, y) => ranges(wx(x), wy(y)), scratch, land);
  for (let i = 0; i < size; i++) {
    if (land(i)) world[i] += range[i] * scratch[i] * fadeOf(world[i]) * valley(i);
  }

  for (let i = 0; i < size; i++) {
    if (land(i)) world[i] = Math.max(LAND_FLOOR, world[i] + shape[i] * fadeOf(world[i]) * valley(i));
  }

  // Valleys where the water runs off it all (erode.js), worked out coarse
  // and filled in smoothly between. Rivers and lakes are cut with the land
  // round them: a river cell with no bank beside it (the middle of a wide
  // river) takes its own height, and left uncut it stood above the valley
  // it runs in as a spike.
  const inland = (i) => kind[i] !== WATER.sea;
  const eroded = erosionDelta(world, kind, width, height, step);
  coarseField(width, height, eroded.factor, (x, y) => eroded.delta[
    Math.min(eroded.ch - 1, Math.ceil(y / eroded.factor)) * eroded.cw
    + Math.min(eroded.cw - 1, Math.ceil(x / eroded.factor))], scratch, inland);
  for (let i = 0; i < size; i++) {
    if (inland(i)) world[i] = Math.max(LAND_FLOOR, world[i] + scratch[i]);
  }

  // How deeply the shader cuts gullies into each cell (terrain.glsl.js
  // gullies): soft ground and high ranges most. Blurred, so the cut fades
  // across a material's edge instead of stopping at it.
  const rough = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (land(i)) rough[i] = erodibility(kind[i]) * (3.5 + range[i] * 0.15) * fadeOf(world[i]);
  }
  boxBlur(rough, width, height, Math.max(1, Math.round(12 / step)), rough, scratch);
  boxBlur(rough, width, height, Math.max(1, Math.round(12 / step)), rough, scratch);

  // The sea floor shelving away from the shore.
  const notSea = new Uint8Array(size);
  for (let i = 0; i < size; i++) notSea[i] = kind[i] === WATER.sea ? 0 : 1;
  const cap = Math.ceil(SHELF_MAX / (SHELF_SLOPE * step)) + 1;
  const shore = distanceFrom(notSea, width, height, cap, scratch);
  for (let i = 0; i < size; i++) {
    if (kind[i] !== WATER.sea) continue;
    world[i] = -Math.min(SHELF_MAX, SHELF_DROP + (shore[i] - 1) * step * SHELF_SLOPE);
  }

  // Rivers in a channel under their lowest bank; lakes flat at their outlet.
  const waterFloor = LAND_FLOOR * 0.5;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (kind[i] !== WATER.river) continue;
      let bank = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (!isWaterKind(kind[n])) bank = Math.min(bank, world[n]);
        }
      }
      const own = Math.max(LAND_FLOOR, world[i]);
      world[i] = Math.max(waterFloor, (Number.isFinite(bank) ? Math.min(bank, own) : own) - RIVER_CUT);
    }
  }
  flattenLakes(world, kind, width, size, waterFloor);

  // In levels, in place: heightPerLevel turns them back into drawn units.
  const level = world;
  for (let i = 0; i < size; i++) level[i] /= levelHeight;
  // The blurred elevation as bytes, kept for the POI pads (pads.js).
  const smooth = new Uint8Array(size);
  for (let i = 0; i < size; i++) smooth[i] = Math.round(blurred[i]);
  return { level, smooth, rough, levels, deep: SHELF_MAX / levelHeight };
}
