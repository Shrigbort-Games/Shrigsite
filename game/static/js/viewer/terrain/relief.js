/* What the ground is made of, and the shape that material takes.

   The map's biomes are free names a world planner wrote ("weathered granite
   uplands", "shadowed mosswood"), so the viewer sorts each into one of a few
   relief materials. Each one adds the shape real ground of that kind has, on
   top of the generated elevation:

     soil      -- rolling, soft-edged swells
     rock      -- sharp ridges and spurs, rougher the higher it stands
     sand      -- dune ridges with a gentle windward face and a steep lee
     snow      -- smooth drifts that bury the detail under them
     forest    -- uneven canopy over gentle ground
     wetland   -- flat water-logged ground, its relief pressed out
     badlands  -- flat-lying strata cut into steps, gullied
     built     -- ground levelled by people

   Every material also gets erosion on its slopes: rills and gullies that run
   downhill, deeper on steep ground and in soft material. That is what makes a
   hillside read as eroded land rather than as smooth noise.

   Pure numbers in and out, so it runs in the level worker and is tested in
   node. Every pattern is a function of WORLD position, so it does not move
   when a window or a coarser copy of the map is drawn. */

export const MATERIAL = {
  soil: 0, rock: 1, sand: 2, snow: 3, forest: 4, wetland: 5, badlands: 6, built: 7,
};

/* Water kinds, in the same per-biome table as the materials (reliefLut):
   the sea, which sits at sea level, a lake, which lies flat at its outlet,
   and a river, which runs in a channel cut into the land. */
export const WATER = { sea: 20, lake: 21, river: 22 };

/* Word -> material. A biome's LAST word that names a material decides it,
   since that is its noun ("granite uplands" is uplands, "crystal steppe" is
   steppe). Coast and shore are weak: they say where, not what, so they count
   only if no other word names a material ("ancient stone shore" is rock). */
const WORDS = [
  ["rock", ["rock", "stone", "granite", "basalt", "crag", "cliff", "mountain", "mount", "peak",
    "upland", "highland", "ridge", "scree", "slate", "obsidian", "spire", "bluff", "tor",
    "boulder", "karst", "crystal", "quarry", "summit", "massif", "fell"]],
  ["sand", ["sand", "dune", "desert", "beach", "erg", "strand", "barchan"]],
  ["snow", ["snow", "glacier", "frost", "frozen", "icefield", "ice", "permafrost", "tundra"]],
  ["forest", ["forest", "wood", "grove", "jungle", "thicket", "taiga", "orchard", "garden",
    "canopy", "copse", "timber", "bamboo", "fungal", "mushroom"]],
  ["wetland", ["marsh", "swamp", "bog", "fen", "paddy", "paddies", "mire", "wetland", "delta",
    "bayou", "mud", "flat", "mangrove", "moss"]],
  ["badlands", ["badland", "terrace", "canyon", "mesa", "butte", "gorge", "waste", "ravine", "gully", "scar"]],
  ["built", ["ruin", "city", "town", "clockwork", "temple", "works", "district", "village",
    "street", "plaza", "fort", "wall"]],
  ["soil", ["grass", "steppe", "meadow", "prairie", "savanna", "moor", "field", "plain", "heath",
    "down", "pasture", "farm", "scrub", "hill", "vale", "valley", "lowland", "range"]],
];
const WEAK = ["coast", "shore", "bank"];

function wordMaterial(word) {
  for (const [material, keys] of WORDS) {
    for (const key of keys) {
      // "ice" only at the start: crevice, lattice and the like are not ice.
      if (word.startsWith(key) || (key !== "ice" && key.length > 3 && word.endsWith(key))) {
        return MATERIAL[material];
      }
    }
  }
  return null;
}

/* The surface catalog's pattern code (mapgen/world/surfaces.yaml) as a last
   resort: cracks and veins are stone, stripes are drifted sand. */
const BY_PATTERN = { 3: MATERIAL.sand, 4: MATERIAL.rock, 5: MATERIAL.rock };

export function materialOf(name, patternCode = 0) {
  const words = String(name || "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (let i = words.length - 1; i >= 0; i--) {
    const found = wordMaterial(words[i]);
    if (found !== null) return found;
  }
  if (words.some((word) => WEAK.some((weak) => word.startsWith(weak)))) return MATERIAL.sand;
  return BY_PATTERN[patternCode] ?? MATERIAL.soil;
}

/* 256 bytes, biome code -> material or water kind, for the level pass and
   the shader (palette row 3). */
export function reliefLut(paletteNames, waterNames, seaLevelNames, surfaces = {}) {
  const water = new Set(waterNames);
  const seaLevel = new Set(seaLevelNames);
  const lut = new Uint8Array(256);
  paletteNames.forEach((name, code) => {
    if (seaLevel.has(name)) lut[code] = WATER.sea;
    else if (water.has(name)) lut[code] = /lake|pond|pool|tarn|loch/.test(name) ? WATER.lake : WATER.river;
    else lut[code] = materialOf(name, surfaces[name]?.code ?? 0);
  });
  return lut;
}

