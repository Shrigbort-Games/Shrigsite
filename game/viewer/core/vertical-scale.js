/* Vertical exaggeration for terrain.

   The generator gives a world only `iso_height` (16) discrete levels of
   relief against a 576-cell-wide window, and heightPerLevel scales with the
   window's step, so drawn at true scale the maximum possible relief is a
   fixed 2.8% of screen width at EVERY zoom level -- and measured on a real
   map, typical local relief is 3-5 levels, about 0.7%. That is why terrain
   reads as flat plates rather than landscape: it is geometrically flat, not
   badly shaded, and no amount of extra map resolution changes the ratio.

   Exaggerating the vertical axis is the standard fix (relief maps and flight
   simulators both do it) and it belongs here rather than in generation: it is
   a viewing choice, it applies to maps already on disk, and it can be changed
   without regenerating anything.

   One module owns the factor so the terrain geometry, the surface the player
   marker stands on, and anything else reading terrain height cannot disagree
   -- a marker computed at a different exaggeration than the ground would
   float above it or sink into it. */

// 1 is true scale (2.8% max relief). 4 puts maximum relief at roughly 11% of
// screen width, which reads as hills without looking like a cartoon.
export const DEFAULT_VERTICAL_SCALE = 4;

/* Total drawn relief is pinned to this many level-heights, whatever
   `iso_height` a map was generated with.

   levelize quantizes at LEVEL_DIVISOR = 1, so a window's level count IS its
   iso_height, and the old `isoHeight / levels` cancelled to exactly 1 -- with
   the result that raising iso_height for finer quantization silently
   multiplied the terrain's total height by the same factor. Going 16 -> 48
   tripled every cliff: coastlines became sheer walls dozens of blocks tall.
   The two are separate choices and this keeps them separate. iso_height now
   only decides how finely the relief is sliced; how tall the relief is
   remains DEFAULT_VERTICAL_SCALE's job alone. 16 is the value every map
   before this shipped with, so the drawn height is unchanged. */
export const REFERENCE_LEVELS = 16;

/* A map's own peak height: how tall its highest point is drawn, as a
   multiple of an ordinary world's. The map stores heights relative to its
   own top (a byte, 0-255), so this is the only place a world of towering
   spires can be taller than a world of downs. Maps made before worlds had
   one carry none and are drawn as before. */
export function peakScale(peakHeight) {
  return Number.isFinite(peakHeight) && peakHeight > 0 ? peakHeight : 1;
}

/* Height levels a map is sliced into: its own iso_height, raised with its
   peak height so a taller world is cut into more, finer levels rather than
   steps several blocks high. Capped at 255: elevation is a byte, and past
   that there is nothing finer to slice. */
export function levelsFor(isoHeight, peakHeight) {
  return Math.min(255, Math.round(isoHeight * Math.max(1, peakScale(peakHeight))));
}

let verticalScale = DEFAULT_VERTICAL_SCALE;

export function setVerticalScale(value) {
  verticalScale = Number.isFinite(value) && value > 0 ? value : DEFAULT_VERTICAL_SCALE;
}

export function getVerticalScale() {
  return verticalScale;
}

/* World-space height of one quantized terrain level, for a loaded window.
   The single definition; every caller uses this. */
export function heightPerLevel(win) {
  return (REFERENCE_LEVELS / win.levels) * verticalScale * peakScale(win.peakHeight);
}
