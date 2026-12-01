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
   carved away, the low side filled in, but only PAD_MAX_DEPTH levels' worth,
   so a POI perched on a cliff edge gets a notch rather than a shaft.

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

// How many levels below its own cell a pad may be cut. Picking the lowest
// cell under the footprint is what makes the pad flat, but on a steep slope
// that is a pit several blocks deep with the building sunk at the bottom.
export const PAD_MAX_DEPTH = 3;

// How far, in WORLD units, the ground round a pad is graded back to its own
// height. Without it the cut is a sheer wall as tall as the cut is deep; with
// it the walls become a slope of one-level steps.
export const PAD_RAMP_WORLD = 5;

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

/* The lowest level any non-water cell in `box` sits at, starting from
   `lowest`. */
function lowestLevel(win, isWater, box, lowest) {
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const index = y * win.width + x;
      if (!isWater[index] && win.level[index] < lowest) lowest = win.level[index];
    }
  }
  return lowest;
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
  const lowest = lowestLevel(win, isWater, box, win.level[center]);
  const padLevel = Math.max(lowest, win.level[center] - maxDepth);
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
        win.level[index] = Math.round(padLevel + (ground.level - padLevel) * t);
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
  span = PAD_WORLD_SPAN, maxDepth = PAD_MAX_DEPTH, ramp = PAD_RAMP_WORLD,
} = {}) {
  const saved = new Map();
  const pads = new Map();
  if (!win || !waterLut) return { saved: [], pads };
  const isWater = new Uint8Array(win.level.length);
  for (let i = 0; i < isWater.length; i++) isWater[i] = waterLut[win.biome[i]];
  const dug = [];
  for (const poi of pois || []) {
    // world_x/world_y name a CELL, and the marker stands on that cell's
    // centre (markers.js), so the pad is centred on the same point.
    const pad = digOne(
      win, isWater, poi.world_x + 0.5, poi.world_y + 0.5, saved, span, maxDepth);
    if (pad === null) continue;
    pads.set(poi.uid, pad.padLevel);
    dug.push(pad);
  }
  // Every cell saved so far is some pad's floor.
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