/* ---- Noise ---------------------------------------------------------- */

function hash(ix, iy) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// Gradient directions, looked up rather than computed: the level pass calls
// noise tens of millions of times on a large map.
const GRAD_X = new Float32Array(256);
const GRAD_Y = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  GRAD_X[i] = Math.cos((i * Math.PI) / 128);
  GRAD_Y[i] = Math.sin((i * Math.PI) / 128);
}

/* Gradient noise, about -1..1, smooth everywhere. */
export function noise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const g00 = hash(ix, iy) & 255;
  const g10 = hash(ix + 1, iy) & 255;
  const g01 = hash(ix, iy + 1) & 255;
  const g11 = hash(ix + 1, iy + 1) & 255;
  const a = GRAD_X[g00] * fx + GRAD_Y[g00] * fy;
  const b = GRAD_X[g10] * (fx - 1) + GRAD_Y[g10] * fy;
  const c = GRAD_X[g01] * fx + GRAD_Y[g01] * (fy - 1);
  const d = GRAD_X[g11] * (fx - 1) + GRAD_Y[g11] * (fy - 1);
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  return 1.6 * (a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy);
}

export function fbm(x, y, octaves) {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x, y) * amp;
    total += amp;
    x = x * 2.03 + 17.1;
    y = y * 2.03 - 9.4;
    amp *= 0.5;
  }
  return sum / total;
}

/* Ridged noise, 0..1: sharp crests where plain noise crosses zero, each
   octave weighted by the one above so ridges branch off ridges, the way
   mountain spurs do. */
export function ridged(x, y, octaves) {
  let sum = 0;
  let amp = 0.5;
  let weight = 1;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    let r = 1 - Math.abs(noise(x, y));
    r *= r;
    sum += r * amp * weight;
    total += amp;
    weight = Math.min(1, r * 1.6);
    x = x * 2.1 + 31.7;
    y = y * 2.1 + 5.3;
    amp *= 0.5;
  }
  return sum / total;
}

/* ---- Shapes, in drawn world units of height ------------------------- */

// Prevailing wind for dunes: from the west-south-west, swung slowly across
// a sand sea so the crests curve instead of ruling the map.
const WIND = [0.86, 0.5];

function dunes(x, y) {
  const swing = fbm(x / 260, y / 260, 2) * 0.7;
  const c = Math.cos(swing);
  const s = Math.sin(swing);
  const wx = WIND[0] * c - WIND[1] * s;
  const wy = WIND[0] * s + WIND[1] * c;
  const t = (x * wx + y * wy) / 24 + fbm(x / 70, y / 70, 3) * 1.8;
  const f = t - Math.floor(t);
  // Long windward slope up to the crest, short steep slip face down.
  const profile = f < 0.78 ? f / 0.78 : (1 - f) / 0.22;
  const crest = profile * profile * (3 - 2 * profile);
  return (crest - 0.5) * 1.8 * (0.55 + 0.45 * fbm(x / 110 + 4, y / 110, 2));
}

/* The fine shape a material adds at (x, y), below the scale of ranges and
   valleys: dunes, canopy, hummocks. Drawn units. */
export function materialShape(material, x, y) {
  switch (material) {
    case MATERIAL.rock:
      return (ridged(x / 16, y / 16, 2) - 0.45) * 1.2;
    case MATERIAL.sand:
      return dunes(x, y);
    case MATERIAL.snow:
      return fbm(x / 64, y / 64, 3) * 0.6;
    case MATERIAL.forest:
      return noise(x / 14, y / 14) * 0.35;
    case MATERIAL.wetland:
      return fbm(x / 30, y / 30, 2) * 0.1;
    case MATERIAL.badlands:
      return (ridged(x / 18, y / 18, 3) - 0.5) * 1.4;
    case MATERIAL.built:
      return fbm(x / 30, y / 30, 2) * 0.2;
    default:
      return fbm(x / 20, y / 20, 2) * 0.5;
  }
}

/* How much large relief each material carries: mountain ranges with crisp
   ridges in rock, rolling hills in soil, next to nothing in a marsh. Scaled
   again by how high the ground stands (rangeHeight). */
const RANGE = [0.55, 1.25, 0.25, 0.9, 0.55, 0.04, 0.7, 0.12];
// How deeply water cuts each material: soft ground most.
const ERODES = [0.9, 0.75, 0.15, 0.35, 0.6, 0.0, 1.3, 0.1];

/* The height of the ranges a material raises at `rise` (0..1 of the way up
   the map), in drawn units: real relief grows with altitude -- lowlands
   roll, highlands are cut deep. */
