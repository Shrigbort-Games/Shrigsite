/* A small ring with a "?" in it for every wayside the player has seen
   (store's `waysides` -- bare {id, x, y, visited}; game/waysides.py's
   for_map), and once they have reached it -- found out what it is -- the
   same ring empty, both in the interface green.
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
   on the block rather than a speck.

   Zoomed in until that ring would be at its largest (GROUND_FROM_BLOCK_PX),
   the marks over the map are hidden and the same ring is drawn on the
   ground instead (renderGround): lying on the terrain, bent to it, drawn
   after the ground and before the markers' scene, so a person standing on
   it or in front of it hides it, and a hill in front of it does too. */
import * as THREE from "../vendor/three/three.module.min.js";
import { MIN_PIXELS_PER_UNIT, worldDeltaToScreen } from "./core/camera.js";
import { blockCenter, surfaceHeight, windowHeight, POI_COLOR } from "./markers/markers.js";

// The places' green, for the CSS ring (--wayside) and the ground one alike.
const GREEN = `rgb(${POI_COLOR.join(", ")})`;

// The marks are hidden once the view spans more than this fraction of the
// widest it can (fully zoomed out) -- on the 8192-wide world, about 640
// cells across, two and a half times the default C view.
const HIDE_PAST_SPAN = 0.0503;

// A drawn block this many screen pixels across or more, and the ring lies
// on the ground. The CSS ring is two fifths of a block, at most 30px
// (game.css), so at 75 the ground ring, also two fifths, takes over at the
// same size.
const GROUND_FROM_BLOCK_PX = 75;
// The ground ring's width, in blocks (the CSS ring's share of one).
const GROUND_RING_BLOCKS = 0.4;
// Squares a side of the grid the ground ring is bent to the terrain with.
const GROUND_GRID = 8;
// The ring's picture, this many pixels a side.
const RING_PX = 96;

function blockPixels(camera, state) {
  return camera.pixelsPerWorldUnit * (state?.window?.step || 1);
}

function closeUp(camera, state) {
  return blockPixels(camera, state) >= GROUND_FROM_BLOCK_PX;
}

/* The ring as the CSS draws it (.wayside-mark, game.css): a dark disc with
   a black edge and a green ring an eighth of its width (3px of the CSS
   ring's 24), and a "?" as large as the CSS one, in it
   until reached. */
function ringTexture(visited) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = RING_PX;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Drawn smaller than its picture most of the time: no mipmaps, which
  // blurred it to a smudge.
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  const paint = () => {
    const css = getComputedStyle(document.documentElement);
    const green = GREEN;
    const well = css.getPropertyValue("--well-rgb").trim() || "0, 0, 0";
    const g = canvas.getContext("2d");
    const mid = RING_PX / 2;
    const edge = 3;
    const band = RING_PX * 0.125;
    g.clearRect(0, 0, RING_PX, RING_PX);
    g.beginPath();
    g.arc(mid, mid, mid, 0, Math.PI * 2);
    g.fillStyle = "#000";
    g.fill();
    g.beginPath();
    g.arc(mid, mid, mid - edge, 0, Math.PI * 2);
    g.fillStyle = green;
    g.fill();
    g.beginPath();
    g.arc(mid, mid, mid - edge - band, 0, Math.PI * 2);
    // Opaque, unlike the CSS ring's .85: on the ground the terrain's own
    // dithering showed through as noise.
    g.fillStyle = `rgb(${well})`;
    g.fill();
    if (!visited) {
      g.fillStyle = green;
      g.font = `${Math.round(RING_PX * 0.8)}px "Fixedsys Excelsior", monospace`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("?", mid, mid + 2);
    }
    texture.needsUpdate = true;
  };
  paint();
  // The bitmap font may still be loading the first time this is drawn.
  document.fonts?.ready.then(paint);
  return texture;
}

