/* What the local map's floors and walls are made of, drawn the way the city
   on the world map is (city.scene.js): each surface a material's colour
   broken into its blocks -- planks, flagstones, paving, rock, wall courses --
   every block a shade off its neighbours, lit by the world's sun
   (terrain.glsl.js faceLight) and graded like the world (grade: the hour's
   light, the terminal filter). In place of one flat colour per room.

   A room's look (lookOf) comes from what the plan, the place and the room
   say:
   - what it is made of: a cave is rock; open ground is paving on a street,
     square or market, else trodden earth; a corridor or a stair is
     flagstones; a room is planks, or flagstones where the place is built of
     stone (PLACES) or the room is civic or sacred; rubble in a collapsed
     one, earth in an overgrown one. Its walls are plaster, timber in an
     outpost, dressed stone in a place of stone or a civic, sacred or
     fortified room, rock in a cave;
   - how kept it is: each kind of place is lit some way (`shade`), worn
     some way (`wear`: grime, chipped and missing blocks, damp up the foot
     of its walls, wider dark joints) and grown over some way (`moss`) --
     a dungeon dark and decrepit, a temple clean -- and a room's own tags
     push that further (WORN_TAGS, DARK_TAGS, LIT_TAGS, overgrown).

   What the player knows still shows (floorplan.scene.js): the bright line
   along a wall's top and on the floor under it is the room's state colour,
   and a room only seen is drawn dim. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { GRADING, LIGHTING, tealFilter } from "../terrain/terrain.glsl.js";

// Surfaces: a colour and how it is broken up (the fragment shader's
// patterns, by index).
export const SURFACES = {
  planks: { color: "#8a6948", pattern: 1 },
  flags: { color: "#928c80", pattern: 2 },
  paving: { color: "#a39883", pattern: 3 },
  earth: { color: "#7d6c50", pattern: 0 },
  rubble: { color: "#767066", pattern: 4 },
  rock: { color: "#6c645a", pattern: 4 },
  plaster: { color: "#c9bfa9", pattern: 5 },
  timber: { color: "#7a5c3e", pattern: 7 },
  stone: { color: "#968e80", pattern: 6 },
  rockWall: { color: "#61594f", pattern: 4 },
};

// Each kind of place (its archetype, schemas/world_schema.yaml SiteArchetype):
// how bright it is drawn (shade), how worn (wear, 0-1), how grown over
// (moss, 0-1), and whether it is built of stone and with what walls.
// Anything not listed is kept like a settlement.
// Nothing is new: even a kept house shows wear (user, 2026-12-02: "still
// too clean").
const PLACES = {
  dungeon: { shade: 0.55, wear: 1.0, moss: 0.35, stone: true },
  ruin: { shade: 0.66, wear: 1.0, moss: 0.7, stone: true },
  passage: { shade: 0.6, wear: 0.9, moss: 0.4, stone: true },
  natural_feature: { shade: 0.68, wear: 0.8, moss: 0.55, stone: true },
  resource_site: { shade: 0.7, wear: 0.85, moss: 0.2 },
  stronghold: { shade: 0.74, wear: 0.75, moss: 0.15, stone: true },
  outpost: { shade: 0.76, wear: 0.75, moss: 0.15, wall: "timber" },
  worksite: { shade: 0.76, wear: 0.8, moss: 0.1, wall: "timber" },
  landmark: { shade: 0.78, wear: 0.65, moss: 0.25, stone: true },
  sanctuary: { shade: 0.84, wear: 0.4, moss: 0.05, stone: true },
  settlement: { shade: 0.8, wear: 0.55, moss: 0.05 },
  market: { shade: 0.8, wear: 0.6, moss: 0.05 },
  residence: { shade: 0.82, wear: 0.45, moss: 0 },
};

// Room tags that change what a room is made of, how worn it is and how lit.
const STONE_TAGS = new Set(["civic", "sacred", "fortified", "guarded", "monument", "defensible"]);
const WORN_TAGS = new Set(["worn", "weathered", "dusty", "looted", "collapsed", "cramped", "drafty", "cold", "rugged"]);
const DARK_TAGS = new Set(["dark", "dim", "shadowy", "haunted", "smoky"]);
const LIT_TAGS = new Set(["candlelit", "well-lit", "tended"]);

// How bright each room is drawn by what the player knows of it: one only
// seen is dim, so the rooms they have been in stand out.
export const KNOWN_LIGHT = { current: 1, reachable: 0.92, visited: 1, seen: 0.55 };

// The light indoors and in a cave: not the hour's (lamps and torches), a
// cave darker.
const INDOOR = new THREE.Vector3(1, 1, 1);
const CAVE = new THREE.Vector3(0.78, 0.78, 0.8);

// How far the sun's shading is softened toward even light (uSoft): open
// ground not at all, a room by half, a cave a little.
const SOFT = { day: 0, indoor: 0.5, cave: 0.3 };

// The hour's light (local/daylight.js daylightTint), for open ground: set by
// main.js through local.scene.js setDaylight, as the city's is.
const daylight = { value: new THREE.Vector3(1, 1, 1) };
export function setDaylight([r, g, b]) {
  daylight.value.set(r, g, b);
}

/* What a space is drawn as: {floor, wall, light, shade, wear, moss}.
   `cave` is whether the plan draws it as rock; `room` the state's Room (its
   tags), if known; `archetype` the place's (game/state.py local_view). */
