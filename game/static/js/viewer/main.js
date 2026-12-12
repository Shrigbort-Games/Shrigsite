/* Entry point: fetches the map metadata, wires the core modules together and
   drives one scene. It composes; it owns no rendering logic of its own. */
import { createGfx, watchContext, BACKGROUND, pixelScaleFor } from "./core/gfx.js";
import { createState } from "./core/state.js";
import {
  createCamera, applyTo, clampTarget, groundRadius, worldDeltaToScreen, screenDeltaToWorld, screenToWorld,
  centerOn, snapToPixels,
  REST_PITCH, MIN_PITCH, MAX_PITCH, MIN_PIXELS_PER_UNIT, MAX_PIXELS_PER_UNIT,
} from "./core/camera.js";
import { attachInput, movementDirection, heldKeys } from "./core/input.js";
import { createMarkers, groundName, regionName, surfaceHeight, windowHeight, POI_WORLD_SPAN } from "./markers/markers.js";
import { MODEL_UNIT_PER_CELL } from "./city-look.js";
import { providePlaces } from "../chat/names.js";
import { requestDraw, setFrameCallback } from "./core/frame.js";
import { createTerrainScene } from "./terrain/terrain.scene.js";
import { createWindowLoader } from "./terrain/window-loader.js";
import { createBorderLines } from "./terrain/border-lines.js";
import { regionBoundarySegments } from "./terrain/borders.js";
import { digPads, restorePads } from "./terrain/pads.js";
import { createPaletteTexture, biomeLuts } from "./terrain/textures.js";
import { reliefLut } from "./terrain/relief.js";
import { setForceSync } from "./terrain/levelize-client.js";
import { setVerticalScale, getVerticalScale, heightPerLevel } from "./core/vertical-scale.js";
import { tealFilter, TEAL_STRENGTH } from "./terrain/terrain.glsl.js";
import { createLocalScene, EXIT_PICK } from "./local/local.scene.js";
import { daylightTint } from "./local/daylight.js";
import { createWorldClock } from "./core/world-clock.js";
import { createWeatherLayer } from "./weather-layer.js";
import { createExploredMap } from "./explored.js";
import { createVolumetricFog } from "./volumetric-fog.js";
import { createPoiSession } from "./local/poi-session.js";
import { createRoomLabels } from "./local/room-labels.js";
import { createUi } from "./ui.js";
import { createPoiHud } from "./poi-hud.js";
import { createGroundItemHud } from "./ground-item-hud.js";
import { createWaysideHud } from "./wayside-hud.js";
import { createTrailHud } from "./trail-hud.js";
import { createGoalHud } from "./goal-hud.js";
import { createFirstPerson, EYE_HEIGHT, FIRST_PERSON_ZOOM } from "./core/first-person.js";
import { api } from "./core/api.js";
import { store } from "../store.js";
import { playClickSound } from "./core/click-sound.js";
import * as THREE from "../vendor/three/three.module.min.js";

const canvas = document.getElementById("terrain-canvas");
const statusEl = document.getElementById("viewer-status");

const state = createState();
// The dots the player leaves behind on the world map (trail-hud.js).
const trailHud = createTrailHud();
// What is falling where the player stands (game/weather.py), drawn into the map.
const weatherLayer = createWeatherLayer();
// Volumetric fog, on trial behind its map setting (volumetric-fog.js).
const volumetricFog = createVolumetricFog();
const WEATHER_FPS = 30;
// What of the map the current character has explored (game/explored.py),
// and whether the map shows only that: everything else under cloud, its
// places hidden. Off on the dev map; the real game's view when on.
const explored = createExploredMap();
let exploredOnly = false;
// Where a walk will stop (goal-hud.js).
const goalHud = createGoalHud(document.getElementById("goal-hud"));

/* The walk in progress, said on the map beside the button that ends it. */
const travelBar = (() => {
  const bar = document.getElementById("travel-bar");
  const label = document.getElementById("travel-label");
  document.getElementById("travel-stop")?.addEventListener("click", (event) => {
    event.currentTarget.blur();
    if (state.travel) stopTravel();
  });
  return {
    show(travel) {
      if (!bar) return;
      bar.hidden = !travel;
      if (travel && label) label.textContent = `Walking ${travel.label}`;
    },
  };
})();
// One camera per view, so switching tabs restores where each was left rather
// than resetting or, worse, carrying world-scale zoom into a room graph.
const worldCamera = createCamera();
const localCamera = createCamera();
let camera = worldCamera;
let view = "world";
// The world map seen through the player's eyes (core/first-person.js), on
// the 1P key. It only takes over the world view; a place's map is drawn as
// ever, and the world camera is never changed by it beyond its heading.
const firstPerson = createFirstPerson();
let eyeZ = null;
let eyeTime = 0;
function inFirstPerson() {
  return firstPerson.on && view === "world";
}
/* The world camera's zoom as the map's zoom-driven parts should read it:
   place model sizes and terrain detail, held close in while the eye is down. */
function worldZoom() {
  return inFirstPerson() ? FIRST_PERSON_ZOOM : worldCamera.pixelsPerWorldUnit;
}
const markerView = { get pixelsPerWorldUnit() { return worldZoom(); } };
// The zoom floor is derived from the canvas width, so it has to be redone
// whenever the canvas changes size and not only when a world loads.
const gfx = createGfx(canvas, () => { updateZoomFloor(); requestDraw(); });
// A place's floor plan. A plan that lands after its place was asked for is
// drawn then; until it does, the last place's drawing stays up.
const rooms = createLocalScene({
  onPlanLoaded: () => {
    if (!state.inPoi || !rooms.view) return;
    state.localCenter = rooms.render(rooms.view);
    // The room box first: framing measures how much of the map it covers.
    if (view === "local") { ui.setRoom(rooms.view, rooms.floorLabel()); followLocalRoom(false); }
    requestDraw();
  },
});
// The world's hour, carried forward between the server's revisions so the
// local map's light drifts rather than stepping once a second.
const worldClock = createWorldClock();
let scene = null;
let borderLines = null;
let loader = null;
let markers = null;
let session = null;
let ui = null;
/* The teal filter's switch in the settings menu: washes the world map toward
   teal (grade() in terrain.glsl.js) or leaves its own colours. Off unless
   switched on; the setting is this browser's, like the CRT switch. */
const TEAL_KEY = "aos2.teal";
function attachTealToggle() {
  const button = document.getElementById("teal-toggle");
  let on = false;
  try { on = localStorage.getItem(TEAL_KEY) === "1"; } catch { /* default: off */ }
  const apply = () => {
    tealFilter.value = on ? TEAL_STRENGTH : 0;
    if (button) {
      button.textContent = on ? "On" : "Off";
      button.setAttribute("aria-pressed", String(on));
    }
    requestDraw();
  };
  apply();
  button?.addEventListener("click", () => {
    on = !on;
    try { localStorage.setItem(TEAL_KEY, on ? "1" : "0"); } catch { /* not saved */ }
    apply();
  });
}
attachTealToggle();

/* With the teal filter on, the world map is lit as at TEAL_HOUR whatever the
   clock says. The terminal palette picks its step by brightness, so by day
   most ground climbed into the pale top steps and washed out; the evening
   light holds it in the darker, saturated middle ones. The clock readout
   still gives the hour. */
const TEAL_HOUR = 20.75;
function worldTint(hour) {
  return daylightTint(tealFilter.value ? TEAL_HOUR : hour);
}

let resolveReady;
const ready = new Promise((resolve) => { resolveReady = resolve; });

function setStatus(text) {
  if (!statusEl) return;
  statusEl.textContent = text || "";
  statusEl.hidden = !text;
  statusEl.style.color = "";
}

/* Camera overrides from the query string, so a headless screenshot can reach
   any view without driving input. See docs/viewer-rewrite-plan.md section 9. */
function applyUrlOverrides() {
  const params = new URLSearchParams(window.location.search);
  const number = (name) => (params.has(name) ? Number(params.get(name)) : null);
  setForceSync(params.get("sync") === "1");
  if (params.has("vscale")) setVerticalScale(Number(params.get("vscale")));
  setCamera({
    x: number("x"), y: number("y"),
    azimuth: number("az"), pitch: number("pitch"), pixelsPerWorldUnit: number("zoom"),
  });
}

function setCamera({ x, y, azimuth, pitch, pixelsPerWorldUnit } = {}) {
  // An explicit position aims the camera somewhere of the caller's own, the
  // same way a pan does -- so the load sequence must not later re-centre it
  // on the player.
  if (Number.isFinite(x) || Number.isFinite(y)) state.cameraOnPlayer = false;
  if (Number.isFinite(x)) camera.targetX = x;
  if (Number.isFinite(y)) camera.targetY = y;
  if (Number.isFinite(azimuth)) camera.azimuth = (azimuth * Math.PI) / 180;
  // Degrees in, clamped to the same floor and bird's-eye ceiling a drag gets,
  // so ?pitch= and the screenshot tool cannot reach a pose the UI cannot.
  if (Number.isFinite(pitch)) {
    camera.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, (pitch * Math.PI) / 180));
  }
  if (Number.isFinite(pixelsPerWorldUnit)) camera.pixelsPerWorldUnit = pixelsPerWorldUnit;
  clampTarget(camera, state.worldWidth, state.worldHeight);
  requestDraw();
}

/* How much ground the resting view spans across the viewport, in world units
   (one unit is one voxel). This used to be a flat 2000, which was tuned for a
   map several thousand units on a side; on a 512-wide world it framed the
   whole map with void to spare, so both the opening view and every C landed
   fully zoomed out. 256 keeps individual voxels legible and the player
   prominent while still showing plenty of surrounding terrain.

   The default only: the toolbar's C-zoom slider sets it, between a view a
   few dozen voxels across and one that frames a whole small map, and the
   choice is kept in this browser so it survives a reload. */
const RESTING_SPAN_DEFAULT = 256;
const RESTING_SPAN_MIN = 12;
const RESTING_SPAN_MAX = 4096;
const RESTING_SPAN_STEP = 4;
const RESTING_SPAN_KEY = "viewer.restingSpan";
// How wide the view is, at most, when the map snaps onto the player (C, or
// a walk starting): close enough to see them walk.
const SNAP_SPAN = 32;

function loadRestingSpan() {
  try {
    const saved = Number(localStorage.getItem(RESTING_SPAN_KEY));
    if (Number.isFinite(saved) && saved >= RESTING_SPAN_MIN && saved <= RESTING_SPAN_MAX) return saved;
  } catch { /* storage unavailable: the default is fine */ }
  return RESTING_SPAN_DEFAULT;
}

let restingSpanUnits = loadRestingSpan();

function saveRestingSpan(units) {
  restingSpanUnits = Math.max(RESTING_SPAN_MIN, Math.min(RESTING_SPAN_MAX, units));
  try {
    localStorage.setItem(RESTING_SPAN_KEY, String(restingSpanUnits));
  } catch { /* nothing to do: the choice just will not outlive the page */ }
}

function setRestingSpan(units) {
  saveRestingSpan(units);
  // Show it, not just store it: the slider previews exactly the view C gives.
  if (view === "world") snapToPlayer();
}

/* The other direction: the wheel moves the slider. The slider is labelled as
   the zoom, so it has to read as the zoom the map is at -- a thumb sitting
   somewhere the view has not been since the last drag is just wrong -- and
   that makes the span C returns to the one you were last looking at, which
   leaves C meaning recentre and level rather than also yanking the zoom back
   to a value set minutes ago. Called every world frame; the write is guarded
   so a still camera costs a division and a compare. */
function trackRestingSpan() {
  const span = (gfx.size.width || 1) / worldCamera.pixelsPerWorldUnit;
  const held = Math.max(RESTING_SPAN_MIN, Math.min(RESTING_SPAN_MAX, span));
  // A thousandth of the span is well under one step of the slider's travel,
  // so this skips the frames where nothing moved without ever skipping a
  // frame where the thumb would land somewhere new.
  if (Math.abs(held - restingSpanUnits) < restingSpanUnits / 1000) return;
  saveRestingSpan(held);
  ui.showRestSpan(restingSpanUnits);
}

/* Where the world map was looking -- position, turn, tilt, zoom, and
   whether it was still on the player -- kept in the save on the server
   (/api/viewer/camera), so a restart opens on the same view and a save
   slot carries it. Remembered with the map size: a view of another world
   is no view of this one. */
const WORLD_CAMERA_URL = "/api/viewer/camera";
const WORLD_CAMERA_SAVE_MS = 500;
let savedWorldCamera = null;
let worldCameraTimer = null;
// What the server held at boot, applied once the world is loaded.
let bootWorldCamera = null;

function worldCameraRecord() {
  return JSON.stringify({
    w: state.worldWidth, h: state.worldHeight,
    x: worldCamera.targetX, y: worldCamera.targetY,
    azimuth: worldCamera.azimuth, pitch: worldCamera.pitch,
    zoom: worldCamera.pixelsPerWorldUnit,
    onPlayer: state.cameraOnPlayer, follow: state.followPlayer,
  });
}

function writeWorldCamera({ leaving = false } = {}) {
  worldCameraTimer = null;
  const record = worldCameraRecord();
  if (record === savedWorldCamera) return;
  savedWorldCamera = record;
  // A page going away cannot wait for a fetch; a beacon outlives it.
  if (leaving && navigator.sendBeacon) {
    navigator.sendBeacon(WORLD_CAMERA_URL, new Blob([record], { type: "application/json" }));
    return;
  }
  fetch(WORLD_CAMERA_URL, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: record,
  }).catch(() => { savedWorldCamera = null; /* tried again on the next move */ });
}

// Called every world frame; the write waits until the camera has been
// still for a moment rather than landing on every frame of a drag.
function trackWorldCamera() {
  if (worldCameraTimer !== null || worldCameraRecord() === savedWorldCamera) return;
  worldCameraTimer = setTimeout(writeWorldCamera, WORLD_CAMERA_SAVE_MS);
}
window.addEventListener("pagehide", () => {
  if (worldCameraTimer !== null) { clearTimeout(worldCameraTimer); writeWorldCamera({ leaving: true }); }
});

/* The remembered view, applied over the resting one. Still on the player,
   only the pose comes back and the centring stays theirs. */
function restoreWorldCamera() {
  const saved = bootWorldCamera;
  if (!saved || saved.w !== state.worldWidth || saved.h !== state.worldHeight) return;
  const finite = (value) => Number.isFinite(value);
  if (finite(saved.azimuth)) worldCamera.azimuth = saved.azimuth;
  if (finite(saved.pitch)) worldCamera.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, saved.pitch));
  if (finite(saved.zoom)) {
    worldCamera.pixelsPerWorldUnit = Math.max(MIN_PIXELS_PER_UNIT, Math.min(MAX_PIXELS_PER_UNIT, saved.zoom));
  }
  state.followPlayer = saved.follow === true;
  if (saved.onPlayer === false && finite(saved.x) && finite(saved.y)) {
    state.cameraOnPlayer = false;
    state.followPlayer = false;
    worldCamera.targetX = saved.x;
    worldCamera.targetY = saved.y;
    clampTarget(worldCamera, state.worldWidth, state.worldHeight);
  } else {
    centerOnPlayer();
  }
}

/* Where the camera should aim to hold the player at screen center: their
   world position plus the height they are drawn at, so the orb itself lands
   in the middle rather than the ground square beneath it. Falls back to 0
   before the markers exist or while the player is off the loaded windows.

   The height is eased rather than read straight off the marker. The terrain
   is drawn at quantized levels, so walking across rough ground steps the
   marker up or down by whole levels -- and a camera centred on the exact
   drawn height stepped with it, several pixels in one frame every time the
   player crossed a column edge. The ground scrolled smoothly while the whole
   view hopped: it read as a snap, not a follow. Position is left alone: the
   walk already integrates it from elapsed time, so it is smooth on its own,
   and lagging it would pull the player off centre by speed times time
   constant -- tens of units at the top speed step. */
const FOLLOW_HEIGHT_SECONDS = 0.2; // time constant of the ease
const FOLLOW_HEIGHT_SETTLED = 0.01; // in world units: close enough to land
let followedHeight = null;
let lastFollowTime = 0;

