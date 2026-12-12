/* Pointer and keyboard handling, as table dispatch rather than branch chains:
   a button or key maps to a named intent, so adding a binding is a map entry
   instead of another arm of an if. See docs/viewer-rewrite-plan.md section 3C. */
import {
  screenDeltaToWorld, zoomAt, zoomAbout, rotateAbout,
  tiltAbout, clampTarget, rotateAt,
} from "./camera.js";
import { requestDraw } from "./frame.js";

// Screen-relative, not world-fixed: W is "up the screen" whatever the
// azimuth, which is what keeps movement intuitive as the view rotates.
export const MOVE_KEYS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
  ArrowRight: [1, 0], KeyD: [1, 0],
};

/* Drag rates are fractions of the canvas, not fixed per pixel, so a drag feels
   the same on a small window and a big monitor: dragging across the full
   width turns the world one full circle, and down the full height sweeps
   about the pitch's 75 degrees of travel (a quarter turn, to reach the stops
   without slamming into them on a casual sideways drag). */
const ROTATE_RADIANS_PER_CANVAS_WIDTH = Math.PI * 2;
const TILT_RADIANS_PER_CANVAS_HEIGHT = Math.PI / 2;
const ZOOM_PER_WHEEL_UNIT = 0.001;

export const heldKeys = new Set();

/* The unit world-space direction the held movement keys point in, or null.
   Screen key deltas go through the same screen-to-world map as drag panning;
   the projection is not length-preserving, so the result needs its own
   normalization rather than reusing the screen-space one. */
export function movementDirection(camera) {
  let screenX = 0;
  let screenY = 0;
  for (const code of heldKeys) {
    const direction = MOVE_KEYS[code];
    if (direction) {
      screenX += direction[0];
      screenY += direction[1];
    }
  }
  if (!screenX && !screenY) return null;
  const [dx, dy] = screenDeltaToWorld(camera, screenX, screenY);
  const length = Math.hypot(dx, dy);
  return length ? [dx / length, dy / length] : null;
}

const DRAG_BUTTONS = { 0: "pan", 2: "rotate" };
// How far a press must move before it is a drag. A click -- to focus the
// map, or to pick something on it -- used to start a pan on the press
// alone, and that took the camera off a walking player: the walk went on
// out of view while the map stood still.
const DRAG_SLOP_PX = 4;

const DRAG_HANDLERS = {
  pan(context, event, dxPix, dyPix) {
    if (context.panBy?.(dxPix, dyPix)) return;
    const { camera } = context;
    const [dx, dy] = screenDeltaToWorld(camera, dxPix, dyPix);
    camera.targetX -= dx;
    camera.targetY -= dy;
    clampToBounds(context);
  },
  /* One drag carries both axes of the orbit: horizontal spins the azimuth,
     vertical tilts between the shallow floor and a straight-down bird's eye
     (drag up to rise over the world, down to rake back toward the horizon).
     Both pivot on the point the host offers -- the player, while the view is
     still centred on them -- and otherwise on the ground under the cursor,
     the same rule the wheel already zooms by. Once the user has panned away,
     screen center is an arbitrary spot they were not looking at, and spinning
     around it drags whatever they WERE looking at off the edge; the grabbed
     point staying put under the pointer is what makes an off-centre orbit
     feel like turning the world rather than being swung around it. */
  rotate(context, event, dxPix, dyPix, pointer) {
    const { camera } = context;
    // Signed so the world turns WITH the drag: grabbing the scene and
    // pulling right should carry the ground right under the pointer. The
    // projection is mirrored (camera.js applyTo), so a growing azimuth turns
    // the picture clockwise on screen.
    const spin = (dxPix / context.size.width) * ROTATE_RADIANS_PER_CANVAS_WIDTH;
    const tilt = -(dyPix / context.size.height) * TILT_RADIANS_PER_CANVAS_HEIGHT;
    if (context.orbit?.(spin, tilt)) return;
    const pivot = context.cameraPivot?.();
    if (pivot) {
      if (spin) rotateAbout(camera, spin, pivot[0], pivot[1], pivot[2]);
      if (tilt) tiltAbout(camera, tilt, pivot[0], pivot[1], pivot[2]);
      return;
    }
    // No player pivot: orbit the surface at screen center. A cursor pivot at a
    // shallow pitch lands on ground far off in the distance, which swings the
    // whole map around it.
    const [cx, cy, cz] = context.orbitPivot?.() ?? [camera.targetX, camera.targetY, 0];
    if (spin) rotateAbout(camera, spin, cx, cy, cz);
    if (tilt) tiltAbout(camera, tilt, cx, cy, cz);
  },
};

/* The world map is clamped to the map's own bounds so dragging cannot pan
   off into empty space forever. A room graph has no such bounds -- its
   layout coordinates are centred on zero and routinely negative -- so
   `bounds` returning null means "do not clamp" rather than "clamp to zero",
   which would drag every room view into the positive quadrant. */
function clampToBounds(context) {
  const bounds = context.bounds?.();
  if (bounds) clampTarget(context.camera, bounds.width, bounds.height);
}

/* Whether a key belongs to a text box rather than the map: the box focused
   now, or the one the key was pressed in. The second matters because the
   chat box blurs itself on Escape before the key reaches the window -- and
   that same Escape, read as the map's, stopped every walk under way. */
