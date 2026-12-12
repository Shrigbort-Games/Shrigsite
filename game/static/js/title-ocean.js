// The start screen's ocean: this world's narrated passages, shuffled and strung
// end to end, laid out in rows that shrink toward a horizon, scrolling sideways
// like a current while swells lift them (templates/start.html).
//
// It looks like the rest of the screen, an old monochrome monitor: green on
// black, three flat greens and no blends, and drawn at half resolution with no
// smoothing so its pixels come out coarse. The crests are the brightest green,
// in capitals.
//
// Under the text is a water surface: a grid of heights stepped by the damped
// wave equation. A click drops a pulse into it; the rings roll outward (wider
// than tall, since the grid lies on the receding sea), cross, fade, and the
// letters ride them -- lifted, tipped sideways by the slope, lit at the crests.
// Dragging stirs a wake.
//
// Behind it all, rain: long dim runs of the story, read downward, falling through
// the black sky and gone at the horizon. Only a click moves the water.
//
// Drawing: every character is drawn once per green into an atlas, and the sea
// is copied out of it with drawImage. fillText per character was too slow.

const FAMILY = '"Fixedsys Excelsior", monospace';
const SEP = "  ~  ";
const GREENS = ["#1f5f40", "#3fbf7f", "#5dffa6", "#174a32", "#0f3322"];   // sea: low, middle, crest; rain: head, trail
const HORIZON = 0.42;        // fraction of the height above the water
const ROWS = 30;
const GP = 32;               // atlas font size
const PER_ROW = 256;         // atlas glyphs per atlas row
const BOLD = 2;              // atlas px each glyph is drawn again to its right, to thicken it
const SCALE = 0.5;           // canvas pixels per screen pixel: coarse on purpose

// The surface. Steps run at a fixed rate whatever the frame rate.
const STEP_HZ = 60;
const WAVE_C2 = 0.08;        // (wave speed per step)^2, in cells; under 0.5 to stay stable
const DAMP = 0.9965;         // per step: a ring fades over a few seconds
const FORESHORTEN = 3;       // how much deeper than wide a row's band of sea is
const DROP = 1.3, DROP_SIGMA = 1.6;   // a click's pulse: depth, and width in cells
const LIFT = 0.7, TIP = 0.9, SHINE = 0.45;  // how the surface moves and lights the letters

// The rain.
const RAIN_PER_SEC = 60;     // drops started each second at 1280 px wide, at most: in practice every column refills as soon as it is free
const RAIN_TRAIL = [8, 20];  // letters in a streak, fewest and most: a run of the story read downward
const RAIN_SIZE = [14, 17];  // font size, smallest and largest: near and far drops barely differ
const RAIN_HZ = 3;           // steps a second; each step moves a drop down exactly one letter
const RAIN_LANE = 1.25;      // a column's width, in the largest drop's letter widths: drops side by side never touch
const RAIN_CLEAR = 2;        // letters of empty sky a column keeps above its last drop before the next starts