/* Snap: the eased height lands on the marker's at once. This is what C, the
   opening view and the C-zoom slider want -- a known pose, now. */
function centerOnPlayer() {
  lastFollowTime = 0;
  followedHeight = markers?.playerHeight() ?? 0;
  centerOn(worldCamera, state.player.x, state.player.y, followedHeight);
}

function easeHeight(current, target, elapsed) {
  if (current === null || Math.abs(target - current) <= FOLLOW_HEIGHT_SETTLED) return target;
  return current + (target - current) * (1 - Math.exp(-elapsed / FOLLOW_HEIGHT_SECONDS));
}

/* One frame of following the player: re-centre on them at the eased height,
   and keep asking for frames until it has landed -- so a walk that stops
   mid-step still settles onto the player rather than freezing a few pixels
   off centre. */
function stepFollow(timestamp) {
  if (view !== "world" || !state.followPlayer || cityMode() || state.playerShown) {
    lastFollowTime = 0;
    return;
  }
  const target = markers?.playerHeight() ?? 0;
  const elapsed = lastFollowTime
    ? Math.min(MAX_FRAME_SECONDS, (timestamp - lastFollowTime) / 1000) : 0;
  lastFollowTime = timestamp;
  followedHeight = easeHeight(followedHeight, target, elapsed);
  const turning = chaseHeading(elapsed);
  centerOn(worldCamera, state.player.x, state.player.y, followedHeight);
  if (followedHeight !== target || turning) requestDraw();
}

/* On a walk the camera rides behind the player, so they walk up the
   screen: it swings round as the walk turns, eased over CHASE_SECONDS.
   Set going by a snap (C, a walk starting); a rotate by hand lets the
   player look about until the next snap. */
const CHASE_SECONDS = 0.5;
let chasing = false;

/* The azimuth that puts the way the player faces straight up the screen:
   screen-up is world (-cos A, -sin A) (camera.js screenDeltaToWorld). */
function behindPlayer() {
  const facing = state.player.facing;
  return Number.isFinite(facing) ? facing + Math.PI : null;
}

/* One frame of swinging round behind a walking player; whether it is
   still turning. */
function chaseHeading(elapsed) {
  const want = behindPlayer();
  if (!chasing || want === null || !(state.travel || finishing)) return false;
  const turn = Math.PI * 2;
  const off = ((want - worldCamera.azimuth) % turn + turn * 1.5) % turn - Math.PI;
  if (Math.abs(off) < 1e-4) {
    worldCamera.azimuth = want % turn;
    return false;
  }
  worldCamera.azimuth += off * (1 - Math.exp(-elapsed / CHASE_SECONDS));
  return true;
}

/* Re-run the centring once the marker's drawn height is actually known,
   unless the view has been aimed somewhere of its own in the meantime. */
function recentreOnPlayer() {
  if (view !== "world" || !state.cameraOnPlayer || cityMode() || state.playerShown) return;
  markers.update();
  centerOnPlayer();
}

/* The resting pose: the raised angle the viewer opens at, level azimuth,
   and a view RESTING_SPAN_UNITS across -- or the whole map, on a world
   smaller than that, since framing void buys nothing. Free rotation and tilt
   make it easy to end up somewhere unreadable, so C is the way back to a
   known good camera rather than only a recentre -- one function, so the pose
   the viewer starts at and the pose C returns to cannot drift apart. */
function restWorldCamera() {
  worldCamera.azimuth = Math.PI / 4;
  worldCamera.pitch = REST_PITCH;
  const span = Math.min(
    restingSpanUnits, Math.max(state.worldWidth, state.worldHeight) || restingSpanUnits);
  worldCamera.pixelsPerWorldUnit = gfx.size.width / span;
}

/* What C does on the world map: back to the resting pose, centred on the
   player, following them until the next drag. One function because the key
   and the C-zoom slider both want exactly this. `closest`, a span in world
   units, zooms in to it if the view is wider: C, or a walk starting. */
function snapToPlayer(closest = null) {
  if (closest !== null && closest < restingSpanUnits) saveRestingSpan(closest);
  state.followPlayer = true;
  state.cameraOnPlayer = true;
  chasing = true;
  // Pose first, then centre: the height correction is measured in
  // pixels, so it depends on the zoom and pitch it is applied at.
  restWorldCamera();
  // Walking, straight to behind them rather than swinging there from the
  // resting angle.
  if ((state.travel || finishing) && behindPlayer() !== null) worldCamera.azimuth = behindPlayer();
  centerOnPlayer();
  requestDraw();
}

/* How much wider than the map the camera may frame when zoomed all the way
   out. The sea quad past the map's edge (terrain.scene.js) is sized against
   this, and zooming out to where the world is a postage stamp in a void was
   never worth having anyway. 1.55 frames the whole map, turned 45 degrees,
   with a little sea either side across the canvas's width; it was 2.6,
   which mostly showed cloud. The thresholds below and in ground-item-hud.js
   and wayside-hud.js are fractions of this widest view, and were scaled by
   2.6 / 1.55 with it so they still fall at the same zoom. */
const MAX_FRAMED_SPANS = 1.55;

/* Raises the world camera's zoom floor to match. Reads the canvas directly
   rather than gfx.size because gfx calls its resize hook from inside its own
   constructor, before `gfx` is bound. */
/* The map's icons -- POI tags, wayside marks, dropped items -- are a fixed
   pixel size, so zooming out shrinks the map under them until one name
   covers a country. Their growth against the map is capped: once the view
   spans this fraction of the widest it can (the floor above), they shrink
   with the map and keep the ground size they had there. Edge arrows, which
   point off the map rather than sit on it, are left alone. */
const ICON_SCALE_FROM = 0.168;

/* The name card of a POI the player stands near is the biggest of them, so
   it shrinks with the map sooner: from about 900 cells across. At the
   icons' fraction it stayed big enough to cover a country; from 384 cells,
   it was too small to read zoomed out. */
const LABEL_SCALE_FROM = 0.0713;

/* Sets --icon-scale and --label-scale on the stage for every HUD layer's
   transforms to read. The view's span goes as 1 / pixelsPerWorldUnit,
   widest at the floor. */
const worldStage = document.getElementById("world-stage");
function setStageScale(name, from) {
  const floor = worldCamera.minPixelsPerWorldUnit || MIN_PIXELS_PER_UNIT;
  const scale = Math.min(1, worldCamera.pixelsPerWorldUnit * from / floor).toFixed(4);
  if (worldStage && worldStage.style.getPropertyValue(name) !== scale) {
    worldStage.style.setProperty(name, scale);
  }
}
function updateIconScale() {
  setStageScale("--icon-scale", ICON_SCALE_FROM);
  setStageScale("--label-scale", LABEL_SCALE_FROM);
}

function updateZoomFloor() {
  // In a city the floor is the city's (holdCityZoom): a resize or a world
  // load must not put the world map's back, or the view zooms out of the city.
  if (state.cityZoomHeld) {
    worldCamera.minPixelsPerWorldUnit = CITY_ZOOM.min;
    worldCamera.pixelsPerWorldUnit = Math.max(worldCamera.pixelsPerWorldUnit, CITY_ZOOM.min);
    return;
  }
  const span = Math.max(state.worldWidth, state.worldHeight);
  if (!span) return;
  const floor = (canvas.getBoundingClientRect().width || 1) / (span * MAX_FRAMED_SPANS);
  worldCamera.minPixelsPerWorldUnit = floor;
  worldCamera.pixelsPerWorldUnit = Math.max(worldCamera.pixelsPerWorldUnit, floor);
}

// Movement is integrated from elapsed time rather than stepped on a timer.
// A fixed jump every N milliseconds aliases against vsync and the marker
// visibly pops along instead of gliding, however fast the renderer is.
// One world unit is one voxel, so the walk is a literal 6 voxels per second.
// Shift steps up this ladder of multipliers on the walk rather than holding
// a single sprint speed down: the steps are coarse (10x, 30x, 100x) because
// anything finer is indistinguishable while steering, and the top step
// crosses a map quickly.
const MOVE_UNITS_PER_SEC = 6;
export const MOVE_SPEED_STEPS = [1, 10, 30, 100];
const MAX_FRAME_SECONDS = 0.1; // ignore gaps from a tab switch or a long GC
let lastFrameTime = 0;

// Whether the last frame was a moving one, so coming to a stop can be told
// from having been still all along and reported exactly once.
let wasMoving = false;

// A walk glides: each stop is told to the server this long before the
// figure gets there (at the pace it is going), so the next stop is usually
// back before it is needed and the figure walks on through without a halt.
// The server's account is the stop itself, a fraction of a second ahead.
const TELL_AHEAD_SECONDS = 0.6;
// The stretch being walked: the stop it goes to, where it began, how far
// along it the walking pace has got, and whether the stop is told yet.
let leg = null;
// The stop of the walk last reached, while the viewer waits at it for the
// server's next one.
let reachedStop = null;
// A stop already told when the server ended the walk there (arrived, a
// message): the figure still walks the last of the way to it.
let finishing = null;

/* Ends a walk from this side: the player pressed Stop, Enter or Esc, or a
   movement key took over. Told to the server with the resting position in
   one report, so it never keeps a walk the player has already left. */
function stopTravel() {
  state.travel = null;
  reachedStop = null;
  leg = null;
  finishing = null;
  // Hidden here, not on the server's reply: a report that fails is dropped
  // (store.reportPosition), and the band would stay up for a walk already over.
  travelBar.show(null);
  store.reportPosition(state.player.x, state.player.y, { force: true, stop: true });
}

/* The stop to walk to this frame, or null: no walk, or standing at the
   stop just reached until the server names the next. */
function travelStop() {
  // A walk that ended by going in: its last few steps are not walked on
  // the way back out.
  if (state.inPoi) finishing = null;
  const stop = state.travel?.stop ?? finishing;
  if (!stop) return null;
  if (reachedStop && stop.n === reachedStop.n && stop.x === reachedStop.x
      && stop.y === reachedStop.y) return null;
  return stop;
}

/* Walks `distance` further toward the stop, telling the server of it
   TELL_AHEAD_SECONDS out. Reaching it, stands on it exactly and returns the
   distance left over, for the next stop if the server has named it;
   otherwise waits there. 0 while short of it. */
function walkToStop(stop, distance) {
  if (!leg || leg.n !== stop.n || leg.x !== stop.x || leg.y !== stop.y) {
    leg = { n: stop.n, x: stop.x, y: stop.y, fromX: state.player.x, fromY: state.player.y,
            walked: 0, told: false };
  }
  const dx = stop.x - leg.fromX;
  const dy = stop.y - leg.fromY;
  const length = Math.hypot(dx, dy);
  // The way the figure faces (markers.js), kept after the walk stops.
  if (length > 0) state.player.facing = Math.atan2(dy, dx);
  leg.walked += distance;
  const left = length - leg.walked;
  if (!leg.told && left <= MOVE_UNITS_PER_SEC * moveSpeedMultiplier() * TELL_AHEAD_SECONDS) {
    leg.told = true;
    reportStop({ n: stop.n, x: stop.x, y: stop.y });
  }
  if (left <= 0) {
    leg = null;
    finishing = null;
    state.player.x = stop.x;
    state.player.y = stop.y;
    trailHud.record(stop.x, stop.y);
    // A copy: the mirror is patched in place (store.js), so the stop object
    // itself turns into the next stop, and holding it would read every
    // later stop as already reached -- the walk froze after its first.
    reachedStop = { n: stop.n, x: stop.x, y: stop.y };
    return -left;
  }
  const x = leg.fromX + (dx / length) * leg.walked;
  const y = leg.fromY + (dy / length) * leg.walked;
  state.player.x = x;
  state.player.y = y;
  trailHud.record(x, y);
  store.reportPosition(x, y);
  return 0;
}

/* Tells the server a stop was reached, and again every BEAT_RETRY_MS for as
   long as the walk still names that same stop: a report that failed or never
   answered used to leave the figure standing at it for good, the walk still
   on. The server counts a stop once (travel.reached), so a repeat only sends
   back where the walk has got to. */
const BEAT_RETRY_MS = 2500;

function reportStop(stop) {
  store.reportPosition(stop.x, stop.y, { beat: stop.n });
  setTimeout(() => {
    if (state.travel?.stop?.n === stop.n && state.travel.stop.x === stop.x
        && state.travel.stop.y === stop.y) reportStop(stop);
  }, BEAT_RETRY_MS);
}

/* Whether a step from (x0, y0) to (x1, y1) goes into a place: inside the
   square of the server's `solid_radius` round its middle (game/area.py's
   POI_SOLID_RADIUS), as a walk the server plans goes round it
   (game/travel.py). A figure already inside one -- a save from before places
   were solid -- may step anywhere that does not take it deeper. */
function blockedByPlace(x0, y0, x1, y1) {
  const radius = store.getState()?.location?.solid_radius;
  if (!radius) return false;
  for (const poi of allPois) {
    // A large place is solid over the very cells its model stands on, so
    // the player can walk up to a gate in a notch of its outline.
    const into = poi.shape ? markers?.footprintDepth(poi.uid, x1, y1) : null;
    if (into !== null && into !== undefined) {
      if (blockedByFootprint(poi.uid, x0, y0, x1, y1)) return true;
      continue;
    }
    // Until its model is loaded, solid over the model's rectangle (its `shape`,
    // game/area.py); any other over the square round its middle. Measured
    // as a share of the half-size, so both read the same way: under 1 is in.
    const [cx, cy] = poi.shape ? poi.shape.centre : [poi.world_x + 0.5, poi.world_y + 0.5];
    const [hx, hy] = poi.shape ? poi.shape.half : [radius, radius];
    const depth = (x, y) => Math.max(Math.abs(x - cx) / hx, Math.abs(y - cy) / hy);
    const after = depth(x1, y1);
    if (after >= 1) continue;
    const before = depth(x0, y0);
    if (before >= 1 || after < before) return true;
  }
  return false;
}

// Half the player's width on the map, in cells. Tested at the figure's
// middle alone, the figure walked half into a city's buildings before it
// stopped (user, 2026-12-02); the city's own walker is as wide (city.scene.js
// BODY).
const BODY_HALF = 0.35;

/* Whether a step from (x0, y0) to (x1, y1) takes the player's body onto a
   large place's cells (its model loaded). From open ground, no part of the
   body may touch them. A figure whose middle is already on them (a walk the
   server planned ends on a gate's cell) may only step outward: within its
   cell, or to a cell nearer the edge -- never along the wall or deeper. */
function blockedByFootprint(uid, x0, y0, x1, y1) {
  const depth = (x, y) => markers.footprintDepth(uid, x, y);
  const before = depth(x0, y0);
  const after = depth(x1, y1);
  if (before > 0) {
    if (after === 0) return false;
    const sameCell = Math.floor(x0) === Math.floor(x1) && Math.floor(y0) === Math.floor(y1);
    return !sameCell && after >= before;
  }
  // Middle off it: how many of the body's corners stand on it may not grow
  // (none, for a figure that was clear of it).
  const touching = (x, y) => [[-1, -1], [1, -1], [-1, 1], [1, 1]]
    .filter(([sx, sy]) => depth(x + sx * BODY_HALF, y + sy * BODY_HALF) > 0).length;
  return after > 0 || touching(x1, y1) > touching(x0, y0);
}

/* The multiplier the player's speed step stands for. Reads through the
   ladder rather than trusting the stored index, so a stale or out-of-range
   step still walks instead of standing still. */
function moveSpeedMultiplier() {
  return MOVE_SPEED_STEPS[state.speedStep] ?? MOVE_SPEED_STEPS[0];
}

/* One Shift press: up the ladder, wrapping back to walking past the top. */
function cycleMoveSpeed() {
  state.speedStep = (state.speedStep + 1) % MOVE_SPEED_STEPS.length;
}

/* One Ctrl press: down the ladder, stopping at walking rather than wrapping
   up to the top speed. */
function lowerMoveSpeed() {
  state.speedStep = Math.max(0, state.speedStep - 1);
}

/* In a fight on the open map the player cannot walk off: the keys do
   nothing but say so, and a walk set off before it began stops. Getting
   away is a flee, typed -- a roll that costs their turn (docs/plans/plan-
   waysides.md). Inside a place a fight never moved them anyway. */
