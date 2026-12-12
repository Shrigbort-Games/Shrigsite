/* The local map of a grid city (docs/plans/plan-large-places.md, Phase 3c):
   the same voxel city the world map stands on the ground (the place's model,
   mapgen/local/large_model.grid_model), drawn close up and flat.

   Everything is drawn in its own colours. The stretch of street under the
   player's feet has a thick solid line round it, moved the moment they walk
   onto the next. A click on a
   street or building -- roof or wall -- that is a way on goes there.
   The building whose door the player stands at -- the one Enter goes into --
   is lifted toward white in its own colours. The player's pin is small and
   stands in the street like anything else: a building in front hides it.

   On a street the player walks freely with the movement keys (`walk`): over
   street and yard cells only, onto the stretch they stand on or one it
   opens onto; the stretch under their feet is the room they are in, and
   crossing onto the next tells the server (main.js). A door within
   DOOR_REACH of them is gone into with Enter (`doorNear`), a gate with
   Enter leaves the city (`gateNear`). `nearby` names the districts and
   buildings close enough to be made ahead of time: the loading zones.

   Plan cells are model cells: +x east, +y south, CELL world units each, as
   floorplan.scene.js draws its plans, so the shared camera frames both alike. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { hereColor } from "./here.js";
import { MODEL_VERTEX, MODEL_FRAGMENT, MODEL_JITTER, voxelHash } from "../markers/markers.js";
import { tealFilter } from "../terrain/terrain.glsl.js";
import {
  CORNICE_OUT, CORNICE_TALL, GROUND_BLEND, MODEL_UNIT_PER_CELL, STOREY_UNITS, buildingIndex, flatTopped, fromPlan,
  PANE_RGB, partsOf, planFaces, plasterOf, roofSteps, toward, wallUnitsAt, withWindows,
} from "../city-look.js";
import { OUTLINE_COLOR as FIGURE_OUTLINE, addFigure, figureBuffers, figureVoxels } from "../people.js";
import { DEFAULT_FACING, createTrail, hoverAt, stepPerson } from "../markers/follow.js";

const CELL = 30;
// A model unit of height, in world units here: as tall against a cell as on
// the world map (city-look.js MODEL_UNIT_PER_CELL), so both maps agree.
const HEIGHT = CELL * MODEL_UNIT_PER_CELL;
// The line the camera's pixel scale keeps legible (local.scene.js barWidth).
export const BAR = CELL * 0.09;
// The player's pin: the world map's player orb colour (markers.js).
const PLAYER = 0x5fff8f;
// The pin: a little taller than a one-storey house and under a cell across,
// so it fits a lane and never dwarfs the street it stands in.
const MARKER = CELL * 1.4;
const MARKER_WIDTH = CELL * 0.4;
// How far the building whose door the player stands at is lifted toward
// white while Enter is offered: the world map's hover lift (markers.js
// HIGHLIGHT_LIFT is 0.6), a little brighter: at 0.45 it hardly showed on
// the world map (user, 2026-12-02). Ringed as well (BUILDING_RING).
const DOOR_LIFT = 0.65;
// Street level: the paving's height (mapgen/local/large_model.py PAVING).
const STREET = 0.8;
// A person's figure, 16 voxels tall: four-fifths of a cell, under a
// one-storey house. Zoomed out, never under FIGURE_MIN_PIXELS tall on
// screen (setZoom): at true size they were specks.
const PERSON_VOXEL = (CELL * 0.8) / 16;
const FIGURE_MIN_PIXELS = 16;
// The most a figure grows past true size, however far out: zoomed out to the
// whole city they stay people-sized against its houses, not a crowd of
// giants (user, 2026-12-01).
const FIGURE_MAX_GROWTH = 1.6;
// The stretch the player stands on is drawn round with a thick solid line
// this far in from its edge, in this colour (red in a fight: here.js).
const OUTLINE_WIDTH = CELL * 0.45;
// The interface's phosphor green (chat.css --accent), a shade darker.
const OUTLINE_COLOR = 0x4fd98d;
// The black edge either side of that line, so it stands off any paving.
const OUTLINE_EDGE = CELL * 0.12;
// The ring round a lit building (the door's, the one under the pointer),
// at its eaves, drawn over everything so it is always whole.
const BUILDING_RING = 0xffffff;
const BUILDING_RING_WIDTH = CELL * 0.3;
// A lit building drawn from its plan is outlined whole instead (user,
// 2026-12-04: "the outline should cover everything, not just the top"):
// round its silhouette on screen (outlineOf), OUTLINE_PX of the picture's
// pixels white, then OUTLINE_EDGE_PX black. A line grown round the building
// itself bulged at every cornice and sank under the street at its foot
// (user, 2026-12-04: "makes no sense"). OUTLINE_TOWARD (scene units): how
// far toward the camera the line is tested against what is drawn, so the
// street just in front of the building's foot does not hide it there.
const OUTLINE_PX = 2;
const OUTLINE_EDGE_PX = 1;
const OUTLINE_TOWARD = CELL;
// The stencil bits the outline uses (bit 0 is the sky's, weather-layer.js):
// a lit building's own pixels, and the line's. Cleared every frame.
const STENCIL_LIT = 4;
const STENCIL_LINE = 2;
const STENCIL_BITS = STENCIL_LIT | STENCIL_LINE;
// How many cells across the view of where the player stands shows.
const FRAME = 18;
// Cells a second at a walk; how near a door or gate to go through it; how
// near a district's street to have it made ahead of time.
const WALK_CELLS_PER_SEC = 4;
const DOOR_REACH = 1.6;
// How far a building under the pointer is lifted toward white (the door's
// is DOOR_LIFT), and how long, in seconds, a walk picked on the map waits
// on a street the server has not let the walker onto before giving up.
const HOVER_LIFT = 0.5;
// The draw order of the line round the street (drawOutline): after the
// city's own meshes (0), before its people (one more).
const OUTLINE_ORDER = 1;
const ROUTE_PATIENCE = 3;
const DISTRICT_REACH = 20;
// How far from a wall the walker's middle keeps, in cells.
const BODY = 0.3;
// The people in the player's fight stand round them (placeFighters): this
// many cells out, up to FIGHT_RING_SPREAD more, at least FIGHT_GAP apart.
const FIGHT_RING = 1.1;
const FIGHT_RING_SPREAD = 0.4;
const FIGHT_GAP = 0.55;
// How far to the side a blocked walker looks for an opening to slip into.
const CORNER_REACH = 1;
// The hour's light, 1 at noon (local/daylight.js daylightTint): set each
// frame by main.js, as the world map's is.
const daylight = { value: new THREE.Vector3(1, 1, 1) };

/* The buildings between the camera and the player are cut away in a circle
   round the player (aimCut), as the local map's walls are
   (floorplan.scene.js cutawayMaterial): a fragment is dropped when it is on
   screen within uCutRadius of the player, nearer the camera than the player
   by more than uCutEdge along the ground, and higher than the street by
   more than uCutLift -- so the paving stays, and a low stub of each cut wall
   still marks where it stands. Looking straight down, nothing is cut (the
   ground's lean toward the camera goes to nought). All in world units. */
const cityCut = {
  uCutFocus: { value: new THREE.Vector3() },
  uCutRadius: { value: 0 },
  uCutEdge: { value: 0 },
  uCutLift: { value: 0 },
};
// The circle's radius, how far toward the camera from the player the cut
// starts, and the stub of wall left standing, in cells.
// How many cells each way streetAxis looks along a street.
const STREET_REACH = 30;
const CUT_RADIUS = 3;
const CUT_EDGE = 0.6;
const CUT_LIFT = 0.25;
// How far toward the camera, in cells, a building is looked for that hides
// the player (occluders).
const OCCLUDE_REACH = 10;
// How dark a cut building's floor is drawn against its walls.
const CUT_FLOOR_SHADE = 0.85;
/* How far out past its cell a column's side stands where it drops to lower
   ground, in city units (a 60th of a cell), its top widened to meet it. On
   the cell's own edge it lay in the very plane of the terrain's step there
   (the map's blocks end on the same whole cells), both facing the same way,
   and which of the two was drawn changed with every move of the camera:
   the city's ground flickering with the land's (user, 2026-12-03). */
const SIDE_OUT = 0.5;
/* A building that stands between the camera and the player (occluders) is
   cut whole cells at a time (user, 2026-12-02: a circle left slivers and
   wedges of wall; "just more of the walls"): every cell of it on the
   camera's side of the player (by more than CELL_CUT_EDGE along the ground),
   however far, and within CELL_CUT_REACH of the line from the player to the
   camera, loses all above the stub -- a band through it, so a tall tower
   leaves no slab standing in front. Each
   vertex carries its building's index plus one (`cutBuilding`; GROUND_TAG
   for the ground -- paving and a building's floor, which stays to show where
   the wall stood -- and 0 for the city wall), uHidden lists the buildings so cut (index plus one), and a cut
   building's inside faces, seen through the cut, are drawn flat in its own
   colour, as a solid cut face. The circle above then only cuts what is no
   building (the city wall), unless uCutAny. */
const HIDDEN_MAX = 8;
/* The ground's tag: never cut. The circle cut it wherever the street
   climbs a step of the land toward the camera, and showed the land under
   it (user, 2026-12-03: "the camera is cutting through the ground of the
   city"); it never hides the player more than the land under it does. */
const GROUND_TAG = -1;
const CELL_CUT_REACH = 4;
const CELL_CUT_EDGE = 0.25;
const CUT_FACE_SHADE = 0.7;
const cellCut = {
  uHidden: { value: new Array(HIDDEN_MAX).fill(0) },
  uCellCutAt: { value: new THREE.Vector2() },
  uCellCutReach: { value: 0 },
  uCellCutEdge: { value: 0 },
  uCutAny: { value: 0 },
};
const CITY_VERTEX = MODEL_VERTEX
  .replace("uniform mat4 modelViewMatrix;", `uniform mat4 modelViewMatrix;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform vec3 uCutFocus;
in float cutBuilding;
out float vBuilding;
out vec3 vBase;
out vec2 vLocal;
out vec2 vFacing;
out vec2 vToCamera;
out vec2 vCutScreen;
out float vCutSide;
out float vCutHeight;`)
  .replace("gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);", `vBuilding = cutBuilding;
  vBase = color;
  vLocal = position.xy / ${CELL.toFixed(1)};
  vFacing = normal.xy;
  vToCamera = normalize(vec2(viewMatrix[0][2], viewMatrix[1][2]) + vec2(1e-6));
  vec4 cutWorld = modelMatrix * vec4(position, 1.0);
  vec4 cutView = viewMatrix * cutWorld;
  vCutScreen = cutView.xy - (viewMatrix * vec4(uCutFocus, 1.0)).xy;
  vCutSide = dot(cutWorld.xy - uCutFocus.xy, vec2(viewMatrix[0][2], viewMatrix[1][2]));
  vCutHeight = cutWorld.z - uCutFocus.z;
  gl_Position = projectionMatrix * cutView;`);
const CITY_FRAGMENT = MODEL_FRAGMENT
  .replace("in vec3 vColor;", `in vec3 vColor;
uniform float uCutRadius;
uniform float uCutEdge;
uniform float uCutLift;
uniform float uHidden[${HIDDEN_MAX}];
uniform vec2 uCellCutAt;
uniform float uCellCutReach;
uniform float uCellCutEdge;
uniform float uCutAny;
in float vBuilding;
in vec3 vBase;
in vec2 vLocal;
in vec2 vFacing;
in vec2 vToCamera;
in vec2 vCutScreen;
in float vCutSide;
in float vCutHeight;`)
  .replace("void main() {", `void main() {
  bool cutOpen = false;
  if (vBuilding > 0.5) {
    for (int i = 0; i < ${HIDDEN_MAX}; i++) {
      if (abs(uHidden[i] - vBuilding) < 0.5) cutOpen = true;
    }
  }
  if (cutOpen && vCutHeight > uCutLift) {
    // The cell this fragment's face belongs to: a wall nudged in off the
    // cell edge it stands on.
    vec2 off = floor(vLocal - vFacing * 0.01) + 0.5 - uCellCutAt;
    if (dot(off, vToCamera) > uCellCutEdge && abs(dot(off, vec2(-vToCamera.y, vToCamera.x))) < uCellCutReach) discard;
    if (!gl_FrontFacing) {
      fragColor = vec4(grade(vBase * ${CUT_FACE_SHADE.toFixed(2)}), uOpacity);
      return;
    }
  }
  if (vBuilding > -0.5 && (vBuilding < 0.5 || uCutAny > 0.5) && vCutHeight > uCutLift && vCutSide > uCutEdge && length(vCutScreen) < uCutRadius) discard;`);
if (CITY_VERTEX === MODEL_VERTEX || CITY_FRAGMENT === MODEL_FRAGMENT) throw new Error("city cutaway: model shaders changed shape");

// A room's section: its uid less its room number ("<city>-b12-r2" -> "<city>-b12").
function sectionOf(room) {
  return String(room || "").replace(/-r\d+$/, "");
}

function rgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function rgbOf(number) {
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255].map((c) => c / 255);
}

