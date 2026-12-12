/* Shaders for the terrain surface, the sea past the map's edge, and the
   lighting and grading every world shader shares.

   All lighting is world-fixed. A single sun sits in the west-north-west at
   about 45 degrees, so a west-facing slope is the bright one and an
   east-facing slope the shadowed one at every azimuth -- shade comes from
   the world-space surface normal, so the camera angle never enters it. */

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

   Two do: the terrain draws the map's sea, lakes and rivers, and the sea
   plane draws the water that continues past the map's edge. The two meet
   along the map's boundary, coplanar and edge to edge, so they have to agree
   exactly on the colour of a flat lit water surface and on the glints
   scattered over it -- one definition, spliced into both, is what makes that
   boundary impossible to find. Glints are a function of world position, so
   both draw the same ones in the same places. */
const WATER_LOOK = /* glsl */`
const vec3 WATER_TINT = vec3(0.92, 1.00, 1.14);
const float WATER_SKY = 0.07;
const float RIPPLE_FOAM = 0.2;

float waterHash(vec2 p) {
  return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453);
}

float waterNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), f.x),
    mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), f.x), f.y);
}

// Wind-ruffled glints: soft streaks lying across the swell, fixed in the
// world. px is world units per pixel; past a couple the streaks would only
// shimmer, so they fade out as the map zooms away.
float openRipple(vec2 p, float px) {
  float n = waterNoise(vec2(p.x / 5.0, p.y / 1.3)) * 0.65
    + waterNoise(vec2(p.x / 2.1 + 7.1, p.y / 0.6)) * 0.35;
  return smoothstep(0.7, 0.9, n) * (1.0 - smoothstep(0.8, 2.5, px));
}

// A flat water surface takes an extra dose of sky on top of the ordinary
// rig: with no slope to shade it is otherwise the one thing in the scene the
// lighting cannot make interesting, and reflected sky is what it would
// actually be showing.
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

   Marks are a function of WORLD position, so they stay put as the camera
   moves and the sea plane past the map's edge can draw the same marks on
   the same liquid. Continuous patterns never get finer than two window
   cells: at a coarse step a nine-unit crack net would alias into noise. */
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

// 1 where a mark sits at this point, else 0. code/scale/coverage are the
// pattern's catalog row; pos the world position; winStep the window's step.
float surfaceMark(int code, vec2 pos, float scale, float coverage, float winStep) {
  if (code == 1) {
    // speckle: scattered round stones, one at most per unit square
    vec2 g = floor(pos);
    vec2 centre = 0.25 + 0.5 * vec2(markHash(g + 3.1), markHash(g + 7.7));
    float here = step(1.0 - coverage * 1.5, markHash(g));
    return here * step(length(fract(pos) - centre), 0.28);
  }
  float s = max(scale, winStep * 2.0);
  if (code == 2) {
    // patches: blotches of two octaves of value noise
    float n = markNoise(pos / s) * 0.7 + markNoise(pos / (s * 0.4) + 17.0) * 0.3;
    return step(1.0 - coverage * 0.6, n + 0.15);
  }
  if (code == 3) {
    // stripes: diagonal bands, bent by slow noise so they read as ripples
    float t = (pos.x + pos.y * 0.6 + markNoise(pos / (s * 4.0)) * s * 2.0) / s;
    return step(1.0 - coverage, fract(t));
  }
  if (code == 4) {
    // cracks: the edges of a jittered cell net (Worley F2 - F1)
    vec2 p = pos / s;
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
    // veins: short seams along the zero line of smooth noise. The whole
    // line ran on for ever and closed into loops, which read as a web of
    // roads; a second, slower noise keeps about a quarter of it, in pieces.
    float n = (markNoise(pos / s) + markNoise(pos / (s * 0.5) + 5.3) * 0.5) / 1.5;
    float seam = step(0.62, markNoise(pos / (s * 1.3) + 41.7));
    return seam * step(abs(n - 0.5), coverage * 0.12);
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
export const tealFilter = { value: 0 };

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

/* The terrain surface (mesh.js): one vertex per cell centre, raised to the
   cell's height from a float texture. Wherever the ground lies under the
   sea the vertex is held at the sea's surface and carries how deep the
   floor is beneath it, so the coastline is wherever the surface crosses sea
   level -- a smooth line, not a cell edge -- and the water shades by its
   depth: pale over the shelf, the open sea's colour where it drops away.

   The normal is the real surface slope from the neighbouring heights, so
   the shading is the same from every side. Everything finer than a cell is
   the fragment shader's: each material's grain, as a bump on the light. */
export const TERRAIN_VERTEX = /* glsl */`
precision highp float;
precision highp sampler2D;

uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform sampler2D uLevel;
uniform vec2 uGridSize;
uniform vec2 uWorldSize;
uniform vec2 uOrigin;
uniform float uStep;
uniform float uHeightPerLevel;
uniform float uWaterBias;
// The open sea floor, drawn units below sea level: the height of every
// vertex past the window's edge.
uniform float uDeep;
// Drawn flat (x 1) at height y: the world behind a local map (main.js
// drawWorldBehind), so the ground under a place stays put under its plan as
// the map turns. Colours and shading keep the real heights.
uniform vec2 uFlat;

in vec2 aLocal;
in vec2 aChunk;

out vec3 vWorldPos;
out vec3 vNormal;
out float vDepth;
out float vCurve;

float heightAt(ivec2 cell) {
  if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, ivec2(uGridSize)))) return -uDeep;
  return texelFetch(uLevel, cell, 0).r * uHeightPerLevel;
}

void main() {
  ivec2 cell = ivec2(aChunk + aLocal);
  // The ring past the window's edge is pulled in to the world's edge, so the
  // land ends exactly where the map does.
  vec2 xy = clamp((vec2(cell) + 0.5) * uStep + uOrigin, vec2(0.0), uWorldSize);
  float h = heightAt(cell);
  float east = heightAt(cell + ivec2(1, 0));
  float west = heightAt(cell - ivec2(1, 0));
  float south = heightAt(cell + ivec2(0, 1));
  float north = heightAt(cell - ivec2(0, 1));
  vNormal = normalize(vec3(-(east - west) / (2.0 * uStep), -(south - north) / (2.0 * uStep), 1.0));
  float z = max(h, uWaterBias);
  // How hollow the ground is here (positive in a hollow, negative on a
  // crest), from the surface as drawn, so the shore is not a crease.
  float drawn = max(h, uWaterBias);
  vCurve = (max(east, uWaterBias) + max(west, uWaterBias) + max(south, uWaterBias)
    + max(north, uWaterBias) - 4.0 * drawn) / (uStep * uStep);
  vDepth = uWaterBias - h;
  vWorldPos = vec3(xy, z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(xy, uFlat.x > 0.5 ? uFlat.y : z, 1.0);
}
`;

/* Fine relief, below one cell: each material's grain as a height in drawn
   units, lit as a bump and never moved as geometry. */
const RELIEF_LOOK = /* glsl */`
float detailHeight(int material, vec2 p) {
  if (material == 1) {
    // rock: knife-edged facets and loose stone
    float r = 1.0 - abs(markNoise(p / 3.5) * 2.0 - 1.0);
    return r * r * 0.55 + markNoise(p / 1.1) * 0.18;
  }
  if (material == 2) {
    // sand: wind ripples across the dunes, at right angles to the wind
    float t = dot(p, vec2(0.86, 0.5)) * 2.2 + markNoise(p / 5.0) * 4.0;
    return sin(t) * 0.07 + markNoise(p / 9.0) * 0.05;
  }
  if (material == 3) return markNoise(p / 6.0) * 0.1 + markNoise(p / 2.0) * 0.02;
  if (material == 4) {
    // forest: tree crowns, rounded and packed
    float crown = markNoise(p / 1.4);
    return crown * crown * 0.55 + markNoise(p / 5.0) * 0.25;
  }
  if (material == 5) return markNoise(p / 4.0) * 0.03;
  if (material == 6) return markNoise(p / 2.5) * 0.22 + markNoise(p / 0.9) * 0.06;
  if (material == 7) return markNoise(p / 3.0) * 0.05;
  // soil: tussocks and small hollows
  return markNoise(p / 2.4) * 0.13 + markNoise(p / 0.9) * 0.05;
}

/* The surface between cell centres, as a smooth curve through them
   (Catmull-Rom), with its slope: the mesh's triangles are flat, and shading
   them by their own facets drew every cell's diagonal as a crease. Returns
   the height and its x and y slopes, drawn units. */
float drawnAt(ivec2 c) {
  if (any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, ivec2(uGridSize)))) return uWaterBias;
  return max(texelFetch(uLevel, c, 0).r * uHeightPerLevel, uWaterBias);
}

