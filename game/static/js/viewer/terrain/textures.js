/* Data textures for the terrain shader: the level and biome planes, and the
   palette lookup.

   All NEAREST and clamped -- these are lookup tables indexed by exact cell
   or biome code, not images, so any filtering would blend a level with its
   neighbour or a biome code with the next code along. */
import * as THREE from "../../vendor/three/three.module.min.js";

export function createPlaneTexture(width, height) {
  const texture = new THREE.DataTexture(
    new Uint8Array(width * height), width, height, THREE.RedFormat, THREE.UnsignedByteType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/* The same for a plane of fractional heights (levelize.js): 32-bit float,
   read with texelFetch only, so it needs no filtering support. */
export function createFloatPlaneTexture(width, height) {
  const texture = new THREE.DataTexture(
    new Float32Array(width * height), width, height, THREE.RedFormat, THREE.FloatType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/* Replaces a plane texture's contents. Reallocates only when the window's
   cell count actually changed -- a pan keeps the same dimensions, so the
   common case is a straight upload into the existing GPU allocation. */
export function uploadPlane(texture, data, width, height) {
  if (texture.image.width !== width || texture.image.height !== height) {
    texture.dispose();
    texture.image = { data, width, height };
  } else {
    texture.image.data = data;
  }
  texture.needsUpdate = true;
  return texture;
}

/* Biome code -> how it is drawn, four rows deep:

     row 0: colour, with the water flag in alpha
     row 1: surface mark colour, with the pattern code in alpha
     row 2: pattern scale (cells), contrast, coverage, glow flag
     row 3: relief material or water kind (relief.js reliefLut)

   `surfaces` is the map's per-biome surface table (mapgen/world/surfaces.py
   surfaces_for); a biome missing from it is drawn plain. 256 wide because a
   biome code is a byte and the shader indexes it directly; unused codes
   stay black, which would show as an obviously wrong colour rather than as
   a silent neighbouring-biome substitution. */
/* Ground named as a made way: a road, a track, a ford. The same words as
   game/terrain.py ROAD_WORDS. */
const MADE_WAY = /\b(road|path|track|trail|ford)\b/;

export function createPaletteTexture(paletteNames, palette, waterNames, surfaces = {}, relief = null) {
  const water = new Set(waterNames);
  const data = new Uint8Array(256 * 4 * 4);
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  paletteNames.forEach((name, code) => {
    const rgb = palette[name] || [128, 128, 128];
    const offset = code * 4;
    data[offset] = rgb[0];
    data[offset + 1] = rgb[1];
    data[offset + 2] = rgb[2];
    data[offset + 3] = water.has(name) ? 255 : 0;
    if (relief) data[256 * 12 + offset] = relief[code];
    // A made way (mapgen/world/roads.py): drawn along its own cells, never
    // roughened like a biome's border.
    if (MADE_WAY.test(name)) data[256 * 12 + offset + 1] = 255;
    const surface = surfaces[name];
    if (!surface) return;
    const mark = 256 * 4 + offset;
    data[mark] = surface.accent[0];
    data[mark + 1] = surface.accent[1];
    data[mark + 2] = surface.accent[2];
    data[mark + 3] = surface.code;
    const numbers = 256 * 8 + offset;
    data[numbers] = byte(surface.scale);
    data[numbers + 1] = byte(surface.contrast * 255);
    data[numbers + 2] = byte(surface.coverage * 255);
    data[numbers + 3] = surface.glow ? 255 : 0;
  });
  const texture = new THREE.DataTexture(data, 256, 4, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/* 256-entry byte tables the level pass indexes by biome code, so it never
   compares strings per cell. */
export function biomeLuts(paletteNames, waterNames, seaLevelNames) {
  const water = new Set(waterNames);
  const seaLevel = new Set(seaLevelNames);
  const waterLut = new Uint8Array(256);
  const seaLevelLut = new Uint8Array(256);
  const wayLut = new Uint8Array(256);
  paletteNames.forEach((name, code) => {
    waterLut[code] = water.has(name) ? 1 : 0;
    seaLevelLut[code] = seaLevel.has(name) ? 1 : 0;
    wayLut[code] = MADE_WAY.test(name) ? 1 : 0;
  });
  return { waterLut, seaLevelLut, wayLut };
}
