/* The cloud wall: blocky voxel cloud standing on the sea all the way round
   the map, at one height, cutting the world off at its edge.

   Voxels, not puffs or a fogged plane, for three reasons. They match the
   terrain; they cost nothing (the same five-faced instanced block the
   terrain draws, lit by the same rig); and they are made of cells, so
   covering ground later -- fog of war over undiscovered chunks -- is a
   matter of adding cells over land, not a new renderer.

   What makes this safe where every earlier cloud was not: the map's border
   is now guaranteed sea (engine/src/island.rs ISLAND_MARGIN, world.rs
   BORDER_SEA_SPAN), so the wall's inner line -- carried a little inside the
   boundary and wobbled so it is not a rectangle -- never crosses land.
   Nothing it stands on has a hillside for it to slice; its inner faces are
   simply a wall, and the sea runs under it.

   Coverage reaches as far as the sea quad does, in three rings of
   progressively larger blocks: the eye cannot tell a block's size at three
   spans' distance, and one size everywhere would be over half a million
   instances. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { createBlockTemplate } from "./blocks.js";
import { FACE_TABLES, LIGHTING, GRADING, tealFilter } from "./terrain.glsl.js";

/* How far inside the map's boundary the wall's inner line sits on average,
   and how far the wobble may carry it either way, both as fractions of the
   map's span. Their sum is the deepest the cloud ever reaches into the map,
   and it has to stay under the generator's sea margin (7% of the span) or
   the wall lands on a coast. */
const LAP_SPAN = 0.015;
const WISP_SPAN = 0.05;

/* Block size and outer reach of each ring, as fractions of the map's span,
   measured from the map's boundary. The last reach matches SEA_SPANS in
   terrain.scene.js. */
const RINGS = [
  { reach: 1.0, size: 1 / 64 },
  { reach: 3.0, size: 1 / 32 },
  { reach: 8.0, size: 1 / 16 },
];

/* The wall's height as a share of the terrain's full drawn height. One
   height around the whole map is the point -- but it is the height of the
   bank, not of every block: billows at bay scale swing it by BILLOW, and
   each block then takes its own share between JUMBLE and 1 of that, or the
   bank is a white floor with hairline cracks rather than cloud. */
const TOP_SHARE = 0.8;
const BILLOW = 0.3;
const JUMBLE = 0.45;

/* The inner line frays over this many blocks: blocks near it drop out at
   random and the ones that stay are lower, so the bank steps up out of the
   sea instead of standing on it as a parapet. */
const FRAY_BLOCKS = 2.5;

const CLOUD_VERTEX = /* glsl */`
precision highp float;

uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uBase;

in vec2 aCorner;
in float aFaceId;
in float aTop;
in vec3 aBlock;   // origin x, origin y, size
in float aHeight;

out vec3 vLight;

${FACE_TABLES}
${LIGHTING}

void main() {
  int faceId = int(aFaceId + 0.5);
  vec2 xy = aBlock.xy + aCorner * aBlock.z;
  float z = mix(uBase, aHeight, aTop);
  // Cloud is lit softly: the rig's full shade side makes a bank of it read
  // as blocks of grey stone.
  vLight = mix(vec3(1.0), faceLight(FACE_NORMAL[faceId]), 0.45);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(xy, z, 1.0);
}
`;

const CLOUD_FRAGMENT = /* glsl */`
precision highp float;

in vec3 vLight;
out vec4 fragColor;

${GRADING}

// Cloud is white; the rig's shade side keeps it from going flat.
const vec3 CLOUD = vec3(0.97, 0.98, 1.00);

void main() {
  fragColor = vec4(grade(CLOUD * vLight), 1.0);
}
`;

