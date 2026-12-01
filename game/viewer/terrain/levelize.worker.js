/* Runs levelize off the main thread. The window's planes arrive as
   transferred ArrayBuffers and the level grid goes back the same way, so a
   window swap costs no copying and no main-thread work beyond two texture
   uploads. */
import { levelize } from "./levelize.js";

self.onmessage = (event) => {
  const { token, elevation, biome, width, height, waterLut, seaLevelLut, isoHeight } = event.data;
  const { level, smooth, levels } = levelize({
    elevation: new Uint8Array(elevation),
    biome: new Uint8Array(biome),
    width,
    height,
    waterLut: new Uint8Array(waterLut),
    seaLevelLut: new Uint8Array(seaLevelLut),
    isoHeight,
  });
  // biome is handed back too: the caller needs it for the biome texture, and
  // transferring it in meant giving up its own copy.
  self.postMessage(
    { token, level: level.buffer, smooth: smooth.buffer, biome, levels },
    [level.buffer, smooth.buffer, biome]);
};
