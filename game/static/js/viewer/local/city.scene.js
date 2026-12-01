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
import { roofMesh } from "./stack-dress.js";
import { OUTLINE_COLOR as FIGURE_OUTLINE, addFigure, figureBuffers, figureVoxels } from "../people.js";

const CELL = 30;
// Model heights are world units of the map, where a cell is one unit; drawn
// at this many world units each here, so a two-storey house stands about as
// tall as it is wide rather than towering over the street.
const HEIGHT = CELL * 0.22;
// The line the camera's pixel scale keeps legible (local.scene.js barWidth).
export const BAR = CELL * 0.09;
// The player's pin: the world map's player orb colour (markers.js).
const PLAYER = 0xffd84a;
// The pin: a little taller than a one-storey house and under a cell across,
// so it fits a lane and never dwarfs the street it stands in.
const MARKER = CELL * 1.4;
const MARKER_WIDTH = CELL * 0.4;
// How far the building whose door the player stands at is lifted toward
// white while Enter is offered: the world map's hover lift (markers.js
// HIGHLIGHT_LIFT is 0.6), a little softer so its roof colour still shows.
const DOOR_LIFT = 0.45;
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
const OUTLINE_COLOR = 0x2ee6c4;
// The black edge either side of that line, so it stands off any paving.
const OUTLINE_EDGE = CELL * 0.12;
// How many cells across the view of where the player stands shows.
const FRAME = 18;
// Cells a second at a walk; how near a door or gate to go through it; how
// near a district's street to have it made ahead of time.
const WALK_CELLS_PER_SEC = 4;
const DOOR_REACH = 1.6;
const DISTRICT_REACH = 20;
// How far from a wall the walker's middle keeps, in cells.
const BODY = 0.3;
// How far to the side a blocked walker looks for an opening to slip into.
const CORNER_REACH = 1;
// The hour's light, 1 at noon (local/daylight.js daylightTint): set each
// frame by main.js, as the world map's is.
const daylight = { value: new THREE.Vector3(1, 1, 1) };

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

// A building's walls are plaster, one of these by the building; its roof is
// the model's roof colour in the shape its `roof` names (stack-dress.js
// ROOF_STYLES), over eaves that stand a little out from the walls.
const PLASTER = ["#d8cdb4", "#c9b99a", "#b7ab95", "#cbbfa6", "#b9a98c", "#d2c6ad"];
const STONE = "#8f8574";
const TIMBER = "#6b5a44";
const DOOR = "#4a3626";
// Model units of one storey (mapgen/local/large_model.py STOREY).
const STOREY_UNITS = 3;
// How far each piece of trim stands off what it is on, in world units. The
// picture's depth buffer (core/gfx.js pictureTarget) tells surfaces apart
// only about 3 units at the city's camera range: trim 1.2 off a wall, or a
// cornice's top level with the wall's, flickered through it in a speckle.
const BASE_OUT = 4.5;
const CORNICE_OUT = 6;
const CORNICE_DROP = 4;
const BAND_OUT = 4;
const DOOR_OUT = 4.5;
const ROOF_LIFT = 3;
const EAVES = CELL * 0.3;
// The stacked view's roofs are pitched for one building on its own; over a
// city's rows of houses at that pitch the roofs dwarfed the walls. Half.
const ROOF_RISE = 0.5;

/* The model's building index of a column owner ("b12" -> 12), or null. */
function buildingIndex(owner) {
  const match = /^b(\d+)$/.exec(owner || "");
  return match ? Number(match[1]) : null;
}

/* How tall a column stands, in model units: a building's to its eaves (its
   roof is drawn over it), anything else as the model has it. */
