/* Player and point-of-interest markers, and the surface lookup both need.

   Markers live in their own scene drawn after the terrain, so they are never
   caught by the depth clear that separates the base and detail terrain
   layers. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { requestDraw } from "../core/frame.js";
import { heightPerLevel } from "../core/vertical-scale.js";
import { GRADING, LIGHTING, tealFilter } from "../terrain/terrain.glsl.js";
import { OUTLINE_COLOR, addFigure, figureBuffers, figureVoxels } from "../people.js";
import { DEFAULT_FACING, createTrail, fightBearings, followSpot, hoverAt, stepPerson } from "./follow.js";
import {
  CORNICE_OUT, CORNICE_TALL, GROUND_BLEND, MODEL_UNIT_PER_CELL, STOREY_UNITS, buildingIndex, flatTopped,
  PANE_RGB, fromPlan, partsOf, planFaces, plasterOf, rgbOfHex, roofSteps, toward, wallUnitsAt, withWindows,
} from "../city-look.js";

// How close, in world units, the player must be to a POI to be able to enter
// (a square this far from its middle on each axis),
// until the server says: the projection's location carries its own radius
// (`entry_radius`, game/area.py's POI_ENTRY_RADIUS), and that is the one used.
// A radius of the viewer's own (22) offered "enter" where the server refused.
const DEFAULT_ENTRY_RADIUS = 6;

// One colour for every POI, archetype regardless: #7dffb8, the interface green
// (--ink-hi, static/css/chat.css).
export const POI_COLOR = [125, 255, 184];

// The player orb and the edge arrow that points back to it: #5fff8f, phosphor green.
export const PLAYER_COLOR = [95, 255, 143];

export const SITE_COLORS = {
  settlement: POI_COLOR, outpost: POI_COLOR, stronghold: POI_COLOR,
  sanctuary: POI_COLOR, residence: POI_COLOR, worksite: POI_COLOR,
  market: POI_COLOR, ruin: POI_COLOR, dungeon: POI_COLOR,
  landmark: POI_COLOR, resource_site: POI_COLOR, natural_feature: POI_COLOR,
  passage: POI_COLOR,
};

/* The height of the drawn surface at a world position, from the loaded
   window: the height grid the terrain mesh is raised from, not raw
   elevation, so a marker stands exactly on the ground it is drawn on. */
export function surfaceHeight(state, worldX, worldY) {
  return windowHeight(state.window, worldX, worldY);
}

/* The same for one copy of the window: the full one, or a coarser copy the
   map draws zoomed out (terrain/lod.js).

   The surface has a vertex on every cell's centre and splits each square
   between four centres along the same diagonal terrain/mesh.js does, so
   this is the drawn triangle's own height, not an average near it. Over the
   sea it is the sea's surface. */
export function windowHeight(win, worldX, worldY) {
  if (!win) return null;
  const fx = (worldX - win.originX) / win.step - 0.5;
  const fy = (worldY - win.originY) / win.step - 0.5;
  if (!(fx >= -0.5 && fy >= -0.5 && fx <= win.width - 0.5 && fy <= win.height - 0.5)) return null;
  const perLevel = heightPerLevel(win);
  // Each vertex is held at the sea's surface where the ground is under it
  // (terrain.glsl.js), and the triangle runs straight between vertices.
  const sea = 0.02;
  const at = (x, y) => (x < 0 || y < 0 || x >= win.width || y >= win.height
    ? sea : Math.max(sea, win.level[y * win.width + x]));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0 + 1, y0 + 1);
  const d = at(x0, y0 + 1);
  const level = tx >= ty ? a + (b - a) * tx + (c - b) * ty : a + (d - a) * ty + (c - d) * tx;
  return level * perLevel;
}

/* The world position of the middle of the drawn block a world position falls
   in: a block spans `step` world units from origin + cell * step
   (terrain.glsl.js), so a spot's own x + 0.5 sits off its centre whenever the
   step is above 1. Null off the loaded window. */
export function blockCenter(state, worldX, worldY) {
  const win = state.window;
  if (!win) return null;
  const x = Math.floor((worldX - win.originX) / win.step);
  const y = Math.floor((worldY - win.originY) / win.step);
  if (x < 0 || y < 0 || x >= win.width || y >= win.height) return null;
  return [win.originX + (x + 0.5) * win.step, win.originY + (y + 0.5) * win.step];
}

/* The palette name of the voxel column at a world position -- the biome
   code the loaded window holds for that cell, looked up in the map's
   palette. Null off the loaded window. */
export function groundName(state, worldX, worldY) {
  const win = state.window;
  const names = state.map?.palette_names;
  if (!win || !names) return null;
  const x = Math.floor((worldX - win.originX) / win.step);
  const y = Math.floor((worldY - win.originY) / win.step);
  if (x < 0 || y < 0 || x >= win.width || y >= win.height) return null;
  const name = names[win.biome[y * win.width + x]] ?? null;
  // A world's own liquid renames its ocean, lakes and rivers.
  return state.map?.ground_labels?.[name] ?? name;
}

/* The name of the planned region a world position falls in -- the region
   code the loaded window holds for that cell, looked up in the map's
   region names. Null off the window, in the sea (code 0 is "no region"),
   or on a map made before worlds had regions. */
export function regionName(state, worldX, worldY) {
  const win = state.window;
  const names = state.map?.region_names;
  if (!win || !names?.length) return null;
  const x = Math.floor((worldX - win.originX) / win.step);
  const y = Math.floor((worldY - win.originY) / win.step);
  if (x < 0 || y < 0 || x >= win.width || y >= win.height) return null;
  return names[win.region[y * win.width + x]] || null;
}

function color(rgb, darken = 1) {
  return new THREE.Color(rgb[0] / 255 * darken, rgb[1] / 255 * darken, rgb[2] / 255 * darken);
}

// Target on-screen size (world units * pixelsPerWorldUnit) for a marker's
// base unit, i.e. a constant apparent size at any zoom.
const MARKER_PIXEL_SPAN = 8;

// Above this world-unit span the box stops growing to hold its apparent
// size and instead shrinks on screen along with the terrain -- without this
// cap, "constant apparent size" means the box keeps its close-up pixel size
// even when zoomed out to see the whole map, where it dwarfs the continent
// it sits on.
//
// The cap is set against the 22-unit trigger radius: at this span the box is
// about a sixth of that radius, big enough to spot at a glance and small
// enough that it still reads as a pin standing on the ground.
const MARKER_MAX_WORLD_SPAN = 3.5;

// The world-unit span a POI never drops below, i.e. its real size on the
// ground. Zoomed in, the screen-constant size above works out well under one
// cell, which is why POIs read as pins rather than places; this is the floor
// that makes them buildings instead.
//
// 3 units, because voxel_gen.py authors every model in a 3x3 footprint and
// this makes one model voxel one world cell. The terrain under it is
// flattened to a 5-unit pad (terrain/pads.js), so a model this wide stands
// flush on cleared ground with a cell to spare on each side -- without the
// pad it would straddle a level step and sink into it. Anything bigger has
// to widen PAD_WORLD_SPAN with it.
//
// Past the floor the old behaviour is unchanged: zoomed far out the span
// still grows to MARKER_MAX_WORLD_SPAN so a POI stays visible, overhanging
// its pad by a sixth at a zoom where one cell is a pixel or two.
// Drawn at 4x that (12): one model voxel is four world cells. Visual only --
// the pad under it is widened to match in main.js (POI_PAD_SPAN).
export const POI_WORLD_SPAN = 12;

// The fill is darkened so it reads against light ground colors instead of
// washing out; the outline is a separate, slightly larger back-face box
// (rather than a line-based edge outline, whose 1px width WebGL mostly
// ignores) so it renders as a solid, uniform-width border from any angle.
//
// The outline box is the fill box's dimensions plus a constant MARGIN on
// every side, not the fill scaled up by a factor -- the fill box is 1x1x1.5
// (taller than it is wide), so a uniform scale factor adds three times as
// much margin to the top/bottom as to the sides, and this camera's true
// -isometric projection (see camera.js) maps world-unit offsets to screen
// length equally regardless of axis, so that mismatch shows up directly as
// a border three times as thick on top as on the sides.
// The blank pillar a POI shows when it has no voxel model: 1x1 and this
// tall, standing on the ground. Meshes are placed with their origin 1.5 units
// up (the unit space voxel models are authored in), so the box is shifted
// down to put its base at the ground.
const PILLAR_HEIGHT = 1.5;
function pillarGeometry(margin) {
  const geometry = new THREE.BoxGeometry(1 + margin * 2, 1 + margin * 2, PILLAR_HEIGHT + margin * 2);
  geometry.translate(0, 0, PILLAR_HEIGHT / 2 - 1.5);
  return geometry;
}
// The stand-in a place shows while it has no model (mid-build, or its model
// still on the way): a house's edges in thin lines, the model's footprint
// wide, in the pillar's unit space (origin 1.5 units up). Lines rather than
// a solid, so it reads as "not drawn yet" and never as a grey slab over the
// map (the blank pillar it replaces, user 2026-12-06).
const STAND_IN_WALL = 0.55;
const STAND_IN_RIDGE = 0.95;
const standInGeometry = (() => {
  const g = -1.5;
  const w = g + STAND_IN_WALL;
  const r = g + STAND_IN_RIDGE;
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const points = [];
  const line = (a, b) => points.push(...a, ...b);
  corners.forEach(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % 4];
    line([x, y, g], [nx, ny, g]);
    line([x, y, w], [nx, ny, w]);
    line([x, y, g], [x, y, w]);
    // Each eave corner up to the ridge end over its gable.
    line([x, y, w], [x, 0, r]);
  });
  line([-0.5, 0, r], [0.5, 0, r]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geometry.userData.shared = true;
  return geometry;
})();
const POI_FILL_DARKEN = 0.6;
const POI_OUTLINE_MARGIN = 0.1;
const POI_OUTLINE_COLOR = 0x1a1206;
// How far a POI's outline shell is pushed back in depth, in world units: 40
// steps of the depth buffer over the map camera's old fixed depth of
// 200,000. Its depth is now fitted to the view (core/camera.js depthOf), and
// a step is however many world units that makes, so the push is set per draw
// (pushOutlineBack) to stay this far.
const OUTLINE_PUSH = (40 * 200000) / 2 ** 24;
const OUTLINE_PUSH_STEPS = 40;

