// The start screen's title (templates/start.html): the game's name run through
// by a sword, drawn as pixel art on one grid and blown up with hard edges, like
// a title screen on an old monochrome monitor. Green on black, no shading.
//
// The letters are the game's own bitmap face at its native 16px, one cell per
// font pixel, drawn hollow: a green ring round each stroke with the stroke
// itself black, and a black gap round that so the letters stand clear of the
// blade behind them. The sword is outlines too: pommel, wrapped grip, an open
// ring of a guard (an enso, the gap on the blade side, the upper arm the
// larger), a vented emitter, and a blade whose point clears the last letter.
//
// The strokes are drawn as thin lines, like oscilloscope art, and never quite
// hold still: each line jitters on its own, at random.

const P_MAX = 9;              // screen pixels per cell, at most; fewer when the window is narrow
const ROWS = 27, CY = 13;     // grid height; the blade's centre row
const TEXT_AT = 46;           // first column of the first letter
const ADVANCE = 10;           // columns per letter: the face's 8 plus room for the ring
const FAMILY = '"Fixedsys Excelsior", monospace';
const SUB = 6;                // drawn pixels per cell: a row can move less than a cell, and a cell holds several lines
const LINE_EVERY = 2;         // drawn rows from one thin line to the next: the strokes are lines with dark gaps between
// The oscilloscope noise: random, per thin line, no pattern. Sizes in cells,
// all of them times the intensity, which rises and falls within `level`.
const WOBBLE = {
  level: [0.35, 0.75],        // the intensity at rest, and at the height of a flare
  flare: 0.02,                // a frame's chance of a flare (at 30 a second: one every second or two)
  settle: 0.06,               // how much of the way back to rest each frame takes after a flare
  size: 0.25,                 // how far a line sits off, at most (most sit nearer)
  change: 0.3,                // a frame's chance a line jumps to a new place
  spike: [0.008, 3],          // a frame's chance a line kicks out further, and how many times further
  glow: [1.6, 0.75],          // the lines' diffusion: blur (drawn px) and strength
  fps: 30,
};

const G = "#5dffa6", D = "#2a7a54", K = "#000000";

// The letters as cells: true where the face draws a pixel at 16px.
function letterMask(text) {
  const w = text.length * ADVANCE, h = 20;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d");
  x.font = `16px ${FAMILY}`;
  x.textBaseline = "top";
  x.fillStyle = "#fff";
  [...text].forEach((ch, i) => x.fillText(ch, i * ADVANCE + 1, 2));
  const data = x.getImageData(0, 0, w, h).data;
  const mask = Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, q) => data[(r * w + q) * 4 + 3] > 110));
  // trim to the rows that hold ink, so the words can be centred on the blade
  const used = mask.map((row) => row.some(Boolean));
  const top = used.indexOf(true), bottom = used.lastIndexOf(true);
  return { mask: mask.slice(top, bottom + 1), w };
}

function build(text) {
  const { mask, w } = letterMask(text);
  const COLS = TEXT_AT + w + 16;
  const g = Array.from({ length: ROWS }, () => new Array(COLS).fill(null));
  const put = (c, r, col) => { if (r >= 0 && r < ROWS && c >= 0 && c < COLS) g[r][c] = col; };
  const box = (c0, r0, c1, r1, edge, fill) => {
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) {
      put(c, r, c === c0 || c === c1 || r === r0 || r === r1 ? edge : fill);
    }
  };

  // pommel: a flared block, a solid stud in the middle
  const pommel = [[0, 7, 19], [1, 7, 19], [2, 8, 18], [3, 9, 17], [4, 9, 17], [5, 9, 17]];
  for (const [c, top, bottom] of pommel) for (let r = top; r <= bottom; r++) {
    put(c, r, r === top || r === bottom || c === 0 || c === 5 ? G : K);
  }
  for (let r = 7; r <= 19; r++) put(1, r, G);
  box(2, 12, 3, 14, G, G);
  // collar, grip with its wrap, collar
  for (let r = 9; r <= 17; r++) { put(7, r, G); put(8, r, D); }
  box(9, 10, 21, 16, G, K);
  for (let c = 10; c <= 20; c++) for (let r = 11; r <= 15; r++) if ((c + r) % 3 === 0) put(c, r, D);

  // guard: an open ring, larger above than below, thick at the back and
  // thinning to square ends either side of a gap facing the blade; hollow
  const cx = 31, GAP_TOP = -35, GAP_BOTTOM = 65;
  const inRing = (c, r) => {
    const dx = c - cx, dy = r - CY;
    const a = Math.atan2(dy, dx) * 180 / Math.PI;
    if (a > GAP_TOP && a < GAP_BOTTOM) return false;
    const outer = 11.6 - 1.4 * Math.sin(a * Math.PI / 180);
    const fromEnd = a <= GAP_TOP ? GAP_TOP - a : a - GAP_BOTTOM;
    const d = Math.hypot(dx, dy);
    return d <= outer && d >= outer - (2.4 + 2.4 * Math.min(1, fromEnd / 70));
  };
  for (let r = 0; r < ROWS; r++) for (let c = cx - 15; c <= cx + 15; c++) {
    if (!inRing(c, r)) continue;
    const edge = !(inRing(c + 1, r) && inRing(c - 1, r) && inRing(c, r + 1) && inRing(c, r - 1));
    put(c, r, edge ? G : K);
  }

  // emitter in the ring's mouth, vents dim
  box(32, 9, 38, 17, G, K);
  for (const c of [34, 36]) for (let r = 11; r <= 15; r++) put(c, r, D);

  // blade: an outline with a core line, the point clipped from below
  const tip = COLS - 2;
  for (let r = 10; r <= 16; r++) {
    const end = tip - (r - 10) * 2;
    for (let c = 39; c <= end; c++) {
      const edge = r === 10 || r === 16 || c >= end - 1;
      put(c, r, edge || r === CY ? G : K);
    }
  }

  // the letters, hollow, with a black gap round them
  const mr = CY - Math.floor(mask.length / 2);
  const at = (q, r) => r >= 0 && r < mask.length && q >= 0 && q < w && mask[r][q];
  const near = (q, r, across, down) => {
    for (let v = -down; v <= down; v++) for (let u = -across; u <= across; u++) if (at(q + u, r + v)) return true;
    return false;
  };
  // the black gap reaches further sideways, so no sliver of blade shows
  // between two letters of a word
  for (let r = -3; r < mask.length + 3; r++) for (let q = -4; q < w + 4; q++) {
    const col = at(q, r) ? K : near(q, r, 1, 1) ? G : near(q, r, 4, 2) ? K : null;
    if (col) put(TEXT_AT + q, mr + r, col);
  }
  return { g, COLS };
}

