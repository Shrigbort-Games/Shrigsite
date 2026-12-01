/* Shaders for the terrain heightfield.

   One instance per terrain cell, drawn as a five-faced box (top plus four
   walls, no floor). The vertex shader reads the cell's own level and each
   wall's neighbour level out of a texture and displaces the box to match, so
   a window swap is two texture uploads rather than a mesh rebuild.

   A wall whose neighbour sits at the same level gets a zero drop and
   collapses to a zero-area quad, which the rasterizer discards for free.
   That is what makes the old renderer's greedy rectangle merge and its
   per-edge run-length decomposition (edgeSegments) unnecessary: with one
   instance per cell, an edge only ever borders a single neighbour.

   All lighting is world-fixed. A single sun sits in the west-north-west at
   about 45 degrees, so a west-facing cliff is the bright one and an
   east-facing cliff the shadowed one at every azimuth -- face shade comes
   from the world-space face normal, which is a per-face constant, so the
   camera angle never enters it. */

// faceId: 0 = top, 1 = -Y, 2 = +X, 3 = +Y, 4 = -X.
export const FACE_TABLES = /* glsl */`
const ivec2 FACE_OFFSET[5] = ivec2[5](
  ivec2(0, 0), ivec2(0, -1), ivec2(1, 0), ivec2(0, 1), ivec2(-1, 0));
const vec3 FACE_NORMAL[5] = vec3[5](
  vec3(0.0, 0.0, 1.0), vec3(0.0, -1.0, 0.0), vec3(1.0, 0.0, 0.0),
  vec3(0.0, 1.0, 0.0), vec3(-1.0, 0.0, 0.0));
`;

/* A sun, plus the sky it hangs in.

   The key is a real directional light: a single sun at a fixed compass
   bearing (west-north-west) and a fixed elevation of about 45 degrees, with
   an ordinary Lambert term. That elevation is what makes the four wall
   directions separate on their own -- the previous rig sat the key nearly
   overhead, where N.L collapses east, north and south to the same value, and
   had to fake the difference with a wrapped diffuse and a counter-light.
   With the sun down at a plausible mid-morning angle the geometry does that
   work, so the shading says which way a cliff faces because it actually
   does.

   Lambert alone would leave every east-facing wall at pure sky colour, so
   the sun keeps a small wrap: the terminator softens over SUN_WRAP instead
   of stopping dead. That is the one deliberate departure from physical, and
   it stands in for the light a real scene gets bounced back at it.

   Ambient is a hemisphere rather than a constant -- cool sky from above,
   warm bounced ground from below -- and it is generous on purpose. Outdoor
   daylight ambient really is a large fraction of the key, and the ask is a
   broadly well-lit world: nothing here should read as being in a cave. What
   it must not do is flatten the scene, which is why it varies with the
   normal instead of being a flat lift. */
export const LIGHTING = /* glsl */`
// Sun direction, pointing FROM the surface TOWARD the sun. Bearing is
// west-north-west; the z term sets it about 45 degrees above the horizon.
const vec3 SUN_DIR = normalize(vec3(-0.68, 0.26, 0.75));
const vec3 SUN_COLOR = vec3(1.14, 1.05, 0.90);
const vec3 SKY_COLOR = vec3(0.50, 0.61, 0.82);
const vec3 BOUNCE_COLOR = vec3(0.46, 0.40, 0.32);
const float SUN_STRENGTH = 0.92;
const float SUN_WRAP = 0.22;
const float AMBIENT = 0.46;
// Slight lift of the midtones only, so the lit side gains a little shape
// without the terminator turning into a hard edge.
const float RAMP_SHAPE = 0.22;

vec3 faceLight(vec3 normal) {
  float lambert = dot(normal, SUN_DIR);
  // Wrapped Lambert: zero at -SUN_WRAP rather than at 0, renormalized so a
  // face pointing straight at the sun still receives exactly 1.
  float sun = clamp((lambert + SUN_WRAP) / (1.0 + SUN_WRAP), 0.0, 1.0);
  sun = mix(sun, smoothstep(0.0, 1.0, sun), RAMP_SHAPE);
  vec3 hemisphere = mix(BOUNCE_COLOR, SKY_COLOR, 0.5 + 0.5 * normal.z);
  return SUN_COLOR * (SUN_STRENGTH * sun) + hemisphere * AMBIENT;
}
`;