/* Before an outline shell is drawn: its depth push, OUTLINE_PUSH in world
   units under the map's orthographic camera; in the first-person eye's
   perspective, where a step is no fixed distance, OUTLINE_PUSH_STEPS. */
function pushOutlineBack(renderer, scene, camera, geometry, material) {
  material.polygonOffsetUnits = camera.isOrthographicCamera
    ? (OUTLINE_PUSH * 2 ** 24) / (camera.far - camera.near) : OUTLINE_PUSH_STEPS;
}
// How long a POI's voxel model takes to fade in once it has loaded.
const MODEL_FADE_MS = 400;
// The most one drawn frame may advance a fade. The first frames after the
// terrain is built are slow (its upload to the GPU), and timed by the clock
// they would skip most of the fade.
const MAX_FADE_STEP_MS = 34;
const PLAYER_OUTLINE_COLOR = 0x000000;

// The player figure is capped for the same reason the POI boxes are, at the
// size that matches their capped span, so the two stop growing together and
// the player does not swell into the largest thing on a zoomed-out map.
const PLAYER_MAX_WORLD_RADIUS = MARKER_MAX_WORLD_SPAN / 1.6;

// The figure's scale per unit of that radius: the model is 2 units
// tall in the pillar's unit space, so this stands it two radii high: a
// third under the 1.43 it was (user, 2026-12-07, "make the player smaller").
// The people on the map, companions with them, are the same size.
const PLAYER_FIGURE_SCALE = 1.0;

/* The player: the same figure everybody is drawn as (people.js), in their
   own outfit (Player.outfit, or the one their uid gives), as a voxel model
   so it is lit and outlined like the POIs. The face is on the -y side;
   updateScales turns it to the walk direction. */
function playerVoxels(outfit, uid) {
  const hex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(1, v) * 255).toString(16).padStart(2, "0")).join("")}`;
  return figureVoxels(outfit, { uid }).map(({ x, y, z, rgb }) => ({ x, y, z, material: hex(rgb) }));
}

// The people in sight (setPeople): each figure built in the player's unit
// space -- a standing figure 1 wide and 2 tall, feet POLE_HALF_HEIGHT below
// its origin -- so updateScales sizes them as it sizes the player.
const PERSON_VOXEL = 1 / 8;

/* Voxel POI models. A model is a list of {x, y, z, material} cells, z up. It is
   baked into one geometry in the pillar's own unit space -- footprint 1 wide,
   the pillar's 3 tall, centred on the origin -- so the per-frame `span` scale
   that sizes the pillar sizes the model identically, and the model never
   outgrows the indicator it replaces. */
const MODEL_MATERIAL_COLORS = {
  stone: [125, 125, 125], wood: [156, 127, 78], leaf: [59, 110, 42], grass: [93, 140, 58],
  water: [59, 95, 168], metal: [198, 198, 198], glass: [169, 207, 224], thatch: [184, 160, 90],
  cloth: [158, 43, 39], bone: [217, 211, 184],
  slate: [75, 79, 87], tinted_glass: [74, 106, 122], neon_signage: [176, 74, 156],
  concrete: [110, 110, 110], corrugated_metal: [138, 143, 147], solar_paneling: [43, 58, 92],
  dark_stone: [69, 69, 69], timber: [107, 82, 51], earth: [134, 96, 67], sod: [93, 122, 58],
  oxblood_cloth: [89, 27, 43],
};
/* A model is lit and graded exactly as the terrain is -- the same sun, the
   same hour (uDaylight) -- so it sits in the world at dusk as in daylight.
   It was a MeshBasicMaterial with fixed per-side shades, which no light
   reached: at night the ground went dark round a model still drawn at noon. */
export const MODEL_VERTEX = /* glsl */`
precision highp float;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
in vec3 position;
in vec3 normal;
in vec3 color;
out vec3 vColor;
${LIGHTING}
// How far a wall's light is drawn toward the light on open ground: a wall
// facing away from the sun got only the sky's (a fifth of the ground's) and
// stood near black against the lit ground round it. Still darker on its
// shaded sides, by compass.
const float WALL_LIFT = 0.45;
void main() {
  vColor = color * mix(faceLight(normal), faceLight(vec3(0.0, 0.0, 1.0)), WALL_LIFT * (1.0 - abs(normal.z)));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
// How far a hovered place's model is pushed toward white (0..1).
const HIGHLIGHT_LIFT = "0.6";
export const MODEL_FRAGMENT = /* glsl */`
precision highp float;
uniform float uOpacity;
// 1 while the place's HUD tag is hovered (setHighlight), else 0.
uniform float uHighlight;
in vec3 vColor;
out vec4 fragColor;
${GRADING}
void main() {
  fragColor = vec4(mix(grade(vColor), vec3(1.0), uHighlight * ${HIGHLIGHT_LIFT}), uOpacity);
}
`;
// The model shaders with windows on a walked city's walls.
/* A model's shaders with a city building cut away round its own floor plan
   (backdrop, main.js drawWorldBehind), above uHideAbove: everything over
   uHideBox (world [x0, y0, x1, y1]), the building itself; and everything
   between the camera and it within uFrontRadius on screen (view units,
   round uFrontFocus) -- nearer the camera, along the ground, than
   uFrontReach in front of the focus -- which would otherwise stand where the
   plan's own near walls are cut away (user, 2026-12-02). Off unless set. */
const hideBox = {
  uHideBox: { value: new THREE.Vector4(1, 1, 0, 0) }, uHideAbove: { value: 0 },
  uFrontFocus: { value: new THREE.Vector3() }, uFrontRadius: { value: 0 }, uFrontReach: { value: 0 },
};
function withHideBox([vertex, fragment]) {
  const v = vertex
    .replace("uniform mat4 modelViewMatrix;", `uniform mat4 modelViewMatrix;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform vec3 uFrontFocus;
uniform float uFrontReach;
out vec3 vHideAt;
out vec2 vFrontScreen;
out float vFrontSide;`)
    .replace("void main() {", `void main() {
  vec4 hideWorld = modelMatrix * vec4(position, 1.0);
  vHideAt = hideWorld.xyz;
  vec2 hideToCamera = vec2(viewMatrix[0][2], viewMatrix[1][2]);
  vFrontSide = dot(hideWorld.xy - uFrontFocus.xy, hideToCamera) - uFrontReach * length(hideToCamera);
  vFrontScreen = (viewMatrix * hideWorld).xy - (viewMatrix * vec4(uFrontFocus, 1.0)).xy;`);
  const f = fragment
    .replace("in vec3 vColor;", `in vec3 vColor;
uniform vec4 uHideBox;
uniform float uHideAbove;
uniform float uFrontRadius;
in vec3 vHideAt;
in vec2 vFrontScreen;
in float vFrontSide;`)
    .replace("void main() {", `void main() {
  if (vHideAt.z > uHideAbove && ((vHideAt.x > uHideBox.x && vHideAt.y > uHideBox.y
      && vHideAt.x < uHideBox.z && vHideAt.y < uHideBox.w)
      || (vFrontSide > 0.0 && length(vFrontScreen) < uFrontRadius))) discard;`);
  if (v === vertex || f === fragment) throw new Error("hide box: model shaders changed shape");
  return [v, f];
}
const [CITY_WINDOW_VERTEX, CITY_WINDOW_FRAGMENT] = withHideBox(withWindows(MODEL_VERTEX, MODEL_FRAGMENT));
const [HIDING_VERTEX, HIDING_FRAGMENT] = withHideBox([MODEL_VERTEX, MODEL_FRAGMENT]);
const MODEL_FACES = [
  { shade: "top", n: [0, 0, 1], quad: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
  { shade: "bottom", n: [0, 0, -1], quad: [[-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]] },
  { shade: "east", n: [1, 0, 0], quad: [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]] },
  { shade: "west", n: [-1, 0, 0], quad: [[-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]] },
  { shade: "north", n: [0, 1, 0], quad: [[1, 1, -1], [-1, 1, -1], [-1, 1, 1], [1, 1, 1]] },
  { shade: "south", n: [0, -1, 0], quad: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
];
const POLE_HALF_HEIGHT = 1.5;
// Each voxel's brightness is nudged by up to this fraction either way, keyed
// on its grid position so it never changes between loads: a run of voxels of
// one material reads as laid blocks instead of one flat slab.
export const MODEL_JITTER = 0.08;
// How much each solid voxel touching a face corner darkens it (0-3 of them),
// so the crease where a wall meets a roof or a step reads as a crease.
const MODEL_AO_STEP = 0.12;
// Faces looking into a model's inside (a room behind a doorway) are dimmed to
// this, and the ground showing through its open bottom is covered in this
// colour, so a doorway reads as a dark opening, not a view of lit walls and
// grass.
const MODEL_INTERIOR_SHADE = 0.2;
const MODEL_INTERIOR_FLOOR = [18, 15, 12];

/* A stable 0-1 value for a grid position. */
export function voxelHash(x, y, z) {
  let h = Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/* A smooth slope of ground under a model's bank (its `ground` voxels, the
   bushes and moss round its foot): high against the walls, down to the
   ground a cell past the bank, so the bank's blocks stand in a slope that
   runs into the earth instead of on a flat with their sides showing (user,
   2026-12-07: "it needs to have both the blocks and the smoothing").
   Heights are set at the corners between cells, each the mean of its four
   cells' heights (a wall cell as high as the bank gets, a cell past the
   bank nothing), scaled by SKIRT_SHARE so the blocks still show above it.
   Drawn as the fill is, with no outline. */
const SKIRT_SHARE = 0.9;
const SKIRT_SINK = 0.15;   // voxels below the foot at its outer edge, so it never floats

function addSkirt(voxels, occupied, minZ, toUnit, positions, colors, normals) {
  const cellKey = (x, y) => `${x},${y}`;
  const bank = new Map();   // cell -> { h, rgb }
  const foot = new Set();
  for (const v of voxels) {
    if (!v.ground) {
      if (v.z === minZ) foot.add(cellKey(v.x, v.y));
      continue;
    }
    const at = cellKey(v.x, v.y);
    const h = v.z - minZ + 1;
    const known = bank.get(at);
    if (known && known.h >= h) continue;
    const hex = /^#[0-9a-f]{6}$/i.test(v.material || "")
      ? [1, 3, 5].map((i) => parseInt(v.material.slice(i, i + 2), 16)) : [90, 90, 80];
    bank.set(at, { h, rgb: hex, x: v.x, y: v.y });
  }
  if (!bank.size) return;
  const tall = Math.max(...[...bank.values()].map((b) => b.h));
  // The bank and a ring of cells past it, never under the walls.
  const skirt = new Map();
  for (const { x, y, rgb } of bank.values()) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const at = cellKey(x + dx, y + dy);
        if (foot.has(at)) continue;
        const cell = skirt.get(at) || { x: x + dx, y: y + dy, sum: [0, 0, 0], n: 0 };
        cell.sum = cell.sum.map((c, i) => c + rgb[i]);
        cell.n += 1;
        skirt.set(at, cell);
      }
    }
  }
  const heightOf = (x, y) => {
    const at = cellKey(x, y);
    if (foot.has(at)) return tall;
    if (bank.has(at)) return bank.get(at).h;
    return skirt.has(at) ? 0 : null;
  };
  // Corner (i, j) is shared by cells (i-1..i, j-1..j); cell (x, y) spans
  // x-0.5..x+0.5 in voxel units.
  const cornerZ = (i, j) => {
    let sum = 0;
    for (const [x, y] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]]) {
      const h = heightOf(x, y);
      if (h === null) return minZ - SKIRT_SINK;
      sum += h;
    }
    const z = minZ + (sum / 4) * SKIRT_SHARE;
    return sum === 0 ? z - SKIRT_SINK : z;
  };
  for (const { x, y, sum, n } of skirt.values()) {
    const jitter = 1 + (voxelHash(x, y, minZ - 1) * 2 - 1) * MODEL_JITTER;
    const rgb = sum.map((c) => Math.min(1, (c / n / 255) * jitter));
    const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]]
      .map(([i, j]) => toUnit([i - 0.5, j - 0.5, cornerZ(i, j)]));
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      const [a, b, c] = tri.map((k) => corners[k]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
      const len = Math.hypot(nx, ny, nz) || 1;
      for (const p of [a, b, c]) {
        positions.push(...p);
        colors.push(...rgb);
        normals.push(nx / len, ny / len, nz / len);
      }
    }
  }
}

