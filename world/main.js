// Living world hero: wires the sim worker, the renderer, drag-to-rotate and
// the timescale control. Mount: <div data-world> with a <canvas> inside, and
// optional [data-world-speed] buttons and [data-world-clock] readout, and a
// [data-world-strike] key that fires a missile (strike.js).
import { createRenderer } from "./render.js";
import { createStrike } from "./strike.js";

const SPEEDS = { pause: 0, "1": 0.5, "4": 2, "16": 8 }; // sim steps per second (1 step = 1 Myr); labels are relative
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
  if (!renderer) {
    // No WebGL2: show the still poster, fetched only now so other visitors
    // never download it.
    root.classList.add("world-fallback");
    const img = root.querySelector(".world-poster");
    if (img && img.dataset.src) img.src = img.dataset.src;
    return;
  }

  const q = new URLSearchParams(location.search);
  const debug = q.has("debug");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let tier = coarse ? 2 : 1;
  let speedKey = reduced ? "pause" : "1";

  const worker = new Worker(new URL("./sim.worker.js", import.meta.url), { type: "module" });
  const N = coarse ? 64 : 80;
  worker.postMessage({ type: "init", seed: q.has("seed") ? +q.get("seed") : (Math.random() * 2 ** 31) | 0, N, stepsPerSec: SPEEDS[speedKey] });
  let stats = null, visible = true, revealAt = 0, landTop = 0;
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type !== "frame") return;
    renderer.upload(m);
    stats = m;
    // Ease the colour scale toward the land's current height range, never
    // so short that lowland noise fills the whole spectrum.
    const top = Math.max(2.2, m.landTop ?? 4.4);
    landTop = landTop ? landTop + (top - landTop) * 0.15 : top;
    if (readout) readout.innerHTML = readoutHTML(m);
    worker.postMessage({ type: "return", a: m.a, b: m.b, c: m.c, d: m.d }, [m.a.buffer, m.b.buffer, m.c.buffer, m.d.buffer]);
    if (!revealAt) revealAt = performance.now();
    root.classList.add("world-ready");
  };

  // Timescale buttons.
  const buttons = [...root.querySelectorAll("[data-world-speed]")];
  const clock = root.querySelector("[data-world-clock]");
  const readout = root.querySelector("[data-world-readout]");
  // Two buttons: play/pause, and a fast-forward that cycles 1x -> 4x -> 16x
  // and back, showing one, two or three triangles.
  const CYCLE = ["1", "4", "16"];
  // Icons are drawn on a pixel grid (2 screen px a cell), like the readout's
  // dot-matrix type; each key carries a small caption under its icon.
  const tri = (n) => {
    let d = "";
    for (let k = 0; k < n; k++) for (let r = 0; r < 7; r++) d += `M${k * 5} ${r}h${4 - Math.abs(r - 3)}v1h-${4 - Math.abs(r - 3)}z`;
    return `<svg viewBox="0 0 ${n * 5 - 1} 7" style="width:${(n * 5 - 1) * 2}px" aria-hidden="true"><path d="${d}"/></svg>`;
  };
  const PAUSE = `<svg viewBox="0 0 7 7" style="width:14px" aria-hidden="true"><path d="M1 0h2v7H1zM4 0h2v7H4z"/></svg>`;
  const cap = (t) => `<span class="cap">${t}</span>`;
  let resumeKey = speedKey === "pause" ? "1" : speedKey;
  const pauseBtn = buttons.find((b) => b.dataset.worldSpeed === "pause");
  const fastBtn = buttons.find((b) => b.dataset.worldSpeed === "cycle");
  function setSpeed(k) {
    if (k !== "pause") resumeKey = k;
    speedKey = k;
    worker.postMessage({ type: "speed", stepsPerSec: visible ? SPEEDS[k] : 0 });
    if (fastBtn) {
      fastBtn.innerHTML = tri(CYCLE.indexOf(resumeKey) + 1) + cap(`${resumeKey}X`);
      fastBtn.setAttribute("aria-label", `Speed ${resumeKey}x, click for ${CYCLE[(CYCLE.indexOf(resumeKey) + 1) % CYCLE.length]}x`);
    }
    if (pauseBtn) {
      const paused = k === "pause";
      pauseBtn.innerHTML = paused ? tri(1) + cap("PLAY") : PAUSE + cap("PAUSE");
      pauseBtn.setAttribute("aria-label", paused ? "Play" : "Pause");
      pauseBtn.setAttribute("aria-pressed", String(paused));
    }
  }
  pauseBtn?.addEventListener("click", () => setSpeed(speedKey === "pause" ? resumeKey : "pause"));
  // Going faster also un-pauses.
  fastBtn?.addEventListener("click", () => setSpeed(CYCLE[(CYCLE.indexOf(resumeKey) + 1) % CYCLE.length]));
  setSpeed(speedKey);


  // Plate view: a heat map of the tectonics (the worker only builds that
  // atlas while it's shown).
  let plates = false;
  const platesBtn = root.querySelector("[data-world-plates]");
  platesBtn?.addEventListener("click", () => {
    plates = !plates;
    platesBtn.setAttribute("aria-pressed", String(plates));
    worker.postMessage({ type: "view", plates });
  });

  // Missile strikes: launched from the middle of the screen, no cooldown;
  // the craters heal themselves (strike.js).
  const strike = createStrike();
  const strikeBtn = root.querySelector("[data-world-strike]");
  const strikeCap = strikeBtn?.querySelector(".cap");
  let lastView = null, strikePhase = null;
  const fireBomb = () => {
    if (!lastView || !renderer.ready()) return;
    if (strike.launch(lastView.rot)) {
      spin = [0, 0, 0]; homing = null;
      if (speedKey === "pause") setSpeed(resumeKey); // a strike needs the clock running
    }
  };
  strikeBtn?.addEventListener("click", fireBomb);

  // Orbital laser: four seconds from a fixed point; the planet turns under
  // it and it cuts a trench. One beam at a time, no cooldown.
  const laserBtn = root.querySelector("[data-world-laser]");
  const laserCap = laserBtn?.querySelector(".cap");
  let laserState = null;
  const fireLaser = () => {
    if (!renderer.ready() || !strike.fireLaser()) return;
    spin = [0, 0, 0]; homing = null;
    if (speedKey === "pause") setSpeed(resumeKey);
  };
  laserBtn?.addEventListener("click", fireLaser);
  // Keys: B drops a bomb, L fires the laser.
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key.toLowerCase();
    if (k === "b") fireBomb();
    else if (k === "l") fireLaser();
  });

  // How far the planet is washed toward the aquamarine phosphor
  // (0 = true colour, 1 = pure phosphor).
  // The vector style draws its own colours: no phosphor wash.
  const mono = 0;

  // Rotation: one-finger / mouse drag with inertia; pinch (two fingers, or
  // a trackpad pinch) zooms. Slow spin when left alone.
  // Orientation is a quaternion (planet -> view), so it turns freely in any
  // direction with no stops at the poles. Dragging turns it about screen axes.
  const HOME = qmul(qaxis([1, 0, 0], 0.32), qaxis([0, 1, 0], 0.6));
  let rot = HOME.slice(), spin = [0, 0, 0], spinning = true, homing = null, zoom = 1, zoomTarget = 1;
  const pts = new Map();
  let pinchD = 0;
  const dragging = () => pts.size > 0;
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener("pointerdown", (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    spin = [0, 0, 0]; spinning = false; homing = null;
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
    const ang = Math.hypot(dx, dy);
    if (ang > 0) rot = qnorm(qmul(qaxis([dy / ang, dx / ang, 0], ang), rot));
    spin = [dy * 60, dx * 60, 0];
  });
  const end = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinchD = 0;
    if (pts.size === 1) spin = [0, 0, 0];
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  // Trackpad pinch arrives as ctrl+wheel (Chrome, Firefox, Edge) or as
  // gesture events (Safari). On desktop a plain wheel zooms too, except
  // scrolling down when already all the way out, which scrolls the page.
  const finePointer = matchMedia("(pointer: fine)");
  canvas.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !finePointer.matches) return;
    if (!e.ctrlKey && e.deltaY > 0 && zoomTarget <= 1.001) return;
    e.preventDefault();
    const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    zoomTarget = clamp(zoomTarget * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), 1, 5);
  }, { passive: false });
  let gestureStart = 1;
  canvas.addEventListener("gesturestart", (e) => { e.preventDefault(); gestureStart = zoomTarget; });
  canvas.addEventListener("gesturechange", (e) => { e.preventDefault(); zoomTarget = clamp(gestureStart * e.scale, 1, 5); });
  const recenter = root.querySelector("[data-world-recenter]");
  if (recenter) recenter.addEventListener("click", () => {
    homing = { from: rot.slice(), t: 0 }; spin = [0, 0, 0]; spinning = true; zoomTarget = 1;
  });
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

  let last = performance.now(), ema = 16, cooldown = 0, waveT = 0;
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
      // Fling: keep turning after release, slowing down.
      const w = Math.hypot(...spin) * dt;
      if (w > 1e-6) rot = qnorm(qmul(qaxis(norm(spin), w), rot));
      const k = Math.pow(0.04, dt);
      spin = spin.map((v) => v * k);
      if (homing) {
        homing.t = Math.min(1, homing.t + dt / 0.9);
        const e = homing.t * homing.t * (3 - 2 * homing.t);
        rot = slerp(homing.from, HOME, e);
        if (homing.t >= 1) homing = null;
      } else if (speedKey !== "pause" && strike.lasing()) {
        // The laser holds still on screen while the planet turns under it,
        // so it cuts a trench.
        rot = qnorm(qmul(rot, qaxis([0, 1, 0], dt * 0.12)));
      } else if (spinning && speedKey !== "pause" && !strike.active()) {
        // Slow turn about the planet's own axis.
        rot = qnorm(qmul(rot, qaxis([0, 1, 0], dt * (reduced ? 0.02 : 0.06) / zoom)));
      }
    }
    // Weather runs on the same clock as the world: 4× time, 4× weather.
    if (speedKey !== "pause") waveT += dt; // paused means everything holds still

    const R = qmat(rot);
    const k = strike.frame(speedKey === "pause" ? 0 : dt, R);
    if (laserBtn) {
      const st = strike.lasing() ? "FIRING" : "LASER";
      if (st !== laserState) {
        laserState = st;
        laserBtn.disabled = st !== "LASER";
        if (laserCap) laserCap.textContent = st;
      }
    }
    if (strikeBtn) {
      const n = strike.inFlight();
      if (n !== strikePhase) {
        strikePhase = n;
        strikeBtn.setAttribute("aria-busy", String(n > 0));
        if (strikeCap) strikeCap.textContent = n ? `LAUNCH · ${n} INBOUND` : "LAUNCH";
      }
    }

    if (renderer.ready()) {
      const sunV = norm([-0.5, 0.45, 0.74]); // high and broad, like daylight
      const sun = mulT(R, sunV);
      const aspect = canvas.width / canvas.height;
      const wide = aspect > 1.15;
      // Planet radius in screen units: 0.526 / lens (camera at 3.2, focal 1.6).
      const phone = !wide && innerWidth <= 700; // the planet gets a square of its own
      const ultra = aspect > 1.6; // widescreen: a bigger planet, nearer the middle
      const lens = 0.526 / ((wide ? (ultra ? 0.74 : 0.62) : phone ? Math.min(0.8, 0.8 * aspect) : Math.min(0.5, 0.72 * aspect)) * zoom);
      const centre = 1 - Math.min(1, (zoom - 1) / 1.2);
      const offset = wide ? (ultra ? [0.17 * centre, -0.05 * centre] : [0.34 * centre, 0]) : [0, (phone ? 0 : -0.12) * centre]; // phones: the title has its own row
      lastView = { offset, lens, aspect, rot: R };
      renderer.draw({ strike: k,
        vox: revealVox(T.vox, (now - revealAt) / 1000), steps: T.steps, time: waveT, zoom: lens, plates, mono, landTop,
        invRot: R.flat(), sun, offset: [offset[0] + k.shake[0], offset[1] + k.shake[1]],
      });
    }

    if (clock && stats) clock.textContent = formatYears(stats.years);
    if (dbg && stats) dbg.textContent = `${ema.toFixed(1)} ms  tier ${tier}  ${canvas.width}×${canvas.height}\nstep ${stats.step}  land ${(stats.landFrac * 100).toFixed(0)}%  ice ${(stats.iceFrac * 100).toFixed(1)}%+${(stats.seaIceFrac * 100).toFixed(1)}% sea  sea ${(stats.sea * 1000).toFixed(0)} m`;
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
}