const FIGHT_HOLD_TEXT = "In a fight - type /flee to get away";
const FIGHT_HOLD_MS = 2500;
let fightHoldTimer = null;

function heldByFight() {
  if (view !== "world" || store.getState()?.combat?.active !== true) return false;
  if (!heldKeys.size && !state.travel && !finishing) return false;
  if (state.travel) stopTravel();
  finishing = null;
  leg = null;
  setStatus(FIGHT_HOLD_TEXT);
  // Shown while they keep trying, gone a moment after they stop.
  clearTimeout(fightHoldTimer);
  fightHoldTimer = setTimeout(() => setStatus(null), FIGHT_HOLD_MS);
  return true;
}

function stepMovement(timestamp) {
  if (heldByFight()) {
    lastFrameTime = 0;
    if (wasMoving) {
      // Stopped by the fight mid-walk: where they came to rest, as below.
      wasMoving = false;
      store.reportPosition(state.player.x, state.player.y, { force: true });
    }
    return;
  }
  const byHand = heldKeys.size > 0;
  const stop = byHand ? null : travelStop();
  if ((!byHand && !stop) || !state.movementEnabled) {
    lastFrameTime = 0;
    if (wasMoving) {
      // The walk ended between two throttle steps. Send where they actually
      // came to rest, or the server tracks a position up to a step behind the
      // marker on screen for as long as the player stands there.
      wasMoving = false;
      store.reportPosition(state.player.x, state.player.y, { force: true });
    }
    return;
  }
  wasMoving = true;
  const elapsed = lastFrameTime
    ? Math.min(MAX_FRAME_SECONDS, (timestamp - lastFrameTime) / 1000) : 0;
  lastFrameTime = timestamp;
  if (elapsed <= 0) return;
  const distance = MOVE_UNITS_PER_SEC * moveSpeedMultiplier() * elapsed;
  if (stop) {
    // Past a stop whose next is already known, the rest of this frame's
    // distance goes on toward it: no frame stands still between stops.
    const over = walkToStop(stop, distance);
    const next = over > 0 ? travelStop() : null;
    if (next) walkToStop(next, over);
    return;
  }
  // By hand (the free-movement switch): screen-relative keys. A key pressed
  // while a walk stands takes over for good -- the player asked to steer,
  // not to nudge the walk.
  if (state.travel) stopTravel();
  // Looking out level, so a diagonal is not skewed by the map's tilt.
  const direction = movementDirection(inFirstPerson() ? { ...camera, pitch: Math.PI / 2 } : camera);
  if (!direction) return;
  // Places are solid: each piece of a step that would go into one is taken
  // an axis at a time, so the figure slides along the wall rather than
  // stopping dead against it. In pieces of a cell at most, or a fast frame
  // (60 cells at the top speed) would hop clean over a place.
  let [nextX, nextY] = [state.player.x, state.player.y];
  const pieces = Math.max(1, Math.ceil(distance));
  for (let piece = 0; piece < pieces; piece += 1) {
    const toX = Math.max(0, Math.min(state.worldWidth - 1, nextX + (direction[0] * distance) / pieces));
    const toY = Math.max(0, Math.min(state.worldHeight - 1, nextY + (direction[1] * distance) / pieces));
    if (!blockedByPlace(nextX, nextY, toX, toY)) [nextX, nextY] = [toX, toY];
    else if (!blockedByPlace(nextX, nextY, toX, nextY)) nextX = toX;
    else if (!blockedByPlace(nextX, nextY, nextX, toY)) nextY = toY;
  }
  state.player.x = nextX;
  state.player.y = nextY;
  // The way the figure faces (markers.js), kept after the walk stops.
  state.player.facing = Math.atan2(direction[1], direction[0]);
  trailHud.record(state.player.x, state.player.y);
  // The server needs to know roughly where the player is so rules can react
  // to it (danger by region, POI proximity, encounter tables). Throttled
  // inside the store; this call is cheap enough to make every frame.
  store.reportPosition(state.player.x, state.player.y);
}

/* City mode (docs/plans/plan-city-on-world-map.md): on a grid city's
   streets the world view draws the city in detail where it stands -- the
   world's terrain, light, hour and weather round it -- in place of the
   separate local view. The city scene (local/city.scene.js) does the walking,
   doors, pin and people as before; it is stood on the map here
   (placeCity), its low-fidelity model on the map hidden, the player's own
   figure hidden (the pin stands for them), the camera on the walker and the
   zoom held to the city (CITY_ZOOM). */
// `close`: where arriving and C put the view, closer than a wheel used to
// reach; `max` lets the wheel go twice that (user, 2026-12-02).
// `min`: about the whole city in view and no further out (user, 2026-12-02:
// "there should just be a lower ceiling"; at 1.25 the city was a speck).
const CITY_ZOOM = { start: 12, close: 80, min: 3, max: 160 };
// The city scene's own units in a cell (local/city.scene.js CELL): its
// figures size themselves by pixels per one of those.
const CELL_WORLD = 30;
// How far past a walked city's edge, in cells, a drag can take the camera's
// aim. None: the box round a city's columns already reaches past its walls
// at the corners, and 10 more cells left only a sliver of the city in view.
const CITY_DRAG_MARGIN = 0;
let cityOrigin = null;

/* The rectangle a drag is held inside while a city is walked -- the city
   and CITY_DRAG_MARGIN round it -- or null when no city is placed. */
function cityBounds() {
  const extent = rooms.cityScene?.extent;
  if (!cityMode() || !cityOrigin || !extent) return null;
  // The box holds the ground point the view is on, not the camera's aim,
  // which sits off it by the ground's height (centerOn): held by the aim,
  // a city on raised ground clamped the view sideways on a zoom (user,
  // 2026-12-02: "randomly starts to move the camera to the left or right").
  const shift = { ...worldCamera, targetX: 0, targetY: 0 };
  centerOn(shift, 0, 0, walkerAim()?.[2] ?? 0);
  return {
    x: cityOrigin.x + extent.x - CITY_DRAG_MARGIN + shift.targetX,
    y: cityOrigin.y + extent.y - CITY_DRAG_MARGIN + shift.targetY,
    width: extent.width + 2 * CITY_DRAG_MARGIN, height: extent.height + 2 * CITY_DRAG_MARGIN,
  };
}

/* The walker's spot on the map, {x, y, z} with z on the paving, or null. */
function walkerOnMap() {
  const spot = rooms.cityWalk?.spot;
  if (!spot || !cityOrigin) return null;
  const x = cityOrigin.x + spot[0], y = cityOrigin.y + spot[1];
  // `tall`: drawn the height of the people on the city's streets, not the
  // world map's figure, which stands taller than the houses there.
  return { x, y, z: (windowHeight(state.window, x, y) ?? 0) + 0.8 * MODEL_UNIT_PER_CELL,
           tall: rooms.cityWalk?.personHeight?.() ?? null };
}

/* The point the camera aims at for the walker: their spot on the map, at
   the ground's height there. Null when no city is placed. */
function walkerAim() {
  const spot = rooms.cityWalk?.spot;
  if (!spot || !cityOrigin) return null;
  const x = cityOrigin.x + spot[0], y = cityOrigin.y + spot[1];
  return [x, y, windowHeight(state.window, x, y) ?? 0];
}

/* Where the player's own dead lie on the map, [{x, y, z}], for the skull
   hung over each (poi-hud.js): on a city's streets where the city drew them,
   else the world map's people (game/people_map.py `mine`). */
function bodyMarks(inCity) {
  if (inCity) return rooms.cityScene?.bodyMarks?.() ?? [];
  const map = store.getState()?.people_map;
  if (map?.kind !== "world") return [];
  return (map.people || []).filter((person) => person.mine && person.x != null)
    .map(({ x, y }) => ({ x, y, z: windowHeight(state.window, x, y) ?? 0 }));
}

/* Puts the world camera on the walker, allowing for the ground's height
   there as the camera does for the player (centerOn). The view is the
   player's again: a zoom or a turn pivots on the walker (cameraPivot)
   until a pan takes it off them. */
let cityCentred = false;
function centreOnWalker() {
  const aim = walkerAim();
  if (!aim) return;
  centerOn(worldCamera, ...aim);
  state.cameraOnPlayer = true;
  cityCentred = true;
}

/* The city's resting view: close (CITY_ZOOM.close), at the resting pitch,
   looking straight along the street the walker stands on so the buildings
   either side never stand between the camera and them (user, 2026-12-02:
   on the diagonal "I can't see my guy at all"). Of the street's two ways,
   `intoCity` looks toward the city's middle (arriving at a gate), otherwise
   the way nearest the current turn (C). */
function restCityCamera(intoCity) {
  const aim = walkerAim();
  if (!aim) return;
  const was = worldCamera.azimuth;
  restWorldCamera();
  worldCamera.pixelsPerWorldUnit = CITY_ZOOM.close;
  const axis = rooms.cityWalk?.streetAxis?.();
  if (axis) {
    const ways = axis === "x" ? [0, Math.PI] : [Math.PI / 2, -Math.PI / 2];
    const extent = rooms.cityScene?.extent;
    const score = (a) => {
      if (intoCity && extent) {
        const dx = cityOrigin.x + extent.x + extent.width / 2 - aim[0];
        const dy = cityOrigin.y + extent.y + extent.height / 2 - aim[1];
        // Up the screen is -(cos a, sin a) on the ground (camera.js
        // worldDeltaToScreen measures y downward).
        return -(Math.cos(a) * dx + Math.sin(a) * dy);
      }
      return Math.cos(a - was);
    };
    worldCamera.azimuth = score(ways[0]) >= score(ways[1]) ? ways[0] : ways[1];
  }
  centreOnWalker();
}

/* The world camera's zoom held to the city while in it (CITY_ZOOM), as
   bounds the zoom itself keeps (camera.js zoomAbout), so scrolling past one
   stops there instead of sliding the view; the map's own floor back after. */
function holdCityZoom(on) {
  if (on === Boolean(state.cityZoomHeld)) return;
  state.cityZoomHeld = on;
  if (on) {
    worldCamera.minPixelsPerWorldUnit = CITY_ZOOM.min;
    worldCamera.maxPixelsPerWorldUnit = CITY_ZOOM.max;
    worldCamera.pixelsPerWorldUnit = Math.min(CITY_ZOOM.max, Math.max(CITY_ZOOM.min, worldCamera.pixelsPerWorldUnit));
  } else {
    worldCamera.maxPixelsPerWorldUnit = undefined;
    updateZoomFloor();
  }
}

/* Walking up to a city's gate goes in, no Enter needed (user, 2026-12-02):
   a city is drawn on the world map, so stepping onto its streets is just
   more walking. Only on walking up to it: a place come within reach of
   while standing still -- the map opening beside one, coming out of its
   gate, a refusal -- is held (`cityHeld`) until the player is away from it
   again; Enter still goes in there. Not judged mid-walk: a walk passing a
   gate does not turn in, and a "go into" walk goes in on its own at its
   end (service._reach_stop). */
let cityHeld = null;
let lastStood = null;
function walkIntoCity(near) {
  // Inside (or the frame the mirror says so): coming back out at a gate is
  // not a step toward it.
  if (store.getState()?.local) { lastStood = null; return; }
  const at = `${state.player.x},${state.player.y}`;
  const moved = lastStood !== null && at !== lastStood;
  lastStood = at;
  if (state.travel) return;
  const uid = near?.uid ?? null;
  if (uid === cityHeld) return;
  cityHeld = uid;
  if (!moved || !near?.shape?.gates?.length || session?.entering) return;
  session.enter(uid);
}

/* Where the player last stood on a city's streets, on the map: inside one
   of its buildings (its floor plan) the world view shows them there, at the
   door they went in by, and C centres on it -- their map position is the
   gate they came into the city by, where nothing is drawn (user,
   2026-12-02: "I'm inside but C does nothing"). Forgotten out of the place. */
let cityLeftAt = null;
store.subscribe((mirror) => mirror?.local?.poi_uid ?? null, (uid) => {
  if (uid == null) cityLeftAt = null;
});

function cityMode() {
  return state.inPoi && view === "world" && Boolean(rooms.cityScene);
}

/* Stands the city the player is in on the map: its corner, and the ground
   under it read off the loaded terrain. Redraws it when that changes. */
function placeCity() {
  const uid = rooms.cityUid;
  const poi = uid ? allPois.find((p) => p.uid === uid) : null;
  if (!poi || !state.window) { cityOrigin = null; return; }
  cityOrigin = { x: poi.world_x, y: poi.world_y };
  const win = state.window;
  const changed = rooms.cityScene.setPlacement({
    originX: poi.world_x, originY: poi.world_y, key: `${padsVersion}`,
    groundAt: (x, y) => windowHeight(win, x, y),
  });
  if (changed && rooms.view) state.localCenter = rooms.render(rooms.view);
}

function renderWorld(timestamp) {
  const tint = worldTint(worldClock.hour());
  scene.setDaylight(tint);
  markers?.setDaylight(tint);
  const inCity = cityMode();
  holdCityZoom(inCity);
  markers?.setHiddenPoi(inCity ? rooms.cityUid : null);
  // In the city the player's own figure stands at their spot on its
  // streets (the plumb bob over it zoomed out, as anywhere); the city's own
  // pin is not drawn.
  state.playerShown = inCity ? walkerOnMap() : (state.inPoi ? cityLeftAt : null);
  if (inCity && state.playerShown) cityLeftAt = state.playerShown;
  state.bodyMarks = bodyMarks(inCity);
  // The building lit for the player, named over it (poi-hud.js).
  state.cityBuilding = inCity ? rooms.cityScene?.litBuilding?.() ?? null : null;
  rooms.cityScene?.setPinShown(!inCity);
  if (inCity) {
    placeCity();
    // On arriving, the camera goes to the walker once the city stands.
    if (!cityCentred) restCityCamera(true);
    rooms.setDaylight(tint);
    rooms.setZoom(camera.pixelsPerWorldUnit / CELL_WORLD);
    // Cut through the buildings only while one hides the player.
    rooms.cityScene?.setView(camera.azimuth, camera.pitch ?? REST_PITCH);
    stepCityWalk(timestamp);
    // The door, or the gate, stood at, as the local view offered it.
    const walk = rooms.cityWalk;
    const door = walk?.doorNear();
    ui.setPrompt(door ? `Press Enter to go into ${door.name}`
      : walk?.gateNear() ? "Press Enter to leave the city" : null);
  }
  // No frame request of its own for a running clock: a full-map frame costs
  // tens of ms, and asking for one every frame kept the GPU pinned. The
  // light moves on each clock revision instead (worldClock.onChange below
  // draws once per revision, about once a second), which is too slow a
  // drift to read as a step.
  stepMovement(timestamp);
  // After the move, so the camera aims at where the player now is; the
  // height it eases toward is the marker's from the previous frame, which
  // is one frame behind and invisible at any frame rate.
  stepFollow(timestamp);
  exploreAround();
  poseDrawingCamera();
  const eye = inFirstPerson();
  const drawCamera = eye ? firstPerson.camera : gfx.camera;
  // Zoomed out, a coarser copy of the map: one cell of the full window is
  // this many drawn pixels across (terrain/lod.js).
  scene.setDetail(worldZoom() * (state.window?.step || 1) * gfx.pixelScale);
  // Every model stands on the copy just picked, not the full window: a
  // coarse copy's blocks rise to their highest cell and came up through a
  // city's streets.
  markers?.setGroundWindow(scene.drawnWindow());
  // Markers last, so a POI is always drawn over the ground it stands on.
  scene.render(gfx.renderer, drawCamera);
  // Over the terrain and under the markers: a border is an annotation on
  // the map, but a POI you can walk into outranks it. Its width is in CSS
  // pixels across the whole picture, which is drawSize, not the canvas.
  // The map's annotations (borders, the trail, the weather drawn over the
  // map) are placed for the map's camera and are left out of the eye's view.
  if (!eye) borderLines.render(gfx.renderer, gfx.camera, gfx.drawSize);
  // The city walked, in detail (its low-fidelity model hidden), before the
  // markers: the line round the player's street keeps no depth (city.scene.js
  // drawOutline), so the player's figure, drawn after it, covers it.
  if (inCity) gfx.renderer.render(rooms.scene, drawCamera);
  // Zoomed in, the waysides' rings lie on the ground: before the markers,
  // so a person standing on one hides it.
  if (!eye) waysideHud.renderGround({
    renderer: gfx.renderer, camera3d: gfx.camera, view: camera, spots: store.getState()?.waysides,
    state, win: scene.drawnWindow(),
  });
  markers.update();
  gfx.renderer.render(markers.scene, drawCamera);
  const heightAt = (x, y) => Math.max(0, surfaceHeight(state, x, y) ?? 0);
  // After the markers, so the player's figure and every place's model hide
  // the dots behind them.
  if (!eye) {
    trailHud.render({
      renderer: gfx.renderer, camera: gfx.camera, view: camera, heightAt, pixelScale: gfx.drawScale,
    });
    // Last into the picture, so it falls in front of the ground and the
    // markers it is not behind, and is pixelated with them.
    weatherLayer.render({
      renderer: gfx.renderer, camera: gfx.camera, view: camera, drawSize: gfx.drawSize,
      win: state.window, roofs: markers.roofs, explored: exploredOnly ? explored : null, heightAt,
      seconds: timestamp / 1000,
      pixelScale: gfx.drawScale,
    });
  }
  // In city mode the prompt is the door's or gate's (set above).
  if (!inCity) {
    const near = session?.refreshPrompt();
    ui.setPrompt(near ? "Press Enter to enter location" : null);
    walkIntoCity(near);
  }
  ui.setCoords(state.player.x, state.player.y);
  ui.setGround(groundName(state, state.player.x, state.player.y),
    regionName(state, state.player.x, state.player.y));
  ui.setMoveSpeed(moveSpeedMultiplier());
  ui.setCompass(compassBearings());
  roomLabels.hide();
  trackRestingSpan();
  trackWorldCamera();
  updateIconScale();
  // The tags and marks over the map are placed by the map's camera.
  if (eye) {
    poiHud.hide();
    groundItemHud.hide();
    waysideHud.hide();
    goalHud.hide();
    return;
  }
  // After the markers, so each tag stands on the pillar as drawn this frame.
  // Walking a city's streets, the map's places are out of the picture: no
  // POI tags or edge arrows.
  if (inCity) poiHud.cityOverlay({ camera, size: gfx.size, state });
  else poiHud.update({
    camera, size: gfx.size, state, anchors: markers.poiAnchors(), playerZ: markers.playerHeight(),
    playerPx: markers.playerPixelHeight(), hiddenAt,
  });
  // Overworld drops: not in a city's streets, which are a map of their own.
  if (inCity) groundItemHud.hide();
  else groundItemHud.update({ camera, size: gfx.size, items: store.getState()?.ground_items, state, hiddenAt });
  waysideHud.update({ camera, size: gfx.size, spots: store.getState()?.waysides, state });
  goalHud.update({ camera, size: gfx.size, travel: state.travel, heightAt });
}

