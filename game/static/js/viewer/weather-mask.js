/* Where on the map each kind of weather falls, and how heavily (user,
   2026-12-01: "clear where it ends regionally, and fade out around the
   edges"). The server sends each region's weather by its code on the map's
   region plane (game/weather.py `particles_by_region`); the loaded window
   holds that plane cell by cell (terrain/window-loader.js `region`).

   Regions with the same weather drawn the same way (kind and colour) make
   one `fall`, drawn once over all of them. Its mask is a byte a cell, the
   region's intensity where the fall is and 0 elsewhere, blurred across
   `edge` world units so the weather thins out over the border rather than
   stopping at a line. It is built at most MASK_CELLS a side, sampling the
   window's plane every so many cells: the window can be thousands of cells
   wide, and an edge that soft needs no finer grid. */

const MASK_CELLS = 512;

/* What tells two falls apart: drawn alike, they are one. */
export function fallKey(particles) {
  return `${particles.kind}|${particles.color || "#ffffff"}`;
}

/* The falls in this sky: [{key, kind, color}], one per way of drawing. */
export function fallsIn(regions) {
  const found = new Map();
  for (const particles of regions || []) {
    if (!particles?.kind) continue;
    const key = fallKey(particles);
    if (!found.has(key)) found.set(key, { key, kind: particles.kind, color: particles.color || "#ffffff" });
  }
  return [...found.values()];
}

function amountOf(particles) {
  return Math.round(255 * Math.max(0, Math.min(1, particles.intensity ?? 0.5)));
}

/* One fall's mask over the window: {data, width, height} a byte a cell,
   and `span`, the world units it covers from the window's origin. */
export function maskFor(win, regions, key, edge) {
  return valueMask(win, regions.map((particles) => (particles?.kind && fallKey(particles) === key ? amountOf(particles) : 0)), edge);
}

/* The sky's masks over the window (weather-sky.js): `shade`, each region's
   `shade` as a byte, `flash`, 255 where lightning strikes, and `tint`, the
   colour its shadows tint the ground (black where none), four bytes a cell
   (red, green, blue, 255). */
export function skyMasks(win, regions, edge) {
  const byte = (value) => Math.round(255 * Math.max(0, Math.min(1, value || 0)));
  const channels = [16, 8, 0].map((shift) => valueMask(win, regions.map((sky) => (tintOf(sky) >> shift) & 255), edge));
  const tint = new Uint8Array(channels[0].data.length * 4).fill(255);
  channels.forEach((channel, at) => channel.data.forEach((value, cell) => { tint[cell * 4 + at] = value; }));
  return {
    shade: valueMask(win, regions.map((sky) => byte(sky?.shade)), edge),
    flash: valueMask(win, regions.map((sky) => (sky?.lightning > 0 ? 255 : 0)), edge),
    tint: { ...channels[0], data: tint },
  };
}

/* A sky's `tint` ("#rrggbb") as a number, black without one. */
function tintOf(sky) {
  return parseInt(String(sky?.tint || "#000000").replace("#", ""), 16) || 0;
}

/* A mask over the window from a byte for each region code, blurred across
   `edge` world units: {data, width, height, span}. */
function valueMask(win, byCode, edge) {
  const stride = Math.max(1, Math.ceil(Math.max(win.width, win.height) / MASK_CELLS));
  const width = Math.ceil(win.width / stride);
  const height = Math.ceil(win.height / stride);
  const values = new Float32Array(width * height);
  const middle = Math.floor(stride / 2);
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(win.height - 1, y * stride + middle) * win.width;
    for (let x = 0; x < width; x += 1) {
      values[y * width + x] = byCode[win.region[row + Math.min(win.width - 1, x * stride + middle)]] || 0;
    }
  }
  // Two box blurs a side make a soft ramp, not a hard-edged band.
  const cells = Math.max(1, Math.round(edge / (2 * win.step * stride)));
  for (let pass = 0; pass < 2; pass += 1) {
    blurLines(values, width, height, cells, 1, width);
    blurLines(values, height, width, cells, width, 1);
  }
  const span = [width * stride * win.step, height * stride * win.step];
  return { data: Uint8Array.from(values, (value) => Math.round(value)), width, height, span };
}