function hash(x, y, seed) {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

/* Smooth value noise on world coordinates at one wavelength. */
function noise(x, y, wavelength, seed) {
  const px = x / wavelength;
  const py = y / wavelength;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const tx = px - x0;
  const ty = py - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = hash(x0, y0, seed);
  const b = hash(x0 + 1, y0, seed);
  const c = hash(x0, y0 + 1, seed);
  const d = hash(x0 + 1, y0 + 1, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

/* Signed distance from the map's boundary: negative inside, positive out. */
function beyondMap(x, y, worldWidth, worldHeight) {
  const dx = Math.abs(x - worldWidth / 2) - worldWidth / 2;
  const dy = Math.abs(y - worldHeight / 2) - worldHeight / 2;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0);
}

/* Whether a block centred here belongs to the wall, and how tall it is.
   Returns null for a block that is inside the wobbled inner line. */
function blockAt(cx, cy, size, span, lap, wisp, top, beyond) {
  // The inner line: the boundary carried in by the lap and swung by a
  // bay-scale wobble plus a finer crinkle.
  const edge = beyond + lap
    + (noise(cx, cy, span * 0.12, 1) - 0.5) * wisp
    + (noise(cx, cy, span * 0.03, 2) - 0.5) * wisp * 0.4;
  const own = hash(Math.round(cx / size), Math.round(cy / size), 5);
  // Fray: inside the line nothing; within FRAY_BLOCKS of it a block stays
  // with a chance that rises with distance, and stands lower.
  const fray = edge / (size * FRAY_BLOCKS);
  if (fray < 0 || own > fray + 0.15) return null;
  const rise = Math.min(1, 0.35 + fray * 0.65);
  const billow = 1 + (noise(cx, cy, span * 0.09, 3) - 0.5) * 2 * BILLOW
    + (noise(cx, cy, span * 0.025, 4) - 0.5) * BILLOW * 0.6;
  const jumble = JUMBLE + (1 - JUMBLE) * hash(Math.round(cx / size), Math.round(cy / size), 6);
  return top * billow * jumble * rise;
}

/* One ring: a grid of its own block size covering its annulus.

   Every ring's grid is anchored at the world origin and each ring's blocks
   are twice the last's, so each block of one ring is exactly four of the
   ring inside it. A block is in its ring when its centre is past the inner
   ring's reach AND the next ring's block it sits in has its centre short of
   this ring's reach. Testing only its own centre against both edges, as
   this used to, left patches where a coarse block's centre fell short (so
   it was left out) while the fine blocks under it fell past (so they were
   too): the sea showed through as a dotted oval at every ring's edge. */
function layoutRing(ring, innerReach, nextSize, world, out) {
  const { worldWidth, worldHeight, span, lap, wisp, top } = world;
  const size = span * ring.size;
  const outer = span * ring.reach;
  // Past `outer` by one next-ring block: a block there can still sit in a
  // next-ring block whose centre is short of it.
  const extent = outer + (nextSize || 0);
  const start = Math.floor(-extent / size) * size;
  const enclosing = (value) => (nextSize ? (Math.floor(value / nextSize) + 0.5) * nextSize : value);
  for (let y = start; y < worldHeight + extent; y += size) {
    for (let x = start; x < worldWidth + extent; x += size) {
      const cx = x + size / 2;
      const cy = y + size / 2;
      const beyond = beyondMap(cx, cy, worldWidth, worldHeight);
      if (beyond < innerReach) continue;
      if (beyondMap(enclosing(cx), enclosing(cy), worldWidth, worldHeight) >= outer) continue;
      const height = blockAt(cx, cy, size, span, lap, wisp, top, beyond);
      if (height === null) continue;
      out.blocks.push(x, y, size);
      out.heights.push(height);
    }
  }
  return outer;
}

function layoutBlocks({ worldWidth, worldHeight, maxHeight }) {
  const span = Math.max(worldWidth, worldHeight);
  const world = {
    worldWidth, worldHeight, span,
    lap: span * LAP_SPAN, wisp: span * WISP_SPAN, top: maxHeight * TOP_SHARE,
  };
  const out = { blocks: [], heights: [] };
  let innerReach = 0;
  RINGS.forEach((ring, i) => {
    const next = RINGS[i + 1];
    innerReach = layoutRing(ring, innerReach, next ? span * next.size : 0, world, out);
  });
  return { blocks: new Float32Array(out.blocks), heights: new Float32Array(out.heights) };
}

export function createCloudWall(daylight = { value: new THREE.Vector3(1, 1, 1) }) {
  const template = createBlockTemplate();
  const uniforms = { uBase: { value: 0 }, uDaylight: daylight, uTealFilter: tealFilter };
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: CLOUD_VERTEX,
    fragmentShader: CLOUD_FRAGMENT,
    uniforms,
    side: THREE.FrontSide,
  });
  const scene = new THREE.Scene();
  let mesh = null;

  return {
    scene,
    get count() { return mesh ? mesh.geometry.instanceCount : 0; },
    /* Rebuilt whenever the world's size or drawn height changes -- both come
       from the base window, so this follows setBase. */
    layout({ worldWidth, worldHeight, maxHeight, seaLevel }) {
      if (mesh) {
        scene.remove(mesh);
        mesh.geometry.dispose();
      }
      const { blocks, heights } = layoutBlocks({ worldWidth, worldHeight, maxHeight });
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute("aCorner", template.corner);
      geometry.setAttribute("aFaceId", template.faceId);
      geometry.setAttribute("aTop", template.top);
      geometry.setAttribute("aBlock", new THREE.InstancedBufferAttribute(blocks, 3));
      geometry.setAttribute("aHeight", new THREE.InstancedBufferAttribute(heights, 1));
      geometry.setIndex(template.index);
      geometry.instanceCount = heights.length;
      mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      uniforms.uBase.value = seaLevel;
    },
    render(renderer, camera) {
      if (mesh) renderer.render(scene, camera);
    },
    dispose() {
      mesh?.geometry.dispose();
      material.dispose();
    },
  };
}