/* The rings lying on the ground, one mesh a spot, in a scene of their own. */
function createGroundRings() {
  const scene = new THREE.Scene();
  const meshes = new Map(); // id -> mesh
  const materials = [false, true].map((visited) => new THREE.MeshBasicMaterial({
    map: ringTexture(visited), transparent: true, depthWrite: false, side: THREE.DoubleSide,
    // Pulled toward the camera, so the ground it lies on never cuts it.
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  }));

  function sync(spots) {
    const seen = new Set();
    for (const spot of spots) {
      seen.add(spot.id);
      let mesh = meshes.get(spot.id);
      if (!mesh) {
        // A plane's own uvs and triangles; its positions are set each frame.
        mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, GROUND_GRID, GROUND_GRID), materials[0]);
        mesh.frustumCulled = false;
        meshes.set(spot.id, mesh);
        scene.add(mesh);
      }
      mesh.material = materials[spot.visited ? 1 : 0];
    }
    for (const [id, mesh] of meshes) {
      if (seen.has(id)) continue;
      scene.remove(mesh);
      mesh.geometry.dispose();
      meshes.delete(id);
    }
  }

  /* Each ring's grid laid over the drawn ground round its block's middle,
     turned so the "?" stands upright on screen (screen right and screen
     down, as worldDeltaToScreen has them, in world units). */
  function place(spots, view, state, win) {
    const size = GROUND_RING_BLOCKS * (state.window?.step || 1);
    const sinA = Math.sin(view.azimuth);
    const cosA = Math.cos(view.azimuth);
    const right = [sinA, -cosA];
    const down = [cosA, sinA];
    let any = false;
    for (const spot of spots) {
      const mesh = meshes.get(spot.id);
      const [cx, cy] = blockCenter(state, spot.x + 0.5, spot.y + 0.5) || [spot.x + 0.5, spot.y + 0.5];
      const position = mesh.geometry.attributes.position;
      let shown = true;
      for (let j = 0; j <= GROUND_GRID && shown; j += 1) {
        for (let i = 0; i <= GROUND_GRID; i += 1) {
          const s = (i / GROUND_GRID - 0.5) * size;
          const t = (j / GROUND_GRID - 0.5) * size;
          const x = cx + s * right[0] + t * down[0];
          const y = cy + s * right[1] + t * down[1];
          const z = windowHeight(win, x, y);
          if (z === null) { shown = false; break; }
          position.setXYZ(j * (GROUND_GRID + 1) + i, x, y, z);
        }
      }
      mesh.visible = shown;
      if (!shown) continue;
      any = true;
      position.needsUpdate = true;
    }
    return any;
  }

  return { scene, sync, place };
}

export function createWaysideHud(container) {
  const marks = new Map(); // id -> element
  const ground = createGroundRings();
  container?.style.setProperty("--wayside", GREEN);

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
    /* The rings on the ground, when zoomed in far enough (closeUp): after
       the terrain, before the markers' scene. `win` is the copy of the
       terrain being drawn (terrain.scene.js drawnWindow). */
    renderGround({ renderer, camera3d, view, spots, state, win }) {
      const list = spots || [];
      ground.sync(list);
      if (!list.length || !state?.window || !closeUp(view, state)) return;
      if (ground.place(list, view, state, win || state.window)) renderer.render(ground.scene, camera3d);
    },
    /* Placed every frame, the same world-to-screen projection the other
       layers use, on the surface where the spot stands. */
    update({ camera, size, spots, state }) {
      if (!container) return;
      const list = spots || [];
      sync(list);
      // The view's span goes as 1 / pixelsPerWorldUnit, widest at the floor.
      const floor = camera.minPixelsPerWorldUnit || MIN_PIXELS_PER_UNIT;
      // Zoomed in, the ring lies on the ground instead (renderGround).
      if (!list.length || camera.pixelsPerWorldUnit * HIDE_PAST_SPAN < floor || closeUp(camera, state)) {
        container.hidden = true;
        return;
      }
      container.hidden = false;
      const halfW = size.width / 2;
      const halfH = size.height / 2;
      const blockPx = blockPixels(camera, state);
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
