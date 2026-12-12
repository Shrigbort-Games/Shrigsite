import * as THREE from "../vendor/three/three.module.min.js";

/* How a grid city's buildings look, the same on both maps that draw them:
   the local map close up (local/city.scene.js) and the world map at lower
   fidelity (markers/markers.js buildHeightfieldGeometry).

   A building is plaster walls to its eaves -- `storeys` storeys of
   STOREY_UNITS model units -- under the roof its model names (`roof`, served
   by game/service.py _grid_roofs): a flat adobe top, a crenellated walk, or
   a roof built up in steps to a ridge (gabled) or a point (hipped, conical,
   dome). Walls and roofs are drawn a little toward the paving's colour.

   Sizes here are in cells across and model units up; each map scales them
   its own way. The local map draws a model unit at 0.22 of a cell
   (MODEL_UNIT_PER_CELL), and a roof's rise is worked out in those terms, so
   a roof stands as tall over its walls on the world map as close up. */

// Model units of one storey (mapgen/local/large_model.py STOREY).
export const STOREY_UNITS = 3;
// How tall a model unit is drawn, in cells, on both maps: a storey (three
// units) 1.2 cells -- between the world map's old 3 and the local map's old
// 0.66 (user, 2026-12-01; docs/plans/plan-city-on-world-map.md). What a
// roof's rise is measured against too.
export const MODEL_UNIT_PER_CELL = 0.4;
// A building's walls are plaster, one of these by the building.
export const PLASTER = ["#d8cdb4", "#c9b99a", "#b7ab95", "#cbbfa6", "#b9a98c", "#d2c6ad"];
// A tower's or spire's walls: built of stone or brick, each its own, not a
// house's plaster -- every tower the same beige made the skyline one shaft
// over and over (user, 2026-12-03). Limestone, granite, basalt, brick,
// sandstone, whitewash.
const TOWER_STONES = ["#ddd5c2", "#a3a29b", "#6b6661", "#a8604a", "#c9a26b", "#ece6d8"];
const TOWER_FACADES = { tower: TOWER_STONES, spire: TOWER_STONES };
// Walls and roofs drawn this far toward the paving's colour, so the
// buildings sit in the ground rather than on it -- a little only: more, and
// with their texture they read as more ground (user, 2026-12-01).
export const GROUND_BLEND = { wall: 0.12, roof: 0.08, stone: 0.12 };
// A roof's pitch (rise over half its short side), as the floor plans'
// stacked view's (local/stack-dress.js PITCH), at ROOF_RISE of it over a
// city's rows of houses.
const PITCH = { gabled: 0.75, hipped: 0.7, conical: 1.6, dome: 1 };
const ROOF_RISE = 0.5;

/* The model's building index of a column owner ("b12" -> 12), or null. */
export function buildingIndex(owner) {
  const match = /^b(\d+)$/.exec(owner || "");
  return match ? Number(match[1]) : null;
}

/* A colour (0-1 rgb) drawn `amount` of the way toward `ground`. */
export function toward(colour, ground, amount) {
  return colour.map((v, i) => v + (ground[i] - v) * amount);
}

