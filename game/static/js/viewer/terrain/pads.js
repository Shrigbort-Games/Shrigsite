/* Dug-out POI pads.

   A POI model stands on the drawn surface, and the drawn surface is voxel
   terraces: anything wider than about one cell straddles a level step half
   the time, so it either floats over the low side or buries its feet in the
   high one. That is what kept POI markers small -- a 1x1 pillar is narrow
   enough to always stand on one block.

   So the ground is cut to fit the building rather than the building shrunk
   to fit the ground: a square of cells around the POI is flattened to one
   level, giving a terrace the model sits flush on at any size up to the
   pad's width. Cut-and-fill, like a real building plot -- the high side is
   carved away, the low side filled in, to the middle height of the ground
   under it and never more than PAD_MAX_DEPTH levels from the POI's own cell,
   so a POI sits in the land rather than at the bottom of a dug hole.

   This edits the loaded window's level grid, nothing on disk: generation
   owns the world's elevation and does not know where POIs are. Pure typed
   arrays in, edits plus an undo record out, so it is unit-tested in node
   alongside levelize.js. The undo record exists because the POI list is
   polled: a re-dig has to start from the terrain as it was loaded, or a POI
   that moves or disappears leaves its terrace behind. */

// How wide the flattened pad is, in WORLD units (not cells -- a coarse map's
// window cells cover several world units each, and the pad has to stay the
// size of the building rather than growing with the step).
//
// The model inside it is POI_WORLD_SPAN wide (markers.js) -- 3 units, since
// voxel_gen.py authors every model in a 3x3 footprint. 5 leaves a cell of
// cleared ground on each side, so the model stands in a yard rather than
// wedged against the walls of its own hole.
export const PAD_WORLD_SPAN = 5;

// How many levels above or below its own cell a pad may sit. Cut to the
// lowest cell under it, three levels deep, a POI stood in a pit with sheer
// walls round it (user, 2026-12-07: "not this dug hole thing"); the middle
// of its ground, a level at most from its own cell, cuts and fills about
// equally and leaves a step the ramp can lose.
export const PAD_MAX_DEPTH = 1;

// How far, in WORLD units, the ground round a pad is graded back to its own
// height. Without it the cut is a sheer wall as tall as the cut is deep; with
// it the walls become a slope of one-level steps. Wide, so the yard runs out
// into the land instead of ending at a rim.
export const PAD_RAMP_WORLD = 10;
// A large place (a city: its `shape`, game/area.py shape_of) is levelled
// whole -- its walls' box at the middle height of its ground, cut and
// filled -- so its streets and buildings stand on one level, as its own
// close-up map has them (user, 2026-12-01: walking a city over the hills'
// own ups and downs was "aggravating to navigate"). Graded back to the land
// round it over this many world units: the land keeps its own shape there,
// shifted by how far the city's edge was raised or cut, the shift easing
// out. Over 14 units, as a straight blend toward the edge's level, a city
// on a hillside stood on a smooth steep berm that read as a black band
// (user, 2026-12-07).
export const CITY_RAMP_WORLD = 26;

/* The window cells a large place's shape covers (its centre and half
   size, world units), or null off the window. */
function shapeBox(win, shape) {
  const [cx, cy] = shape.centre, [hw, hh] = shape.half;
  const x0 = Math.floor((cx - hw - win.originX) / win.step), x1 = Math.ceil((cx + hw - win.originX) / win.step) - 1;
  const y0 = Math.floor((cy - hh - win.originY) / win.step), y1 = Math.ceil((cy + hh - win.originY) / win.step) - 1;
  if (x1 < 0 || y1 < 0 || x0 >= win.width || y0 >= win.height) return null;
  return { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(win.width - 1, x1), y1: Math.min(win.height - 1, y1) };
}

// How far, in world units, the land is smoothed before a share of it shows
// through a city's levelled ground (1 - settledness): gentle slopes, never
// the land's own steps.
const CITY_SMOOTH_WORLD = 7;

/* Levels a large place's ground: its own cells (`inside(x, y)` on window
   cells) at their middle level, plus (1 - settledness) of how far the land,
   smoothed, sits from it there; then the land round it graded back over
   `rampCells`, from the level of the nearest of its cells. Records what it
   changes in `saved`; marks its cells in `floors`. */