function columnHeight(model, h, owner) {
  const index = buildingIndex(owner);
  const building = index === null ? null : model.buildings?.[index];
  return building ? Math.max(1, building.storeys || 1) * STOREY_UNITS : h;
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
function cityMesh(model) {
  const palette = model.palette.map(rgb);
  const height = new Map();
  for (const [dx, dy, h, owner] of model.columns) height.set(`${dx},${dy}`, columnHeight(model, h, owner));
  const positions = [];
  const colors = [];
  const normals = [];
  const spans = [];
  const quad = (corners, color, normal) => {
    const [a, b, c, d] = corners;
    for (const p of [a, b, c, a, c, d]) { positions.push(...p); colors.push(...color); normals.push(...normal); }
  };
  for (const [dx, dy, , owner, colour] of model.columns) {
    const start = positions.length / 3;
    const jitter = 1 + (voxelHash(dx, dy, colour) * 2 - 1) * MODEL_JITTER;
    const base = (palette[colour] || [1, 0, 1]).map((v) => Math.min(1, v * jitter));
    const index = buildingIndex(owner);
    const side = index === null ? base
      : rgb(PLASTER[index % PLASTER.length]).map((v) => Math.min(1, v * jitter));
    const z = height.get(`${dx},${dy}`) * HEIGHT;
    const x0 = dx * CELL, x1 = (dx + 1) * CELL, y0 = dy * CELL, y1 = (dy + 1) * CELL;
    quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], base, [0, 0, 1]);
    const sides = [
      [0, -1, [[x1, y0, 0], [x0, y0, 0], [x0, y0, 1], [x1, y0, 1]]],
      [0, 1, [[x0, y1, 0], [x1, y1, 0], [x1, y1, 1], [x0, y1, 1]]],
      [-1, 0, [[x0, y0, 0], [x0, y1, 0], [x0, y1, 1], [x0, y0, 1]]],
      [1, 0, [[x1, y1, 0], [x1, y0, 0], [x1, y0, 1], [x1, y1, 1]]],
    ];
    for (const [nx, ny, corners] of sides) {
      const low = (height.get(`${dx + nx},${dy + ny}`) ?? 0) * HEIGHT;
      if (low >= z) continue;
      quad(corners.map(([x, y, t]) => [x, y, t ? z : low]), side, [nx, ny, 0]);
    }
    spans.push([start, positions.length / 3 - start]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  geometry.setAttribute("color", colorAttribute);
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { mesh: new THREE.Mesh(geometry, cityMaterial()), base: Float32Array.from(colors), spans, colorAttribute,
           heightOf: (dx, dy) => height.get(`${dx},${dy}`) };
}

function cityMaterial() {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
    uniforms: { uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 } },
    side: THREE.DoubleSide,
  });
}

function meshOf(out) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(out.colors, 3);
  geometry.setAttribute("color", colorAttribute);
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
  return { mesh: new THREE.Mesh(geometry, cityMaterial()), colorAttribute, base: Float32Array.from(out.colors) };
}

/* What dresses the buildings, as two meshes: their roofs (one span of
   vertices each, so the building at the door can be lifted) and their trim
   -- a stone base, a cornice under the eaves, a band between storeys,
   merlons on a crenellated roof, and the door on its street. No windows:
   at the city's zoom they were a pixel or two each, and read as dirt. */
