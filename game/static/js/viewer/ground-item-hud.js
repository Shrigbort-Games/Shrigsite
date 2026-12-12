/* A mark for each dropped item on the overworld near the player (store's
   `ground_items` -- bare {id, x, y}, no name or detail; see
   game/connector.py and game/state.py's ground_items_for_map).
   Deliberately the plainest thing this viewer draws: no name, no edge
   arrow, no distance-based styling. A dropped item is disturbed ground to
   notice in passing, not a place to navigate to -- the poi-hud machinery
   (poi-hud.js) exists to solve exactly the problem this must NOT look like
   it has.

   Shown only within NEAR_CELLS of the player, only zoomed in past
   ZOOM_THRESHOLD_MULTIPLE, never in a city's streets (main.js), and not
   where a hill or a place's model stands in front of it (main.js's
   hiddenAt): the mark is DOM over the canvas and has no depth of its own. */
import { MIN_PIXELS_PER_UNIT, worldDeltaToScreen } from "./core/camera.js";
import { surfaceHeight } from "./markers/markers.js";
import { bobSvg } from "./poi-hud.js";

// A tied sack as pixel art, drawn like poi-hud.js's bob: O outline,
// Y leather, H the cord and a lighter fold. Two CSS pixels per pixel.
const BAG_PIXELS = [
  "...OOO...",
  "..OHHHO..",
  "...OHO...",
  "..OYHYO..",
  ".OHYYYYO.",
  "OYHYYYYYO",
  "OYYYYYYYO",
  "OYYYYYYYO",
  ".OYYYYYO.",
  "..OOOOO..",
];
const BAG_SVG = bobSvg(BAG_PIXELS);

// A multiple of the camera's OWN fully-zoomed-out floor
// (camera.minPixelsPerWorldUnit), not a flat pixels-per-unit number --
// that floor already scales with however big this particular world turns
// out to be, so the same multiple reads as "meaningfully zoomed in" on a
// small map and a sprawling one alike.
const ZOOM_THRESHOLD_MULTIPLE = 1.79;

// Marks show only within this many cells of the player (three times
// System.pickup_radius, 8): a bag is something seen close by, not from
// across the map.
const NEAR_CELLS = 24;

export function createGroundItemHud(container) {
  const marks = new Map(); // id -> element

  function makeMark() {
    const el = document.createElement("div");
    el.className = "ground-item-mark";
    el.innerHTML = BAG_SVG;
    container.append(el);
    return el;
  }

  function sync(items) {
    const seen = new Set();
    for (const item of items) {
      seen.add(item.id);
      if (!marks.has(item.id)) marks.set(item.id, makeMark());
    }
    for (const [id, el] of marks) {
      if (seen.has(id)) continue;
      el.remove();
      marks.delete(id);
    }
  }

  return {
    hide() {
      if (!container) return;
      container.hidden = true;
    },
    /* Placed every frame, the same world-to-screen projection poi-hud.js
       uses, at ground level (no terrain anchor lookup -- this is a small
       mark at somebody's feet, not a pillar). Synced regardless of zoom,
       so the marks are already in the DOM and ready to position the
       instant a zoom crosses the threshold, rather than one frame behind. */
    update({ camera, size, items, state, hiddenAt }) {
      if (!container) return;
      const list = items || [];
      sync(list);
      const floor = camera.minPixelsPerWorldUnit || MIN_PIXELS_PER_UNIT;
      const zoomedInEnough = camera.pixelsPerWorldUnit >= floor * ZOOM_THRESHOLD_MULTIPLE;
      if (!list.length || !zoomedInEnough) {
        container.hidden = true;
        return;
      }
      container.hidden = false;
      const halfW = size.width / 2;
      const halfH = size.height / 2;
      for (const item of list) {
        const mark = marks.get(item.id);
        // On the drawn surface: at height 0 a mark on a hill slid as the
        // camera turned (wayside-hud.js says why).
        const ground = (state && surfaceHeight(state, item.x + 0.5, item.y + 0.5)) ?? 0;
        const [sx, sy] = worldDeltaToScreen(
          camera, item.x + 0.5 - camera.targetX, item.y + 0.5 - camera.targetY, ground);
        const px = halfW + sx;
        const py = halfH + sy;
        const near = !state?.player
          || Math.hypot(item.x + 0.5 - state.player.x, item.y + 0.5 - state.player.y) <= NEAR_CELLS;
        const onScreen = near && px >= 0 && px <= size.width && py >= 0 && py <= size.height;
        mark.hidden = !onScreen || Boolean(hiddenAt?.(px, py, item.x + 0.5, item.y + 0.5, ground));
        // Shrunk with the map when zoomed far out (--icon-scale, main.js).
        if (onScreen) mark.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%) scale(var(--icon-scale, 1))`;
      }
    },
  };
}