function levelPlace(win, isWater, box, inside, settledness, rampCells, saved, floors) {
  const cells = [];
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const index = y * win.width + x;
      if (!isWater[index] && inside(x, y)) cells.push(index);
    }
  }
  if (!cells.length) return null;
  const middle = cells.map((i) => win.level[i]).sort((a, b) => a - b)[Math.floor(cells.length / 2)];
  // The land smoothed: the mean level over a square round each cell, from
  // a summed-area table over the box widened by the smoothing radius.
  const r = Math.max(1, Math.round(CITY_SMOOTH_WORLD / win.step));
  const bx0 = Math.max(0, box.x0 - r), by0 = Math.max(0, box.y0 - r);
  const bx1 = Math.min(win.width - 1, box.x1 + r), by1 = Math.min(win.height - 1, box.y1 + r);
  const w = bx1 - bx0 + 2, h = by1 - by0 + 2;
  const sum = new Float64Array(w * h), count = new Float64Array(w * h);
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const index = y * win.width + x;
      const at = (y - by0 + 1) * w + (x - bx0 + 1);
      const land = isWater[index] ? 0 : 1;
      sum[at] = (land ? win.level[index] : 0) + sum[at - 1] + sum[at - w] - sum[at - w - 1];
      count[at] = land + count[at - 1] + count[at - w] - count[at - w - 1];
    }
  }
  const area = (table, x0, y0, x1, y1) => {
    const a = (yy, xx) => table[(yy - by0) * w + (xx - bx0)];
    return a(y1 + 1, x1 + 1) - a(y0, x1 + 1) - a(y1 + 1, x0) + a(y0, x0);
  };
  const keep = 1 - Math.min(1, Math.max(0, settledness));
  const levelOf = new Map();
  // How far each cell was raised (or cut) from the land smoothed: what the
  // ramp carries out and eases away, never a cell's own bump.
  const shiftOf = new Map();
  for (const index of cells) {
    const x = index % win.width, y = (index - x) / win.width;
    const x0 = Math.max(bx0, x - r), x1 = Math.min(bx1, x + r), y0 = Math.max(by0, y - r), y1 = Math.min(by1, y + r);
    const n = area(count, x0, y0, x1, y1);
    const smooth = n ? area(sum, x0, y0, x1, y1) / n : middle;
    levelOf.set(index, middle + (smooth - middle) * keep);
    shiftOf.set(index, (middle - smooth) * (1 - keep));
  }
  for (const [index, level] of levelOf) {
    if (!saved.has(index)) saved.set(index, { index, level: win.level[index], smooth: win.smooth[index] });
    win.level[index] = level;
    win.smooth[index] = Math.round((level / win.levels) * 255);
    floors.add(index);
  }
  // The ramp: distance out from the place's cells (a chamfer distance
  // transform over the box widened by the ramp), carrying the level of the
  // nearest cell, and the land graded from it back to its own.
  if (rampCells < 1) return middle;
  const ox0 = Math.max(0, box.x0 - rampCells), oy0 = Math.max(0, box.y0 - rampCells);
  const ox1 = Math.min(win.width - 1, box.x1 + rampCells), oy1 = Math.min(win.height - 1, box.y1 + rampCells);
  const ow = ox1 - ox0 + 1, oh = oy1 - oy0 + 1;
  const dist = new Float32Array(ow * oh).fill(Infinity);
  const near = new Float32Array(ow * oh);
  for (const [index, shift] of shiftOf) {
    const x = index % win.width, y = (index - x) / win.width;
    const at = (y - oy0) * ow + (x - ox0);
    dist[at] = 0;
    near[at] = shift;
  }
  const relax = (at, from, cost) => {
    if (dist[from] + cost < dist[at]) { dist[at] = dist[from] + cost; near[at] = near[from]; }
  };
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const at = y * ow + x;
      if (x > 0) relax(at, at - 1, 1);
      if (y > 0) {
        relax(at, at - ow, 1);
        if (x > 0) relax(at, at - ow - 1, 1.414);
        if (x < ow - 1) relax(at, at - ow + 1, 1.414);
      }
    }
  }
  for (let y = oh - 1; y >= 0; y--) {
    for (let x = ow - 1; x >= 0; x--) {
      const at = y * ow + x;
      if (x < ow - 1) relax(at, at + 1, 1);
      if (y < oh - 1) {
        relax(at, at + ow, 1);
        if (x < ow - 1) relax(at, at + ow + 1, 1.414);
        if (x > 0) relax(at, at + ow - 1, 1.414);
      }
    }
  }
  for (let y = oy0; y <= oy1; y++) {
    for (let x = ox0; x <= ox1; x++) {
      const index = y * win.width + x;
      const at = (y - oy0) * ow + (x - ox0);
      const d = dist[at];
      if (isWater[index] || floors.has(index) || !(d > 0) || d > rampCells) continue;
      if (!saved.has(index)) saved.set(index, { index, level: win.level[index], smooth: win.smooth[index] });
      const ground = saved.get(index);
      const t = d / (rampCells + 1);
      // The land as it was, shifted by the nearest edge's shift, eased out.
      const shift = near[at] * (1 - t * t * (3 - 2 * t));
      win.level[index] = ground.level + shift;
      win.smooth[index] = Math.max(0, Math.min(255, Math.round(ground.smooth + (shift / win.levels) * 255)));
    }
  }
  return middle;
}