export function lookOf(space, room, cave, archetype) {
  const tags = new Set(room?.tags || []);
  const place = PLACES[archetype] || PLACES.settlement;
  const has = (set) => [...tags].some((t) => set.has(t));
  const kept = {
    shade: place.shade * (has(DARK_TAGS) ? 0.8 : 1) * (has(LIT_TAGS) ? 1.1 : 1),
    wear: Math.min(1, place.wear + (has(WORN_TAGS) ? 0.25 : 0)),
    moss: Math.min(1, place.moss + (tags.has("overgrown") ? 0.5 : 0)),
  };
  if (cave) return { floor: "rock", wall: "rockWall", light: "cave", ...kept };
  // Open ground; an outdoor place's area that is a building (its `roof`)
  // is floored and walled as indoors.
  if (space.outdoor && !space.roof) {
    const paved = tags.has("street") || tags.has("civic") || tags.has("market-adjacent") || tags.has("crowded");
    return { floor: paved ? "paving" : "earth", wall: "stone", light: "day", ...kept };
  }
  const stone = place.stone || has(STONE_TAGS);
  const wall = stone ? "stone" : place.wall || "plaster";
  const look = (floor) => ({ floor, wall, light: "indoor", ...kept });
  if (space.kind === "corridor" || space.kind === "stair") return look("flags");
  if (tags.has("collapsed")) return look("rubble");
  if (tags.has("overgrown")) return look("earth");
  return look(stone ? "flags" : "planks");
}

/* The cutaway's back edge (floorplan.scene.js cutawayMaterial): for a
   camera toward each of CUT_DIRECTIONS ground directions round the compass,
   where the player's room ends at the back along every sightline across it
   (CUT_LINES of them, side to side); read between the nearest two
   directions. cutSide(p, toCamera): how far ground point `p` (off the
   room's middle) stands toward the camera of the room's back edge on its
   own sightline. Against one furthest point for the whole room, a map
   turned corner-on cut both back walls away but for a stub at the corner
   (user, 2026-12-04). GLSL for a vertex shader. */
