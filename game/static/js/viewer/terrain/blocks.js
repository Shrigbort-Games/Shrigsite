/* The instanced block template and its chunking.

   Geometry is built once at startup and reused for every window forever: one
   five-faced unit box (top plus four walls, no floor), instanced once per
   terrain cell, displaced in the vertex shader. Nothing here changes when a
   window loads -- only the textures do.

   The grid is split into chunks so three.js can frustum-cull per chunk.
   Without that, every cell in the window is submitted at every zoom level;
   with it the drawn instance count stays roughly constant, because zooming
   in shows fewer chunks at higher magnification rather than the same cells
   more closely.

   Chunks are a fixed number of CELLS across, not a fixed number per grid.
   At 12 per axis an 8192 map's full-detail chunk was 341 cells across,
   116k blocks, and a chunk is drawn whole if any of it is on screen: fully
   zoomed in, the few chunks under the camera still cost 5 ms. Bounding spheres are set by hand: vertex positions are
   computed in the shader, so three cannot derive them from the geometry. */
import * as THREE from "../../vendor/three/three.module.min.js";

// 128 cells is 16k blocks a chunk. Smaller costs draw calls: zoomed out,
// a coarse copy (lod.js) is on screen across a couple of thousand cells.
export const CHUNK_CELLS = 128;

// Per face: four corners, wound counter-clockwise as seen from outside so
// back-face culling can be left on. faceId 0 = top, 1 = -Y, 2 = +X,
// 3 = +Y, 4 = -X, matching FACE_OFFSET/FACE_NORMAL in terrain.glsl.js.
// Each entry is [cornerX, cornerY, atTop].
const FACES = [
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], // top
  [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]], // -Y
  [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], // +X
  [[1, 1, 1], [1, 1, 0], [0, 1, 0], [0, 1, 1]], // +Y
  [[0, 1, 1], [0, 1, 0], [0, 0, 0], [0, 0, 1]], // -X
];

/* The per-vertex half of the template, shared by every chunk -- only the
   per-instance cell coordinates differ. */
export function createBlockTemplate() {
  const corners = [];
  const faceIds = [];
  const tops = [];
  const indices = [];
  FACES.forEach((face, faceId) => {
    const base = faceId * 4;
    for (const [cornerX, cornerY, atTop] of face) {
      corners.push(cornerX, cornerY);
      faceIds.push(faceId);
      tops.push(atTop);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return {
    corner: new THREE.Float32BufferAttribute(corners, 2),
    faceId: new THREE.Float32BufferAttribute(faceIds, 1),
    top: new THREE.Float32BufferAttribute(tops, 1),
    index: new THREE.Uint16BufferAttribute(indices, 1),
  };
}

function chunkBounds(index, total, cells) {
  const low = Math.floor((index * cells) / total);
  const high = Math.floor(((index + 1) * cells) / total);
  return [low, high];
}

/* One InstancedBufferGeometry per chunk, each carrying the absolute cell
   coordinates of its own cells. Absolute (rather than chunk-local plus a
   per-chunk uniform) so every chunk can share one material, which is what
   keeps this a single shader and a single uniform set. */
function createChunkGeometry(template, cellX0, cellX1, cellY0, cellY1, gridWidth, skip) {
  const width = cellX1 - cellX0;
  const height = cellY1 - cellY0;
  const cells = new Uint16Array(width * height * 2);
  let cursor = 0;
  for (let y = cellY0; y < cellY1; y++) {
    for (let x = cellX0; x < cellX1; x++) {
      if (skip && skip[y * gridWidth + x]) continue;
      cells[cursor++] = x;
      cells[cursor++] = y;
    }
  }
  if (cursor === 0) return null;
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("aCorner", template.corner);
  geometry.setAttribute("aFaceId", template.faceId);
  geometry.setAttribute("aTop", template.top);
  geometry.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells.subarray(0, cursor), 2));
  geometry.setIndex(template.index);
  geometry.instanceCount = cursor / 2;
  return geometry;
}

/* The lowest and highest level a chunk's blocks reach: its own cells plus
   the ring around it, since a wall drops to its neighbour's level. */
function levelRange(level, gridWidth, gridHeight, { cellX0, cellX1, cellY0, cellY1 }) {
  let low = 255;
  let high = 0;
  const y1 = Math.min(gridHeight, cellY1 + 1);
  const x1 = Math.min(gridWidth, cellX1 + 1);
  for (let y = Math.max(0, cellY0 - 1); y < y1; y++) {
    for (let x = Math.max(0, cellX0 - 1); x < x1; x++) {
      const value = level[y * gridWidth + x];
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  return [low, high];
}

/* Places a chunk's bounding sphere in world space, around the heights its
   own blocks reach. Sized by the whole map's height instead, every sphere
   on a tall map was hundreds of units deep and chunks well off screen were
   still drawn. One level of slack each way covers the world-edge skirt
   (one below sea level) and the water's lift. Called again whenever the
   window is rebuilt. */
export function refreshChunkBounds(chunk, { originX, originY, step, level, gridWidth, gridHeight, levelHeight }) {
  const { cellX0, cellX1, cellY0, cellY1 } = chunk.userData;
  const worldX0 = originX + cellX0 * step;
  const worldX1 = originX + cellX1 * step;
  const worldY0 = originY + cellY0 * step;
  const worldY1 = originY + cellY1 * step;
  const [low, high] = levelRange(level, gridWidth, gridHeight, chunk.userData);
  const bottom = (low - 1) * levelHeight;
  const top = (high + 1) * levelHeight;
  const centerX = (worldX0 + worldX1) / 2;
  const centerY = (worldY0 + worldY1) / 2;
  const radius = Math.hypot(worldX1 - centerX, worldY1 - centerY, (top - bottom) / 2);
  chunk.geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(centerX, centerY, (top + bottom) / 2), radius);
  // Positions live in the shader, so three has nothing to compute these
  // from; blanking the box keeps it from being derived and disagreeing.
  chunk.geometry.boundingBox = null;
}

/* `skip`, when given, is one byte per cell of the grid: a non-zero cell is
   left out of every chunk (open ocean the sea quad already draws), and a
   chunk left with no cells at all is not made. */
export function createChunks(cells, material, skip = null) {
  const template = createBlockTemplate();
  const chunks = [];
  const perAxis = Math.max(1, Math.ceil(cells / CHUNK_CELLS));
  for (let chunkY = 0; chunkY < perAxis; chunkY++) {
    const [cellY0, cellY1] = chunkBounds(chunkY, perAxis, cells);
    for (let chunkX = 0; chunkX < perAxis; chunkX++) {
      const [cellX0, cellX1] = chunkBounds(chunkX, perAxis, cells);
      if (cellX1 <= cellX0 || cellY1 <= cellY0) continue;
      const geometry = createChunkGeometry(template, cellX0, cellX1, cellY0, cellY1, cells, skip);
      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData = { cellX0, cellX1, cellY0, cellY1 };
      mesh.matrixAutoUpdate = false;
      chunks.push(mesh);
    }
  }
  return chunks;
}