/* Fill and outline geometry for a voxel model. Only faces with no neighbour
   are emitted. `frame` ({min_x, max_x, ...}), when the model gives one, is
   what it is sized and centred by: the building's own bounds, so the bank
   of ground round its foot (mapgen/local/overgrowth.py) runs out past it
   instead of shrinking it. */
function buildModelGeometries(voxels, frame = null) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const occupied = new Set(voxels.map((v) => key(v.x, v.y, v.z)));
  // A `ground` voxel (the bank round a model's foot) is drawn as the ground
  // is: no outline round it and no corner shade cast by or on it, which on
  // the bank read as dark stripes between the ground and the walls.
  const shading = new Set(voxels.filter((v) => !v.ground).map((v) => key(v.x, v.y, v.z)));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, y, z } of voxels) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (frame) ({ min_x: minX, max_x: maxX, min_y: minY, max_y: maxY, min_z: minZ, max_z: maxZ } = frame);
  const cell = 1 / Math.max(maxX - minX + 1, maxY - minY + 1, (maxZ - minZ + 1) / (2 * POLE_HALF_HEIGHT));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const modelHeight = (maxZ - minZ + 1) * cell;
  // A fraction of a voxel, capped at the pillar's margin: a border thicker
  // than the voxels it traces buries a model's detail.
  const margin = Math.min(POI_OUTLINE_MARGIN, cell * 0.3);
  const fillPositions = [], fillColors = [], fillNormals = [], outlinePositions = [];
  const toUnit = (x, y, z) => [(x - cx) * cell, (y - cy) * cell, (z - minZ) * cell - POLE_HALF_HEIGHT];
  // Corners come from whole-number grid positions, so two faces that meet
  // compute the very same vertex; working out from a voxel's centre leaves
  // rounding gaps the dark outline shows through as hairlines.
  const cornerKey = (x, y, z) => `${x},${y},${z}`;
  const faces = [];
  const cornerNormal = new Map();
  // An empty cell is inside when something roofs it and a wall stands in at
  // least three of the four directions at its own height. Three, not four:
  // the cells in line with a doorway see out through it, and they are the
  // very ones a viewer sees in. The space under an eave (open to the front
  // and both ends) stays outside.
  const inside = (x, y, z) => {
    if (occupied.has(key(x, y, z))) return false;
    let roofed = false;
    for (let k = z + 1; k <= maxZ && !roofed; k++) roofed = occupied.has(key(x, y, k));
    return roofed && [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dy]) => {
      for (let i = x + dx, j = y + dy; i >= minX && i <= maxX && j >= minY && j <= maxY; i += dx, j += dy) {
        if (occupied.has(key(i, j, z))) return true;
      }
      return false;
    }).length >= 3;
  };
  for (const { x, y, z, material, ground } of voxels) {
    // A literal #rrggbb is a colour voxgen chose from the model's context (a
    // region palette, the ground it stands on); a name is a material.
    const hex = /^#[0-9a-f]{6}$/i.test(material || "")
      ? [1, 3, 5].map((i) => parseInt(material.slice(i, i + 2), 16)) : null;
    const base = hex || MODEL_MATERIAL_COLORS[material] || [255, 0, 255] /* unknown: loud on purpose */;
    const jitter = 1 + (voxelHash(x, y, z) * 2 - 1) * MODEL_JITTER;
    const rgb = base.map((c) => c * jitter);
    for (const { n, quad } of MODEL_FACES) {
      if (occupied.has(key(x + n[0], y + n[1], z + n[2]))) continue;
      const corners = quad.map(([qx, qy, qz]) => [x + qx / 2, y + qy / 2, z + 0.5 + qz / 2]);
      if (!ground) {
        for (const corner of corners) {
          const sum = cornerNormal.get(cornerKey(...corner)) || [0, 0, 0];
          cornerNormal.set(cornerKey(...corner), [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]]);
        }
      }
      // Ambient occlusion: in the layer of cells just outside the face, the
      // two cells beside a corner and the one diagonal to it. Both sides
      // solid shuts the corner in whatever the diagonal is.
      const shade = ground ? [1, 1, 1, 1] : quad.map((q) => {
        const t = q.map((c, axis) => (n[axis] ? 0 : c));
        const [a, b] = [0, 1, 2].filter((axis) => t[axis]);
        const solid = (dx, dy, dz) => shading.has(key(x + n[0] + dx, y + n[1] + dy, z + n[2] + dz));
        const along = (axis) => t.map((c, i) => (i === axis ? c : 0));
        const side1 = solid(...along(a)), side2 = solid(...along(b));
        const count = side1 && side2 ? 3 : side1 + side2 + solid(...t);
        return 1 - count * MODEL_AO_STEP;
      });
      if (inside(x + n[0], y + n[1], z + n[2])) shade.forEach((s, i) => { shade[i] = s * MODEL_INTERIOR_SHADE; });
      faces.push({ n, rgb, corners, shade, ground });
    }
  }
  // A dark floor over the ground inside, a quarter voxel above it (about
  // 0.08 world units). Less loses to the ground: the camera's depth range is
  // 200,000 units, so depth resolves only to about 0.012, and the first try
  // at 0.02 of a voxel (0.005) let the ground show straight through. Not part
  // of the outline.
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      if (!inside(x, y, minZ)) continue;
      const corners = MODEL_FACES[0].quad.map(([qx, qy]) => [x + qx / 2, y + qy / 2, minZ + 0.25]);
      faces.push({ n: [0, 0, 1], rgb: MODEL_INTERIOR_FLOOR, corners, shade: [1, 1, 1, 1], floor: true });
    }
  }
  for (const { n, rgb, corners, shade, floor, ground } of faces) {
    // Split the quad along the diagonal joining its two brighter corners, so
    // a dark corner fades out inside one triangle instead of streaking
    // across the whole face.
    const order = shade[0] + shade[2] < shade[1] + shade[3] ? [0, 1, 3, 1, 2, 3] : [0, 1, 2, 0, 2, 3];
    // Raw 0-1 colour, as the terrain's palette reaches its shader: both are
    // drawn without colour management, so the same rgb lands the same.
    for (const i of order) {
      fillPositions.push(...toUnit(...corners[i]));
      fillColors.push(...rgb.map((c) => Math.min(1, c / 255 * shade[i])));
      // A bank block is lit as the ground under it, whichever way the face
      // looks: its shaded sides read as dark stripes along the foot.
      fillNormals.push(...(ground ? [0, 0, 1] : n));
    }
    if (floor || ground) continue;
    // The outline keeps the fixed split whatever the fill uses: its corners
    // are pushed out by different amounts, so its quads are not flat, and
    // splitting one along the other diagonal bends it forward through the
    // fill as dark slivers along the voxel edges.
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [px, py, pz] = toUnit(...corners[i]);
      // The outline is the same shell with every corner pushed out along the
      // average of the faces meeting there (an inverted hull). Corners are
      // shared, so the shell stays one piece with no gaps or spikes.
      const sum = cornerNormal.get(cornerKey(...corners[i]));
      const length = Math.hypot(...sum) || 1;
      outlinePositions.push(
        px + sum[0] / length * margin, py + sum[1] / length * margin, pz + sum[2] / length * margin,
      );
    }
  }
  addSkirt(voxels, occupied, minZ, (corner) => toUnit(...corner), fillPositions, fillColors, fillNormals);
  const build = (positions, colors, normals) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    if (colors) geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    if (normals) geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geometry.userData.shared = true;
    return geometry;
  };
  return {
    fill: build(fillPositions, fillColors, fillNormals),
    outline: build(outlinePositions, null),
    // Where the model's top is, in the pillar's unit space, for the HUD tag.
    top: -POLE_HALF_HEIGHT + modelHeight,
  };
}