// Load-in: the planet arrives as chunky blocks that shrink continuously,
// eased in and out, down to the tier's voxel size. The size moves in log
// space so every moment sees the same proportional refinement.
const REVEAL_FROM = 1 / 18, REVEAL_SECS = 2.6;
function revealVox(vox, t) {
  if (REDUCED || t >= REVEAL_SECS) return vox;
  const x = Math.max(0, t / REVEAL_SECS);
  const e = x * x * x * (x * (x * 6 - 15) + 10); // smootherstep
  return Math.exp(Math.log(REVEAL_FROM) + (Math.log(vox) - Math.log(REVEAL_FROM)) * e);
}
const REDUCED = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function resize(canvas, scale) {
  const dpr = Math.min(devicePixelRatio || 1, 2) * scale;
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

// Quaternions [x, y, z, w].
function qaxis(a, t) { const s = Math.sin(t / 2); return [a[0] * s, a[1] * s, a[2] * s, Math.cos(t / 2)]; }
function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function qnorm(q) { const l = Math.hypot(...q) || 1; return q.map((v) => v / l); }
function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { b = b.map((v) => -v); d = -d; }
  if (d > 0.9995) return qnorm(a.map((v, i) => v + (b[i] - v) * t));
  const th = Math.acos(d), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((v, i) => v * wa + b[i] * wb);
}
// Planet -> view rotation, row-major 3×3. Passing it row-major to a
// column-major uniform hands the shader its transpose (view -> planet).
function qmat([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

function mulT(R, v) {
  return [0, 1, 2].map((c) => R[0][c] * v[0] + R[1][c] * v[1] + R[2][c] * v[2]);
}

function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

// The live readout under the planet: a few real numbers from the sim, set
// as a dot-matrix panel. Each value gets a little bar of cells.
const pad = (v, n) => String(v).padStart(n, "0");
const bar = (f, n = 10) => {
  const k = Math.round(Math.max(0, Math.min(1, f)) * n);
  return `<i class="on">${"▮".repeat(k)}</i><i class="off">${"▮".repeat(n - k)}</i>`;
};
// With no frame yet (m null) it draws the same rows, same widths, with the
// values unlit and the bars dark; index.html ships that state.
export function readoutHTML(m) {
  const row = (k, v, b, c) => `<span class="r ${c}"><b>${k}</b>${v}${b ?? ""}</span>`;
  if (!m) {
    // Unlit "8"s, like the dark segments of a digital display: the same
    // width as the live digits, so the box keeps its size when data comes.
    const nil = (pre, t, post) => `<span>${pre}<em class="nil">${t}</em>${post}</span>`;
    return row("AGE", nil("", "88888", " MYR"), "", "c1")
      + row("SEA", nil("", "+8888", " M "), bar(0), "c2")
      + row("LAND", nil("", "88.8", " % "), bar(0), "c3")
      + row("ICE", nil("", "88.8", " % "), bar(0), "c4")
      + row("PLATES", nil("", "88", ""), "", "c5")
      + row("RIFT", nil("T-", "8888", " MYR"), "", "c6");
  }
  const myr = Math.round(m.years / 1e6);
  const sea = Math.round(m.sea * 1000);
  const rift = m.riftAt == null ? "----" : pad(Math.max(0, m.step - m.riftAt), 4);
  return row("AGE", `${pad(myr, 5)} MYR`, "", "c1")
    + row("SEA", `${sea >= 0 ? "+" : "-"}${pad(Math.abs(sea), 4)} M `, bar(0.5 + m.sea * 2), "c2")
    + row("LAND", `${pad((m.landFrac * 100).toFixed(1), 4)} % `, bar(m.landFrac * 2), "c3")
    + row("ICE", `${pad((m.iceFrac * 100).toFixed(1), 4)} % `, bar(m.iceFrac * 4), "c4")
    + row("PLATES", `${pad(m.plates ?? 0, 2)}`, "", "c5")
    + row("RIFT", `T-${rift} MYR`, "", "c6");
}

export function formatYears(y) {
  if (y >= 1e9) return `${(y / 1e9).toFixed(2)} billion years`;
  return `${Math.round(y / 1e6)} million years`;
}
