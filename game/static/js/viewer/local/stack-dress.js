/* The stacked view's dressing for a building: trim on its outside walls
   and a roof over every room with nothing built above it. Pure geometry
   over world units; floorplan.scene.js decides which walls are outside and
   which rooms are open to the sky.

   Trim is plain and square, to break up a long flat wall: a plinth along
   the foot of each story and a cornice along its top. Windows are the
   floor plan's own (windowPanes). A crenellated roof adds merlons along
   the top of the outside walls.

   A roof is the room's outline drawn up to a ridge -- a point for a
   pyramid, cone or dome, a line along the room's long side for a gable or
   hip -- so it fits a room of any shape, round towers and odd caves of
   masonry included. */
import * as THREE from "../../vendor/three/three.module.min.js";

// Roof styles a building may have (the floor plan's `roof`). Flat and
// crenellated are walls' business (a lid and merlons); the rest are drawn
// here.
export const ROOF_STYLES = ["flat", "crenellated", "gabled", "hipped", "dome", "conical"];

// Rise over half the room's short side.
const PITCH = { gabled: 0.75, hipped: 0.7, conical: 1.6, dome: 1 };
const DOME_RINGS = 6;
// A fixed light, so a roof's slopes read apart; mild, so its colour is
// still the roof colour.
const LIGHT = new THREE.Vector3(-0.45, -0.55, 0.7).normalize();

/* Whether a room's outline is round: many corners, about as wide as deep. */
export function isRound(loop) {
  if (loop.length < 12) return false;
  const xs = loop.map((p) => p[0]), ys = loop.map((p) => p[1]);
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
  return Math.min(w, h) / Math.max(w, h) > 0.8;
}

/* Whether a room's outline nearly fills the box round it: a pitched roof
   drawn up to one ridge only fits such a room; an L or a ragged outline
   folds it over itself. */
function boxy(loop) {
  const xs = loop.map((p) => p[0]), ys = loop.map((p) => p[1]);
  const box = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  let twice = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const [x1, y1] = loop[i], [x2, y2] = loop[(i + 1) % loop.length];
    twice += x1 * y2 - x2 * y1;
  }
  return box > 0 && Math.abs(twice) / 2 >= 0.9 * box;
}

/* The style a room's roof takes from the building's: a round room under a
   pitched roof gets a cone, as a tower would; a room too odd a shape for
   one ridge gets a flat roof. */
export function roofForRoom(style, loop) {
  const known = ROOF_STYLES.includes(style) ? style : "flat";
  if (!["gabled", "hipped", "dome", "conical"].includes(known) || loop.length < 3) return known;
  if ((known === "gabled" || known === "hipped") && isRound(loop)) return "conical";
  if (!isRound(loop) && !boxy(loop)) return "flat";
  return known;
}

/* A room's roof as a mesh standing on z = 0 (the caller lifts it to the
   top of the walls), or null for a style that has none. `loop` is the
   outline in world units. */
export function roofMesh(loop, style, color) {
  if (!["gabled", "hipped", "dome", "conical"].includes(style) || loop.length < 3) return null;
  const xs = loop.map((p) => p[0]), ys = loop.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const alongX = maxX - minX >= maxY - minY;
  const half = Math.min(maxX - minX, maxY - minY) / 2;
  const rise = half * PITCH[style];
  // Where each outline point is drawn up to: the ridge's nearest point.
  let ridge;
  if (style === "gabled" || style === "hipped") {
    const inset = style === "hipped" ? half : 0;
    const lo = (alongX ? minX : minY) + inset, hi = (alongX ? maxX : maxY) - inset;
    ridge = ([x, y]) => {
      const t = Math.max(Math.min(lo, hi), Math.min(Math.max(lo, hi), alongX ? x : y));
      return alongX ? [t, cy] : [cx, t];
    };
  } else {
    ridge = () => [cx, cy];
  }
  const rings = style === "dome" ? DOME_RINGS : 1;
  const profile = style === "dome" ? (t) => Math.sqrt(1 - (1 - t) ** 2) : (t) => t;
  const n = loop.length;
  const positions = [];
  for (let k = 0; k <= rings; k += 1) {
    const t = k / rings;
    for (const p of loop) {
      const [rx, ry] = ridge(p);
      positions.push(p[0] + (rx - p[0]) * t, p[1] + (ry - p[1]) * t, rise * profile(t));
    }
  }
  const index = [];
  for (let k = 0; k < rings; k += 1) {
    for (let j = 0; j < n; j += 1) {
      const a = k * n + j, b = k * n + (j + 1) % n, c = a + n, d = b + n;
      index.push(a, b, d, a, d, c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute("normal");
  const base = new THREE.Color(color);
  const colors = [];
  const normal = new THREE.Vector3();
  for (let v = 0; v < normals.count; v += 1) {
    normal.fromBufferAttribute(normals, v);
    if (normal.z < 0) normal.negate();
    const light = 0.8 + 0.3 * Math.max(0, normal.dot(LIGHT));
    colors.push(base.r * light, base.g * light, base.b * light);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

const unitBox = new THREE.BoxGeometry(1, 1, 1);

/* A box along the line a -> b (world units), `height` tall from `z`,
   `thickness` across; null for a line too short to see. */
function block(a, b, z, height, thickness, material) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-3) return null;
  const mesh = new THREE.Mesh(unitBox, material);
  mesh.scale.set(length, thickness, height);
  mesh.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z + height / 2);
  mesh.rotation.z = Math.atan2(dy, dx);
  return mesh;
}

/* A story's windows, as a group standing on z = 0: a dark pane at mid
   height at each of `windows` ({point, angle} in world units; the floor
   plan's, mapgen/local/windows.py), standing proud of a wall `wall` thick. */
export function windowPanes(windows, { story, wall, color }) {
  const group = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  const width = story * 0.22, tall = story * 0.32;
  for (const { point, angle } of windows) {
    const dx = Math.cos(angle) * width / 2, dy = Math.sin(angle) * width / 2;
    const piece = block([point[0] - dx, point[1] - dy], [point[0] + dx, point[1] + dy],
      story / 2 - tall / 2, tall, wall + story * 0.04, material);
    if (piece) group.add(piece);
  }
  return group;
}

/* Trim for one story's outside walls, as a group standing on z = 0.
   `walls` are [a, b, merlons] runs of outside wall in world units
   (doorways already left out), `merlons` set for square teeth along the
   top too (a crenellated roof); `story` is the story's height and `wall`
   the wall's thickness. */
export function wallTrim(walls, { story, wall, color }) {
  const group = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  const band = story * 0.07;
  const proud = wall + story * 0.05;
  const tooth = story * 0.14;
  // How far along the next piece of wall its first tooth falls, carried
  // from one piece to the next.
  let nextTooth = 0;
  for (const [a, b, merlons] of walls) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Plinth and cornice: a band at the foot and the top of the story.
    for (const z of [0, story - band]) {
      const piece = block(a, b, z, band, proud, material);
      if (piece) group.add(piece);
    }
    const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (!merlons) continue;
    // Teeth on top of the wall, a gap the width of a tooth between each,
    // spaced along the whole run rather than per piece: a round tower's
    // wall is many pieces each shorter than a tooth and its gap.
    let along = nextTooth;
    for (; along < length; along += tooth * 2) {
      const from = Math.max(0, along - tooth / 2), to = Math.min(length, along + tooth / 2);
      const piece = block(at(from / length), at(to / length), story, tooth, proud, material);
      if (piece) group.add(piece);
    }
    nextTooth = along - length;
  }
  return group;
}
