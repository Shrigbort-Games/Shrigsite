/* Turns a window's raw elevation/biome planes into the quantized level grid
   the terrain shader displaces from.

   This is the only CPU pass the terrain pipeline still has, and it is pure:
   typed arrays in, one typed array out, no DOM, no WebGL, no three.js. It
   runs in a worker (levelize.worker.js) and is unit-tested in node.

   Three behaviours here were arrived at by measurement in the previous
   renderer and are deliberately preserved -- re-deriving them would
   re-introduce known, documented artifacts. Each is noted at its step. */

// One level per elevation unit.
//
// The previous renderer divided this by 4 to get far fewer, taller levels,
// and that was the right call *there*: it merged same-level cells into
// rectangles and drew one wall per rectangle edge, so a wall fragmented
// wherever the row it was compared against was choppy, and how often that
// happened scaled with the number of distinct levels. Measured on a real
// 80x80 patch, 16 levels crossed a level boundary 296 times down a column
// against 158 along a row -- asymmetric before rotation even entered it,
// which is what made a hillside read as solid terraces from one side and a
// picket fence of slivers from the other.
//
// None of that survives per-cell instancing. Every cell carries its own four
// walls, each bordering exactly one neighbour, so there is no merging to
// fragment and no edge whose segment count depends on the camera. The
// divisor was buying nothing but lost relief, and at 4 levels the terrain
// rendered as smooth blobs with the terracing gone.
export const LEVEL_DIVISOR = 1;
export const MIN_LEVELS = 4;

// A same-level pocket at most this many cells across, fully enclosed by other
// levels, is dissolved into whichever level borders it most. The greedy
// quantizer cannot avoid producing these, and each one renders as a small
// platform floating off the slope it belongs to. A 1x1-only fix left 69 of
// them on a real window; flood-filling components catches them at any shape.
export const ISLAND_MAX_SPAN = 3;

export function levelCount(isoHeight) {
  return Math.max(MIN_LEVELS, Math.round(isoHeight / LEVEL_DIVISOR));
}

/* Separable 3x3 box blur with in-bounds averaging. Separable is exact here,
   not an approximation: the window is always a full rectangle intersected
   with the bounds, so averaging per axis gives the same result as the 2D
   average while costing O(2n) instead of O(9n).

   The blur is what keeps quantization boundaries following the real terrain
   shape. Without it, raw per-cell elevation is noisy enough that quantizing
   straight to integer levels produces dense one-cell-wide level flips -- a
   "corduroy" of thin stripes, worst at fine steps where the cell spacing is
   close to the raw sample spacing. */
