/* A POI's interior drawn as its floor plan: every room the shape it really
   has, its walls inked in, doors in the walls between rooms, stairs where
   the floors meet. Drawn in the same hand as the room-graph view
   (rooms.scene.js) -- near-black fills, one teal hue whose brightness says
   how well the player knows a room, purple for "been here" -- so the two
   read as one map when a place without a floor plan shows the other.

   Only the floor the player stands on is drawn, and on it only what they
   know: the room they are in, the rooms one way out of it, and the rooms
   they have visited or seen. A way up or down from where they stand is a
   marker they can click, the way a reachable room is.

   The plan (GET /api/poi/<uid>/floorplan, mapgen/floorplan Floorplan.drawing)
   is in cells, y down the map like the overworld; names and what the player
   knows come from the state's rooms, never from the plan. Same interface as
   rooms.scene.js: render(view) -> focus, pick, roomAt, popRoom, stepPop,
   setFighting. The room the player is in is walled in a near-white teal,
   red while a fight is on (here.js). */
import * as THREE from "../../vendor/three/three.module.min.js";
import { requestDraw } from "../core/frame.js";
import { hereColor } from "./here.js";
import { CUT_REACH_GLSL, KNOWN_LIGHT, cutBackTexture, cutBacks, lookOf, surfaceMaterial } from "./floor-look.js";
import { roofForRoom, roofMesh, wallTrim, windowPanes } from "./stack-dress.js";
import { OUTLINE_COLOR as FIGURE_OUTLINE, addFigure, figureBuffers, figureExtent, figureVoxels } from "../people.js";

// World units per cell: a room a few cells across lands about as big on
// screen as a room cube does, so the shared camera's framing still fits.
export const CELL = 30;
// A storey, in cells: the world map's (a storey 1.2 world cells, a plan
// cell half a world cell: main.js PLAN_CELL_WORLD), so a building inside
// stands as tall as it does outside (user, 2026-12-02). Where walls would
// hide the player's room they are cut away (cutawayMaterial).
const STOREY_CELLS = 2.4;
export const BAR = CELL * 0.09;
// A wall: a storey less the floor slab over it.
const WALL_HEIGHT = CELL * STOREY_CELLS - BAR;
// How thick a room's floor slab is in the flat views: a wall's thickness.
const FLOOR_SLAB = BAR;
// How high the line round the player's room stands off its floor (hereBand):
// just enough to sit over the floor, not a kerb.
const FLOOR_BORDER = 0.6;
// That line: how wide, and the dark edge on its inner side.
const HERE_BAND = CELL * 0.18;
const HERE_EDGE = CELL * 0.04;
// What pick() returns for the arrow out of the place: a click there leaves.
export const EXIT_PICK = "exit";
const DOOR_LENGTH = CELL * 0.8;
const MARKER_SIZE = CELL * 0.7;
const HERE_MARKER_SIZE = CELL * 1.0;
// In the flat views, how far under the player's floor the one below it
// stands: one storey.
const FLAT_STOREY = CELL * STOREY_CELLS;
// The storeys under the player's, drawn from the place's model as the map
// shows it outside (drawUnder): one flat dark blue, the stacked view's
// family a step darker, no textures (user, 2026-12-07). Each face its
// share of it: tops full, the sides facing along x and y a step and two
// down, fixed to the compass so the form reads.
const UNDER_COLOR = 0x2a6789;
const UNDER_SHADE = { top: 1, x: 0.78, y: 0.62 };
// The stacked view's height from one floor to the next, the same for
// every story.
const STORY = CELL * 4;
// The stacked view's roofs and ceilings: one mid blue for every room, in
// the local map's cyan-blue family.
const ROOF_COLOR = 0x3a86b0;
// Its walls, floors and doors: every room the same.
const STACK_WALL = 0x30729a;
const STACK_FLOOR = STACK_WALL;
// Open ground (streets, squares, yards): lighter than a building's floor,
// so the streets read between the buildings from above.
const STACK_GROUND = 0x5fa3c9;
// Clear air between one floor's lids and the next floor up in the stacked
// view, so a roof or a door never pokes into the floor above.
const FLOOR_GAP = STORY * 0.6;
// The height of open ground's edge in the stacked view: a kerb, not a wall.
const KERB = STORY * 0.2;
const STACK_DOOR = 0x7fc4e6;
// Its trim (plinths, cornices, panels, merlons): a shade off the walls.
const STACK_TRIM = 0x2a6789;
// A window's pane in the stacked view (the floor plan's windows): dark glass.
const STACK_PANE = 0x1d2630;

// The room-graph view's palette (rooms.scene.js, from chat.css): the
// stair tiles' dark, and the state colours of a room's wall-top line.
const ROOM_FILL = 0x071413;
// The game's phosphor green (chat.css --ink-hi, --line), not teal (user,
// 2026-12-02); reachable muted, as the bright one glared on the natural
// floors and walls (floor-look.js).
const COLORS = { reachable: 0x4fbf86, visited: 0x3b6b55, seen: 0x24443a };
const DOOR_COLOR = 0xe2fff0;
// A door to the outside -- the way in, and the way out -- in a green no
// other door uses, with an arrow on the ground beyond it pointing out of
// the building.
const EXIT_COLOR = 0x5dffa6;
const EXIT_ARROW = CELL * 0.45;
const LOCKED_COLOR = 0xb35a4e;
// A window in the flat views (the floor plan's windows, mapgen/local/windows.py):
// a pale glass pane at mid height, standing out of the wall, shorter than a door.
const WINDOW_COLOR = 0xa8e6ff;
const WINDOW_LENGTH = CELL * 0.45;
// The people in a room (docs/plans/plan-people-on-maps.md): little figures
// in their outfits, outlined dark, a bit over half a cell tall, scattered
// about the room (scatterSpots); as many as fit, the rest a "+N" beside the
// room's name (room-labels.js).
const FIGURE_VOXEL = (CELL * 0.55) / 16;
// How far apart, in cells, two figures in a room stand at the least.
const FIGURE_SPACING = 0.7;
// How far, in cells, a figure stands off the walls at the least.
const FIGURE_WALL = 0.35;
// How far, in cells, a room's people keep from where the player stands.
const FIGURE_AVOID = 0.8;
// The band round a room's name point, in cells either way, where people
// stand only once the rest of the room is full, so the name has room.
const NAME_BAND = [2.2, 0.55];
// Half the ground a figure is given, in cells, for the names kept off it.
const FIGURE_HALF = 0.2;
// How far, in cells, the player in a room with no door drawn stands from
// its name's point when the room allows (crowdSpotIn).
const CROWD_CLEAR = 1.5;
// How far into their room from the door they came by the player stands, in
// cells (addYou).
const YOU_INSIDE = 0.6;
// The player's companions at their back, in cells (partySpots): each row
// this far behind them, this far to either side; pushed at most this far
// toward the room's middle to stand clear of its walls.
const PARTY_BACK = 0.45;
const PARTY_SIDE = 0.4;
const PARTY_PUSH = 1.5;
// How much further than CROWD_CLEAR a spot keeps from `avoid` (crowdSpotIn).
const AVOID_EXTRA = 0.5;
const POP_DURATION_MS = 380;
// Which room's colour a shared wall shows: the higher rank's (addSpace).
const WALL_RANK = { seen: 0, visited: 1, reachable: 2, current: 3 };
// How finely a wall is tested for lying inside a higher-ranked room, in
// cells (uncovered).
const COVER_STEP = 0.25;

/* How far a point is from the nearest wall of a room's outline, in cells. */
function wallDistance(loops, x, y) {
  let best = Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i += 1) {
      const [ax, ay] = loop[i], [bx, by] = loop[(i + 1) % loop.length];
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
    }
  }
  return best;
}

/* Where a room's people stand, in cells: the roomiest spot clear of its
   name -- of points a quarter-cell apart inside the room, the one furthest
   from any wall among those at least CROWD_CLEAR cells from the name's point
   (or, in a room too small for that, the furthest from the name). `avoid`
   (where the player stands) is kept clear of the same way. */
function crowdSpotIn(loops, label, avoid = null) {
  const xs = loops.flat().map((p) => p[0]), ys = loops.flat().map((p) => p[1]);
  let best = null;
  for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.25) {
    for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.25) {
      if (!insideLoops(loops, x, y)) continue;
      const fromName = Math.min(Math.hypot(x - label[0], y - label[1]),
        avoid ? Math.hypot(x - avoid[0], y - avoid[1]) - AVOID_EXTRA : Infinity);
      const room = Math.min(wallDistance(loops, x, y), 1.2);
      const score = fromName >= CROWD_CLEAR ? 10 + room : fromName;
      if (!best || score > best.score) best = { x, y, score };
    }
  }
  return best ? [best.x, best.y] : [label[0], label[1] + 0.75];
}

/* Every spot in a room a figure can stand, in cells, in the order they fill:
   points a quarter-cell apart, FIGURE_WALL off the walls, shuffled by a
   seed from the room's uid (so the same room scatters the same way every
   time and a newcomer never moves the others), each kept FIGURE_SPACING from
   those before it. Spots near the name's point (NAME_BAND) come last; none
   within FIGURE_AVOID of `avoid` (where the player stands). */
function scatterSpots(loops, label, uid, avoid = null) {
  const xs = loops.flat().map((p) => p[0]), ys = loops.flat().map((p) => p[1]);
  const open = [], byName = [];
  for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.25) {
    for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.25) {
      if (!insideLoops(loops, x, y) || wallDistance(loops, x, y) < FIGURE_WALL) continue;
      if (avoid && Math.hypot(x - avoid[0], y - avoid[1]) < FIGURE_AVOID) continue;
      const nearName = Math.abs(x - label[0]) < NAME_BAND[0] && Math.abs(y - label[1]) < NAME_BAND[1];
      (nearName ? byName : open).push([x, y]);
    }
  }
  const rand = seeded(`crowd|${uid}`);
  const shuffle = (list) => {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  const spots = [];
  for (const [x, y] of [...shuffle(open), ...shuffle(byName)]) {
    if (spots.every(([sx, sy]) => Math.hypot(x - sx, y - sy) >= FIGURE_SPACING)) spots.push([x, y]);
  }
  return spots;
}

/* Where the player's companions stand (people_map `follows`), in cells: in
   a party at the player's back, `at` facing `turn` (addFigure's: 0 faces
   -y) -- the first behind and to their left, the next behind and to their
   right, then a row further back -- each pushed further into the room until
   it stands clear of the walls (the player is just in from a door) and of
   the others. `count` spots, the last ones beside the player if nothing
   clear is left. */