/* Cloud over the ground the player has not explored (game/explored.py,
   user 2026-11-30), drawn while the map's explored-area setting is on: the
   same blocks and light as the wall at the map's edge, one per CHUNK-cell
   square of the map, each topping out over the highest ground in its own
   chunk so no peak shows through -- and no higher, or a lowland's cloud
   stands as a wall hiding the explored ground behind it. Laid out once for
   the whole map; exploring a chunk shrinks its block to nothing, so a walk
   never rebuilds the layer. */
const FOG_CLEAR = 0.04;    // a block's top over its chunk's highest ground, of the map's full height
const FOG_JUMBLE = 0.05;   // and up to this much higher again, block by block

/* The highest drawn ground in each chunk of a window, row by row. */
function chunkTops(win, chunk, columns, rows, perLevel) {
  const tops = new Float32Array(columns * rows);
  const step = win.step || 1;
  for (let y = 0; y < win.height; y += 1) {
    const cy = Math.floor((win.originY + y * step) / chunk);
    if (cy < 0 || cy >= rows) continue;
    for (let x = 0; x < win.width; x += 1) {
      const cx = Math.floor((win.originX + x * step) / chunk);
      if (cx < 0 || cx >= columns) continue;
      const height = win.level[y * win.width + x] * perLevel;
      if (height > tops[cy * columns + cx]) tops[cy * columns + cx] = height;
    }
  }
  return tops;
}

export function createFogOfWar(daylight = { value: new THREE.Vector3(1, 1, 1) }) {
  const template = createBlockTemplate();
  const uniforms = { uBase: { value: 0 }, uDaylight: daylight, uTealFilter: tealFilter };
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: CLOUD_VERTEX,
    fragmentShader: CLOUD_FRAGMENT,
    uniforms,
    side: THREE.FrontSide,
  });
  const scene = new THREE.Scene();
  let mesh = null;
  let grid = null;           // {chunk, columns, rows, blocks}
  let explored = new Set();  // "cx,cy"
  let enabled = false;

  // A chunk's block at its full size, or at none once explored.
  function sizeBlock(cx, cy) {
    if (!grid || cx < 0 || cy < 0 || cx >= grid.columns || cy >= grid.rows) return;
    grid.blocks[(cy * grid.columns + cx) * 3 + 2] = explored.has(`${cx},${cy}`) ? 0 : grid.chunk;
  }

  return {
    scene,
    get count() { return mesh && enabled ? mesh.geometry.instanceCount : 0; },
    /* Rebuilt when the world's size or drawn height changes (setWindow). */
    layout({ worldWidth, worldHeight, maxHeight, seaLevel, chunk, win, perLevel }) {
      if (mesh) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh = null;
      }
      if (!chunk || !worldWidth || !worldHeight) { grid = null; return; }
      const columns = Math.ceil(worldWidth / chunk);
      const rows = Math.ceil(worldHeight / chunk);
      const blocks = new Float32Array(columns * rows * 3);
      const heights = new Float32Array(columns * rows);
      grid = { chunk, columns, rows, blocks };
      const tops = win ? chunkTops(win, chunk, columns, rows, perLevel) : null;
      for (let cy = 0; cy < rows; cy += 1) {
        for (let cx = 0; cx < columns; cx += 1) {
          const at = cy * columns + cx;
          blocks.set([cx * chunk, cy * chunk, chunk], at * 3);
          const ground = Math.max(tops ? tops[at] : maxHeight, seaLevel);
          heights[at] = ground + maxHeight * (FOG_CLEAR + FOG_JUMBLE * hash(cx, cy, 9));
          sizeBlock(cx, cy);
        }
      }
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute("aCorner", template.corner);
      geometry.setAttribute("aFaceId", template.faceId);
      geometry.setAttribute("aTop", template.top);
      geometry.setAttribute("aBlock", new THREE.InstancedBufferAttribute(blocks, 3));
      geometry.setAttribute("aHeight", new THREE.InstancedBufferAttribute(heights, 1));
      geometry.setIndex(template.index);
      geometry.instanceCount = columns * rows;
      mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      uniforms.uBase.value = seaLevel;
    },
    /* Every explored chunk, as "cx,cy" keys: replaces what was known. */
    setExplored(keys) {
      explored = new Set(keys);
      if (!grid) return;
      for (let cy = 0; cy < grid.rows; cy += 1) {
        for (let cx = 0; cx < grid.columns; cx += 1) sizeBlock(cx, cy);
      }
      if (mesh) mesh.geometry.attributes.aBlock.needsUpdate = true;
    },
    /* Chunks just explored, as [cx, cy]. */
    reveal(chunks) {
      for (const [cx, cy] of chunks) {
        explored.add(`${cx},${cy}`);
        sizeBlock(cx, cy);
      }
      if (mesh) mesh.geometry.attributes.aBlock.needsUpdate = true;
    },
    setEnabled(on) { enabled = Boolean(on); },
    render(renderer, camera) {
      if (mesh && enabled) renderer.render(scene, camera);
    },
    dispose() {
      mesh?.geometry.dispose();
      material.dispose();
    },
  };
}