export function boxBlur3(source, width, height) {
  const horizontal = new Float32Array(width * height);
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
  const blurred = new Float32Array(width * height);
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

/* Elevation to integer levels.

   Only sea-level water (ocean) is pinned to level 0. Rivers and lakes sit at
   the altitude of the land they run through. Pinning all water to 0 cut a
   slot canyon to sea level along the whole length of every river: measured
   on a real map, rivers run at a median level of 9 out of 16, and 92% of
   river-bank cells threw a wall three levels or taller purely because of it.
   Those walls are what showed up as combs and picket fences along valleys.

   Everything that is NOT sea-level water sits at level 1 or higher. Level 0
   is the ocean's, and the ocean is drawn a hair above its level (uWaterBias
   in terrain.scene.js) with the sea plane past the map's edge at the same
   height. Low coastal land that rounded to level 0 therefore had its top
   just under that plane: seen from above the plane covered it, so a flat
   inland was a lake with no shore foam; tilted, the plane's polygon offset
   pushed it behind the land and the lake vanished, with a band of stripes
   in between where the two fought. Measured on a real map, 7.6% of land
   cells rounded to 0 -- every low shore and every inland hollow. Land is
   above the sea by definition, and one level is the least that can be. */
export function quantize(blurred, biome, isSeaLevel, levels) {
  const out = new Uint8Array(blurred.length);
  for (let i = 0; i < blurred.length; i++) {
    out[i] = isSeaLevel[biome[i]] ? 0 : Math.max(1, Math.round((blurred[i] / 255) * levels));
  }
  return out;
}

function forEachNeighbor(index, width, height, visit) {
  const x = index % width;
  const y = (index / width) | 0;
  if (x > 0) visit(index - 1);
  if (x < width - 1) visit(index + 1);
  if (y > 0) visit(index - width);
  if (y < height - 1) visit(index + width);
}

/* One connected same-level component, flood-filled from `seed`. Water is
   never crossed and never dissolved: a sea-level pond is *supposed* to look
   like a level-0 island against higher land. Members are appended to
   `members`; the return value describes the component's extent. */
export function floodComponent(level, isWater, width, height, seed, labels, members) {
  const value = level[seed];
  const stack = [seed];
  labels[seed] = seed;
  members.length = 0;
  members.push(seed);
  let minX = seed % width, maxX = minX, minY = (seed / width) | 0, maxY = minY;

  while (stack.length) {
    const index = stack.pop();
    forEachNeighbor(index, width, height, (neighbor) => {
      if (labels[neighbor] !== -1 || isWater[neighbor] || level[neighbor] !== value) return;
      labels[neighbor] = seed;
      members.push(neighbor);
      const x = neighbor % width;
      const y = (neighbor / width) | 0;
      if (x < minX) minX = x; else if (x > maxX) maxX = x;
      if (y < minY) minY = y; else if (y > maxY) maxY = y;
      stack.push(neighbor);
    });
  }
  return {
    span: Math.max(maxX - minX + 1, maxY - minY + 1),
    touchesBorder: minX === 0 || minY === 0 || maxX === width - 1 || maxY === height - 1,
  };
}

/* Whichever level borders the component most. Bordering water is excluded
   from the vote for the same reason the fill never crosses it: a land patch
   next to the shore should not get pulled down to sea level. */
export function perimeterVote(level, isWater, width, height, members) {
  const value = level[members[0]];
  const tally = new Map();
  for (const index of members) {
    forEachNeighbor(index, width, height, (neighbor) => {
      const other = level[neighbor];
      if (isWater[neighbor] || other === value) return;
      tally.set(other, (tally.get(other) || 0) + 1);
    });
  }
  let best = value;
  let bestCount = 0;
  for (const [candidate, count] of tally) {
    if (count > bestCount) { best = candidate; bestCount = count; }
  }
  return best;
}

/* Whether a component stands proud of everything around it or sits sunk
   below it: every bordering land cell on one side of its level. Only such a
   pocket is a platform floating off the slope (or a pit punched into it).
   A component with higher ground on one side and lower on the other is just
   a step of the slope: on a tall world sliced into 120 levels, nearly every
   cell of a steep slope is a component of its own, and dissolving them all
   cascaded whole patches onto one level and left walls eight levels tall --
   the blocky pillars on the spires world. */
export function standsApart(level, isWater, width, height, members) {
  const value = level[members[0]];
  let higher = false;
  let lower = false;
  for (const index of members) {
    forEachNeighbor(index, width, height, (neighbor) => {
      if (isWater[neighbor] || level[neighbor] === value) return;
      if (level[neighbor] > value) higher = true;
      else lower = true;
    });
  }
  return !(higher && lower);
}

export function dissolvePockets(level, isWater, width, height, maxSpan = ISLAND_MAX_SPAN) {
  const labels = new Int32Array(width * height).fill(-1);
  const members = [];
  for (let seed = 0; seed < level.length; seed++) {
    if (labels[seed] !== -1 || isWater[seed]) continue;
    const { span, touchesBorder } = floodComponent(
      level, isWater, width, height, seed, labels, members);
    if (touchesBorder || span > maxSpan) continue;
    if (!standsApart(level, isWater, width, height, members)) continue;
    const replacement = perimeterVote(level, isWater, width, height, members);
    for (const index of members) level[index] = replacement;
  }
  return level;
}

/* The whole pass. `waterLut`/`seaLevelLut` are 256-entry byte tables indexed
   by biome code, so no string comparison happens per cell. */
export function levelize({ elevation, biome, width, height, waterLut, seaLevelLut, isoHeight }) {
  const levels = levelCount(isoHeight);
  const blurred = boxBlur3(elevation, width, height);
  const level = quantize(blurred, biome, seaLevelLut, levels);
  const isWater = new Uint8Array(level.length);
  for (let i = 0; i < isWater.length; i++) isWater[i] = waterLut[biome[i]];
  dissolvePockets(level, isWater, width, height);

  // The smoothed (unquantized) elevation goes to the GPU as well, purely so
  // top faces can be shaded by the real surface slope. Taking that gradient
  // from the quantized levels instead would give every terrace a flat top
  // and put all the shading in a ring at its edge -- and shading tops is
  // exactly what has to carry the relief when the risers are turned away
  // from the camera, which is half of every rotation.
  const smooth = new Uint8Array(blurred.length);
  for (let i = 0; i < smooth.length; i++) smooth[i] = Math.round(blurred[i]);
  return { level, smooth, levels };
}