/* The eight compass points as world offsets. North is -Y: the map planes
   are indexed with row 0 at the top, the way the shader's sun and
   game/terrain.py's compass words both already read it. */
const COMPASS_POINTS = [
  ["N", 0, -1], ["NE", 1, -1], ["E", 1, 0], ["SE", 1, 1],
  ["S", 0, 1], ["SW", -1, 1], ["W", -1, 0], ["NW", -1, -1],
];

/* Where each point lies on screen, as [label, clockwise degrees from
   screen-up]. Worked out as if looking straight down, so the rose turns
   flat with the camera's rotation and never with its tilt: projecting each
   point through a tilted camera squeezed the rose into a skewed fan. It
   still reads mirrored if the world is, rather than lying about it. */
function compassBearings() {
  const overhead = { ...camera, pitch: Math.PI / 2 };
  return COMPASS_POINTS.map(([label, dx, dy]) => {
    const [sx, sy] = worldDeltaToScreen(overhead, dx, dy);
    return [label, (Math.atan2(sy, sx) * 180) / Math.PI + 90];
  });
}

/* Walking a grid city's streets in the local view (city.scene.js): the held
   movement keys move the player over street cells; stepping onto the next
   stretch moves them there on the server, quietly (described only if they
   stand there a while); the camera follows. Loading zones: a district with a
   street near enough, and a building whose door the player has stood at a
   moment, are made ahead of time (store.prepareSection). */
const LOADING_ZONE_MS = 500;
const DOOR_DWELL_MS = 800;
let cityWalkFrame = 0;
let cityPendingRoom = null;
let cityZonesAt = 0;
const cityPrepared = new Set();
let cityDoor = null;
// The spot last told the server ({x, y, room}), and whether a report is out.
let citySpotSent = null;
let citySpotOut = false;
// Cells walked before the spot is told again (the server keeps facts and
// things set down by 4-cell patches: game/state.py street_spot).
const SPOT_STEP = 1;

/* Tells the server where on the street the player stands: on each cell
   walked, once more where they stop, and as soon as the server has them on
   the street under their feet (a spot is kept with its street). */
function reportCitySpot(city, walking) {
  const spot = city.spot;
  const at = rooms.view?.current_room?.uid;
  if (!spot || citySpotOut || city.litRoom !== at) return;
  const sent = citySpotSent;
  const away = sent ? Math.hypot(spot[0] - sent.x, spot[1] - sent.y) : Infinity;
  if (sent && sent.room === at && away < (walking ? SPOT_STEP : 0.01)) return;
  citySpotSent = { x: spot[0], y: spot[1], room: at };
  citySpotOut = true;
  store.reportSpot(spot[0], spot[1])
    .catch((error) => { if (!error.refused) reportFailure(error.message); })
    .finally(() => { citySpotOut = false; });
}

function stepCityWalk(timestamp) {
  const city = rooms.cityWalk;
  state.cityWalk = Boolean(city);
  if (!city) { cityWalkFrame = 0; return; }
  const fighting = store.getState()?.combat?.active === true;
  const keys = heldKeys.size && !fighting ? movementDirection(camera) : null;
  // The keys, or a fight, take over from a walk to a door picked on the map.
  if (keys || fighting) city.cancelRoute();
  const seconds = cityWalkFrame ? Math.min(MAX_FRAME_SECONDS, (timestamp - cityWalkFrame) / 1000) : 0;
  const walked = keys
    ? { under: city.walk(keys, seconds * moveSpeedMultiplier(), cityPendingRoom), direction: keys }
    : city.stepRoute(seconds * moveSpeedMultiplier(), cityPendingRoom);
  const direction = walked?.direction ?? null;
  if (walked) {
    // The figure faces the way it walks (markers.js), on the map in the city.
    if (direction) state.player.facing = Math.atan2(direction[1], direction[0]);
    cityWalkFrame = timestamp;
    const { under } = walked;
    const at = rooms.view?.current_room?.uid;
    if (under && under !== at && under !== cityPendingRoom) {
      cityPendingRoom = under;
      store.moveToRoom(under, { walked: true })
        .catch((error) => { if (!error.refused) reportFailure(error.message); })
        .finally(() => { if (cityPendingRoom === under) cityPendingRoom = null; });
    }
    const spot = city.walker;
    if (spot && cityMode() && cityOrigin) {
      cameraPan = null;
      centreOnWalker();
    } else if (spot) {
      cameraPan = null;
      localCamera.targetX = spot.x;
      localCamera.targetY = spot.y;
    }
    requestDraw();
  } else {
    cityWalkFrame = 0;
  }
  // The companions walk on after the player, and settle once they stop.
  if (city.stepParty(timestamp, state.player.facing ?? -Math.PI / 2)) requestDraw();
  reportCitySpot(city, Boolean(direction));
  // Loading zones, a couple of times a second.
  if (timestamp - cityZonesAt < LOADING_ZONE_MS) return;
  cityZonesAt = timestamp;
  const door = city.doorNear();
  if (door?.room !== cityDoor?.room) cityDoor = door ? { room: door.room, since: timestamp } : null;
  for (const uid of city.nearby()) {
    if (cityPrepared.has(uid)) continue;
    const building = /-b\d+$/.test(uid);
    if (building && !(cityDoor && timestamp - cityDoor.since >= DOOR_DWELL_MS)) continue;
    cityPrepared.add(uid);
    store.prepareSection(uid);
  }
}

function renderLocal(timestamp) {
  rooms.setDaylight(worldTint(worldClock.hour()));
  rooms.setZoom(localCamera.pixelsPerWorldUnit);
  rooms.stepPop(timestamp);
  stepCityWalk(timestamp);
  // What the floor plan covers, once a frame (a walk over every mesh).
  const box = rooms.canStack && !localStacked ? rooms.bounds() : null;
  holdLocalZoom(box);
  drawWorldBehind(box);
  poseDrawingCamera();
  gfx.renderer.render(rooms.scene, gfx.camera);
  // The room graph has a coordinate space of its own, so the world position
  // would be a stale number under a floor plan it does not describe.
  ui.setCoords(null, null);
  ui.setGround(null);
  ui.setMoveSpeed(null);
  // A floor plan is drawn to the compass, so the rose turns with the local
  // camera as it does with the world's; a room graph has no north to show.
  ui.setCompass(rooms.hasNorth ? compassBearings() : null);
  roomLabels.update({ camera, size: gfx.size, rooms: rooms.labels() });
  // The "-- ENTER?" bar is the world view's; left alone it stayed up over
  // the room graph, offering entry to the place the player is already in.
  // Walking a city's streets it offers the door, or the gate, stood at.
  const city = rooms.cityWalk;
  const door = city?.doorNear();
  ui.setPrompt(door ? `Press Enter to go into ${door.name}`
    : city?.gateNear() ? "Press Enter to leave the city" : null);
  poiHud.hide();
  groundItemHud.hide();
  waysideHud.hide();
  goalHud.hide();
}

// Stepping into a new room re-centers the local camera on it. Snapping there
// read as a teleport; gliding instead reads as the camera actually crossing
// the room graph, matching how the world camera already follows the player.
// Ease in AND out (rather than only out): the move now covers a longer
// distance -- it lands on the player's own room rather than on the drawn
// set's centroid, which barely shifted between adjacent rooms -- and an
// ease-out alone starts such a move at full speed, which reads as a jolt.
const CAMERA_PAN_MS = 520;
let cameraPan = null;

function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/* Glides the local camera to a target, optionally re-framing the zoom on the
   way. Zoom rides the same eased clock as the position so a re-frame is one
   single motion rather than a pan with a separate zoom stepping over it. */
function startCameraPan(toX, toY, toZoom = null) {
  cameraPan = {
    x0: localCamera.targetX, y0: localCamera.targetY, x1: toX, y1: toY,
    zoom0: localCamera.pixelsPerWorldUnit, zoom1: toZoom,
    start: performance.now(),
  };
}

function stepCameraPan(timestamp) {
  if (!cameraPan) return;
  const t = Math.min(1, (timestamp - cameraPan.start) / CAMERA_PAN_MS);
  const eased = easeInOut(t);
  localCamera.targetX = cameraPan.x0 + (cameraPan.x1 - cameraPan.x0) * eased;
  localCamera.targetY = cameraPan.y0 + (cameraPan.y1 - cameraPan.y0) * eased;
  if (cameraPan.zoom1 !== null) {
    // Zoom interpolates geometrically: pixels-per-unit is a scale factor, so
    // stepping it linearly spends most of the animation near the larger of
    // the two values and then rushes the rest.
    localCamera.pixelsPerWorldUnit =
      cameraPan.zoom0 * (cameraPan.zoom1 / cameraPan.zoom0) ** eased;
  }
  if (t >= 1) cameraPan = null;
  else requestDraw();
}

/* The pixel scale this frame draws at: chunky while the smallest thing on
   the map is big on screen, finer as zooming out shrinks it (pixelScaleFor
   in core/gfx.js). On the world map that is one terrain block; on the local
   map, one wall bar. */
const CITY_PIXEL_SCALE = 0.5;
function legibleScale() {
  if (view === "local") return pixelScaleFor(rooms.barWidth * camera.pixelsPerWorldUnit, gfx.pixelScale);
  const block = worldZoom() * (state.window?.step || 1);
  // Walking a city, drawn finer (user, 2026-12-02: "decrease pixelation in
  // cities"): at least CITY_PIXEL_SCALE of the screen's resolution.
  if (cityMode()) return Math.max(CITY_PIXEL_SCALE, pixelScaleFor(block, gfx.pixelScale));
  return pixelScaleFor(block, gfx.pixelScale);
}

/* Poses the drawing camera for this frame's picture, snapped to whole
   coarse pixels (snapToPixels in core/camera.js), and keeps the offset the
   snap moved it by for gfx.endFrame to slide the picture back. Called by
   each view once its camera has stopped moving for the frame -- in the
   world view after stepFollow, so the terrain is drawn from the same pose
   the HUD tags are placed from. */
let snapOffset = [0, 0];
/* Behind a floor plan, the world it stands in, very dark (user,
   2026-12-02: "a very dark version of the outside world instead of black"):
   the ground round the place, in a disc, seen from the local camera's
   angle, the plan's middle on the place's own spot (a city building's on
   its lot), a plan cell PLAN_CELL_WORLD of a world cell, then dimmed under WORLD_BEHIND_DARK of black. Not behind the stacked view, a model to turn
   any way, below the ground too; not behind a city drawn on its own. */
const PLAN_CELL_WORLD = 0.5;
// How high over the ground a city building's own model is cut away behind
// its plan, in world units: over the paving and a yard's low wall.
const CITY_STREET_CLEAR = 1;
const WORLD_BEHIND_DARK = 0.6;
// The disc of world shown, as a share of the plan's half-diagonal, and the
// share of it its edge fades over.
const WORLD_BEHIND_REACH = 3;
const WORLD_BEHIND_EDGE = 0.6;
let worldDimmer = null;
function drawWorldBehind(box) {
  if (!scene || !state.window || !box) return;
  const local = store.getState()?.local;
  const planCell = rooms.cellSize;
  // The whole plan's box, in cells (what the place's model on the map and
  // a city building's lot are made from), else what is drawn of it.
  const [px0, py0, px1, py1] = rooms.planBounds
    ?? [box.min.x / planCell, box.min.y / planCell, box.max.x / planCell, box.max.y / planCell];
  let at, perCell;
  if (local?.lot_plan) {
    // A city building drawn from its plan: the plan where it stands on its
    // lot (mapgen/local/fit_lots.py place), unstretched.
    const { scale, at: [ax, ay] } = local.lot_plan;
    at = { x: ax + scale * (px0 + px1) / 2, y: ay + scale * (py0 + py1) / 2 };
    perCell = scale;
  } else if (local?.lot) {
    // A city building: the plan stretched over its lot (mapgen/local/
    // fit_lots.py), at one scale here, the mean of its two.
    const [x0, y0, x1, y1] = local.lot;
    at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    perCell = Math.sqrt(((x1 - x0) / Math.max(px1 - px0, 1e-6)) * ((y1 - y0) / Math.max(py1 - py0, 1e-6)));
  } else {
    const poi = local?.poi_uid ? allPois.find((p) => p.uid === local.poi_uid) : null;
    at = poi && Number.isFinite(poi.world_x) ? { x: poi.world_x + 0.5, y: poi.world_y + 0.5 }
      : state.playerShown ?? state.player;
    // World cells to a plan cell: what a city's buildings come to on their
    // lots (fit_lots), so every building is drawn at one scale against the
    // world -- fitted to the map's 12-cell model a small place's rooms came
    // out a third of a terrain cell (user, 2026-12-02).
    perCell = PLAN_CELL_WORLD;
  }
  if (!at) return;
  const middle = { x: (px0 + px1) / 2 * planCell, y: (py0 + py1) / 2 * planCell };
  const wx = at.x + ((localCamera.targetX - middle.x) / planCell) * perCell;
  const wy = at.y + ((localCamera.targetY - middle.y) / planCell) * perCell;
  const view = {
    ...worldCamera, azimuth: localCamera.azimuth, pitch: localCamera.pitch,
    pixelsPerWorldUnit: localCamera.pixelsPerWorldUnit * planCell / perCell,
  };
  // The player's floor a storey or more up: the ground that far below it.
  const up = (rooms.groundBelow / planCell) * perCell;
  // Heights at the world's own scale: the local map's storey is the world
  // map's (floorplan.scene.js STOREY_CELLS).
  const ground = Math.max(0, surfaceHeight(state, at.x, at.y) ?? 0);
  centerOn(view, wx, wy, ground + up);
  applyTo(view, gfx.camera, gfx.drawSize.width, gfx.drawSize.height, drawnHeights("world"));
  scene.setDetail(view.pixelsPerWorldUnit * (state.window?.step || 1) * gfx.pixelScale);
  // The ground drawn flat at the place's own height, as its plan is: on its
  // hills a road under the place slid about as the map turned (user,
  // 2026-12-07). Not round a city's building, whose city stands on them.
  scene.setFlat(local?.lot ? null : ground);
  scene.render(gfx.renderer, gfx.camera);
  scene.setFlat(null);
  // Round a city's building, the city (user, 2026-12-02), as the map draws
  // it, with the building itself cut away above its street (it is the
  // plan); no people, nor the places the map draws at its own zoom's size.
  if (markers && local?.lot) {
    const street = Math.max(0, surfaceHeight(state, at.x, at.y) ?? 0) + CITY_STREET_CLEAR;
    // In front of the building, cut out to the disc's edge.
    const discWorld = Math.hypot(px1 - px0, py1 - py0) / 2 * WORLD_BEHIND_REACH * perCell;
    markers.backdrop(true, local.lot, street, discWorld);
    gfx.renderer.render(markers.scene, gfx.camera);
    markers.backdrop(false);
  }
  // Only the world round the place, in a disc (user, 2026-12-02: "only
  // show a circle sample of the world around the poi"): its middle the
  // plan's, as far out as WORLD_BEHIND_REACH of the plan's own reach; past
  // it the map's plain background.
  const reach = Math.hypot(px1 - px0, py1 - py0) / 2 * planCell * WORLD_BEHIND_REACH;
  const [sx, sy] = worldDeltaToScreen(localCamera, middle.x - localCamera.targetX, middle.y - localCamera.targetY,
    -rooms.groundBelow);
  const ppu = localCamera.pixelsPerWorldUnit;
  const flat = Math.sin(localCamera.pitch);
  worldDimmer ||= dimmer();
  const u = worldDimmer.uniforms;
  u.uCentre.value.set(2 * sx / gfx.size.width, -2 * sy / gfx.size.height);
  u.uRadius.value.set(2 * reach * ppu / gfx.size.width, Math.max(0.05, flat) * 2 * reach * ppu / gfx.size.height);
  gfx.renderer.render(worldDimmer.scene, worldDimmer.camera);
  gfx.renderer.clearDepth();
}