// How near one of a large place's gates the player must stand to go in
// (game/area.py GATE_REACH).
const GATE_REACH = 5;

/* How far the player is from going into `poi`, as a share of how near they
   must be: 1 or less and the Enter prompt is theirs. From the middle of the
   POI's cell, where its model stands, as the server measures it (game/area.py
   at_place); a large place only at its gates. */
function entryShare(state, poi, radius) {
  const { x, y } = state.player;
  if (poi.shape?.gates?.length) {
    return Math.min(...poi.shape.gates.map(([gx, gy]) => Math.max(Math.abs(gx - x), Math.abs(gy - y)))) / GATE_REACH;
  }
  return Math.max(Math.abs(poi.world_x + 0.5 - x), Math.abs(poi.world_y + 0.5 - y)) / radius;
}

/* A large place's model (mapgen/local/large_model.py): one column per map
   cell, in WORLD units -- a city stands on the map as big as its own floor
   plan, so it is built where it stands rather than fitted into a marker.
   Each column rises from its own ground (a wall or a street follows the
   slope); every column of one building (`group`) from the middle height of
   the ground under it, so the building stands level, on foundations where
   the ground falls away and sunk into it where it rises, never on stilts
   over its highest corner -- and never sunk out of sight. Returns null
   while the ground under it is not loaded yet.

   `win` is the copy of the terrain the map is DRAWING: zoomed out that is a
   coarse copy whose block stands at the highest of its cells, and columns
   built on the full window's lower cells had the drawn ground poking up
   through them as dark specks and lines. */
// How far a column's side runs on below its neighbour's top (world units).
const SEAM = 0.3;
// A city building's wall at its foot and at WALL_SHADE_STOREYS storeys up,
// as a share of its own colour (buildHeightfieldGeometry wallShade).
const WALL_FOOT_SHADE = 0.8;
const WALL_TOP_SHADE = 1.06;
const WALL_SHADE_STOREYS = 2;
// How far each roof's tone varies either way, and how dark every other
// course of its tiles is: a street of one roof colour read as one slab.
const ROOF_TONE = 0.1;
const ROOF_COURSE = 0.92;
// A building drawn from its plan stands on its cells drawn as a floor this
// many model units up (the paving's, large_model.py PAVING), a shade darker.
const PLAN_FLOOR_UNITS = 0.8;
const PLAN_FLOOR_SHADE = 0.85;

function buildHeightfieldGeometry(win, model, originX, originY) {
  const groundAt = (dx, dy) => windowHeight(win, originX + dx + 0.5, originY + dy + 0.5);
  const under = new Map();
  const grounds = new Map();
  for (const [dx, dy, , group] of model.columns) {
    const ground = groundAt(dx, dy);
    if (ground === null) return null;
    grounds.set(`${dx},${dy}`, ground);
    if (group) under.set(group, [...(under.get(group) || []), ground]);
  }
  const groupBase = new Map([...under].map(([group, heights]) => {
    const sorted = heights.sort((a, b) => a - b);
    return [group, sorted[Math.floor(sorted.length / 2)]];
  }));
  const palette = (model.palette || []).map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  // A grid city's buildings look as the local map draws them, at a lower
  // fidelity (city-look.js): plaster walls to the eaves, the roof its model
  // names built in a few steps, colours drawn toward the paving.
  const grid = model.generator === "grid";
  const paving = (palette[(model.open || [0])[0]] || [200, 190, 160]).map((c) => c / 255);
  // How the ground takes a city back (mapgen/local/overgrowth.py paint_city):
  // paving and walls near its edge in the land's colours, wall feet fading
  // into the ground, some roofs and walls grown over, a bank round its foot.
  const grown = model.grown || null;
  const grownGround = grown?.ground ? rgbOfHex(grown.ground) : null;
  const openColours = new Set(model.open || [0]);
  const wallOf = (building, index) => {
    const wall = toward(plasterOf(model, building, index), paving, GROUND_BLEND.wall);
    const streak = grown?.walls?.[index];
    return streak ? toward(wall, rgbOfHex(streak[0]), streak[1]) : wall;
  };
  const roofColour = new Map();
  const columns = new Map();
  let top = -Infinity;
  for (const [dx, dy, height, group, colour] of model.columns) {
    const ground = grounds.get(`${dx},${dy}`);
    const index = grid ? buildingIndex(group) : null;
    const building = index === null ? null : model.buildings?.[index];
    // In world units: a grid city's model unit drawn at MODEL_UNIT_PER_CELL
    // of a cell, as the local map draws it. A building drawn from its plan
    // (city-look.js planFaces) stands on its cells' floor, a paving's height.
    const planned = building && fromPlan(building);
    const units = building ? wallUnitsAt(building, dx, dy) : height;
    const tall = (planned ? PLAN_FLOOR_UNITS : units) * (grid ? MODEL_UNIT_PER_CELL : 1);
    const columnTop = Math.max((group ? groupBase.get(group) : ground) + tall, ground + tall / 2);
    const roofTop = planned ? groupBase.get(group) + units * MODEL_UNIT_PER_CELL : columnTop;
    top = Math.max(top, roofTop);
    // A building's columns vary half as much as the ground's, so it does
    // not read as more ground.
    const jitter = 1 + (voxelHash(dx, dy, colour) * 2 - 1) * MODEL_JITTER * (building ? 0.5 : 1);
    let own = (palette[colour] || [255, 0, 255]).map((c) => c / 255);
    if (!building && grown) {
      const top = grown.tops?.[`${dx},${dy}`];
      if (top) own = rgbOfHex(top);
      else if (grownGround && openColours.has(colour)) own = toward(own, grownGround, grown.paving_share || 0);
    }
    let rgb = own, side = own;
    if (building) {
      const wall = wallOf(building, index);
      const mossed = grown?.roofs?.[index];
      const roof = mossed ? toward(toward(own, paving, GROUND_BLEND.roof), rgbOfHex(mossed[0]), mossed[1])
        : toward(own, paving, GROUND_BLEND.roof);
      roofColour.set(index, roof);
      side = wall;
      rgb = flatTopped(building.roof) ? wall.map((v) => v * 0.9) : roof;
      if (planned) rgb = side = paving.map((v) => v * PLAN_FLOOR_SHADE);
    }
    const shade = (c) => c.map((v) => Math.min(1, v * jitter));
    // Its walls fading into the ground up from their foot, ragged per face.
    const feet = grown?.feet?.[group || `${dx},${dy}`];
    const band = feet ? { rgb: shade(rgbOfHex(feet[0])), rise: feet[1], base: group ? groupBase.get(group) : ground } : null;
    columns.set(`${dx},${dy}`, { dx, dy, top: columnTop, roofTop, bottom: ground - 1, rgb: shade(rgb), side: shade(side),
      foot: building && !planned ? groupBase.get(group) : null, band });
  }
  const positions = [], colors = [], normals = [], facades = [];
  // `foot`: a building wall's foot, so its corners carry where its windows
  // fall (city-look.js withWindows); anything else has none.
  const storeyHeight = STOREY_UNITS * MODEL_UNIT_PER_CELL;
  // `rgb` one colour, or one per corner (a wall's foot fading into the ground).
  const quad = (corners, normal, rgb, foot = null) => {
    const each = Array.isArray(rgb[0]);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      positions.push(...corners[i]);
      colors.push(...(each ? rgb[i] : rgb));
      normals.push(...normal);
      if (foot === null) facades.push(0, 0, 0);
      else facades.push(normal[0] ? corners[i][1] : corners[i][0], (corners[i][2] - foot) / storeyHeight, 1);
    }
  };
  // A building's wall darker at its foot and lighter toward its eaves, over
  // WALL_SHADE_STOREYS storeys: the shade the street and its neighbours
  // throw, so a wall reads as standing in the city, not pasted on it.
  const wallShade = (rgb, base, h) => {
    const t = Math.min(1, Math.max(0, (h - base) / (WALL_SHADE_STOREYS * storeyHeight)));
    return rgb.map((v) => Math.min(1, v * (WALL_FOOT_SHADE + (WALL_TOP_SHADE - WALL_FOOT_SHADE) * t)));
  };
  for (const column of columns.values()) {
    const x0 = originX + column.dx, y0 = originY + column.dy, x1 = x0 + 1, y1 = y0 + 1;
    const z = column.top;
    // Only a building's own walls are shaded up their height.
    const shadeFrom = column.foot;
    quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, 1], column.rgb);
    for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = columns.get(`${column.dx + nx},${column.dy + ny}`);
      // All the way down to the neighbour's top, even below this column's
      // own foundation: stopped at the foundation, a column on a ledge left
      // a band of the terrain's cliff showing between it and the street
      // below -- dark lines along every terrace in a lit city.
      const low = next ? next.top : column.bottom;
      if (low >= z) continue;
      // Down a little past the neighbour's top: faces that only meet at an
      // edge leave pixel cracks the ground shows through.
      const side = nx === 1 ? [[x1, y0], [x1, y1]] : nx === -1 ? [[x0, y1], [x0, y0]]
        : ny === 1 ? [[x1, y1], [x0, y1]] : [[x0, y0], [x1, y0]];
      const foot = next ? low - SEAM : low;
      let from = foot;
      if (column.band) {
        const { base, rise, rgb } = column.band;
        const bandTop = Math.min(z, base + rise * (0.4 + 1.2 * voxelHash(column.dx * 2 + nx, column.dy * 2 + ny, 7)));
        if (bandTop > foot) {
          // The ground's colour at the foot running up into the wall's.
          const up = shadeFrom === null ? column.side : wallShade(column.side, shadeFrom, bandTop);
          quad([[...side[0], foot], [...side[1], foot], [...side[1], bandTop], [...side[0], bandTop]], [nx, ny, 0],
            [rgb, rgb, up, up]);
          from = bandTop;
        }
      }
      if (from < z) {
        const low = shadeFrom === null ? column.side : wallShade(column.side, shadeFrom, from);
        const high = shadeFrom === null ? column.side : wallShade(column.side, shadeFrom, z);
        quad([[...side[0], from], [...side[1], from], [...side[1], z], [...side[0], z]], [nx, ny, 0],
          [low, low, high, high], column.foot ?? null);
      }
    }
  }
  addBank(quad, grown?.bank, groundAt, columns, originX, originY);
  // Each building's roof, in steps a cell wide, over eaves a third of a
  // cell out: no tiles or noise at this distance.
  for (const [index, building] of (grid ? model.buildings || [] : []).entries()) {
    const base = groupBase.get(`b${index}`);
    if (base === undefined) continue;
    // Each roof its own tone, and its courses of tiles alternating (roofCourse).
    const tone = 1 + (voxelHash(index, 11, 5) * 2 - 1) * ROOF_TONE;
    const colour = (roofColour.get(index) || [0.6, 0.4, 0.3]).map((v) => Math.min(1, v * tone));
    const roofCourse = (step) => colour.map((v) => Math.min(1, v * (step % 2 ? ROOF_COURSE : 1) * (1 + 0.03 * step)));
    const ledge = wallOf(building, index).map((v) => v * 0.8);
    if (fromPlan(building)) {
      // Drawn from its plan, as the local map draws it (city-look.js).
      const wall = wallOf(building, index);
      const colours = { wall, cap: wall.map((v) => v * 0.9), ledge, base: ledge, door: ledge, window: PANE_RGB };
      planFaces(building, {
        style: building.roof || "gabled",
        emit(points, normal, kind, along) {
          const roofStep = kind.startsWith("roof") ? Number(kind.slice(4)) : -1;
          const rgb = roofStep >= 0 ? roofCourse(roofStep) : colours[kind] || wall;
          points.forEach(([x, y, z], i) => {
            const at = base + z * MODEL_UNIT_PER_CELL;
            positions.push(originX + x, originY + y, at);
            top = Math.max(top, at);
            colors.push(...(kind === "wall" ? wallShade(rgb, base, at) : rgb));
            normals.push(...normal);
            if (along) facades.push(along[i], z / STOREY_UNITS, 1);
            else facades.push(0, 0, 0);
          });
        },
      });
      continue;
    }
    const parts = partsOf(building);
    // Each part its own roof and a cornice at its eaves; a part a taller one
    // rises through is a flat terrace round it.
    for (const part of parts) {
      // A megastructure's slope is its stepped columns, with no roof or ledge.
      if (part.rise?.length) continue;
      const [rx0, ry0, rx1, ry1] = part.rect;
      const eaves = base + Math.max(1, part.storeys) * storeyHeight + 0.15;
      const overtopped = parts.some((other) => other !== part && other.storeys > part.storeys
        && other.rect[0] < rx1 && other.rect[2] > rx0 && other.rect[1] < ry1 && other.rect[3] > ry0);
      const corniceRect = [originX + rx0 - CORNICE_OUT, originY + ry0 - CORNICE_OUT,
        originX + rx1 + CORNICE_OUT, originY + ry1 + CORNICE_OUT];
      addLedge(quad, corniceRect, eaves - 0.15 - CORNICE_TALL * storeyHeight, eaves - 0.15, ledge);
      top = Math.max(top, eaves);
      const rect = [originX + rx0 - 0.3, originY + ry0 - 0.3, originX + rx1 + 0.3, originY + ry1 + 0.3];
      for (const [k, step] of roofSteps(rect, overtopped ? "flat" : part.roof || building.roof || "gabled", 1).entries()) {
        const { x0, y0, x1, y1 } = step;
        const z0 = eaves + step.z0 * MODEL_UNIT_PER_CELL, z1 = eaves + step.z1 * MODEL_UNIT_PER_CELL;
        top = Math.max(top, z1);
        quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], roofCourse(k));
        // Sides wound as the columns' are (above).
        for (const [n, [a, b]] of [[[1, 0], [[x1, y0], [x1, y1]]], [[-1, 0], [[x0, y1], [x0, y0]]],
          [[0, 1], [[x1, y1], [x0, y1]]], [[0, -1], [[x0, y0], [x1, y0]]]]) {
          quad([[...a, z0], [...b, z0], [...b, z1], [...a, z1]], [...n, 0], roofCourse(k));
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("facade", new THREE.Float32BufferAttribute(facades, 3));
  return { fill: geometry, outline: geometry, top, world: true, roof: roofOf(columns, originX, originY), windows: grid };
}

/* A low bank of the ground round a city's foot (overgrowth.py paint_city
   `bank`: [dx, dy, colour, rise]), so it stands in the land rather than on
   a clean line: each cell a block `rise` over the ground there. */
function addBank(quad, rows, groundAt, columns, originX, originY) {
  const bank = new Map();
  for (const [dx, dy, hex, rise] of rows || []) {
    const ground = groundAt(dx, dy);
    if (ground !== null) {
      const rgb = rgbOfHex(hex);
      bank.set(`${dx},${dy}`, { top: ground + rise, bottom: ground - 1, rgb, side: rgb.map((v) => v * 0.92) });
    }
  }
  for (const [key, cell] of bank) {
    const [dx, dy] = key.split(",").map(Number);
    const x0 = originX + dx, y0 = originY + dy, x1 = x0 + 1, y1 = y0 + 1;
    quad([[x0, y0, cell.top], [x1, y0, cell.top], [x1, y1, cell.top], [x0, y1, cell.top]], [0, 0, 1], cell.rgb);
    // Sides wound as a city column's are (buildHeightfieldGeometry).
    for (const [nx, ny, [a, b]] of [[1, 0, [[x1, y0], [x1, y1]]], [-1, 0, [[x0, y1], [x0, y0]]],
      [0, 1, [[x1, y1], [x0, y1]]], [0, -1, [[x0, y0], [x1, y0]]]]) {
      const next = bank.get(`${dx + nx},${dy + ny}`) || columns.get(`${dx + nx},${dy + ny}`);
      const low = next ? Math.max(next.top - SEAM, cell.bottom) : cell.bottom;
      if (low < cell.top) quad([[...a, low], [...b, low], [...b, cell.top], [...a, cell.top]], [nx, ny, 0], cell.side);
    }
  }
}

/* A ledge round [x0, y0, x1, y1] from z0 up to z1: its top and four sides,
   as `quad` takes them (a cornice, city-look.js CORNICE_OUT). */
function addLedge(quad, [x0, y0, x1, y1], z0, z1, colour) {
  quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], colour);
  for (const [n, [a, b]] of [[[1, 0], [[x1, y0], [x1, y1]]], [[-1, 0], [[x0, y1], [x0, y0]]],
    [[0, 1], [[x1, y1], [x0, y1]]], [[0, -1], [[x0, y0], [x1, y0]]]]) {
    quad([[...a, z0], [...b, z0], [...b, z1], [...a, z1]], [...n, 0], colour);
  }
}