vec4 crWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * vec4(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2);
}

vec4 crSlopes(float t) {
  float t2 = t * t;
  return 0.5 * vec4(-3.0 * t2 + 4.0 * t - 1.0, 9.0 * t2 - 10.0 * t, -9.0 * t2 + 8.0 * t + 1.0, 3.0 * t2 - 2.0 * t);
}

vec3 smoothSurface(vec2 p) {
  vec2 g = (p - uOrigin) / uStep - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  vec4 wx = crWeights(f.x);
  vec4 wy = crWeights(f.y);
  vec4 sx = crSlopes(f.x);
  vec4 sy = crSlopes(f.y);
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      float v = drawnAt(ivec2(i) + ivec2(x - 1, y - 1));
      sum += v * vec3(wx[x] * wy[y], sx[x] * wy[y], wx[x] * sy[y]);
    }
  }
  return vec3(sum.x, sum.yz / uStep);
}

/* Gullies the way water cuts them: a field of short waves, each laid
   ACROSS the local slope so its troughs run downhill, summed over a jittered
   lattice and over octaves. Each octave turns to follow the slope the
   octaves above it made, so small runnels feed bigger gullies -- the
   branching drainage real ground has. After the erosion filter of Clay John
   and Inigo Quilez's eroded-terrain work (relief.js gullies is the same on
   the CPU). Shading only: returns the slope it adds. Each octave fades in
   once it is a few pixels long, so nothing shimmers. */
const float TAU = 6.2831853;
const float GULLY_GAIN = 0.38;

vec3 gullyCell(vec2 p, vec2 dir) {
  vec2 ip = floor(p + 0.5);
  vec2 f = p - ip;
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j));
      vec2 jitter = vec2(markHash(ip + o), markHash(ip + o + 17.3)) * 0.5 - 0.25;
      vec2 q = f - o - jitter;
      float d = dot(q, q);
      if (d >= 1.0) continue;
      float t = 1.0 - d;
      float w = t * t * t;
      weight += w;
      float phase = dot(q, dir) * TAU;
      sum += vec3(cos(phase), -sin(phase) * dir) * w;
    }
  }
  return weight > 0.0 ? sum / weight : vec3(0.0);
}

vec2 fineGullies(vec2 p, vec2 slope, float depth, float start, float px) {
  vec2 s = slope;
  float amp = depth;
  float len = start;
  for (int o = 0; o < 8; o++) {
    float fade = smoothstep(px * 2.0, px * 5.0, len);
    if (fade <= 0.0) break;
    float steepness = length(s);
    vec2 dir = steepness > 1e-4 ? vec2(s.y, -s.x) / steepness : vec2(1.0, 0.0);
    vec3 c = gullyCell(p / len, dir);
    // Where the ground is nearly level (a summit, a hollow) the slope's
    // direction spins round a point and the waves would pinwheel; they ease
    // out there.
    float k = amp * (0.3 + 0.7 * min(1.0, steepness / 0.25)) * smoothstep(0.004, 0.05, steepness) * fade;
    s += c.yz * k * TAU / len;
    // Each octave half as long and well under half as deep, so finer
    // gullies shade more faintly: real ground is rough at every scale, but
    // most of its relief is in its larger forms.
    amp *= GULLY_GAIN;
    len *= 0.5;
  }
  return s - slope;
}

