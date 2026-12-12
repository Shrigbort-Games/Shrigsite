/* The world-map scene: terrain as one continuous surface.

   The whole map, loaded once (window-loader.js), plus coarser copies of it
   for zooming out (lod.js). Exactly one copy is drawn per frame, picked by
   how big a cell is on screen (setDetail). Under it the sea quad, over it
   the cloud wall, all in one depth buffer. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { TERRAIN_VERTEX, TERRAIN_FRAGMENT, SEA_VERTEX, SEA_FRAGMENT, tealFilter } from "./terrain.glsl.js";
import { createSurfaceChunks, refreshSurfaceBounds } from "./mesh.js";
import { createPlaneTexture, createFloatPlaneTexture, uploadPlane } from "./textures.js";
import { heightPerLevel } from "../core/vertical-scale.js";
import { createCloudWall, createFogOfWar } from "./clouds.js";
import { buildPyramid, pickDetail } from "./lod.js";
import { createSky } from "./sky.js";
import { GULLY_WAVE } from "./levelize.js";

/* How far past the map the sea reaches, in map spans, each way from the
   map's centre. The camera's target is always inside the map, its pitch
   never drops under MIN_PITCH (camera.js) and its zoom-out stops at
   MAX_FRAMED_SPANS (main.js), so this is what it takes for the quad to fill
   the frame at every pose the viewer allows. */
const SEA_SPANS = 8;

/* The sea's surface: a hair over height 0, so the map's flat water and the
   quad never fight the ground beneath them. */
const seaHeight = (win) => heightPerLevel(win) * 0.02;

function createLayer(paletteTexture, daylight, seaColor, oceanCode, flat) {
  const uniforms = {
    uDaylight: daylight,
    uFlat: flat,
    uTealFilter: tealFilter,
    uLevel: { value: createFloatPlaneTexture(1, 1) },
    uBiome: { value: createPlaneTexture(1, 1) },
    uPalette: { value: paletteTexture },
    uGridSize: { value: new THREE.Vector2(1, 1) },
    uWorldSize: { value: new THREE.Vector2(1, 1) },
    uOrigin: { value: new THREE.Vector2(0, 0) },
    uStep: { value: 1 },
    uHeightPerLevel: { value: 1 },
    uLevels: { value: 4 },
    uWaterBias: { value: 0 },
    uDeep: { value: 6 },
    uGullyStart: { value: 4 },
    // The gully depth plane, always the full window's: the coarse copies
    // draw the same gullies as the full map.
    uRough: { value: createFloatPlaneTexture(1, 1) },
    uRoughSize: { value: new THREE.Vector2(1, 1) },
    uRoughStep: { value: 1 },
    uSeaColor: { value: seaColor },
    uOceanCode: { value: oceanCode },
  };
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TERRAIN_VERTEX,
    fragmentShader: TERRAIN_FRAGMENT,
    uniforms,
    side: THREE.FrontSide,
  });
  const group = new THREE.Group();
  return { group, material, uniforms, chunks: [], cells: 0, loaded: false };
}

/* Swap in a decoded window: texture uploads and a chunk rebuild. The
   rebuild runs every time because which quads are open sea depends on the
   window's contents -- and a window is loaded once per map, so this is not
   a per-frame cost. */
function setWindow(layer, win, full) {
  const levelHeight = heightPerLevel(win);
  const seaZ = seaHeight(win);
  for (const chunk of layer.chunks) {
    layer.group.remove(chunk);
    chunk.geometry.dispose();
  }
  layer.chunks = createSurfaceChunks(win, layer.material);
  for (const chunk of layer.chunks) layer.group.add(chunk);
  layer.cells = win.width;
  uploadPlane(layer.uniforms.uLevel.value, win.level, win.width, win.height);
  uploadPlane(layer.uniforms.uBiome.value, win.biome, win.width, win.height);
  layer.uniforms.uGridSize.value.set(win.width, win.height);
  layer.uniforms.uWorldSize.value.set(win.worldWidth, win.worldHeight);
  layer.uniforms.uOrigin.value.set(win.originX, win.originY);
  layer.uniforms.uStep.value = win.step;
  layer.uniforms.uHeightPerLevel.value = levelHeight;
  layer.uniforms.uLevels.value = win.levels;
  layer.uniforms.uWaterBias.value = seaZ;
  layer.uniforms.uDeep.value = (win.deep ?? 6 / levelHeight) * levelHeight;
  layer.uniforms.uGullyStart.value = GULLY_WAVE;
  if (full.rough) {
    uploadPlane(layer.uniforms.uRough.value, full.rough, full.width, full.height);
    layer.uniforms.uRoughSize.value.set(full.width, full.height);
    layer.uniforms.uRoughStep.value = full.step;
  }
  for (const chunk of layer.chunks) refreshSurfaceBounds(chunk, win, levelHeight, seaZ);
  layer.loaded = true;
}