export const CUT_DIRECTIONS = 16;
export const CUT_LINES = 48;
export const CUT_REACH_GLSL = /* glsl */`
uniform sampler2D uCutBack;
float cutBackAt(int k, vec2 p) {
  float turn = float(k) / ${CUT_DIRECTIONS}.0 * 6.2831853;
  vec2 u = vec2(cos(turn), sin(turn));
  float lo = texelFetch(uCutBack, ivec2(0, k), 0).r;
  float hi = texelFetch(uCutBack, ivec2(1, k), 0).r;
  float t = clamp((dot(p, vec2(-u.y, u.x)) - lo) / max(hi - lo, 1e-5), 0.0, 1.0) * ${CUT_LINES - 1}.0;
  int a = int(floor(t));
  int b = min(a + 1, ${CUT_LINES - 1});
  float back = mix(texelFetch(uCutBack, ivec2(2 + a, k), 0).r, texelFetch(uCutBack, ivec2(2 + b, k), 0).r, fract(t));
  return dot(p, u) - back;
}
float cutSide(vec2 p, vec2 toCamera) {
  float size = length(toCamera);
  if (size < 1e-5) return 0.0;
  float turn = atan(toCamera.y, toCamera.x);
  float at = (turn < 0.0 ? turn + 6.2831853 : turn) / 6.2831853 * ${CUT_DIRECTIONS}.0;
  int i = int(floor(at)) % ${CUT_DIRECTIONS};
  int j = (i + 1) % ${CUT_DIRECTIONS};
  return mix(cutBackAt(i, p), cutBackAt(j, p), fract(at)) * size;
}
`;

/* uCutBack for a room's outline `loops` (world units) about its middle
   `focus`: a row per direction (cutSide), its first two texels the
   sightlines' span across the room, then each sightline's back edge --
   the furthest of where it crosses the outline, as a distance toward the
   camera off the middle. */
export function cutBacks(loops, focus) {
  const width = CUT_LINES + 2;
  const data = new Float32Array(width * CUT_DIRECTIONS);
  const points = loops.flat().map(([x, y]) => [x - focus.x, y - focus.y]);
  for (let k = 0; k < CUT_DIRECTIONS && points.length; k += 1) {
    const turn = (k / CUT_DIRECTIONS) * Math.PI * 2;
    const ux = Math.cos(turn), uy = Math.sin(turn);
    const across = ([x, y]) => -uy * x + ux * y;
    const toward = ([x, y]) => ux * x + uy * y;
    const spans = points.map(across);
    const lo = Math.min(...spans), hi = Math.max(...spans);
    const row = data.subarray(k * width, (k + 1) * width);
    row[0] = lo; row[1] = hi;
    const backs = Array.from({ length: CUT_LINES }, (_, m) => {
      // A hair inside the span, so the end lines still cross the outline.
      const s = lo + (hi - lo) * (0.001 + (0.998 * m) / (CUT_LINES - 1));
      let back = Infinity;
      for (const loop of loops) {
        loop.forEach((a, n) => {
          const b = loop[(n + 1) % loop.length];
          const pa = [a[0] - focus.x, a[1] - focus.y], pb = [b[0] - focus.x, b[1] - focus.y];
          const sa = across(pa), sb = across(pb);
          if ((s < sa && s < sb) || (s > sa && s > sb) || sa === sb) return;
          const f = (s - sa) / (sb - sa);
          back = Math.min(back, toward([pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f]));
        });
      }
      return back;
    });
    // A line that crossed nothing (an outline thinner than a line apart)
    // takes the room's furthest back point.
    const furthest = Math.min(...points.map(toward));
    backs.forEach((back, m) => { row[2 + m] = Number.isFinite(back) ? back : furthest; });
  }
  return data;
}

