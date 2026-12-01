/* A tiny "?" for every wayside the player has seen (store's `waysides` --
   bare {id, x, y, visited}; game/waysides.py's for_map), and once they have
   reached it -- found out what it is -- a small ring instead, both in
   the POI blue.
   Small finds between the places -- an overturned caravan, a cold campfire
   -- so drawn like ground-item-hud.js's marks: no name, no edge arrow,
   nothing off-screen. Shown out to a middling zoom, further than those: the
   "?" is what the player picks a route by, but zoomed further out than
   that they are small finds littering a map that is about places.

   Placed on the drawn surface (surfaceHeight), not at height 0: at 0 a mark
   on a hill slid across the ground as the camera turned or tilted, since
   its screen offset from the terrain grows with the height it ignores.
   Centred on the block it stands on (blockCenter), and the found ring sized
   to that block as drawn (--block-px, game.css), so zoomed in it is a mark
   on the block rather than a speck. */
import { MIN_PIXELS_PER_UNIT, worldDeltaToScreen } from "./core/camera.js";
import { blockCenter, surfaceHeight } from "./markers/markers.js";

// The marks are hidden once the view spans more than this fraction of the
// widest it can (fully zoomed out) -- on the 8192-wide world, about 640
// cells across, two and a half times the default C view.
const HIDE_PAST_SPAN = 0.0503;

export function createWaysideHud(container) {
  const marks = new Map(); // id -> element

  function makeMark() {
    const el = document.createElement("div");
    el.className = "wayside-mark";
    container.append(el);
    return el;
  }

  function sync(spots) {
    const seen = new Set();
    for (const spot of spots) {
      seen.add(spot.id);
      const mark = marks.get(spot.id) || makeMark();
      marks.set(spot.id, mark);
      // A found one is drawn by its class alone (a CSS ring).
      const text = spot.visited ? "" : "?";
      if (mark.textContent !== text) mark.textContent = text;
      mark.classList.toggle("wayside-visited", Boolean(spot.visited));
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
    /* Placed every frame, the same world-to-screen projection the other
       layers use, on the surface where the spot stands. */
    update({ camera, size, spots, state }) {
      if (!container) return;
      const list = spots || [];
      sync(list);
      // The view's span goes as 1 / pixelsPerWorldUnit, widest at the floor.
      const floor = camera.minPixelsPerWorldUnit || MIN_PIXELS_PER_UNIT;
      if (!list.length || camera.pixelsPerWorldUnit * HIDE_PAST_SPAN < floor) {
        container.hidden = true;
        return;
      }
      container.hidden = false;
      const halfW = size.width / 2;
      const halfH = size.height / 2;
      const blockPx = camera.pixelsPerWorldUnit * (state?.window?.step || 1);
      container.style.setProperty("--block-px", `${blockPx}px`);
      for (const spot of list) {
        const mark = marks.get(spot.id);
        const [cx, cy] = (state && blockCenter(state, spot.x + 0.5, spot.y + 0.5))
          || [spot.x + 0.5, spot.y + 0.5];
        const ground = (state && surfaceHeight(state, cx, cy)) ?? 0;
        const [sx, sy] = worldDeltaToScreen(camera, cx - camera.targetX, cy - camera.targetY, ground);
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
