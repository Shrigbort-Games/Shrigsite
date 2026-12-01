// The hero's ocean, adapted from AOS2's title screen (static/js/title-ocean.js):
// narrated passages strung end to end, laid out in rows that shrink toward a
// horizon, scrolling sideways while swells lift and colour them. Click or drag
// the water to drop ripples.
//
// Changes from the game: sized to its container instead of the window, pauses
// when scrolled off screen, and draws one still frame under reduced motion.

const FAMILY = '"Share Tech Mono", monospace';
const SEP = "  ~  ";
const RAMP = [[34, 62, 49], [69, 125, 98], [93, 255, 166], [125, 255, 184]];
const FOAM = [226, 255, 240];
const SKY = "#1f4a36";
const SEA = "#000000";
const HORIZON = 0.42;
const LEVELS = 10;
const GP = 32;
const PER_ROW = 256;

const STEP_HZ = 60;
const WAVE_C2 = 0.08;
const DAMP = 0.9965;
const FORESHORTEN = 3;
const DROP = 1.3, DROP_SIGMA = 1.6;
const LIFT = 0.7, TIP = 0.9, SHINE = 0.45;

export function startOcean(canvas, passages) {
  const ctx = canvas.getContext("2d", { alpha: false });
  const host = canvas.parentElement;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let W, H, DPR, horizon, rows = [], ROWS = 44;
  let atlas, GW, GH, blocks;

  const list = passages.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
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

  function colourAt(level) {
    if (level === LEVELS - 1) return FOAM;
    const v = level / (LEVELS - 2) * (RAMP.length - 1);
    const i = Math.min(RAMP.length - 2, Math.floor(v)), f = v - i, a = RAMP[i], b = RAMP[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  {
    const m = document.createElement("canvas").getContext("2d");
    m.font = `${GP}px ${FAMILY}`;
    GW = Math.ceil(m.measureText("M").width); GH = Math.ceil(GP * 1.25);
    blocks = Math.ceil(chars.length / PER_ROW);
    atlas = document.createElement("canvas");
    atlas.width = Math.max(1, Math.min(chars.length, PER_ROW) * GW);
    atlas.height = LEVELS * blocks * GH;
    const a = atlas.getContext("2d");
    a.font = `${GP}px ${FAMILY}`; a.textBaseline = "middle";
    for (let lv = 0; lv < LEVELS; lv++) {
      const [R, G, B] = colourAt(lv);
      a.fillStyle = `rgb(${R | 0},${G | 0},${B | 0})`;
      chars.forEach((ch, i) => a.fillText(ch, (i % PER_ROW) * GW, (lv * blocks + Math.floor(i / PER_ROW)) * GH + GH / 2));
    }
  }

  let gw = 0, cell = 1, xMax = 0, cur = new Float32Array(0), prev = new Float32Array(0), edge = new Float32Array(0);

  function makeGrid(scale) {
    cell = 0.75 * scale * FORESHORTEN;
    xMax = W / 2 / rows[0].size + 4 * cell;
    gw = Math.ceil(2 * xMax / cell) + 1;
    cur = new Float32Array(gw * ROWS); prev = new Float32Array(gw * ROWS);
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
        const u = j > 0 ? cur[k - gw] : c;
        const d = j < ROWS - 1 ? cur[k + gw] : 0;
        prev[k] = (2 * c - prev[k] + WAVE_C2 * (l + r + u + d - 4 * c)) * DAMP * edge[k];
      }
    }
    const t = cur; cur = prev; prev = t;
  }

  function drop(x, y, depth) {
    if (y < horizon - 10 || !gw) return;
    let ri = 0, bd = 1e9;
    rows.forEach((r, i) => { const d = Math.abs(r.y - y); if (d < bd) { bd = d; ri = i; } });
    const ci = ((x - W / 2) / rows[ri].size + xMax) / cell;
    const reach = Math.ceil(DROP_SIGMA * 3);
    for (let j = Math.max(0, ri - reach); j <= Math.min(ROWS - 1, ri + reach); j++) {
      for (let i = Math.max(0, Math.floor(ci) - reach); i <= Math.min(gw - 1, Math.ceil(ci) + reach); i++) {
        const dx = i - ci, dy = j - ri;
        cur[j * gw + i] -= depth * Math.exp(-(dx * dx + dy * dy) / (2 * DROP_SIGMA * DROP_SIGMA));
      }
    }
  }

  const local = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  let lastStir = 0;
  canvas.addEventListener("pointerdown", (e) => drop(...local(e), DROP));
  canvas.addEventListener("pointermove", (e) => {
    if (!(e.buttons & 1) || T - lastStir < 0.05) return;
    lastStir = T;
    drop(...local(e), DROP * 0.35);
  });

  function layout() {
    DPR = Math.min(1.5, window.devicePixelRatio || 1);
    W = host.clientWidth; H = host.clientHeight;
    ROWS = W < 600 ? 32 : 44;
    canvas.width = W * DPR; canvas.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    horizon = Math.round(H * HORIZON);
    rows = [];
    const gaps = [];
    let total = 0;
    const big = W < 600 ? 20 : 30;
    for (let i = 0; i < ROWS; i++) {
      const p = i / (ROWS - 1), size = 7 + big * p * p;
      rows.push({ p, size, cw: size * GW / GP, dh: size * GH / GP });
      gaps.push(size * 0.75); total += size * 0.75;
    }
    const scale = (H - horizon + rows[ROWS - 1].size * 0.3 - gaps[0]) / (total - gaps[0]);
    let y = horizon;
    rows.forEach((r, i) => {
      if (i) y += gaps[i] * scale;
      r.y = y;
      r.start = Math.random() * L | 0;
      r.speed = 2.5 + 3.6 * Math.sin(r.p * Math.PI) + r.p * 4;
      r.pos = 0;
    });
    makeGrid(scale);
  }

  function height(wx, z, t) {
    return 0.50 * Math.sin(wx * 0.22 + z * 0.9 - t * 1.4)
         + 0.35 * Math.sin(wx * 0.09 - z * 0.35 + t * 0.8)
         + 0.25 * Math.sin(wx * 0.47 + z * 1.6 - t * 2.3)
         + 0.20 * Math.sin(z * 2.1 - t * 1.1);
  }

  let last = performance.now(), T = 0, owed = 0, visible = true, running = false;
  function draw(dt) {
    T += dt;
    owed = Math.min(owed + dt * STEP_HZ, 4);
    while (owed >= 1) { step(); owed -= 1; }

    ctx.fillStyle = SKY; ctx.fillRect(0, 0, W, horizon);
    ctx.fillStyle = SEA; ctx.fillRect(0, horizon, W, H - horizon);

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
        const f = ((x - W / 2) / r.size + xMax) / cell, i = f | 0;
        let s = 0, slope = 0;
        if (i >= 0 && i < gw - 1) {
          const a = cur[g0 + i], b = cur[g0 + i + 1], t = f - i;
          s = a + (b - a) * t; slope = b - a;
        }
        x += slope * TIP * r.size;
        const h = height((x - W / 2) * k, z, T) + s * SHINE;
        const yy = r.y - h * amp - s * (LIFT - SHINE) * amp;
        if (x < -r.cw || x > W) continue;
        const foam = h > 0.95;
        const g = foam ? idxUp[ti] : idx[ti];
        const level = foam ? LEVELS - 1 : Math.max(0, Math.min(LEVELS - 2, ((h + 1.3) / 2.6 * (LEVELS - 1)) | 0));
        ctx.drawImage(atlas,
          (g % PER_ROW) * GW, (level * blocks + ((g / PER_ROW) | 0)) * GH, GW, GH,
          x, yy - half, r.cw, r.dh);
      }
    }
  }

  function frame(now) {
    if (!visible) { running = false; return; }
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    draw(dt);
    requestAnimationFrame(frame);
  }
  function go() {
    if (still || running) return;
    running = true; last = performance.now();
    requestAnimationFrame(frame);
  }

  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) go(); }).observe(canvas);
  new ResizeObserver(() => { layout(); if (still) draw(0); }).observe(host);
  layout();
  draw(0);
  go();
}