export function partySpots(loops, at, turn, count) {
  const ahead = [Math.sin(turn), -Math.cos(turn)];
  const right = [Math.cos(turn), Math.sin(turn)];
  const spots = [];
  for (let slot = 0; slot < count; slot += 1) {
    const back = PARTY_BACK * (1 + Math.floor(slot / 2));
    const side = PARTY_SIDE * (slot % 2 === 0 ? -1 : 1);
    let found = null;
    for (let forward = 0; forward <= PARTY_PUSH && !found; forward += 0.1) {
      const along = forward - back;
      const x = at[0] + ahead[0] * along + right[0] * side;
      const y = at[1] + ahead[1] * along + right[1] * side;
      if (!insideLoops(loops, x, y) || wallDistance(loops, x, y) < FIGURE_WALL) continue;
      if (spots.some(([sx, sy]) => Math.hypot(x - sx, y - sy) < PARTY_SIDE)) continue;
      found = [x, y];
    }
    spots.push(found || [at[0] + right[0] * side * (1 + slot), at[1] + right[1] * side * (1 + slot)]);
  }
  return spots;
}

/* Even-odd point-in-polygon over a room's outline loops, in cells. */
function insideLoops(loops, x, y) {
  let inside = false;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i, i += 1) {
      const [xi, yi] = loop[i];
      const [xj, yj] = loop[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function popEase(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = t - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

/* A bar's materials with its top face (a box's +z side) in the roof's
   colour and every other face in `side`: the stacked view's walls, whose
   tops meet the roof flush. */
function roofed(side) {
  return [side, side, side, side, flat(ROOF_COLOR), side];
}

/* The stacked view's cave room: a rounded lump of rock over the room's
   outline, about one story tall, its surface rippled by a noise seeded from
   the room's uid so it is the same lump every time. Shaded by a fixed
   light, since flat colour would show only its silhouette. */

function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/* A smooth noise in about [-1, 1]: a few sine waves at random angles. */
function caveNoise(uid) {
  const rand = seeded(uid);
  const waves = Array.from({ length: 5 }, (_, i) => ({
    fx: (rand() - 0.5) * 0.12 * (i + 1), fy: (rand() - 0.5) * 0.12 * (i + 1),
    fz: (rand() - 0.5) * 0.12 * (i + 1), phase: rand() * Math.PI * 2, weight: 1 / (i + 1),
  }));
  const total = waves.reduce((sum, w) => sum + w.weight, 0);
  return (x, y, z) => waves.reduce(
    (sum, w) => sum + w.weight * Math.sin(x * w.fx + y * w.fy + z * w.fz + w.phase), 0) / total;
}

/* The stacked view's cave floor: a mass of rock columns on a half-cell
   grid over every cave room on it, each standing straight up from the floor
   so its sides meet the floor flush. Tall where the cave is wide, lower at
   its edges, roughened by the noise; tops and sides in the building's own
   roof and wall colours. */
const CAVE_STEP = 0.25;     // cells between samples
const CAVE_RAMP = 3;        // cells from the edge to full height
const CAVE_BULGE = 1;       // cells the sides bulge out past the outline, at most

function caveMass(spaces, outlineOf, seed) {
  const shapes = spaces.map((space) => {
    const loops = outlineOf(space);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const loop of loops) for (const [x, y] of loop) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return { loops, minX, minY, maxX, maxY };
  }).filter((shape) => shape.minX < Infinity);
  if (!shapes.length) return null;
  // A margin wide enough for the sides' widest bulge.
  const margin = CAVE_BULGE + 1;
  const x0 = Math.min(...shapes.map((s) => s.minX)) - margin;
  const y0 = Math.min(...shapes.map((s) => s.minY)) - margin;
  const nx = Math.ceil((Math.max(...shapes.map((s) => s.maxX)) + margin - x0) / CAVE_STEP) + 1;
  const ny = Math.ceil((Math.max(...shapes.map((s) => s.maxY)) + margin - y0) / CAVE_STEP) + 1;
  const inside = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      // A column wherever its square touches the cave -- its middle or any
      // corner inside -- so the rock covers the floor to its very edge.
      const x = x0 + i * CAVE_STEP, y = y0 + j * CAVE_STEP;
      const touches = [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]].some(([u, v]) => {
        const sx = x + u * CAVE_STEP, sy = y + v * CAVE_STEP;
        return shapes.some((s) => sx >= s.minX && sx <= s.maxX && sy >= s.minY && sy <= s.maxY
          && insideLoops(s.loops, sx, sy));
      });
      inside[j * nx + i] = touches ? 1 : 0;
    }
  }
  // Each sample's distance, in samples, to the nearest one where `from` is
  // set (a two-pass chamfer).
  const chamfer = (from) => {
    const dist = new Float32Array(nx * ny);
    for (let k = 0; k < dist.length; k += 1) dist[k] = from(k) ? 0 : 1e9;
    const relax = (k, other, cost) => { if (dist[other] + cost < dist[k]) dist[k] = dist[other] + cost; };
    for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
      const k = j * nx + i;
      if (i > 0) relax(k, k - 1, 1);
      if (j > 0) relax(k, k - nx, 1);
      if (i > 0 && j > 0) relax(k, k - nx - 1, 1.414);
      if (i < nx - 1 && j > 0) relax(k, k - nx + 1, 1.414);
    }
    for (let j = ny - 1; j >= 0; j -= 1) for (let i = nx - 1; i >= 0; i -= 1) {
      const k = j * nx + i;
      if (i < nx - 1) relax(k, k + 1, 1);
      if (j < ny - 1) relax(k, k + nx, 1);
      if (i < nx - 1 && j < ny - 1) relax(k, k + nx + 1, 1.414);
      if (i > 0 && j < ny - 1) relax(k, k + nx - 1, 1.414);
    }
    return dist;
  };
  const depth = chamfer((k) => !inside[k]);   // how far in from the edge
  const reach = chamfer((k) => inside[k]);    // how far out past it
  const noise = caveNoise(seed);
  const ramp = CAVE_RAMP / CAVE_STEP;
  const bulge = CAVE_BULGE / CAVE_STEP;
  const tall = [];
  for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
    const k = j * nx + i;
    const wx = (x0 + (i + 0.5) * CAVE_STEP) * CELL, wy = (y0 + (j + 0.5) * CAVE_STEP) * CELL;
    const lump = 0.88 + 0.18 * noise(wx, wy, 0) + 0.03 * noise(wx * 2, wy * 2, 50);
    if (inside[k]) {
      // A rounded shoulder: low at the edge, curving up to full height.
      const rise = Math.sin(Math.min(1, depth[k] / ramp) * Math.PI / 2);
      tall.push([wx, wy, STORY * (0.3 + 0.7 * rise) * lump]);
      continue;
    }
    // Past the edge, the rock bulges out by a noisy amount, lower the
    // further out it reaches, so the sides are uneven rather than a
    // straight drop along the cave's outline.
    const out = (0.5 + 0.5 * noise(wy * 1.7, wx * 1.7, 30)) * bulge;
    if (reach[k] > out) continue;
    const fall = 1 - reach[k] / (out + 1);
    tall.push([wx, wy, STORY * 0.3 * fall * (0.6 + 0.8 * Math.abs(noise(wx * 2.3, wy * 2.3, 70))) * lump]);
  }
  const side = CAVE_STEP * CELL;
  const mass = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), roofed(flat(STACK_WALL)), tall.length);
  const matrix = new THREE.Matrix4();
  tall.forEach(([x, y, h], n) => {
    matrix.makeScale(side, side, h).setPosition(x, y, h / 2);
    mass.setMatrixAt(n, matrix);
  });
  mass.instanceMatrix.needsUpdate = true;
  mass.computeBoundingBox?.();
  mass.computeBoundingSphere?.();
  return mass;
}

/* A room's outline: its biggest loop (the rest are holes in it). */
function biggestLoop(loops) {
  return [...loops].filter((loop) => loop.length >= 3)
    .sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0] || [];
}

function flat(color) {
  return new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
}

/* The cutaway (user, 2026-12-01): in the flat views a wall or door that
   stands between the camera and the player's room is not drawn inside a
   circle round the room, whichever way the map is turned. Shared by every
   cut material; render() aims it, a radius of 0 turns it off.

   uCutFocus is the room's middle on the floor: the circle is centred on
   where that lands on screen, uCutRadius wide in world units (the camera is
   orthographic, so view-space x/y are the screen's, unscaled). Only what
   stands in front of the room's back walls is cut: further toward the camera
   than where the room ends at the back on its own sightline (uCutBack,
   floor-look.js cutBacks), along the ground, by more than uCutEdge -- so
   everything between the camera and the back of the room opens up, its own
   nearer walls too, and both its back walls stay however the map is turned. That
   distance is measured along the camera's ground direction unnormalised, so
   it shrinks as the camera tips toward straight down and the walls come
   back, and at a bird's eye nothing is cut. Decided by ground position
   alone, never by depth: a depth test sliced near walls and doors on a
   slant and left slivers of them standing. */
const cutaway = {
  uCutFocus: { value: new THREE.Vector3() },
  // Where the room ends at the back on each sightline, for each direction
  // (floor-look.js cutBacks): the cut reaches back to there.
  uCutBack: { value: cutBackTexture() },
  uCutRadius: { value: 0 },
  uCutEdge: { value: 0 },
};

function cutawayMaterial(color) {
  const material = flat(color);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cutaway);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
uniform vec3 uCutFocus;
${CUT_REACH_GLSL}
varying vec2 vCutScreen;
varying float vCutSide;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
vCutScreen = mvPosition.xy - (viewMatrix * vec4(uCutFocus, 1.0)).xy;
vec2 cutToCamera = vec2(viewMatrix[0][2], viewMatrix[1][2]);
// From the room's back edge on its sightline, not its middle (cutSide).
vCutSide = cutSide((modelMatrix * vec4(transformed, 1.0)).xy - uCutFocus.xy, cutToCamera);`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float uCutRadius;
uniform float uCutEdge;
varying vec2 vCutScreen;
varying float vCutSide;`)
      .replace("void main() {", `void main() {
  if (vCutSide > uCutEdge && length(vCutScreen) < uCutRadius) discard;`);
  };
  material.customProgramCacheKey = () => "floorplan-cutaway";
  return material;
}