/* A DataTexture holding cutBacks' rows, to set as uCutBack. */
export function cutBackTexture(data = new Float32Array((CUT_LINES + 2) * CUT_DIRECTIONS)) {
  const texture = new THREE.DataTexture(data, CUT_LINES + 2, CUT_DIRECTIONS, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

// For a surface never cut (radius 0): read, never used.
const EMPTY_CUT = cutBackTexture();

function rgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

const VERTEX = /* glsl */`
precision highp float;
uniform mat4 projectionMatrix;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform vec3 uCutFocus;
${CUT_REACH_GLSL}
in vec3 position;
in vec3 normal;
out vec3 vWorld;
out vec3 vNormal;
out vec2 vCutScreen;
out float vCutSide;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  // Boxes scaled along their own axes and extruded floors: the model
  // matrix keeps a face's normal pointing the same way.
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 view = viewMatrix * world;
  vCutScreen = view.xy - (viewMatrix * vec4(uCutFocus, 1.0)).xy;
  // From the room's far side (floorplan.scene.js cutawayMaterial).
  vec2 toCamera = vec2(viewMatrix[0][2], viewMatrix[1][2]);
  vCutSide = cutSide(world.xy - uCutFocus.xy, toCamera);
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT = /* glsl */`
precision highp float;
uniform vec3 uColor;
uniform int uPattern;
uniform float uKnown;
uniform float uCell;
uniform float uSoft;
uniform float uWear;
uniform float uMoss;
uniform float uCut;
uniform float uPlain;
uniform float uCutRadius;
uniform float uCutEdge;
in vec3 vWorld;
in vec3 vNormal;
in vec2 vCutScreen;
in float vCutSide;
out vec4 fragColor;
${LIGHTING}
${GRADING}
const vec3 MOSS = vec3(0.30, 0.36, 0.18);
float blockHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
/* Smooth noise in 0-1: hashes at whole points, blended between. */
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = blockHash(i), b = blockHash(i + vec2(1.0, 0.0));
  float c = blockHash(i + vec2(0.0, 1.0)), d = blockHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  if (uCut > 0.5 && vCutSide > uCutEdge && length(vCutScreen) < uCutRadius) discard;
  vec3 n = normalize(vNormal);
  // Inside a building: the material's flat colour, no blocks, wear or moss
  // (user, 2026-12-04).
  if (uPlain > 0.5) {
    fragColor = vec4(grade(uColor * mix(faceLight(n), vec3(1.0), uSoft)) * uKnown, 1.0);
    return;
  }
  bool wall = abs(n.z) <= 0.5;
  // Where on the surface, in cells: across the floor, or along a wall and up it.
  vec2 uv;
  if (!wall) uv = vWorld.xy / uCell;
  else {
    vec2 along = normalize(vec2(-n.y, n.x));
    uv = vec2(dot(vWorld.xy, along), vWorld.z) / uCell;
  }
  // Each pattern: a block's size in cells, how far a block's shade strays,
  // and how wide the darker joint between blocks is (cells).
  vec2 size = vec2(0.25);
  float stray = 0.07;
  float joint = 0.0;
  if (uPattern == 1) { size = vec2(1.6, 0.32); stray = 0.10; joint = 0.025; }       // planks
  else if (uPattern == 2) { size = vec2(0.8, 0.8); stray = 0.08; joint = 0.04; }    // flagstones
  else if (uPattern == 3) { size = vec2(0.5, 0.5); stray = 0.09; joint = 0.035; }   // paving
  else if (uPattern == 4) { size = vec2(0.4, 0.4); stray = 0.14; joint = 0.0; }     // rock, rubble
  else if (uPattern == 5) { size = vec2(0.9, 0.45); stray = 0.035; joint = 0.0; }   // plaster
  else if (uPattern == 6) { size = vec2(0.7, 0.32); stray = 0.08; joint = 0.03; }   // dressed stone
  else if (uPattern == 7) { size = vec2(0.3, 1.6); stray = 0.10; joint = 0.025; }   // timber, upright
  vec2 g = uv / size;
  // Every other row set over by half a block, as laid courses are.
  g.x += mod(floor(g.y), 2.0) * 0.5;
  vec2 id = floor(g);
  vec2 f = fract(g);
  float shade = 1.0 + (blockHash(id) * 2.0 - 1.0) * stray * (1.0 + uWear);
  // Wear: joints open up and darken; some blocks chipped, cracked or gone
  // dark; grime in broad patches; a grain of dirt over everything; damp
  // rising up the foot of a wall.
  float jointWidth = joint * (1.0 + 0.8 * uWear);
  if (joint > 0.0) {
    vec2 edge = min(f, 1.0 - f) * size;
    if (min(edge.x, edge.y) < jointWidth) shade *= 0.8 - 0.2 * uWear;
  }
  float broken = blockHash(id + vec2(17.0, 5.0));
  if (broken < uWear * 0.2) shade *= 0.5 + 0.25 * blockHash(id + vec2(3.0, 9.0));
  float grime = valueNoise(uv * 1.3) * 0.6 + valueNoise(uv * 3.7) * 0.4;
  shade *= 1.0 - uWear * 0.5 * smoothstep(0.3, 0.85, grime);
  // The grain of the stuff itself: wood's along the plank, stone's a
  // speckle; then dirt in the grain.
  if (uPattern == 1 || uPattern == 7) {
    vec2 run = uPattern == 1 ? vec2(uv.x * 1.5, uv.y * 30.0) : vec2(uv.x * 30.0, uv.y * 1.5);
    shade *= 0.88 + 0.2 * valueNoise(run + id * 3.1);
  } else {
    shade *= 0.9 + 0.18 * valueNoise(uv * 9.0 + id);
  }
  shade *= 1.0 - uWear * 0.22 * blockHash(floor(uv * 16.0));
  // Stains: a few dark blotches across blocks.
  shade *= 1.0 - uWear * 0.35 * smoothstep(0.72, 0.9, valueNoise(uv * 0.8 + 31.0));
  if (wall) shade *= 1.0 - uWear * 0.4 * (1.0 - smoothstep(0.0, 0.6, vWorld.z / uCell));
  vec3 base = uColor;
  // Moss: in patches, thickest low on a wall and in a floor's joints.
  float growth = valueNoise(uv * 1.1 + 7.0);
  float where = wall ? 1.0 - smoothstep(0.0, 0.7, vWorld.z / uCell) : 0.7;
  base = mix(base, MOSS, uMoss * where * smoothstep(0.45, 0.8, growth));
  // Indoors the light comes from every side (lamps, windows, the walls
  // themselves): the sun's shading softened, so no wall goes black.
  vec3 color = base * shade * mix(faceLight(n), vec3(1.0), uSoft);
  fragColor = vec4(grade(color) * uKnown, 1.0);
}
`;

/* A surface's material, for a room drawn as `look` (lookOf). `cut`: the
   cutaway's uniforms (floorplan.scene.js) when walls in front of the
   player's room are to be cut, else null. `known`: how bright (KNOWN_LIGHT).
   `shade`: a multiplier on the colour, for the sides of a floor's slab.
   `plain`: one flat colour, no pattern; by default every surface is, open
   ground too: textures off for now (user, 2026-12-07). Pass plain: false to
   draw a surface's blocks, wear and moss. */
export function surfaceMaterial(name, look, { cell, known = 1, shade = 1, cut = null, plain } = {}) {
  const surface = SURFACES[name] || SURFACES.planks;
  const color = rgb(surface.color).map((v) => v * shade * (look.shade ?? 1));
  const light = look.light || "indoor";
  const lit = light === "day" ? daylight : { value: light === "cave" ? CAVE : INDOOR };
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    uniforms: {
      uColor: { value: new THREE.Vector3(...color) },
      uPattern: { value: surface.pattern },
      uKnown: { value: known },
      uCell: { value: cell },
      uSoft: { value: SOFT[light] ?? 0 },
      uWear: { value: look.wear ?? 0 },
      uMoss: { value: look.moss ?? 0 },
      uCut: { value: cut ? 1 : 0 },
      uPlain: { value: (plain ?? true) ? 1 : 0 },
      uDaylight: lit,
      uTealFilter: tealFilter,
      uCutFocus: cut?.uCutFocus ?? { value: new THREE.Vector3() },
      uCutBack: cut?.uCutBack ?? { value: EMPTY_CUT },
      uCutRadius: cut?.uCutRadius ?? { value: 0 },
      uCutEdge: cut?.uCutEdge ?? { value: 0 },
    },
    side: THREE.DoubleSide,
  });
}
