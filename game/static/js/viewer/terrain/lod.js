/* Level of detail for the world map: coarser copies of the loaded window,
   and which one to draw at a given zoom.

   The window holds the whole map at one step, and zoomed all the way out
   every block of it is on screen at once. Measured on an 8192-cell map at
   step 2 (16.7 million cells): 87 ms for the terrain pass zoomed out, 5 ms
   zoomed in. Zoomed out, one screen pixel covers about 46 world units, so
   nearly all of those blocks land on a pixel some other block already
   claimed. A copy at a quarter the cells per halving costs a quarter as
   much, and once a block of the copy is no bigger than a pixel it looks
   the same as the full map.

   The camera is orthographic, so every block on screen is the same size
   and one copy serves the whole view: no near and far detail to stitch.

   Pure typed arrays, like levelize.js, so it is unit-tested in node. Only
   what is DRAWN coarsens: ground height, ground names, pads and borders
   all keep reading the full window. */

// Halve until the copy is this many cells across or fewer. 128 cells is a
// few hundred pixels at the widest zoom on any map, small enough to cost
// nothing.
export const COARSEST_CELLS = 128;

// The coarsest copy whose block is at most this many drawn pixels across is
// the one drawn. At 1, right after a switch to a finer copy its blocks were
// half a pixel, four to every pixel, and the expanded map's worst frame was
// 19 ms; at 2 it is 12 ms, and screenshots of the two side by side show the
// same coastlines and relief.
export const MAX_BLOCK_PIXELS = 2;

/* Fills `children` with the cells of the 2x2 block at (x, y), clipped to
   the window; returns how many. */
function blockCells(width, height, x, y, children) {
  let count = 0;
  const x1 = Math.min(width, x * 2 + 2);
  const y1 = Math.min(height, y * 2 + 2);
  for (let sy = y * 2; sy < y1; sy++) {
    for (let sx = x * 2; sx < x1; sx++) children[count++] = sy * width + sx;
  }
  return count;
}

/* Copies into `picked` the cells on the block's winning side -- water only
   when most of the block is -- and returns how many. */
function winningSide(biome, waterLut, children, count, picked) {
  let water = 0;
  for (let i = 0; i < count; i++) water += waterLut[biome[children[i]]];
  const wantWater = water * 2 > count ? 1 : 0;
  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (waterLut[biome[children[i]]] === wantWater) picked[kept++] = children[i];
  }
  return kept;
}

/* The biome most of `picked` share; the first seen wins a tie. A made way
   (`wayLut`, textures.js biomeLuts) wins any block it runs through: a road
   is a line a cell or two across that never has a block's majority, and
   would be gone from every copy but the full one. */
function mostCommon(biome, picked, kept, wayLut) {
  if (wayLut) {
    for (let i = 0; i < kept; i++) if (wayLut[biome[picked[i]]]) return biome[picked[i]];
  }
  let best = biome[picked[0]];
  let bestVotes = 0;
  for (let i = 0; i < kept; i++) {
    let votes = 0;
    for (let j = 0; j < kept; j++) votes += biome[picked[j]] === biome[picked[i]] ? 1 : 0;
    if (votes > bestVotes) { bestVotes = votes; best = biome[picked[i]]; }
  }
  return best;
}

/* The window at twice the step: each cell is one 2x2 block of `win`.

   A block is water only when most of its cells are; ties go to land, so
   islands and headlands are kept rather than drowned. Of the cells on the
   winning side:
     level  -- the highest, so peaks and ridges keep their height;
     smooth -- the mean, so the shading slope stays the real surface's;
     biome  -- the most common, first seen winning a tie; a road, if one
               runs through it. */
export function halveWindow(win, waterLut, wayLut = null) {
  const { width, height, level, smooth, biome } = win;
  const outWidth = Math.ceil(width / 2);
  const outHeight = Math.ceil(height / 2);
  const out = {
    // The same kind of array as the source: heights are fractional.
    level: new level.constructor(outWidth * outHeight),
    smooth: new Uint8Array(outWidth * outHeight),
    biome: new Uint8Array(outWidth * outHeight),
  };
  const children = [0, 0, 0, 0];
  const picked = [0, 0, 0, 0];

  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const count = blockCells(width, height, x, y, children);
      const kept = winningSide(biome, waterLut, children, count, picked);
      let top = -Infinity;
      let sum = 0;
      for (let i = 0; i < kept; i++) {
        top = Math.max(top, level[picked[i]]);
        sum += smooth[picked[i]];
      }
      const index = y * outWidth + x;
      out.level[index] = top;
      out.smooth[index] = Math.round(sum / kept);
      out.biome[index] = mostCommon(biome, picked, kept, wayLut);
    }
  }
  return { ...win, ...out, width: outWidth, height: outHeight, step: win.step * 2 };
}

/* The full window first, then each halving of it, down to COARSEST_CELLS. */
export function buildPyramid(win, waterLut, coarsest = COARSEST_CELLS, wayLut = null) {
  const pyramid = [win];
  let last = win;
  while (Math.max(last.width, last.height) > coarsest) {
    last = halveWindow(last, waterLut, wayLut);
    pyramid.push(last);
  }
  return pyramid;
}

/* Which copy to draw: the index of the coarsest whose block is at most
   MAX_BLOCK_PIXELS drawn pixels across. `cellPixels` is how many drawn
   pixels one cell of the FULL window covers; copy i's cells are 2^i times
   that. */
export function pickDetail(cellPixels, copies, maxBlock = MAX_BLOCK_PIXELS) {
  let pick = 0;
  for (let i = 1; i < copies; i++) {
    if (cellPixels * 2 ** i <= maxBlock) pick = i;
  }
  return pick;
}
