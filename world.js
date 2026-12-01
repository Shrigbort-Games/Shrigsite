/* The World section: AOS2's own world viewer, live, over a small piece of a
   generated world: its terrain, a city and the places around it, and that
   world's weather.

   Everything under ./game/ is copied verbatim from AOS2 (tools/export_world.py):
   the terrain scene, clouds, region borders, weather, the POI models
   (markers.js) and the pads they stand on, the coarse-pixel renderer and the
   camera maths. This file only does what the game's main.js does for them,
   minus the server: load the snapshot, build the scene, pose the camera,
   draw. Input is its own, so the mouse wheel only zooms after a click and
   never steals the page's scroll. */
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
import { digPads } from "./game/viewer/terrain/pads.js";
import { createMarkers, POI_WORLD_SPAN } from "./game/viewer/markers/markers.js";
import { createWeatherLayer } from "./game/viewer/weather-layer.js";
import { tealFilter, TEAL_STRENGTH } from "./game/viewer/terrain/terrain.glsl.js";
import { daylightTint } from "./game/viewer/local/daylight.js";
import { Vector3 } from "./game/vendor/three/three.module.min.js";

// The game's teal look lights the map as at this hour (main.js TEAL_HOUR);
// in full colour, noon, where the game's daylight tint is exactly neutral.
const TEAL_HOUR = 20.75;
const DAY_HOUR = 12;
const FPS = 30;
// The game's resting view (main.js restWorldCamera): level azimuth, the
// raised REST_PITCH, RESTING_SPAN_DEFAULT world units across. C (SNAP_SPAN)
// comes in closer.
// The site opens wider than the game's 256 and turned, so the places
// round the city are in frame with it; C is the game's pose exactly.
const OPENING_SPAN = 720;
const OPENING_AZIMUTH = 315;
// World units the opening view looks past the city's middle: toward the
// sanctuary and the passage north of it.
const OPENING_SHIFT = [0, -100];
const SNAP_SPAN = 32;
// main.js POI_PAD_SPAN: a model plus a yard round it.
const POI_PAD_SPAN = POI_WORLD_SPAN + 3;
const deg = (d) => (d * Math.PI) / 180;

/* markers.js asks the game server for each place's model; here they are
   files beside the snapshot. Only that one URL is redirected. */
function serveModelsFrom(base) {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input?.url;
    const match = url && /^\/api\/poi\/([^/]+)\/model$/.exec(url);
    return realFetch(match ? `${base}/poi/${match[1]}.json` : input, init);
  };
}