/* The sea past the map's edge: see SEA_VERTEX in terrain.glsl.js for why
   this is a plain quad and not a fade of any kind.

   It is drawn FIRST, under the base layer, and pushed back by a polygon
   offset. The map's own ocean cells sit at exactly its height, and a
   coplanar surface drawn without the offset would z-fight the border cells
   along the whole boundary; with it, the map's cells win wherever they
   exist, and the quad shows only where they run out. The slab wall the
   border cells drop to lies entirely beneath it, so it is hidden with no
   further work. */
function createSea(oceanColor, daylight, paletteTexture, oceanCode) {
  // A Vector3 rather than a Color: the palette texture the terrain reads is
  // raw bytes with no colour management, and this has to be the same bytes.
  const [r, g, b] = oceanColor;
  const uniforms = {
    uDaylight: daylight,
    uTealFilter: tealFilter,
    uSeaLevel: { value: 0 },
    uSeaColor: { value: new THREE.Vector3(r / 255, g / 255, b / 255) },
    uStep: { value: 1 },
    uPalette: { value: paletteTexture },
    uOceanCode: { value: oceanCode },
  };
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SEA_VERTEX,
    fragmentShader: SEA_FRAGMENT,
    uniforms,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  return { scene, mesh, material, uniforms, loaded: false };
}

function disposeLayer(layer) {
  for (const chunk of layer.chunks) chunk.geometry.dispose();
  layer.material.dispose();
  layer.uniforms.uLevel.value.dispose();
  layer.uniforms.uBiome.value.dispose();
  layer.uniforms.uRough.value.dispose();
}

function setSea(sea, win) {
  const span = Math.max(win.worldWidth, win.worldHeight) * SEA_SPANS * 2;
  sea.mesh.scale.set(span, span, 1);
  sea.mesh.position.set(win.worldWidth / 2, win.worldHeight / 2, 0);
  // The same lift the terrain gives its water (uWaterBias in setWindow), so
  // the quad and the map's ocean are one surface.
  sea.uniforms.uSeaLevel.value = seaHeight(win);
  sea.uniforms.uStep.value = win.step;
  sea.loaded = true;
}

/* `oceanCode` is the ocean's biome code, so the sea past the map's edge can
   draw the same surface marks as the map's own ocean; -1 for none. */
