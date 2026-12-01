/* Player and point-of-interest markers, and the surface lookup both need.

   Markers live in their own scene drawn after the terrain, so they are never
   caught by the depth clear that separates the base and detail terrain
   layers. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { requestDraw } from "../core/frame.js";
import { heightPerLevel } from "../core/vertical-scale.js";
import { GRADING, LIGHTING, tealFilter } from "../terrain/terrain.glsl.js";
import { OUTLINE_COLOR, addFigure, figureBuffers, figureVoxels } from "../people.js";

// How close, in world units, the player must be to a POI to be able to enter
// (a square this far from its middle on each axis),
// until the server says: the projection's location carries its own radius
// (`entry_radius`, game/area.py's POI_ENTRY_RADIUS), and that is the one used.
// A radius of the viewer's own (22) offered "enter" where the server refused.
const DEFAULT_ENTRY_RADIUS = 6;

// One colour for every POI, archetype regardless: #cafdfb.
export const POI_COLOR = [202, 253, 251];

// The player orb and the edge arrow that points back to it: #ffd84a.
export const PLAYER_COLOR = [255, 216, 74];

export const SITE_COLORS = {
  settlement: POI_COLOR, outpost: POI_COLOR, stronghold: POI_COLOR,
  sanctuary: POI_COLOR, residence: POI_COLOR, worksite: POI_COLOR,
  market: POI_COLOR, ruin: POI_COLOR, dungeon: POI_COLOR,
  landmark: POI_COLOR, resource_site: POI_COLOR, natural_feature: POI_COLOR,
  passage: POI_COLOR,
};

/* The height of the drawn surface at a world position, from the loaded
   window. Reading the level grid rather than raw elevation matters: the
   terrain is drawn at quantized levels, so raw elevation disagrees with the
   visible surface by up to a level or two in rough ground, half the time
   downward, which reads as a marker sunk into the block it should be
   standing on. */
export function surfaceHeight(state, worldX, worldY) {
  return windowHeight(state.window, worldX, worldY);
}

/* The same for one copy of the window: the full one, or a coarser copy the
   map draws zoomed out (terrain/lod.js), whose block takes the HIGHEST level
   of the cells under it. */
