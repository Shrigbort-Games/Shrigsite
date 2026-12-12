/* The instanced block template: one five-faced unit box (top plus four
   walls, no floor), displaced in a vertex shader. The terrain itself is a
   continuous mesh now (mesh.js); the cloud wall and the fog of war over
   unexplored ground (clouds.js) are still drawn as blocks. */
import * as THREE from "../../vendor/three/three.module.min.js";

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