export function rangeHeight(material, rise) {
  return (15 + 80 * Math.pow(rise, 1.4)) * (RANGE[material] ?? 0.5);
}

export function erodibility(material) {
  return ERODES[material] ?? 0.5;
}

/* Ranges: ridged multifractal, about -0.5..0.5. Each octave is weighted by
   the one above, so spurs branch off ridges the way they do in real
   mountains, and valleys between them stay smooth-floored. */
export function ranges(x, y) {
  return (ridged(x / 220, y / 220, 5) - 0.42) + fbm(x / 80 + 3.3, y / 80 - 7.1, 3) * 0.35;
}

/* ---- Erosion ---------------------------------------------------------

   Gullies the way water cuts them: a field of short waves, each laid
   ACROSS the local slope so its troughs run downhill, summed over a jittered
   lattice and over octaves. Each octave turns to follow the slope the
   octaves above it made, so small gullies run into bigger ones -- the
   branching, dendritic pattern real drainage has. After the erosion filter
   popularized by Clay John and Inigo Quilez's eroded-terrain work. */

const PHASES = 1024;
const COS = new Float32Array(PHASES);
const SIN = new Float32Array(PHASES);
for (let i = 0; i < PHASES; i++) {
  COS[i] = Math.cos((i / PHASES) * 2 * Math.PI);
  SIN[i] = Math.sin((i / PHASES) * 2 * Math.PI);
}

// One lattice evaluation, into out[0] (height, -1..1), out[1], out[2] (its
// derivative along x and y, per lattice unit, over 2 pi). Each lattice point
// is jittered by up to a quarter and reaches one unit, so the 3 x 3 points
// round the nearest one are all that can touch (px, py).
function gullyCell(px, py, dirX, dirY, out) {
  const ix = Math.round(px);
  const iy = Math.round(py);
  const fx = px - ix;
  const fy = py - iy;
  let h = 0;
  let dx = 0;
  let dy = 0;
  let weight = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const code = hash(ix + i, iy + j);
      const ox = fx - i - ((code & 1023) / 1023) * 0.5 + 0.25;
      const oy = fy - j - (((code >>> 10) & 1023) / 1023) * 0.5 + 0.25;
      const d = ox * ox + oy * oy;
      if (d >= 1) continue;
      const t = 1 - d;
      const w = t * t * t;
      weight += w;
      const phase = (((ox * dirX + oy * dirY) * PHASES) | 0) & (PHASES - 1);
      h += COS[phase] * w;
      dx -= SIN[phase] * dirX * w;
      dy -= SIN[phase] * dirY * w;
    }
  }
  out[0] = weight ? h / weight : 0;
  out[1] = weight ? dx / weight : 0;
  out[2] = weight ? dy / weight : 0;
}

const CELL = new Float32Array(3);

/* Gullies at (x, y) on ground whose drawn slope is (gx, gy), from waves
   `wavelength` units long down to `finest`. Returns drawn units of height,
   scaled by `depth`; zero on flat ground, where water does not cut. */
export function gullies(x, y, gx, gy, depth, wavelength = 56, finest = 4) {
  let slopeX = gx;
  let slopeY = gy;
  let sum = 0;
  let amp = 1;
  // Dead-flat ground still drains somewhere: a slow-turning direction
  // stands in where the land gives none.
  if (Math.hypot(slopeX, slopeY) < 1e-3) {
    const turn = noise(x / 300, y / 300) * Math.PI * 2;
    slopeX = Math.cos(turn) * 1e-3;
    slopeY = Math.sin(turn) * 1e-3;
  }
  for (let length = wavelength; length >= finest; length /= 2) {
    const slope = Math.hypot(slopeX, slopeY);
    // Waves run across the slope, so their troughs run down it.
    gullyCell(x / length, y / length, slopeY / slope, -slopeX / slope, CELL);
    // Shallow on gentle ground, full depth from a 1-in-4 slope.
    const steep = 0.3 + 0.7 * Math.min(1, slope / 0.25);
    const step = amp * depth * steep;
    sum += CELL[0] * step;
    // The slope this octave made, for the next to follow.
    slopeX += CELL[1] * step * (2 * Math.PI / length);
    slopeY += CELL[2] * step * (2 * Math.PI / length);
    amp *= 0.5;
  }
  return sum;
}

/* Strata: flat-lying beds that weather into steps. `h` in drawn units. */
export function terrace(h, thickness = 2.2, hardness = 0.75) {
  const k = h / thickness;
  const floor = Math.floor(k);
  const f = k - floor;
  // Each bed's top is flat and its riser steep, but never a sheer wall.
  const stepped = floor + Math.pow(f, 1 + hardness * 5);
  return (h + (stepped * thickness - h) * hardness);
}