// How near the player's room's outline, in cells, a wall must run to be
// counted as its (onHere).
const ON_HERE = 0.08;
// How far past the room's corners the cutaway's circle reaches, in cells:
// enough to open the walls of the rooms in front of it too (user,
// 2026-12-02: the cut was "oversmall").
const CUT_MARGIN = 1.5;
// How far toward the camera of the room's far side, along the ground, a
// wall must stand to be cut (cutaway's uCutEdge), in cells: the room's own
// back walls, on that side, stay.
const CUT_EDGE = 0.4;

const hex = (color) => `#${color.toString(16).padStart(6, "0")}`;

/* A stairwell's tile (addStairIcon), drawn like the map's POI tags
   (.poi-tag, .wayside-mark in game.css) and the rest of the interface:
   pixel art in flat colour. A solid black chip on a STAIR_GRID-pixel grid,
   a one-pixel border in `color` with its corner pixels cut, and a pixel
   chevron in the same colour -- up, down, or both, one above the other with
   a one-pixel rule between. Sampled nearest, so each grid pixel stays a
   hard-edged block however large the tile is drawn.
   `hot` is what is under the pointer: "up" or "down" on a two-way tile
   lights that chevron near white and darkens the other, so which way a
   click takes is plain before it is made; "all" lights border and chevron
   alike. Drawn once per kind and kept: a handful of textures for the map. */
const STAIR_GRID = 21;
// "X" a pixel of the chevron, "." none; written pointing up.
const CHEVRON_BIG = [
  "....X....",
  "...XXX...",
  "..XX.XX..",
  ".XX...XX.",
  "XX.....XX",
];
const CHEVRON_SMALL = [
  "...X...",
  "..XXX..",
  ".XX.XX.",
  "XX...XX",
];
const stairTextures = new Map();
function stairTexture(up, down, color, hot = null) {
  const key = `${up}|${down}|${color}|${hot}`;
  if (stairTextures.has(key)) return stairTextures.get(key);
  const size = STAIR_GRID;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const both = up && down;
  const line = hex(color);
  const lit = hex(DOOR_COLOR);
  const dim = hex(COLORS.seen);
  // The chip fills all but a one-pixel margin; its border is the outer ring
  // of that, less the four corner pixels.
  const lo = 1;
  const hi = size - 2;
  ctx.fillStyle = "#000000";
  ctx.fillRect(lo + 1, lo + 1, hi - lo - 1, hi - lo - 1);
  ctx.fillStyle = hot === "all" ? lit : line;
  ctx.fillRect(lo + 1, lo, hi - lo - 1, 1);
  ctx.fillRect(lo + 1, hi, hi - lo - 1, 1);
  ctx.fillRect(lo, lo + 1, 1, hi - lo - 1);
  ctx.fillRect(hi, lo + 1, 1, hi - lo - 1);
  const mid = (size - 1) / 2;
  if (both) {
    ctx.fillStyle = dim;
    ctx.fillRect(mid - 3, mid, 7, 1);
  }
  const chevron = (rows, top, pointsUp, which) => {
    const isLit = hot === "all" || hot === which;
    ctx.fillStyle = isLit ? lit : hot ? dim : line;
    const left = mid - (rows[0].length - 1) / 2;
    rows.forEach((row, i) => {
      const y = top + (pointsUp ? i : rows.length - 1 - i);
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] === "X") ctx.fillRect(left + x, y, 1, 1);
      }
    });
  };
  if (both) {
    chevron(CHEVRON_SMALL, 4, true, "up");
    chevron(CHEVRON_SMALL, 13, false, "down");
  } else {
    chevron(CHEVRON_BIG, 8, up, up ? "up" : "down");
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  stairTextures.set(key, texture);
  return texture;
}

function area(loop) {
  let total = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    total += x1 * y2 - x2 * y1;
  }
  return total / 2;
}

/* A room's outline loops as one shape: the biggest loop its edge, the rest
   holes in it (a courtyard, a stairwell standing in the room). */
function shapeOf(loops) {
  const usable = loops.filter((loop) => loop.length >= 3);
  if (!usable.length) return null;
  const sorted = [...usable].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const toPoints = (loop) => loop.map(([x, y]) => new THREE.Vector2(x * CELL, y * CELL));
  const shape = new THREE.Shape(toPoints(sorted[0]));
  for (const hole of sorted.slice(1)) shape.holes.push(new THREE.Path(toPoints(hole)));
  return shape;
}

/* The faces of a model's voxels under z `cut` that nothing kept covers,
   in voxel units (a voxel spans x..x+1), coloured by UNDER_SHADE; and a
   lid at `cut` over every column the model goes on up through, as the
   model lists only the voxels on its outside and the cut opens it. */