/* What open water looks like, for every shader that draws some.

   Two do: the terrain draws the map's ocean, lake and river cells, and the
   sea plane draws the water that continues past the map's edge. The two meet
   along the map's boundary, coplanar and edge to edge, so they have to agree
   exactly on the colour of a flat lit water surface and on the ripple marks
   scattered over it -- one definition, spliced into both, is what makes that
   boundary impossible to find. */
const WATER_LOOK = /* glsl */`
const vec3 WATER_TINT = vec3(0.92, 1.00, 1.14);
const float WATER_SKY = 0.07;
const float RIPPLE_FOAM = 0.22;
const float RIPPLE_RUN = 3.0;
const float RIPPLE_DENSITY = 0.055;

// Open-water ripples: a sparse scatter of short horizontal dashes, keyed off
// a hash of the cell so they are stable frame to frame. They run in threes
// because single cells read as noise or dead pixels, and a short dash reads
// as a wave crest.
float openRipple(ivec2 cell) {
  vec2 key = vec2(floor(float(cell.x) / RIPPLE_RUN), float(cell.y));
  float hash = fract(sin(dot(key, vec2(41.3, 289.1))) * 43758.5453);
  return step(1.0 - RIPPLE_DENSITY, hash);
}

// A flat water surface takes an extra dose of sky on top of the ordinary
// rig: with no slope to shade it is otherwise the one thing in the scene the
// stylized lighting cannot make interesting, and reflected sky is what it
// would actually be showing.
vec3 waterLight() {
  vec3 light = faceLight(vec3(0.0, 0.0, 1.0));
  return light * WATER_TINT + SKY_COLOR * WATER_SKY;
}
`;

/* Surface marks: the pattern a biome's flat colour carries (speckle,
   patches, stripes, cracks, veins), from the surface catalog
   (mapgen/world/surfaces.yaml). Each biome's pattern code and numbers ride
   in rows 1 and 2 of the palette texture (textures.js), so a world's own
   palette needs no shader change.

   Marks are a function of the WORLD cell, not the window cell, so they stay
   put as the window moves and the sea plane past the map's edge can draw
   the same marks on the same liquid. A mark is whole cells: like shore
   foam, a smooth curl laid over voxel ground would read as a texture
   pasted on top of the world.

   Continuous patterns never get finer than two window cells: at a coarse
   zoom-out step a nine-cell crack net would alias into noise, so it grows
   with the step instead. */
export const SURFACE_LOOK = /* glsl */`
float markHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float markNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = markHash(i);
  float b = markHash(i + vec2(1.0, 0.0));
  float c = markHash(i + vec2(0.0, 1.0));
  float d = markHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 1 where a mark sits on this cell, else 0. code/scale/coverage are the
// pattern's catalog row; cell is the world cell; winStep the window's step.
float surfaceMark(int code, vec2 cell, float scale, float coverage, float winStep) {
  if (code == 1) {
    // speckle: lone cells
    return step(1.0 - coverage, markHash(cell));
  }
  float s = max(scale, winStep * 2.0);
  if (code == 2) {
    // patches: blotches of two octaves of value noise
    float n = markNoise(cell / s) * 0.7 + markNoise(cell / (s * 0.4) + 17.0) * 0.3;
    return step(1.0 - coverage * 0.6, n + 0.15);
  }
  if (code == 3) {
    // stripes: diagonal bands, bent by slow noise so they read as ripples
    float t = (cell.x + cell.y * 0.6 + markNoise(cell / (s * 4.0)) * s * 2.0) / s;
    return step(1.0 - coverage, fract(t));
  }
  if (code == 4) {
    // cracks: the edges of a jittered cell net (Worley F2 - F1)
    vec2 p = cell / s;
    vec2 i = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        vec2 o = vec2(markHash(i + g), markHash(i + g + 31.7));
        float d = length(g + o - f);
        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
      }
    }
    return step(d2 - d1, coverage * 0.9);
  }
  if (code == 5) {
    // veins: the zero line of smooth noise, thin and winding
    float n = (markNoise(cell / s) + markNoise(cell / (s * 0.5) + 5.3) * 0.5) / 1.5;
    return step(abs(n - 0.5), coverage * 0.18);
  }
  return 0.0;
}
`;

