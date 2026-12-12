/* The terrain surface: one continuous triangle mesh over the whole window.

   A vertex sits on every cell's centre and takes that cell's height
   (levelize.js), plus one ring of vertices past the window's edge that drops
   to the open sea floor, so land running off the map slopes down into the
   sea instead of ending in a cut. Heights are displaced in the vertex shader
   from a texture (terrain.glsl.js), so a window swap or a dug POI pad is a
   texture upload, not a mesh rebuild.

   The mesh is cut into chunks so three.js can frustum-cull per chunk. Every
   chunk draws the same grid of vertices (one shared buffer) shifted by its
   own corner, which rides in a one-instance attribute so all the chunks can
   share one material. Quads whose four corners are all open sea are left
   out: the sea plane under the map draws exactly that surface. */
import * as THREE from "../../vendor/three/three.module.min.js";

// Quads per chunk side. 128 is 32k triangles a chunk, and its 129 x 129
// vertices still fit 16-bit indices.
export const CHUNK_QUADS = 128;

let template = null;

/* The shared vertex grid and the index of a full chunk. */
function chunkTemplate() {
  if (template) return template;
  const side = CHUNK_QUADS + 1;
  const local = new Float32Array(side * side * 2);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      local[(y * side + x) * 2] = x;
      local[(y * side + x) * 2 + 1] = y;
    }
  }
  const full = new Uint16Array(CHUNK_QUADS * CHUNK_QUADS * 6);
  let at = 0;
  for (let y = 0; y < CHUNK_QUADS; y++) {
    for (let x = 0; x < CHUNK_QUADS; x++) at = pushQuad(full, at, x, y);
  }
  template = {
    local: new THREE.Float32BufferAttribute(local, 2),
    full: new THREE.Uint16BufferAttribute(full, 1),
  };
  return template;
}

/* Two triangles, counter-clockwise from above, split along the a-c
   diagonal -- the split windowHeight (markers.js) interpolates by. */
function pushQuad(index, at, x, y) {
  const side = CHUNK_QUADS + 1;
  const a = y * side + x;
  const b = a + 1;
  const c = a + side + 1;
  const d = a + side;
  index[at++] = a; index[at++] = b; index[at++] = c;
  index[at++] = a; index[at++] = c; index[at++] = d;
  return at;
}

/* Builds the chunks for a window. `deep` is the open sea floor in levels
   (levelize.js), the height every vertex off the window takes. */
export function createSurfaceChunks(win, material) {
  const { local, full } = chunkTemplate();
  const { width, height, level } = win;
  const deepAt = -(win.deep ?? Infinity) + 1e-4;
  const isDeep = (x, y) => x < 0 || y < 0 || x >= width || y >= height
    || level[y * width + x] <= deepAt;
  const quadsX = width + 1;
  const quadsY = height + 1;
  const chunks = [];
  for (let qy0 = -1; qy0 < quadsY - 1; qy0 += CHUNK_QUADS) {
    for (let qx0 = -1; qx0 < quadsX - 1; qx0 += CHUNK_QUADS) {
      const nx = Math.min(CHUNK_QUADS, quadsX - 1 - qx0);
      const ny = Math.min(CHUNK_QUADS, quadsY - 1 - qy0);
      const index = new Uint16Array(nx * ny * 6);
      let at = 0;
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const vx = qx0 + x;
          const vy = qy0 + y;
          if (isDeep(vx, vy) && isDeep(vx + 1, vy) && isDeep(vx, vy + 1) && isDeep(vx + 1, vy + 1)) continue;
          at = pushQuad(index, at, x, y);
        }
      }
      if (at === 0) continue;
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute("aLocal", local);
      geometry.setAttribute("aChunk", new THREE.InstancedBufferAttribute(new Float32Array([qx0, qy0]), 2));
      geometry.setIndex(at === full.count ? full : new THREE.Uint16BufferAttribute(index.subarray(0, at), 1));
      geometry.instanceCount = 1;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData = { qx0, qy0, nx, ny };
      mesh.matrixAutoUpdate = false;
      chunks.push(mesh);
    }
  }
  return chunks;
}

/* Places a chunk's bounding sphere around the ground it draws. Positions
   live in the shader, so three has nothing to compute it from; called again
   whenever the heights change (a dug pad). */
export function refreshSurfaceBounds(chunk, win, levelHeight, seaZ) {
  const { qx0, qy0, nx, ny } = chunk.userData;
  const { width, height, level, step, originX, originY } = win;
  let top = seaZ;
  for (let y = Math.max(0, qy0); y <= Math.min(height - 1, qy0 + ny); y++) {
    for (let x = Math.max(0, qx0); x <= Math.min(width - 1, qx0 + nx); x++) {
      const z = level[y * width + x] * levelHeight;
      if (z > top) top = z;
    }
  }
  const clampX = (v) => Math.min(win.worldWidth ?? Infinity, Math.max(0, v));
  const clampY = (v) => Math.min(win.worldHeight ?? Infinity, Math.max(0, v));
  const x0 = clampX(originX + (qx0 + 0.5) * step);
  const x1 = clampX(originX + (qx0 + nx + 0.5) * step);
  const y0 = clampY(originY + (qy0 + 0.5) * step);
  const y1 = clampY(originY + (qy0 + ny + 0.5) * step);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const radius = Math.hypot(x1 - cx, y1 - cy, (top - seaZ) / 2) + step;
  chunk.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, (top + seaZ) / 2), radius);
  chunk.geometry.boundingBox = null;
}