export function startOcean(canvas, passages) {
  const ctx = canvas.getContext("2d", { alpha: false });
  canvas.style.imageRendering = "pixelated";
  let W, H, horizon, rows = [];

  // --- text and atlas
  const list = passages.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!list.length) list.push("~ ~ ~ ~ ~ ~ ~ ~");   // a world with nothing narrated yet: plain waves
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.random() * (i + 1) | 0;
    [list[i], list[j]] = [list[j], list[i]];
  }
  let text = "";
  do { for (const p of list) text += p + SEP; } while (text.length < 20000);

  const set = new Set();
  for (const ch of text) { set.add(ch); const u = ch.toUpperCase(); if (u.length === 1) set.add(u); }
  set.delete(" ");
  const chars = [...set], glyphOf = new Map(chars.map((c, i) => [c, i]));
  const idx = new Int32Array(text.length), idxUp = new Int32Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " ") { idx[i] = idxUp[i] = -1; continue; }
    const up = ch.toUpperCase();
    idx[i] = glyphOf.get(ch);
    idxUp[i] = glyphOf.has(up) ? glyphOf.get(up) : idx[i];
  }
  const L = text.length;

  const m = document.createElement("canvas").getContext("2d");
  m.font = `${GP}px ${FAMILY}`;
  const GW = Math.ceil(m.measureText("M").width), GH = Math.ceil(GP * 1.25);
  const AW = GW + BOLD;      // an atlas cell has room for the thickening
  const blocks = Math.ceil(chars.length / PER_ROW);
  const atlas = document.createElement("canvas");
  atlas.width = Math.max(1, Math.min(chars.length, PER_ROW) * AW);
  atlas.height = GREENS.length * blocks * GH;
  {
    const a = atlas.getContext("2d");
    a.font = `${GP}px ${FAMILY}`; a.textBaseline = "middle";
    GREENS.forEach((green, lv) => {
      a.fillStyle = green;
      chars.forEach((ch, i) => {
        const x = (i % PER_ROW) * AW, y = (lv * blocks + Math.floor(i / PER_ROW)) * GH + GH / 2;
        for (let b = 0; b <= BOLD; b++) a.fillText(ch, x + b, y);
      });
    });
  }
  const glyph = (g, level, x, y, w, h) => ctx.drawImage(atlas,
    (g % PER_ROW) * AW, (level * blocks + ((g / PER_ROW) | 0)) * GH, AW, GH, x, y, w, h);

  // --- the surface grid: one grid row per text row, columns across the sea in
  // world units (glyph heights), so a ring is round on the water and drawn in
  // perspective on the screen
  let gw = 0, cell = 1, xMax = 0, cur = new Float32Array(0), prev = new Float32Array(0), edge = new Float32Array(0);

  function makeGrid(scale) {
    cell = 0.75 * scale * FORESHORTEN;                 // a row's depth in world units
    xMax = W / 2 / rows[0].size + 4 * cell;            // the far row is the widest
    gw = Math.ceil(2 * xMax / cell) + 1;
    cur = new Float32Array(gw * ROWS); prev = new Float32Array(gw * ROWS);
    // a sponge round the sides and the near edge, so rings leave instead of bouncing back
    edge = new Float32Array(gw * ROWS);
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < gw; i++) {
      const d = Math.min(i, gw - 1 - i, ROWS + 6 - 1 - j);
      edge[j * gw + i] = d >= 6 ? 1 : 0.9 + 0.1 * (d / 6);
    }
  }

  function step() {
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < gw; i++) {
        const k = j * gw + i, c = cur[k];
        const l = i > 0 ? cur[k - 1] : 0, r = i < gw - 1 ? cur[k + 1] : 0;
        const u = j > 0 ? cur[k - gw] : c;             // the horizon reflects nothing back: no slope there
        const d = j < ROWS - 1 ? cur[k + gw] : 0;
        prev[k] = (2 * c - prev[k] + WAVE_C2 * (l + r + u + d - 4 * c)) * DAMP * edge[k];
      }
    }
    const t = cur; cur = prev; prev = t;
  }

  // a pulse into the surface at row `ri`, screen x `x`
  function pulse(ri, x, depth) {
    const ci = ((x - W / 2) / rows[ri].size + xMax) / cell;
    const reach = Math.ceil(DROP_SIGMA * 3);
    for (let j = Math.max(0, ri - reach); j <= Math.min(ROWS - 1, ri + reach); j++) {
      for (let i = Math.max(0, Math.floor(ci) - reach); i <= Math.min(gw - 1, Math.ceil(ci) + reach); i++) {
        const dx = i - ci, dy = j - ri;
        cur[j * gw + i] -= depth * Math.exp(-(dx * dx + dy * dy) / (2 * DROP_SIGMA * DROP_SIGMA));
      }
    }
  }

  function drop(x, y, depth) {
    if (y < horizon - 10 || !gw) return;
    let ri = 0, bd = 1e9;
    rows.forEach((r, i) => { const d = Math.abs(r.y - y); if (d < bd) { bd = d; ri = i; } });
    pulse(ri, x, depth);
  }

  let lastStir = 0;
  // canvas coordinates, not the window's: on a page that scrolls, the sea
  // scrolls with it
  const at = (e, depth) => { const b = canvas.getBoundingClientRect(); drop(e.clientX - b.left, e.clientY - b.top, depth); };
  canvas.addEventListener("pointerdown", (e) => at(e, DROP));
  canvas.addEventListener("pointermove", (e) => {
    if (!(e.buttons & 1) || T - lastStir < 0.05) return;
    lastStir = T;
    at(e, DROP * 0.35);
  });

  // --- layout
  function layout() {
    // Focus changes (alt-tab) can fire resize with the size unchanged: keep
    // the sea and the rain as they are then.
    if (W === innerWidth && H === innerHeight) return;
    W = innerWidth; H = innerHeight;
    canvas.width = Math.ceil(W * SCALE); canvas.height = Math.ceil(H * SCALE);
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.imageSmoothingEnabled = false;
    horizon = Math.round(H * HORIZON);
    rows = [];
    const gaps = [];
    let total = 0;
    for (let i = 0; i < ROWS; i++) {
      const p = i / (ROWS - 1), size = 12 + 28 * p * p;
      rows.push({ p, size, cw: size * GW / GP, dh: size * GH / GP });
      gaps.push(size * 0.75); total += size * 0.75;
    }
    // the first row sits on the horizon itself
    const scale = (H - horizon + rows[ROWS - 1].size * 0.3 - gaps[0]) / (total - gaps[0]);
    let y = horizon;
    rows.forEach((r, i) => {
      if (i) y += gaps[i] * scale;
      r.y = y;
      r.start = Math.random() * L | 0;
      r.speed = 2.5 + 3.6 * Math.sin(r.p * Math.PI) + r.p * 4;   // chars/sec; faster near the viewer
      r.pos = 0;
    });
    makeGrid(scale);
    // The columns change with the width: start the rain over, already falling.
    rain.length = 0;
    laneSizes = [];
    const lanes = laneCount();
    for (let lane = 0; lane < lanes; lane++) {
      startDrop({ lane, x: laneX(lane, lanes) }, Math.random());
    }
  }

  function height(wx, z, t) {
    return 0.50 * Math.sin(wx * 0.22 + z * 0.9 - t * 1.4)
         + 0.35 * Math.sin(wx * 0.09 - z * 0.35 + t * 0.8)
         + 0.25 * Math.sin(wx * 0.47 + z * 1.6 - t * 2.3)
         + 0.20 * Math.sin(z * 2.1 - t * 1.1);
  }

  // --- rain: in the sky only, small and dim, as far off as the sea's far rows
  const rain = [];
  let owedRain = 0, owedRainStep = 0, laneSizes = [];
  // The sky is cut into columns; a drop starts only in a column whose last
  // drop has fallen clear of the top, so streaks never overlap.
  const laneCount = () => Math.max(1, Math.floor(W / (RAIN_LANE * RAIN_SIZE[1] * GW / GP)));
  const laneX = (lane, count) => Math.round(lane * W / count + (W / count - RAIN_SIZE[1] * GW / GP) / 2);
  function freeLane() {
    const count = laneCount();
    const busy = new Set();
    for (const d of rain) if (d.y - (d.g.length - 1 + RAIN_CLEAR) * d.dh < 0) busy.add(d.lane);
    const free = [];
    for (let i = 0; i < count; i++) if (!busy.has(i)) free.push(i);
    if (!free.length) return null;
    const lane = free[Math.random() * free.length | 0];
    return { lane, x: laneX(lane, count) };
  }
  // A drop in a free column, its head at the top; or, given `spot` and
  // `fallen` (0..1, how far through its fall), one already on its way.
  function startDrop(spot = freeLane(), fallen = 0) {
    if (!spot) return;
    // One size a column, so a drop never gains on the one ahead of it.
    const size = laneSizes[spot.lane] ??= RAIN_SIZE[0] + Math.random() * (RAIN_SIZE[1] - RAIN_SIZE[0]);
    const n = RAIN_TRAIL[0] + (Math.random() * (RAIN_TRAIL[1] - RAIN_TRAIL[0] + 1) | 0);
    const at = Math.random() * (L - n) | 0;
    const dh = size * GH / GP;
    rain.push({
      size, cw: size * GW / GP, dh,
      lane: spot.lane, x: spot.x, y: Math.floor(fallen * (horizon / dh + n - 1)) * dh,
      // g[0] leads at the bottom, so the run reads top to bottom
      g: Array.from({ length: n }, (_, t) => idx[at + n - 1 - t]),
    });
  }

  let last = performance.now(), T = 0, owed = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; T += dt;
    owed = Math.min(owed + dt * STEP_HZ, 4);
    while (owed >= 1) { step(); owed -= 1; }
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);

    // the rain first, so the sea and everything else stand in front of it
    owedRain += dt * RAIN_PER_SEC * (W / 1280);
    while (owedRain >= 1) { startDrop(); owedRain -= 1; }
    // The rain moves only RAIN_HZ times a second, one whole letter a step:
    // it inches down in hard steps rather than sliding.
    owedRainStep = Math.min(owedRainStep + dt * RAIN_HZ, 2);
    const rainSteps = Math.floor(owedRainStep);
    owedRainStep -= rainSteps;
    for (let n = rain.length - 1; n >= 0; n--) {
      const d = rain[n];
      d.y += rainSteps * d.dh;
      if (d.y - (d.g.length - 1) * d.dh > horizon) { rain.splice(n, 1); continue; }
      for (let t = 0; t < d.g.length; t++) {      // the leading letter a shade brighter than its trail
        const y = d.y - t * d.dh;
        if (d.g[t] < 0 || y + d.dh / 2 > horizon || y < -d.dh) continue;
        glyph(d.g[t], t === 0 ? 3 : 4, d.x, y - d.dh / 2, d.cw * AW / GW, d.dh);
      }
    }

    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      r.pos += r.speed * dt * (1 + 0.25 * Math.sin(T * 0.4 + ri));
      const whole = Math.floor(r.pos), frac = r.pos - whole;
      const base = r.start + whole;
      const cols = Math.ceil(W / r.cw) + 2;
      const amp = r.size * 0.55;
      const z = ri * 0.35, k = 2.2 / r.size, half = r.dh / 2;
      const g0 = ri * gw;
      for (let c = 0; c < cols; c++) {
        const ti = (base + c) % L;
        if (idx[ti] < 0) continue;
        let x = (c - frac) * r.cw;
        // the surface under this letter: its height and its slope across
        const f = ((x - W / 2) / r.size + xMax) / cell, i = f | 0;
        let s = 0, slope = 0;
        if (i >= 0 && i < gw - 1) {
          const a = cur[g0 + i], b = cur[g0 + i + 1], t = f - i;
          s = a + (b - a) * t; slope = b - a;
        }
        x += slope * TIP * r.size;
        if (x < -r.cw || x > W) continue;
        const h = height((x - W / 2) * k, z, T) + s * SHINE;   // world x, so swells keep their size with depth
        const yy = r.y - h * amp - s * (LIFT - SHINE) * amp;
        const level = h > 0.95 ? 2 : h > -0.1 ? 1 : 0;
        glyph(level === 2 ? idxUp[ti] : idx[ti], level, x, yy - half, r.cw * AW / GW, r.dh);
      }
    }

    requestAnimationFrame(frame);
  }

  addEventListener("resize", layout);
  layout();
  requestAnimationFrame(frame);
}