/* Painterly grading, applied after the lighting. Terrain colours arrive as
   flat per-biome fills, and a flat fill lit by a soft ramp lands almost
   entirely in the midtones; pulling saturation up and putting a gentle
   S-curve through the value is what keeps the extra light directions from
   averaging back out into a wash.

   Foam is not pure white: it is water catching the sky, so it keeps a trace
   of blue and stays a shade under 1.0, which also leaves the grading
   somewhere to go instead of clipping.

   uDaylight is the hour: the day/night cycle's light as a per-channel
   multiplier, exactly 1 at noon (see daylightTint in local/daylight.js). It
   is applied here, first, because every world shader -- terrain, sea,
   clouds -- ends in grade(), so one uniform lights all three alike and the
   sea's seam with the map's own ocean cannot open up at dusk. */
/* How strongly grade() turns the world into the terminal palette:
   TEAL_STRENGTH while the player's teal switch is on, 0 while off. One
   object shared by every material that grades, so the switch reaches them
   all at once. */
export const TEAL_STRENGTH = 1.0;
export const tealFilter = { value: TEAL_STRENGTH };

export const GRADING = /* glsl */`
uniform vec3 uDaylight;
const vec3 FOAM_COLOR = vec3(0.93, 0.97, 1.00);
const float SATURATION = 1.12;
const float CONTRAST = 0.22;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
// The terminal palette, an old-school limited-colour map: six families of
// TERMINAL_STEPS fixed shades each. Water is blue -- told by the surface
// being water, not by hue, since some rock is blue too. Otherwise a
// colourless colour is grey (rock, snow), and for the rest the hue picks
// one of four (hueRamp): amber, olive, teal or violet. With only amber and
// teal, every yellow or blue ground went teal and a whole map read as one
// green; with a family per hue (eight), the map looked the same as with
// the filter off.
// Brightness, stretched between TEAL_BLACK and TEAL_WHITE, picks the step.
// TERMINAL GREEN (branch dungeon-synth-ui): every family below is now a
// dark mint green -- pure, yellow-, olive-, sea- and grey-green, water
// darkest, near black -- so the map is one phosphor like the page around
// it. The family names and the
// comments on each describe the ground they hold, not their colour.
// Mixed in by uTealFilter (tealFilter above; the player's switch). 0 is off.
uniform float uTealFilter;
const float TERMINAL_STEPS = 6.0;
// Brightness is raised to this power before it is cut into steps. Most
// ground is dark before the filter and snow is bright, so cut evenly the
// ground got one step and snow all the rest: a flat field beside detailed
// snow, which read as a locked area. Under 1 spreads the dark end over more
// steps and evens out how bright one region looks beside another.
const float TERMINAL_CURVE = 0.55;
// Most ground is darker than mid-grey before the filter, so the stretch
// tops out low: a typical field lands mid-ramp, not near its dark end.
const float TEAL_BLACK = 0.02;
const float TEAL_WHITE = 0.85;
// Each family runs dark -> mid -> light, the mid a step off the straight
// line between the ends, so neighbouring steps differ in hue as well as
// brightness (the way a brown runs from umber to tan) and read as
// different grounds rather than one shade lighter.
// Every family's lower half is raised -- most land sits in the bottom two
// steps, and at near-black it read as unlit -- and kept saturated, since a
// greyish green read as land seen through mist.
const vec3 TEAL_DARK = vec3(0.01, 0.14, 0.08);
const vec3 TEAL_MID = vec3(0.08, 0.45, 0.28);
const vec3 TEAL_LIGHT = vec3(0.45, 0.92, 0.65);
// Yellow and yellow-green ground: khaki waste, lime crust, straw.
const vec3 OLIVE_DARK = vec3(0.05, 0.14, 0.06);
const vec3 OLIVE_MID = vec3(0.30, 0.55, 0.25);
const vec3 OLIVE_LIGHT = vec3(0.72, 0.95, 0.60);
// Blue and purple ground, leaning violet so it is never taken for water.
const vec3 VIOLET_DARK = vec3(0.01, 0.12, 0.11);
const vec3 VIOLET_MID = vec3(0.10, 0.42, 0.38);
const vec3 VIOLET_LIGHT = vec3(0.50, 0.90, 0.80);
// Colourless ground -- grey rock, ash, snow -- runs through near-greys with
// a breath of teal, to near-white at the top, so snow reads as snow rather
// than as the brightest grass.
const vec3 GREY_DARK = vec3(0.04, 0.08, 0.06);
const vec3 GREY_MID = vec3(0.30, 0.42, 0.36);
const vec3 GREY_LIGHT = vec3(0.78, 0.92, 0.84);
const vec3 WATER_DARK = vec3(0.00, 0.03, 0.02);
const vec3 WATER_MID = vec3(0.02, 0.14, 0.10);
const vec3 WATER_LIGHT = vec3(0.22, 0.52, 0.40);
// Brown, a little short of a full orange: a true amber jumped off the map
// ahead of everything else on it.
const vec3 AMBER_DARK = vec3(0.03, 0.10, 0.05);
const vec3 AMBER_MID = vec3(0.20, 0.38, 0.24);
const vec3 AMBER_LIGHT = vec3(0.60, 0.82, 0.62);
// Below this saturation a colour is grey and goes to the grey family
// whatever its hue.
const float FAMILY_MIN_SATURATION = 0.18;

/* Hue (0-1, red at 0) and saturation of a colour. */
vec2 hueSaturation(vec3 c) {
  float high = max(c.r, max(c.g, c.b));
  float low = min(c.r, min(c.g, c.b));
  float range = high - low;
  if (range < 1e-5) return vec2(0.0);
  float hue;
  if (high == c.r) hue = mod((c.g - c.b) / range, 6.0);
  else if (high == c.g) hue = (c.b - c.r) / range + 2.0;
  else hue = (c.r - c.g) / range + 4.0;
  return vec2(hue / 6.0, range / high);
}

/* A three-point ramp: dark at 0, mid at 0.5, light at 1. */
vec3 ramp3(vec3 dark, vec3 mid, vec3 light, float t) {
  return t < 0.5 ? mix(dark, mid, t * 2.0) : mix(mid, light, t * 2.0 - 1.0);
}

/* The family a coloured (not grey) hue belongs to, at step t. Hue runs
   0-1 from red through yellow (1/6), green (1/3), cyan (1/2), blue (2/3)
   and magenta (5/6) back to red. */
vec3 hueRamp(float hue, float t) {
  if (hue < 0.12 || hue >= 0.92) return ramp3(AMBER_DARK, AMBER_MID, AMBER_LIGHT, t);
  if (hue < 0.27) return ramp3(OLIVE_DARK, OLIVE_MID, OLIVE_LIGHT, t);
  if (hue < 0.52) return ramp3(TEAL_DARK, TEAL_MID, TEAL_LIGHT, t);
  return ramp3(VIOLET_DARK, VIOLET_MID, VIOLET_LIGHT, t);
}

/* The palette alone, for a colour that skips the rest of grade() -- a
   glowing mark, which must not dim at night but must still be in palette.
   the water argument is 1 on a water surface, 0 elsewhere. */
vec3 tealWash(vec3 color, float water) {
  vec2 hs = hueSaturation(color);
  float level = pow(smoothstep(TEAL_BLACK, TEAL_WHITE, dot(color, LUMA)), TERMINAL_CURVE);
  float step = min(floor(level * TERMINAL_STEPS), TERMINAL_STEPS - 1.0) / (TERMINAL_STEPS - 1.0);
  vec3 shade = hueRamp(hs.x, step);
  if (water > 0.5) shade = ramp3(WATER_DARK, WATER_MID, WATER_LIGHT, step);
  else if (hs.y < FAMILY_MIN_SATURATION) shade = ramp3(GREY_DARK, GREY_MID, GREY_LIGHT, step);
  return mix(color, shade, uTealFilter);
}
vec3 tealWash(vec3 color) { return tealWash(color, 0.0); }

vec3 grade(vec3 color, float water) {
  color *= uDaylight;
  color = mix(vec3(dot(color, LUMA)), color, SATURATION);
  color = clamp(color, 0.0, 1.0);
  color = mix(color, smoothstep(0.0, 1.0, color), CONTRAST);
  return tealWash(color, water);
}
vec3 grade(vec3 color) { return grade(color, 0.0); }
`;

