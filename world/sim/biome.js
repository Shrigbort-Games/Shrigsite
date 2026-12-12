// Biomes from (temperature, moisture), ported from AOS2's Whittaker table
// (engine/src/biome.rs `climate_family`) and default palette (palettes.rs).

export function climateFamily(t, m) {
  if (t < 0.24) return "tundra";
  if (t < 0.46) return m < 0.34 ? "tundra" : "deep_forest";
  if (t < 0.72) {
    if (m < 0.22) return t < 0.56 ? "grass" : "desert";
    if (m < 0.44) return "grass";
    if (m < 0.66) return "forest";
    if (m < 0.86) return "deep_forest";
    return "swamp";
  }
  if (m < 0.24) return "desert";
  if (m < 0.44) return "grass";
  if (m < 0.62) return "forest";
  if (m < 0.88) return "jungle";
  return "swamp";
}

const rgb = (r, g, b) => [r / 255, g / 255, b / 255];
export const PALETTE = {
  sand: rgb(226, 214, 160), grass: rgb(140, 176, 96), forest: rgb(58, 168, 72),
  deep_forest: rgb(28, 112, 52), rock: rgb(108, 104, 98), mountain: rgb(122, 120, 118),
  desert: rgb(214, 164, 84), swamp: rgb(84, 132, 88), jungle: rgb(24, 132, 62),
  tundra: rgb(164, 184, 178), snow: rgb(238, 240, 244),
};