export function rgbOfHex(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

/* Whether a roof style leaves the building's top flat (an adobe roof, or
   a crenellated one's walk). */
export function flatTopped(style) {
  return style === "flat" || style === "crenellated";
}

/* How tall a building's walls stand, in model units: to its eaves. */
export function wallUnits(building) {
  return Math.max(1, building?.storeys || 1) * STOREY_UNITS;
}

/* A roof's steps over [x0, y0, x1, y1] (cells, eaves included), each a box
   {x0, y0, x1, y1, z0, z1, k} with z in model units up from the eaves:
   rings narrowing to a ridge along the long side (gabled) or to a point
   from all four sides (the rest), about `step` cells wide each and never
   fewer than two. None for a flat top. */
export function roofSteps([x0, y0, x1, y1], style, step) {
  if (flatTopped(style)) return [];
  const alongX = x1 - x0 >= y1 - y0;
  const half = Math.min(x1 - x0, y1 - y0) / 2;
  const rise = (half * (PITCH[style] ?? PITCH.gabled) * ROOF_RISE) / MODEL_UNIT_PER_CELL;
  const count = Math.max(2, Math.round(half / step));
  const stepIn = half / count, stepUp = rise / count;
  const steps = [];
  for (let k = 0; k < count; k += 1) {
    const inset = k * stepIn;
    const across = style === "gabled";
    const ix = across && alongX ? 0 : inset, iy = across && !alongX ? 0 : inset;
    steps.push({ x0: x0 + ix, y0: y0 + iy, x1: x1 - ix, y1: y1 - iy, z0: k * stepUp, z1: (k + 1) * stepUp, k, alongX });
  }
  return steps;
}

/* A building's parts (mapgen/local/large_places.py parts_of): boxes from
   the ground up on parts of its lot, [{rect, storeys}], the tallest last --
   a podium and the shaft rising from it, a tower's set-back tiers, a lower
   wing at one end. A building from before parts is one part, all of it. */
export function partsOf(building) {
  return building?.parts?.length ? building.parts : [{ rect: building.rect, storeys: building.storeys }];
}

/* How tall a building's walls stand over its cell (dx, dy), in model
   units: the tallest of its parts there. */
export function wallUnitsAt(building, dx, dy) {
  let most = 0;
  for (const part of partsOf(building)) {
    const [x0, y0, x1, y1] = part.rect;
    if (dx >= x0 && dx < x1 && dy >= y0 && dy < y1) most = Math.max(most, partStoreysAt(part, dx, dy));
  }
  return Math.max(1, most || building?.storeys || 1) * STOREY_UNITS;
}

/* How many storeys a part stands over its cell (x, y): its storeys, or on a
   megastructure's slope (`rise`, the edges it rises from) its storeys times
   (d + 1) / (ramp * depth) for the nearest of those edges, d counted in
   ledges `terrace` cells broad. The same sum as large_model.part_storeys_at. */
export function partStoreysAt(part, x, y) {
  const top = part.storeys || 1;
  if (!part.rise?.length) return top;
  const [x0, y0, x1, y1] = part.rect;
  const ramp = part.ramp ?? 0.5;
  const terrace = Math.max(1, part.terrace || 1);
  let share = 1;
  for (const edge of part.rise) {
    const ns = edge === "n" || edge === "s";
    const along = edge === "n" ? y - y0 : edge === "s" ? y1 - 1 - y : edge === "w" ? x - x0 : x1 - 1 - x;
    const d = Math.floor(along / terrace) * terrace + terrace - 1;
    const depth = ns ? y1 - y0 : x1 - x0;
    share = Math.min(share, (d + 1) / Math.max(1, ramp * depth));
  }
  return Math.max(1, Math.min(top, Math.ceil(top * share)));
}

// How far a district's walls are drawn toward its tint: a shade, not a paint.
const TINT_SHARE = 0.3;

/* A building's walls (0-1 rgb): the colour its city's style gives it
   (`plaster`, mapgen/local/city_style.py dress), else a stone city's;
   drawn toward its district's tint where its district has one
   (large_places.tint_districts), so one quarter does not look like the
   next. */
export function plasterOf(model, building, index) {
  const facades = TOWER_FACADES[building?.kind];
  const own = rgbOfHex(building?.plaster
    || (facades ? facades[(index * 5) % facades.length] : PLASTER[index % PLASTER.length]));
  const tint = model?.districts?.[building?.district]?.tint;
  return tint ? toward(own, rgbOfHex(tint), TINT_SHARE) : own;
}

/* Windows, drawn by the shader on a building's walls, not built: each wall
   vertex carries `facade` (cells along the wall, storeys up from the
   building's foot, 1 on a wall and 0 anywhere else). Two windows a cell on
   every storey above the ground floor, darker than the wall. They fade out
   where a window would be under about three pixels across, as it is from
   far off: windows a pixel each drew the city over in specks (user,
   2026-12-01). */
const WINDOW_GLSL = /* glsl */`
in vec3 vFacade;
float windowShade() {
  if (vFacade.z < 0.5 || vFacade.y < 1.0) return 1.0;
  vec2 at = vec2(vFacade.x * 2.0, vFacade.y);
  vec2 cell = fract(at);
  float size = max(fwidth(at.x), fwidth(at.y));
  float shown = 1.0 - smoothstep(0.12, 0.3, size);
  float inside = step(0.28, cell.x) * step(cell.x, 0.72) * step(0.32, cell.y) * step(cell.y, 0.78);
  return 1.0 - 0.42 * inside * shown;
}
`;

/* A model shader pair (markers.js MODEL_VERTEX / MODEL_FRAGMENT, or the
   city scene's cutaway copies) with windows: the vertex shader hands on
   `facade`, the fragment shader darkens the colour where a window is.
   Throws if the shaders no longer have the lines it hooks onto. */
export function withWindows(vertex, fragment) {
  const v = vertex
    .replace("in vec3 color;", "in vec3 color;\nin vec3 facade;\nout vec3 vFacade;")
    .replace("void main() {", "void main() {\n  vFacade = facade;");
  const f = fragment
    .replace("in vec3 vColor;", `in vec3 vColor;\n${WINDOW_GLSL}`)
    .replace("grade(vColor)", "grade(vColor * windowShade())");
  const hooked = v.includes("in vec3 facade;") && v.includes("vFacade = facade;")
    && f.includes("in vec3 vFacade;") && f.includes("vColor * windowShade()");
  if (!hooked) {
    throw new Error("city windows: model shaders changed shape");
  }
  return [v, f];
}

// A plan-drawn building's own windows (planFaces): dark glass, this far
// either way along the wall and out from it (cells), from and to this far up
// its storey.
export const PANE_RGB = [0.16, 0.18, 0.21];
const PANE_HALF = 0.11;
const PANE_OUT = 0.04;
const PANE_FROM = 0.4;
const PANE_TO = 0.75;

// A cornice: a ledge round a part at its eaves (and where a tier steps in),
// this far out from the walls and this tall, in cells and storeys. Only
// there, never a band on every storey.
export const CORNICE_OUT = 0.14;
export const CORNICE_TALL = 0.22;

/* --- a building drawn from its floor plan -------------------------------
   (mapgen/local/fit_lots.py prisms; docs/plans/plan-city-buildings-from-plans.md)
   A building with `prisms` is drawn from them on both maps, in place of its
   parts' boxes: each `walls` prism stood from its first storey to past its
   last, plaster with windows; each `top` roofed by the building's `roof`
   (a terrace against a taller storey is a flat walk) -- a pitched roof in
   its traced steps, eaves EAVES_OUT past the walls, rising as roofSteps'
   would over the same half-width; a flat or crenellated top a parapet,
   with merlons on a crenellated one -- and a cornice at the eaves of every
   top. Outlines are in cells, wound so that the outward side of an edge
   a -> b is (dy, -dx): an outer loop with positive area (x east, y south),
   a hole the other way. */

// How far a roof's eaves stand out past the walls, in cells.
export const EAVES_OUT = 0.3;
// A parapet round a flat top: how thick (cells) and how tall (model units).
const PARAPET_IN = 0.2;
const PARAPET_UNITS = 0.7;
// A crenellated top's merlons: how long each is and the gap between, in cells.
const MERLON = 0.4;

/* Whether a building is drawn from its plan's prisms. */
export function fromPlan(building) {
  return Boolean(building?.prisms?.length);
}

function edgeNormal(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy) || 1;
  return [dy / length, -dx / length];
}

