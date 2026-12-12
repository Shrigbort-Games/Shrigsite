/* Fetches the world as ONE terrain window, at one resolution, once.

   The map is fetched whole at a fixed step chosen from its size alone --
   step 1 (every cell its own block) up to the server's window ceiling,
   coarser only for a map that will not fit -- and nothing is ever refetched
   as the camera moves or zooms. Zooming out draws coarser copies of this
   same window, built in the browser (lod.js), not fetched.

   Because the camera holds an absolute world position, the loaded window
   needs no rebasing of any kind -- this module only fetches, decodes and
   hands over. */
import { levelizeAsync } from "./levelize-client.js";
import { levelsFor, heightPerLevel } from "../core/vertical-scale.js";
import { levelCount } from "./levelize.js";

async function fetchWindow(centerX, centerY, step, cells) {
  const response = await fetch(
    `/api/world/window?cx=${Math.round(centerX)}&cy=${Math.round(centerY)}&step=${step}&cells=${cells}`);
  if (!response.ok) throw new Error(`window fetch failed: ${response.status}`);
  const meta = JSON.parse(response.headers.get("X-Window"));
  const buffer = await response.arrayBuffer();
  const count = meta.width * meta.height;
  // Each plane gets its own buffer so all three can be transferred to the
  // worker rather than copied.
  return {
    meta,
    elevation: new Uint8Array(buffer.slice(0, count)),
    biome: new Uint8Array(buffer.slice(count, count * 2)),
    // Which planned region owns each cell, 0 for none: the border pass
    // (borders.js) is the only thing that reads it.
    region: new Uint8Array(buffer.slice(count * 2, count * 3)),
  };
}

/* The step the whole map is drawn at: 1 while it fits the server's window
   ceiling, else the smallest that does. Exported so the size a world will
   be drawn at is one computation, not two. */
export function worldStep(worldWidth, worldHeight, maxCells) {
  return Math.max(1, Math.ceil(Math.max(worldWidth, worldHeight) / maxCells));
}

export function createWindowLoader({ state, onError }) {
  const { palette_names: paletteNames, iso_height: mapIsoHeight } = state.map;
  const peakHeight = state.map.peak_height ?? null;
  const isoHeight = levelsFor(mapIsoHeight, peakHeight);
  const maxCells = state.map.max_window_cells || state.map.window_cells;

  return {
    paletteNames,
    async load(assign) {
      const { worldWidth, worldHeight } = state;
      const step = worldStep(worldWidth, worldHeight, maxCells);
      // Even, so the server's own `cells // 2 * step` half-extent round trip
      // hands back exactly the cell count that covers the map.
      const cells = Math.ceil(Math.max(worldWidth, worldHeight) / step / 2) * 2;
      try {
        const { meta, elevation, biome, region } = await fetchWindow(worldWidth / 2, worldHeight / 2, step, cells);
        const decoded = await levelizeAsync({
          elevation, biome, region, width: meta.width, height: meta.height,
          waterLut: state.waterLut, seaLevelLut: state.seaLevelLut, reliefLut: state.reliefLut, isoHeight,
          originX: meta.origin_x, originY: meta.origin_y, step: meta.step,
          // The drawn height of one level, so the materials' shapes are
          // sized in world units like everything else on the map.
          levelHeight: heightPerLevel({ levels: levelCount(isoHeight), peakHeight }),
        });
        assign({
          level: decoded.level, smooth: decoded.smooth, biome: decoded.biome,
          // How deep the shader cuts gullies, per cell (levelize.js).
          rough: decoded.rough,
          // Kept on the window rather than consumed here: the border overlay
          // (terrain/border-lines.js) is the only thing that reads it, and
          // it is built after the terrain is standing.
          region,
          // Which biome codes are water: the coarse copies (lod.js) need it
          // to tell coast from land.
          waterLut: state.waterLut,
          // Which are roads, kept through the coarse copies (lod.js).
          wayLut: state.wayLut,
          levels: decoded.levels, isoHeight,
          // How deep the open sea floor lies, in levels: the mesh's rim
          // drops to it past the map's edge (terrain.glsl.js).
          deep: decoded.deep,
          width: meta.width, height: meta.height,
          originX: meta.origin_x, originY: meta.origin_y, step: meta.step,
          // The map's own extent, carried alongside the window's: the shader
          // closes the blocks off with a full skirt at the end of the world.
          worldWidth, worldHeight, peakHeight,
        });
      } catch (error) {
        onError?.(error);
      }
    },
  };
}