/* A large place's roofs as a grid over the cells it covers: {x0, y0, width,
   height, tops}, `tops` each cell's column top (-Infinity where it has
   none). What the weather lies over and falls from above (weather-layer.js). */
function roofOf(columns, originX, originY) {
  const all = [...columns.values()];
  const left = Math.min(...all.map((column) => column.dx));
  const top = Math.min(...all.map((column) => column.dy));
  const width = Math.max(...all.map((column) => column.dx)) - left + 1;
  const height = Math.max(...all.map((column) => column.dy)) - top + 1;
  const tops = new Float32Array(width * height).fill(-Infinity);
  for (const column of all) tops[(column.dy - top) * width + (column.dx - left)] = column.roofTop ?? column.top;
  return { x0: originX + left, y0: originY + top, width, height, tops };
}

/* Each cell of a footprint (a Set of "x,y") by how far in from its outer
   edge it is: 1 beside open ground (any of eight neighbours), then a step
   more per cell further in, counted a side at a time. A gap enclosed by the footprint counts as part
   of it, so from any cell some neighbour is a step nearer the outside (a
   figure on it can always walk out, main.js blockedByFootprint). */
export function depthsOf(footprint) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const key of footprint) {
    const [x, y] = key.split(",").map(Number);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  // Open ground: everything off the footprint reached from beyond its box.
  const outside = new Set();
  const stack = [];
  for (let x = x0 - 1; x <= x1 + 1; x += 1) stack.push([x, y0 - 1], [x, y1 + 1]);
  for (let y = y0; y <= y1; y += 1) stack.push([x0 - 1, y], [x1 + 1, y]);
  while (stack.length) {
    const [x, y] = stack.pop();
    const key = `${x},${y}`;
    if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1 || outside.has(key) || footprint.has(key)) continue;
    outside.add(key);
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  const cells = new Set(footprint);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      const key = `${x},${y}`;
      if (!outside.has(key)) cells.add(key);
    }
  }
  const depth = new Map();
  const near = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  let ring = [];
  for (const key of cells) {
    const [x, y] = key.split(",").map(Number);
    if (near.some(([dx, dy]) => !cells.has(`${x + dx},${y + dy}`))) {
      depth.set(key, 1);
      ring.push([x, y]);
    }
  }
  // Inward a side at a time, so every cell past the edge has a side
  // neighbour a step shallower: a step straight across toward the edge.
  for (let d = 2; ring.length; d += 1) {
    const next = [];
    for (const [x, y] of ring) {
      for (const [dx, dy] of near.slice(0, 4)) {
        const key = `${x + dx},${y + dy}`;
        if (!cells.has(key) || depth.has(key)) continue;
        depth.set(key, d);
        next.push([x + dx, y + dy]);
      }
    }
    ring = next;
  }
  return depth;
}