/* A loop moved `d` cells outward from the solid it bounds (in for d < 0),
   each corner mitred. */
export function offsetLoop(loop, d) {
  const n = loop.length;
  return loop.map((p, i) => {
    const n1 = edgeNormal(loop[(i - 1 + n) % n], p), n2 = edgeNormal(p, loop[(i + 1) % n]);
    const k = Math.max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [p[0] + ((n1[0] + n2[0]) * d) / k, p[1] + ((n1[1] + n2[1]) * d) / k];
  });
}

/* The edge of `loops` nearest `point`: {q (the nearest point on it), a, b,
   length}, or null. */
function nearestEdge(loops, [px, py]) {
  let best = null;
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
      const t = Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
      const q = [a[0] + dx * t, a[1] + dy * t];
      const far = Math.hypot(q[0] - px, q[1] - py);
      if (!best || far < best.far) best = { far, q, a, b, length: Math.sqrt(l2) };
    });
  }
  return best;
}

/* Every face of a plan-drawn building, as triangles handed to
   emit(points, normal, kind, along): `points` three [x, y, z] (cells across,
   model units up from the building's foot), wound so (b - a) x (c - b)
   points along `normal`; `kind` wall, cap, ledge, base, door, window, or roofK
   for a pitched roof's Kth step up (roof0 the eaves); `along` each point's
   distance along its wall in cells (walls only, for the windows; null
   otherwise). `style` the building's roof; `base` {top, out, bottom} a
   stone base round its foot up to `top` model units (left out: no base);
   `door` {tall, half, out, bottom} the door on the plan's door (left out:
   none). */