async function loadSnapshot(base) {
  const json = (name) => fetch(`${base}/${name}`).then((r) => {
    if (!r.ok) throw new Error(`${name} ${r.status}`);
    return r.json();
  });
  const [map, places, packed] = await Promise.all([
    json("map.json"),
    json("pois.json").catch(() => ({ pois: [] })),
    fetch(`${base}/terrain.bin.gz`).then((r) => { if (!r.ok) throw new Error(`terrain ${r.status}`); return r.arrayBuffer(); }),
  ]);
  // A host may already have undone the gzip in transit; only inflate real gzip.
  let bytes = new Uint8Array(packed);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return { map, pois: places.pois || [], bytes };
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

/* How the coarse picture reaches the screen. "game": exactly as the game
   draws it, chunky pixels by nearest neighbour. "smooth": the same picture
   enlarged smoothly, as the game's CRT window softens it. "fine": drawn at
   the screen's own resolution, no coarse pixels at all. */
function pictureScale(look, gfx, camera, win) {
  if (look === "fine") return Math.min(2, window.devicePixelRatio || 1);
  return pixelScaleFor(camera.pixelsPerWorldUnit * win.step, gfx.pixelScale);
}

export async function startWorld(canvas, { base = "/game/world", tinted = false, look = "fine", onReady } = {}) {
  serveModelsFrom(base);
  const { map, pois, bytes } = await loadSnapshot(base);
  const gfx = createGfx(canvas, () => requestDraw());
  const win = await buildWindow(map, bytes);

  // The places, and the pads they stand on, dug before the terrain is built
  // (main.js digPoiPads).
  digPads(win, pois, win.waterLut, { span: POI_PAD_SPAN });
  const scene = createTerrainScene(
    createPaletteTexture(map.palette_names, map.palette, map.water_names, map.surfaces),
    map.palette.ocean, map.palette_names.indexOf("ocean"));
  scene.setWindow(win);

  // markers.js reads the window, the places and the player from one state
  // object; there is no player here, so theirs stands off the map, unseen.
  const state = { window: win, pois, player: { x: -1e6, y: -1e6 } };
  const camera = createCamera(...(map.focus || [win.worldWidth / 2, win.worldHeight / 2]));
  const markers = createMarkers(state, camera);
  markers.prefetchModels(pois);
  markers.rebuildPois();

  /* The game's teal filter switch (main.js attachTealToggle): the map washed
     toward teal under its evening light, or its own colours at noon. */
  function setTinted(on) {
    tealFilter.value = on ? TEAL_STRENGTH : 0;
    const tint = daylightTint(on ? TEAL_HOUR : DAY_HOUR);
    scene.setDaylight(tint);
    markers.setDaylight(tint);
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

  /* A pose of the game's, centred on the city (the site's stand-in for the
     player): the resting view the game opens at, or C's closer one. */
  const focus = map.focus || [win.worldWidth / 2, win.worldHeight / 2];
  function rest(span, azimuth = Math.PI / 4) {
    camera.azimuth = azimuth;
    camera.pitch = REST_PITCH;
    camera.pixelsPerWorldUnit = gfx.size.width / span;
    [camera.targetX, camera.targetY] = focus;
    requestDraw();
  }
  /* The game's C (main.js snapToPlayer(SNAP_SPAN) -> restWorldCamera): the
     resting angle, SNAP_SPAN across or the current view if already closer. */
  function pressC() {
    rest(Math.min(gfx.size.width / camera.pixelsPerWorldUnit, SNAP_SPAN));
  }
  rest(OPENING_SPAN, deg(OPENING_AZIMUTH));
  camera.targetX += OPENING_SHIFT[0];
  camera.targetY += OPENING_SHIFT[1];

  /* Each place's name over its model, the way the game's HUD tags stand on
     the models (markers.poiAnchors). Plain HTML over the canvas. */
  const tagLayer = document.createElement("div");
  tagLayer.className = "world-tags";
  canvas.parentElement.appendChild(tagLayer);
  const tags = new Map(pois.filter((poi) => poi.name).map((poi) => {
    const tag = document.createElement("span");
    tag.className = poi.large ? "world-tag large" : "world-tag";
    tag.textContent = poi.name;
    tagLayer.appendChild(tag);
    return [poi.uid, tag];
  }));
  const point = new Vector3();
  function placeTags() {
    const anchors = markers.poiAnchors();
    const { width, height } = gfx.size;
    for (const [uid, tag] of tags) {
      const anchor = anchors.get(uid);
      if (!anchor || (anchor.opacity ?? 1) < 0.5) { tag.hidden = true; continue; }
      point.set(anchor.worldX, anchor.worldY, anchor.topZ).project(gfx.camera);
      const x = (point.x + 1) / 2 * width, y = (1 - point.y) / 2 * height;
      const off = x < 0 || y < 0 || x > width || y > height || point.z > 1;
      tag.hidden = off;
      if (!off) tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, calc(-100% - 6px))`;
    }
  }

  let visible = true;
  let timer = 0;
  function frame(now) {
    clearTimeout(timer);
    keepInside();
    clampTarget(camera, win.worldWidth, win.worldHeight);

    gfx.setPixelScale(pictureScale(look, gfx, camera, win));
    gfx.renderer.setClearColor(BACKGROUND, 1);
    gfx.beginFrame();
    const [targetX, targetY, offsetX, offsetY] = snapToPixels(camera, 1 / gfx.pixelScale);
    applyTo({ ...camera, targetX, targetY }, gfx.camera, gfx.drawSize.width, gfx.drawSize.height);
    scene.setDetail(camera.pixelsPerWorldUnit * win.step * gfx.pixelScale);
    // Every model stands on the copy of the ground being drawn (main.js).
    markers.setGroundWindow?.(scene.drawnWindow?.());
    scene.render(gfx.renderer, gfx.camera);
    borders.render(gfx.renderer, gfx.camera, gfx.drawSize);
    markers.update();
    gfx.renderer.render(markers.scene, gfx.camera);
    weather.render({
      renderer: gfx.renderer, camera: gfx.camera, view: camera, drawSize: gfx.drawSize,
      win, roofs: markers.roofs, explored: null, heightAt, seconds: now / 1000, pixelScale: gfx.pixelScale,
    });
    gfx.endFrame(offsetX, offsetY, look === "smooth");
    applyTo(camera, gfx.camera, gfx.size.width, gfx.size.height);
    placeTags();

    // Falling weather keeps the map drawing (main.js WEATHER_FPS); a still
    // sky draws only when something asks.
    if (visible && weather.active()) timer = setTimeout(requestDraw, 1000 / FPS);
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
    requestDraw();
  });
  const release = (e) => { pointers.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => { engaged = false; canvas.classList.remove("engaged"); });
  canvas.addEventListener("wheel", (e) => {
    if (!engaged) return;
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  function zoom(factor) {
    const [low, high] = zoomLimits();
    camera.pixelsPerWorldUnit = Math.max(low, Math.min(high, camera.pixelsPerWorldUnit * factor));
    requestDraw();
  }

  // C while the map is on screen, but never Ctrl/Cmd+C (copy) or typing.
  addEventListener("keydown", (e) => {
    if (e.code !== "KeyC" || e.ctrlKey || e.metaKey || e.altKey || !visible) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    pressC();
  });

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) requestDraw();
  }).observe(canvas);

  // For checking the framing from a headless browser.
  window.__world = { camera, markers, tags, focus, rest, requestDraw };
  requestDraw();
  onReady?.({ pressC, setTinted });
}
