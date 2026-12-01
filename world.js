/* The World section: AOS2's own world viewer, live, over a small piece of a
   generated world, with that world's weather.

   Everything under ./game/ is copied verbatim from AOS2 (tools/export_world.py):
   the terrain scene, clouds, region borders, weather, the coarse-pixel
   renderer and the camera maths. This file only does what the game's
   main.js does for them, minus the server: load the snapshot, build the
   scene, pose the camera, draw. Input is its own, so the mouse wheel only
   zooms after a click and never steals the page's scroll. */
import { createGfx, BACKGROUND, pixelScaleFor } from "./game/viewer/core/gfx.js";
import {
  createCamera, applyTo, snapToPixels, clampTarget, screenDeltaToWorld,
  MIN_PITCH, MAX_PITCH, REST_PITCH,
} from "./game/viewer/core/camera.js";
import { setFrameCallback, requestDraw } from "./game/viewer/core/frame.js";
import { createTerrainScene } from "./game/viewer/terrain/terrain.scene.js";
import { createPaletteTexture, biomeLuts } from "./game/viewer/terrain/textures.js";
import { levelizeAsync } from "./game/viewer/terrain/levelize-client.js";
import { levelsFor, heightPerLevel } from "./game/viewer/core/vertical-scale.js";
import { createBorderLines } from "./game/viewer/terrain/border-lines.js";
import { regionBoundarySegments } from "./game/viewer/terrain/borders.js";
import { createWeatherLayer } from "./game/viewer/weather-layer.js";
import { tealFilter, TEAL_STRENGTH } from "./game/viewer/terrain/terrain.glsl.js";
import { daylightTint } from "./game/viewer/local/daylight.js";

// The game's teal look lights the map as at this hour (main.js TEAL_HOUR);
// in full colour, noon, where the game's daylight tint is exactly neutral.
const TEAL_HOUR = 20.75;
const DAY_HOUR = 12;
const FPS = 30;
const ORBIT = 0.05;          // radians a second while nobody is touching it
const IDLE_MS = 5000;        // how long after a touch the orbit resumes
const deg = (d) => (d * Math.PI) / 180;

async function loadSnapshot(base) {
  const [map, packed] = await Promise.all([
    fetch(`${base}/map.json`).then((r) => { if (!r.ok) throw new Error(`map.json ${r.status}`); return r.json(); }),
    fetch(`${base}/terrain.bin.gz`).then((r) => { if (!r.ok) throw new Error(`terrain ${r.status}`); return r.arrayBuffer(); }),
  ]);
  // A host may already have undone the gzip in transit; only inflate real gzip.
  let bytes = new Uint8Array(packed);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return { map, bytes };
}

async function buildWindow(map, bytes) {
  const { width, height, step } = map.window;
  const count = width * height;
  const elevation = bytes.slice(0, count);
  const biome = bytes.slice(count, count * 2);
  const region = bytes.slice(count * 2, count * 3);
  const { waterLut, seaLevelLut } = biomeLuts(map.palette_names, map.water_names, map.sea_level_names);
  const peakHeight = map.peak_height ?? null;
  const isoHeight = levelsFor(map.iso_height, peakHeight);
  const decoded = await levelizeAsync({
    elevation, biome, region: region.slice(), width, height, waterLut, seaLevelLut, isoHeight,
  });
  // The same object window-loader.js hands the game, drawn at the origin:
  // the piece is a small world of its own.
  return {
    level: decoded.level, smooth: decoded.smooth, biome: decoded.biome, region, waterLut,
    levels: decoded.levels, isoHeight, width, height, originX: 0, originY: 0, step,
    worldWidth: width * step, worldHeight: height * step, peakHeight,
  };
}