// How a building looks -- plaster walls, the roof its `roof` names built in
// steps, colours drawn toward the paving -- is city-look.js's, shared with
// the world map. Here, close up, it is dressed further: roof tiles each a
// shade of their own, a little noise, a stone base, the door, an adobe
// roof's parapet.
const STONE = "#8f8574";
const DOOR = "#4a3626";
// How far each piece of trim stands off what it is on, in world units. The
// picture's depth buffer (core/gfx.js pictureTarget) tells surfaces apart
// only about 3 units at the city's camera range: trim 1.2 off a wall, or a
// cornice's top level with the wall's, flickered through it in a speckle.
// The door stands 2 proud of the stone base: level with it (both 4.5), the
// foot of every door flickered with the stone round it.
const BASE_OUT = 4.5;
const DOOR_OUT = 6.5;
// How tall a door stands over the street, in model units: under a one-storey
// building's eaves (2.2 above the street), as tall as a person. At 2.2 its
// top lay level with the cornice's and flickered through it.
const DOOR_TALL = 2;
const ROOF_LIFT = 3;
const EAVES = CELL * 0.3;
// How wide one step of a roof is, about, in world units: chunky, so a roof is
// two or three blocks and not a stack of thin lines.
const ROOF_STEP = CELL * 0.9;
// How far a roof tile's and a wall cell's colour strays either way, so a
// roof or a wall is not one flat colour (user, 2026-12-01).
// Kept low: stronger, the buildings' texture matched the paving's and they
// read as ground.
const TILE_JITTER = 0.06;
const WALL_JITTER = 0.06;
// An adobe roof's parapet: how thick and how tall.
const PARAPET = 6;
const PARAPET_TALL = 0.7 * HEIGHT;

// How far from true a building is drawn at roughness 1 (the model's
// `roughness`, by what its roof is made of: game/service.py): a roof tile's
// top up to this share of its step higher, its eaves edge this far in or
// out, an adobe roof's top this far up or down, in world units.
const TILE_LIFT = 0.5;
const EAVES_WANDER = CELL * 0.12;
// How far a roof or ledge against a taller wall stops short of it: past the
// eaves' wander, so no tile reaches the wall.
const CLEAR_OF_WALL = EAVES_WANDER + 0.5;
// How far each step of a roof has its tiles' ends moved from the step
// under it's, in world units: past what the depth buffer tells apart.
const STEP_SHIFT = 2;
const ADOBE_WANDER = HEIGHT * 0.45;
// Noise samples per cell: about a lump every cell and a half.
const NOISE_SCALE = 0.7;

/* Smooth value noise in -1..1 (a Perlin-style lattice: hashed corners,
   eased between), the same at the same place every draw; `seed` gives
   one field from another. */
function noise(x, y, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const ease = (t) => t * t * (3 - 2 * t);
  const u = ease(x - x0), v = ease(y - y0);
  const at = (i, j) => voxelHash(i, j, seed) * 2 - 1;
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/* How far an adobe roof's top strays at a cell, in world units. */
function adobeWander(dx, dy, roughness) {
  return noise(dx * NOISE_SCALE, dy * NOISE_SCALE, 31) * ADOBE_WANDER * roughness;
}

/* A roof in steps, as boxes into `out`: rings narrowing up to a ridge
   along the long side (gabled), or to a point from all four sides (hipped,
   conical, dome -- the steeper the pitch, the taller each step). Over
   (x0, y0)-(x1, y1), eaves included, from height z. None for a flat top. */
/* Which sides of a building's `part` (w, n, e, s) a taller part of the
   same building stands against, along the cells just outside that side. */
function againstTaller(part, parts) {
  const [x0, y0, x1, y1] = part.rect;
  const strips = { w: [x0 - 1, y0, x0, y1], e: [x1, y0, x1 + 1, y1], n: [x0, y0 - 1, x1, y0], s: [x0, y1, x1, y1 + 1] };
  const out = {};
  for (const [side, [a0, b0, a1, b1]] of Object.entries(strips)) {
    out[side] = parts.some((other) => other !== part && (other.storeys || 1) > (part.storeys || 1)
      && other.rect[0] < a1 && other.rect[2] > a0 && other.rect[1] < b1 && other.rect[3] > b0);
  }
  return out;
}

/* `still`: the sides (w, n, e, s) whose eaves keep to the line given rather
   than wander, where the roof meets a neighbour's flush. */
function steppedRoof(out, style, rect, z, colour, roughness = 0, still = {}) {
  for (const step of roofSteps(rect.map((v) => v / CELL), style, ROOF_STEP / CELL)) {
    const { k, alongX } = step;
    const [x0, y0, x1, y1] = [step.x0, step.y0, step.x1, step.y1].map((v) => v * CELL);
    const stepUp = (step.z1 - step.z0) * HEIGHT;
    // Laid in tiles a cell long down the roof's length, each a shade of its
    // own (the same every draw: from where it lies).
    const [a0, a1] = alongX ? [x0, x1] : [y0, y1];
    const tiles = Math.max(1, Math.round((a1 - a0) / CELL));
    for (let t = 0; t < tiles; t += 1) {
      const t0 = a0 + ((a1 - a0) * t) / tiles, t1 = a0 + ((a1 - a0) * (t + 1)) / tiles;
      const shade = 1 + (voxelHash(Math.round(t0), Math.round(alongX ? y0 : x0), k) * 2 - 1) * TILE_JITTER;
      const tint = colour.map((v) => Math.min(1, v * shade));
      // Not quite true: each tile's top a little higher than the next, and
      // the eaves' edge wandering in and out (noise, by the roof's material).
      const mid = (t0 + t1) / 2 / CELL, side = (alongX ? y0 : x0) / CELL;
      const lift = ((noise(mid * NOISE_SCALE, side * NOISE_SCALE + k, 11) + 1) / 2) * stepUp * TILE_LIFT * roughness;
      const wander = (seed, edge) => (k === 0 && !still[edge]
        ? noise(mid * NOISE_SCALE, side * NOISE_SCALE, seed) * EAVES_WANDER * roughness : 0);
      const lo = z + step.z0 * HEIGHT, hi = z + step.z1 * HEIGHT + lift;
      // A gabled roof's steps all end at its gables, and their tiles meet at
      // the same places down its length: a step's lifted tiles reach up past
      // the foot of the one over it, and where their ends lay in one plane
      // the two flickered in a band. So each step's tiles meet STEP_SHIFT
      // further along than the step under it's, and its gable ends are as
      // far in.
      const shift = k * STEP_SHIFT;
      const e0 = t0 + shift, e1 = t === tiles - 1 ? t1 - shift : t1 + shift;
      if (alongX) addBox(out, [e0, y0 + wander(13, "n"), lo], [e1, y1 - wander(17, "s"), hi], tint);
      else addBox(out, [x0 + wander(13, "w"), e0, lo], [x1 - wander(17, "e"), e1, hi], tint);
    }
  }
}

/* Whether a column that is no building's is the ground (a street, a
   yard), not the city wall: no taller than the paving. */
function isGround(h) {
  return h <= STREET;
}

/* How tall a column stands, in model units: a building's to its eaves (its
   roof is drawn over it), anything else as the model has it. */
function columnHeight(model, h, owner, dx, dy) {
  const index = buildingIndex(owner);
  const building = index === null ? null : model.buildings?.[index];
  return building ? wallUnitsAt(building, dx, dy) : h;
}

/* The ground under the city, in model units up from the city's corner
   (`base`, world units): per cell, and per building the middle height of
   its cells, which it stands level on, as the world map stands it
   (markers.js buildHeightfieldGeometry). Flat -- all nought -- with no
   placement: the city drawn on its own. `placement` is {originX, originY,
   groundAt(worldX, worldY)}, a world height or null. */
function groundOf(model, placement) {
  const cell = new Map();
  const building = new Map();
  if (!placement) return { placed: false, base: 0, cell: () => 0, building: () => 0 };
  const at = (dx, dy) => placement.groundAt(placement.originX + dx + 0.5, placement.originY + dy + 0.5);
  const base = at(0, 0) ?? 0;
  const under = new Map();
  for (const [dx, dy, , owner] of model.columns) {
    const lift = ((at(dx, dy) ?? base) - base) / MODEL_UNIT_PER_CELL;
    cell.set(`${dx},${dy}`, lift);
    const index = buildingIndex(owner);
    if (index !== null) under.set(index, [...(under.get(index) || []), lift]);
  }
  for (const [index, lifts] of under) {
    const sorted = lifts.sort((a, b) => a - b);
    building.set(index, sorted[Math.floor(sorted.length / 2)]);
  }
  return {
    placed: true, base,
    cell: (dx, dy) => cell.get(`${Math.floor(dx)},${Math.floor(dy)}`) ?? 0,
    building: (index) => building.get(index) ?? 0,
  };
}

/* Adds `dz` to the heights of the vertices of `out` from `start` on. */
function raise(out, start, dz) {
  if (!dz) return;
  for (let i = start * 3 + 2; i < out.positions.length; i += 3) out.positions[i] += dz;
}

/* Faces of an axis-aligned box into {positions, colors, normals}. */
function addBox(out, [x0, y0, z0], [x1, y1, z1], rgbColour) {
  const faces = [
    [[0, 0, 1], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]],
    [[0, -1, 0], [[x1, y0, z0], [x0, y0, z0], [x0, y0, z1], [x1, y0, z1]]],
    [[0, 1, 0], [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]],
    [[-1, 0, 0], [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]]],
    [[1, 0, 0], [[x1, y1, z0], [x1, y0, z0], [x1, y0, z1], [x1, y1, z1]]],
  ];
  for (const [n, [a, b, c, d]] of faces) {
    for (const p of [a, b, c, a, c, d]) { out.positions.push(...p); out.colors.push(...rgbColour); out.normals.push(...n); }
  }
}

/* One mesh of every column of the model: its top, and each side that
   stands above the column next to it. Coloured, lit and graded exactly as
   the world map draws the same city (markers.js buildHeightfieldGeometry and
   its shader): the palette colour with the same per-column jitter, the same
   sun and hour, the same terminal grading. A building's columns stand to
   its eaves in plaster, its top in its roof colour (seen on a flat roof).
   Also, per column, which vertices are its own, so a column can be
   recoloured in place. */