/* `values` (a `width` by `height` grid) blurred `radius` cells each way,
   twice, as a new array. */
export function smoothed(values, width, height, radius) {
  const out = Float32Array.from(values);
  for (let pass = 0; pass < 2; pass += 1) {
    blurLines(out, width, height, radius, 1, width);
    blurLines(out, height, width, radius, width, 1);
  }
  return out;
}

/* A box blur `radius` cells wide along every line of `values`: `lines`
   lines of `length` cells, `along` apart within a line and `across` apart
   between lines. */
function blurLines(values, length, lines, radius, along, across) {
  const line = new Float32Array(length);
  for (let which = 0; which < lines; which += 1) {
    const start = which * across;
    for (let at = 0; at < length; at += 1) line[at] = values[start + at * along];
    let sum = 0;
    for (let at = -radius; at <= radius; at += 1) sum += line[Math.max(0, Math.min(length - 1, at))];
    for (let at = 0; at < length; at += 1) {
      values[start + at * along] = sum / (2 * radius + 1);
      sum += line[Math.min(length - 1, at + radius + 1)] - line[Math.max(0, at - radius)];
    }
  }
}

/* The window's ground levels, the highest in each block of a grid at most
   MASK_CELLS a side, {data, width, height, span} as `maskFor`: what a drop
   is lifted above, so it never sinks into the ground beneath it. */
export function levelsFor(win, roofs = [], perLevel = 1) {
  const stride = Math.max(1, Math.ceil(Math.max(win.width, win.height) / MASK_CELLS));
  const width = Math.ceil(win.width / stride);
  const height = Math.ceil(win.height / stride);
  const data = new Float32Array(width * height);
  for (let y = 0; y < win.height; y += 1) {
    const out = Math.floor(y / stride) * width;
    for (let x = 0; x < win.width; x += 1) {
      const at = out + Math.floor(x / stride);
      const level = win.level[y * win.width + x];
      if (level > data[at]) data[at] = level;
    }
  }
  // A large place's roofs stand above the ground, in levels like it.
  const cell = win.step * stride;
  for (const roof of roofs) raiseUnder(data, width, height, roof, (x, y, top) => [
    Math.floor((x - win.originX) / cell), Math.floor((y - win.originY) / cell), top / perLevel]);
  return { data, width, height, span: [width * cell, height * cell] };
}

/* Each of `roof`'s columns raises the block `toBlock` puts it in to its top. */
function raiseUnder(data, width, height, roof, toBlock) {
  for (let index = 0; index < roof.tops.length; index += 1) {
    const [x, y, top] = toBlock(roof.x0 + (index % roof.width), roof.y0 + Math.floor(index / roof.width), roof.tops[index]);
    if (x >= 0 && y >= 0 && x < width && y < height) data[y * width + x] = Math.max(data[y * width + x], top);
  }
}

/* The highest roof (markers.js roofOf) within `half` of (x, y) on each
   side, or -Infinity where there is none. */
export function roofAround(roofs, x, y, half) {
  let highest = -Infinity;
  for (const roof of roofs) {
    const fromX = Math.max(0, Math.floor(x - half - roof.x0));
    const toX = Math.min(roof.width - 1, Math.floor(x + half - roof.x0));
    const fromY = Math.max(0, Math.floor(y - half - roof.y0));
    const toY = Math.min(roof.height - 1, Math.floor(y + half - roof.y0));
    for (let row = fromY; row <= toY; row += 1) {
      for (let column = fromX; column <= toX; column += 1) {
        highest = Math.max(highest, roof.tops[row * roof.width + column]);
      }
    }
  }
  return highest;
}