/* The window cells a pad covers, as inclusive bounds clipped to the window,
   or null if the pad falls entirely outside it. */
export function padFootprint(win, worldX, worldY, span = PAD_WORLD_SPAN) {
  const half = span / 2;
  const low = (world, origin) => Math.floor((world - half - origin) / win.step);
  // The pad's far edge lands ON a cell boundary at the common step of 1, and
  // the cell starting there is outside the pad -- floor would include it and
  // make a 5-unit pad six cells wide.
  const high = (world, origin) => Math.ceil((world + half - origin) / win.step) - 1;
  const x0 = low(worldX, win.originX), x1 = high(worldX, win.originX);
  const y0 = low(worldY, win.originY), y1 = high(worldY, win.originY);
  if (x1 < 0 || y1 < 0 || x0 >= win.width || y0 >= win.height) return null;
  return {
    x0: Math.max(0, x0), y0: Math.max(0, y0),
    x1: Math.min(win.width - 1, x1), y1: Math.min(win.height - 1, y1),
  };
}

function cellIndex(win, worldX, worldY) {
  const x = Math.floor((worldX - win.originX) / win.step);
  const y = Math.floor((worldY - win.originY) / win.step);
  if (x < 0 || y < 0 || x >= win.width || y >= win.height) return -1;
  return y * win.width + x;
}

/* The middle level of the non-water cells in `box`, or `fallback` if it
   has none. */
function middleLevel(win, isWater, box, fallback) {
  const levels = [];
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const index = y * win.width + x;
      if (!isWater[index]) levels.push(win.level[index]);
    }
  }
  if (!levels.length) return fallback;
  levels.sort((a, b) => a - b);
  return levels[Math.floor(levels.length / 2)];
}

/* Sets every non-water cell in `box` to one level, recording what was there
   in `saved` first -- keyed by index, so an overlapping second pad does not
   record the first pad's floor as the original ground. */
function flatten(win, isWater, box, padLevel, saved) {
  // The smoothed elevation plane is flattened to match. It only feeds the
  // slope the shader shades top faces by, but left alone it would shade the
  // pad floor as the hillside it was cut out of -- a flat terrace with a
  // gradient painted across it.
  const padSmooth = Math.round((padLevel / win.levels) * 255);
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const index = y * win.width + x;
      if (isWater[index]) continue;
      if (!saved.has(index)) {
        saved.set(index, { index, level: win.level[index], smooth: win.smooth[index] });
      }
      win.level[index] = padLevel;
      win.smooth[index] = padSmooth;
    }
  }
}

/* Flattens one pad and returns the level it was cut to, or null if the POI
   has no cell on the window or stands on water. */
function digOne(win, isWater, worldX, worldY, saved, span, maxDepth) {
  const center = cellIndex(win, worldX, worldY);
  // A POI out on the water has no plot to clear: ocean is pinned to level 0
  // and rivers are the one place quantization is deliberately left alone
  // (see levelize.js), so cutting there would notch the waterline.
  if (center < 0 || isWater[center]) return null;
  const box = padFootprint(win, worldX, worldY, span);
  if (!box) return null;
  const own = win.level[center];
  const middle = middleLevel(win, isWater, box, own);
  const padLevel = Math.min(own + maxDepth, Math.max(own - maxDepth, middle));
  flatten(win, isWater, box, padLevel, saved);
  return { box, padLevel };
}