export function windowHeight(win, worldX, worldY) {
  if (!win) return null;
  const x = Math.floor((worldX - win.originX) / win.step);
  const y = Math.floor((worldY - win.originY) / win.step);
  if (x < 0 || y < 0 || x >= win.width || y >= win.height) return null;
  return win.level[y * win.width + x] * heightPerLevel(win);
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
const POI_FILL_DARKEN = 0.6;
const POI_OUTLINE_MARGIN = 0.1;
const POI_OUTLINE_COLOR = 0x1a1206;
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
// tall in the pillar's unit space, so this stands it about three radii high.
const PLAYER_FIGURE_SCALE = 1.43;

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
void main() {
  vColor = color * faceLight(normal);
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

/* Fill and outline geometry for a voxel model. Only faces with no neighbour
   are emitted. */
function buildModelGeometries(voxels) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const occupied = new Set(voxels.map((v) => key(v.x, v.y, v.z)));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, y, z } of voxels) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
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
  for (const { x, y, z, material } of voxels) {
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
      for (const corner of corners) {
        const sum = cornerNormal.get(cornerKey(...corner)) || [0, 0, 0];
        cornerNormal.set(cornerKey(...corner), [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]]);
      }
      // Ambient occlusion: in the layer of cells just outside the face, the
      // two cells beside a corner and the one diagonal to it. Both sides
      // solid shuts the corner in whatever the diagonal is.
      const shade = quad.map((q) => {
        const t = q.map((c, axis) => (n[axis] ? 0 : c));
        const [a, b] = [0, 1, 2].filter((axis) => t[axis]);
        const solid = (dx, dy, dz) => occupied.has(key(x + n[0] + dx, y + n[1] + dy, z + n[2] + dz));
        const along = (axis) => t.map((c, i) => (i === axis ? c : 0));
        const side1 = solid(...along(a)), side2 = solid(...along(b));
        const count = side1 && side2 ? 3 : side1 + side2 + solid(...t);
        return 1 - count * MODEL_AO_STEP;
      });
      if (inside(x + n[0], y + n[1], z + n[2])) shade.forEach((s, i) => { shade[i] = s * MODEL_INTERIOR_SHADE; });
      faces.push({ n, rgb, corners, shade });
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
  for (const { n, rgb, corners, shade, floor } of faces) {
    // Split the quad along the diagonal joining its two brighter corners, so
    // a dark corner fades out inside one triangle instead of streaking
    // across the whole face.
    const order = shade[0] + shade[2] < shade[1] + shade[3] ? [0, 1, 3, 1, 2, 3] : [0, 1, 2, 0, 2, 3];
    // Raw 0-1 colour, as the terrain's palette reaches its shader: both are
    // drawn without colour management, so the same rgb lands the same.
    for (const i of order) {
      fillPositions.push(...toUnit(...corners[i]));
      fillColors.push(...rgb.map((c) => Math.min(1, c / 255 * shade[i])));
      fillNormals.push(...n);
    }
    if (floor) continue;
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
  const columns = new Map();
  let top = -Infinity;
  for (const [dx, dy, height, group, colour] of model.columns) {
    const ground = grounds.get(`${dx},${dy}`);
    const columnTop = Math.max((group ? groupBase.get(group) : ground) + height, ground + height / 2);
    top = Math.max(top, columnTop);
    const jitter = 1 + (voxelHash(dx, dy, colour) * 2 - 1) * MODEL_JITTER;
    columns.set(`${dx},${dy}`, {
      dx, dy, top: columnTop, bottom: ground - 1,
      rgb: (palette[colour] || [255, 0, 255]).map((c) => Math.min(1, (c * jitter) / 255)),
    });
  }
  const positions = [], colors = [], normals = [];
  const quad = (corners, normal, rgb) => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      positions.push(...corners[i]);
      colors.push(...rgb);
      normals.push(...normal);
    }
  };
  for (const column of columns.values()) {
    const x0 = originX + column.dx, y0 = originY + column.dy, x1 = x0 + 1, y1 = y0 + 1;
    const z = column.top;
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
      quad([[...side[0], foot], [...side[1], foot], [...side[1], z], [...side[0], z]], [nx, ny, 0], column.rgb);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return { fill: geometry, outline: geometry, top, world: true, roof: roofOf(columns, originX, originY) };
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
  for (const column of all) tops[(column.dy - top) * width + (column.dx - left)] = column.top;
  return { x0: originX + left, y0: originY + top, width, height, tops };
}

