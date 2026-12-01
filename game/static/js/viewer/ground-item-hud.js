/* A mark for every dropped item on the overworld -- permanent, not just
   the ones near the player (store's `ground_items` -- bare {id, x, y}, no
   name or detail; see game/connector.py and game/state.py's
   ground_items_for_map). Deliberately the plainest thing this viewer
   draws: no name, no edge arrow, no distance-based styling. A dropped
   item is disturbed ground to notice in passing, not a place to navigate
   to -- the poi-hud machinery (poi-hud.js) exists to solve exactly the
   problem this must NOT look like it has.

   The one exception to "always on": the whole layer is hidden at a
   zoomed-out overview, where a mark for every drop the player has ever
   made would just be noise over the whole map. Zoom in past
   ZOOM_THRESHOLD_MULTIPLE and every one of them is there to find, on
   purpose -- this is meant to double as "where did I leave my things",
   not only "what's near me right now". */
import { MIN_PIXELS_PER_UNIT, worldDeltaToScreen } from "./core/camera.js";
import { surfaceHeight } from "./markers/markers.js";

// A multiple of the camera's OWN fully-zoomed-out floor
// (camera.minPixelsPerWorldUnit), not a flat pixels-per-unit number --
// that floor already scales with however big this particular world turns
// out to be, so the same multiple reads as "meaningfully zoomed in" on a
// small map and a sprawling one alike.
const ZOOM_THRESHOLD_MULTIPLE = 1.79;

export function createGroundItemHud(container) {
  const marks = new Map(); // id -> element

  function makeMark() {
    const el = document.createElement("div");
    el.className = "ground-item-mark";
    el.textContent = "*";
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
    update({ camera, size, items, state }) {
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
        const onScreen = px >= 0 && px <= size.width && py >= 0 && py <= size.height;
        mark.hidden = !onScreen;
        // Shrunk with the map when zoomed far out (--icon-scale, main.js).
        if (onScreen) mark.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%) scale(var(--icon-scale, 1))`;
      }
    },
  };
}