function cityMesh(model, under) {
  const palette = model.palette.map(rgb);
  const ground = palette[(model.open || [0])[0]] || [0.8, 0.75, 0.6];
  const height = new Map();
  // What is drawn of each column, in model units: its height, but a
  // building drawn from its plan (city-look.js planFaces) stands on its
  // cells drawn as a floor at the street's height.
  const drawn = new Map();
  const footOf = new Map();
  for (const [dx, dy, h, owner] of model.columns) {
    // An adobe roof's top is lumpy (adobeWander); dressMesh stands its
    // parapet on the same lumps. Every column stands on its ground (under):
    // a building on the middle of its cells', level.
    const index = buildingIndex(owner);
    const b = index === null ? null : model.buildings?.[index];
    const lump = b && b.roof === "flat" ? adobeWander(dx, dy, b.roughness ?? 0.5) / HEIGHT : 0;
    const lift = index === null ? under.cell(dx, dy) : under.building(index);
    height.set(`${dx},${dy}`, lift + columnHeight(model, h, owner, dx, dy) + lump);
    drawn.set(`${dx},${dy}`, b && fromPlan(b) ? lift + STREET : height.get(`${dx},${dy}`));
    // Its sides run down past its own ground where nothing stands beside
    // it, so the terrain never shows a gap under it.
    footOf.set(`${dx},${dy}`, under.placed ? Math.min(lift, under.cell(dx, dy)) - 3 : 0);
  }
  const positions = [];
  const colors = [];
  const normals = [];
  const spans = [];
  // `foot` (a building wall's foot, world units): its corners carry where
  // its windows fall (city-look.js withWindows); anything else has none.
  const facades = [];
  // Each vertex's building, plus one (0: none), for the cut (cellCut).
  const tags = [];
  let tag = 0;
  const quad = (corners, color, normal, foot = null) => {
    const [a, b, c, d] = corners;
    for (const p of [a, b, c, a, c, d]) {
      positions.push(...p); colors.push(...color); normals.push(...normal); tags.push(tag);
      if (foot === null) facades.push(0, 0, 0);
      else facades.push((normal[0] ? p[1] : p[0]) / CELL, (p[2] - foot) / (STOREY_UNITS * HEIGHT), 1);
    }
  };
  /* A column's top at `z` (city units) and each side that drops to lower
     ground beside it, stood SIDE_OUT past the cell with the top widened to
     meet them. `foot` as quad's, for the sides. */
  const column = (dx, dy, z, topColour, sideColour, foot = null) => {
    const low = [[0, -1], [0, 1], [-1, 0], [1, 0]]
      .map(([nx, ny]) => (drawn.get(`${dx + nx},${dy + ny}`) ?? footOf.get(`${dx},${dy}`)) * HEIGHT);
    const out = low.map((l) => (l < z ? SIDE_OUT : 0));
    const x0 = dx * CELL - out[2], x1 = (dx + 1) * CELL + out[3];
    const y0 = dy * CELL - out[0], y1 = (dy + 1) * CELL + out[1];
    quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], topColour, [0, 0, 1]);
    // Each side as its cell's own stretch, from `a` to `b`, plus the bit
    // past each end that closes the corner with a side dropping there too:
    // that bit only down to the ground it closes off, as below it the next
    // column's own side stands in the same plane.
    const cx0 = dx * CELL, cx1 = (dx + 1) * CELL, cy0 = dy * CELL, cy1 = (dy + 1) * CELL;
    const sides = [
      [0, -1, [x1, y0], [x0, y0], [cx1, y0], [cx0, y0], 3, 2],
      [0, 1, [x0, y1], [x1, y1], [cx0, y1], [cx1, y1], 2, 3],
      [-1, 0, [x0, y0], [x0, y1], [x0, cy0], [x0, cy1], 0, 1],
      [1, 0, [x1, y1], [x1, y0], [x1, cy1], [x1, cy0], 1, 0],
    ];
    const wall = ([ax, ay], [bx, by], bottom, normal) => {
      if (bottom < z && (ax !== bx || ay !== by)) quad([[ax, ay, bottom], [bx, by, bottom], [bx, by, z], [ax, ay, z]], sideColour, normal, foot);
    };
    sides.forEach(([nx, ny, a, b, ownA, ownB, atA, atB], i) => {
      if (!out[i]) return;
      wall(ownA, ownB, low[i], [nx, ny, 0]);
      wall(a, ownA, Math.max(low[i], low[atA]), [nx, ny, 0]);
      wall(ownB, b, Math.max(low[i], low[atB]), [nx, ny, 0]);
    });
  };
  // Each building drawn from its plan goes in with its first column, so
  // lifting its columns' colours lifts all of it (relight).
  const planned = new Set();
  for (const [dx, dy, h, owner, colour] of model.columns) {
    const start = positions.length / 3;
    const jitter = 1 + (voxelHash(dx, dy, colour) * 2 - 1) * MODEL_JITTER;
    const base = (palette[colour] || [1, 0, 1]).map((v) => Math.min(1, v * jitter));
    const index = buildingIndex(owner);
    tag = index !== null ? index + 1 : isGround(h) ? GROUND_TAG : 0;
    const building = index === null ? null : model.buildings?.[index];
    if (building && fromPlan(building)) {
      const floor = toward(plasterOf(model, building, index), ground, GROUND_BLEND.wall).map((v) => v * CUT_FLOOR_SHADE);
      tag = GROUND_TAG;
      column(dx, dy, drawn.get(`${dx},${dy}`) * HEIGHT, floor, floor);
      tag = index + 1;
      if (!planned.has(index)) {
        planned.add(index);
        planBuilding(building, index, under.building(index), colour);
      }
      spans.push([start, positions.length / 3 - start]);
      continue;
    }
    // A wall cell strays further than paving does, so a wall is not one
    // flat colour.
    const wallShade = 1 + (voxelHash(dx, dy, 7) * 2 - 1) * WALL_JITTER;
    const side = index === null ? base
      : toward(plasterOf(model, model.buildings?.[index], index), ground, GROUND_BLEND.wall)
        .map((v) => Math.min(1, v * wallShade));
    // A building's top: under its roof unseen; on a flat (adobe) roof, the
    // walls' own earth a shade darker.
    const style = index === null ? null : model.buildings?.[index]?.roof;
    const top = index === null ? base
      : flatTopped(style) ? side.map((v) => v * 0.9) : toward(base, ground, GROUND_BLEND.roof);
    // A building's floor at street height, inside the solid column: seen
    // only where the cut round the player (cityCut) opens the building up.
    if (index !== null) {
      const x0 = dx * CELL, x1 = (dx + 1) * CELL, y0 = dy * CELL, y1 = (dy + 1) * CELL;
      const fz = (under.building(index) + STREET) * HEIGHT + 0.02 * HEIGHT;
      tag = GROUND_TAG;
      quad([[x0, y0, fz], [x1, y0, fz], [x1, y1, fz], [x0, y1, fz]], side.map((v) => v * CUT_FLOOR_SHADE), [0, 0, 1]);
      tag = index + 1;
    }
    column(dx, dy, height.get(`${dx},${dy}`) * HEIGHT, top, side,
      index === null ? null : under.building(index) * HEIGHT);
    spans.push([start, positions.length / 3 - start]);
  }
  /* A building drawn from its plan (city-look.js planFaces), standing on
     its ground `lift` (model units), its roof in palette colour `own`: walls with windows, its roof in steps
     a shade apart, cornices, the stone base and the door, as dressMesh
     dresses a building of boxes. */
  function planBuilding(building, index, lift, own) {
    const style = building.roof || "gabled";
    const wall = toward(plasterOf(model, building, index), ground, GROUND_BLEND.wall);
    const roofColour = toward(palette[own] || [0.6, 0.4, 0.3], ground, GROUND_BLEND.roof);
    const stone = toward(rgb(STONE), ground, GROUND_BLEND.stone);
    const colours = { wall, cap: wall.map((v) => v * 0.9), ledge: wall.map((v) => v * 0.8), base: stone, door: rgb(DOOR),
      window: PANE_RGB };
    const roughness = building.roughness ?? 0.5;
    planFaces(building, {
      style,
      ...planDress(under),
      emit(points, normal, kind, along) {
        const step = kind.startsWith("roof") ? Number(kind.slice(4)) : -1;
        let rgbColour = colours[kind] || wall;
        if (step >= 0) {
          // Each step a shade of its own, by its building and how rough.
          const shade = 1 + (voxelHash(index, step, 5) * 2 - 1) * TILE_JITTER * (0.5 + roughness);
          rgbColour = roofColour.map((v) => Math.min(1, v * shade * (1 + 0.04 * step)));
        }
        points.forEach(([x, y, z], i) => {
          positions.push(x * CELL, y * CELL, (lift + z) * HEIGHT);
          colors.push(...rgbColour);
          normals.push(...normal);
          tags.push(tag);
          if (along) facades.push(along[i], z / STOREY_UNITS, 1);
          else facades.push(0, 0, 0);
        });
      },
    });
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  geometry.setAttribute("color", colorAttribute);
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("facade", new THREE.Float32BufferAttribute(facades, 3));
  geometry.setAttribute("cutBuilding", new THREE.Float32BufferAttribute(tags, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { mesh: new THREE.Mesh(geometry, cityMaterial()), base: Float32Array.from(colors), spans, colorAttribute,
           heightOf: (dx, dy) => height.get(`${dx},${dy}`) };
}

/* planFaces' stone base, door and wall standoff for a building drawn from
   its plan, on the city's ground `under` (groundOf). */
function planDress(under) {
  return {
    base: { out: BASE_OUT / CELL, top: STREET + 0.9, bottom: under.placed ? -3 : 0 },
    door: { half: 0.22, out: DOOR_OUT / CELL, tall: STREET + DOOR_TALL, bottom: STREET + 1 / HEIGHT },
    // The walls stand off their outline, as a column's side does (a step
    // of the land under the building can end on that outline), and twice
    // as far: its own floor cells' sides stand SIDE_OUT out, under them.
    // The whole outline moved, corners mitred: each face pushed out on
    // its own opened a slit at every corner.
    wallOut: (2 * SIDE_OUT) / CELL,
  };
}

/* Plan-drawn `building`'s faces alone (on its ground `lift`, model units),
   positions only, as cityMesh draws them: the shape the line round it
   follows (outlineOf). */
function planGeometry(building, lift, under) {
  const positions = [];
  planFaces(building, {
    style: building.roof || "gabled",
    ...planDress(under),
    emit(points) {
      for (const [x, y, z] of points) positions.push(x * CELL, y * CELL, (lift + z) * HEIGHT);
    },
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

/* A flat `color` drawn `shift` [x, y] of the picture's pixels off where the
   mesh falls on screen, tested for depth `toward` (scene units, times the
   city's scale) nearer the camera than it stands: one copy of a building's
   silhouette for the line round it (outlineOf). */
function shiftedMaterial(color, shift, toward, stencil) {
  const uniforms = { uShift: { value: new THREE.Vector2() }, uToward: { value: toward }, uColor: { value: new THREE.Color(color) } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `uniform vec2 uShift;
uniform float uToward;
void main() {
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  view.z += uToward;
  gl_Position = projectionMatrix * view;
  gl_Position.xy += uShift * gl_Position.w;
}`,
    fragmentShader: `uniform vec3 uColor;
void main() { gl_FragColor = vec4(uColor, 1.0); }`,
    side: THREE.DoubleSide, depthWrite: false, ...stencil,
  });
  // The shift in clip space, from the size of what is drawn into.
  material.shiftBy = (renderer, scale) => {
    const target = renderer.getRenderTarget();
    // A picture drawn finer than its coarse grid (core/gfx.js supersampleFor)
    // still shifts by coarse pixels.
    const per = target?.texture.userData.supersample || 1;
    const size = target ? new THREE.Vector2(target.width / per, target.height / per) : renderer.getDrawingBufferSize(new THREE.Vector2());
    uniforms.uShift.value.set((2 * shift[0]) / size.x, (2 * shift[1]) / size.y);
    uniforms.uToward.value = toward * scale;
  };
  return material;
}

/* The open yard of every lot (what its building's plan leaves of it,
   fit_lots.yards) walked as part of the nearest street: each such cell
   given to `stretchAt` (cell key -> street room) by the street it is
   fewest steps from through open yard. Belonging to no street, a yard
   looked like open ground and stopped the walker like a wall (user,
   2026-12-04: "lots of invisible walls"). A courtyard shut in by its
   building reaches no street and stays out. Only walking and the pointer
   see it: a street's own outline (cellsOfStretch) keeps to the street. */
function yardsToStreets(model, stretchAt) {
  const open = new Set(model.open || []);
  const lots = new Set();
  for (const b of model.buildings || []) {
    const [x0, y0, x1, y1] = b.rect || [0, 0, 0, 0];
    for (let x = x0; x < x1; x += 1) for (let y = y0; y < y1; y += 1) lots.add(`${x},${y}`);
  }
  const yard = new Set(model.columns
    .filter(([dx, dy, , owner, colour]) => !owner && open.has(colour) && lots.has(`${dx},${dy}`))
    .map(([dx, dy]) => `${dx},${dy}`));
  const queue = [...stretchAt.keys()];
  for (let i = 0; i < queue.length; i += 1) {
    const [x, y] = queue[i].split(",").map(Number);
    const room = stretchAt.get(queue[i]);
    for (const next of [`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`]) {
      if (stretchAt.has(next) || !yard.has(next)) continue;
      stretchAt.set(next, room);
      queue.push(next);
    }
  }
}

/* Whole-pixel shifts on a ring `r` pixels round: every [x, y] more than
   r - 1 and at most r from none. Copies of a solid shape shifted by these
   cover all of it grown by r. */
function ringOffsets(r) {
  const out = [];
  for (let x = -r; x <= r; x += 1) {
    for (let y = -r; y <= r; y += 1) {
      const far = Math.hypot(x, y);
      if (far > r - 1 && far <= r) out.push([x, y]);
    }
  }
  return out;
}

// The cutaway shaders with windows on the walls (city-look.js withWindows);
// a mesh with no `facade` (roofs, trim) has none.
const [WINDOW_VERTEX, WINDOW_FRAGMENT] = withWindows(CITY_VERTEX, CITY_FRAGMENT);

function cityMaterial() {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: WINDOW_VERTEX, fragmentShader: WINDOW_FRAGMENT,
    uniforms: { uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 }, ...cityCut, ...cellCut },
    side: THREE.DoubleSide,
  });
}

/* Tags every vertex of `out` not tagged yet with `tag` (cellCut). */
function tagTo(out, tag) {
  while (out.tags.length < out.positions.length / 3) out.tags.push(tag);
}

function meshOf(out) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(out.colors, 3);
  geometry.setAttribute("color", colorAttribute);
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
  if (out.tags) {
    tagTo(out, 0);
    geometry.setAttribute("cutBuilding", new THREE.Float32BufferAttribute(out.tags, 1));
  }
  return { mesh: new THREE.Mesh(geometry, cityMaterial()), colorAttribute, base: Float32Array.from(out.colors) };
}

/* What dresses the buildings, as two meshes: their roofs (one span of
   vertices each, so the building at the door can be lifted) and their trim
   -- a stone base, the door on its street, a parapet round an adobe roof,
   merlons on a crenellated one. Nothing else: bands and cornices along
   every wall drew the city over in lines (user, 2026-12-01), and windows
   were a pixel each at its zoom. */