export function createMarkers(state, camera) {
  const scene = new THREE.Scene();
  // The hour's light, shared by every model's material (setDaylight).
  const daylight = { value: new THREE.Vector3(1, 1, 1) };
  const poiGroup = new THREE.Group();
  scene.add(poiGroup);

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
  // A large place's cells on the map, as "x,y" (its model's columns).
  const footprints = new Map();
  // How far into its fade-in each model is, in ms, counted by drawn frames.
  const fadeElapsed = new Map();
  let lastDrawAt = null;
  // The place whose HUD tag the pointer is over (setHighlight), or null.
  let highlighted = null;
  // The copy of the terrain being drawn (setGroundWindow); null for the full
  // window. Models stand on it, so the drawn ground never shows through them.
  let groundWindow = null;
  // Whether the player stands on loaded ground (their figure has a height),
  // and whether the figure is left undrawn: the first-person view looks out
  // through its eyes (core/first-person.js).
  let standing = false;
  let playerHidden = false;
  function requestModel(poi) {
    const uid = poi.uid;
    if (!poi.has_model || models.has(uid)) return;
    models.set(uid, PENDING);
    const settle = (model) => {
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
        }
        settle(data?.kind === "heightfield" ? { heightfield: data }
          : data?.voxels?.length ? buildModelGeometries(data.voxels) : FAILED);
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
    const height = surfaceHeight(state, state.player.x, state.player.y);
    standing = height !== null;
    player.visible = standing && !playerHidden;
    playerOutline.visible = player.visible;
    if (height !== null) {
      const size = Math.min(markerScale(), PLAYER_MAX_WORLD_RADIUS) * PLAYER_FIGURE_SCALE;
      player.scale.setScalar(size);
      // The model's feet are POLE_HALF_HEIGHT below its origin.
      player.position.set(state.player.x, state.player.y, height + size * POLE_HALF_HEIGHT);
      // Authored facing -y; facing is the walk direction's angle from +x.
      player.rotation.z = (state.player.facing ?? -Math.PI / 2) + Math.PI / 2;
      playerOutline.scale.setScalar(size);
      playerOutline.position.copy(player.position);
      playerOutline.rotation.z = player.rotation.z;
    }
    // The people in sight, sized as the player is, each on the ground
    // under them (a person over ground not loaded yet waits unseen).
    const personSize = Math.min(markerScale(), PLAYER_MAX_WORLD_RADIUS) * PLAYER_FIGURE_SCALE;
    for (const mesh of peopleGroup.children) {
      const { x, y } = mesh.userData;
      const ground = surfaceHeight(state, x, y);
      mesh.visible = ground !== null;
      if (ground === null) continue;
      mesh.scale.setScalar(personSize);
      mesh.position.set(x, y, ground + personSize * POLE_HALF_HEIGHT);
    }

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
      let entry = models.get(poi.uid);
      if (entry?.heightfield) {
        // Built against the ground under it, so built here, now the ground
        // is loaded; waiting like a model in flight until it is.
        entry = buildHeightfieldGeometry(ground, entry.heightfield, poi.world_x, poi.world_y) ?? PENDING;
      }
      if (entry === PENDING) {
        waiting.push({ poi, worldX, worldY, groundHeight: height });
        continue;
      }
      const model = entry === FAILED ? undefined : entry;
      if (model?.roof) roofs.push(model.roof);
      const box = new THREE.Mesh(
        model ? model.fill : pillarGeometry(0),
        model
          ? new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
            uniforms: {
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
          polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 40,
        }),
      );
      // Fill before outline while both fade, so the fill's depth hides the
      // outline's back faces and only its rim shows through.
      box.renderOrder = 0;
      outline.renderOrder = 1;
      // Voxel models go without: on a shape with steps and notches the shell
      // peeks out wherever something behind it is far enough away, so it
      // drew as brown panels and slivers that came and went with rotation.
      // Lighting and AO separate a model from the ground on their own.
      outline.visible = !model;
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
    updateScales();
  }

  return {
    scene,
    update: () => updateScales(true),
    rebuildPois,
    /* Every large place's roofs, a new list each time the places are built
       again: [{x0, y0, width, height, tops}]. */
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
      for (const figure of [...peopleGroup.children]) {
        peopleGroup.remove(figure);
        for (const mesh of figure.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
      }
      for (const person of list || []) {
        const out = figureBuffers();
        addFigure(out, figureVoxels(person.outfit, { uid: person.uid, hostile: person.hostile, down: person.down }),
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
        // Turned one of eight ways, by their uid: the same every draw.
        let h = 0;
        for (const ch of person.uid || "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        mesh.rotation.z = (h % 8) * (Math.PI / 4);
        mesh.userData = { x: Number(person.x) + 0.5, y: Number(person.y) + 0.5 };
        peopleGroup.add(mesh);
      }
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
    setPlayerHidden(hidden) {
      playerHidden = hidden;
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
      for (const { poi, worldX, worldY, groundHeight } of waiting) {
        anchors.set(poi.uid, { worldX, worldY, topZ: groundHeight, groundZ: groundHeight, opacity: 0 });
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
      const meshes = boxes.filter(({ mesh, opacity }) => mesh.visible && (opacity ?? 1) > 0.5)
        .map(({ mesh }) => mesh);
      const [hit] = raycaster.intersectObjects(meshes, false);
      return hit ? boxes.find(({ mesh }) => mesh === hit.object)?.poi.uid ?? null : null;
    },
    /* Whether the player stands close enough to this place to go in, measured
       as nearestPoi measures it. */
    /* Whether the map cell under (x, y) is one a large place stands on, or
       null when its model is not loaded (the caller falls back to its shape). */
    onFootprint(uid, x, y) {
      const cells = footprints.get(uid);
      return cells ? cells.has(`${Math.floor(x)},${Math.floor(y)}`) : null;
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