export async function startWorld(canvas, { base = "/game/world", tinted = false, onReady } = {}) {
  const { map, bytes } = await loadSnapshot(base);
  const gfx = createGfx(canvas, () => requestDraw());
  const win = await buildWindow(map, bytes);

  const scene = createTerrainScene(
    createPaletteTexture(map.palette_names, map.palette, map.water_names, map.surfaces),
    map.palette.ocean, map.palette_names.indexOf("ocean"));
  scene.setWindow(win);
  /* The game's teal filter switch (main.js attachTealToggle): the map washed
     toward teal under its evening light, or its own colours at noon. */
  function setTinted(on) {
    tealFilter.value = on ? TEAL_STRENGTH : 0;
    scene.setDaylight(daylightTint(on ? TEAL_HOUR : DAY_HOUR));
    requestDraw();
  }
  setTinted(tinted);
  const borders = createBorderLines();
  borders.setWindow(win, regionBoundarySegments(win.region, win.level, win.width, win.height));
  const weather = createWeatherLayer();
  weather.set(map.weather);

  const perLevel = heightPerLevel(win);
  const heightAt = (x, y) => {
    const cx = Math.floor(x / win.step), cy = Math.floor(y / win.step);
    if (cx < 0 || cy < 0 || cx >= win.width || cy >= win.height) return 0;
    return win.level[cy * win.width + cx] * perLevel;
  };

  // The view the capture used: low over the hills, fog on one side, snow on the other.
  const camera = createCamera(win.worldWidth / 2, win.worldHeight / 2);
  camera.azimuth = deg(30);
  camera.pitch = deg(25);
  camera.pixelsPerWorldUnit = gfx.size.width / 560;

  // This is a piece cut from a larger world, so its edge is a cliff the game
  // never shows there. Keep the ground in view inside it: the view's ground
  // footprint (wider the lower the camera tilts) plus how far the target has
  // been panned must stay MARGIN short of the edge, at any azimuth.
  const MARGIN = 150;
  const PITCH_RANGE = [deg(20), deg(70)];
  const reach = win.worldWidth / 2 - MARGIN;
  const footprint = (ppu) => Math.hypot(gfx.size.width / 2, gfx.size.height / (2 * Math.sin(camera.pitch))) / ppu;
  // Closest zoom: the game's RESTING_SPAN_MIN, a view 12 world units across.
  const zoomLimits = () => [footprint(1) / (reach * 0.9), gfx.size.width / 12];
  function keepInside() {
    camera.pitch = Math.max(PITCH_RANGE[0], Math.min(PITCH_RANGE[1], camera.pitch));
    const [low, high] = zoomLimits();
    camera.pixelsPerWorldUnit = Math.max(low, Math.min(high, camera.pixelsPerWorldUnit));
    const room = Math.max(0, reach - footprint(camera.pixelsPerWorldUnit));
    const cx = win.worldWidth / 2, cy = win.worldHeight / 2;
    const dx = camera.targetX - cx, dy = camera.targetY - cy, off = Math.hypot(dx, dy);
    if (off > room) {
      camera.targetX = cx + (dx / off) * room;
      camera.targetY = cy + (dy / off) * room;
    }
  }

  let lastTouch = -Infinity;
  let visible = true;
  let last = performance.now();
  let timer = 0;
  // After C the camera rests where C put it, as in the game, until the next drag.
  let resting = false;
  const touched = () => { lastTouch = performance.now(); resting = false; };

  /* The game's C on the world map (main.js snapToPlayer(SNAP_SPAN) ->
     restWorldCamera): level azimuth, the raised REST_PITCH, and a view
     SNAP_SPAN world units across -- or the current one if it is already
     closer than that. Centred on the middle of the piece, which stands in
     for the player the site has none of. */
  const SNAP_SPAN = 32;
  function pressC() {
    const span = Math.min(gfx.size.width / camera.pixelsPerWorldUnit, SNAP_SPAN);
    camera.azimuth = Math.PI / 4;
    camera.pitch = REST_PITCH;
    camera.pixelsPerWorldUnit = gfx.size.width / span;
    camera.targetX = win.worldWidth / 2;
    camera.targetY = win.worldHeight / 2;
    resting = true;
    requestDraw();
  }

  function frame(now) {
    clearTimeout(timer);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!resting && now - lastTouch > IDLE_MS) camera.azimuth += ORBIT * dt;
    keepInside();
    clampTarget(camera, win.worldWidth, win.worldHeight);

    gfx.setPixelScale(pixelScaleFor(camera.pixelsPerWorldUnit * win.step, gfx.pixelScale));
    gfx.renderer.setClearColor(BACKGROUND, 1);
    gfx.beginFrame();
    const [targetX, targetY, offsetX, offsetY] = snapToPixels(camera, 1 / gfx.pixelScale);
    applyTo({ ...camera, targetX, targetY }, gfx.camera, gfx.drawSize.width, gfx.drawSize.height);
    scene.setDetail(camera.pixelsPerWorldUnit * win.step * gfx.pixelScale);
    scene.render(gfx.renderer, gfx.camera);
    borders.render(gfx.renderer, gfx.camera, gfx.drawSize);
    weather.render({
      renderer: gfx.renderer, camera: gfx.camera, view: camera, drawSize: gfx.drawSize,
      win, roofs: [], explored: null, heightAt, seconds: now / 1000, pixelScale: gfx.pixelScale,
    });
    gfx.endFrame(offsetX, offsetY);
    applyTo(camera, gfx.camera, gfx.size.width, gfx.size.height);

    if (visible) timer = setTimeout(requestDraw, 1000 / FPS);
  }
  setFrameCallback(frame);

  // ---- input: drag to orbit and tilt, right/shift-drag to pan, wheel zooms
  // only once the map has been clicked, two fingers pinch.
  let engaged = false;
  const pointers = new Map();
  let pinch = 0;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    engaged = true;
    canvas.classList.add("engaged");
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey });
    touched();
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) zoom(d / pinch);
      pinch = d;
    } else if (p.pan) {
      const [wx, wy] = screenDeltaToWorld(camera, -dx, -dy);
      camera.targetX += wx; camera.targetY += wy;
    } else {
      camera.azimuth -= dx * 0.008;
      if (e.pointerType !== "touch") {
        camera.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, camera.pitch + dy * 0.006));
      }
    }
    touched();
  });
  const release = (e) => { pointers.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => { engaged = false; canvas.classList.remove("engaged"); });
  canvas.addEventListener("wheel", (e) => {
    if (!engaged) return;
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * 0.0015));
    touched();
  }, { passive: false });
  function zoom(factor) {
    const [low, high] = zoomLimits();
    camera.pixelsPerWorldUnit = Math.max(low, Math.min(high, camera.pixelsPerWorldUnit * factor));
  }

  // C while the map is on screen, but never Ctrl/Cmd+C (copy) or typing.
  addEventListener("keydown", (e) => {
    if (e.code !== "KeyC" || e.ctrlKey || e.metaKey || e.altKey || !visible) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    pressC();
  });

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) { last = performance.now(); requestDraw(); }
  }).observe(canvas);

  requestDraw();
  onReady?.({ pressC, setTinted });
}