export const TERRAIN_VERTEX = /* glsl */`
precision highp float;
precision highp sampler2D;

uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform sampler2D uLevel;
uniform sampler2D uSmooth;
uniform sampler2D uBiome;
uniform sampler2D uPalette;
uniform vec2 uGridSize;
uniform vec2 uWorldSize;
uniform vec2 uOrigin;
uniform float uStep;
uniform float uHeightPerLevel;
uniform float uLevels;
uniform float uWaterBias;

in vec2 aCorner;
in float aFaceId;
in float aTop;
in vec2 aCell;

out vec3 vBase;
out vec3 vLight;
out float vFootDistance;
out float vWallHeight;
out float vFoam;
// The cell's surface: pattern code, scale, contrast, coverage; its mark
// colour and glow; and the world cell the marks are keyed on.
flat out vec4 vSurface;
flat out vec3 vAccent;
flat out float vGlow;
flat out vec2 vWorldCell;
flat out float vWater;
flat out float vTopFace;
out vec3 vWorldPos;
flat out vec3 vFaceNormal;

${FACE_TABLES}
${LIGHTING}
${WATER_LOOK}

// Full spread of the height term on top faces. A heightfield drawn as
// flat-topped blocks carries all of its relief in the risers between levels,
// and on a slope every riser faces the same way: from the downhill side you
// see all of them, from the uphill side they are all turned away and
// occluded, so the same hillside went from terraced to featureless purely
// with rotation. Shading tops by level puts the relief on the surface the
// camera can always see. Multiplicative, so it reads as the same terrain lit
// from higher up rather than as a wash toward grey.
const float TOP_ELEVATION_SPREAD = 0.7;

/* Foam and ripples on the water surface.

   Water is the one biome with no slope to shade and no risers to catch the
   sun, so it arrives as a single flat fill however good the lighting rig is.
   Two marks break it up, and both are drawn a whole cell at a time: the
   terrain is voxels, and a smooth curl of foam laid over blocky coastline
   geometry would read as a texture sitting on top of the world rather than
   as part of it.

   Shore foam is the important one -- it is where water meets land, so it
   traces the coastline exactly and doubles as a legibility win: at a glance
   the white line says where the shore is even when sand and shallow water
   are close in value. It uses the 8-neighbourhood rather than the 4 so a
   diagonal staircase of coast gets an unbroken line instead of a dotted one.

   Open-water ripples are decoration, and they belong to WATER_LOOK above so
   the sea plane past the map's edge scatters exactly the same marks. */
const float SHORE_FOAM = 0.55;

float waterAt(ivec2 cell, ivec2 last) {
  // Clamped, so the window's own border never manufactures a coastline: a
  // detail window stops mid-ocean and its edge cells must not be foamed.
  ivec2 c = clamp(cell, ivec2(0), last);
  int code = int(floor(texelFetch(uBiome, c, 0).r * 255.0 + 0.5));
  return step(0.5, texelFetch(uPalette, ivec2(code, 0), 0).a);
}

float shoreFoam(ivec2 cell) {
  ivec2 last = ivec2(uGridSize) - 1;
  float land = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      land = max(land, 1.0 - waterAt(cell + ivec2(dx, dy), last));
    }
  }
  return land;
}

float levelAt(ivec2 cell) {
  return floor(texelFetch(uLevel, cell, 0).r * 255.0 + 0.5);
}

/* The real surface normal at a cell, from the central difference of the
   SMOOTHED (unquantized) elevation.

   This is what makes terrain read the same from every direction. Drawn as
   flat-topped blocks, a heightfield carries all its relief in the risers
   between levels, and on a slope every riser faces the same way: from the
   downhill side you see all of them, from the uphill side they are all
   turned away and occluded. Shading tops by a constant up-vector therefore
   left the same hillside terraced from one azimuth and nearly featureless
   from the opposite one -- measured on the rotation sweep, which is exactly
   what that sweep exists to catch. Shading tops by their actual slope puts
   the relief on the surface the camera can always see.

   The gradient comes from the smoothed elevation rather than the quantized
   levels because a terrace's top is flat by construction: a level-based
   gradient would be zero across every terrace and huge at its edge, giving
   an outline rather than a lit surface. */
vec3 topNormal(ivec2 cell) {
  ivec2 last = ivec2(uGridSize) - 1;
  float east = texelFetch(uSmooth, clamp(cell + ivec2(1, 0), ivec2(0), last), 0).r;
  float west = texelFetch(uSmooth, clamp(cell + ivec2(-1, 0), ivec2(0), last), 0).r;
  float south = texelFetch(uSmooth, clamp(cell + ivec2(0, 1), ivec2(0), last), 0).r;
  float north = texelFetch(uSmooth, clamp(cell + ivec2(0, -1), ivec2(0), last), 0).r;
  // uSmooth is normalized 0..1 over the same range the level grid quantizes,
  // so one unit of it is uLevels * uHeightPerLevel world units of height.
  float rise = (uLevels * uHeightPerLevel) / (2.0 * uStep);
  return normalize(vec3(-(east - west) * rise, -(south - north) * rise, 1.0));
}

void main() {
  ivec2 cell = ivec2(aCell);
  int faceId = int(aFaceId + 0.5);
  float level = levelAt(cell);
  int biomeCode = int(floor(texelFetch(uBiome, cell, 0).r * 255.0 + 0.5));
  vec4 palette = texelFetch(uPalette, ivec2(biomeCode, 0), 0);
  float isWater = step(0.5, palette.a);

  // Water is lifted by a hair: a river sits at the altitude of the land it
  // runs through, so its top face can be exactly coplanar with the bank
  // beside it, which is a textbook z-fighting case and showed up as a
  // flickering seam along every coastline.
  float top = level * uHeightPerLevel + isWater * uWaterBias;

  float drop = 0.0;
  if (faceId > 0) {
    ivec2 neighbour = cell + FACE_OFFSET[faceId];
    bool inside = all(greaterThanEqual(neighbour, ivec2(0)))
      && all(lessThan(neighbour, ivec2(uGridSize)));

    // Outside the sampled window there is no neighbour to step down to, and
    // what belongs there depends on WHY the window stops.
    //
    // At the edge of the world nothing continues, so the block has to be
    // closed off, and the level it closes off AT is one below sea level --
    // the same floor the ocean's own border cells drop to, which is what
    // gives the map its visible slab rim.
    //
    // Both halves of that matter. A block carries no floor face and its back
    // faces are culled, so a wall that stops short leaves the block
    // see-through from below: a border cell 44 levels tall given a one-level
    // lip showed a thin band of side wall and then open background beneath
    // it, which is what turned the coastal cliffs along the map border into
    // floating, transparent spires. Stopping at sea level instead fixes the
    // cliff but not the rim: measured against the shot, the lowest drawn
    // pixel beside a border headland was the ocean rim and directly under it
    // was the land's own wall, 6-15 rows higher, leaving a notch of open
    // background cut into the slab edge under every piece of coastal land.
    // One floor for both is what makes the rim continuous all the way round.
    //
    // At an interior window edge the coarse base layer is already drawing
    // the ground that continues past it, and the detail layer paints over
    // base unconditionally (see terrain.scene.js), so a full skirt there
    // would be a cliff wall painted across real terrain. A one-level lip is
    // the least the edge can be, and that edge normally sits off-screen.
    vec2 neighbourWorld = (aCell + vec2(FACE_OFFSET[faceId])) * uStep + uOrigin;
    bool beyondWorld = any(lessThan(neighbourWorld, vec2(0.0)))
      || any(greaterThanEqual(neighbourWorld, uWorldSize));
    float outsideLevel = beyondWorld ? -1.0 : level - 1.0;

    float neighbourLevel = inside ? levelAt(neighbour) : outsideLevel;
    drop = max(0.0, level - neighbourLevel) * uHeightPerLevel;
  }

  float z = mix(top - drop, top, aTop);
  vec2 xy = (aCell + aCorner) * uStep + uOrigin;

  // The elevation term belongs to the block, not to one of its faces, so it
  // scales the base colour before the light touches it -- that keeps a
  // cliff's side the same altitude tone as its own top. Water is exempt: a
  // lake is not lighter for being up a mountain.
  float heightScale = mix(
    1.0 + (clamp(level / max(uLevels, 1.0), 0.0, 1.0) - 0.5) * TOP_ELEVATION_SPREAD,
    1.0, isWater);

  // Water stays flat-lit: a lake surface has no slope to shade, and running
  // the gradient over it only picks up the bed underneath.
  vec3 normal = (faceId == 0 && isWater < 0.5) ? topNormal(cell) : FACE_NORMAL[faceId];
  vBase = palette.rgb * heightScale;
  vLight = mix(faceLight(normal), waterLight(), isWater);
  // Only the top face: foam is a surface effect, and the thin wall a water
  // cell drops down to its neighbour is not a surface the player reads.
  float shore = (isWater > 0.5 && faceId == 0) ? shoreFoam(cell) : 0.0;
  vFoam = (isWater > 0.5 && faceId == 0)
    ? max(shore * SHORE_FOAM, (1.0 - shore) * openRipple(cell) * RIPPLE_FOAM)
    : 0.0;

  vFootDistance = z - (top - drop);
  vWallHeight = drop;

  vec4 surfaceA = texelFetch(uPalette, ivec2(biomeCode, 1), 0);
  vec4 surfaceB = texelFetch(uPalette, ivec2(biomeCode, 2), 0);
  vSurface = vec4(floor(surfaceA.a * 255.0 + 0.5), surfaceB.r * 255.0, surfaceB.g, surfaceB.b);
  vAccent = surfaceA.rgb;
  vGlow = surfaceB.a;
  vWorldCell = aCell * uStep + uOrigin;
  vWater = isWater;
  vTopFace = faceId == 0 ? 1.0 : 0.0;
  vWorldPos = vec3(xy, z);
  vFaceNormal = FACE_NORMAL[faceId];

  gl_Position = projectionMatrix * modelViewMatrix * vec4(xy, z, 1.0);
}
`;