export function planFaces(building, { style = "gabled", emit, base = null, door = null, wallOut = 0 }) {
  const tri = (a, b, c, normal, kind, along = null) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const flip = cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] < 0;
    if (flip) emit([a, c, b], normal, kind, along && [along[0], along[2], along[1]]);
    else emit([a, b, c], normal, kind, along);
  };
  const quad = (a, b, c, d, normal, kind, along = null) => {
    tri(a, b, c, normal, kind, along && [along[0], along[1], along[2]]);
    tri(a, c, d, normal, kind, along && [along[0], along[2], along[3]]);
  };
  // A loop's sides from z0 to z1, facing outward.
  const sides = (loop, z0, z1, kind, windows = false) => {
    let run = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 1e-4) continue;
      const along = windows ? [run, run + length, run + length, run] : null;
      quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], [...edgeNormal(a, b), 0], kind, along);
      run += length;
    }
  };
  // A shape's top (an outer loop and its holes) at z, facing up.
  const cap = (shape, z, kind) => {
    const [outer, ...holes] = shape;
    const contour = outer.map(([x, y]) => new THREE.Vector2(x, y));
    const holeVs = holes.map((h) => h.map(([x, y]) => new THREE.Vector2(x, y)));
    const all = [...outer, ...holes.flat()];
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, holeVs)) {
      tri([...all[i], z], [...all[j], z], [...all[k], z], [0, 0, 1], kind);
    }
  };
  // The flat band between a loop and the same loop moved `d` out, at z.
  const ring = (loop, d, z, kind) => {
    const moved = offsetLoop(loop, d);
    for (let i = 0; i < loop.length; i += 1) {
      const j = (i + 1) % loop.length;
      quad([...loop[i], z], [...loop[j], z], [...moved[j], z], [...moved[i], z], [0, 0, 1], kind);
    }
  };
  // A box standing on segment a-b, `width` cells deep inward, from z0 to z1.
  const merlon = (a, b, width, z0, z1) => {
    const [nx, ny] = edgeNormal(a, b);
    const c = [b[0] - nx * width, b[1] - ny * width], d = [a[0] - nx * width, a[1] - ny * width];
    const loop = [a, b, c, d];
    sides(loop, z0, z1, "ledge");
    quad([...a, z1], [...b, z1], [...c, z1], [...d, z1], [0, 0, 1], "ledge");
  };

  // A flat top's parapet round `loop` from `eaves`: its outer face the
  // wall's, its inner face in from it; merlons along it on a crenellated top.
  const parapet = (loop, eaves, crenellated) => {
    const top = eaves + PARAPET_UNITS;
    sides(loop, eaves, top, "ledge");
    sides([...offsetLoop(loop, -PARAPET_IN)].reverse(), eaves, top, "ledge");
    ring(loop, -PARAPET_IN, top, "ledge");
    if (!crenellated) return;
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const at = (s) => [a[0] + ((b[0] - a[0]) * s) / length, a[1] + ((b[1] - a[1]) * s) / length];
      for (let t = MERLON / 2; t + MERLON <= length; t += MERLON * 2) merlon(at(t), at(t + MERLON), PARAPET_IN, top, top + 0.9);
    });
  };
  // A pitched roof over a top, in its traced steps.
  const pitched = (prism, eaves) => {
    const levels = style === "gabled" ? prism.gable : prism.hip;
    if (!levels?.length) return;
    const rise = (prism.half * (PITCH[style] ?? PITCH.gabled) * ROOF_RISE) / MODEL_UNIT_PER_CELL;
    const stepUp = rise / levels.length;
    levels.forEach((shapes, k) => {
      const z0 = eaves + k * stepUp, z1 = eaves + (k + 1) * stepUp;
      for (const shape of shapes) {
        const drawn = k === 0 ? shape.map((loop) => offsetLoop(loop, EAVES_OUT)) : shape;
        for (const loop of drawn) sides(loop, z0, z1, `roof${k}`);
        cap(drawn, z1, `roof${k}`);
      }
    });
  };

  const unit = STOREY_UNITS;
  // Its own windows where its rooms have them (game/service.py
  // _grid_windows); the shader's pattern only for a building without.
  const own = Array.isArray(building.windows);
  for (const prism of building.prisms) {
    const loops = prism.shapes.flat();
    if (prism.kind === "walls") {
      for (const loop of loops) sides(wallOut ? offsetLoop(loop, wallOut) : loop, prism.z0 * unit, prism.z1 * unit, "wall", !own);
      continue;
    }
    const eaves = prism.z * unit;
    // A cornice round the top at its eaves (CORNICE_OUT, CORNICE_TALL).
    for (const loop of loops) {
      sides(offsetLoop(loop, CORNICE_OUT), eaves - CORNICE_TALL * unit, eaves, "ledge");
      ring(loop, CORNICE_OUT, eaves, "ledge");
    }
    if (!prism.terrace && !flatTopped(style)) {
      pitched(prism, eaves);
      continue;
    }
    for (const shape of prism.shapes) cap(shape, eaves, "cap");
    for (const loop of loops) parapet(loop, eaves, style === "crenellated" && !prism.terrace);
  }
  // The stone base round the ground storey's walls.
  const ground = building.prisms.find((p) => p.kind === "walls" && p.z0 === 0);
  if (base && ground) {
    for (const loop of ground.shapes.flat()) {
      sides(offsetLoop(loop, base.out), base.bottom ?? 0, base.top, "base");
      ring(loop, base.out, base.top, "base");
    }
  }
  // Each window a dark pane just proud of the wall nearest it, on its storey.
  for (const [x, y, storey] of own ? building.windows : []) {
    const walls = building.prisms.find((p) => p.kind === "walls" && p.z0 <= storey && storey < p.z1);
    if (!walls) continue;
    const loops = walls.shapes.flat().map((loop) => (wallOut ? offsetLoop(loop, wallOut) : loop));
    const best = nearestEdge(loops, [x, y]);
    if (!best || best.length < PANE_HALF * 2) continue;
    const { q, a, b, length } = best;
    const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
    const [nx, ny] = edgeNormal(a, b);
    const s0 = [q[0] - ux * PANE_HALF, q[1] - uy * PANE_HALF], s1 = [q[0] + ux * PANE_HALF, q[1] + uy * PANE_HALF];
    const o0 = [s0[0] + nx * PANE_OUT, s0[1] + ny * PANE_OUT], o1 = [s1[0] + nx * PANE_OUT, s1[1] + ny * PANE_OUT];
    const i0 = [s0[0] - nx * 0.05, s0[1] - ny * 0.05], i1 = [s1[0] - nx * 0.05, s1[1] - ny * 0.05];
    const z0 = (storey + PANE_FROM) * unit, z1 = (storey + PANE_TO) * unit;
    sides([o0, o1, i1, i0], z0, z1, "window");
    quad([...i0, z1], [...i1, z1], [...o1, z1], [...o0, z1], [0, 0, 1], "window");
  }
  // The door, on the wall nearest the plan's door to the outside.
  if (door && ground && building.plan_door) {
    const best = nearestEdge(ground.shapes.map((s) => s[0]), building.plan_door);
    if (best) {
      const { q, a, b, length } = best;
      const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
      const s0 = [q[0] - ux * door.half, q[1] - uy * door.half], s1 = [q[0] + ux * door.half, q[1] + uy * door.half];
      const [nx, ny] = edgeNormal(a, b);
      const o0 = [s0[0] + nx * door.out, s0[1] + ny * door.out], o1 = [s1[0] + nx * door.out, s1[1] + ny * door.out];
      // Outward face, ends and top, from a little inside the wall.
      const i0 = [s0[0] - nx * 0.05, s0[1] - ny * 0.05], i1 = [s1[0] - nx * 0.05, s1[1] - ny * 0.05];
      const box = [i0, i1, o1, o0];
      sides([o0, o1, i1, i0], door.bottom ?? 0, door.tall, "door");
      quad([...box[0], door.tall], [...box[1], door.tall], [...box[2], door.tall], [...box[3], door.tall], [0, 0, 1], "door");
    }
  }
}
