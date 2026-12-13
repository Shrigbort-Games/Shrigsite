// Runs the world simulation off the main thread and posts packed atlases.
//   in:  {type:"init", seed, N, stepsPerSec}  {type:"speed", stepsPerSec}  {type:"view", plates}
//        {type:"return", a, b, c, d}  (buffers handed back for reuse)
//   out: {type:"frame", a, b, c, d, N, step, years, sea, iceFrac, landFrac}
import { createWorld, step, pack, YEARS_PER_STEP } from "./sim/world.js";
import { atlasSize } from "./sim/grid.js";
const atlasLen = (N) => { const [W, H] = atlasSize(N); return W * H * 4; };

let s = null, wantPlates = false, rate = 1, owed = 0, last = 0, pool = [];
const MAX_POSTS_PER_SEC = 20;
let lastPost = 0, dirty = true;

function buffers() {
  const n = atlasLen(s.g.N);
  return pool.pop() || [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
}

// The 95th-percentile land height above the sea, so the map's colour bands
// can spread over the land as it is now (ranges grow taller as the world
// ages, and a fixed scale ended up all red).
const HBINS = 256, HMAX = 12;
const hist = new Uint32Array(HBINS);
function landTop() {
  hist.fill(0);
  let n = 0;
  for (let i = 0; i < s.g.C; i++) {
    const h = s.elev[i] - s.sea;
    if (h <= 0) continue;
    hist[Math.min(HBINS - 1, (h / HMAX * HBINS) | 0)]++; n++;
  }
  if (!n) return 0;
  let k = Math.ceil(n * 0.95), b = 0;
  for (; b < HBINS; b++) if ((k -= hist[b]) <= 0) break;
  return (b + 1) / HBINS * HMAX;
}

function post() {
  if (!pool.length && lastPost) return; // renderer hasn't returned buffers yet
  const [a, b, c, d] = buffers();
  pack(s, a, b, c, wantPlates ? d : null); // the plate atlas only when it's on screen
  postMessage({
    type: "frame", a, b, c, d, N: s.g.N, step: s.step, years: s.step * YEARS_PER_STEP,
    sea: s.sea, iceFrac: s.iceFrac, seaIceFrac: s.seaIceFrac, landFrac: s.landFrac, rate,
    plates: s.plates.filter(Boolean).length, riftAt: s.riftAt ?? null, landTop: landTop(),
  }, [a.buffer, b.buffer, c.buffer, d.buffer]);
  lastPost = performance.now();
  dirty = false;
}

function tick() {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  owed += dt * rate;
  // Run what we owe, but never more than ~12 ms of work per tick.
  const t0 = now;
  while (owed >= 1 && performance.now() - t0 < 12) { step(s); owed -= 1; dirty = true; }
  if (owed > Math.max(rate, 1)) owed = Math.max(rate, 1); // fell behind: drop, don't spiral
  if (dirty && now - lastPost > 1000 / MAX_POSTS_PER_SEC) post();
  setTimeout(tick, rate > 0 ? 4 : 50);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") {
    s = createWorld(m.seed, m.N);
    for (let n = 0; n < (m.warmup ?? 160); n++) step(s); // let life take hold first
    rate = m.stepsPerSec ?? rate;
    last = performance.now();
    pool = [];
    lastPost = 0;
    post();
    tick();
  } else if (m.type === "view") {
    wantPlates = !!m.plates;
    dirty = true;
  } else if (m.type === "speed") {
    rate = m.stepsPerSec;
    dirty = true;
  } else if (m.type === "return") {
    if (s && m.a.length === atlasLen(s.g.N)) pool.push([m.a, m.b, m.c, m.d]);
  }
};