function dressMesh(model, under, heightOf) {
  const palette = model.palette.map(rgb);
  const ground = palette[(model.open || [0])[0]] || [0.8, 0.75, 0.6];
  const roofColour = new Map();
  for (const [, , , owner, colour] of model.columns) {
    const index = buildingIndex(owner);
    if (index !== null && !roofColour.has(index)) roofColour.set(index, palette[colour] || [1, 0, 1]);
  }
  const roofs = { positions: [], colors: [], normals: [], tags: [] };
  const roofSpans = new Map();
  const trim = { positions: [], colors: [], normals: [], tags: [] };
  const stone = toward(rgb(STONE), ground, GROUND_BLEND.stone), door = rgb(DOOR);
  const street = 0.8 * HEIGHT;
  (model.buildings || []).forEach((b, index) => {
    // Drawn from its plan, whole, with the city's columns (cityMesh).
    if (fromPlan(b)) return;
    const [rx0, ry0, rx1, ry1] = b.rect;
    const X0 = rx0 * CELL, Y0 = ry0 * CELL, X1 = rx1 * CELL, Y1 = ry1 * CELL;
    // Everything of this building is built from nought and then raised onto
    // its ground (groundOf).
    tagTo(roofs, 0);
    tagTo(trim, 0);
    const roofsFrom = roofs.positions.length / 3, trimFrom = trim.positions.length / 3;
    dressBuilding(b, index, X0, Y0, X1, Y1, rx0, ry0, rx1, ry1);
    raise(roofs, roofsFrom, under.building(index) * HEIGHT);
    raise(trim, trimFrom, under.building(index) * HEIGHT);
    tagTo(roofs, index + 1);
    tagTo(trim, index + 1);
  });
  function dressBuilding(b, index, X0, Y0, X1, Y1, rx0, ry0, rx1, ry1) {
    const style = b.roof || "gabled";
    const wall = toward(plasterOf(model, b, index), ground, GROUND_BLEND.wall);
    // Each part's roof, in steps over eaves a little out from its walls, and
    // a cornice at its eaves; a part a taller one rises through is a flat
    // terrace round it.
    const start = roofs.positions.length / 3;
    const roughness = b.roughness ?? 0.5;
    const parts = partsOf(b);
    const ledge = wall.map((v) => v * 0.8);
    for (const part of parts) {
      // A megastructure's slope is its stepped columns, with no roof or ledge.
      if (part.rise?.length) continue;
      const [px0, py0, px1, py1] = part.rect.map((v) => v * CELL);
      const eaves = Math.max(1, part.storeys || 1) * STOREY_UNITS * HEIGHT;
      const overtopped = parts.some((other) => other !== part && other.storeys > part.storeys
        && other.rect[0] < part.rect[2] && other.rect[2] > part.rect[0]
        && other.rect[1] < part.rect[3] && other.rect[3] > part.rect[1]);
      // A side against a taller part's wall reaches no further than its own
      // wall: its eaves ran into that wall, and roof tiles and wall
      // flickered in each other there on zooming (user, 2026-12-02).
      const { reach, still } = roofSides(index, part, parts, eaves);
      cornice(index, part, eaves, ledge);
      if (!overtopped) {
        steppedRoof(roofs, part.roof || style,
          [px0 - reach("w", EAVES), py0 - reach("n", EAVES), px1 + reach("e", EAVES), py1 + reach("s", EAVES)],
          eaves + ROOF_LIFT, toward(roofColour.get(index) || [0.6, 0.4, 0.3], ground, GROUND_BLEND.roof), roughness,
          still);
      }
    }
    if (roofs.positions.length / 3 > start) roofSpans.set(index, [start, roofs.positions.length / 3 - start]);
    // A stone base round the foot.
    // On a slope (placed on the map) it runs on down past the ground, so a
    // building on the middle of its cells' heights never stands on air.
    addBox(trim, [X0 - BASE_OUT, Y0 - BASE_OUT, under.placed ? -3 * HEIGHT : 0],
      [X1 + BASE_OUT, Y1 + BASE_OUT, street + 0.9 * HEIGHT], stone);
    // The tallest part's top carries a parapet or battlements.
    if (!parts[parts.length - 1].rise?.length) dressTop(b, index, style, wall, roughness, parts[parts.length - 1]);
    dressDoor(b, X0, Y0, X1, Y1, rx0, ry0, rx1, ry1);
  }
  /* A part's cornice: a band CORNICE_OUT out from its walls at its eaves,
     along every side the wall shows over (the cell outside stands lower
     than the band's foot), its outer corners closed and run on into a
     taller wall it meets. Only outside the walls: drawn as one slab over the
     part, its top lay level with the building's own top, and where no roof
     covered that -- an adobe roof, whose top is lumped up and down round
     the eaves, and the terrace round a taller part -- the two flickered
     through each other in patches the shape of cells (user, 2026-12-02). */
  /* How far a part's roof reaches past each side of it (w, n, e, s), as
     `reach(side, by)` -- `by` out where the wall stands clear -- and the
     sides whose eaves keep to that line (`still`, steppedRoof). A side
     against a taller part's wall stops short of its own wall: its eaves ran
     into that wall, and roof tiles and wall flickered in each other there on
     zooming (user, 2026-12-02). A side with anything as tall as its eaves
     beside it -- a row house's party wall, another part of the same
     building -- has no overhang: the two roofs, each over the other by
     EAVES at the same height, flickered through each other. */
  function roofSides(index, part, parts, eaves) {
    const against = againstTaller(part, parts);
    const open = openBeside(index, eaves);
    const [x0, y0, x1, y1] = part.rect;
    const blocked = (a0, a1, at) => { for (let a = a0; a < a1; a += 1) if (!at(a)) return true; return false; };
    const shared = {
      w: blocked(y0, y1, (y) => open(x0 - 1, y)), e: blocked(y0, y1, (y) => open(x1, y)),
      n: blocked(x0, x1, (x) => open(x, y0 - 1)), s: blocked(x0, x1, (x) => open(x, y1)),
    };
    const still = Object.fromEntries(Object.keys(shared).map((side) => [side, shared[side] || against[side]]));
    const reach = (side, by) => {
      if (against[side]) return -CLEAR_OF_WALL;
      return shared[side] ? 0 : by;
    };
    return { reach, still };
  }
  /* A cell's top over building `index`'s ground, in world units, as drawn. */
  function topOver(index) {
    const lift = under.building(index);
    return (x, y) => {
      const h = heightOf(x, y);
      return h === undefined ? -Infinity : (h - lift) * HEIGHT;
    };
  }
  /* Whether a cell stands lower than the foot of the cornice of a part
     with eaves `eaves`: a wall there shows over it. An adobe roof's lumps
     (ADOBE_WANDER) stay above that foot, so a part beside one as tall is
     never open. */
  function openBeside(index, eaves) {
    const rel = topOver(index);
    const foot = eaves - CORNICE_TALL * STOREY_UNITS * HEIGHT;
    return (x, y) => rel(x, y) < foot;
  }
  function cornice(index, part, eaves, colour) {
    const out = CORNICE_OUT * CELL;
    const foot = eaves - CORNICE_TALL * STOREY_UNITS * HEIGHT;
    const rel = topOver(index);
    const open = openBeside(index, eaves);
    const above = (x, y) => rel(x, y) > eaves + ROOF_LIFT;
    const [rx0, ry0, rx1, ry1] = part.rect;
    // Each side: its cells (t along it) as [inside, outside], the band
    // across it, and whether its runs close the corners (north and south
    // do, so no corner is drawn twice).
    const sides = [
      { alongX: true, from: rx0, to: rx1, inside: (t) => [t, ry0], outside: (t) => [t, ry0 - 1], band: [ry0 * CELL - out, ry0 * CELL], corners: true },
      { alongX: true, from: rx0, to: rx1, inside: (t) => [t, ry1 - 1], outside: (t) => [t, ry1], band: [ry1 * CELL, ry1 * CELL + out], corners: true },
      { alongX: false, from: ry0, to: ry1, inside: (t) => [rx0, t], outside: (t) => [rx0 - 1, t], band: [rx0 * CELL - out, rx0 * CELL], corners: false },
      { alongX: false, from: ry0, to: ry1, inside: (t) => [rx1 - 1, t], outside: (t) => [rx1, t], band: [rx1 * CELL, rx1 * CELL + out], corners: false },
    ];
    for (const side of sides) {
      // How far a run reaches past its end cell `t` (`way` -1 or 1): round
      // an outer corner, or into a taller wall; else it stops at the cell.
      const past = (t, way) => {
        const [ix, iy] = side.inside(t), [ox, oy] = side.outside(t);
        const [sx, sy] = side.alongX ? [way, 0] : [0, way];
        if (side.corners && open(ix + sx, iy + sy)) return out;
        return above(ox + sx, oy + sy) ? out : 0;
      };
      let t = side.from;
      while (t < side.to) {
        if (!open(...side.outside(t))) { t += 1; continue; }
        const start = t;
        while (t < side.to && open(...side.outside(t))) t += 1;
        const a0 = start * CELL - past(start, -1), a1 = t * CELL + past(t - 1, 1);
        const [b0, b1] = side.band;
        if (side.alongX) addBox(trim, [a0, b0, foot], [a1, b1, eaves], colour);
        else addBox(trim, [b0, a0, foot], [b1, a1, eaves], colour);
      }
    }
  }
  function dressTop(b, index, style, wall, roughness, tallest) {
    const [rx0, ry0, rx1, ry1] = tallest.rect;
    const X0 = rx0 * CELL, Y0 = ry0 * CELL, X1 = rx1 * CELL, Y1 = ry1 * CELL;
    const top = Math.max(1, tallest.storeys || 1) * STOREY_UNITS * HEIGHT;
    // An adobe roof's parapet, on top of the walls, a shade darker.
    if (style === "flat") {
      // A cell of parapet at a time, standing on the roof's own lumps
      // (adobeWander), each its own height.
      const rim = wall.map((v) => v * 0.82);
      const piece = (cx, cy, box0, box1) => {
        const z0 = top + adobeWander(cx, cy, roughness);
        const tall = PARAPET_TALL * (1 + noise(cx * NOISE_SCALE, cy * NOISE_SCALE, 37) * 0.35 * roughness);
        addBox(trim, [box0[0], box0[1], z0], [box1[0], box1[1], z0 + tall], rim);
      };
      for (let cx = rx0; cx < rx1; cx += 1) {
        piece(cx, ry0, [cx * CELL, Y0], [(cx + 1) * CELL, Y0 + PARAPET]);
        piece(cx, ry1 - 1, [cx * CELL, Y1 - PARAPET], [(cx + 1) * CELL, Y1]);
      }
      for (let cy = ry0; cy < ry1; cy += 1) {
        piece(rx0, cy, [X0, Math.max(cy * CELL, Y0 + PARAPET)], [X0 + PARAPET, Math.min((cy + 1) * CELL, Y1 - PARAPET)]);
        piece(rx1 - 1, cy, [X1 - PARAPET, Math.max(cy * CELL, Y0 + PARAPET)], [X1, Math.min((cy + 1) * CELL, Y1 - PARAPET)]);
      }
    }
    if (style === "crenellated") {
      const tooth = CELL * 0.4;
      const teeth = (a, b, fixed, alongX) => {
        for (let t = a + tooth / 2; t + tooth <= b; t += tooth * 2) {
          if (alongX) addBox(trim, [t, fixed - 3, top], [t + tooth, fixed + 3, top + 0.9 * HEIGHT], stone);
          else addBox(trim, [fixed - 3, t, top], [fixed + 3, t + tooth, top + 0.9 * HEIGHT], stone);
        }
      };
      teeth(X0, X1, Y0, true); teeth(X0, X1, Y1, true); teeth(Y0, Y1, X0, false); teeth(Y0, Y1, X1, false);
    }
  }
  function dressDoor(b, X0, Y0, X1, Y1, rx0, ry0, rx1, ry1) {
    // The door, on the wall facing the street cell it opens onto.
    const [ddx, ddy] = b.door || [];
    if (ddx !== undefined) {
      const half = CELL * 0.22, tall = street + DOOR_TALL * HEIGHT;
      let doorAt = null;
      if (ddy < ry0) doorAt = ["y", Y0, -1, (ddx + 0.5) * CELL];
      else if (ddy >= ry1) doorAt = ["y", Y1, 1, (ddx + 0.5) * CELL];
      else if (ddx < rx0) doorAt = ["x", X0, -1, (ddy + 0.5) * CELL];
      else if (ddx >= rx1) doorAt = ["x", X1, 1, (ddy + 0.5) * CELL];
      if (doorAt) {
        const [axis, wallAt, out, mid] = doorAt;
        // From inside the base, so its foot is not level with anything.
        const a = wallAt - out * 2, b2 = wallAt + out * DOOR_OUT;
        if (axis === "y") addBox(trim, [mid - half, Math.min(a, b2), street + 1], [mid + half, Math.max(a, b2), tall], door);
        else addBox(trim, [Math.min(a, b2), mid - half, street + 1], [Math.max(a, b2), mid + half, tall], door);
      }
    }
  }
  const roof = meshOf(roofs);
  return { roofs: roof.mesh, roofColors: roof.colorAttribute, roofBase: roof.base, roofSpans, trim: meshOf(trim).mesh };
}