function isTypingTarget(event) {
  const typing = (el) => ["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName);
  return typing(document.activeElement) || typing(event?.target);
}

/* A zoom by `factor` (over 1 is in) around the player while the view is
   theirs, else around the ground under a canvas pixel: the wheel's rule, and
   a pinch's. */
function zoomBy(context, factor, xPix, yPix) {
  context.onManualCamera?.();
  if (context.zoomBy?.(factor)) { requestDraw(); return; }
  // Same pivot rule as rotation: while the view is still the player's, the
  // wheel zooms around them wherever the pointer happens to be, so a zoom
  // after C cannot walk the view off them one notch at a time.
  const pivot = context.cameraPivot?.();
  if (pivot) zoomAbout(context.camera, factor, pivot[0], pivot[1], pivot[2]);
  else zoomAt(context.camera, factor, xPix, yPix, context.size.width, context.size.height);
  clampToBounds(context);
  requestDraw();
}

/* A turn of the azimuth by `radians` (growing turns the picture
   counterclockwise on screen: camera.js worldDeltaToScreen), around the
   player while the view is theirs, else the ground under a canvas pixel: a
   two-finger twist. */
function spinBy(context, radians, xPix, yPix) {
  context.onManualRotate?.();
  context.onManualCamera?.();
  if (!context.orbit?.(radians, 0)) {
    const pivot = context.cameraPivot?.();
    if (pivot) rotateAbout(context.camera, radians, pivot[0], pivot[1], pivot[2]);
    else rotateAt(context.camera, radians, xPix, yPix, context.size.width, context.size.height);
  }
  requestDraw();
}

export function attachInput(canvas, context) {
  const drag = { mode: null, x: 0, y: 0, startX: 0, startY: 0, dragging: false };
  /* Touch: two fingers pinch to zoom and twist to turn, about the point
     between them. A second finger ends the one-finger pan, and lifting
     either finger ends the gesture: no jump as the other finger takes over. */
  const touches = new Map();
  let pinch = null;
  const span = () => {
    const [a, b] = [...touches.values()];
    const rect = canvas.getBoundingClientRect();
    return {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
      x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top,
    };
  };

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  canvas.addEventListener("pointerdown", (event) => {
    // Take focus explicitly. The preventDefault below stops the browser's
    // own focus-on-click, so on a page where something else is focused --
    // the game page's chat input -- a click on the map left the input as
    // the active element and every WASD press was ignored as typing.
    canvas.focus({ preventScroll: true });
    if (event.pointerType === "touch") {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 2) {
        drag.mode = null;
        pinch = span();
        canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
        return;
      }
      if (touches.size > 2) return;
    }
    const mode = DRAG_BUTTONS[event.button];
    if (!mode) return;
    drag.mode = mode;
    drag.x = drag.startX = event.clientX;
    drag.y = drag.startY = event.clientY;
    drag.dragging = false;
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (touches.has(event.pointerId)) touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && touches.size === 2) {
      const now = span();
      if (pinch.dist > 0 && now.dist > 0) zoomBy(context, now.dist / pinch.dist, now.x, now.y);
      let turn = now.angle - pinch.angle;
      if (turn > Math.PI) turn -= Math.PI * 2;
      if (turn < -Math.PI) turn += Math.PI * 2;
      // the fingers turn clockwise on screen as their angle grows (y down);
      // the picture follows them, so the azimuth turns the other way
      if (turn) spinBy(context, -turn, now.x, now.y);
      pinch = now;
      return;
    }
    if (!drag.mode) return;
    if (!drag.dragging) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_SLOP_PX) return;
      drag.dragging = true;
      // Only panning takes the view off the player; a rotate spins around
      // them, so it has no reason to break the tie -- it only stops the
      // camera riding behind a walk, so the player can look about.
      if (drag.mode === "pan") {
        context.state.followPlayer = false;
        context.state.cameraOnPlayer = false;
      }
      if (drag.mode === "rotate") context.onManualRotate?.();
      context.onManualCamera?.();
    }
    const dxPix = event.clientX - drag.x;
    const dyPix = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const rect = canvas.getBoundingClientRect();
    DRAG_HANDLERS[drag.mode](context, event, dxPix, dyPix,
      { x: event.clientX - rect.left, y: event.clientY - rect.top });
    requestDraw();
  });

  const endDrag = (event) => {
    drag.mode = null;
    touches.delete(event.pointerId);
    if (touches.size < 2) pinch = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomBy(context, Math.exp(-event.deltaY * ZOOM_PER_WHEEL_UNIT),
      event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });

  window.addEventListener("keydown", (event) => {
    if (isTypingTarget(event)) return;
    // Ctrl on its own steps the speed back down. Its own keydown already
    // carries ctrlKey, so it is caught before the chord guard below.
    if (event.key === "Control") {
      if (!event.repeat) {
        context.lowerMoveSpeed?.();
        requestDraw();
      }
      return;
    }
    // Ctrl/Cmd/Alt chords belong to the browser: Ctrl+C is a copy, not a
    // camera snap, and Ctrl+A selects text rather than stepping west.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Shift is a latch, not a pedal: one press steps the movement speed up
    // the ladder and wraps back to walking, so a long run does not mean
    // holding a key down. Auto-repeat would race up the ladder on its own.
    if (event.key === "Shift") {
      if (!event.repeat) {
        context.cycleMoveSpeed?.();
        requestDraw();
      }
      return;
    }
    const action = context.keyActions?.[event.code];
    if (action) {
      event.preventDefault();
      action(context);
      requestDraw();
      return;
    }
    // On the map, or walking a grid city's streets in the local view.
    if (!MOVE_KEYS[event.code]
        || !(context.state.cityWalk || (context.state.movementEnabled && context.state.freeMovement))) return;
    event.preventDefault();
    heldKeys.add(event.code);
    requestDraw();
  });

  window.addEventListener("keyup", (event) => {
    heldKeys.delete(event.code);
  });
  // The speed step survives losing focus: it is a setting the player chose,
  // not a key they were holding.
  window.addEventListener("blur", () => {
    heldKeys.clear();
  });
}