// How deep the gullies are cut here (levelize.js rough), drawn units,
// read smoothly between cells.
float roughAt(vec2 p) {
  vec2 g = (p - uOrigin) / uRoughStep - 0.5;
  ivec2 i = ivec2(floor(g));
  vec2 f = g - floor(g);
  ivec2 last = ivec2(uRoughSize) - 1;
  float a = texelFetch(uRough, clamp(i, ivec2(0), last), 0).r;
  float b = texelFetch(uRough, clamp(i + ivec2(1, 0), ivec2(0), last), 0).r;
  float c = texelFetch(uRough, clamp(i + ivec2(0, 1), ivec2(0), last), 0).r;
  float d = texelFetch(uRough, clamp(i + ivec2(1, 1), ivec2(0), last), 0).r;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec3 detailNormal(int material, vec2 p, vec3 normal, float amount) {
  if (amount <= 0.0) return normal;
  const float E = 0.2;
  float dx = (detailHeight(material, p + vec2(E, 0.0)) - detailHeight(material, p - vec2(E, 0.0))) / (2.0 * E);
  float dy = (detailHeight(material, p + vec2(0.0, E)) - detailHeight(material, p - vec2(0.0, E))) / (2.0 * E);
  return normalize(normal - vec3(dx, dy, 0.0) * amount);
}
`;

export const TERRAIN_FRAGMENT = /* glsl */`
precision highp float;
precision highp sampler2D;

uniform sampler2D uBiome;
uniform sampler2D uPalette;
uniform vec2 uGridSize;
uniform vec2 uOrigin;
uniform float uStep;
uniform float uHeightPerLevel;
uniform float uLevels;
uniform vec3 uSeaColor;
uniform int uOceanCode;
uniform sampler2D uLevel;
uniform float uWaterBias;
// The longest gully the shader draws: half the shortest the level pass cut.
uniform float uGullyStart;
uniform sampler2D uRough;
uniform vec2 uRoughSize;
uniform float uRoughStep;

in vec3 vWorldPos;
in vec3 vNormal;
in float vDepth;
in float vCurve;

out vec4 fragColor;

${LIGHTING}
${WATER_LOOK}
${GRADING}
${SURFACE_LOOK}
${RELIEF_LOOK}

// Slow drift in a biome's brightness across the land, so a wide stretch
// of one biome is not a single flat fill.
const float DRIFT_SPAN = 140.0;
const float DRIFT = 0.14;
// Altitude tone: high ground a shade lighter, low ground a shade darker.
const float ELEVATION_SPREAD = 0.45;
// Biome borders are drawn ragged, not along cell lines: each point looks
// its biome up this many cells off, in a direction from slow noise.
const float BORDER_WARP = 1.3;
// Water over the shelf: pale where shallow, the open sea's own colour from
// this depth (drawn units) down, which is what the sea plane draws.
const float SHELF_SHADE = 4.0;
const vec3 SHALLOW = vec3(0.62, 0.78, 0.74);
// Surf on the shore, where the sea is shallower than this.
const float SURF_DEPTH = 0.35;
const float SURF = 0.6;
// Steep ground sheds its soil: past these slopes (normal.z) bare rock shows.
const float BARE_FROM = 0.80;
const float BARE_FULL = 0.58;
const vec3 BEACH = vec3(0.80, 0.74, 0.58);
const float SLOPE_CONTRAST = 0.55;
const float HOLLOW_SHADE = 0.35;
// How far the soft tint of a biome's marks goes toward their colour.
const float MARK_STRENGTH = 0.3;
// The side of one land tile, world units: a POI model's voxel (24 across the
// 12-unit POI_WORLD_SPAN in markers.js), so ground and building match.
const float GROUND_TILE = 0.5;

int biomeAt(vec2 p) {
  ivec2 c = clamp(ivec2(floor((p - uOrigin) / uStep)), ivec2(0), ivec2(uGridSize) - 1);
  return int(floor(texelFetch(uBiome, c, 0).r * 255.0 + 0.5));
}

vec3 seaMarks(vec3 color, vec3 light, vec2 p, out float glowMark, out vec3 accent) {
  glowMark = 0.0;
  accent = vec3(0.0);
  if (uOceanCode < 0) return color;
  vec4 a = texelFetch(uPalette, ivec2(uOceanCode, 1), 0);
  vec4 b = texelFetch(uPalette, ivec2(uOceanCode, 2), 0);
  float mark = surfaceMark(int(floor(a.a * 255.0 + 0.5)), p, b.r * 255.0, b.b, uStep) * b.g;
  float glow = step(0.5, b.a);
  accent = a.rgb;
  glowMark = mark * glow;
  return mix(color, accent * light, mark * (1.0 - glow));
}

void main() {
  vec2 p = vWorldPos.xy;
  float px = max(length(fwidth(p)), 1e-4);

  // Under the sea.
  if (vDepth > 0.0) {
    vec3 light = waterLight();
    float depth = smoothstep(0.0, 1.0, vDepth / SHELF_SHADE);
    vec3 color = mix(mix(uSeaColor, SHALLOW, 0.55), uSeaColor, depth) * light;
    color = mix(color, FOAM_COLOR, openRipple(p, px) * RIPPLE_FOAM);
    float surf = (1.0 - smoothstep(0.0, SURF_DEPTH, vDepth)) * (0.55 + 0.45 * markNoise(p / 1.7));
    color = mix(color, FOAM_COLOR, surf * SURF);
    float glowMark;
    vec3 accent;
    color = seaMarks(color, light, p, glowMark, accent);
    fragColor = vec4(mix(grade(color, 1.0), tealWash(accent, 1.0), glowMark), 1.0);
    return;
  }

  // Land is coloured and shaded in square tiles, flat across each, so it
  // reads blocky like the voxel models stood on it rather than smooth beside
  // them (user, 2026-12-07: "decrease res of ground further"). Grain finer
  // than a tile would only speckle it, so the gullies are cut no finer.
  p = (floor(p / GROUND_TILE) + 0.5) * GROUND_TILE;
  float tilePx = max(px, GROUND_TILE);

  vec2 warp = vec2(markNoise(p / (uStep * 2.5)), markNoise(p / (uStep * 2.5) + vec2(19.7, 7.3))) - 0.5;
  int code = biomeAt(p + warp * uStep * BORDER_WARP * 2.0);
  // A road keeps its own edges (palette row 3, green: a made way). A cell on
  // one is the road whatever the warp reaches; a cell beside one is never
  // pulled onto it.
  int own = biomeAt(p);
  if (texelFetch(uPalette, ivec2(own, 3), 0).g > 0.5 || texelFetch(uPalette, ivec2(code, 3), 0).g > 0.5) {
    code = own;
  }
  vec4 palette = texelFetch(uPalette, ivec2(code, 0), 0);
  int kind = int(floor(texelFetch(uPalette, ivec2(code, 3), 0).r * 255.0 + 0.5));
  // Above the waterline but looked up as sea: the warp reached over the
  // shore. The point's own cell decides; if that is sea too, it is beach.
  if (kind == 20) {
    code = biomeAt(p);
    palette = texelFetch(uPalette, ivec2(code, 0), 0);
    kind = int(floor(texelFetch(uPalette, ivec2(code, 3), 0).r * 255.0 + 0.5));
  }

  // Lakes and rivers.
  if (kind == 21 || kind == 22) {
    vec3 light = waterLight();
    vec3 color = palette.rgb * light;
    color = mix(color, FOAM_COLOR, openRipple(p, px) * RIPPLE_FOAM);
    fragColor = vec4(grade(color, 1.0), 1.0);
    return;
  }

  vec3 base = kind == 20 ? BEACH : palette.rgb;
  int material = kind == 20 ? 2 : kind;
  vec3 surface = smoothSurface(p);
  vec2 slope = surface.yz + fineGullies(p, surface.yz, roughAt(p), uGullyStart, tilePx);
  vec3 smoothNormal = normalize(vec3(-slope, 1.0));

  // Bare rock on slopes too steep to hold soil, sand or snow.
  float bare = material == 1 ? 0.0 : smoothstep(BARE_FROM, BARE_FULL, smoothNormal.z);
  if (material == 5 || material == 7) bare *= 0.3;
  vec3 rock = mix(vec3(dot(base, LUMA)), base, 0.3) * 0.78 + vec3(0.04, 0.035, 0.03);
  base = mix(base, rock, bare);
  int grainOf = bare > 0.5 ? 1 : material;

  // Bedding in rock and badlands: faint bands that follow the contours.
  if (material == 1 || material == 6) {
    float bands = sin(vWorldPos.z * (material == 6 ? 2.6 : 1.4) + markNoise(p / 9.0) * 2.5);
    base *= 1.0 + bands * (material == 6 ? 0.09 : 0.04);
  }

  float rise = clamp(vWorldPos.z / max(uLevels * uHeightPerLevel, 1e-3), 0.0, 1.0);
  base *= 1.0 + (rise - 0.5) * ELEVATION_SPREAD;
  float drift = markNoise(p / DRIFT_SPAN) * 0.7 + markNoise(p / (DRIFT_SPAN * 0.3) + 9.1) * 0.3 - 0.5;
  base *= 1.0 + drift * DRIFT;

  // Detail fades out once a pixel covers more ground than the grain is wide.
  float fine = 1.0 - smoothstep(0.5, 2.2, px);
  vec3 normal = detailNormal(grainOf, p, smoothNormal, fine);
  vec3 light = faceLight(normal);
  // More of the sun's say in the shading than the shared rig gives: real
  // ground reads by its light and shadow sides, and flat ground keeps its
  // brightness while slopes turn toward or away from the sun.
  light *= 1.0 + (dot(normal, SUN_DIR) - SUN_DIR.z) * SLOPE_CONTRAST;
  // Hollows hold shade, crests catch light.
  light *= 1.0 - clamp(vCurve * uStep * HOLLOW_SHADE, -0.18, 0.3);
  vec3 color = base * light;

  // A biome's surface marks: the glowing ones (lava cracks, crystal veins)
  // as drawn; the rest only as a soft, slow tint of their colour, since on
  // real-looking ground a stamped pattern reads as dead pixels.
  vec4 surfaceA = texelFetch(uPalette, ivec2(code, 1), 0);
  vec4 surfaceB = texelFetch(uPalette, ivec2(code, 2), 0);
  float glow = step(0.5, surfaceB.a);
  float mark = glow > 0.5
    ? surfaceMark(int(floor(surfaceA.a * 255.0 + 0.5)), p, surfaceB.r * 255.0, surfaceB.b, uStep) * surfaceB.g
    : 0.0;
  float tint = smoothstep(0.35, 0.85, markNoise(p / max(surfaceB.r * 255.0 * 3.0, 6.0)))
    * surfaceB.g * (1.0 - bare) * MARK_STRENGTH;
  color = mix(color, surfaceA.rgb * light, tint);

  fragColor = vec4(mix(grade(color, 0.0), tealWash(surfaceA.rgb, 0.0), mark * glow), 1.0);
}
`;

/* The sea: one flat quad at the ocean's own surface height, reaching far
   past the map on every side.

   This is the whole of the edge treatment, and its point is that it has no
   edge. The map's border is open sea, the quad is the same sea at the same
   height in the same colour with the same glints, and the map's own surface
   paints over it out to the boundary and stops -- no fade, no overlay, so
   there is no line for the two to disagree along. */
export const SEA_VERTEX = /* glsl */`
precision highp float;

uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uSeaLevel;

in vec3 position;

out vec2 vGround;

void main() {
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
  float px = max(length(fwidth(vGround)), 1e-4);
  vec3 light = waterLight();
  vec3 color = uSeaColor * light;
  color = mix(color, FOAM_COLOR, openRipple(vGround, px) * RIPPLE_FOAM);
  float mark = 0.0;
  float glow = 0.0;
  vec3 accent = vec3(0.0);
  if (uOceanCode >= 0) {
    vec4 a = texelFetch(uPalette, ivec2(uOceanCode, 1), 0);
    vec4 b = texelFetch(uPalette, ivec2(uOceanCode, 2), 0);
    mark = surfaceMark(int(floor(a.a * 255.0 + 0.5)), vGround, b.r * 255.0, b.b, uStep) * b.g;
    glow = step(0.5, b.a);
    accent = a.rgb;
    color = mix(color, accent * light, mark * (1.0 - glow));
  }
  fragColor = vec4(mix(grade(color, 1.0), tealWash(accent, 1.0), mark * glow), 1.0);
}
`;
