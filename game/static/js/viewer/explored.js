/* What of the map the current character has explored (game/explored.py,
   user 2026-11-30): CHUNK-cell squares within `radius` cells of every spot
   they stood on. Loaded from the server, then grown here as the player
   walks by the server's own rule, so the cloud lifts as they go rather
   than on the next report's round trip; the server marks the same chunks
   from the positions the map reports. */
/* Every chunk whose centre is within `radius` cells of (x, y), as [cx, cy]. */
export function chunksWithin(x, y, chunk, radius) {
  const reach = Math.ceil(radius / chunk) + 1;
  const homeX = Math.floor(x / chunk);
  const homeY = Math.floor(y / chunk);
  const out = [];
  for (let cy = Math.max(0, homeY - reach); cy <= homeY + reach; cy += 1) {
    for (let cx = Math.max(0, homeX - reach); cx <= homeX + reach; cx += 1) {
      if (Math.hypot((cx + 0.5) * chunk - x, (cy + 0.5) * chunk - y) <= radius) out.push([cx, cy]);
    }
  }
  return out;
}

export function createExploredMap() {
  let chunk = 0;
  let radius = 0;
  let player = null;
  let keys = new Set();
  let lastChunk = null;

  return {
    get chunk() { return chunk; },
    get player() { return player; },
    get keys() { return keys; },
    /* The server's answer (/api/explored), replacing what was known. */
    load(payload) {
      chunk = Number(payload.chunk) || 0;
      radius = Number(payload.radius) || 0;
      player = payload.player ?? null;
      keys = new Set((payload.chunks || []).map(([cx, cy]) => `${cx},${cy}`));
      lastChunk = null;
    },
    /* Chunks newly explored by standing at (x, y), as [cx, cy]: every
       chunk whose centre is within `radius`, as game/explored.py has it. */
    revealAround(x, y) {
      if (!chunk || !Number.isFinite(x) || !Number.isFinite(y)) return [];
      const homeX = Math.floor(x / chunk);
      const homeY = Math.floor(y / chunk);
      const here = `${homeX},${homeY}`;
      if (here === lastChunk) return [];
      lastChunk = here;
      const fresh = chunksWithin(x, y, chunk, radius).filter(([cx, cy]) => !keys.has(`${cx},${cy}`));
      for (const [cx, cy] of fresh) keys.add(`${cx},${cy}`);
      return fresh;
    },
    /* Whether the ground at (x, y) has been explored. */
    has(x, y) {
      return !chunk || keys.has(`${Math.floor(x / chunk)},${Math.floor(y / chunk)}`);
    },
  };
}