export const TERRAIN_FRAGMENT = /* glsl */`
precision highp float;

uniform float uHeightPerLevel;
uniform float uStep;

in vec3 vBase;
in vec3 vLight;
in float vFootDistance;
in float vWallHeight;
in float vFoam;
flat in vec4 vSurface;
flat in vec3 vAccent;
flat in float vGlow;
flat in vec2 vWorldCell;
flat in float vWater;
// Marks are for the ground's surface only: on a cliff's walls one marked
// cell drew as a full-height stripe, and steep country turned into combs.
flat in float vTopFace;
in vec3 vWorldPos;
flat in vec3 vFaceNormal;

out vec4 fragColor;

${GRADING}
${SURFACE_LOOK}

// Slow drift in a biome's brightness across the land, so a wide stretch
// of one biome is not a single flat fill. Water is left alone: a sea that
// brightened in patches would read as shallows that are not there.
const float DRIFT_SPAN = 140.0;
const float DRIFT = 0.16;
// A grain of small blocks, each nudged brighter or darker, the same
// per-voxel jitter the POI models get and at their size (a model's voxel is
// about a third of a cell), so ground and buildings read as one material.
// Keyed on world position, so it holds still as the camera moves. Zoomed out
// past a few pixels per grain block it would shimmer, so it gives way to one
// nudge per cell there.
const float GRAIN_PER_UNIT = 3.0;
const float GRAIN_JITTER = 0.07;

// Ambient occlusion in the crease where a wall meets the ground it stands
// on. Fixed in world units rather than as a fraction of the wall, because
// that is how contact shadow behaves: the darkening lives at the foot and
// fades upward, so a tall cliff carries it only along its base. A wall has
// to be appreciably taller than the crease for the crease to read as one --
// splitting a one-level step into face and shadow looks like a two-tone
// stripe laid on the ground, not like depth.
//
// The crease is tinted, not merely darkened: an occluded surface loses the
// warm sun first and keeps the cool sky fill, so the shadow goes blue rather
// than grey.
const float CONTACT_UNITS = 0.55;
const float CONTACT_MIN_LEVELS = 2.5;
const vec3 CONTACT_TINT = vec3(0.70, 0.76, 0.92);
const float CONTACT_SCALE = 0.78;

void main() {
  float drift = (markNoise(vWorldCell / DRIFT_SPAN) * 0.7 + markNoise(vWorldCell / (DRIFT_SPAN * 0.3) + 9.1) * 0.3 - 0.5);
  // Stepped a hair into the block, so a face lying on a grain boundary
  // does not flicker between the blocks either side of it.
  vec3 grainPos = (vWorldPos - vFaceNormal * 0.01) * GRAIN_PER_UNIT;
  vec3 grain = floor(grainPos);
  float fine = 1.0 - smoothstep(0.3, 0.8, max(fwidth(grainPos.x), fwidth(grainPos.y)));
  float jitter = (mix(markHash(floor(vWorldCell + 0.5) + 17.3),
    markHash(grain.xy + grain.z * vec2(7.13, 3.71)), fine) - 0.5) * 2.0 * GRAIN_JITTER;
  vec3 color = vBase * vLight * (1.0 + (drift * DRIFT + jitter) * (1.0 - vWater));

  float band = CONTACT_UNITS * uHeightPerLevel;
  float tallEnough = step(CONTACT_MIN_LEVELS * uHeightPerLevel, vWallHeight);
  float openness = smoothstep(0.0, band, vFootDistance);
  vec3 crease = mix(CONTACT_TINT * CONTACT_SCALE, vec3(1.0), openness);
  color *= mix(vec3(1.0), crease, tallEnough);

  // Marks are lit like the ground they sit on, unless they glow: a glowing
  // mark is mixed in after grading, so night does not dim it.
  float mark = surfaceMark(int(vSurface.x), vWorldCell, vSurface.y, vSurface.w, uStep) * vSurface.z * vTopFace;
  float glow = step(0.5, vGlow);
  color = mix(color, vAccent * vLight, mark * (1.0 - glow));

  // Mixed in after the crease and before the grading, so foam is graded with
  // the rest of the scene rather than pasted on over the top of it.
  color = mix(color, FOAM_COLOR, vFoam);

  fragColor = vec4(mix(grade(color, vWater), tealWash(vAccent, vWater), mark * glow), 1.0);
}
`;