export function createTerrainScene(paletteTexture, oceanColor, oceanCode = -1) {
  // One uniform object shared by all three materials, so the hour is set
  // once and terrain, sea and clouds can never be lit for different times.
  const daylight = { value: new THREE.Vector3(1, 1, 1) };
  // Every layer drawn flat or not (setFlat), shared as the hour is.
  const flat = { value: new THREE.Vector2(0, 0) };
  // layers[0] is the full window, each one after it half as fine.
  const layers = [];
  // The window each layer draws, layers[i] from copies[i] (drawnWindow).
  let copies = [];
  let shown = 0;
  const sea = createSea(oceanColor, daylight, paletteTexture, oceanCode);
  // The ocean's colour as the sea quad has it, so the map's deep water is
  // the same bytes.
  const seaColor = sea.uniforms.uSeaColor.value;
  const clouds = createCloudWall(daylight);
  // Only an eye on the ground sees it (render below).
  const sky = createSky(daylight);
  // Cloud over unexplored ground, drawn while the setting is on.
  const fog = createFogOfWar(daylight);
  let fogChunk = 0;
  let lastWindow = null;
  function layoutFog() {
    if (!lastWindow) return;
    fog.layout({
      worldWidth: lastWindow.worldWidth, worldHeight: lastWindow.worldHeight,
      maxHeight: lastWindow.maxHeight,
      seaLevel: sea.uniforms.uSeaLevel.value, chunk: fogChunk,
      win: lastWindow.win, perLevel: heightPerLevel(lastWindow.win),
    });
  }
  const terrainScene = new THREE.Scene();

  function show(index) {
    shown = Math.min(index, layers.length - 1);
    layers.forEach((layer, i) => { layer.group.visible = i === shown; });
  }

  return {
    setWindow(win) {
      // Without the water table there is no telling coast from land, so
      // the map is drawn at full detail only.
      const pyramid = win.waterLut ? buildPyramid(win, win.waterLut, undefined, win.wayLut) : [win];
      while (layers.length < pyramid.length) {
        const layer = createLayer(paletteTexture, daylight, seaColor, oceanCode, flat);
        layers.push(layer);
        terrainScene.add(layer.group);
      }
      while (layers.length > pyramid.length) {
        const layer = layers.pop();
        terrainScene.remove(layer.group);
        disposeLayer(layer);
      }
      pyramid.forEach((copy, i) => setWindow(layers[i], copy, win));
      copies = pyramid;
      show(shown);
      setSea(sea, win);
      clouds.layout({
        worldWidth: win.worldWidth, worldHeight: win.worldHeight,
        maxHeight: heightPerLevel(win) * win.levels,
        seaLevel: sea.uniforms.uSeaLevel.value,
      });
      // Only when the world's size or height changes: a POI's pad being dug
      // calls setWindow too, and the fog's layout is the whole map.
      const maxHeight = heightPerLevel(win) * win.levels;
      const shape = `${win.worldWidth}x${win.worldHeight}x${maxHeight}`;
      if (shape !== lastWindow?.shape) {
        lastWindow = { worldWidth: win.worldWidth, worldHeight: win.worldHeight, maxHeight, shape, win };
        layoutFog();
      }
    },
    /* The explored-area cloud (clouds.js createFogOfWar): its chunk size,
       every explored chunk as "cx,cy", chunks newly explored, on or off. */
    setFogChunk(chunk) {
      if (chunk === fogChunk) return;
      fogChunk = chunk;
      layoutFog();
    },
    setExplored: (keys) => fog.setExplored(keys),
    reveal: (chunks) => fog.reveal(chunks),
    setFogEnabled: (on) => fog.setEnabled(on),
    /* Picks the copy to draw. `cellPixels` is how many drawn pixels one
       cell of the full window covers at the current zoom. */
    setDetail(cellPixels) {
      if (layers.length) show(pickDetail(cellPixels, layers.length));
    },
    /* Draw the ground flat at `height` (world units), or as it is for null:
       the world behind a local map (main.js drawWorldBehind), whose plan is
       flat, so a hill under it does not slide about as the map turns. */
    setFlat(height) {
      flat.value.set(height === null ? 0 : 1, height ?? 0);
    },
    /* The hour's light as [r, g, b] multipliers, 1 at noon. */
    setDaylight([r, g, b]) {
      daylight.value.set(r, g, b);
    },
    render(renderer, camera) {
      if (!layers[0]?.loaded) return;
      // The map from above looks down at the sea; only a perspective eye
      // (core/first-person.js) has a horizon to see the sky over.
      if (camera.isPerspectiveCamera) sky.render(renderer, camera);
      renderer.render(sea.scene, camera);
      renderer.render(terrainScene, camera);
      clouds.render(renderer, camera);
      fog.render(renderer, camera);
    },
    /* The copy of the window being drawn at this zoom: what the ground
       actually looks like, for anything that has to stand on it. */
    drawnWindow: () => copies[shown] ?? null,
    cloudBlocks: () => clouds.count,
    drawnChunks: () => layers[shown]?.chunks.length ?? 0,
    /* Which copy is drawn (0 = full detail) and its step, for tools. */
    detail: () => ({ copy: shown, copies: layers.length, step: layers[shown]?.uniforms.uStep.value }),
    dispose() {
      clouds.dispose();
      fog.dispose();
      sky.dispose();
      sea.mesh.geometry.dispose();
      sea.material.dispose();
      for (const layer of layers) disposeLayer(layer);
    },
  };
}