function underGeometry(voxels, cut) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const kept = voxels.filter((v) => !v.ground && v.z < cut);
  const solid = new Set(kept.map((v) => key(v.x, v.y, v.z)));
  const positions = [];
  const colors = [];
  const base = new THREE.Color(UNDER_COLOR);
  const quad = (corners, shade) => {
    const [a, b, c, d] = corners;
    for (const p of [a, b, c, a, c, d]) positions.push(...p);
    for (let i = 0; i < 6; i += 1) colors.push(base.r * shade, base.g * shade, base.b * shade);
  };
  for (const { x, y, z } of kept) {
    if (!solid.has(key(x, y, z + 1))) {
      quad([[x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]], UNDER_SHADE.top);
    }
    if (!solid.has(key(x + 1, y, z))) {
      quad([[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]], UNDER_SHADE.x);
    }
    if (!solid.has(key(x - 1, y, z))) quad([[x, y + 1, z], [x, y, z], [x, y, z + 1], [x, y + 1, z + 1]], UNDER_SHADE.x);
    if (!solid.has(key(x, y + 1, z))) {
      quad([[x + 1, y + 1, z], [x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1]], UNDER_SHADE.y);
    }
    if (!solid.has(key(x, y - 1, z))) quad([[x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1]], UNDER_SHADE.y);
  }
  const lidded = new Set();
  for (const { x, y, z, ground } of voxels) {
    const column = `${x},${y}`;
    if (ground || z < cut || lidded.has(column) || solid.has(key(x, y, cut - 1))) continue;
    lidded.add(column);
    quad([[x, y, cut], [x + 1, y, cut], [x + 1, y + 1, cut], [x, y + 1, cut]], UNDER_SHADE.top);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

/* Whether a plan point lies inside the outline loops (even-odd, so a hole
   in a room counts as outside it). */
function inside(loops, [x, y]) {
  let hit = false;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i, i += 1) {
      const [xi, yi] = loop[i];
      const [xj, yj] = loop[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
  }
  return hit;
}

function stateOf(uid, view, neighborIds) {
  if (uid === view.current_room.uid) return "current";
  if (neighborIds.has(uid)) return "reachable";
  const room = view.rooms.find((r) => r.uid === uid);
  if (!room) return null;
  if (room.visited) return "visited";
  if (room.seen) return "seen";
  return null;
}

export function createFloorplanScene() {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  scene.add(group);
  const barGeometry = new THREE.BoxGeometry(1, 1, 1);

  let plan = null;
  let data = null;
  // The place's model as the map draws it outside (markers.js), or null.
  let outside = null;
  // The storeys under the player's built from it, kept while the model and
  // the floor cut at stay the same: [model, cut, geometry].
  let underKept = null;
  let pickables = [];
  let fighting = false;
  // The current room's wall material, recoloured in place when a fight
  // starts or ends rather than rebuilding the floor.
  let hereMaterial = null;
  let hereBorderMaterial = null;
  // The dark edge of the line round the player's room (hereBand).
  let hereEdgeMaterial = null;
  // The rooms drawn on this floor, for their names (labels()).
  let shownSpaces = [];
  // The people in the place (setPeople), their figures, and each room's
  // crowd as labels() tells it.
  let people = [];
  let crowdMesh = null;
  let crowds = new Map();
  // Each figure drawn, {person, box} with the box in the group's own frame,
  // for the name tooltip over it (personAt).
  let figureSpots = [];
  const crowdSpots = new Map();
  // Where the doors on this floor stand on their walls (doorOnWall).
  let doorSpots = [];
  // The room the player was in before this one (render), or null.
  let cameFrom = null;
  // The player's room's outline on the floor being drawn, in cells (onHere),
  // and the cut wall-top lines of the rooms that share its walls.
  let hereLoops = null;
  const hereCaps = new Map();
  const wallsByUid = new Map();
  const popStarts = new Map();
  // The group the floor being drawn goes into, and whether its rooms can be
  // clicked: in the stacked view every floor is its own group, and only the
  // player's floor takes clicks.
  let target = group;
  let pickable = true;
  let stacked = false;
  // How far above the ground the player's floor stands, in world units of
  // this scene (render).
  let lift = 0;

  function clear() {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((node) => {
        if (node.geometry && node.geometry !== barGeometry && !node.geometry.userData.kept) node.geometry.dispose();
        if (node.material) [].concat(node.material).forEach((m) => m.dispose());
      });
    }
    pickables = [];
    wallsByUid.clear();
    hereMaterial = null;
    hereBorderMaterial = null;
    hereEdgeMaterial = null;
    shownSpaces = [];
    crowdMesh = null;
    crowds = new Map();
    figureSpots = [];
  }

  /* The people in each room shown on the player's floor, as figures (none
     in the stacked view). Redrawn on its own when only the people change. */
  function drawPeople() {
    if (crowdMesh) {
      group.remove(crowdMesh);
      for (const mesh of crowdMesh.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
      crowdMesh = null;
    }
    crowds = new Map();
    figureSpots = [];
    if (!plan || !data || stacked || !people.length) return;
    const byRoom = new Map();
    const out = figureBuffers();
    const you = people.find((person) => person.player);
    const yours = you ? yourSpot() : null;
    // The player (main.js) stands apart from the room's crowd (addYou), and
    // their companions in a party at their back (addParty).
    const party = [];
    for (const person of people) {
      if (person.player) continue;
      if (yours && person.room === yours.room && Number.isInteger(person.follows) && !person.down) {
        party.push(person);
        continue;
      }
      if (!byRoom.has(person.room)) byRoom.set(person.room, []);
      byRoom.get(person.room).push(person);
    }
    for (const space of shownSpaces) {
      const here = byRoom.get(space.uid);
      if (!here?.length || space.kind === "stair") continue;
      const spots = figureSpotsIn(space, space.uid === yours?.room ? yours.at : null);
      const shown = here.slice(0, spots.length);
      let tallest = 16;
      shown.forEach((person, i) => {
        const [sx, sy] = spots[i];
        const voxels = figureVoxels(person.outfit, {
          uid: person.uid, hostile: person.hostile, down: person.down, bones: person.bones, creature: person.creature,
        });
        const x = sx * CELL, y = sy * CELL;
        addFigure(out, voxels,
          { x, y, z: 0.5, size: FIGURE_VOXEL, bake: true, turn: towardDoor(space.uid, sx, sy) });
        // The figure's own size (a person 8 by 4 and 16 tall standing; an
        // ogre or a spider bigger), centred as addFigure centres it; turned,
        // its wider side either way.
        const size = figureExtent(voxels);
        tallest = Math.max(tallest, size.h);
        const hx = (Math.max(size.w, size.d) / 2) * FIGURE_VOXEL, hy = hx;
        figureSpots.push({ person, box: new THREE.Box3(
          new THREE.Vector3(x - hx, y - hy, 0.5),
          new THREE.Vector3(x + hx, y + hy, 0.5 + size.h * FIGURE_VOXEL)) });
      });
      crowds.set(space.uid, {
        boxes: spots.slice(0, shown.length).map(([sx, sy]) =>
          [(sx - FIGURE_HALF) * CELL, (sy - FIGURE_HALF) * CELL, (sx + FIGURE_HALF) * CELL, (sy + FIGURE_HALF) * CELL]),
        height: FIGURE_VOXEL * tallest,
        more: here.length - shown.length,
      });
    }
    if (yours) addYou(out, you, yours);
    if (yours && party.length) addParty(out, party, yours);
    if (!out.positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(out.colors, 3));
    // Their dark outline (people.js), so a figure in plain cloth reads on a
    // pale floor, as the city's people do.
    const shell = new THREE.BufferGeometry();
    shell.setAttribute("position", new THREE.Float32BufferAttribute(out.outline, 3));
    crowdMesh = new THREE.Group();
    crowdMesh.add(
      new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })),
      new THREE.Mesh(shell, new THREE.MeshBasicMaterial({ color: FIGURE_OUTLINE, side: THREE.BackSide })));
    group.add(crowdMesh);
  }

  /* The player's figure, YOU_INSIDE cells into their room from the door
     they came in by (the one shared with the room they were in before,
     cameFrom), else its way outside, else any of its doors; facing into the
     room. A room with no door drawn: where its crowd would stand. */
  function yourSpot() {
    const uid = data.current_room.uid;
    const space = shownSpaces.find((s) => s.uid === uid);
    if (!space) return null;
    const mine = doorSpots.filter((door) => door.rooms.includes(uid));
    const door = mine.find((d) => cameFrom && d.rooms.includes(cameFrom))
      || mine.find((d) => d.rooms.some((room) => !room)) || mine[0];
    let at = crowdSpot(space), turn = 0;
    if (door) {
      // Off the wall the door runs along, to whichever side is the room.
      const nx = -Math.sin(door.angle), ny = Math.cos(door.angle);
      const [px, py] = door.point;
      const side = insideLoops(outlineOf(space), px + nx * YOU_INSIDE, py + ny * YOU_INSIDE) ? 1 : -1;
      at = [px + side * nx * YOU_INSIDE, py + side * ny * YOU_INSIDE];
      turn = Math.atan2(side * nx, -side * ny);
    }
    return { room: uid, at, turn };
  }

  /* The player's figure where yourSpot puts it. */
  function addYou(out, you, { at, turn }) {
    const voxels = figureVoxels(you.outfit, { uid: you.uid, down: you.down });
    const x = at[0] * CELL, y = at[1] * CELL;
    addFigure(out, voxels, { x, y, z: 0.5, size: FIGURE_VOXEL, bake: true, turn });
    const size = figureExtent(voxels);
    const half = (Math.max(size.w, size.d) / 2) * FIGURE_VOXEL;
    figureSpots.push({ person: you, box: new THREE.Box3(
      new THREE.Vector3(x - half, y - half, 0.5), new THREE.Vector3(x + half, y + half, 0.5 + size.h * FIGURE_VOXEL)) });
  }

  /* The player's companions where partySpots puts them, in the order they
     joined, facing the way the player faces. */
  function addParty(out, party, { room, at, turn }) {
    const space = shownSpaces.find((s) => s.uid === room);
    if (!space) return;
    const spots = partySpots(outlineOf(space), at, turn, party.length);
    [...party].sort((a, b) => a.follows - b.follows).forEach((person, i) => {
      const voxels = figureVoxels(person.outfit, {
        uid: person.uid, hostile: person.hostile, down: person.down, bones: person.bones, creature: person.creature,
      });
      const x = spots[i][0] * CELL, y = spots[i][1] * CELL;
      addFigure(out, voxels, { x, y, z: 0.5, size: FIGURE_VOXEL, bake: true, turn });
      const size = figureExtent(voxels);
      const half = (Math.max(size.w, size.d) / 2) * FIGURE_VOXEL;
      figureSpots.push({ person, box: new THREE.Box3(
        new THREE.Vector3(x - half, y - half, 0.5), new THREE.Vector3(x + half, y + half, 0.5 + size.h * FIGURE_VOXEL)) });
    });
  }

  /* The turn (addFigure's: 0 faces -y) that faces a figure at (x, y), in
     cells, toward the nearest door of room `uid` on this floor (doorSpots);
     0 in a room with none drawn. */
  function towardDoor(uid, x, y) {
    let best = null, bestDistance = Infinity;
    for (const { point, rooms } of doorSpots) {
      if (!rooms.includes(uid)) continue;
      const distance = Math.hypot(point[0] - x, point[1] - y);
      if (distance < bestDistance) { best = point; bestDistance = distance; }
    }
    return best && bestDistance > 1e-6 ? Math.atan2(best[0] - x, y - best[1]) : 0;
  }

  /* The people in the place, by room (game/people_map.py), the player
     among them (main.js). */
  function setPeople(list) {
    people = list || [];
    drawPeople();
  }

  /* A box along from-to; `past` runs it on beyond each end by half its
     thickness, so bars meeting at a corner close it. */
  function bar(from, to, height, material, z = 0, thickness = BAR, past = true) {
    const dx = (to[0] - from[0]) * CELL;
    const dy = (to[1] - from[1]) * CELL;
    const length = Math.hypot(dx, dy);
    if (length < 1e-3) return null;
    const mesh = new THREE.Mesh(barGeometry, material);
    mesh.scale.set(length + (past ? thickness : 0), thickness, height);
    mesh.position.set(((from[0] + to[0]) / 2) * CELL, ((from[1] + to[1]) / 2) * CELL, z + height / 2);
    mesh.rotation.z = Math.atan2(dy, dx);
    return mesh;
  }

  /* Where this room's people stand (scatterSpots), worked out once per room
     and player spot. */
  function figureSpotsIn(space, avoid = null) {
    const key = `scatter|${space.uid}|${avoid ? avoid.join(",") : ""}`;
    if (!crowdSpots.has(key)) crowdSpots.set(key, scatterSpots(outlineOf(space), space.label, space.uid, avoid));
    return crowdSpots.get(key);
  }

  /* The roomiest spot clear of the room's name (crowdSpotIn): where the
     player stands in a room with no door drawn. */
  function crowdSpot(space, avoid = null) {
    const key = avoid ? `${space.uid}|${avoid.join(",")}` : space.uid;
    if (!crowdSpots.has(key)) crowdSpots.set(key, crowdSpotIn(outlineOf(space), space.label, avoid));
    return crowdSpots.get(key);
  }

  function outlineOf(space) {
    // A cave's room is drawn as its share of the rock, not its square cells.
    const fills = plan.rock?.[space.floor]?.fills?.[space.uid];
    return fills && fills.length ? fills : space.outline;
  }

  /* Whether the wall from a to b runs along the player's room's outline
     (hereLoops): its ends and middle all on it. */
  function onHere(a, b) {
    if (!hereLoops) return false;
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return [a, mid, b].every(([x, y]) => wallDistance(hereLoops, x, y) < ON_HERE);
  }

  /* The line along the top of another room's wall where it is the player's
     room's wall too: cut with it. One material per colour per floor. */
  function hereCutCap(color) {
    if (!hereCaps.has(color)) hereCaps.set(color, cutawayMaterial(color));
    return hereCaps.get(color);
  }

  function addSpace(space, state, coveredAbove) {
    const room = data.rooms.find((r) => r.uid === space.uid);
    const loops = outlineOf(space);
    const shape = shapeOf(loops);
    if (!shape) return;
    // Stacked, the building is one model in one set of colours, whatever
    // the player knows of each room.
    // Open ground has no walls, ceiling or roof of its own: only the
    // place's edge is walled, where nothing of this floor is beyond it.
    // An outdoor place's area that is a building (its `roof`, Room.roof) is
    // walled and roofed like any room.
    const open = stacked && Boolean(space.outdoor) && !space.roof;
    const fillColor = open ? STACK_GROUND : STACK_FLOOR;
    const color = state === "current" ? hereColor(fighting)
      : room?.locked ? LOCKED_COLOR : COLORS[state];
    const walls = new THREE.Group();
    // Only the player's room is cut away (user, 2026-12-02): its own walls,
    // and any other room's wall that runs along its outline (onHere) --
    // two rooms each draw the wall they share.
    const mine = state === "current";
    const material = mine ? cutawayMaterial(color) : flat(color);
    // In the flat views a room is drawn in what it is made of (floor-look.js):
    // its floor and walls in their material's blocks, lit as the world is,
    // dim if only seen; its state shows in the bright line along its walls'
    // tops and on the floor under them. Stacked, one colour for the building.
    const cave = Boolean(plan.rock?.[space.floor]?.fills?.[space.uid]?.length);
    const look = stacked ? null : lookOf(space, room, cave, data.poi_archetype);
    const known = KNOWN_LIGHT[state] ?? 1;
    const faceMaterial = stacked ? flat(STACK_WALL)
      : surfaceMaterial(look.wall, look, { cell: CELL, known, cut: mine ? cutaway : null });
    // This room's wall where it is the player's room's too: cut with it.
    let sharedMaterial = null;
    const faceFor = (a, b) => {
      if (stacked || mine || !onHere(a, b)) return faceMaterial;
      sharedMaterial ||= surfaceMaterial(look.wall, look, { cell: CELL, known, cut: cutaway });
      return sharedMaterial;
    };
    // In the flat views the floor is a slab as thick as a wall, its top at
    // z = 0 and its edges its material a shade darker, so a room reads as a
    // solid piece (user, 2026-12-01). Never cut away: it hides nothing.
    // Stacked, a flat sheet as before.
    const slabMaterial = stacked ? null
      : surfaceMaterial(look.floor, look, { cell: CELL, known, shade: 0.7 });
    // The line round the player's room on its floor (hereBand), never cut:
    // where the cutaway takes a wall away, the room's edge still shows.
    const borderMaterial = stacked || state !== "current" ? null : flat(color);
    if (state === "current" && !stacked) {
      hereMaterial = material;
      hereBorderMaterial = borderMaterial;
    }
    const fill = stacked
      ? new THREE.Mesh(new THREE.ShapeGeometry(shape), flat(fillColor))
      : new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: FLOOR_SLAB, bevelEnabled: false }),
        [surfaceMaterial(look.floor, look, { cell: CELL, known }), slabMaterial]);
    if (!stacked) fill.position.z = -FLOOR_SLAB;
    fill.userData.roomUid = space.uid;
    fill.userData.reachable = state === "reachable";
    // Stacked, a cave room's floor is under its rock: still clickable, not drawn.
    if (stacked && plan.rock?.[space.floor]?.fills?.[space.uid]?.length) fill.visible = false;
    target.add(fill);
    if (pickable) pickables.push(fill);
    // Stacked, a cave room has no walls: its floor's rock mass covers it
    // (caveMass, drawn once per floor by drawFloor).
    if (stacked && plan.rock?.[space.floor]?.fills?.[space.uid]?.length) return;
    // Stacked, every room has a lid at the top of its walls: the roof, or
    // the ceiling under the floor above. Not clickable.
    if (stacked && !open) {
      // Its outer edge only: a stairwell's hole in the floor is no hole in
      // the roof.
      const lid = new THREE.Shape(shape.getPoints());
      const roof = new THREE.Mesh(new THREE.ShapeGeometry(lid), flat(ROOF_COLOR));
      // Level with the walls' tops, which are roof-coloured (roofed below),
      // so roof and walls meet flush with no ridge.
      roof.position.z = STORY;
      target.add(roof);
      // Open to the sky: the building's roof over it, if it has one. Below
      // ground a room's lid is the ground over it, never a pitched roof.
      if (!hasAbove(space) && !belowGround(space)) {
        const loop = biggestLoop(loops).map(([x, y]) => [x * CELL, y * CELL]);
        const top = roofMesh(loop, roofForRoom(space.roof || plan.roof, loop), ROOF_COLOR);
        if (top) { top.position.z = STORY; target.add(top); }
      }
    }
    // A wall two rooms share is drawn twice, once for each. Equal bars put
    // their side faces in the same plane and the two colours z-fight into a
    // hatched stripe, so the higher-ranked room's bar is a touch taller AND
    // thicker: it wholly encloses the other's, and its colour runs unbroken.
    const rank = WALL_RANK[state] ?? 0;
    // Stacked, a wall runs the whole story, up to the floor above.
    const height = stacked ? STORY : WALL_HEIGHT * (1 + 0.03 * rank);
    const thickness = BAR * (1 + 0.12 * rank);
    // A gap is left in the wall wherever a door stands, so the door fills
    // it rather than being drawn over a wall whose bars, bending round a
    // cave's curve, would poke through it. The cut is widened by half the
    // bar's thickness because a bar runs that far past its ends.
    const cut = DOOR_LENGTH / 2 / CELL + thickness / 2 / CELL;
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i += 1) {
        for (const [from, to] of outsideDoors(loop[i], loop[(i + 1) % loop.length], cut, space.uid)) {
          for (const [a, b] of uncovered(from, to, (x, y) => coveredAbove(x, y, rank))) {
            if (open && !atEdge(space, a, b)) continue;
            // The dim face, and the bright line along its top: a hair
            // thicker and proud of it, so the two never share a plane. The
            // line's depth is the same for every rank, so a higher rank's
            // face and line still enclose a lower one's.
            if (stacked) {
              // One block the full story, its top the roof's colour; open
              // ground's edge only a kerb, so a street does not read as a room.
              const block = bar(a, b, open ? KERB : height, roofed(faceMaterial), 0, thickness);
              if (block) walls.add(block);
              continue;
            }
            // Down to the floor slab's underside, so the two are flush.
            const face = bar(a, b, height - BAR + FLOOR_SLAB, faceFor(a, b), -FLOOR_SLAB, thickness);
            if (face) walls.add(face);
            // The player's room is marked by the line round its floor alone
            // (hereBand): a second line along its wall tops read as a
            // tangle of red where walls met at doors.
            if (state === "current") continue;
            // The line along the top, the room's state colour: no further
            // than the wall itself, or at a door its ends crossed the door
            // and the next room's line in a cross.
            const top = bar(a, b, BAR * 1.1, onHere(a, b) ? (hereCutCap(color)) : material, height - BAR,
              thickness * 1.1, false);
            if (top) walls.add(top);
          }
        }
      }
    }
    if (state === "current" && !stacked) hereBand(space, loops, thickness, borderMaterial);
    target.add(walls);
    wallsByUid.set(space.uid, walls);
  }

  /* The room the player stands in is drawn round on its floor, as the city
     draws the street under their feet: one unbroken strip just inside its
     walls (`wall` thick), following every bend and curve of its outline,
     open where its doors are, in the here colour (red in a fight:
     `material`), with a dark edge on its inner side so it stands off any
     floor. Each loop is offset inward at its corners by the mitre (capped,
     so a sharp corner does not spike). */
  function hereBand(space, loops, wall, material) {
    const near = wall / 2 / CELL;
    const mid = near + HERE_BAND / CELL;
    const far = mid + HERE_EDGE / CELL;
    const cut = DOOR_LENGTH / 2 / CELL + wall / 2 / CELL;
    const band = [], edge = [];
    for (const loop of loops) {
      const n = loop.length;
      if (n < 3) continue;
      const normals = inwardNormals(loops, loop);
      // Vertex i moved `d` cells into the room.
      const inset = (i, d) => {
        const a = normals[(i - 1 + n) % n], b = normals[i % n];
        let mx = a[0] + b[0], my = a[1] + b[1];
        const ml = Math.hypot(mx, my) || 1;
        mx /= ml; my /= ml;
        const reach = d / Math.max(0.35, mx * b[0] + my * b[1]);
        return [loop[i % n][0] + mx * reach, loop[i % n][1] + my * reach];
      };
      for (let i = 0; i < n; i += 1) {
        const p = loop[i], q = loop[(i + 1) % n];
        const length2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
        if (length2 < 1e-12) continue;
        const along = ([x, y]) => ((x - p[0]) * (q[0] - p[0]) + (y - p[1]) * (q[1] - p[1])) / length2;
        const corners = [near, mid, far].map((d) => [inset(i, d), inset(i + 1, d)]);
        const at = (t, k) => {
          const [s0, s1] = corners[k];
          return [s0[0] + (s1[0] - s0[0]) * t, s0[1] + (s1[1] - s0[1]) * t];
        };
        for (const [a, b] of outsideDoors(p, q, cut, space.uid)) {
          const ta = along(a), tb = along(b);
          band.push([at(ta, 0), at(tb, 0), at(tb, 1), at(ta, 1)]);
          edge.push([at(ta, 1), at(tb, 1), at(tb, 2), at(ta, 2)]);
        }
      }
    }
    hereEdgeMaterial ||= flat(FIGURE_OUTLINE);
    for (const [quads, mat] of [[band, material], [edge, hereEdgeMaterial]]) {
      if (!quads.length) continue;
      const positions = [];
      for (const [a, b, c, d] of quads) {
        for (const [x, y] of [a, b, c, a, c, d]) positions.push(x * CELL, y * CELL, FLOOR_BORDER);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      target.add(new THREE.Mesh(geometry, mat));
    }
  }

  /* Each edge's unit normal pointing into the room (edge i runs from point i
     to i + 1), the same way round the whole loop: whichever way most of its
     edges' middles, stepped a little that way, land inside the room. */
  function inwardNormals(loops, loop) {
    const n = loop.length;
    const normals = [];
    let votes = 0;
    for (let i = 0; i < n; i += 1) {
      const [ax, ay] = loop[i], [bx, by] = loop[(i + 1) % n];
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / length, ny = (bx - ax) / length;
      normals.push([nx, ny]);
      if (length > 0.05) votes += insideLoops(loops, (ax + bx) / 2 + nx * 0.03, (ay + by) / 2 + ny * 0.03) ? 1 : -1;
    }
    return votes >= 0 ? normals : normals.map(([x, y]) => [-x, -y]);
  }

  /* The parts of the wall from a to b not lying inside a room whose walls
     outrank it. Two rooms' outlines do not always meet exactly -- a round
     hall's curve can cut across its square neighbour's corner -- and where
     they cross, the lower room's wall ran through the higher one's floor in
     its own colour. Tested in short steps along the wall, by each step's
     middle. */
  function uncovered(a, b, covered) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(length / COVER_STEP));
    const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const pieces = [];
    let start = null;
    for (let i = 0; i < steps; i += 1) {
      const [mx, my] = at((i + 0.5) / steps);
      if (covered(mx, my)) {
        if (start !== null) { pieces.push([at(start / steps), at(i / steps)]); start = null; }
      } else if (start === null) {
        start = i;
      }
    }
    if (start !== null) pieces.push([at(start / steps), b]);
    return pieces;
  }

  /* The parts of the wall from a to b that lie outside every door's circle
     of radius r (doorSpots, set by render()) -- the doors of room `uid`
     only: a door cuts its own two rooms' walls, never a neighbour's that
     happens to pass near it, which no door then filled. */
  function outsideDoors(a, b, r, uid) {
    let pieces = [[a, b]];
    for (const { point: [cx, cy], rooms } of doorSpots) {
      if (!rooms.includes(uid)) continue;
      const next = [];
      for (const [[ax, ay], [bx, by]] of pieces) {
        const dx = bx - ax;
        const dy = by - ay;
        const qa = dx * dx + dy * dy;
        const qb = 2 * ((ax - cx) * dx + (ay - cy) * dy);
        const qc = (ax - cx) ** 2 + (ay - cy) ** 2 - r * r;
        const disc = qb * qb - 4 * qa * qc;
        if (qa < 1e-12 || disc <= 0) { next.push([[ax, ay], [bx, by]]); continue; }
        const t1 = (-qb - Math.sqrt(disc)) / (2 * qa);
        const t2 = (-qb + Math.sqrt(disc)) / (2 * qa);
        if (t2 <= 0 || t1 >= 1) { next.push([[ax, ay], [bx, by]]); continue; }
        const at = (t) => [ax + dx * t, ay + dy * t];
        if (t1 > 0) next.push([[ax, ay], at(t1)]);
        if (t2 < 1) next.push([at(t2), [bx, by]]);
      }
      pieces = next;
    }
    return pieces;
  }

  /* Where a door sits on the wall as drawn. The plan's point and angle are
     on the cell grid, but a cave's walls are its smoothed rock outline, so
     the door is moved onto the nearest stretch of the drawn outline and
     turned to run along it there (the chord between the points half a door
     either way along the wall, so a jagged edge does not tip it). */
  function doorOnWall(door) {
    const fallback = { point: door.point, angle: door.angle ?? 0 };
    const space = plan.spaces.find((s) => s.uid === door.a);
    if (!space) return fallback;
    const [px, py] = door.point;
    let best = null;
    for (const loop of outlineOf(space)) {
      for (let i = 0; i < loop.length; i += 1) {
        const [ax, ay] = loop[i];
        const [bx, by] = loop[(i + 1) % loop.length];
        const lx = bx - ax;
        const ly = by - ay;
        const len2 = lx * lx + ly * ly;
        if (len2 < 1e-12) continue;
        const t = Math.max(0, Math.min(1, ((px - ax) * lx + (py - ay) * ly) / len2));
        const qx = ax + lx * t;
        const qy = ay + ly * t;
        const d = Math.hypot(px - qx, py - qy);
        if (!best || d < best.d) best = { d, loop, i, t, point: [qx, qy] };
      }
    }
    if (!best || best.d > 1) return fallback;
    const half = DOOR_LENGTH / 2 / CELL;
    const [x1, y1] = along(best.loop, best.i, best.t, -half);
    const [x2, y2] = along(best.loop, best.i, best.t, half);
    return { point: best.point, angle: Math.atan2(y2 - y1, x2 - x1) };
  }

  /* The point `dist` cells along a loop (backwards when negative) from the
     point `t` of the way along its segment i. */
  function along(loop, i, t, dist) {
    const n = loop.length;
    const step = dist < 0 ? -1 : 1;
    let left = Math.abs(dist);
    let [x, y] = [
      loop[i][0] + (loop[(i + 1) % n][0] - loop[i][0]) * t,
      loop[i][1] + (loop[(i + 1) % n][1] - loop[i][1]) * t,
    ];
    let next = step > 0 ? (i + 1) % n : i;
    for (let k = 0; k <= n; k += 1) {
      const [nx, ny] = loop[next];
      const seg = Math.hypot(nx - x, ny - y);
      if (seg >= left) {
        return seg < 1e-9 ? [x, y] : [x + ((nx - x) * left) / seg, y + ((ny - y) * left) / seg];
      }
      left -= seg;
      [x, y] = [nx, ny];
      next = (next + step + n) % n;
    }
    return [x, y];
  }

  function addDoor(door, { point, angle }, locked) {
    const [px, py] = point;
    const half = DOOR_LENGTH / 2 / CELL;
    // `angle` runs along the wall; the door is that stretch of it lit up,
    // just thicker and taller than the wall either side so it covers it.
    const dx = Math.cos(angle) * half;
    const dy = Math.sin(angle) * half;
    const outside = !door.b;
    const color = stacked ? STACK_DOOR : locked ? LOCKED_COLOR : outside ? EXIT_COLOR : DOOR_COLOR;
    // Stacked, a door is a third of the story tall, with wall over it up
    // to the ceiling.
    const inCave = (uid) => Boolean(plan.rock?.[door.floor]?.fills?.[uid]?.length);
    // Stacked, open ground has no walls (addSpace), so a way between two
    // streets, or out of one, is no door: drawn, it stood a story tall alone.
    const onOpen = (uid) => Boolean(plan.spaces.find((s) => s.uid === uid)?.outdoor);
    if (stacked && onOpen(door.a) && (!door.b || onOpen(door.b))) return;
    if (stacked && (inCave(door.a) || (door.b && inCave(door.b)))) {
      if (outside && !stacked) addExitArrow(door, point, angle, color);
      return;
    }
    const doorHeight = stacked ? STORY / 3 : WALL_HEIGHT + BAR;
    // The door runs along the wall's own line through the gap the walls
    // leave for it (addSpace), so where a cave's wall curves the door
    // curves with it and meets the wall at both ends; a straight piece
    // left slivers open there. Straight only where no outline passes.
    const spans = doorSpans(door, point);
    const pieces = spans.length ? spans : [[[px - dx, py - dy], [px + dx, py + dy]]];
    // Cut only in the player's room's walls (addSpace).
    const here = data.current_room.uid;
    const doorMaterial = stacked ? flat(color)
      : door.a === here || door.b === here ? cutawayMaterial(color) : flat(color);
    const lintelMaterial = stacked ? roofed(flat(STACK_WALL)) : null;
    for (const [a, b] of pieces) {
      // In the flat views, down through the floor slab like the walls.
      const sunk = stacked ? 0 : FLOOR_SLAB;
      const piece = bar(a, b, doorHeight + sunk, doorMaterial, -sunk, BAR * 1.5);
      if (piece) target.add(piece);
      const lintel = stacked && bar(a, b, STORY - doorHeight, lintelMaterial, doorHeight, BAR * 1.5);
      if (lintel) target.add(lintel);
    }
    // Stacked, a model of the building: no flat map marks on the ground.
    if (outside && !stacked) addExitArrow(door, point, angle, color);
  }

  /* A window in the flat views: a pane along the wall at its point, cut
     away with the player's room's walls as a door is. */
  function addWindow(pane) {
    const [px, py] = pane.point;
    const half = WINDOW_LENGTH / 2 / CELL;
    const dx = Math.cos(pane.angle) * half, dy = Math.sin(pane.angle) * half;
    const material = pane.a === data.current_room.uid ? cutawayMaterial(WINDOW_COLOR) : flat(WINDOW_COLOR);
    const tall = WALL_HEIGHT * 0.38;
    const piece = bar([px - dx, py - dy], [px + dx, py + dy], tall, material, WALL_HEIGHT / 2 - tall / 2, BAR * 1.6);
    if (piece) target.add(piece);
  }

  /* The stretches of the outlines of the door's rooms -- both, since a
     cave's two rooms' outlines need not run on one line -- that lie within
     the door's half-length of its point: the walls the door replaces, in
     cells. */
  function doorSpans(door, [cx, cy]) {
    // As far as the widest cut any wall leaves for it (addSpace: half a door
    // plus half the thickest wall), so it fills every cut.
    const r = (DOOR_LENGTH / 2 + BAR * (1 + 0.12 * WALL_RANK.current) / 2) / CELL;
    const spans = [];
    for (const uid of [door.a, door.b]) {
      const space = uid && plan.spaces.find((s) => s.uid === uid);
      if (!space) continue;
      for (const loop of outlineOf(space)) {
        for (let i = 0; i < loop.length; i += 1) {
          const [ax, ay] = loop[i];
          const [bx, by] = loop[(i + 1) % loop.length];
          // Where the segment a + t(b - a) is within r of the point.
          const ex = bx - ax, ey = by - ay, fx = ax - cx, fy = ay - cy;
          const qa = ex * ex + ey * ey;
          if (qa < 1e-12) continue;
          const qb = 2 * (fx * ex + fy * ey);
          const qc = fx * fx + fy * fy - r * r;
          const disc = qb * qb - 4 * qa * qc;
          if (disc <= 0) continue;
          const root = Math.sqrt(disc);
          const t0 = Math.max(0, (-qb - root) / (2 * qa));
          const t1 = Math.min(1, (-qb + root) / (2 * qa));
          if (t1 - t0 < 1e-6) continue;
          spans.push([[ax + ex * t0, ay + ey * t0], [ax + ex * t1, ay + ey * t1]]);
        }
      }
    }
    return spans;
  }

  /* The arrow beyond a door to the outside, flat on the ground and pointing
     away from the room it opens out of: of the wall's two sides, the one
     not inside that room. Square to the wall, its base against the door. */
  function addExitArrow(door, point, angle, color) {
    const space = plan.spaces.find((s) => s.uid === door.a);
    if (!space) return;
    let nx = -Math.sin(angle);
    let ny = Math.cos(angle);
    const [px, py] = point;
    if (inside(outlineOf(space), [px + nx * 0.3, py + ny * 0.3])) { nx = -nx; ny = -ny; }
    const shape = new THREE.Shape();
    // A solid arrowhead pointing along +x, its tip at the origin: a notched
    // dart was too thin to read once the tilt foreshortened it.
    shape.moveTo(0, 0);
    shape.lineTo(-EXIT_ARROW, EXIT_ARROW * 0.6);
    shape.lineTo(-EXIT_ARROW, -EXIT_ARROW * 0.6);
    shape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shape), flat(color));
    const reach = BAR + EXIT_ARROW;
    arrow.position.set(px * CELL + nx * reach, py * CELL + ny * reach, BAR);
    arrow.rotation.z = Math.atan2(ny, nx);
    target.add(arrow);
    // Clicking it leaves the place, from the room it opens out of (the
    // server lets a player out only from there). Its hit area is a disc a
    // little wider than the arrow, never drawn, so it is easy to hit.
    const hit = new THREE.Mesh(new THREE.CircleGeometry(EXIT_ARROW * 1.1, 16), flat(color));
    hit.visible = false;
    hit.position.set(px * CELL + nx * (BAR + EXIT_ARROW / 2), py * CELL + ny * (BAR + EXIT_ARROW / 2), BAR);
    hit.userData.exit = true;
    hit.userData.reachable = door.a === data.current_room.uid;
    target.add(hit);
    if (pickable) pickables.push(hit);
  }

  /* A stairwell on this floor: a flat tile at its centre, facing the
     camera however the map is turned, with an up arrow, a down arrow or
     both. It was a 3D cone on the stair's first cell, off the room's
     centre, and only while the player stood in the stairwell.

     Standing in it, the tile is the way on: clicked, it takes them to the
     room at the other end -- the top half up and the bottom half down when
     it goes both ways. Next door to it, it is the stairwell itself, clicked
     like any reachable room. Further off, it only marks where the stairs
     are. */
  function addStairIcon(space, state, ways, neighborIds) {
    const here = state === "current";
    const up = ways.up && (!here || neighborIds.has(ways.up)) ? ways.up : null;
    const down = ways.down && (!here || neighborIds.has(ways.down)) ? ways.down : null;
    if (!up && !down) return;
    const lit = here || state === "reachable";
    const color = lit ? COLORS.reachable : COLORS.visited;
    const icon = new THREE.Sprite(new THREE.SpriteMaterial({
      map: stairTexture(Boolean(up), Boolean(down), color),
      // Walls, floors and roofs hide it like anything else (user,
      // 2026-12-02: it showed through the floors).
      transparent: true, depthTest: true,
    }));
    icon.renderOrder = 10;
    // The tile the player stands on is the one they click to change floor:
    // drawn larger, so each of its two arrows is a target worth aiming at.
    const markerSize = here ? HERE_MARKER_SIZE : MARKER_SIZE;
    icon.scale.set(markerSize, markerSize, 1);
    icon.userData.stair = { up: Boolean(up), down: Boolean(down), color, hot: null };
    // Over the floor, at the room's centre, raised by half its size so the
    // floor does not hide its lower half now that it is depth-tested.
    icon.position.set(space.label[0] * CELL, space.label[1] * CELL, markerSize * 0.55);
    if (here) {
      icon.userData.roomUid = up && down ? space.uid : (up || down);
      icon.userData.upUid = up;
      icon.userData.downUid = down;
    } else {
      icon.userData.roomUid = space.uid;
    }
    icon.userData.reachable = lit;
    target.add(icon);
    pickables.push(icon);
  }

  /* A way between floors from each stairwell on this floor: the room at
     the other end going up, and going down. */
  function stairWays(floor) {
    const levels = plan.levels || [];
    const ways = new Map();
    for (const vertical of plan.verticals || []) {
      for (const [mine, other] of [[vertical.a, vertical.b], [vertical.b, vertical.a]]) {
        if (floorOf(mine) !== floor) continue;
        const entry = ways.get(mine) || {};
        const goesUp = (levels[floorOf(other)] ?? 0) > (levels[floor] ?? 0);
        entry[goesUp ? "up" : "down"] = other;
        ways.set(mine, entry);
      }
    }
    return ways;
  }

  function floorOf(uid) {
    return plan.spaces.find((space) => space.uid === uid)?.floor ?? 0;
  }

  function render(view, floorplan, model = null) {
    outside = model?.on_plan ? model : null;
    // The room left behind, for the door the player came in by (addYou).
    if (data?.current_room?.uid !== view.current_room?.uid) cameFrom = data?.current_room?.uid ?? null;
    data = view;
    plan = floorplan;
    clear();
    const neighborIds = new Set(view.neighbors.map((n) => n.room.uid));
    const floor = floorOf(view.current_room.uid);
    // Locked by the state's passages, not the plan's own word: a gate
    // opened in play (game/gates.py) stops being red the moment it opens,
    // without the plan being fetched again.
    const locked = new Set();
    for (const p of view.passages || []) {
      if (p.locked) locked.add(`${p.from_room_id}|${p.to_room_id}`).add(`${p.to_room_id}|${p.from_room_id}`);
    }
    if (!stacked) {
      // Above the ground, the building's floors under this one: one solid
      // storey each, walls round it and roof on top, its top flush under
      // the floor above -- no rooms, lines or names (user, 2026-12-02);
      // the world behind drops with them (groundBelow, main.js
      // drawWorldBehind).
      const levels = plan.levels || [];
      const mine = levels[floor] ?? floor;
      lift = Math.max(0, mine) * FLAT_STOREY;
      // From the place's model when it has one, so the storeys below show
      // the building's own outline as the map draws it outside: its roofs,
      // merlons and setbacks, in one flat colour.
      if (mine > 0 && outside) drawUnder(mine);
      else {
        levels.forEach((level, f) => {
          if (level >= 0 && level < mine) drawMass(f, (level - mine) * FLAT_STOREY - FLOOR_SLAB);
        });
      }
      drawFloor(floor, floor, neighborIds, locked);
    } else {
      lift = 0;
      // Every floor, every room, one fixed story (and a gap) apart by level, the
      // player's floor at z = 0 so labels and framing need no offset.
      const levels = plan.levels || [];
      const mine = levels[floor] ?? floor;
      const count = plan.floors?.length || 1 + Math.max(0, ...plan.spaces.map((s) => s.floor ?? 0));
      for (let f = 0; f < count; f += 1) {
        const floorGroup = new THREE.Group();
        floorGroup.position.z = ((levels[f] ?? f) - mine) * (STORY + FLOOR_GAP);
        group.add(floorGroup);
        target = floorGroup;
        pickable = f === floor;
        drawFloor(f, floor, neighborIds, locked);
      }
      target = group;
      pickable = true;
    }
    stepPop(performance.now());
    drawPeople();
    const current = plan.spaces.find((space) => space.uid === view.current_room.uid);
    const middle = current ? middleOf(current) : { x: 0, y: 0 };
    aimCutaway(middle, current);
    return middle;
  }

  /* The cutaway round the room at `middle` (middleOf): a circle reaching
     CUT_MARGIN past its corners; none in the stacked view. */
  function aimCutaway(middle, current) {
    cutaway.uCutFocus.value.set(middle.x, middle.y, 0);
    const loops = current ? outlineOf(current).map((loop) => loop.map(([x, y]) => [x * CELL, y * CELL])) : [];
    cutaway.uCutBack.value.image.data.set(cutBacks(loops, middle));
    cutaway.uCutBack.value.needsUpdate = true;
    cutaway.uCutEdge.value = CUT_EDGE * CELL;
    cutaway.uCutRadius.value = stacked || !middle.size ? 0
      : Math.hypot(middle.size.x, middle.size.y) / 2 + CUT_MARGIN * CELL;
  }

  /* One floor's rooms, walls, doors and (on the player's floor) stair
     tiles. In the stacked view a room nobody has seen is drawn too, in the
     dimmest colour. */
  function drawFloor(floor, playerFloor, neighborIds, locked) {
    const states = new Map();
    for (const space of plan.spaces) {
      if ((space.floor ?? 0) !== floor) continue;
      const state = stateOf(space.uid, data, neighborIds) || (stacked ? "seen" : null);
      if (state) states.set(space.uid, state);
    }
    const shown = new Set(states.keys());
    // Where each drawn door sits, before any wall is drawn: the walls leave
    // a gap there (addSpace).
    const doors = plan.doors.filter((door) =>
      door.floor === floor && shown.has(door.a) && (!door.b || shown.has(door.b)));
    doorSpots = doors.map((door) => ({ ...doorOnWall(door), rooms: [door.a, door.b] }));
    const hereSpace = plan.spaces.find((s) => s.uid === data.current_room.uid && s.floor === floor);
    hereLoops = hereSpace ? outlineOf(hereSpace) : null;
    hereCaps.clear();
    // Whether a point (in cells) lies inside a shown room whose walls
    // outrank `rank`: the wall there belongs to that room (uncovered).
    const ranked = plan.spaces.filter((space) => states.has(space.uid))
      .map((space) => ({ rank: WALL_RANK[states.get(space.uid)] ?? 0, loops: outlineOf(space) }));
    const coveredAbove = (x, y, rank) =>
      ranked.some((other) => other.rank > rank && insideLoops(other.loops, x, y));
    for (const space of plan.spaces) {
      if (!states.has(space.uid)) continue;
      addSpace(space, states.get(space.uid), coveredAbove);
      if (floor === playerFloor) shownSpaces.push(space);
    }
    doors.forEach((door, i) => {
      addDoor(door, doorSpots[i], door.b ? locked.has(`${door.a}|${door.b}`) : false);
    });
    // Stacked, the windows are the walls' dressing (dressWalls).
    if (!stacked) {
      for (const pane of plan.windows || []) {
        if (pane.floor === floor && states.has(pane.a)) addWindow(pane);
      }
    }
    if (stacked) dressWalls(floor, states);
    if (stacked) {
      const caves = plan.spaces.filter((space) => (space.floor ?? 0) === floor
        && plan.rock?.[floor]?.fills?.[space.uid]?.length);
      const mass = caves.length ? caveMass(caves, outlineOf, `${plan.entry}:${floor}`) : null;
      if (mass) target.add(mass);
    }
    // Stacked, no stair tiles: they are the flat map's marks.
    if (floor !== playerFloor || stacked) return;
    for (const [uid, ways] of stairWays(floor)) {
      const space = plan.spaces.find((s) => s.uid === uid);
      if (space && states.has(uid)) addStairIcon(space, states.get(uid), ways, neighborIds);
    }
  }

  /* The building under the player's floor, `mine` storeys up, as the
     place's model (mapgen/local/plan_model.py) is outside: every voxel of it
     below that floor, in UNDER_COLOR, its top flush under the floor. The
     bank of ground round its foot (`ground` voxels) is the world's, drawn
     behind (main.js drawWorldBehind). */
  function drawUnder(mine) {
    const { x0, y0, per, storey } = outside.on_plan;
    const cut = mine * storey;
    if (!underKept || underKept[0] !== outside || underKept[1] !== cut) {
      underKept?.[2].dispose();
      const geometry = underGeometry(outside.voxels, cut);
      geometry.userData.kept = true;
      underKept = [outside, cut, geometry];
    }
    const mesh = new THREE.Mesh(underKept[2], new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    // Voxel (i, j, z) to this scene: plan cells, CELL each, and a storey
    // of `storey` voxels FLAT_STOREY tall, the ground `mine` storeys down.
    mesh.scale.set(CELL / per, CELL / per, FLAT_STOREY / storey);
    mesh.position.set(x0 * CELL, y0 * CELL, -mine * FLAT_STOREY - FLOOR_SLAB);
    group.add(mesh);
  }

  /* One floor under the player's as a solid storey of the building, its
     bottom at `z`, for a place with no model to draw them from (drawUnder):
     every room of it raised a storey, in UNDER_COLOR, the rooms run
     together into one block. */
  function drawMass(floor, z) {
    const flat = (shade) => new THREE.MeshBasicMaterial({ color: new THREE.Color(UNDER_COLOR).multiplyScalar(shade) });
    const roof = flat(UNDER_SHADE.top);
    const wall = flat(UNDER_SHADE.x);
    for (const space of plan.spaces) {
      if ((space.floor ?? 0) !== floor || space.outdoor) continue;
      const shape = shapeOf(outlineOf(space));
      if (!shape) continue;
      const block = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: FLAT_STOREY, bevelEnabled: false }),
        [roof, wall]);
      block.position.z = z;
      group.add(block);
    }
  }

  /* Whether a room's floor is under the ground. */
  function belowGround(space) {
    const levels = plan.levels || [];
    return (levels[space.floor ?? 0] ?? (space.floor ?? 0)) < 0;
  }

  /* Whether the wall from a to b of open ground `space` is the place's
     edge: no other room of its floor just beyond it. */
  function atEdge(space, a, b) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-3) return false;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const nx = -(b[1] - a[1]) / length * 0.2, ny = (b[0] - a[0]) / length * 0.2;
    const floor = space.floor ?? 0;
    const beyond = (x, y) => plan.spaces.some((other) => other.uid !== space.uid
      && (other.floor ?? 0) === floor && insideLoops(outlineOf(other), x, y));
    return !beyond(mx + nx, my + ny) && !beyond(mx - nx, my - ny);
  }

  /* Whether a room has a room of the floor above over it (over its label
     point): if not, it is open to the sky and takes the building's roof. */
  function hasAbove(space) {
    const levels = plan.levels || [];
    const mine = levels[space.floor ?? 0] ?? (space.floor ?? 0);
    const upper = levels.findIndex((level) => level === mine + 1);
    if (upper < 0) return false;
    const [lx, ly] = space.label;
    return plan.spaces.some((other) => (other.floor ?? 0) === upper
      && insideLoops(outlineOf(other), lx, ly));
  }

  /* The stacked view's trim on one floor's outside walls (stack-dress.js):
     each run of wall with no room of this floor on one side of it, doorways
     left out, merlons along the top where a crenellated roof is open to
     the sky; and the floor plan's windows. Caves have none: their rock is their wall. */
  function dressWalls(floor, states) {
    const onFloor = plan.spaces.filter((space) => (space.floor ?? 0) === floor);
    const loopsOf = new Map(onFloor.map((space) => [space.uid, outlineOf(space)]));
    const insideAny = (x, y) => onFloor.some((space) => insideLoops(loopsOf.get(space.uid), x, y));
    const cut = (DOOR_LENGTH / 2 + BAR * (1 + 0.12 * WALL_RANK.current) / 2) / CELL;
    const walls = [];
    for (const space of onFloor) {
      if (!states.has(space.uid) || plan.rock?.[floor]?.fills?.[space.uid]?.length) continue;
      // Open ground's edge is the place's wall: plain, no windows.
      if (space.outdoor && !space.roof) continue;
      const loops = loopsOf.get(space.uid);
      const merlons = !hasAbove(space)
        && roofForRoom(space.roof || plan.roof, biggestLoop(loops)) === "crenellated";
      for (const loop of loops) {
        for (let i = 0; i < loop.length; i += 1) {
          for (const [a, b] of outsideDoors(loop[i], loop[(i + 1) % loop.length], cut, space.uid)) {
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (length < 1e-3) continue;
            const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
            const nx = -(b[1] - a[1]) / length * 0.2, ny = (b[0] - a[0]) / length * 0.2;
            if (insideAny(mx + nx, my + ny) && insideAny(mx - nx, my - ny)) continue;
            walls.push([[a[0] * CELL, a[1] * CELL], [b[0] * CELL, b[1] * CELL], merlons]);
          }
        }
      }
    }
    const thick = BAR * (1 + 0.12 * WALL_RANK.current);
    if (walls.length) {
      target.add(wallTrim(walls, { story: STORY, wall: thick, color: STACK_TRIM }));
    }
    // Each shown room's windows, where the plan put them (mapgen/local/windows.py).
    const panes = (plan.windows || [])
      .filter((pane) => pane.floor === floor && states.has(pane.a))
      .map((pane) => ({ point: [pane.point[0] * CELL, pane.point[1] * CELL], angle: pane.angle }));
    if (panes.length) target.add(windowPanes(panes, { story: STORY, wall: thick, color: STACK_PANE }));
  }

  /* The middle of a room's drawn outline (its bounding box), for the camera
     to frame. Not its label point: that is where the name fits inside the
     shape, often well off to one side of it, and framing on it left the
     room sitting off-centre. */
  function middleOf(space) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const loop of outlineOf(space)) {
      for (const [x, y] of loop) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
    if (minX === Infinity) return { x: space.label[0] * CELL, y: space.label[1] * CELL };
    // Its size too, so the camera can fit the room (frameLocalView, main.js).
    return {
      x: (minX + maxX) / 2 * CELL, y: (minY + maxY) / 2 * CELL,
      size: { x: (maxX - minX) * CELL, y: (maxY - minY) * CELL, z: WALL_HEIGHT },
    };
  }

  function popRoom(uid) {
    popStarts.set(uid, performance.now());
    stepPop(performance.now());
    requestDraw();
  }

  /* A clicked room's walls rise out of the floor, as a room cube does. */
  function stepPop(timestamp) {
    if (!popStarts.size) return;
    for (const [uid, start] of [...popStarts]) {
      const walls = wallsByUid.get(uid);
      if (!walls) { popStarts.delete(uid); continue; }
      const t = Math.min(1, (timestamp - start) / POP_DURATION_MS);
      walls.scale.z = t >= 1 ? 1 : Math.max(0.03, popEase(t));
      if (t >= 1) popStarts.delete(uid);
    }
    if (popStarts.size) requestDraw();
  }

  /* The room a hit takes the player to. A stair tile that goes both ways:
     its top half up, its bottom half down. */
  function targetOf(hit) {
    if (hit.object.userData.exit) return EXIT_PICK;
    const { upUid, downUid, roomUid } = hit.object.userData;
    if (upUid && downUid) return hit.uv && hit.uv.y < 0.5 ? downUid : upUid;
    return roomUid;
  }

  function pick(raycaster) {
    const hit = raycaster.intersectObjects(pickables, false).find((h) => h.object.userData.reachable);
    return hit ? targetOf(hit) : null;
  }

  /* The room under the pointer, for its name. On a stair tile that is
     where the hovered arrow leads, not the stairwell. */
  function roomAt(raycaster) {
    const hit = raycaster.intersectObjects(pickables, false)[0];
    if (!hit || !data) return null;
    if (hit.object.userData.exit) return { name: "Leave" };
    const uid = hit.object.userData.reachable ? targetOf(hit) : hit.object.userData.roomUid;
    return data.rooms.find((room) => room.uid === uid)
      || data.neighbors.find((n) => n.room.uid === uid)?.room || null;
  }

  /* The person whose figure is under the pointer (the nearest hit), for
     the name tooltip; null over nobody. */
  const localRay = new THREE.Ray();
  const toLocal = new THREE.Matrix4();
  const hitPoint = new THREE.Vector3();
  function personAt(raycaster) {
    if (!raycaster || !figureSpots.length) return null;
    group.updateMatrixWorld(true);
    localRay.copy(raycaster.ray).applyMatrix4(toLocal.copy(group.matrixWorld).invert());
    let best = null, bestDistance = Infinity;
    for (const spot of figureSpots) {
      if (!localRay.intersectBox(spot.box, hitPoint)) continue;
      const distance = hitPoint.distanceToSquared(localRay.origin);
      if (distance < bestDistance) { best = spot.person; bestDistance = distance; }
    }
    return best;
  }

  /* Light the stair arrow under the pointer (stairTexture's `hot`), and
     put out the one lit before. Returns whether anything changed, so the
     caller draws only then. */
  function hover(raycaster) {
    const hit = raycaster
      ? raycaster.intersectObjects(pickables, false).find((h) => h.object.userData.reachable)
      : null;
    let changed = false;
    for (const object of pickables) {
      const stair = object.userData.stair;
      if (!stair) continue;
      let hot = null;
      if (hit && hit.object === object) {
        // Only the tile the player stands on splits into its two ways; one
        // next door is the stairwell itself, whichever half is clicked.
        const { upUid, downUid } = object.userData;
        hot = upUid && downUid ? (hit.uv && hit.uv.y < 0.5 ? "down" : "up") : "all";
      }
      if (hot === stair.hot) continue;
      stair.hot = hot;
      object.material.map = stairTexture(stair.up, stair.down, stair.color, hot);
      changed = true;
    }
    return changed;
  }

  // Only recoloured in place if the room drawn as current is the player's
  // room; otherwise the render that draws the new room takes the flag (here.js).
  function setFighting(active, roomUid) {
    fighting = Boolean(active);
    if (data?.current_room?.uid !== roomUid) return;
    hereMaterial?.color.setHex(hereColor(fighting));
    hereBorderMaterial?.color.setHex(hereColor(fighting));
  }

  /* Each room drawn on this floor, for the names written inside them
     (room-labels.js): its outline and label point in world units, and its
     name from the state's rooms. A stair is marked, not named. */
  function labels() {
    // The stacked view writes no names.
    if (!data || stacked) return [];
    return shownSpaces.filter((space) => space.kind !== "stair").map((space) => ({
      uid: space.uid,
      name: data.rooms.find((room) => room.uid === space.uid)?.name || "",
      current: space.uid === data.current_room.uid,
      loops: outlineOf(space).map((loop) => loop.map(([x, y]) => [x * CELL, y * CELL])),
      label: [space.label[0] * CELL, space.label[1] * CELL],
      // Its people's figures, for the name to keep clear of and the "+N".
      crowd: crowds.get(space.uid) || null,
    }));
  }

  return {
    /* How far above the ground the floor drawn as the player's stands, in
       this scene's units (main.js drawWorldBehind drops the world by it). */
    groundBelow: () => lift,
    /* The plan's box, [x0, y0, x1, y1] in cells, or null. */
    planBounds: () => plan?.bounds ?? null,
    scene, render, pick, roomAt, personAt, hover, popRoom, stepPop, setFighting, labels, dispose: clear, setPeople,
    get view() { return data; },
    /* The stacked view (every floor, every room) on or off; the caller
       redraws. */
    setStacked(on) { stacked = Boolean(on); },
    /* The label of the floor the player is on ("1F", "B1"), or null. */
    floorLabel() {
      if (!plan || !data || !plan.floors || plan.floors.length < 2) return null;
      return plan.floors[floorOf(data.current_room.uid)] ?? null;
    },
  };
}