/* The sea: one flat quad at the ocean's own surface height, reaching far
   past the map on every side.

   This is the whole of the edge treatment, and its point is that it has no
   edge. The map's border cells are ocean, the quad is the same ocean at the
   same height in the same colour with the same ripples, and the map's own
   cells simply paint over it out to the boundary and stop -- there is no
   fade, no overlay and no atmosphere to match, so there is no line for the
   two to disagree along. What lay here before was a cloud bank the terrain
   dissolved into, and every version of it had a seam somewhere, because a
   thing that has to blend two different fields at the same place has a
   place where they can differ. Two copies of one field do not.

   Ripples are keyed off the map's coarse cell grid so they are the same size
   and density as the ones on the map's own ocean; they do not line up with
   them, but a sparse random scatter has no alignment to break. */
export const SEA_VERTEX = /* glsl */`
precision highp float;

uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uSeaLevel;

in vec3 position;

out vec2 vGround;

void main() {
  // World position, not the quad's own: the ripple hash is keyed on world
  // cells so the marks match the map's, and a unit quad's local coordinates
  // never leave one cell.
  vec2 world = (modelMatrix * vec4(position.xy, 0.0, 1.0)).xy;
  vGround = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, uSeaLevel, 1.0);
}
`;

export const SEA_FRAGMENT = /* glsl */`
precision highp float;

uniform vec3 uSeaColor;
uniform float uStep;
// The ocean's own palette entry, for its surface marks (a lava sea's cracks).
uniform sampler2D uPalette;
uniform int uOceanCode;

in vec2 vGround;

out vec4 fragColor;

${LIGHTING}
${WATER_LOOK}
${GRADING}
${SURFACE_LOOK}

void main() {
  ivec2 cell = ivec2(floor(vGround / uStep));
  vec3 light = waterLight();
  vec3 color = uSeaColor * light;
  color = mix(color, FOAM_COLOR, openRipple(cell) * RIPPLE_FOAM);
  float mark = 0.0;
  float glow = 0.0;
  vec3 accent = vec3(0.0);
  if (uOceanCode >= 0) {
    vec4 a = texelFetch(uPalette, ivec2(uOceanCode, 1), 0);
    vec4 b = texelFetch(uPalette, ivec2(uOceanCode, 2), 0);
    // The terrain keys marks on window cells times the step, so the sea
    // does the same to land its marks on the same world cells.
    vec2 worldCell = vec2(cell) * uStep;
    mark = surfaceMark(int(floor(a.a * 255.0 + 0.5)), worldCell, b.r * 255.0, b.b, uStep) * b.g;
    glow = step(0.5, b.a);
    accent = a.rgb;
    color = mix(color, accent * light, mark * (1.0 - glow));
  }
  fragColor = vec4(mix(grade(color, 1.0), tealWash(accent, 1.0), mark * glow), 1.0);
}
`;