export function createCityScene() {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  scene.add(group);
  // The city mesh and what it knows of each cell, built once per model.
  let built = null;
  let data = null;
  let fighting = false;
  let pin = null;
  // The columns recoloured by the last render, to put back on the next.
  let painted = [];
  // The buildings whose roofs are lifted (the one at the door, the one
  // under the pointer).
  let liftedRoofs = [];
  // The building under the pointer (hover), lifted HOVER_LIFT toward white.
  let hovered = null;
  // A walk to a door picked on the map (walkToDoorUnder): the cell middles
  // still to reach, and how long the walker has stood blocked on it.
  let route = null;
  let routeStuck = 0;
  let here = null;
  // The stretch drawn round: the one under the player's feet.
  let lit = null;
  // The building lifted toward white: the one whose door Enter goes through.
  let door = null;
  // The line round the lit stretch.
  let outline = null;
  // The white rings round the lit buildings (ringBuildings).
  let rings = null;
  // The figures of the player's own dead lying on the streets (bodyMarks).
  let bodies = [];
  // The people on the city's streets (setPeople) and their figures.
  let people = [];
  let crowdMesh = null;
  // The people in the player's fight (person.fighting), stood round the
  // player rather than on their street: [{figure, h}] (placeFighters).
  let fighters = [];
  // The player's companions (person.follows), walking the player's path at
  // their heels: [{figure, d}], d their place and facing (markers/follow.js),
  // kept by uid in `partyAt` so a redraw of the crowd never moves them.
  let party = [];
  const partyAt = new Map();
  const partyTrail = createTrail();
  let partyStepAt = null;
  let figureScale = 1;
  // Where the player stands, in cells, and the room that was under them.
  let walker = null;
  // Where the city stands on the world map ({originX, originY, groundAt}),
  // or null for the city drawn on its own (setPlacement).
  let placement = null;
  let pinShown = true;
  let lastRoom = null;
  // Streets the walker stepped onto that the server has not yet put the
  // player on, oldest first (walk, placeWalker).
  let trail = [];
  // The world camera the city is seen through (setView), or null.
  let view = null;

  function prepare(model) {
    if (built?.model === model && built.placement === placement) return built;
    if (built) {
      for (const mesh of [built.mesh, built.dress.roofs, built.dress.trim]) {
        group.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
    const under = groundOf(model, placement);
    const made = cityMesh(model, under);
    const dress = dressMesh(model, under, made.heightOf);
    // On the world map a cell is one world unit, at the city's corner, its
    // ground the world's (a uniform scale: heights are drawn against a cell
    // as the world map draws them, city-look.js).
    if (placement) {
      group.scale.setScalar(1 / CELL);
      group.position.set(placement.originX, placement.originY, under.base);
    } else {
      group.scale.setScalar(1);
      group.position.set(0, 0, 0);
    }
    // Which column stands on each cell, and which building it is part of.
    const columnAt = new Map();
    const buildingAt = new Map();
    const columnsOfBuilding = new Map();
    // The cells of the ground (isGround), which hide nobody (occluders).
    const ground = new Set();
    model.columns.forEach(([dx, dy, h, owner], index) => {
      columnAt.set(`${dx},${dy}`, index);
      const match = /^b(\d+)$/.exec(owner || "");
      if (!match && isGround(h)) ground.add(`${dx},${dy}`);
      if (match) {
        const b = Number(match[1]);
        buildingAt.set(`${dx},${dy}`, b);
        if (!columnsOfBuilding.has(b)) columnsOfBuilding.set(b, []);
        columnsOfBuilding.get(b).push(index);
      }
    });
    // Each stretch's room, by cell, and its cells and columns.
    const stretchAt = new Map();
    const columnsOfStretch = new Map();
    const cellsOfStretch = new Map();
    for (const [dy, dx0, dx1, index] of model.stretch_runs || []) {
      const room = model.stretches[index]?.room;
      if (!room) continue;
      if (!columnsOfStretch.has(room)) { columnsOfStretch.set(room, []); cellsOfStretch.set(room, []); }
      for (let dx = dx0; dx < dx1; dx += 1) {
        stretchAt.set(`${dx},${dy}`, room);
        cellsOfStretch.get(room).push([dx, dy]);
        const column = columnAt.get(`${dx},${dy}`);
        if (column !== undefined) columnsOfStretch.get(room).push(column);
      }
    }
    yardsToStreets(model, stretchAt);
    const buildingOfRoom = new Map();
    const buildingOfSection = new Map();
    (model.buildings || []).forEach((b, index) => {
      if (!b.room) return;
      buildingOfRoom.set(b.room, index);
      buildingOfSection.set(sectionOf(b.room), index);
    });
    const stretchOf = new Map((model.stretches || []).map((s) => [s.room, s]));
    // As drawn: a building to its eaves (cityMesh), for the pointer's pick.
    const heightAt = new Map(model.columns.map(([dx, dy]) => [`${dx},${dy}`, made.heightOf(dx, dy)]));
    // The cells walked on: street and yard (large_model.grid_model `open`).
    const open = new Set(model.open || []);
    const walkable = new Set(model.columns.filter(([, , , , colour]) => open.has(colour))
      .map(([dx, dy]) => `${dx},${dy}`));
    built = { model, placement, under, ...made, dress, heightAt, walkable, buildingAt, ground, columnsOfBuilding, stretchAt, columnsOfStretch, cellsOfStretch,
              buildingOfRoom, buildingOfSection, stretchOf };
    group.add(built.mesh, dress.roofs, dress.trim);
    painted = [];
    liftedRoofs = [];
    lit = null;
    door = null;
    hovered = null;
    route = null;
    removeOutline();
    removeRings();
    return built;
  }

  function paint(columns, color) {
    const [r, g, b] = rgbOf(color);
    const array = built.colorAttribute.array;
    for (const column of columns) {
      const [start, count] = built.spans[column];
      for (let v = start; v < start + count; v += 1) {
        array[v * 3] = r; array[v * 3 + 1] = g; array[v * 3 + 2] = b;
      }
      painted.push(column);
    }
  }

  function unpaint() {
    const array = built.colorAttribute.array;
    for (const column of painted) {
      const [start, count] = built.spans[column];
      array.set(built.base.subarray(start * 3, (start + count) * 3), start * 3);
    }
    painted = [];
    for (const index of liftedRoofs) {
      const [start, count] = built.dress.roofSpans.get(index);
      built.dress.roofColors.array.set(built.dress.roofBase.subarray(start * 3, (start + count) * 3), start * 3);
      built.dress.roofColors.needsUpdate = true;
    }
    liftedRoofs = [];
  }

  /* A building's walls and roof pushed `amount` of the way toward white. */
  function liftBuilding(index, amount) {
    lift(built.columnsOfBuilding.get(index) || [], amount);
    // Its roof too, which is most of what is seen of it from above.
    const span = built.dress.roofSpans.get(index);
    if (!span) return;
    const [start, count] = span;
    const array = built.dress.roofColors.array, base = built.dress.roofBase;
    for (let i = start * 3; i < (start + count) * 3; i += 1) array[i] = base[i] + (1 - base[i]) * amount;
    built.dress.roofColors.needsUpdate = true;
    liftedRoofs.push(index);
  }

  /* Every column back in its own colour, then the door's building and the
     one under the pointer lifted. */
  function relight() {
    unpaint();
    if (door !== null) liftBuilding(door, DOOR_LIFT);
    if (hovered !== null && hovered !== door) liftBuilding(hovered, HOVER_LIFT);
    built.colorAttribute.needsUpdate = true;
    ringBuildings([door, hovered]);
  }

  function columnsOf(room) {
    const stretch = built.columnsOfStretch.get(room);
    if (stretch) return stretch;
    const index = built.buildingOfRoom.get(room);
    return index === undefined ? [] : built.columnsOfBuilding.get(index) || [];
  }

  function middleOf(room) {
    const s = built.stretchOf.get(room);
    if (s) return s.middle;
    const index = built.buildingOfRoom.get(room);
    if (index === undefined) return null;
    const [x0, y0, x1, y1] = built.model.buildings[index].rect;
    return [(x0 + x1) / 2, (y0 + y1) / 2];
  }

  function addPin(x, y) {
    const geometry = new THREE.CylinderGeometry(MARKER_WIDTH, CELL * 0.06, MARKER, 6);
    geometry.rotateX(Math.PI / 2);
    // Opaque, its tip on the street, and hidden by a building in front of it
    // like anything else standing in the street (user, 2026-12-01).
    pin = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: PLAYER }));
    pin.position.set(x * CELL, y * CELL, STREET * HEIGHT + floorAt(x, y) + MARKER / 2);
    pin.visible = pinShown;
    group.add(pin);
  }

  function removePin() {
    if (!pin) return;
    group.remove(pin);
    pin.geometry.dispose();
    pin.material.dispose();
    pin = null;
  }

  /* Draws the city with the player at `view.current_room`. Returns where to
     frame, as floorplan.scene.js does, or null when the model is missing. */
  function render(view, model) {
    data = view;
    if (!model) return null;
    prepare(model);
    removePin();
    here = view.current_room.uid;
    placeWalker();
    lastRoom = here;
    light(walker ? roomAt_(walker.x, walker.y) || here : here);
    const middle = walker ? [walker.x, walker.y] : middleOf(here);
    if (!middle) return { x: 0, y: 0 };
    addPin(middle[0], middle[1]);
    drawPeople();
    aimCut();
    const span = FRAME * CELL;
    return { x: middle[0] * CELL, y: middle[1] * CELL, size: { x: span, y: span, z: HEIGHT * 6 } };
  }

  /* The people on the city's streets, each a figure in their outfit
     (people.js) on a cell of the street they are on: which cell, where in
     it and which way they face all from their uid, so they stand still
     between draws. A person's street is all the server knows of where they
     are (game/people_map.py). */
  // Each person's figure, built once (geometry by look and pose) and kept:
  // rebuilding every figure on every street crossing stalled the page for
  // half a second. What was last drawn, so a redraw with nothing changed
  // does nothing.
  const figureGeometry = new Map();
  let drawnFor = null;
  let fillMaterial = null;
  let edgeMaterial = null;

  function figureOf(person, turn) {
    const key = JSON.stringify([person.uid, person.outfit, Boolean(person.hostile), Boolean(person.down), Boolean(person.bones), Boolean(person.creature), turn]);
    if (!figureGeometry.has(key)) {
      const out = figureBuffers();
      // Built at its own origin, so setZoom can grow it about its feet.
      addFigure(out, figureVoxels(person.outfit, { uid: person.uid, hostile: person.hostile, down: person.down, bones: person.bones, creature: person.creature }), {
        x: 0, y: 0, z: 0, size: PERSON_VOXEL, turn,
      });
      const fill = new THREE.BufferGeometry();
      fill.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
      fill.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
      fill.setAttribute("color", new THREE.Float32BufferAttribute(out.colors, 3));
      const shell = new THREE.BufferGeometry();
      shell.setAttribute("position", new THREE.Float32BufferAttribute(out.outline, 3));
      figureGeometry.set(key, { fill, shell });
    }
    return figureGeometry.get(key);
  }

  function drawPeople() {
    if (drawnFor && drawnFor.built === built && drawnFor.people === people && drawnFor.walker === Boolean(walker)) {
      placeFighters();
      return;
    }
    removeCrowd();
    drawnFor = { built, people, walker: Boolean(walker) };
    bodies = [];
    if (!built || !people.length) return;
    crowdMesh = new THREE.Group();
    fillMaterial ||= new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
      uniforms: { uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 } },
      side: THREE.DoubleSide,
    });
    edgeMaterial ||= new THREE.MeshBasicMaterial({ color: FIGURE_OUTLINE, side: THREE.BackSide });
    for (const person of people) {
      let h = 2166136261;
      for (const ch of person.uid || "") h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      h >>>= 0;
      if (walker && !person.fighting && !person.down && Number.isInteger(person.follows)) {
        const { fill, shell } = figureOf(person, 0);
        const figure = new THREE.Group();
        figure.add(new THREE.Mesh(fill, fillMaterial), new THREE.Mesh(shell, edgeMaterial));
        figure.scale.setScalar(figureScale);
        figure.userData.person = person;
        // A companion first seen stands on the player's spot and falls in behind.
        const d = partyAt.get(person.uid) || { x: walker.x, y: walker.y, facing: DEFAULT_FACING };
        Object.assign(d, { follows: person.follows, flies: Boolean(person.flies), phase: (h % 97) / 97 });
        partyAt.set(person.uid, d);
        party.push({ figure, d });
        crowdMesh.add(figure);
        continue;
      }
      if (person.fighting && walker) {
        const { fill, shell } = figureOf(person, 0);
        const figure = new THREE.Group();
        figure.add(new THREE.Mesh(fill, fillMaterial), new THREE.Mesh(shell, edgeMaterial));
        figure.scale.setScalar(figureScale);
        figure.userData.person = person;
        fighters.push({ figure, h });
        crowdMesh.add(figure);
        continue;
      }
      const cells = built.cellsOfStretch.get(person.room);
      if (!cells?.length) continue;
      // Somebody who fell on a street lies on that very spot (person.cell);
      // anybody else on a cell of their street their uid picks.
      const [cx, cy] = person.cell ? person.cell.map(Math.floor) : cells[h % cells.length];
      const [px, py] = person.cell ? person.cell
        : [cx + 0.25 + ((h >>> 8) % 50) / 100, cy + 0.25 + ((h >>> 16) % 50) / 100];
      const { fill, shell } = figureOf(person, ((h >>> 4) % 8) * (Math.PI / 4));
      const figure = new THREE.Group();
      figure.add(new THREE.Mesh(fill, fillMaterial), new THREE.Mesh(shell, edgeMaterial));
      figure.position.set(px * CELL, py * CELL, STREET * HEIGHT + floorAt(cx, cy));
      figure.scale.setScalar(figureScale);
      figure.userData.person = person;
      crowdMesh.add(figure);
      // One of the player's own dead: the map hangs a skull over it (bodyMarks).
      if (person.mine) bodies.push(figure);
    }
    // A companion who left the company starts afresh if they join again.
    for (const uid of [...partyAt.keys()]) if (!party.some(({ figure }) => figure.userData.person.uid === uid)) partyAt.delete(uid);
    // After the line round the street (drawOutline): a figure on it, above
    // all one lying there, covers the line rather than the line it.
    crowdMesh.traverse((part) => { if (part.isMesh) part.renderOrder = OUTLINE_ORDER + 1; });
    group.add(crowdMesh);
    placeFighters();
    placeParty();
  }

  /* Walks the player's companions on after them by the time since the last
     call (`now`, ms), turned gradually the way they go and, stopped, the way
     the player faces (`facing`, radians from +x); a flyer hovers, bobbing.
     True while any of them still moves, so the frames keep coming. */
  function stepParty(now, facing = DEFAULT_FACING) {
    if (!walker || !party.length) { partyStepAt = null; return false; }
    const dt = partyStepAt === null ? 0 : Math.min(now - partyStepAt, 100) / 1000;
    partyStepAt = now;
    partyTrail.record(walker);
    let moving = false;
    for (const { d } of party) {
      if (stepPerson(d, partyTrail, walker, facing, partyWidth(), dt)) moving = true;
      if (d.flies) moving = true;
    }
    placeParty(now);
    return moving;
  }

  /* A companion's figure across, in cells: what their places behind the
     player are measured in (follow.js followSpot). */
  function partyWidth() {
    return (8 * PERSON_VOXEL * figureScale) / CELL;
  }

  /* The companions' figures where stepParty has them. */
  function placeParty(now = performance.now()) {
    const tall = 16 * PERSON_VOXEL * figureScale;
    for (const { figure, d } of party) {
      figure.position.set(d.x * CELL, d.y * CELL,
        STREET * HEIGHT + floorAt(d.x, d.y) + hoverAt(d.flies, tall / 2, now / 1000, d.phase));
      // A figure faces -y unturned (people.js).
      figure.rotation.z = d.facing + Math.PI / 2;
    }
  }

  /* Stands the people in the player's fight round the player, facing them:
     spread round a ring FIGHT_RING cells out, each a little off their even
     share of it and a little nearer or farther (from their uid, so they keep
     their places between draws), on open ground and not on each other. */
  function placeFighters() {
    if (!walker || !fighters.length || !built) return;
    const share = (Math.PI * 2) / fighters.length;
    const start = (fighters[0].h % 360) * (Math.PI / 180);
    const taken = [];
    fighters.forEach(({ figure, h }, i) => {
      const wobble = (((h >>> 8) % 100) / 100 - 0.5) * share * 0.5;
      const reach = FIGHT_RING + ((h >>> 16) % 100) / 100 * FIGHT_RING_SPREAD;
      const [x, y] = fightSpot(start + i * share + wobble, reach, taken);
      taken.push([x, y]);
      figure.position.set(x * CELL, y * CELL, STREET * HEIGHT + floorAt(x, y));
      // A figure faces -y unturned (people.js): turned to face the player.
      figure.rotation.z = Math.atan2(walker.x - x, y - walker.y);
    });
  }

  /* A spot `reach` cells from the player at `angle`, or the nearest turn of
     it (either way round) or a shorter reach, that is open ground and clear
     of the spots already `taken`; the player's own spot when none is. */
  function fightSpot(angle, reach, taken) {
    for (const r of [reach, reach * 0.7, reach * 1.4, 0.55]) {
      for (let k = 0; k <= 8; k += 1) {
        const turn = angle + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.35;
        const x = walker.x + Math.cos(turn) * r, y = walker.y + Math.sin(turn) * r;
        if (!openAt(x, y)) continue;
        if (taken.some(([tx, ty]) => Math.hypot(tx - x, ty - y) < FIGHT_GAP)) continue;
        return [x, y];
      }
    }
    return [walker.x, walker.y];
  }

  /* Whether a figure's body may stand at (x, y): every corner of it on open
     ground (a street or yard cell). */
  function openAt(x, y) {
    for (const ox of [-BODY * 0.7, BODY * 0.7]) {
      for (const oy of [-BODY * 0.7, BODY * 0.7]) {
        if (!built.walkable.has(`${Math.floor(x + ox)},${Math.floor(y + oy)}`)) return false;
      }
    }
    return true;
  }

  /* Takes the figures off the map; their geometry and materials are kept
     for the next draw (figureOf). */
  function removeCrowd() {
    if (!crowdMesh) return;
    group.remove(crowdMesh);
    crowdMesh = null;
    fighters = [];
    party = [];
    bodies = [];
    drawnFor = null;
  }


  /* How many pixels a world unit is drawn at (the local camera's zoom): a
     figure zoomed out past FIGURE_MIN_PIXELS tall grows to stay that tall,
     about its feet, as the player's figure does on the world map. */
  function setZoom(pixelsPerWorldUnit) {
    const tall = 16 * PERSON_VOXEL * (pixelsPerWorldUnit || 1);
    const next = Math.min(FIGURE_MAX_GROWTH, Math.max(1, FIGURE_MIN_PIXELS / tall));
    if (Math.abs(next - figureScale) < 0.01) return;
    figureScale = next;
    for (const figure of crowdMesh?.children || []) figure.scale.setScalar(figureScale);
  }

  /* Centres the cut through the buildings (cityCut) on the player, in world
     units; none with nobody walking the streets. */
  function aimCut() {
    // On the world map too (user, 2026-12-02: "re-enable cutout in city
    // view"). Only while something stands between the camera and the
    // player (occluders; user, 2026-12-02): a building is cut whole cells
    // at a time (cellCut), anything else (the city wall) in the circle.
    // Without a view (the city drawn on its own) the circle cuts everything.
    const seen = walker && built && view ? occluders() : null;
    const hide = seen ? seen.buildings.slice(0, HIDDEN_MAX) : [];
    cellCut.uHidden.value = Array.from({ length: HIDDEN_MAX }, (_, i) => (i < hide.length ? hide[i] + 1 : 0));
    cellCut.uCutAny.value = view ? 0 : 1;
    if (!walker || !built || (view && !seen.buildings.length && !seen.other)) { cityCut.uCutRadius.value = 0; return; }
    group.updateMatrixWorld(true);
    const unit = group.scale.x * CELL;
    cellCut.uCellCutAt.value.set(walker.x, walker.y);
    cellCut.uCellCutReach.value = CELL_CUT_REACH;
    cellCut.uCellCutEdge.value = CELL_CUT_EDGE;
    cityCut.uCutFocus.value.set(walker.x * CELL, walker.y * CELL, STREET * HEIGHT + floorAt(walker.x, walker.y));
    group.localToWorld(cityCut.uCutFocus.value);
    cityCut.uCutRadius.value = !view || seen.other ? CUT_RADIUS * unit : 0;
    cityCut.uCutEdge.value = CUT_EDGE * unit;
    cityCut.uCutLift.value = CUT_LIFT * HEIGHT * group.scale.z;
  }

  /* What stands over the lines from the player's figure (its feet's
     height and its head's, its middle and either side) to the camera
     (`view`: its azimuth and its pitch above the ground), looked for
     OCCLUDE_REACH cells toward it: {buildings: indices, other: whether
     anything that is no building does}. */
  function occluders() {
    const toward = [Math.cos(view.azimuth), Math.sin(view.azimuth)];
    const across = [-toward[1], toward[0]];
    const rise = Math.tan(Math.min(view.pitch, Math.PI / 2 - 1e-3)) * CELL;
    const feet = STREET * HEIGHT + floorAt(walker.x, walker.y);
    const tall = 16 * PERSON_VOXEL * figureScale;
    const buildings = new Set();
    let other = false;
    for (const eye of [feet + tall * 0.25, feet + tall]) {
      for (const side of [-0.4, 0, 0.4]) {
        for (let s = 0.5; s <= OCCLUDE_REACH; s += 0.25) {
          const x = Math.floor(walker.x + across[0] * side + toward[0] * s);
          const y = Math.floor(walker.y + across[1] * side + toward[1] * s);
          if ((built.heightAt.get(`${x},${y}`) ?? 0) * HEIGHT <= eye + s * rise) continue;
          if (built.ground.has(`${x},${y}`)) continue;
          const index = built.buildingAt.get(`${x},${y}`);
          if (index === undefined) other = true;
          else buildings.add(index);
        }
      }
    }
    return { buildings: [...buildings], other };
  }

  /* The camera the city is seen through ({azimuth, pitch}, radians; the
     world map's), for what hides the player (aimCut). */
  function setView(azimuth, pitch) {
    view = { azimuth, pitch };
    aimCut();
  }

  /* How tall a person is drawn on the streets just now, in world units: the
     player's own figure on the map is drawn as tall (main.js walkerOnMap). */
  function personHeight() {
    return 16 * PERSON_VOXEL * figureScale * group.scale.z;
  }

  /* The people on the city's streets, by street (game/people_map.py). */
  function setPeople(list) {
    people = list || [];
    drawPeople();
  }

  /* Colours `room` -- the stretch under the player's feet -- in the here
     colour, and puts every other column back in its own. */
  function light(room) {
    const near = doorNear();
    const building = near ? built.buildingOfRoom.get(near.room) : null;
    if (room === lit && building === door) return;
    if (room !== lit) drawOutline(room);
    lit = room;
    door = building ?? null;
    relight();
  }

  /* Lights the building under the pointer (null: none). Whether that
     changed anything, so the caller redraws. */
  function hover(raycaster) {
    const index = raycaster ? roomUnder(raycaster)?.building ?? null : null;
    if (index === hovered || !built) return false;
    hovered = index;
    relight();
    return true;
  }

  /* A thick solid line round the stretch `room`, just above the paving,
     along every edge of it that meets anything else: a band OUTLINE_WIDTH
     wide on the inside of each such cell edge. Hidden by a building in front
     of it like the street under it. */
  function drawOutline(room) {
    removeOutline();
    const cells = room ? built.cellsOfStretch.get(room) : null;
    if (!cells) return;
    const geometry = ringGeometry(cells, (x, y) => STREET * HEIGHT + 0.5 + floorAt(x, y), OUTLINE_WIDTH,
      fighting ? hereColor(true) : OUTLINE_COLOR);
    // Pulled toward the camera to win over the paving under it, which also
    // won it over the low part of anybody standing or lying on it (user,
    // 2026-12-02: a downed foe under the fight's red line). So it keeps no
    // depth, and is drawn after the buildings (which still hide it) and
    // before the people (who are drawn over it).
    outline = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    }));
    outline.renderOrder = OUTLINE_ORDER;
    group.add(outline);
  }

  /* A thick solid line round `cells` ([x, y] cells), at height zAt(x, y): a
     band `w` wide on the inside of each cell edge that meets anything
     else, a black edge either side of it. */
  function ringGeometry(cells, zAt, w, color) {
    const inside = new Set(cells.map(([x, y]) => `${x},${y}`));
    let z = 0;
    const e = OUTLINE_EDGE;
    const line = new THREE.Color(color);
    const black = new THREE.Color(0x000000);
    const positions = [];
    const colors = [];
    const band = (x0, y0, x1, y1, c = line) => {
      positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
      for (let i = 0; i < 6; i++) colors.push(c.r, c.g, c.b);
    };
    const out = (dx, dy) => !inside.has(`${dx},${dy}`);
    for (const [x, y] of cells) {
      z = zAt(x, y);
      const x0 = x * CELL, x1 = (x + 1) * CELL, y0 = y * CELL, y1 = (y + 1) * CELL;
      const top = out(x, y - 1), bottom = out(x, y + 1), left = out(x - 1, y), right = out(x + 1, y);
      if (top) band(x0, y0, x1, y0 + w);
      if (bottom) band(x0, y1 - w, x1, y1);
      if (left) band(x0, y0, x0 + w, y1);
      if (right) band(x1 - w, y0, x1, y1);
      // A black edge either side of the line: one just outside the cells
      // (run on across an outer corner so the corner is closed) and one
      // along the line's inner side (stopping at the bands across it).
      const ix0 = left ? x0 + w : x0, ix1 = right ? x1 - w : x1;
      const iy0 = top ? y0 + w : y0, iy1 = bottom ? y1 - w : y1;
      if (top) {
        band(x0 - (left && out(x - 1, y - 1) ? e : 0), y0 - e, x1 + (right && out(x + 1, y - 1) ? e : 0), y0, black);
        band(ix0, y0 + w, ix1, y0 + w + e, black);
      }
      if (bottom) {
        band(x0 - (left && out(x - 1, y + 1) ? e : 0), y1, x1 + (right && out(x + 1, y + 1) ? e : 0), y1 + e, black);
        band(ix0, y1 - w - e, ix1, y1 - w, black);
      }
      if (left) {
        band(x0 - e, y0, x0, y1, black);
        band(x0 + w, iy0, x0 + w + e, iy1, black);
      }
      if (right) {
        band(x1, y0, x1 + e, y1, black);
        band(x1 - w - e, iy0, x1 - w, iy1, black);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return geometry;
  }

  /* A band `w` wide round the outside of `cells`, `gap` out from their
     edges, at height zAt(x, y) of the cell it runs beside, a black edge
     round its outside: a halo round a building's roofline. */
  function haloGeometry(cells, zAt, gap, w, color) {
    const inside = new Set(cells.map(([x, y]) => `${x},${y}`));
    const out = (x, y) => !inside.has(`${x},${y}`);
    const line = new THREE.Color(color);
    const black = new THREE.Color(0x000000);
    const e = OUTLINE_EDGE;
    const positions = [];
    const colors = [];
    let z = 0;
    const band = (x0, y0, x1, y1, c) => {
      positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
      for (let i = 0; i < 6; i++) colors.push(c.r, c.g, c.b);
    };
    for (const [x, y] of cells) {
      z = zAt(x, y);
      const x0 = x * CELL, x1 = (x + 1) * CELL, y0 = y * CELL, y1 = (y + 1) * CELL;
      // Run on round an outer corner, so the halo closes there.
      const far = gap + w + e;
      if (out(x, y - 1)) {
        const a = out(x - 1, y) ? x0 - far : x0, b = out(x + 1, y) ? x1 + far : x1;
        band(a, y0 - gap - w, b, y0 - gap, line); band(a, y0 - far, b, y0 - gap - w, black);
      }
      if (out(x, y + 1)) {
        const a = out(x - 1, y) ? x0 - far : x0, b = out(x + 1, y) ? x1 + far : x1;
        band(a, y1 + gap, b, y1 + gap + w, line); band(a, y1 + gap + w, b, y1 + far, black);
      }
      if (out(x - 1, y)) {
        const a = out(x, y - 1) ? y0 - far : y0, b = out(x, y + 1) ? y1 + far : y1;
        band(x0 - gap - w, a, x0 - gap, b, line); band(x0 - far, a, x0 - gap - w, b, black);
      }
      if (out(x + 1, y)) {
        const a = out(x, y - 1) ? y0 - far : y0, b = out(x, y + 1) ? y1 + far : y1;
        band(x1 + gap, a, x1 + gap + w, b, line); band(x1 + gap + w, a, x1 + far, b, black);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return geometry;
  }

  /* The cells a building stands on, and the height of its eaves (scene units). */
  function buildingCells(index) {
    const cells = [];
    let top = 0;
    for (const column of built.columnsOfBuilding.get(index) || []) {
      const [dx, dy] = built.model.columns[column];
      cells.push([dx, dy]);
      top = Math.max(top, (built.heightAt.get(`${dx},${dy}`) ?? 0) * HEIGHT);
    }
    return { cells, top };
  }

  /* A white ring round the lit buildings' eaves (relight), drawn over
     everything: a highlight that is always whole (user, 2026-12-02). */
  function ringBuildings(indexes) {
    removeRings();
    const shown = [...new Set(indexes.filter((index) => index !== null))];
    if (!shown.length) return;
    rings = new THREE.Group();
    for (const index of shown) {
      const building = built.model.buildings?.[index];
      if (fromPlan(building)) { rings.add(outlineOf(building, index)); continue; }
      const { cells, top } = buildingCells(index);
      if (!cells.length) continue;
      // Just outside its roofs' edges, at its eaves' height: seen round the
      // building, hidden by whatever stands in front of it (drawn over
      // everything, it showed through the buildings before it; user,
      // 2026-12-02). One height for the whole ring: at each cell's own, a
      // tower over a low wing broke it into pieces at different heights,
      // the lower ones hidden by the tower (user, 2026-12-04). And out past
      // whatever of the building is drawn beyond its cells (a plan's round
      // tower, its eaves), which hid stretches of it.
      const at = () => top + ROOF_LIFT;
      const gap = Math.max(EAVES, drawnPast(index, cells)) + 0.5;
      const ring = new THREE.Mesh(haloGeometry(cells, at, gap, BUILDING_RING_WIDTH, BUILDING_RING),
        new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, depthWrite: false }));
      ring.renderOrder = OUTLINE_ORDER + 2;
      rings.add(ring);
    }
    group.add(rings);
  }

  /* The line round the whole of plan-drawn `building` on screen
     (OUTLINE_PX): its own faces mark its pixels in the stencil
     (STENCIL_LIT, drawn over everything); then copies of it shifted every
     way by OUTLINE_PX pixels draw white, and by OUTLINE_PX +
     OUTLINE_EDGE_PX black, each only where nothing is marked yet and
     marking what it draws. So the line is an even band just outside the
     building's silhouette, hidden by whatever stands in front of it. */
  function outlineOf(building, index) {
    const geometry = planGeometry(building, built.under.building(index), built.under);
    const outline = new THREE.Group();
    const mask = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      colorWrite: false, depthTest: false, depthWrite: false, side: THREE.DoubleSide, stencilWrite: true,
      stencilRef: STENCIL_LIT, stencilWriteMask: STENCIL_BITS, stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    }));
    mask.renderOrder = OUTLINE_ORDER + 2;
    outline.add(mask);
    const outside = { stencilWrite: true, stencilRef: STENCIL_LINE, stencilFuncMask: STENCIL_BITS,
      stencilWriteMask: STENCIL_BITS, stencilFunc: THREE.GreaterStencilFunc, stencilZPass: THREE.ReplaceStencilOp };
    [[OUTLINE_PX, BUILDING_RING], [OUTLINE_PX + OUTLINE_EDGE_PX, 0x000000]].forEach(([r, color], i) => {
      for (const shift of ringOffsets(r)) {
        const material = shiftedMaterial(color, shift, OUTLINE_TOWARD, outside);
        const copy = new THREE.Mesh(geometry, material);
        copy.renderOrder = OUTLINE_ORDER + 3 + i;
        copy.onBeforeRender = (renderer) => material.shiftBy(renderer, group.scale.x);
        outline.add(copy);
      }
    });
    return outline;
  }

  /* How far building `index` is drawn past the box round its `cells`, at
     most, in scene units (0: not past it). */
  function drawnPast(index, cells) {
    const positions = built.mesh.geometry.getAttribute("position").array;
    const tags = built.mesh.geometry.getAttribute("cutBuilding").array;
    const x0 = Math.min(...cells.map(([x]) => x)) * CELL, x1 = (Math.max(...cells.map(([x]) => x)) + 1) * CELL;
    const y0 = Math.min(...cells.map(([, y]) => y)) * CELL, y1 = (Math.max(...cells.map(([, y]) => y)) + 1) * CELL;
    let past = 0;
    for (const column of built.columnsOfBuilding.get(index) || []) {
      const [start, count] = built.spans[column];
      for (let v = start; v < start + count; v += 1) {
        if (tags[v] !== index + 1) continue;
        const x = positions[3 * v], y = positions[3 * v + 1];
        past = Math.max(past, x0 - x, x - x1, y0 - y, y - y1);
      }
    }
    return past;
  }

  function removeRings() {
    if (!rings) return;
    group.remove(rings);
    rings.traverse((mesh) => { mesh.geometry?.dispose(); mesh.material?.dispose(); });
    rings = null;
  }

  /* What a building is called: its own name once it has one; else what it
     is, "(shop)"; else "?". */
  function buildingName(index) {
    const b = built.model.buildings?.[index];
    if (!b) return "?";
    const kind = (b.kind || "").trim();
    const named = (data?.rooms || []).find((room) => room.uid === b.room)?.name
      || (data?.neighbors || []).find((n) => n.room.uid === b.room)?.room.name || "";
    const plain = named && kind && named.trim().toLowerCase() === kind.toLowerCase();
    return named && !plain ? named : kind ? `(${kind})` : "?";
  }

  /* The building whose door the player stands at, as {name, x, y, z}: its
     name (buildingName) and the middle
     of its eaves in the frame the city's group is drawn in, for the name
     over it (poi-hud.js). Null when none is lit. */
  function litBuilding() {
    // Only the door's: one under the pointer is named by the hover tooltip.
    const index = door;
    if (index === null || index === undefined || !built) return null;
    const { cells, top } = buildingCells(index);
    if (!built.model.buildings?.[index] || !cells.length) return null;
    const name = buildingName(index);
    const mx = cells.reduce((sum, [x]) => sum + x + 0.5, 0) / cells.length;
    const my = cells.reduce((sum, [, y]) => sum + y + 0.5, 0) / cells.length;
    group.updateMatrixWorld();
    const at = group.localToWorld(new THREE.Vector3(mx * CELL, my * CELL, top));
    return { name, x: at.x, y: at.y, z: at.z };
  }

  function removeOutline() {
    if (!outline) return;
    group.remove(outline);
    outline.geometry.dispose();
    outline.material.dispose();
    outline = null;
  }

  /* The ground's height at a point of the city (cells), in this scene's
     units: nought drawn on its own, the world's when placed. */
  function floorAt(x, y) {
    return (built?.under?.cell(x, y) ?? 0) * HEIGHT;
  }

  /* Pushes columns' own colours `amount` of the way toward white: lit, but
     still their own roofs and walls. */
  function lift(columns, amount) {
    const array = built.colorAttribute.array;
    for (const column of columns) {
      const [start, count] = built.spans[column];
      for (let i = start * 3; i < (start + count) * 3; i += 1) array[i] = built.base[i] + (1 - built.base[i]) * amount;
      painted.push(column);
    }
  }

  /* Where the player stands after a render: kept when they walked onto this
     stretch, or onto one it opens onto that the server has not caught up
     with yet (a redraw mid-crossing must not pull them back); at the door of the building they just came out of; else the
     middle of the stretch. None inside a building. */
  function placeWalker() {
    if (!built.cellsOfStretch.has(here)) { walker = null; trail = []; return; }
    // Out of a building, from any of its rooms: at its door.
    const left = lastRoom && lastRoom !== here ? built.buildingOfSection.get(sectionOf(lastRoom)) : undefined;
    let under = walker ? roomAt_(walker.x, walker.y) : null;
    if (movedByServer(under)) under = null;
    if (left === undefined && under
        && (under === here || data.neighbors.some((n) => n.room.uid === under))) return;
    if (left !== undefined) {
      const [dx, dy] = built.model.buildings[left].door;
      walker = { x: dx + 0.5, y: dy + 0.5 };
      return;
    }
    // Where the server last heard they stood on this street (a reload), or
    // the gate they just walked in at (service._spot_at_gate): on it, or on
    // the stretch's cell nearest it.
    const saved = data.spot;
    if (saved && roomAt_(saved[0], saved[1]) === here) {
      walker = { x: saved[0], y: saved[1] };
      return;
    }
    const s = built.stretchOf.get(here);
    // The middle of a bent stretch can be off it: its cell nearest the middle.
    const cells = built.cellsOfStretch.get(here);
    const [mx, my] = saved || (s ? s.middle : [cells[0][0] + 0.5, cells[0][1] + 0.5]);
    const [cx, cy] = cells.reduce((best, c) => (Math.hypot(c[0] + 0.5 - mx, c[1] + 0.5 - my)
      < Math.hypot(best[0] + 0.5 - mx, best[1] + 0.5 - my) ? c : best));
    walker = { x: cx + 0.5, y: cy + 0.5 };
  }

  /* Whether the server put the player on `here` without their walking there
     (a flee runs to the street next door) while the walker still stands
     where it last had them (`under`). Kept there, the next step walked
     straight back into the fight (user, 2026-12-02). Also drops from the
     trail every street the server has now caught up with. */
  function movedByServer(under) {
    const reached = trail.indexOf(here);
    if (reached >= 0) { trail = trail.slice(reached + 1); return false; }
    if (lastRoom === here || under !== lastRoom) return false;
    trail = [];
    return true;
  }

  /* The room the player was in when another map drew them (a building's
     floor plan, local.scene.js), so stepping back out places them at its door. */
  function noteRoom(uid) {
    lastRoom = uid;
  }

  function roomAt_(x, y) {
    return built?.stretchAt.get(`${Math.floor(x)},${Math.floor(y)}`) ?? null;
  }

  /* Whether the walker's body may stand at (x, y): every corner of it on a
     street or yard cell of a stretch it may be on (`allowed`). */
  function free(x, y, allowed) {
    for (const ox of [-BODY, BODY]) {
      for (const oy of [-BODY, BODY]) {
        const key = `${Math.floor(x + ox)},${Math.floor(y + oy)}`;
        if (!built.walkable.has(key)) return false;
        const room = built.stretchAt.get(key);
        if (!room || !allowed.has(room)) return false;
      }
    }
    return true;
  }

  /* Rounds a corner: going mainly one way and blocked, slides the walker
     sideways toward an opening in the row of cells just ahead, when its
     middle is within CORNER_REACH cells of theirs. Without this a lane one cell wide was only
     walked into from a 0.4-cell window across its mouth; anywhere else the
     walker stood stuck against the corner (user, 2026-12-01). */
  function roundCorner(direction, step, allowed) {
    const alongX = Math.abs(direction[0]) > Math.abs(direction[1]);
    const way = Math.sign(alongX ? direction[0] : direction[1]);
    if (!way) return false;
    const along = alongX ? walker.x : walker.y;
    const across = alongX ? walker.y : walker.x;
    // The row (or column) the body's front would cross into this step.
    const ahead = Math.floor(along + way * (BODY + step));
    let best = null;
    for (let c = Math.floor(across) - 1; c <= Math.floor(across) + 1; c += 1) {
      const off = c + 0.5 - across;
      if (Math.abs(off) >= CORNER_REACH) continue;
      const key = alongX ? `${ahead},${c}` : `${c},${ahead}`;
      if (!built.walkable.has(key) || !allowed.has(built.stretchAt.get(key))) continue;
      if (best === null || Math.abs(off) < Math.abs(best)) best = off;
    }
    if (best === null || Math.abs(best) < 1e-6) return false;
    const move = Math.max(-step, Math.min(step, best));
    const toX = alongX ? walker.x : walker.x + move;
    const toY = alongX ? walker.y + move : walker.y;
    if (!free(toX, toY, allowed)) return false;
    walker.x = toX; walker.y = toY;
    return true;
  }

  /* A step of the walk: `direction` a unit [dx, dy] in world units (cells
     and world share axes), for `seconds`. Slides along walls an axis at a
     time, and round a corner into an opening it is nearly lined up with
     (roundCorner). Onto the stretch the player is on, one it opens onto, or
     the one a move is already on its way to (`pending`). Returns the room
     now under their feet, or null when nobody is walking here. */
  function walk(direction, seconds, pending = null) {
    if (!walker || !data || !built) return null;
    const from = roomAt_(walker.x, walker.y);
    const allowed = new Set([here, ...data.neighbors.map((n) => n.room.uid)]);
    if (pending) allowed.add(pending);
    const distance = WALK_CELLS_PER_SEC * seconds;
    const pieces = Math.max(1, Math.ceil(distance / 0.25));
    const step = distance / pieces;
    for (let i = 0; i < pieces; i += 1) {
      const toX = walker.x + direction[0] * step;
      const toY = walker.y + direction[1] * step;
      if (free(toX, toY, allowed)) { walker.x = toX; walker.y = toY; }
      else if (roundCorner(direction, step, allowed)) continue;
      else if (direction[0] && free(toX, walker.y, allowed)) walker.x = toX;
      else if (direction[1] && free(walker.x, toY, allowed)) walker.y = toY;
    }
    pin?.position.set(walker.x * CELL, walker.y * CELL, STREET * HEIGHT + floorAt(walker.x, walker.y) + MARKER / 2);
    placeFighters();
    aimCut();
    const under = roomAt_(walker.x, walker.y);
    // The last few only: a move the server refused never comes back to clear its street.
    if (under && under !== from) trail = [...trail, under].slice(-4);
    if (under) light(under);
    return under;
  }

  /* The door the player stands at and may go through (its building is a way
     on from here), as { room, name }, or null. */
  function doorNear() {
    if (!walker || !data) return null;
    let best = null;
    for (const n of data.neighbors) {
      const index = built.buildingOfRoom.get(n.room.uid);
      if (index === undefined) continue;
      const [dx, dy] = built.model.buildings[index].door;
      const away = Math.max(Math.abs(dx + 0.5 - walker.x), Math.abs(dy + 0.5 - walker.y));
      if (away <= DOOR_REACH && (!best || away < best.away)) best = { room: n.room.uid, name: n.room.name, away };
    }
    return best;
  }

  /* Whether the player stands in one of the city's gates, where Enter leaves. */
  function gateNear() {
    if (!walker || !built) return false;
    return (built.model.gates || []).some((g) => Math.max(Math.abs(g.dx - walker.x), Math.abs(g.dy - walker.y)) <= 2.5);
  }

  /* The loading zones round the player: the sections (district or building)
     worth making now -- every other district with a street within
     DISTRICT_REACH cells, and the building whose door they stand at. */
  function nearby() {
    if (!walker || !built) return [];
    const mine = sectionOf(here);
    const out = new Set();
    for (const s of built.model.stretches || []) {
      const away = Math.hypot(s.middle[0] - walker.x, s.middle[1] - walker.y);
      if (away <= DISTRICT_REACH && sectionOf(s.room) !== mine) out.add(sectionOf(s.room));
    }
    const door = doorNear();
    if (door) out.add(sectionOf(door.room));
    return [...out];
  }

  /* The room under the pointer on the city: the building whose wall or roof
     it is on, else the stretch of street. */
  function roomUnder(raycaster) {
    if (!built) return null;
    const [found] = raycaster.intersectObject(built.mesh, false);
    if (!found) return null;
    // In the city's own frame: on the world map its group is scaled and
    // placed (setPlacement), and the hit is in world units.
    // A face of a building carries the building (cutBuilding: its index
    // plus one): a plan-drawn building's walls stand off its cells, over
    // yard or street (user, 2026-12-04: hovering one lit it from its roof
    // only).
    const tag = found.face ? built.mesh.geometry.getAttribute("cutBuilding").getX(found.face.a) : 0;
    if (tag >= 1 && built.model.buildings?.[tag - 1]) return { uid: built.model.buildings[tag - 1].room, building: tag - 1 };
    const hit = { point: group.worldToLocal(found.point.clone()) };
    const normal = found.face?.normal ?? new THREE.Vector3(0, 0, 1);
    // A wall stands between two cells and belongs to the taller: of the
    // cells a hair either side of the face hit, the one standing higher.
    const cells = [-0.5, 0.5].map((t) => [Math.floor((hit.point.x + normal.x * t) / CELL),
                                          Math.floor((hit.point.y + normal.y * t) / CELL)]);
    const [x, y] = cells.reduce((best, cell) => (built.heightAt.get(`${cell[0]},${cell[1]}`) ?? 0)
      > (built.heightAt.get(`${best[0]},${best[1]}`) ?? 0) ? cell : best);
    const index = built.buildingAt.get(`${x},${y}`);
    if (index !== undefined) return { uid: built.model.buildings[index].room, building: index };
    const room = built.stretchAt.get(`${x},${y}`);
    return room ? { uid: room } : null;
  }

  function pick(raycaster) {
    const under = roomUnder(raycaster);
    if (!under || !data) return null;
    return data.neighbors.some((n) => n.room.uid === under.uid) ? under.uid : null;
  }

  /* No name tooltip over the city: a building under the pointer is lit
     instead (hover), and a double-click walks to its door (user,
     2026-12-01). */
  /* What is under the pointer, for the hover tooltip (main.js hoverRoom):
     {name, locked} -- a building by buildingName, a street by its own
     name and its district's (user, 2026-12-02: "mousing over sections and
     buildings in the city should show their names"). Null over nothing. */
  function roomAt(raycaster) {
    const under = raycaster ? roomUnder(raycaster) : null;
    if (!under) return null;
    if (under.building !== undefined) {
      const room = (data?.rooms || []).find((r) => r.uid === under.uid);
      return { name: buildingName(under.building), locked: Boolean(room?.locked) };
    }
    return { name: streetName(under.uid), locked: false };
  }

  /* The person whose figure is under the pointer (the nearest hit), for
     the name tooltip; null over nobody. */
  function personAt(raycaster) {
    if (!raycaster || !crowdMesh) return null;
    for (const hit of raycaster.intersectObject(crowdMesh, true)) {
      for (let node = hit.object; node; node = node.parent) {
        if (node.userData.person) return node.userData.person;
      }
    }
    return null;
  }

  /* A street's stretch by its room: the room's own name once known, else
     the model's street and part; with its district's name after it. */
  function streetName(room) {
    const stretch = built.stretchOf.get(room);
    const street = stretch ? built.model.streets?.[stretch.street] : null;
    const own = (data?.rooms || []).find((r) => r.uid === room)?.name
      || (street ? [street.name, stretch.part].filter(Boolean).join(", ") : "");
    // The district this stretch is part of (its room's section), not the
    // street's: one street runs through several (Northwind Way's north end
    // is River Gate's, its south end The Warrens').
    const district = (built.model.districts || []).find((d) => d.uid === sectionOf(room))?.name ?? null;
    const name = own || "?";
    return district && !name.includes(district) ? `${name} · ${district}` : name;
  }

  /* The cell middles from the walker to the door of the building under the
     pointer, over street and yard cells a side at a time (each step between
     two cell middles keeps the walker's body on those two cells). Starts
     the walk (stepRoute) and says whether there is one. */
  function walkToDoorUnder(raycaster) {
    const index = roomUnder(raycaster)?.building;
    if (index === undefined || !walker || !built) return false;
    const [dx, dy] = built.model.buildings[index].door;
    const start = `${Math.floor(walker.x)},${Math.floor(walker.y)}`;
    // The door's own cell, or the open cell beside it.
    const ends = [[dx, dy], [dx + 1, dy], [dx - 1, dy], [dx, dy + 1], [dx, dy - 1]]
      .map(([x, y]) => `${x},${y}`).filter((key) => built.walkable.has(key));
    if (!ends.length || !built.walkable.has(start)) return false;
    const from = new Map([[start, null]]);
    const queue = [start];
    let reached = ends.includes(start) ? start : null;
    while (queue.length && !reached) {
      const key = queue.shift();
      const [x, y] = key.split(",").map(Number);
      for (const next of [`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`]) {
        if (from.has(next) || !built.walkable.has(next)) continue;
        from.set(next, key);
        if (ends.includes(next)) { reached = next; break; }
        queue.push(next);
      }
    }
    if (!reached) return false;
    const cells = [];
    for (let key = reached; key !== null; key = from.get(key)) cells.unshift(key);
    // The walker first steps to the middle of the cell they stand in.
    route = cells.map((key) => key.split(",").map((n) => Number(n) + 0.5));
    routeStuck = 0;
    return true;
  }

  /* One frame of a walk picked on the map: `seconds` of walking toward the
     next cell middle, and on through it with what is left. Returns
     {under, direction} (as walk does, and the way walked) or null with no
     walk under way. Given up when the walker cannot get on for a while: a
     street the server has not let them onto yet holds them a moment. */
  function stepRoute(seconds, pending = null) {
    if (!route || !walker) { route = null; return null; }
    let left = seconds;
    let under = roomAt_(walker.x, walker.y);
    let direction = null;
    while (route.length && left > 1e-6) {
      const [tx, ty] = route[0];
      const away = Math.hypot(tx - walker.x, ty - walker.y);
      if (away < 0.02) { route.shift(); continue; }
      direction = [(tx - walker.x) / away, (ty - walker.y) / away];
      const time = Math.min(left, away / WALK_CELLS_PER_SEC);
      const before = [walker.x, walker.y];
      under = walk(direction, time, pending) ?? under;
      left -= time;
      if (walker.x === before[0] && walker.y === before[1]) {
        routeStuck += seconds;
        if (routeStuck > ROUTE_PATIENCE) route = null;
        return { under, direction };
      }
      routeStuck = 0;
    }
    if (route && !route.length) route = null;
    return { under, direction };
  }

  function setFighting(active, roomUid) {
    fighting = Boolean(active);
    if (!built || data?.current_room?.uid !== roomUid) return;
    const room = lit;
    lit = null;
    door = null;
    light(room);
    if (!room) removeOutline();
  }

  /* Names written over the map (room-labels.js): none on the city. Written
     over its streets they jumbled into an unreadable heap (user,
     2026-12-01); a street's or building's name is the hover's. */
  function labels() {
    return [];
  }

  function dispose() {
    cityCut.uCutRadius.value = 0;
    cellCut.uHidden.value = new Array(HIDDEN_MAX).fill(0);
    removePin();
    removeOutline();
    removeRings();
    removeCrowd();
    if (built) { unpaint(); lit = null; door = null; hovered = null; built.colorAttribute.needsUpdate = true; }
    route = null;
    data = null;
  }

  /* The player left the city for the world map: where they walked and the
     building they were last in are forgotten, so walking back in stands
     them at the gate they come in by, not where they were. */
  function forget() {
    walker = null;
    lastRoom = null;
  }

  return {
    scene, render, pick, roomAt, personAt, setFighting, labels, dispose, forget, walk, doorNear, gateNear, nearby, noteRoom, setPeople, stepParty, setZoom, personHeight, setView,
    /* The hour's light as [r, g, b], 1 at noon -- the world map's. */
    setDaylight([r, g, b]) { daylight.value.set(r, g, b); },
    /* Stand the city on the world map: {originX, originY, groundAt(worldX,
       worldY)} (a world height or null), or null to draw it on its own.
       Takes effect at the next render. */
    setPlacement(next) {
      const same = (placement && next && placement.originX === next.originX && placement.originY === next.originY
        && placement.key === next.key) || (!placement && !next);
      if (!same) placement = next;
      return !same;
    },
    /* The group the city is drawn in, for a map that draws it in its own
       scene (main.js, the world view). */
    get group() { return group; },
    /* Whether the city's own pin is drawn: not on the world map, where the
       player's figure stands at their spot instead (main.js city mode). */
    setPinShown(on) {
      pinShown = Boolean(on);
      if (pin) pin.visible = pinShown;
    },
    /* The cells the city's columns cover, {x, y, width, height} with x and
       y its lowest cell off its corner (negative where it reaches west or
       north of it), or null before it is built: what the map's drag is
       held inside. */
    get extent() {
      if (!built) return null;
      if (!built.extent) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [dx, dy] of built.model.columns) {
          minX = Math.min(minX, dx); maxX = Math.max(maxX, dx);
          minY = Math.min(minY, dy); maxY = Math.max(maxY, dy);
        }
        built.extent = minX === Infinity ? null
          : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
      }
      return built.extent;
    },
    /* Where the player stands, in world units, while walking a street. */
    get walker() { return walker ? { x: walker.x * CELL, y: walker.y * CELL } : null; },
    /* The stretch drawn round: the one under the player's feet. */
    get litRoom() { return lit; },
    /* Where the player stands, in the city's cells, for the server
       (store.reportSpot). */
    get spot() { return walker ? [walker.x, walker.y] : null; },
    litBuilding,
    /* Where the player's own dead lie, in the frame the city's group is
       drawn in (the world map's, placed there): [{x, y, z}]. */
    bodyMarks() {
      if (!bodies.length) return [];
      group.updateMatrixWorld();
      return bodies.map((figure) => {
        const at = figure.getWorldPosition(new THREE.Vector3());
        return { x: at.x, y: at.y, z: at.z };
      });
    },
    /* Which way the street under the player runs, "x" or "y": the longer
       run of open cells through their cell. Null with nobody walking. */
    streetAxis() {
      if (!walker || !built) return null;
      const cx = Math.floor(walker.x), cy = Math.floor(walker.y);
      const run = (sx, sy) => {
        let n = 0;
        while (n < STREET_REACH && built.walkable.has(`${cx + sx * (n + 1)},${cy + sy * (n + 1)}`)) n += 1;
        return n;
      };
      return run(1, 0) + run(-1, 0) >= run(0, 1) + run(0, -1) ? "x" : "y";
    },
    hover,
    walkToDoorUnder,
    stepRoute,
    /* Stops a walk picked on the map: the player took the keys. */
    cancelRoute() { route = null; },
    popRoom: () => {},
    stepPop: () => {},
    floorLabel: () => null,
    get view() { return data; },
  };
}