export async function drawBanner(h1) {
  const text = h1.textContent.trim().toUpperCase();
  try { await document.fonts.load(`16px ${FAMILY}`); } catch { /* falls back to monospace */ }
  const { g, COLS } = build(text);

  // Two layers at SUB pixels a cell: the green strokes, and a black
  // silhouette of the whole picture that keeps the blade and the rain out
  // from behind the letters while the strokes are only lines.
  const W = COLS * SUB, H = ROWS * SUB;
  const layer = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
  const green = layer(), black = layer();
  const gc = green.getContext("2d"), bc = black.getContext("2d");
  bc.fillStyle = K;
  g.forEach((row, r) => row.forEach((col, c) => {
    if (!col) return;
    bc.fillRect(c * SUB, r * SUB, SUB, SUB);
    if (col !== K) { gc.fillStyle = col; gc.fillRect(c * SUB, r * SUB, SUB, SUB); }
  }));

  const shown = document.createElement("canvas");     // what the page shows
  shown.className = "banner";
  shown.setAttribute("aria-hidden", "true");
  // A margin each side, so a row pushed sideways is never cut off.
  const PAD = 3 * SUB;
  shown.width = W + 2 * PAD; shown.height = H;
  const lines = document.createElement("canvas");     // this frame's thin lines, before their glow
  lines.width = shown.width; lines.height = H;
  const lc = lines.getContext("2d");
  // the largest whole number of screen pixels per cell that fits the window,
  // so every cell stays square and crisp
  const fit = () => {
    const p = Math.max(1, Math.min(P_MAX, Math.floor(innerWidth * 0.85 / COLS)));
    shown.style.width = `${shown.width / SUB * p}px`;
  };
  fit();
  addEventListener("resize", fit);
  const s = shown.getContext("2d");
  // Each drawn row copied out at its own sideways offset (drawn pixels):
  // the silhouette whole, the strokes only every LINE_EVERY rows, each line
  // with its own extra wander, and the lines blurred under themselves.
  const paint = (offsetAt, lineAt, glow) => {
    s.clearRect(0, 0, shown.width, H);   // see-through where nothing is drawn: rain falls behind
    lc.clearRect(0, 0, shown.width, H);
    for (let y = 0; y < H; y++) {
      const dx = PAD + offsetAt(y);
      s.drawImage(black, 0, y, W, 1, dx, y, W, 1);
      if (y % LINE_EVERY === 0) lc.drawImage(green, 0, y, W, 1, dx + lineAt(y), y, W, 1);
    }
    if (glow > 0) {
      s.filter = `blur(${WOBBLE.glow[0]}px)`;
      s.globalAlpha = Math.min(1, glow);
      s.drawImage(lines, 0, 0);
      s.filter = "none";
      s.globalAlpha = 1;
    }
    s.drawImage(lines, 0, 0);
  };
  paint(() => 0, () => 0, WOBBLE.glow[1]);
  h1.appendChild(shown);

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  // How strong the noise is this frame: it rests near the bottom of
  // WOBBLE.level, flares to the top at random moments and dies back down,
  // always within the two.
  const [low, high] = WOBBLE.level;
  let intensity = low;
  const surge = () => {
    if (Math.random() < WOBBLE.flare) {
      intensity = low + (high - low) * (0.6 + 0.4 * Math.random());   // a flare: most of the way up, or all of it
    } else {
      intensity += (low - intensity) * WOBBLE.settle + (Math.random() - 0.5) * 0.04;   // dies back, with a little drift
    }
    intensity = Math.min(high, Math.max(low, intensity));
  };

  // Like a trace on an oscilloscope: each thin line sits a random way off,
  // holds there a random while, then jumps; now and then one kicks out
  // further. Every line on its own, so there is no wave or pattern to see,
  // and nothing moves the title as a whole.
  const noise = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;   // -1..1, mostly near 0
  const off = Float32Array.from({ length: H }, noise);
  let last = 0;
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (now - last < 1000 / WOBBLE.fps) return;
    last = now;
    surge();
    for (let y = 0; y < H; y += LINE_EVERY) {
      if (Math.random() < WOBBLE.spike[0]) off[y] = noise() * WOBBLE.spike[1];
      else if (Math.random() < WOBBLE.change) off[y] = noise();
    }
    const scale = WOBBLE.size * SUB * intensity;
    paint(() => 0, (y) => Math.round(off[y] * scale), WOBBLE.glow[1] * Math.min(1.5, 0.5 + intensity * 0.5));
  };
  requestAnimationFrame(tick);
}
