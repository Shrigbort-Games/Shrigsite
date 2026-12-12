// Living world hero: wires the sim worker, the renderer, drag-to-rotate and
// the timescale control. Mount: <div data-world> with a <canvas> inside, and
// optional [data-world-speed] buttons and [data-world-clock] readout.
import { createRenderer } from "./render.js";

const SPEEDS = { pause: 0, "1": 4, "4": 16, "16": 64, "64": 256 }; // sim steps per second
const TIERS = [
  { scale: 1.0, vox: 1 / 340, steps: 220 },
  { scale: 0.85, vox: 1 / 320, steps: 190 },
  { scale: 0.7, vox: 1 / 290, steps: 160 },
  { scale: 0.55, vox: 1 / 250, steps: 130 },
  { scale: 0.45, vox: 1 / 210, steps: 100 },
];

export function mountWorld(root) {
  const canvas = root.querySelector("canvas");
  const renderer = createRenderer(canvas);
  if (!renderer) { root.classList.add("world-fallback"); return; }

  const q = new URLSearchParams(location.search);
  const debug = q.has("debug");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let tier = coarse ? 2 : 1;
  let speedKey = reduced ? "pause" : "1";

  const worker = new Worker(new URL("./sim.worker.js", import.meta.url), { type: "module" });
  const N = coarse ? 64 : 80;
  worker.postMessage({ type: "init", seed: q.has("seed") ? +q.get("seed") : (Math.random() * 2 ** 31) | 0, N, stepsPerSec: SPEEDS[speedKey] });
  let stats = null, visible = true;
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type !== "frame") return;
    renderer.upload(m);
    stats = m;
    worker.postMessage({ type: "return", a: m.a, b: m.b }, [m.a.buffer, m.b.buffer]);
    root.classList.add("world-ready");
  };

  // Timescale buttons.
  const buttons = [...root.querySelectorAll("[data-world-speed]")];
  const clock = root.querySelector("[data-world-clock]");
  function setSpeed(k) {
    speedKey = k;
    worker.postMessage({ type: "speed", stepsPerSec: visible ? SPEEDS[k] : 0 });
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.worldSpeed === k));
  }
  for (const b of buttons) b.addEventListener("click", () => setSpeed(b.dataset.worldSpeed));
  setSpeed(speedKey);

  // Rotation: one-finger / mouse drag with inertia; pinch (two fingers, or
  // a trackpad pinch) zooms. Slow spin when left alone.
  let yaw = 0.6, pitch = 0.32, vYaw = 0, vPitch = 0, idleAt = 0, zoom = 1, zoomTarget = 1;
  const pts = new Map();
  let pinchD = 0;
  const dragging = () => pts.size > 0;
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener("pointerdown", (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    vYaw = vPitch = 0;
    if (pts.size === 2) pinchD = spread();
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size >= 2) {
      p.x = e.clientX; p.y = e.clientY;
      const d = spread();
      if (pinchD > 0) zoomTarget = clamp(zoomTarget * d / pinchD, 1, 5);
      pinchD = d;
      return;
    }
    const k = 4 / canvas.clientHeight / zoom;
    const dx = (e.clientX - p.x) * k, dy = (e.clientY - p.y) * k;
    p.x = e.clientX; p.y = e.clientY;
    yaw += dx; pitch = clamp(pitch + dy, -1.4, 1.4);
    vYaw = dx * 60; vPitch = dy * 60;
  });
  const end = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinchD = 0;
    if (pts.size === 1) vYaw = vPitch = 0;
    idleAt = performance.now();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  // Trackpad pinch arrives as ctrl+wheel (Chrome, Firefox, Edge) or as
  // gesture events (Safari). A plain wheel still scrolls the page.
  canvas.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomTarget = clamp(zoomTarget * Math.exp(-e.deltaY * 0.01), 1, 5);
  }, { passive: false });
  let gestureStart = 1;
  canvas.addEventListener("gesturestart", (e) => { e.preventDefault(); gestureStart = zoomTarget; });
  canvas.addEventListener("gesturechange", (e) => { e.preventDefault(); zoomTarget = clamp(gestureStart * e.scale, 1, 5); });
  canvas.addEventListener("dblclick", () => { zoomTarget = zoomTarget > 1.5 ? 1 : 2.5; });

  // Pause everything when the hero is off screen or the tab is hidden.
  let raf = 0;
  const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting && !document.hidden; resume(); });
  io.observe(canvas);
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; resume(); });
  function resume() {
    worker.postMessage({ type: "speed", stepsPerSec: visible ? SPEEDS[speedKey] : 0 });
    if (visible && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  let last = performance.now(), ema = 16, cooldown = 0, cloudT = 0, t0 = last;
  const dbg = debug ? Object.assign(document.createElement("pre"), { className: "world-debug" }) : null;
  if (dbg) root.appendChild(dbg);

  function frame(now) {
    raf = 0;
    if (!visible) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    // Adaptive quality from frame time.
    ema += (dt * 1000 - ema) * 0.05;
    if (now > cooldown) {
      if (ema > 26 && tier < TIERS.length - 1) { tier++; cooldown = now + 1500; }
      else if (ema < 14 && tier > 0) { tier--; cooldown = now + 4000; }
    }
    const T = TIERS[tier];
    resize(canvas, T.scale);

    zoom += (zoomTarget - zoom) * Math.min(1, dt * 10);
    if (!dragging()) {
      yaw += vYaw * dt; pitch = clamp(pitch + vPitch * dt, -1.4, 1.4);
      vYaw *= Math.pow(0.04, dt); vPitch *= Math.pow(0.04, dt);
      if (now - idleAt > 1500) yaw += dt * (reduced ? 0.02 : 0.06) / zoom;
    }
    cloudT += dt * (speedKey === "pause" ? 0.15 : 1);

    if (renderer.ready()) {
      const R = rotation(yaw, pitch);
      const sunV = norm([-0.55, 0.42, 0.72]);
      const sun = mulT(R, sunV);
      const aspect = canvas.width / canvas.height;
      const wide = aspect > 1.15;
      // Planet radius in screen units: 0.526 / lens (camera at 3.2, focal 1.6).
      const lens = 0.526 / ((wide ? 0.62 : Math.min(0.5, 0.72 * aspect)) * zoom);
      const centre = 1 - Math.min(1, (zoom - 1) / 1.2);
      renderer.draw({
        vox: T.vox, steps: T.steps, time: (now - t0) / 1000, cloudT, zoom: lens, clouds: q.get("clouds") !== "0",
        invRot: R.flat(), sun, offset: wide ? [0.34 * centre, 0] : [0, -0.12 * centre],
      });
    }

    if (clock && stats) clock.textContent = formatYears(stats.years);
    if (dbg && stats) dbg.textContent = `${ema.toFixed(1)} ms  tier ${tier}  ${canvas.width}×${canvas.height}\nstep ${stats.step}  land ${(stats.landFrac * 100).toFixed(0)}%  ice ${(stats.iceFrac * 100).toFixed(1)}%  sea ${(stats.sea * 1000).toFixed(0)} m`;
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
}

function resize(canvas, scale) {
  const dpr = Math.min(devicePixelRatio || 1, 2) * scale;
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

// Planet -> view rotation, row-major 3×3. Passing it row-major to a
// column-major uniform hands the shader its transpose (view -> planet).
function rotation(yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // Rx(pitch) · Ry(yaw)
  return [
    [cy, 0, sy],
    [sp * sy, cp, -sp * cy],
    [-cp * sy, sp, cp * cy],
  ];
}

function mulT(R, v) {
  return [0, 1, 2].map((c) => R[0][c] * v[0] + R[1][c] * v[1] + R[2][c] * v[2]);
}

function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

export function formatYears(y) {
  if (y >= 1e9) return `${(y / 1e9).toFixed(2)} billion years`;
  return `${Math.round(y / 1e6)} million years`;
}