/* Grades the ring of cells round each pad from the pad's level back to the
   ground's own, by distance from the pad's edge. Run after every pad is
   flat, and never onto a pad floor, so one pad's ramp cannot dent another's
   floor. Where two ramps meet, the cell nearer its pad wins. */
function rampAll(win, isWater, dug, floors, saved, rampCells) {
  if (rampCells < 1) return;
  const nearest = new Map();
  for (const { box, padLevel } of dug) {
    const padSmooth = (padLevel / win.levels) * 255;
    const y0 = Math.max(0, box.y0 - rampCells), y1 = Math.min(win.height - 1, box.y1 + rampCells);
    const x0 = Math.max(0, box.x0 - rampCells), x1 = Math.min(win.width - 1, box.x1 + rampCells);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const index = y * win.width + x;
        if (isWater[index] || floors.has(index)) continue;
        // Straight-line distance to the box: corners round off.
        const dx = Math.max(box.x0 - x, 0, x - box.x1);
        const dy = Math.max(box.y0 - y, 0, y - box.y1);
        const d = Math.hypot(dx, dy);
        if (d === 0 || d > rampCells) continue;
        const t = d / (rampCells + 1);
        if (nearest.has(index) && nearest.get(index) <= t) continue;
        nearest.set(index, t);
        if (!saved.has(index)) {
          saved.set(index, { index, level: win.level[index], smooth: win.smooth[index] });
        }
        const ground = saved.get(index);
        win.level[index] = padLevel + (ground.level - padLevel) * t;
        win.smooth[index] = Math.round(padSmooth + (ground.smooth - padSmooth) * t);
      }
    }
  }
}

/* Digs a pad for every POI on the window. `win` is the loaded window (its
   `level` and `smooth` planes are edited in place); `waterLut` is the
   256-entry byte table biomeLuts builds. Returns the undo record to hand
   restorePads before the next dig, and each POI's pad level by uid. */
export function digPads(win, pois, waterLut, {
  span = PAD_WORLD_SPAN, maxDepth = PAD_MAX_DEPTH, ramp = PAD_RAMP_WORLD, footprintOf = null,
} = {}) {
  const saved = new Map();
  const pads = new Map();
  if (!win || !waterLut) return { saved: [], pads };
  const isWater = new Uint8Array(win.level.length);
  for (let i = 0; i < isWater.length; i++) isWater[i] = waterLut[win.biome[i]];
  const dug = [];
  // A city's cells and its ramp are its own (levelPlace); no pad's ramp
  // may dent them.
  const cityFloors = new Set();
  for (const poi of pois || []) {
    // A city: its own outline (its model's cells, `footprintOf`, once
    // loaded; its box until then), levelled as far as it is settled.
    if (poi.shape?.centre && poi.shape?.half) {
      const box = shapeBox(win, poi.shape);
      if (!box) continue;
      const cells = footprintOf?.(poi.uid);
      const inside = cells
        ? (x, y) => cells.has(`${Math.floor(win.originX + (x + 0.5) * win.step)},${Math.floor(win.originY + (y + 0.5) * win.step)}`)
        : () => true;
      const level = levelPlace(win, isWater, box, inside, poi.shape.settledness ?? 0.8,
        Math.round(CITY_RAMP_WORLD / win.step), saved, cityFloors);
      if (level !== null) pads.set(poi.uid, level);
      continue;
    }
    // world_x/world_y name a CELL, and the marker stands on that cell's
    // centre (markers.js), so the pad is centred on the same point.
    const pad = digOne(
      win, isWater, poi.world_x + 0.5, poi.world_y + 0.5, saved, span, maxDepth);
    if (pad === null) continue;
    pads.set(poi.uid, pad.padLevel);
    dug.push(pad);
  }
  // Every cell saved so far is some pad's floor, or a city's ground.
  const floors = new Set(saved.keys());
  rampAll(win, isWater, dug, floors, saved, Math.round(ramp / win.step));
  return { saved: [...saved.values()], pads };
}

/* Puts the terrain back as it was loaded. */
export function restorePads(win, saved) {
  if (!win || !saved) return;
  for (const { index, level, smooth } of saved) {
    win.level[index] = level;
    win.smooth[index] = smooth;
  }
}