/* A full-screen sheet over the world drawn behind a plan: WORLD_BEHIND_DARK
   of black inside the disc (uCentre, uRadius: in clip space, an ellipse as
   a ground circle seen at the camera's tilt), the plain background past it,
   blended over its last WORLD_BEHIND_EDGE. */
function dimmer() {
  const background = new THREE.Color(BACKGROUND);
  const uniforms = {
    uCentre: { value: new THREE.Vector2() },
    uRadius: { value: new THREE.Vector2(1, 1) },
  };
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms,
    vertexShader: "varying vec2 vAt; void main() { vAt = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `uniform vec2 uCentre; uniform vec2 uRadius; varying vec2 vAt;
void main() {
  float out_ = smoothstep(1.0 - ${WORLD_BEHIND_EDGE.toFixed(3)}, 1.0, length((vAt - uCentre) / uRadius));
  vec3 colour = mix(vec3(0.0), vec3(${background.r.toFixed(4)}, ${background.g.toFixed(4)}, ${background.b.toFixed(4)}), out_);
  gl_FragColor = vec4(colour, mix(${WORLD_BEHIND_DARK.toFixed(3)}, 1.0, out_));
}`,
    transparent: true, depthTest: false, depthWrite: false,
    // Both faces: the projection is mirrored (core/gfx.js), and a one-sided
    // sheet was culled and never drawn.
    side: THREE.DoubleSide,
  }));
  sheet.frustumCulled = false;
  const sheetScene = new THREE.Scene();
  sheetScene.add(sheet);
  return { scene: sheetScene, camera: new THREE.Camera(), uniforms };
}

/* The local map's zoom held out no further than a little past the whole
   place (user, 2026-12-02: "limit the zoom out ceiling"): LOCAL_ZOOM_OUT of
   the zoom that fits it, at the camera's angle now. */
const LOCAL_ZOOM_OUT = 0.5;
function holdLocalZoom(box) {
  localCamera.minPixelsPerWorldUnit = box ? fitBox(box.min, box.max, OVERVIEW_FILL).zoom * LOCAL_ZOOM_OUT
    : MIN_PIXELS_PER_UNIT;
}

// World units of room under the sea and over the map's tallest ground for
// what the world map draws: a city's foundations below, its tallest tower,
// a marker's pole and the cloud wall above (the clouds reach past the
// ground's top, hence its height counted twice).
const WORLD_BELOW = 50;
const WORLD_ABOVE = 300;

/* The heights everything the world map draws stands between, for the
   camera's depth (core/camera.js applyTo); the local map's scenes keep
   its default. Undefined before a window is loaded. */
function drawnHeights(name = view) {
  const win = state.window;
  if (name !== "world" || !win) return undefined;
  return { low: -WORLD_BELOW, high: 2 * heightPerLevel(win) * win.levels + WORLD_ABOVE };
}

function poseDrawingCamera() {
  if (aimAtBuilding(gfx.drawSize)) { snapOffset = [0, 0]; return; }
  if (inFirstPerson()) { snapOffset = [0, 0]; poseEye(); return; }
  const [targetX, targetY, offsetX, offsetY] = snapToPixels(camera, 1 / gfx.pixelScale);
  snapOffset = [offsetX, offsetY];
  applyTo({ ...camera, targetX, targetY }, gfx.camera, gfx.drawSize.width, gfx.drawSize.height, drawnHeights());
}

/* The first-person eye, stood on the player. Its height eases onto the
   ground's as the player steps up or down a level, the way the map camera's
   does, rather than jumping a level's height in one frame. */
function poseEye() {
  const ground = Math.max(0, surfaceHeight(state, state.player.x, state.player.y) ?? 0);
  const now = performance.now();
  const elapsed = eyeTime ? Math.min(MAX_FRAME_SECONDS, (now - eyeTime) / 1000) : 0;
  eyeTime = now;
  eyeZ = easeHeight(eyeZ, ground + EYE_HEIGHT, elapsed);
  if (eyeZ !== ground + EYE_HEIGHT) requestDraw();
  firstPerson.pose({
    x: state.player.x, y: state.player.y, z: eyeZ, azimuth: worldCamera.azimuth,
    width: gfx.drawSize.width, height: gfx.drawSize.height,
    far: Math.hypot(state.worldWidth || 1, state.worldHeight || 1) * 2,
  });
}

/* The sky behind the first-person view: a pale haze, lit by the hour. */
const SKY_COLOR = new THREE.Color(0x9cc2c8);
const sky = new THREE.Color();
function skyColor() {
  const [r, g, b] = worldTint(worldClock.hour());
  return sky.setRGB(SKY_COLOR.r * r, SKY_COLOR.g * g, SKY_COLOR.b * b);
}

/* The 1P key beside the map's F key: the eye on or off. Coming back up, the
   map is put back on the player, following them, at the zoom it had. */
const firstPersonKey = document.getElementById("first-person");
function setFirstPerson(on) {
  firstPerson.on = on;
  eyeZ = null;
  eyeTime = 0;
  if (firstPersonKey) {
    firstPersonKey.setAttribute("aria-pressed", String(on));
    firstPersonKey.title = on ? "Back to the map from above" : "See through the player's eyes";
  }
  markers?.setPlayerHidden(on);
  if (!on && markers && view === "world") {
    state.followPlayer = true;
    state.cameraOnPlayer = true;
    centerOnPlayer();
  }
  requestDraw();
}
firstPersonKey?.addEventListener("click", (event) => {
  event.currentTarget.blur();
  setFirstPerson(!firstPerson.on);
});

/* Volumetric fog over the finished world map (gfx.endFrame's `after`), or
   null with none to draw. */
function fogPass(now) {
  const volume = view === "world" && !inFirstPerson() ? weatherLayer.fogVolume() : null;
  if (!volume) return null;
  return (renderer, picture, into) => volumetricFog.render(renderer, picture, into, {
    camera: gfx.camera, volume, seconds: now / 1000,
  });
}

function frame(timestamp) {
  if (!scene) return;
  const now = timestamp || performance.now();
  stepCameraPan(now);
  gfx.setPixelScale(legibleScale());
  // One clear colour for both views. The world map's frame is filled edge to
  // edge by the sea quad, which takes the hour through its shader
  // (daylightTint), so its clear colour never shows anyway; the local map is
  // a schematic drawn on the page's own --bg and does not change with the
  // hour at all.
  // Through the player's eyes the clear colour is the sky over the horizon,
  // lit by the hour as the ground is.
  gfx.renderer.setClearColor(inFirstPerson() ? skyColor() : BACKGROUND, 1);
  gfx.beginFrame();
  if (view === "local") renderLocal(now);
  else renderWorld(now);
  gfx.endFrame(snapOffset[0], snapOffset[1], false, fogPass(now));
  // Between frames the camera is left unsnapped and canvas-sized, the pose
  // the picture is seen at once slid, so a pointer pick (aimRay) lands on
  // what is under it.
  if (!aimAtBuilding(gfx.size)) applyTo(camera, gfx.camera, gfx.size.width, gfx.size.height, drawnHeights());
  window.__viewer.frames += 1;
  if ((heldKeys.size || travelStop()) && view === "world") requestDraw();
  else if (heldKeys.size && view === "local" && rooms.cityWalk) requestDraw();
  // Falling weather keeps the map drawing, at WEATHER_FPS while nothing
  // else does: a full-map frame is not free, and rain reads fine at that.
  else if (view === "world" && weatherLayer.active()) setTimeout(requestDraw, 1000 / WEATHER_FPS);
}

/* Points the local camera at the room the player is in. Gliding applies when
   there is a prior local camera position worth easing from -- moving
   room-to-room while already in the local view, or re-framing with C.
   Arriving from the world tab has none, so that snaps and also sets the zoom.

   The layout's own scale is arbitrary, so the framing zoom is derived from
   the canvas width rather than fixed; without it the view lands anywhere
   between "one cube" and "a speck".

   The divisor is what "close enough to read" means on a map drawn in lines
   rather than lit solids (rooms.scene.js). It was 900, framing a wide view
   of the structure; at that distance a room is about fifty pixels across and
   its edges are barely over one, so the map read as a faint diagram. Halved,
   a room lands near a hundred pixels and the bars resolve as struts -- which
   is the view this map is drawn for. The player can still pull back. */
function localFramingZoom() {
  return gfx.size.width / 650;
}

/* How far below the canvas's middle the current room should sit, in
   pixels: the room-name box covers the top of the map, so the room goes in
   the middle of what is left under it rather than the middle of the whole
   canvas, where it read as shoved up against the box. */
function localHudClearance() {
  const hud = document.getElementById("local-hud");
  if (!hud || hud.hidden) return 0;
  const covered = hud.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top;
  return Math.max(0, Math.min(covered, gfx.size.height / 2)) / 2;
}

/* How much of the clear space under the room box your room fills: under
   one, so the view sits a little outside the room's walls and the doors
   and rooms next to it show. */
const ROOM_FILL = 0.65;

/* Where to aim and how far to zoom so a box (world units) fills `fill` of
   the map under the room box, at the camera's current angle. */
function fitBox(min, max, fill) {
  const centerX = (min.x + max.x) / 2;
  const centerY = (min.y + max.y) / 2;
  // Where the box's eight corners land on screen at one pixel per unit,
  // relative to its ground centre: at this angle a wall's height shows, so
  // the tops count as well as the floor.
  const zoomNow = localCamera.pixelsPerWorldUnit;
  localCamera.pixelsPerWorldUnit = 1;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        const [sx, sy] = worldDeltaToScreen(localCamera, x - centerX, y - centerY, z);
        left = Math.min(left, sx); right = Math.max(right, sx);
        top = Math.min(top, sy); bottom = Math.max(bottom, sy);
      }
    }
  }
  const clearance = localHudClearance();
  const zoom = fill * Math.min(
    gfx.size.width / ((right - left) || 1),
    (gfx.size.height - 2 * clearance) / ((bottom - top) || 1));
  // Aim so the middle of what is drawn lands in the middle of the space
  // under the room box.
  localCamera.pixelsPerWorldUnit = zoom;
  const [dx, dy] = screenDeltaToWorld(
    localCamera, (left + right) / 2 * zoom, (top + bottom) / 2 * zoom - clearance);
  localCamera.pixelsPerWorldUnit = zoomNow;
  return { x: centerX + dx, y: centerY + dy, zoom };
}

/* Where the camera goes for your room: fitted to the room, a little way
   out (ROOM_FILL). A room drawn without a size (none is current) falls back
   to the fixed framing zoom, centred under the room box. */
function localRoomAim() {
  const center = state.localCenter ?? { x: 0, y: 0 };
  const size = center.size;
  if (size) {
    return fitBox(
      { x: center.x - size.x / 2, y: center.y - size.y / 2, z: 0 },
      { x: center.x + size.x / 2, y: center.y + size.y / 2, z: size.z },
      ROOM_FILL);
  }
  const zoom = localFramingZoom();
  const zoomNow = localCamera.pixelsPerWorldUnit;
  localCamera.pixelsPerWorldUnit = zoom;
  const [dx, dy] = screenDeltaToWorld(localCamera, 0, -localHudClearance());
  localCamera.pixelsPerWorldUnit = zoomNow;
  return { x: center.x + dx, y: center.y + dy, zoom };
}

/* Puts the camera on your room, zoomed to fit it, every time: arriving,
   moving to the next room, and C. */
function frameLocalView(smooth) {
  const aim = localRoomAim();
  if (smooth) {
    startCameraPan(aim.x, aim.y, aim.zoom);
    return aim;
  }
  cameraPan = null;
  localCamera.targetX = aim.x;
  localCamera.targetY = aim.y;
  localCamera.pixelsPerWorldUnit = aim.zoom;
  return aim;
}

/* How much of the room box's clear space the whole place fills when C
   shows it all: a margin, so the outermost walls do not touch the edge. */
const OVERVIEW_FILL = 0.9;

/* C's second press in a place: everything drawn, at the same raised angle
   as the room view, sized to fit the map under the room box. Returns where
   it aims. */
function frameLocalOverview(mode = "overview") {
  const box = rooms.bounds();
  if (!box) return null;
  poseLocalCamera(mode);
  const aim = fitBox(box.min, box.max, OVERVIEW_FILL);
  startCameraPan(aim.x, aim.y, aim.zoom);
  return aim;
}

/* The angle each of C's views in a place is drawn at. "top" is a bird's
   eye straight down on your room, turned so north is up (screen-up is -Y
   at this azimuth, see camera.js); "room" and "overview" keep the raised
   angle that shows a wall's height. */
function poseLocalCamera(mode) {
  const top = mode === "top";
  localCamera.azimuth = top ? Math.PI / 2 : Math.PI / 4;
  localCamera.pitch = top ? MAX_PITCH : mode === "stack" ? STACK_PITCH : REST_PITCH;
}

// C's fourth view in a place with a floor plan: every floor stacked, seen
// lower than the room view so the height between floors shows.
const STACK_PITCH = (35 * Math.PI) / 180;
let localStacked = false;
// How far a left-drag has slid the stacked view's aim off the building's
// middle, in world units.
const stackPan = new THREE.Vector3();

/* The stacked view's opening frame: at its angle, zoomed so what is drawn
   -- every piece's own box, every rock column -- just fills the map, and
   aimed at the middle of that, not of the building's square bounding box,
   which at an angle is far bigger than the building and sat off to one
   side of it. Returns where it aims, as frameLocalOverview does. */
const STACK_FILL = 0.92;
function frameStacked() {
  const box = rooms.bounds();
  if (!box) return null;
  poseLocalCamera("stack");
  stackPan.set(0, 0, 0);
  const mid = box.getCenter(new THREE.Vector3());
  const { azimuth, pitch } = localCamera;
  const right = new THREE.Vector3(Math.sin(azimuth), -Math.cos(azimuth), 0);
  const up = new THREE.Vector3(-Math.sin(pitch) * Math.cos(azimuth), -Math.sin(pitch) * Math.sin(azimuth), Math.cos(pitch));
  let left = Infinity, rightmost = -Infinity, bottom = Infinity, top = -Infinity;
  const point = new THREE.Vector3();
  const take = () => {
    point.sub(mid);
    const x = point.dot(right), y = point.dot(up);
    left = Math.min(left, x); rightmost = Math.max(rightmost, x);
    bottom = Math.min(bottom, y); top = Math.max(top, y);
  };
  const corners = new THREE.Box3();
  const matrix = new THREE.Matrix4();
  rooms.scene.updateMatrixWorld(true);
  rooms.scene.traverse((node) => {
    if (!node.isMesh || !node.visible || !node.geometry) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    const count = node.isInstancedMesh ? node.count : 1;
    for (let n = 0; n < count; n += 1) {
      corners.copy(node.geometry.boundingBox);
      if (node.isInstancedMesh) {
        node.getMatrixAt(n, matrix);
        corners.applyMatrix4(matrix);
      }
      corners.applyMatrix4(node.matrixWorld);
      for (const x of [corners.min.x, corners.max.x]) for (const y of [corners.min.y, corners.max.y])
        for (const z of [corners.min.z, corners.max.z]) { point.set(x, y, z); take(); }
    }
  });
  if (left === Infinity) return null;
  const zoom = STACK_FILL * Math.min(
    gfx.size.width / ((rightmost - left) || 1), gfx.size.height / ((top - bottom) || 1));
  localCamera.pixelsPerWorldUnit = Math.max(MIN_PIXELS_PER_UNIT, Math.min(MAX_PIXELS_PER_UNIT, zoom));
  stackPan.addScaledVector(right, (left + rightmost) / 2).addScaledVector(up, (bottom + top) / 2);
  cameraPan = null;
  return { x: localCamera.targetX, y: localCamera.targetY, zoom: localCamera.pixelsPerWorldUnit };
}

/* In the stacked view the drawing camera looks straight at the building's
   middle from the local camera's angle, at any pitch from straight below to
   straight above: the ground-plane camera maths (core/camera.js) holds
   only above the horizon. Returns whether it did. */
// World units of clearance round the building for the stacked view's depth.
const STACK_DEPTH_MARGIN = 50;
function aimAtBuilding(size) {
  if (view !== "local" || !localStacked) return false;
  const box = rooms.bounds();
  if (!box) return false;
  applyTo(localCamera, gfx.camera, size.width, size.height);
  const mid = box.getCenter(new THREE.Vector3()).add(stackPan);
  const { azimuth, pitch } = localCamera;
  // Only as far back as the building's own reach, and as deep: a fixed
  // 100,000 back made the depth too coarse to tell its trim from its walls.
  const radius = box.getBoundingSphere(new THREE.Sphere()).radius + stackPan.length();
  const far = radius + STACK_DEPTH_MARGIN;
  gfx.camera.near = 1;
  gfx.camera.far = 2 * far;
  gfx.camera.updateProjectionMatrix();
  gfx.camera.up.set(-Math.sin(pitch) * Math.cos(azimuth), -Math.sin(pitch) * Math.sin(azimuth), Math.cos(pitch));
  gfx.camera.position.set(
    mid.x + Math.cos(pitch) * Math.cos(azimuth) * far,
    mid.y + Math.cos(pitch) * Math.sin(azimuth) * far,
    mid.z + Math.sin(pitch) * far);
  gfx.camera.lookAt(mid);
  gfx.camera.updateMatrixWorld();
  return true;
}

/* The stacked view on or off, redrawing the place when it changes. */
function setLocalStacked(on) {
  if (localStacked === on) return;
  localStacked = on;
  stackPan.set(0, 0, 0);
  rooms.setStacked(on);
  if (rooms.view) state.localCenter = rooms.render(rooms.view);
}

/* Puts the camera on your room in the top or room view and remembers it as
   the last C. Angle first: the HUD clearance offset is converted through
   it. */
function frameLocalMode(mode, smooth) {
  poseLocalCamera(mode);
  const to = frameLocalView(smooth);
  lastLocalC = { mode, ...to, azimuth: localCamera.azimuth, pitch: localCamera.pitch };
}

/* Keeps the camera on your room at whatever angle it has, zoomed to fit
   the new room. A view C put it in stays that view at the new room, so the
   next C still moves on rather than starting over. */
function followLocalRoom(smooth) {
  const following = cameraAtLastLocalC() && lastLocalC.mode !== "overview" && lastLocalC.mode !== "stack";
  const to = frameLocalView(smooth);
  if (following) Object.assign(lastLocalC, to);
}

/* Where the last C in a place left the camera, and which view that was:
   pressing C again with the camera still there moves on to the next view
   (your room at an angle, the whole place, top-down on your room); after a
   drag or zoom it starts over at the angle. */
let lastLocalC = null;

function cameraAtLastLocalC() {
  if (!lastLocalC) return false;
  if (cameraPan) return true;
  const near = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-4);
  return near(localCamera.targetX, lastLocalC.x) && near(localCamera.targetY, lastLocalC.y)
    && near(localCamera.pixelsPerWorldUnit, lastLocalC.zoom)
    && localCamera.azimuth === lastLocalC.azimuth && localCamera.pitch === lastLocalC.pitch;
}

function showView(name, { ifShown = false } = {}) {
  if (name === "local" && !state.inPoi) return;
  // A grid city's streets are drawn on the world map (city mode), not in
  // the local view: arriving on them opens the world view on the walker.
  const toCity = name === "local" && Boolean(rooms.cityScene);
  if (toCity) {
    if (ifShown && view !== "world") return;
    const arriving = view !== "world";
    name = "world";
    if (arriving) {
      state.cameraOnPlayer = false;
      worldCamera.pixelsPerWorldUnit = CITY_ZOOM.start;
      cityCentred = false;
    }
  }
  // A redraw in place (a gate opened) repaints the local map without
  // switching to it from the world view.
  if (ifShown && view !== name) return;
  const changingRoomInPlace = name === "local" && view === "local";
  view = name;
  hideRoomTooltip();
  camera = name === "local" ? localCamera : worldCamera;
  // The room box is shown and filled in before the camera is aimed:
  // framing measures how much of the map it covers, and while hidden it
  // covers none.
  ui.setView(name, { canEnterLocal: state.inPoi });
  if (name === "local") {
    ui.setRoom(rooms.view, rooms.floorLabel());
    if (changingRoomInPlace) {
      followLocalRoom(true);
    } else {
      // Arriving in a place opens on the room at an angle (isometric).
      setLocalStacked(false);
      frameLocalMode("room", false);
    }
  }
  requestDraw();
}

async function boot() {
  setStatus("Loading...");
  // Asked for now, alongside the terrain, rather than once the terrain is
  // standing: the list's first read is slow, and the POI models it names
  // can download while the terrain builds.
  const poiList = api.pois();
  poiList.catch(() => {});
  // The map and the playthrough together, because where the player IS comes
  // from the server, not from the map's spawn point. Connecting is not fatal
  // -- a world with no session yet still loads, at the spawn.
  const [response, savedCamera] = await Promise.all([
    fetch("/api/world/map"),
    fetch(WORLD_CAMERA_URL).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    store.connect().catch((error) => {
      console.warn("state connect failed:", error.message);
      return null;
    }),
  ]);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    setStatus(payload.error || "VoxelWorld world unavailable");
    resolveReady(false);
    return;
  }
  state.map = payload;
  bootWorldCamera = savedCamera?.camera ?? null;
  state.worldWidth = payload.world_width;
  state.worldHeight = payload.world_height;
  // The server's remembered overworld position wins over the map's spawn.
  // Booting straight to the spawn did not merely start the camera in the
  // wrong place: it REPORTED that spawn, overwriting the position the server
  // had persisted. A reload inside a POI therefore kept the POI (that state
  // is restored separately) but silently moved the player to the middle of
  // the map, which is where they found themselves on stepping back outside.
  const saved = store.getState()?.location;
  const resumed = Number.isFinite(saved?.world_x) && Number.isFinite(saved?.world_y);
  state.player = resumed
    ? { x: saved.world_x, y: saved.world_y }
    // The spawn names a cell; its block spans x..x+1, so stand on its centre.
    : { x: payload.spawn_x + 0.5, y: payload.spawn_y + 0.5 };
  // Whenever the server has no position of its own, tell it where the player
  // is standing. stepMovement only reports while a key is held, so a player
  // who stands still leaves the server with whatever it last heard -- and
  // that is nothing at all in two cases: a brand new playthrough, where the
  // spawn is the first thing it can know, and a playthrough replaced under
  // this page (the rules console's "clear state", which does not reload the
  // viewer). Either way GameState.world_x/world_y is null, and everything
  // that places somebody at the player -- /generate_npc, /spawn -- put them at
  // the origin instead. Watching the mirror rather than reporting once at
  // boot covers both, and re-arms itself every time the server forgets.
  store.subscribe((mirror) => Number.isFinite(mirror?.location?.world_x), (known) => {
    if (!known) store.reportPosition(state.player.x, state.player.y, { force: true });
  });
  // A walk is set by the server -- a double-click, `/move east` typed in the
  // chat pane -- and walked here, a stop at a time, so it is read off the
  // mirror like any other state: each stop reached brings the next. Stopping
  // clears it locally first (stopTravel), and the server's own clearing then
  // arrives as a no-op.
  store.subscribe((mirror) => mirror?.location?.travel ?? null, (travel) => {
    // A walk starting does what C does: back on the player, following them.
    // Only the start -- each stop reached brings a new travel, and a drag
    // mid-walk should keep the view where the player took it.
    if (travel && !state.travel && view === "world" && !walkByClick) {
      // Facing the first stop already, so the snap lands behind them.
      const stop = travel.stop;
      if (stop && (stop.x !== state.player.x || stop.y !== state.player.y)) {
        state.player.facing = Math.atan2(stop.y - state.player.y, stop.x - state.player.x);
      }
      state.travel = travel;
      snapToPlayer(SNAP_SPAN);
    }
    state.travel = travel;
    if (travel) {
      finishing = null;
    } else {
      reachedStop = null;
      // Ended at a stop already told (stops are told ahead): walk the last
      // of the way there rather than halting short of it.
      finishing = leg?.told ? { n: leg.n, x: leg.x, y: leg.y } : null;
      if (!finishing) leg = null;
    }
    travelBar.show(travel);
    if (travel) requestDraw();
  });
  camera.targetX = state.player.x;
  camera.targetY = state.player.y;
  state.cameraOnPlayer = true;
  restWorldCamera();
  centerOnPlayer();
  restoreWorldCamera();

  const { waterLut, seaLevelLut, wayLut } = biomeLuts(
    payload.palette_names, payload.water_names, payload.sea_level_names);
  state.waterLut = waterLut;
  state.seaLevelLut = seaLevelLut;
  state.wayLut = wayLut;
  // What each biome is made of (rock, sand, forest ...), which decides the
  // shape and grain its ground is drawn with (terrain/relief.js).
  state.reliefLut = reliefLut(
    payload.palette_names, payload.water_names, payload.sea_level_names, payload.surfaces);

  scene = createTerrainScene(
    createPaletteTexture(payload.palette_names, payload.palette, payload.water_names, payload.surfaces,
      state.reliefLut),
    payload.palette.ocean, payload.palette_names.indexOf("ocean"));
  markers = createMarkers(state, markerView);
  markers.setPlayerHidden(firstPerson.on);
  // A city's outline arriving levels the ground under it to that shape.
  markers.whenFootprint(() => {
    if (!state.window) return;
    digPoiPads();
    markers.rebuildPois();
    requestDraw();
  });
  // Little figures for people (docs/plans/plan-people-on-maps.md): the
  // player in their own outfit, and whoever the map being looked at shows
  // (game/people_map.py) -- in sight on the world map, by room or street in
  // a place.
  store.subscribe((mirror) => [mirror?.player?.outfit ?? null, mirror?.player?.uid ?? ""],
    ([outfit, uid]) => markers.setPlayerOutfit(outfit, uid));
  store.subscribe((mirror) => Boolean(mirror?.player?.dead), (dead) => { markers.setPlayerDead(dead); requestDraw(); });
  // On a floor plan the player stands just inside the door they came in by
  // (floorplan.scene.js addYou); a city draws its walker for them.
  store.subscribe((mirror) => [mirror?.people_map ?? null, mirror?.player?.outfit ?? null,
    mirror?.player?.uid ?? "", mirror?.player?.name ?? "", Boolean(mirror?.player?.dead)],
  ([map, outfit, uid, name, dead]) => {
    const list = map?.people || [];
    markers.setPeople(map?.kind === "world" ? list : []);
    const you = map?.kind === "place" ? [{ uid, name, outfit, down: dead, dead, player: true }] : [];
    rooms.setPeople(map?.kind === "world" ? [] : [...you, ...list]);
    requestDraw();
  });
  poiList.then((payload) => markers.prefetchModels(payload.pois || []), () => {});
  borderLines = createBorderLines();
  applyBorders();
  loader = createWindowLoader({
    state, onError: (error) => reportFailure(`window load failed: ${error.message}`),
  });

  session = createPoiSession({
    state, rooms, markers, onChange: showView, onError: reportFailure,
    // The game declining a move ("you are in a fight...") is not shown on
    // the map: it flashed over the room box and covered it.
    onRefused: () => {},
  });

  applyUrlOverrides();
  // The whole map, once. Only now is there terrain to stand on, so only now
  // does the player have a drawn height to centre against; before this their
  // marker is hidden and the correction would be a no-op measured against
  // nothing.
  await loader.load((win) => {
    state.window = win;
    // A freshly loaded window is the terrain as generated, so the pads dug
    // into the last one are gone with it and their undo record is stale.
    padEdits = [];
    borderLines.setWindow(win, regionBoundarySegments(
      win.region, win.level, win.width, win.height));
  });
  // The terrain is built once, with the POIs' pads already dug into it
  // (showPois -> digPoiPads). Forgetting what was shown makes a reload's
  // unchanged list still dig into its fresh window; with no list at all
  // the terrain is built bare.
  poiFingerprint = null;
  shownPois = null;
  await loadExplored();
  await loadPois(poiList);
  if (shownPois === null) digPoiPads();
  updateZoomFloor();
  recentreOnPlayer();
  requestDraw();
  watchPois();
  await session.restore();
  requestDraw();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    // Two frames on, the first finished picture is on screen: lift the
    // black cover (game.css .viewer-stage.loading).
    setStatus(null);
    worldStage?.classList.remove("loading");
    resolveReady(true);
  }));
}



/* Points of interest are world data, not game state: they are written to
   places.db by the generation tools, which the server never hears about, so
   nothing pushes them over /api/events the way a move is pushed. Polled
   instead, and cheaply -- the list is re-read but the markers are only
   rebuilt when it actually differs, so a page left open picks up a fresh
   generation within a few seconds without ever being reloaded. */
const POI_POLL_MS = 3000;
let poiFingerprint = null;
// Every place the server sent, seen or not; `showPois` picks what is drawn.
let allPois = [];
// What `showPois` last drew, so a toggle that changes nothing costs nothing.
let shownPois = null;
// The places `digPoiPads` last levelled ground for (see showPois).
let dugPois = null;
let poiPoll = null;
// A place not seen yet is a bare "?" (service._plain_marker): no model, so
// no ground levelled under it. A built city tile is sent whole while unseen.
const standsOnPad = (poi) => poi.seen !== false || poi.has_model !== false;

/* The terrain cells each POI's model stands on, flattened to one level so a
   model wider than a cell can sit flush on them (terrain/pads.js). Dug here
   rather than in the window loader because the POI list arrives after the
   terrain and is polled: every re-dig starts by putting back what the last
   one cut. */
let padEdits = [];
// The model plus a yard round it (pads.js): an odd width, so the pad is
// centred on the POI's cell.
const POI_PAD_SPAN = POI_WORLD_SPAN + 3;

// Bumped each time the pads are dug again: the city drawn in detail stands
// on the dug ground, and is stood again when it changes (placeCity).
let padsVersion = 0;

function digPoiPads() {
  if (!state.window || !scene) return;
  padsVersion += 1;
  restorePads(state.window, padEdits);
  // A city is levelled to its own outline once its model is loaded
  // (markers.js footprintOf), its box until then.
  padEdits = digPads(state.window, state.pois.filter(standsOnPad), state.waterLut, {
    span: POI_PAD_SPAN, footprintOf: (uid) => markers?.footprintOf(uid) ?? null,
  }).saved;
  markers?.groundChanged();
  // Re-uploads the planes and rebuilds the chunks (see setWindow in
  // terrain.scene.js) -- a CPU pass, but only when the POI list changes.
  scene.setWindow(state.window);
}

async function loadPois(request = api.pois(poiFingerprint)) {
  try {
    const payload = await request;
    // The server says when nothing changed (its `version`), so an
    // unchanged list is neither sent nor stringified to find that out.
    if (payload.unchanged) return;
    const pois = payload.pois || [];
    const fingerprint = payload.version || JSON.stringify(pois);
    if (fingerprint === poiFingerprint) return;
    poiFingerprint = fingerprint;
    allPois = pois;
    // Seen places' names, marked in the story (chat/names.js).
    providePlaces(pois);
    showPois();
  } catch (error) {
    console.warn("POI list unavailable:", error);
  }
}

/* Which places the map draws: those the player has seen, and -- while the
   POI labels are switched on -- every other place too, as a plain "?"
   (the server sends those with nothing about them). */
function showPois() {
  const labels = document.getElementById("poi-toggle");
  const everything = !labels || labels.checked;
  const visible = allPois.filter((poi) => (poi.seen !== false || everything)
    && (!exploredOnly || explored.has(poi.world_x, poi.world_y)));
  const key = JSON.stringify(visible);
  if (key === shownPois) return;
  shownPois = key;
  state.pois = visible;
  try {
    // Digging the pads re-uploads the terrain and rebuilds every chunk,
    // which is slow on a big map: only when the places that stand on a pad
    // changed. A bare "?" has no model and no pad, so the labels toggle,
    // which shows or hides only those, never digs.
    const padKey = JSON.stringify(visible.filter(standsOnPad));
    if (padKey !== dugPois) {
      dugPois = padKey;
      digPoiPads();
    }
    markers?.rebuildPois();
    requestDraw();
  } catch (error) {
    console.warn("POI markers could not be redrawn:", error);
  }
}

/* The current character's explored map, from the server: on boot and
   whenever the character changes (a new one after a death, a loaded save). */
async function loadExplored() {
  try {
    explored.load(await api.explored());
  } catch (error) {
    console.warn("explored map unavailable:", error);
    return;
  }
  scene?.setFogChunk(explored.chunk);
  scene?.setExplored([...explored.keys]);
  // The setting is read before boot builds the scene: applied here.
  scene?.setFogEnabled(exploredOnly);
  if (exploredOnly) showPois();
  requestDraw();
}

/* The ground round the player explored as they walk, the cloud lifted. */
function exploreAround() {
  const fresh = explored.revealAround(state.player.x, state.player.y);
  if (!fresh.length) return;
  scene.reveal(fresh);
  if (exploredOnly) showPois();
}

function watchPois() {
  loadPois();
  // boot() runs again on reload(); one poll is enough.
  if (poiPoll === null) poiPoll = window.setInterval(loadPois, POI_POLL_MS);
}

/* Clicking a reachable room moves the player into it. Raycasting against the
   room meshes replaces the old renderer's array of projected screen positions
   refilled on every draw. */
const raycaster = new THREE.Raycaster();
function aimRay(event) {
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, gfx.camera);
}

/* How far the pointer may wander between press and release and still count
   as a click on a room, in pixels. The browser sends `click` whenever press
   and release both land on the canvas, however far apart: a pan begun on a
   room and let go over a neighbour moved the player into that neighbour. A
   press that turned into a drag is a pan and nothing else. */
const CLICK_SLOP_PX = 5;
let pressTravel = 0;
let pressAt = null;
// Whether the camera was following the player when a run of clicks began.
// A press lets go of the player (input.js: it may be the start of a pan),
// so a double-click that sets them walking would leave them to walk off
// the screen. Registered before input.js's own press handler, so it sees
// the camera as it was; the second press of a double-click is not a new run.
const CLICK_RUN_MS = 500;
let followBeforeClicks = null;
let lastPressAt = 0;
canvas.addEventListener("pointerdown", (event) => {
  pressAt = [event.clientX, event.clientY];
  pressTravel = 0;
  if (event.timeStamp - lastPressAt > CLICK_RUN_MS) {
    followBeforeClicks = { follow: state.followPlayer, onPlayer: state.cameraOnPlayer };
  }
  lastPressAt = event.timeStamp;
});
canvas.addEventListener("pointermove", (event) => {
  if (!pressAt || !event.buttons) return;
  // The furthest the pointer has been from where it went down, so a pan
  // that wanders off and comes back is still a pan.
  pressTravel = Math.max(pressTravel, Math.hypot(event.clientX - pressAt[0], event.clientY - pressAt[1]));
});

/* The world point the terrain drawn at a canvas pixel stands on, as
   [x, y, height]. The screen maps to a z=0 ground plane, but a pixel shows
   the surface higher up the same view ray. The ray is walked down from the
   tallest the terrain can be, a quarter block at a time, and the first
   block it is inside -- its top or its side -- is the one drawn there.
   (Settling on a height by repeated guesses bounces between a cliff and the
   ground behind it, and lands on the wrong block.) */
function surfaceUnder(xPix, yPix) {
  const win = state.window;
  const ground = (h) => screenToWorld(
    camera, xPix, yPix + h * camera.pixelsPerWorldUnit * Math.cos(camera.pitch),
    gfx.size.width, gfx.size.height);
  if (!win) return [...ground(0), 0];
  // Each unit of height moves the ray's ground point 1/tan(pitch) world
  // units, so this step moves it a quarter block.
  const dh = Math.max(1e-3, 0.25 * win.step * Math.tan(camera.pitch));
  for (let h = heightPerLevel(win) * win.levels; h > 0; h -= dh) {
    const [x, y] = ground(h);
    const surface = Math.max(0, surfaceHeight(state, x, y) ?? 0);
    if (surface >= h) return [x, y, surface];
  }
  const [x, y] = ground(0);
  return [x, y, Math.max(0, surfaceHeight(state, x, y) ?? 0)];
}

/* Whether something drawn stands in front of the world point (x, y, z),
   which is drawn at canvas pixel (px, py): a hill, if the terrain drawn at
   that pixel is higher ground elsewhere, or a place's model, if the view ray
   through it meets one before the point (other than `skipUid`'s own). A DOM
   mark over the map has no depth of its own, so without this it showed
   through both. On one view ray higher is nearer the camera, so terrain
   drawn at the pixel above the point's height is in front of it. */
function hiddenAt(px, py, x, y, z, skipUid = null) {
  const [sx, sy, sz] = surfaceUnder(px, py);
  if (sz > z + 0.5 && Math.hypot(sx - x, sy - y) > 1.5) return true;
  raycaster.setFromCamera(new THREE.Vector2(
    (px / gfx.size.width) * 2 - 1, -(py / gfx.size.height) * 2 + 1), gfx.camera);
  const hit = markers?.modelHit(raycaster, skipUid);
  return Boolean(hit) && hit.distance < raycaster.ray.origin.distanceTo(new THREE.Vector3(x, y, z)) - 0.5;
}

// How near a place's marker, in CSS pixels, a double-click picks the place
// rather than the ground beside it.
const POI_PICK_PX = 18;

/* The place whose marker -- its foot or its top -- is drawn nearest the
   pixel, within POI_PICK_PX, or null. */
function poiUnderPointer(xPix, yPix) {
  let best = null;
  let bestDistance = POI_PICK_PX;
  for (const [uid, anchor] of markers?.poiAnchors() ?? []) {
    for (const z of [0, anchor.topZ]) {
      const [sx, sy] = worldDeltaToScreen(
        camera, anchor.worldX - camera.targetX, anchor.worldY - camera.targetY, z);
      const distance = Math.hypot(gfx.size.width / 2 + sx - xPix, gfx.size.height / 2 + sy - yPix);
      if (distance < bestDistance) {
        best = uid;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/* A double-click on the world map sets the player walking there: to the
   edge of a place clicked on, otherwise to the ground clicked. The server
   decides the stops (game/travel.py); this only says where.
   Listened for on the stage, not the canvas: a press on a place's name tag
   is handed to the canvas, which captures the pointer, so the release lands
   on the canvas and the browser sends the double-click to the element both
   share -- the stage. A double-click on a tag walks to its place. */
let walkByClick = false;

async function travelToPointer(event) {
  if (view !== "world" || state.inPoi || session?.entering
      || pressTravel > CLICK_SLOP_PX || inFirstPerson()) return;
  const tagged = poiHud.placeAt(event.clientX, event.clientY);
  // Anything else on the stage (the compass, the prompt) is not the map.
  if (!tagged && event.target !== canvas) return;
  if (followBeforeClicks) {
    state.followPlayer = followBeforeClicks.follow;
    state.cameraOnPlayer = followBeforeClicks.onPlayer;
  }
  const rect = canvas.getBoundingClientRect();
  const xPix = event.clientX - rect.left;
  const yPix = event.clientY - rect.top;
  aimRay(event);
  const place = tagged ?? markers?.poiUnderRay(raycaster) ?? poiUnderPointer(xPix, yPix);
  // Within reach of its door, a double-click on the place (its tag or its
  // building) goes in, as Enter does, rather than walking to it.
  if (place && markers?.inEntryRadius(place, store.getState()?.location?.entry_radius)) {
    if (state.travel) stopTravel();
    await session?.enter(place);
    return;
  }
  const [x, y] = surfaceUnder(xPix, yPix);
  // A walk picked on the map leaves the camera where the player has it:
  // no snap, no zoom, no swinging round behind them.
  walkByClick = true;
  try {
    await store.travel(place ? { place } : { x, y });
  } catch (error) {
    // A refusal is said in the log by the server; only a failure is ours.
    if (!error.refused) reportFailure(`could not set off: ${error.message}`);
  } finally {
    walkByClick = false;
  }
}

function pickRoom(event) {
  if (view !== "local" && !cityMode()) return;
  if (pressTravel > CLICK_SLOP_PX) return;
  aimRay(event);
  const roomUid = rooms.pick(raycaster);
  // The arrow out of the place, clicked from the room it leads out of.
  if (roomUid === EXIT_PICK) {
    playClickSound();
    session.leave();
    return;
  }
  if (roomUid) {
    playClickSound();
    rooms.popRoom(roomUid);
    session.move(roomUid);
  }
}

/* A known room's name under the pointer, on the local map only. Skipped
   while a button is held, so dragging the camera doesn't flicker labels. */
const roomTooltip = document.getElementById("room-tooltip");
function hideRoomTooltip() {
  if (roomTooltip) roomTooltip.hidden = true;
}
function hoverRoom(event) {
  if ((view !== "local" && !cityMode()) || event.buttons) {
    hideRoomTooltip();
    canvas.style.cursor = "";
    if (rooms.hover(null)) requestDraw();
    return;
  }
  aimRay(event);
  // A pointer over somewhere a click goes, and the stair arrow it would
  // take, lit before the click rather than after.
  canvas.style.cursor = rooms.pick(raycaster) ? "pointer" : "";
  if (rooms.hover(raycaster)) requestDraw();
  if (!roomTooltip) return;
  // A person's figure under the pointer before the room it stands in: their
  // name (or "Someone" while it is not known), and "dead" for a body.
  const person = rooms.personAt(raycaster);
  const room = person ? null : rooms.roomAt(raycaster);
  if (!person && !room) { hideRoomTooltip(); return; }
  const stage = roomTooltip.offsetParent || canvas.parentElement;
  const rect = stage.getBoundingClientRect();
  if (person) {
    const name = person.name || "Someone";
    roomTooltip.textContent = person.dead ? `${name} (dead)` : name;
  } else {
    roomTooltip.textContent = room.locked ? `${room.name} (locked)` : room.name;
  }
  roomTooltip.classList.toggle("locked", Boolean(room?.locked));
  roomTooltip.hidden = false;
  // Flip to the pointer's left near the right edge, and never past either
  // edge: flipped, a long name ran off the left side of the map instead.
  const x = event.clientX - rect.left;
  const width = roomTooltip.offsetWidth;
  const flip = x + 16 + width > rect.width;
  const left = flip ? x - 12 - width : x + 16;
  roomTooltip.style.left = `${Math.max(4, Math.min(left, rect.width - width - 4))}px`;
  roomTooltip.style.top = `${event.clientY - rect.top + 14}px`;
}

/* A building under the pointer on the world map lights it and opens its
   name tag to the full card, as hovering the tag does (poi-hud.js). Skipped
   while a button is held, so a drag across the map lights nothing. */
function hoverPlace(event) {
  if (view !== "world" || state.inPoi || event.buttons || !markers || inFirstPerson()) {
    poiHud.hoverModel(null);
    return;
  }
  aimRay(event);
  poiHud.hoverModel(markers.poiUnderRay(raycaster));
}

/* Surface failures in the page itself, not just the console. A headless
   screenshot is the primary verification tool here (docs/viewer-rewrite-plan.md
   section 9) and it cannot read the console, so an error that only logs is
   an error that looks like a blank canvas. */
function reportFailure(detail) {
  console.error("viewer:", detail);
  setStatus(`ERROR: ${detail}`);
  if (statusEl) statusEl.style.color = "#ff9a7a";
}
window.addEventListener("error", (event) => {
  // The browser's note that a resize handler moved something it was
  // watching: harmless (it waits for the next frame), not a failure.
  if (/^ResizeObserver loop/.test(event.message)) return;
  reportFailure(event.message);
});
window.addEventListener("unhandledrejection", (event) => reportFailure(String(event.reason)));

/* Wipe the save back to bare terrain. Exported because the game page has no
   reset button any more -- /clear and /reset in the command box are the only
   way to it there (static/js/game/page.js), and the standalone viewer's
   button calls the same function, so there is one confirmation and one
   definition of what resetting does.

   Reloaded rather than re-synced: a clear replaces the world the whole
   viewer was built around -- the loaded rooms, the POI session, the cameras
   -- and rebuilding each of those in place is a lot of machinery for
   something whose entire point is starting from nothing.

   Returns false if the player backed out of the confirmation, so a caller
   can tell "declined" from "done" -- though when it is done, this page is
   already on its way to reloading. */
export async function clearState() {
  if (!window.confirm("Reset the save? The sheet, inventory, statuses, flags and log "
                      + "reset, and every NPC and conversation in the world is deleted.")) {
    return false;
  }
  await store.reset();
  // The page's own memory (command history, C zoom, which panels were open)
  // is part of the save too: the desktop window keeps it in the data folder
  // across launches.
  try { localStorage.clear(); } catch (_) { /* storage blocked */ }
  window.location.reload();
  return true;
}

ui = createUi({
  onSelectView: showView,
  onRotate: (radians) => { chasing = false; camera.azimuth += radians; requestDraw(); },
  onClearState: clearState,
  onRestSpan: setRestingSpan,
  onSetSpeed: (name) => store.setTimeSpeed(name).catch(
    (error) => reportFailure(`time speed failed: ${error.message}`)),
});
/* The readout repaints on the server's beat rather than the frame loop's:
   the clock is written down once a second while it runs, which is the rate a
   readout in minutes wants. The local map's light is the thing that needs
   every frame, and it takes them itself. */
worldClock.onChange((clock) => {
  ui.setClock(clock.text);
  ui.setSpeeds(store.getState()?.system?.time_speeds ?? [], clock.speed);
  // And draw, because a revision of the clock is the only thing that starts
  // the local map's cycle moving: renderLocal keeps asking for frames while
  // the world runs, but it only gets to ask if something drew a frame after
  // the player pressed play.
  requestDraw();
});
// The buttons are the system's vocabulary, which lands with the first
// snapshot -- often after the clock's first value above.
store.subscribe((mirror) => mirror?.system?.time_speeds ?? [], (speeds) => {
  ui.setSpeeds(speeds, worldClock.speed);
});
ui.setRestSpan({
  min: RESTING_SPAN_MIN, max: RESTING_SPAN_MAX, step: RESTING_SPAN_STEP, value: restingSpanUnits,
});
// The Map page's Reset (game/settings.js): C zoom back to its default.
document.addEventListener("settings-reset", (event) => {
  if (event.detail?.page !== "map") return;
  setRestingSpan(RESTING_SPAN_DEFAULT);
  ui.showRestSpan(restingSpanUnits);
});
// Hovering a place's tag lights its model on the map.
const poiHud = createPoiHud(document.getElementById("poi-hud"), {
  onHover: (uid) => { if (markers?.setHighlight(uid)) requestDraw(); },
});
const roomLabels = createRoomLabels(document.getElementById("room-labels"));
/* The names written in the rooms, switchable like the POI names. */
const roomLabelToggle = document.getElementById("room-label-toggle");
if (roomLabelToggle) {
  try { roomLabelToggle.checked = localStorage.getItem("viewer.roomLabels") !== "off"; } catch { /* default on */ }
  const applyRoomLabelToggle = () => {
    document.getElementById("room-labels")?.classList.toggle("off", !roomLabelToggle.checked);
    try { localStorage.setItem("viewer.roomLabels", roomLabelToggle.checked ? "on" : "off"); } catch { /* not kept */ }
  };
  roomLabelToggle.addEventListener("change", () => { applyRoomLabelToggle(); roomLabelToggle.blur(); });
  applyRoomLabelToggle();
}
/* The walls of the room the player is in turn red while a fight is on. */
store.subscribe((mirror) => mirror?.weather ?? null, (weather) => {
  ui.setWeather(weather);
  weatherLayer.set(weather ?? null);
  requestDraw();
});
store.subscribe((mirror) => mirror?.combat?.active === true, (fighting) => {
  rooms.setFighting(fighting, store.getState()?.local?.current_room?.uid ?? null);
  requestDraw();
});
/* The POI names and edge arrows crowd a busy map, so they can be switched
   off; the choice is kept in this browser. */
const poiToggle = document.getElementById("poi-toggle");
if (poiToggle) {
  try { poiToggle.checked = localStorage.getItem("viewer.poiLabels") !== "off"; } catch { /* default on */ }
  const applyPoiToggle = () => {
    document.getElementById("poi-hud")?.classList.toggle("off", !poiToggle.checked);
    try { localStorage.setItem("viewer.poiLabels", poiToggle.checked ? "on" : "off"); } catch { /* not kept */ }
  };
  poiToggle.addEventListener("change", () => { applyPoiToggle(); showPois(); poiToggle.blur(); });
  applyPoiToggle();
}

/* The region outlines (terrain/border-lines.js), on the same terms as the
   POI labels: on by default, switchable, kept in this browser. The overlay
   does not exist yet at this point in start-up, so the choice is held here
   and applyBorders is called again once it does. */
const borderToggle = document.getElementById("border-toggle");
function applyBorders() {
  borderLines?.setVisible(borderToggle ? borderToggle.checked : true);
  requestDraw();
}
if (borderToggle) {
  try { borderToggle.checked = localStorage.getItem("viewer.regionBorders") !== "off"; } catch { /* default on */ }
  borderToggle.addEventListener("change", () => {
    try { localStorage.setItem("viewer.regionBorders", borderToggle.checked ? "on" : "off"); } catch { /* not kept */ }
    applyBorders();
    borderToggle.blur();
  });
}
/* Walking by hand with WASD and the arrows: off by default, since a walk
   is a double-click or a typed order; a debugging switch, kept in this
   browser. With no switch on the page the keys walk, as they always did. */
/* Show only what the character has explored: the rest under cloud and its
   places hidden, as the real game's map would be. Kept in this browser. */
const exploredToggle = document.getElementById("explored-toggle");
if (exploredToggle) {
  try { exploredToggle.checked = localStorage.getItem("viewer.exploredOnly") === "on"; } catch { /* default off */ }
  const applyExplored = () => {
    exploredOnly = exploredToggle.checked;
    scene?.setFogEnabled(exploredOnly);
    showPois();
    requestDraw();
  };
  exploredToggle.addEventListener("change", () => {
    try { localStorage.setItem("viewer.exploredOnly", exploredToggle.checked ? "on" : "off"); } catch { /* not kept */ }
    applyExplored();
    exploredToggle.blur();
  });
  applyExplored();
}
/* Volumetric fog, or the flat fog sheet with it off. On by default while it
   is on trial; kept in this browser. */
const volumetricToggle = document.getElementById("volumetric-toggle");
if (volumetricToggle) {
  try { volumetricToggle.checked = localStorage.getItem("viewer.volumetricFog") !== "off"; } catch { /* default on */ }
  const applyVolumetric = () => {
    weatherLayer.setVolumetric(volumetricToggle.checked);
    requestDraw();
  };
  volumetricToggle.addEventListener("change", () => {
    try { localStorage.setItem("viewer.volumetricFog", volumetricToggle.checked ? "on" : "off"); } catch { /* not kept */ }
    applyVolumetric();
    volumetricToggle.blur();
  });
  applyVolumetric();
}
// A different character (a new one after a death, a save loaded): their map.
store.subscribe((mirror) => mirror?.player?.uid ?? null, (uid) => {
  if (uid && explored.player && uid !== explored.player) loadExplored();
});

const freeMoveToggle = document.getElementById("free-move-toggle");
if (freeMoveToggle) {
  try { freeMoveToggle.checked = localStorage.getItem("viewer.freeMovement") !== "off"; } catch { /* default on */ }
  const applyFreeMove = () => {
    state.freeMovement = freeMoveToggle.checked;
    if (!state.freeMovement) heldKeys.clear();
  };
  freeMoveToggle.addEventListener("change", () => {
    try { localStorage.setItem("viewer.freeMovement", freeMoveToggle.checked ? "on" : "off"); } catch { /* not kept */ }
    applyFreeMove();
    freeMoveToggle.blur();
  });
  applyFreeMove();
} else {
  state.freeMovement = true;
}
const groundItemHud = createGroundItemHud(document.getElementById("ground-item-hud"));
const waysideHud = createWaysideHud(document.getElementById("wayside-hud"));

setFrameCallback(frame);
// The input context reads `camera` through a getter so it always drives
// whichever view is active, rather than capturing the world camera once.
attachInput(canvas, {
  get camera() { return camera; },
  state,
  size: gfx.size,
  bounds: () => (view === "world"
    ? cityBounds() || { width: state.worldWidth, height: state.worldHeight }
    : null),
  onManualCamera: () => { cameraPan = null; },
  onManualRotate: () => { chasing = false; },
  cycleMoveSpeed,
  lowerMoveSpeed,
  /* What a zoom or a rotation should pivot on: the player, while the view is
     still theirs and they are actually on screen, and otherwise null for the
     cursor (zoom) or screen center (rotate). The on-screen test matters
     because walking with the keys moves the player without the camera
     following, and a pivot somewhere off the edge is the very swing this
     avoids. */
  cameraPivot: () => {
    if (view !== "world" || !state.cameraOnPlayer) return null;
    // Walking a city the player is the walker on its streets; their map
    // position stays at the gate they came in by.
    const [x, y, height] = cityMode()
      ? walkerAim() ?? [] : [state.player.x, state.player.y, markers?.playerHeight() ?? 0];
    if (x === undefined) return null;
    const [xPix, yPix] = worldDeltaToScreen(camera, x - camera.targetX, y - camera.targetY, height);
    if (Math.abs(xPix) > gfx.size.width / 2 || Math.abs(yPix) > gfx.size.height / 2) return null;
    return [x, y, height];
  },
  /* The terrain surface actually drawn at screen center, for orbiting:
     orbiting the z=0 point under it swings tall ground around. */
  /* The stacked building is a model to turn over, aimed at its middle
     plus any left-drag pan (aimAtBuilding): a right-drag turns it any way,
     below the ground too, and the wheel zooms without moving it. */
  orbit(spin, tilt) {
    // Through the player's eyes a right-drag turns the head: across turns,
    // up and down looks up and down.
    if (inFirstPerson()) {
      worldCamera.azimuth = (worldCamera.azimuth + spin) % (Math.PI * 2);
      firstPerson.tilt(tilt);
      return true;
    }
    if (view !== "local" || !localStacked) return false;
    localCamera.azimuth = (localCamera.azimuth + spin) % (Math.PI * 2);
    localCamera.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, localCamera.pitch + tilt));
    return true;
  },
  zoomBy(factor) {
    if (inFirstPerson()) { firstPerson.zoom(factor); return true; }
    if (view !== "local" || !localStacked) return false;
    localCamera.pixelsPerWorldUnit = Math.max(MIN_PIXELS_PER_UNIT,
      Math.min(MAX_PIXELS_PER_UNIT, localCamera.pixelsPerWorldUnit * factor));
    return true;
  },
  /* A left-drag in the stacked view slides the point the camera aims at
     across the screen, along the screen's own right and up at any angle. */
  panBy(dxPix, dyPix) {
    // Through the player's eyes a left-drag looks about too, at the same
    // rates as a right-drag (input.js): there is no map to pan.
    if (inFirstPerson()) {
      return this.orbit((dxPix / gfx.size.width) * Math.PI * 2, -(dyPix / gfx.size.height) * (Math.PI / 2));
    }
    if (view !== "local" || !localStacked) return false;
    const { azimuth, pitch, pixelsPerWorldUnit: zoom } = localCamera;
    const right = new THREE.Vector3(Math.sin(azimuth), -Math.cos(azimuth), 0);
    const up = new THREE.Vector3(-Math.sin(pitch) * Math.cos(azimuth), -Math.sin(pitch) * Math.sin(azimuth), Math.cos(pitch));
    stackPan.addScaledVector(right, -dxPix / zoom).addScaledVector(up, dyPix / zoom);
    return true;
  },
  orbitPivot: () => (view === "world"
    ? surfaceUnder(gfx.size.width / 2, gfx.size.height / 2) : null),
  /* Walking a city, the wheel zooms about the middle of the view, never the
     pointer: a zoom toward the pointer walked the view off sideways. */
  zoomCentre: () => (cityMode() ? surfaceUnder(gfx.size.width / 2, gfx.size.height / 2) : null),
  keyActions: {
    // Snap back to the player and follow them until the next drag.
    KeyC() {
      // In the local view C is the same gesture -- put the thing you care
      // about back in the middle -- aimed at the current room, and it also
      // undoes any zooming the player did while looking around.
      // It starts at the room at an angle (the isometric view); pressed
      // again without moving the camera, it shows the whole place, then the
      // top-down view, then (in a place with a floor plan) every floor
      // stacked in 3D, then goes back to the angle.
      if (view === "local") {
        const NEXT = { room: "overview", overview: "top", top: rooms.canStack ? "stack" : "room", stack: "room" };
        const next = cameraAtLastLocalC() ? NEXT[lastLocalC.mode] : "room";
        const whole = next === "overview" || next === "stack";
        setLocalStacked(next === "stack");
        const aim = next === "stack" ? frameStacked() : whole ? frameLocalOverview(next) : null;
        if (aim) {
          lastLocalC = { mode: next, ...aim, azimuth: localCamera.azimuth, pitch: localCamera.pitch };
        } else {
          frameLocalMode(whole ? "top" : next, true);
        }
        requestDraw();
        return;
      }
      if (view !== "world") return;
      // Walking a city, the player's map position stays at the gate they
      // came in by; the figure on the streets is the walker. Close on them,
      // looking along their street (restCityCamera).
      if (cityMode()) {
        restCityCamera(false);
        requestDraw();
        return;
      }
      // Inside a city's building: on the door they went in by.
      if (state.inPoi && state.playerShown) {
        restWorldCamera();
        worldCamera.pixelsPerWorldUnit = CITY_ZOOM.start;
        const { x, y } = state.playerShown;
        centerOn(worldCamera, x, y, windowHeight(state.window, x, y) ?? 0);
        state.cameraOnPlayer = true;
        requestDraw();
        return;
      }
      snapToPlayer(SNAP_SPAN);
    },
    // While walking, Enter and Escape both stop: the player stops at a
    // place's edge first and presses Enter again to go in.
    Enter() {
      // Walking a city's streets: through the door stood at, or out the gate.
      if ((view === "local" || cityMode()) && rooms.cityWalk) {
        const door = rooms.cityWalk.doorNear();
        if (door) session.move(door.room);
        else if (rooms.cityWalk.gateNear()) session.leave();
        return;
      }
      if (view !== "world") return;
      if (state.travel) stopTravel();
      else if (session?.nearest) session.enter(session.nearest.uid);
    },
    // Leaving only while the map itself has focus: an Escape that closes the
    // chat menu or the saves list must not also walk the player out of the room.
    Escape() {
      if (session?.cancelEntry()) return;
      if (view === "world" && state.travel) stopTravel();
      else if (state.inPoi && document.activeElement === canvas) session.leave();
    },
  },
});
canvas.addEventListener("click", pickRoom);
canvas.parentElement.addEventListener("dblclick", travelToPointer);
// Walking a city, a double-click on a building walks the player to its door.
canvas.addEventListener("dblclick", (event) => {
  const city = rooms.cityWalk;
  if (!cityMode() || !city || pressTravel > CLICK_SLOP_PX) return;
  aimRay(event);
  if (city.walkToDoorUnder(raycaster)) requestDraw();
});
canvas.addEventListener("pointermove", hoverRoom);
canvas.addEventListener("pointermove", hoverPlace);
canvas.addEventListener("pointerleave", () => {
  poiHud.hoverModel(null);
  hideRoomTooltip();
  canvas.style.cursor = "";
  if (rooms.hover(null)) requestDraw();
});
watchContext(gfx, { onLost: () => reportFailure("WebGL context lost"), onRestored: requestDraw });

window.__viewer = {
  ready, setCamera, state, camera: () => camera, gfx, frames: 0,
  // The first-person eye (core/first-person.js) and its switch, for tools.
  firstPerson: () => firstPerson, setFirstPerson,
  // The city scene while walking a grid city's streets, for tools that
  // drive the viewer headless (walk, doorNear, walker).
  cityWalk: () => rooms.cityWalk,
  // Draw one frame RIGHT NOW, rather than asking for one.
  //
  // For tools/viewer_shots.py, and it exists because requestAnimationFrame is
  // not dependable in headless Chrome: with no visible surface, a page that
  // draws on demand can sit forever with a requested frame that never
  // arrives, so a screenshot taken after moving the camera photographs the
  // view from before the move. The screenshot tool used to work around that
  // by reloading the whole page for every camera angle, which is why a
  // rotation sweep took minutes.
  //
  // Deliberately the same `frame` the render loop calls, not a second drawing
  // path: a tool that photographs something the game never draws is worse
  // than no tool.
  redraw() { frame(performance.now()); return this.frames; },
  // Live vertical-exaggeration tuning: __viewer.setVerticalScale(6) then
  // redraw, without a reload or a regeneration.
  getVerticalScale,
  setVerticalScale(value) {
    setVerticalScale(value);
    if (state.window) scene.setWindow(state.window);
    requestDraw();
  },
  groundRadius: () => groundRadius(camera, gfx.size.width, gfx.size.height),
  cloudBlocks: () => scene?.cloudBlocks() ?? 0,
  detail: () => scene?.detail() ?? null,
  borderSegments: () => borderLines?.segmentCount() ?? 0,
};

/* The public handle other page scripts use. Generation replaces the saved
   map wholesale, so the only sane response is to re-read the metadata and
   re-fetch the terrain -- the old window describes a world that no longer
   exists. */
window.VoxelWorldViewer = {
  async reload() {
    state.window = null;
    await boot();
  },
};

boot().catch((error) => {
  console.error("viewer boot failed:", error);
  setStatus("VoxelWorld world unavailable");
  resolveReady(false);
});