export function createMarkers(state, camera) {
  const scene = new THREE.Scene();
  // The hour's light, shared by every model's material (setDaylight).
  const daylight = { value: new THREE.Vector3(1, 1, 1) };
  const poiGroup = new THREE.Group();
  scene.add(poiGroup);
  // The place whose model is not drawn (setHiddenPoi): the city the player
  // walks, drawn in detail by the city scene instead. Its roof grid still
  // goes to the weather.
  let hiddenPoi = null;

  let figure = buildModelGeometries(playerVoxels(null, ""));
  let figureKey = null;
  const player = new THREE.Mesh(
    figure.fill,
    new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
      uniforms: {
        uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 },
      },
    }),
  );
  player.visible = false;
  scene.add(player);

  // The inverted-hull outline every model gets, so the figure keeps a
  // silhouette on pale ground or snow.
  const playerOutline = new THREE.Mesh(
    figure.outline,
    new THREE.MeshBasicMaterial({ color: PLAYER_OUTLINE_COLOR, side: THREE.BackSide }),
  );
  playerOutline.visible = false;
  scene.add(playerOutline);

  // The people in sight (setPeople), one mesh each.
  const peopleGroup = new THREE.Group();
  scene.add(peopleGroup);
  // When the people were last moved on (updateScales), for the frame's length.
  let lastPeopleAt = null;
  // The path the player's figure walked, which companions walk after them.
  const trail = createTrail();
  function dropFigure(figure) {
    peopleGroup.remove(figure);
    for (const mesh of figure.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
  const personMaterial = () => new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
    uniforms: { uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 } },
    side: THREE.DoubleSide,
  });

  // Boxes are built at a fixed unit size and rescaled every frame from the
  // camera's current zoom (see updateScales below) -- rebuildPois only runs
  // when the POI list changes or a new terrain window loads, which is far
  // too rarely to track a zoom that's changing every frame. Sizing the mesh
  // itself in rebuildPois, as a one-time snapshot of the zoom at that
  // moment, is what caused markers to hold one size and then pop to another
  // whenever the terrain LOD happened to refresh.
  let boxes = [];
  // Every large place's roofs (roofOf), made again with the places.
  let roofs = [];
  // POIs whose model is still loading: drawn as nothing, but their HUD tag
  // still needs a place to stand (hidden, see poiAnchors).
  let waiting = [];

  // Each POI's own voxel model, fetched once the POI list says it has one
  // (a new place is listed before its model is written, and fetching then
  // cached the miss for good). PENDING draws nothing, so the plain pillar
  // does not flash up for the moment before the model arrives; FAILED falls
  // back to the pillar.
  const PENDING = "pending";
  const FAILED = "failed";
  const models = new Map();
  // What backdrop(true) hid, to put back.
  let backdropKept = null;
  // Which of a place's models each holds (the place's `model_rev`): a place
  // laid out since its model was fetched has a new one, its floor plan's
  // (mapgen/local/plan_model.py), fetched again.
  const modelRevs = new Map();
  // A large place's cells on the map, as "x,y" (its model's columns).
  const footprints = new Map();
  // Who wants to hear when a large place's footprint arrives (whenFootprint).
  const footprintHeard = [];
  // How far into its fade-in each model is, in ms, counted by drawn frames.
  const fadeElapsed = new Map();
  let lastDrawAt = null;
  // The place whose HUD tag the pointer is over (setHighlight), or null.
  let highlighted = null;
  // The copy of the terrain being drawn (setGroundWindow); null for the full
  // window. Models stand on it, so the drawn ground never shows through them.
  let groundWindow = null;
  // uid -> a city built from its heightfield, and what it was built against.
  // Kept while the ground under it is the same, so drawing the places again
  // (the labels toggle adds or drops only bare "?" marks) does not build
  // every city again. Its geometry is the cache's to dispose, not the mesh's.
  const builtCities = new Map();
  // Bumped by groundChanged: the window's own levels were edited in place.
  let groundEdits = 0;
  const forgetCity = (uid) => {
    builtCities.get(uid)?.built?.fill.dispose();
    builtCities.delete(uid);
  };
  function cityGeometry(ground, data, poi) {
    const key = [ground, data, groundEdits, heightPerLevel(ground), poi.world_x, poi.world_y];
    const kept = builtCities.get(poi.uid);
    if (kept && kept.key.every((part, i) => part === key[i])) return kept.built;
    forgetCity(poi.uid);
    const built = buildHeightfieldGeometry(ground, data, poi.world_x, poi.world_y);
    // Not built (ground not loaded yet) is not kept: tried again next time.
    if (built) {
      built.fill.userData.shared = true;
      builtCities.set(poi.uid, { key, built });
    }
    return built;
  }
  // Whether the player stands on loaded ground (their figure has a height),
  // and whether the figure is left undrawn: the first-person view looks out
  // through its eyes (core/first-person.js).
  let standing = false;
  let playerHidden = false;
  // Dead: the body the server keeps where they fell (people_map) is drawn
  // lying there instead of the standing figure (user, 2026-12-02).
  let playerDead = false;
  // Each footprint's depths (footprintDepth), worked out on first asking.
  const footprintDepths = new Map();
  // A city world's tiles (docs/plans/plan-city-world.md): only those whose
  // middle is this many cells from the player have their model fetched and
  // drawn. Every tile built is a whole city (about 1,300 buildings); the
  // ones further off are the terrain until the player nears them.
  const TILE_MODEL_REACH = 420;
  function tileOutOfReach(poi) {
    // In a city the figure stands at its street spot (playerShown), not at
    // the gate the server keeps as its world position.
    const at = state.playerShown ?? state.player;
    if (!poi.tile || !at) return false;
    const { x, y } = at;
    return Math.max(Math.abs(poi.world_x - x), Math.abs(poi.world_y - y)) > TILE_MODEL_REACH;
  }
  function requestModel(poi) {
    if (tileOutOfReach(poi)) return;
    const uid = poi.uid;
    const rev = poi.model_rev ?? "";
    if (!poi.has_model || (models.has(uid) && modelRevs.get(uid) === rev)) return;
    modelRevs.set(uid, rev);
    // The model drawn now stays up until the new one is in.
    if (!models.has(uid) || models.get(uid) === FAILED) models.set(uid, PENDING);
    const settle = (model) => {
      if (modelRevs.get(uid) !== rev) return;
      models.set(uid, model);
      rebuildPois();
      // Frames are drawn on request only; without this nothing changes on
      // screen until the next zoom or pan.
      requestDraw();
    };
    fetch(`/api/poi/${encodeURIComponent(uid)}/model`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.kind === "heightfield") {
          // The cells it stands on, which nobody walks through (footprintOf).
          footprints.set(uid, new Set(data.columns.map(([dx, dy]) => `${poi.world_x + dx},${poi.world_y + dy}`)));
          // The terrain under a city is levelled to this outline (pads.js).
          for (const heard of footprintHeard) heard(uid);
        }
        settle(data?.kind === "heightfield" ? { heightfield: data }
          : data?.voxels?.length ? buildModelGeometries(data.voxels, data.frame) : FAILED);
      })
      .catch(() => settle(FAILED));
  }

  function markerScale() {
    // Driven directly off the camera's zoom, not the loaded terrain window's
    // step, so markers stay a constant apparent size and glide smoothly with
    // the zoom instead of popping when a new LOD window loads.
    return Math.max(0.5, MARKER_PIXEL_SPAN / (camera.pixelsPerWorldUnit || 1));
  }

  function updateScales(drawing = false) {
    // Where the player is drawn: their own place on the map, or -- walking a
    // city's streets on the map (main.js city mode) -- their spot there.
    const shown = state.playerShown;
    const at = shown ?? state.player;
    const height = shown ? shown.z : surfaceHeight(state, at.x, at.y);
    standing = height !== null;
    player.visible = standing && !playerHidden && !playerDead;
    playerOutline.visible = player.visible;
    if (height !== null) {
      // Walking a city's streets, as tall as the people on them (the model
      // is 2 units tall); else the world map's size for the zoom.
      const size = shown?.tall ? shown.tall / 2
        : Math.min(markerScale(), PLAYER_MAX_WORLD_RADIUS) * PLAYER_FIGURE_SCALE;
      player.scale.setScalar(size);
      // The model's feet are POLE_HALF_HEIGHT below its origin.
      player.position.set(at.x, at.y, height + size * POLE_HALF_HEIGHT);
      // Authored facing -y; facing is the walk direction's angle from +x.
      player.rotation.z = (state.player.facing ?? -Math.PI / 2) + Math.PI / 2;
      playerOutline.scale.setScalar(size);
      playerOutline.position.copy(player.position);
      playerOutline.rotation.z = player.rotation.z;
    }
    // The people in sight, sized as the player is, each on the ground
    // under them (a person over ground not loaded yet waits unseen).
    const personSize = Math.min(markerScale(), PLAYER_MAX_WORLD_RADIUS) * PLAYER_FIGURE_SCALE;
    const nowMs = performance.now();
    const dt = drawing && lastPeopleAt !== null ? Math.min(nowMs - lastPeopleAt, 100) / 1000 : 0;
    if (drawing) lastPeopleAt = nowMs;
    if (drawing) trail.record(at);
    let moving = false;
    for (const mesh of peopleGroup.children) {
      if (stepPerson(mesh.userData, trail, at, state.player.facing ?? DEFAULT_FACING, personSize, dt)) moving = true;
      const { x, y, facing, flies, phase } = mesh.userData;
      const ground = surfaceHeight(state, x, y);
      mesh.visible = ground !== null;
      if (ground === null) continue;
      // A flyer bobs the whole time it is drawn, so keeps the frames coming.
      if (flies && drawing) moving = true;
      mesh.scale.setScalar(personSize);
      mesh.position.set(x, y, ground + personSize * POLE_HALF_HEIGHT + hoverAt(flies, personSize, nowMs / 1000, phase));
      // Authored facing -y, as the player's figure is.
      mesh.rotation.z = facing + Math.PI / 2;
    }
    // Frames are drawn on request only: keep asking while anyone glides or flies.
    if (moving && drawing) requestDraw();

    const span = Math.max(POI_WORLD_SPAN, Math.min(markerScale() * 1.6, MARKER_MAX_WORLD_SPAN));
    const now = performance.now();
    const step = drawing && lastDrawAt !== null ? Math.min(now - lastDrawAt, MAX_FADE_STEP_MS) : 0;
    if (drawing) lastDrawAt = now;
    let fading = false;
    for (const box of boxes) {
      const { poi, mesh, outlineMesh, worldX, worldY, groundHeight, fades, world } = box;
      if (fades) {
        // A model's first drawn frame is fully transparent; each later one
        // moves it on by that frame's (capped) length.
        let elapsed = fadeElapsed.get(poi.uid);
        if (drawing) {
          elapsed = elapsed === undefined ? 0 : elapsed + step;
          fadeElapsed.set(poi.uid, elapsed);
        }
        const opacity = Math.min(1, (elapsed ?? 0) / MODEL_FADE_MS);
        mesh.material.uniforms.uOpacity.value = opacity;
        outlineMesh.material.opacity = opacity;
        box.opacity = opacity;
        if (opacity < 1) fading = true;
      }
      // A large place's model is built where it stands, in world units.
      if (world) continue;
      // Both meshes are authored in the pillar's unit space (centre 1.5 units
      // up), so one placement serves the pillar and every model.
      mesh.scale.setScalar(span);
      mesh.position.set(worldX, worldY, groundHeight + span * 1.5);
      outlineMesh.scale.setScalar(span);
      outlineMesh.position.copy(mesh.position);
    }
    for (const { standIn, worldX, worldY, groundHeight } of waiting) {
      standIn.scale.setScalar(span);
      standIn.position.set(worldX, worldY, groundHeight + span * 1.5);
    }
    if (fading) requestDraw();
  }

  function rebuildPois() {
    for (const child of [...poiGroup.children]) {
      poiGroup.remove(child);
      if (!child.geometry.userData.shared) child.geometry.dispose();
      child.material.dispose();
    }
    boxes = [];
    waiting = [];
    const lastRoofs = roofs;
    roofs = [];
    for (const poi of state.pois) {
      // world_x/world_y name a CELL, and a cell's block spans x..x+1 (see
      // aCorner in blocks.js), so the marker stands on the block's centre.
      // Drawn at the bare index it sat on the corner shared with three
      // neighbours and floated over whichever of them was lower.
      const worldX = poi.world_x + 0.5;
      const worldY = poi.world_y + 0.5;
      const ground = groundWindow || state.window;
      const height = windowHeight(ground, worldX, worldY);
      if (height === null) continue;
      const rgb = SITE_COLORS[poi.archetype] || POI_COLOR;

      // Unit-sized geometry -- updateScales applies the actual on-screen
      // size every frame via mesh.scale, so a zoom change is never more than
      // one frame away from being reflected here.
      requestModel(poi);
      if (tileOutOfReach(poi)) continue;
      let entry = models.get(poi.uid);
      if (entry?.heightfield) {
        // Built against the ground under it, so built here, now the ground
        // is loaded; waiting like a model in flight until it is.
        entry = cityGeometry(ground, entry.heightfield, poi) ?? PENDING;
      }
      // No model (none listed, or FAILED) draws nothing either, its tag shown
      // on the bare ground: the blank pillar it used to fall back to read as a
      // grey slab over the map (user, 2026-12-06).
      // It stands as a wireframe house meanwhile (standInGeometry).
      if (!entry || entry === PENDING || entry === FAILED) {
        const standIn = new THREE.LineSegments(standInGeometry,
          new THREE.LineBasicMaterial({ color: color(rgb, 1) }));
        standIn.visible = poi.uid !== hiddenPoi;
        poiGroup.add(standIn);
        waiting.push({ poi, worldX, worldY, groundHeight: height, opacity: entry === PENDING ? 0 : 1, standIn });
        continue;
      }
      const model = entry === FAILED ? undefined : entry;
      if (model?.roof) roofs.push(model.roof);
      // A walked city's walls get windows (city-look.js withWindows).
      const windows = Boolean(model?.windows);
      const box = new THREE.Mesh(
        model ? model.fill : pillarGeometry(0),
        model
          ? new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3, vertexShader: windows ? CITY_WINDOW_VERTEX : HIDING_VERTEX,
            fragmentShader: windows ? CITY_WINDOW_FRAGMENT : HIDING_FRAGMENT,
            uniforms: {
              ...hideBox,
              uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 },
              uHighlight: { value: poi.uid === highlighted ? 1 : 0 },
            },
            transparent: true,
            // Pulled toward the camera by a hair. A city column's wall stands
            // on a cell boundary, in the very plane of the terrain's cliff
            // face there, and the two fought for the same pixels: dark specks
            // of cliff all over a lit city. A face in front still wins.
            polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
          })
          : new THREE.MeshBasicMaterial({
            color: color(rgb, poi.uid === highlighted ? 1 : POI_FILL_DARKEN),
          }),
      );
      box.visible = poi.uid !== hiddenPoi;
      poiGroup.add(box);

      // A larger copy of the same shape, rendered back-face-only, so its
      // silhouette peeks out around the front mesh's edges as a solid
      // outline instead of a wireframe.
      const outline = new THREE.Mesh(
        model ? model.outline : pillarGeometry(POI_OUTLINE_MARGIN),
        // Pushed back in depth by about the shell's own thickness. Where the
        // shell runs a hair behind other surfaces -- in an inside corner,
        // where a wall meets the ground -- it then loses to them, instead of
        // showing through as dark bars along the voxel edges. Against
        // anything farther back (the silhouette) it still draws.
        new THREE.MeshBasicMaterial({
          color: POI_OUTLINE_COLOR, side: THREE.BackSide, transparent: Boolean(model),
          polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: OUTLINE_PUSH_STEPS,
        }),
      );
      outline.onBeforeRender = pushOutlineBack;
      // Fill before outline while both fade, so the fill's depth hides the
      // outline's back faces and only its rim shows through.
      box.renderOrder = 0;
      outline.renderOrder = 1;
      // Voxel models go without: on a shape with steps and notches the shell
      // peeks out wherever something behind it is far enough away, so it
      // drew as brown panels and slivers that came and went with rotation.
      // Lighting and AO separate a model from the ground on their own.
      outline.visible = !model && poi.uid !== hiddenPoi;
      poiGroup.add(outline);

      box.userData.rgb = rgb;
      boxes.push({
        poi, mesh: box, outlineMesh: outline,
        worldX, worldY, groundHeight: height,
        topLocal: model ? model.top : PILLAR_HEIGHT - 1.5,
        fades: Boolean(model),
        world: Boolean(model?.world),
      });
    }
    // The same roofs as before keep the same list: the weather is built again
    // over every new list (weather-layer.js render), slow on a big map.
    if (roofs.length === lastRoofs.length && roofs.every((roof, i) => roof === lastRoofs[i])) roofs = lastRoofs;
    // A city no longer drawn: its geometry is no mesh's now.
    const drawn = new Set(state.pois.map((poi) => poi.uid));
    for (const uid of [...builtCities.keys()]) if (!drawn.has(uid)) forgetCity(uid);
    updateScales();
  }

  return {
    scene,
    update: () => updateScales(true),
    rebuildPois,
    /* Every large place's roofs, a new list only when they change:
       [{x0, y0, width, height, tops}]. */
    get roofs() { return roofs; },
    /* Starts downloading the models of these POIs without drawing anything,
       so they are ready by the time there is terrain to stand them on. */
    prefetchModels(pois) {
      for (const poi of pois) requestModel(poi);
    },
    /* Light one place's model while its HUD tag is hovered; null for none.
       A voxel model is pushed toward white in its shader; the plain pillar
       drops its darkening and shows its full colour. True if it changed. */
    /* The copy of the terrain the map is drawing at this zoom (terrain
       scene's drawnWindow). A change rebuilds the models onto it. */
    /* The window's levels were edited in place (main.js digPoiPads): every
       city is built again onto the new ground at the next rebuild. */
    groundChanged() {
      groundEdits += 1;
    },
    setGroundWindow(win) {
      if (win === groundWindow) return false;
      groundWindow = win;
      rebuildPois();
      return true;
    },
    setHighlight(uid) {
      if (uid === highlighted) return false;
      highlighted = uid;
      for (const { poi, mesh } of boxes) {
        const on = poi.uid === uid;
        const uniform = mesh.material.uniforms?.uHighlight;
        if (uniform) uniform.value = on ? 1 : 0;
        else mesh.material.color.copy(color(mesh.userData.rgb, on ? 1 : POI_FILL_DARKEN));
      }
      return true;
    },
    /* The player's figure in their outfit (Player.outfit; null: the one
       their uid gives). Rebuilt only when it changes. */
    setPlayerOutfit(outfit, uid) {
      const key = JSON.stringify([outfit || null, uid || ""]);
      if (key === figureKey) return;
      figureKey = key;
      const next = buildModelGeometries(playerVoxels(outfit, uid));
      player.geometry.dispose();
      playerOutline.geometry.dispose();
      player.geometry = next.fill;
      playerOutline.geometry = next.outline;
      figure = next;
      requestDraw();
    },
    /* The people in sight on the world map (game/people_map.py): each a
       figure in their outfit at {x, y}, red when hostile, lying when downed,
       turned a way of their own. */
    setPeople(list) {
      // A figure already drawn is kept (only told where to go now), so a
      // person walks from where they stood rather than jumping cell to cell;
      // one whose look changed is built again where it was.
      const old = new Map(peopleGroup.children.map((figure) => [figure.userData.uid, figure]));
      const listed = new Set();
      // Those in the player's fight stand round the player (follow.js
      // fightSpot), each on the side they really are.
      const me = state.playerShown ?? state.player;
      const bearings = fightBearings((list || []).filter((p) => p.fighting && !p.down)
        .map((p) => ({ uid: p.uid, x: Number(p.x) + 0.5, y: Number(p.y) + 0.5 })), me);
      for (const person of list || []) {
        const look = JSON.stringify([person.outfit, person.hostile, person.down, person.bones, person.creature]);
        const goalX = Number(person.x) + 0.5;
        const goalY = Number(person.y) + 0.5;
        const follows = Number.isInteger(person.follows) && !person.down ? person.follows : null;
        const fight = follows === null ? bearings.get(person.uid) ?? null : null;
        // Hovering over the ground, unless laid low (people_map `flies`).
        const flies = Boolean(person.flies) && !person.down;
        listed.add(person.uid);
        const kept = old.get(person.uid);
        if (kept && kept.userData.look === look) {
          Object.assign(kept.userData, { goalX, goalY, follows, fight, flies });
          continue;
        }
        if (kept) dropFigure(kept);
        const out = figureBuffers();
        addFigure(out, figureVoxels(person.outfit, { uid: person.uid, hostile: person.hostile, down: person.down, bones: person.bones, creature: person.creature }),
          { x: 0, y: 0, z: -POLE_HALF_HEIGHT, size: PERSON_VOXEL });
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
        geometry.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
        geometry.setAttribute("color", new THREE.Float32BufferAttribute(out.colors, 3));
        const shell = new THREE.BufferGeometry();
        shell.setAttribute("position", new THREE.Float32BufferAttribute(out.outline, 3));
        const mesh = new THREE.Group();
        mesh.add(new THREE.Mesh(geometry, personMaterial()),
          new THREE.Mesh(shell, new THREE.MeshBasicMaterial({ color: OUTLINE_COLOR, side: THREE.BackSide })));
        // Standing still, turned one of eight ways by their uid (the same
        // every draw) until they walk; a figure rebuilt keeps its spot.
        let h = 0;
        for (const ch of person.uid || "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        const from = kept?.userData;
        mesh.userData = {
          uid: person.uid, look, goalX, goalY, follows, fight, flies, phase: (h % 97) / 97,
          x: from?.x ?? goalX, y: from?.y ?? goalY, facing: from?.facing ?? (h % 8) * (Math.PI / 4),
        };
        // A companion first seen stands in their place behind the player.
        if (!from && follows !== null) {
          const facing = state.player.facing ?? DEFAULT_FACING;
          const [sx, sy] = followSpot(follows, trail, state.playerShown ?? state.player, facing,
            Math.min(markerScale(), PLAYER_MAX_WORLD_RADIUS) * PLAYER_FIGURE_SCALE);
          Object.assign(mesh.userData, { x: sx, y: sy, facing });
        }
        peopleGroup.add(mesh);
      }
      for (const [uid, figure] of old) if (!listed.has(uid)) dropFigure(figure);
      updateScales();
      requestDraw();
    },
    /* The hour's light as [r, g, b] multipliers, 1 at noon -- the terrain's. */
    setDaylight([r, g, b]) {
      daylight.value.set(r, g, b);
    },
    /* The height the player figure is actually DRAWN at, not the terrain height
       under them. The camera centres and pivots on this, so it has to be the
       same figure updateScales places the mesh at -- reading it back off the
       mesh rather than recomputing it is what guarantees that. Null while the
       player is over ground no loaded window covers. */
    playerHeight() {
      return standing ? player.position.z : null;
    },
    /* Leave the player's figure undrawn (the first-person view), or draw it. */
    /* Leave one place's model undrawn (a city drawn in detail in its
       stead: main.js city mode), or none. */
    setHiddenPoi(uid) {
      if ((uid || null) === hiddenPoi) return;
      hiddenPoi = uid || null;
      rebuildPois();
      requestDraw();
    },
    /* Draw (on) only the places that stand on the map at their own size (a
       large place's model), with no people or player, and cut away the
       models over `hide` ([x0, y0, x1, y1], world cells) above `above`, and
       those between the camera and it out to `radius` (view units) round its
       middle: the world round a building's floor plan (main.js
       drawWorldBehind). Off: everything as it was. */
    backdrop(on, hide = null, above = 0, radius = 0) {
      if (on) {
        backdropKept = {
          boxes: boxes.map((box) => [box.mesh.visible, box.outlineMesh.visible]),
          people: peopleGroup.visible, player: player.visible, outline: playerOutline.visible,
        };
        for (const box of boxes) { box.mesh.visible = box.world; box.outlineMesh.visible = false; }
        peopleGroup.visible = false;
        player.visible = false;
        playerOutline.visible = false;
        if (hide) {
          hideBox.uHideBox.value.set(...hide);
          hideBox.uFrontFocus.value.set((hide[0] + hide[2]) / 2, (hide[1] + hide[3]) / 2, above);
          hideBox.uFrontReach.value = Math.hypot(hide[2] - hide[0], hide[3] - hide[1]) / 2;
          hideBox.uFrontRadius.value = radius;
        }
        hideBox.uHideAbove.value = above;
        return;
      }
      if (!backdropKept) return;
      boxes.forEach((box, i) => {
        if (!backdropKept.boxes[i]) return;
        [box.mesh.visible, box.outlineMesh.visible] = backdropKept.boxes[i];
      });
      peopleGroup.visible = backdropKept.people;
      player.visible = backdropKept.player;
      playerOutline.visible = backdropKept.outline;
      hideBox.uHideBox.value.set(1, 1, 0, 0);
      hideBox.uFrontRadius.value = 0;
      backdropKept = null;
    },
    setPlayerHidden(hidden) {
      playerHidden = hidden;
      updateScales();
    },
    setPlayerDead(dead) {
      playerDead = Boolean(dead);
      updateScales();
    },
    /* How tall the player figure is drawn on screen, in CSS pixels (the
       model is 2 units tall per unit of scale). Zoomed out past the
       figure's size cap this shrinks, and the HUD's plumb bob takes over. */
    playerPixelHeight() {
      return standing ? player.scale.z * 2 * (camera.pixelsPerWorldUnit || 1) : null;
    },
    /* Where each POI's pillar top is drawn, keyed by uid, for the HUD tag
       that stands on it. Read off the mesh for the same reason playerHeight
       is: the tag has to sit on the pillar as it is actually drawn this
       frame, not on a recomputation that could drift from it. POIs with no
       loaded surface under them have no pillar and are absent here. */
    poiAnchors() {
      const anchors = new Map();
      // `opacity` is the model's fade-in, which its tag follows; a tag over a
      // model still loading is placed but invisible.
      // A place with no model yet: its tag stands on its wireframe's ridge,
      // clear of its far corners, as it would on a model.
      for (const { poi, worldX, worldY, groundHeight, opacity, standIn } of waiting) {
        const half = standIn.scale.x / 2;
        anchors.set(poi.uid, {
          worldX, worldY, groundZ: groundHeight, opacity,
          topZ: standIn.position.z + standIn.scale.z * (STAND_IN_RIDGE - 1.5),
          minX: worldX - half, maxX: worldX + half, minY: worldY - half, maxY: worldY + half,
        });
      }
      for (const { poi, mesh, worldX, worldY, groundHeight, topLocal, opacity } of boxes) {
        // The footprint too, in world units: the tag has to clear the
        // model's far corners, which on a wide model at close zoom stand
        // well above its centre on screen.
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const { min, max } = mesh.geometry.boundingBox;
        anchors.set(poi.uid, {
          worldX, worldY, topZ: mesh.position.z + mesh.scale.z * topLocal, groundZ: groundHeight,
          opacity: opacity ?? 1,
          minX: mesh.position.x + mesh.scale.x * min.x, maxX: mesh.position.x + mesh.scale.x * max.x,
          minY: mesh.position.y + mesh.scale.y * min.y, maxY: mesh.position.y + mesh.scale.y * max.y,
        });
      }
      return anchors;
    },
    /* The place whose drawn model (voxel model or pillar) the ray hits
       first, or null: the building itself is a hover and double-click
       target, the same as its name tag. A model still fading in is not. */
    poiUnderRay(raycaster) {
      const hit = this.modelHit(raycaster);
      return hit ? boxes.find(({ mesh }) => mesh === hit.object)?.poi.uid ?? null : null;
    },
    /* The first drawn place model the ray hits (three.js's intersection,
       `distance` along the ray), or null: what stands in front of a mark.
       `skipUid`'s own model is passed through (a place's tag is not hidden
       by its own roof). */
    modelHit(raycaster, skipUid = null) {
      const meshes = boxes.filter(({ poi, mesh, opacity }) =>
        mesh.visible && (opacity ?? 1) > 0.5 && poi.uid !== skipUid)
        .map(({ mesh }) => mesh);
      return raycaster.intersectObjects(meshes, false)[0] ?? null;
    },
    /* Whether the player stands close enough to this place to go in, measured
       as nearestPoi measures it. */
    /* The world cells ("x,y") a large place stands on, or null until its
       model is loaded; `whenFootprint(fn)` calls fn(uid) as each arrives. */
    footprintOf: (uid) => footprints.get(uid) || null,
    whenFootprint(fn) { footprintHeard.push(fn); },
    /* How far in from a large place's edge the map cell under (x, y) is: 0
       off it, 1 on a cell beside open ground (any of its eight neighbours),
       2 one further in, and so on; null when its model is not loaded. */
    footprintDepth(uid, x, y) {
      const cells = footprints.get(uid);
      if (!cells) return null;
      let depth = footprintDepths.get(uid);
      if (!depth || depth.cells !== cells) {
        depth = { cells, of: depthsOf(cells) };
        footprintDepths.set(uid, depth);
      }
      return depth.of.get(`${Math.floor(x)},${Math.floor(y)}`) ?? 0;
    },
    inEntryRadius(uid, radius = DEFAULT_ENTRY_RADIUS) {
      const poi = state.pois.find((p) => p.uid === uid);
      return poi ? entryShare(state, poi, radius) <= 1 : false;
    },
    nearestPoi(radius = DEFAULT_ENTRY_RADIUS) {
      let nearest = null;
      let best = 1;
      for (const poi of state.pois) {
        const share = entryShare(state, poi, radius);
        if (share <= best) { nearest = poi; best = share; }
      }
      return nearest;
    },
  };
}