function dressMesh(model) {
  const palette = model.palette.map(rgb);
  const roofColour = new Map();
  for (const [, , , owner, colour] of model.columns) {
    const index = buildingIndex(owner);
    if (index !== null && !roofColour.has(index)) roofColour.set(index, palette[colour] || [1, 0, 1]);
  }
  const roofs = { positions: [], colors: [], normals: [] };
  const roofSpans = new Map();
  const trim = { positions: [], colors: [], normals: [] };
  const stone = rgb(STONE), timber = rgb(TIMBER), door = rgb(DOOR);
  const street = 0.8 * HEIGHT;
  (model.buildings || []).forEach((b, index) => {
    const [rx0, ry0, rx1, ry1] = b.rect;
    const X0 = rx0 * CELL, Y0 = ry0 * CELL, X1 = rx1 * CELL, Y1 = ry1 * CELL;
    const storeys = Math.max(1, b.storeys || 1);
    const top = storeys * STOREY_UNITS * HEIGHT;
    const style = b.roof || "gabled";
    // The roof, over eaves a little out from the walls.
    const loop = [[X0 - EAVES, Y0 - EAVES], [X1 + EAVES, Y0 - EAVES], [X1 + EAVES, Y1 + EAVES], [X0 - EAVES, Y1 + EAVES]];
    const made = roofMesh(loop, style, 0xffffff);
    if (made) {
      const flat = made.geometry.toNonIndexed();
      flat.computeVertexNormals();
      made.geometry.dispose();
      made.material.dispose();
      const pos = flat.getAttribute("position"), nor = flat.getAttribute("normal");
      const colour = roofColour.get(index) || [0.6, 0.4, 0.3];
      const start = roofs.positions.length / 3;
      for (let v = 0; v < pos.count; v += 1) {
        const up = nor.getZ(v) < 0 ? -1 : 1;
        roofs.positions.push(pos.getX(v), pos.getY(v), pos.getZ(v) * ROOF_RISE + top + ROOF_LIFT);
        roofs.normals.push(nor.getX(v) * up, nor.getY(v) * up, nor.getZ(v) * up);
        roofs.colors.push(...colour);
      }
      roofSpans.set(index, [start, pos.count]);
      flat.dispose();
    }
    // A stone base round the foot, a cornice under the eaves, and a band
    // at each floor between.
    addBox(trim, [X0 - BASE_OUT, Y0 - BASE_OUT, 0], [X1 + BASE_OUT, Y1 + BASE_OUT, street + 0.9 * HEIGHT], stone);
    addBox(trim, [X0 - CORNICE_OUT, Y0 - CORNICE_OUT, top - CORNICE_DROP - 0.5 * HEIGHT],
      [X1 + CORNICE_OUT, Y1 + CORNICE_OUT, top - CORNICE_DROP], timber);
    for (let s = 1; s < storeys; s += 1) {
      const z = s * STOREY_UNITS * HEIGHT;
      addBox(trim, [X0 - BAND_OUT, Y0 - BAND_OUT, z - 0.15 * HEIGHT], [X1 + BAND_OUT, Y1 + BAND_OUT, z + 0.15 * HEIGHT], timber);
    }
    if (style === "crenellated") {
      const tooth = CELL * 0.4;
      const teeth = (a, b, fixed, alongX) => {
        for (let t = a + tooth / 2; t + tooth <= b; t += tooth * 2) {
          if (alongX) addBox(trim, [t, fixed - 1.6, top], [t + tooth, fixed + 1.6, top + 0.9 * HEIGHT], stone);
          else addBox(trim, [fixed - 1.6, t, top], [fixed + 1.6, t + tooth, top + 0.9 * HEIGHT], stone);
        }
      };
      teeth(X0, X1, Y0, true); teeth(X0, X1, Y1, true); teeth(Y0, Y1, X0, false); teeth(Y0, Y1, X1, false);
    }
    // The door, on the wall facing the street cell it opens onto.
    const [ddx, ddy] = b.door || [];
    let doorAt = null;
    if (ddx !== undefined) {
      const half = CELL * 0.22, tall = street + 2.2 * HEIGHT;
      if (ddy < ry0) doorAt = ["y", Y0, -1, (ddx + 0.5) * CELL];
      else if (ddy >= ry1) doorAt = ["y", Y1, 1, (ddx + 0.5) * CELL];
      else if (ddx < rx0) doorAt = ["x", X0, -1, (ddy + 0.5) * CELL];
      else if (ddx >= rx1) doorAt = ["x", X1, 1, (ddy + 0.5) * CELL];
      if (doorAt) {
        const [axis, wall, out, mid] = doorAt;
        // From inside the base, so its foot is not level with anything.
        const a = wall - out * 2, b = wall + out * DOOR_OUT;
        if (axis === "y") addBox(trim, [mid - half, Math.min(a, b), street + 1], [mid + half, Math.max(a, b), tall], door);
        else addBox(trim, [Math.min(a, b), mid - half, street + 1], [Math.max(a, b), mid + half, tall], door);
      }
    }
  });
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
  // The building whose roof is lifted (the one at the door), or null.
  let liftedRoof = null;
  let here = null;
  // The stretch drawn round: the one under the player's feet.
  let lit = null;
  // The building lifted toward white: the one whose door Enter goes through.
  let door = null;
  // The line round the lit stretch.
  let outline = null;
  // The people on the city's streets (setPeople) and their figures.
  let people = [];
  let crowdMesh = null;
  let figureScale = 1;
  // Where the player stands, in cells, and the room that was under them.
  let walker = null;
  let lastRoom = null;

  function prepare(model) {
    if (built?.model === model) return built;
    if (built) {
      for (const mesh of [built.mesh, built.dress.roofs, built.dress.trim]) {
        group.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
    const made = cityMesh(model);
    const dress = dressMesh(model);
    // Which column stands on each cell, and which building it is part of.
    const columnAt = new Map();
    const buildingAt = new Map();
    const columnsOfBuilding = new Map();
    model.columns.forEach(([dx, dy, , owner], index) => {
      columnAt.set(`${dx},${dy}`, index);
      const match = /^b(\d+)$/.exec(owner || "");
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
    built = { model, ...made, dress, heightAt, walkable, buildingAt, columnsOfBuilding, stretchAt, columnsOfStretch, cellsOfStretch,
              buildingOfRoom, buildingOfSection, stretchOf };
    group.add(built.mesh, dress.roofs, dress.trim);
    painted = [];
    lit = null;
    door = null;
    removeOutline();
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
    if (liftedRoof !== null) {
      const span = built.dress.roofSpans.get(liftedRoof);
      if (span) {
        const [start, count] = span;
        built.dress.roofColors.array.set(built.dress.roofBase.subarray(start * 3, (start + count) * 3), start * 3);
        built.dress.roofColors.needsUpdate = true;
      }
      liftedRoof = null;
    }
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
    pin.position.set(x * CELL, y * CELL, STREET * HEIGHT + MARKER / 2);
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
    const span = FRAME * CELL;
    return { x: middle[0] * CELL, y: middle[1] * CELL, size: { x: span, y: span, z: HEIGHT * 6 } };
  }

  /* The people on the city's streets, each a figure in their outfit
     (people.js) on a cell of the street they are on: which cell, where in
     it and which way they face all from their uid, so they stand still
     between draws. A person's street is all the server knows of where they
     are (game/people_map.py). */
  function drawPeople() {
    removeCrowd();
    if (!built || !people.length) return;
    crowdMesh = new THREE.Group();
    const fillMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
      uniforms: { uDaylight: daylight, uTealFilter: tealFilter, uOpacity: { value: 1 }, uHighlight: { value: 0 } },
      side: THREE.DoubleSide,
    });
    const edgeMaterial = new THREE.MeshBasicMaterial({ color: FIGURE_OUTLINE, side: THREE.BackSide });
    for (const person of people) {
      const cells = built.cellsOfStretch.get(person.room);
      if (!cells?.length) continue;
      let h = 2166136261;
      for (const ch of person.uid || "") h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      h >>>= 0;
      const [cx, cy] = cells[h % cells.length];
      const ox = ((h >>> 8) % 50) / 100 - 0.25, oy = ((h >>> 16) % 50) / 100 - 0.25;
      // Built at its own origin, so setZoom can grow it about its feet.
      const out = figureBuffers();
      addFigure(out, figureVoxels(person.outfit, { uid: person.uid, hostile: person.hostile, down: person.down }), {
        x: 0, y: 0, z: 0, size: PERSON_VOXEL, turn: ((h >>> 4) % 8) * (Math.PI / 4),
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(out.colors, 3));
      const shell = new THREE.BufferGeometry();
      shell.setAttribute("position", new THREE.Float32BufferAttribute(out.outline, 3));
      const figure = new THREE.Group();
      figure.add(new THREE.Mesh(geometry, fillMaterial), new THREE.Mesh(shell, edgeMaterial));
      figure.position.set((cx + 0.5 + ox) * CELL, (cy + 0.5 + oy) * CELL, STREET * HEIGHT);
      figure.scale.setScalar(figureScale);
      crowdMesh.add(figure);
    }
    group.add(crowdMesh);
  }

  function removeCrowd() {
    if (!crowdMesh) return;
    group.remove(crowdMesh);
    const materials = new Set();
    crowdMesh.traverse((node) => {
      if (!node.isMesh) return;
      node.geometry.dispose();
      materials.add(node.material);
    });
    for (const material of materials) material.dispose();
    crowdMesh = null;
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
    unpaint();
    if (room !== lit) drawOutline(room);
    lit = room;
    door = building ?? null;
    if (door !== null) {
      lift(built.columnsOfBuilding.get(door) || [], DOOR_LIFT);
      // Its roof too, which is most of what is seen of it from above.
      const span = built.dress.roofSpans.get(door);
      if (span) {
        const [start, count] = span;
        const array = built.dress.roofColors.array, base = built.dress.roofBase;
        for (let i = start * 3; i < (start + count) * 3; i += 1) array[i] = base[i] + (1 - base[i]) * DOOR_LIFT;
        built.dress.roofColors.needsUpdate = true;
        liftedRoof = door;
      }
    }
    built.colorAttribute.needsUpdate = true;
  }

  /* A thick solid line round the stretch `room`, just above the paving,
     along every edge of it that meets anything else: a band OUTLINE_WIDTH
     wide on the inside of each such cell edge. Hidden by a building in front
     of it like the street under it. */
  function drawOutline(room) {
    removeOutline();
    const cells = room ? built.cellsOfStretch.get(room) : null;
    if (!cells) return;
    const inside = new Set(cells.map(([x, y]) => `${x},${y}`));
    const z = STREET * HEIGHT + 0.5;
    const w = OUTLINE_WIDTH;
    const e = OUTLINE_EDGE;
    const line = new THREE.Color(fighting ? hereColor(true) : OUTLINE_COLOR);
    const black = new THREE.Color(0x000000);
    const positions = [];
    const colors = [];
    const band = (x0, y0, x1, y1, c = line) => {
      positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
      for (let i = 0; i < 6; i++) colors.push(c.r, c.g, c.b);
    };
    const out = (dx, dy) => !inside.has(`${dx},${dy}`);
    for (const [x, y] of cells) {
      const x0 = x * CELL, x1 = (x + 1) * CELL, y0 = y * CELL, y1 = (y + 1) * CELL;
      const top = out(x, y - 1), bottom = out(x, y + 1), left = out(x - 1, y), right = out(x + 1, y);
      if (top) band(x0, y0, x1, y0 + w);
      if (bottom) band(x0, y1 - w, x1, y1);
      if (left) band(x0, y0, x0 + w, y1);
      if (right) band(x1 - w, y0, x1, y1);
      // A black edge either side of the line: one just outside the stretch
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
    outline = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    }));
    group.add(outline);
  }

  function removeOutline() {
    if (!outline) return;
    group.remove(outline);
    outline.geometry.dispose();
    outline.material.dispose();
    outline = null;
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
    if (!built.cellsOfStretch.has(here)) { walker = null; return; }
    // Out of a building, from any of its rooms: at its door.
    const left = lastRoom && lastRoom !== here ? built.buildingOfSection.get(sectionOf(lastRoom)) : undefined;
    const under = walker ? roomAt_(walker.x, walker.y) : null;
    if (left === undefined && under
        && (under === here || data.neighbors.some((n) => n.room.uid === under))) return;
    if (left !== undefined) {
      const [dx, dy] = built.model.buildings[left].door;
      walker = { x: dx + 0.5, y: dy + 0.5 };
      return;
    }
    // Where the server last heard they stood on this street (a reload).
    const saved = data.spot;
    if (saved && roomAt_(saved[0], saved[1]) === here) {
      walker = { x: saved[0], y: saved[1] };
      return;
    }
    const s = built.stretchOf.get(here);
    // The middle of a bent stretch can be off it: its cell nearest the middle.
    const cells = built.cellsOfStretch.get(here);
    const [mx, my] = s ? s.middle : [cells[0][0] + 0.5, cells[0][1] + 0.5];
    const [cx, cy] = cells.reduce((best, c) => (Math.hypot(c[0] + 0.5 - mx, c[1] + 0.5 - my)
      < Math.hypot(best[0] + 0.5 - mx, best[1] + 0.5 - my) ? c : best));
    walker = { x: cx + 0.5, y: cy + 0.5 };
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
    pin?.position.set(walker.x * CELL, walker.y * CELL, pin.position.z);
    const under = roomAt_(walker.x, walker.y);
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
    const [hit] = raycaster.intersectObject(built.mesh, false);
    if (!hit) return null;
    const normal = hit.face?.normal ?? new THREE.Vector3(0, 0, 1);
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

  /* What the pointer is over, for its name. A building out of reach says why. */
  function roomAt(raycaster) {
    const under = roomUnder(raycaster);
    if (!under || !data) return null;
    const near = data.neighbors.find((n) => n.room.uid === under.uid)?.room;
    if (near || under.uid === here) return near || data.current_room;
    if (under.building !== undefined) {
      const kind = built.model.buildings[under.building].kind;
      const name = data.rooms.find((room) => room.uid === under.uid)?.name || `${kind[0].toUpperCase()}${kind.slice(1)}`;
      return { name: `${name} - its door is on another street; step there first` };
    }
    return data.rooms.find((room) => room.uid === under.uid) || null;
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
    removePin();
    removeOutline();
    removeCrowd();
    if (built) { unpaint(); lit = null; door = null; built.colorAttribute.needsUpdate = true; }
    data = null;
  }

  return {
    scene, render, pick, roomAt, setFighting, labels, dispose, walk, doorNear, gateNear, nearby, noteRoom, setPeople, setZoom,
    /* The hour's light as [r, g, b], 1 at noon -- the world map's. */
    setDaylight([r, g, b]) { daylight.value.set(r, g, b); },
    /* Where the player stands, in world units, while walking a street. */
    get walker() { return walker ? { x: walker.x * CELL, y: walker.y * CELL } : null; },
    /* The stretch drawn round: the one under the player's feet. */
    get litRoom() { return lit; },
    /* Where the player stands, in the city's cells, for the server
       (store.reportSpot). */
    get spot() { return walker ? [walker.x, walker.y] : null; },
    hover: () => false,
    popRoom: () => {},
    stepPop: () => {},
    floorLabel: () => null,
    get view() { return data; },
  };
}
