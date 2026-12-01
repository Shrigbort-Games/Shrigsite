/* The game's server, as far as its world map asks anything of it, answered
   from the files beside this page. Loaded before the game's viewer/main.js,
   which then runs unchanged (game/static/ is copied verbatim from AOS2 by
   tools/export_world.py).

   What the viewer asks and what it gets here:
     GET /api/world/map            game/world/map.json, sized as its own world
     GET /api/world/window?...     game/world/terrain.bin.gz, the whole piece
     GET /api/pois                 game/world/pois.json
     GET /api/poi/<uid>/model      game/world/poi/<uid>.json
     GET /api/state                a playthrough standing in the city, at noon,
                                   under the snapshot's weather
     GET/POST /api/viewer/camera   nothing remembered
     POST /api/player/position     taken, and forgotten (walking is local)
   Anything else is refused politely, as the game refuses a move it will not
   make, so going into a place or setting off on a walk does nothing.

   There is no event stream to listen to, so EventSource is taken away and
   the store (static/js/store.js) does without it, as it does outside a
   browser. */
(() => {
  const DATA = new URL("./world/", document.currentScript.src).pathname;
  const realFetch = window.fetch.bind(window);
  const cached = new Map();
  const once = (key, load) => {
    if (!cached.has(key)) cached.set(key, load());
    return cached.get(key);
  };
  const json = (name) => once(name, () => realFetch(DATA + name).then((r) => {
    if (!r.ok) throw new Error(`${name} ${r.status}`);
    return r.json();
  }));
  const reply = (body, status = 200, headers = {}) => new Response(
    typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
    { status, headers: { "Content-Type": "application/json", ...headers } });

  // The snapshot is a piece of a bigger world, drawn at the origin as a
  // world of its own (export_world.py), so the map says that.
  const map = () => once("map", async () => {
    const snapshot = await json("map.json");
    const { width, height, step } = snapshot.window;
    const [spawnX, spawnY] = snapshot.player || snapshot.focus;
    return {
      ...snapshot,
      world_width: width * step, world_height: height * step,
      spawn_x: spawnX, spawn_y: spawnY,
      window_cells: Math.max(width, height), max_window_cells: Math.max(width, height),
    };
  });

  const terrain = () => once("terrain", async () => {
    const response = await realFetch(DATA + "terrain.bin.gz");
    if (!response.ok) throw new Error(`terrain ${response.status}`);
    let bytes = new Uint8Array(await response.arrayBuffer());
    // A host may already have undone the gzip in transit; only inflate real gzip.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return bytes;
  });

  // The playthrough: where the player stands, the hour, the sky.
  const state = async () => {
    const m = await map();
    return {
      seq: 0, version: 1,
      location: { world_x: m.spawn_x + 0.5, world_y: m.spawn_y + 0.5 },
      weather: m.weather ?? null,
      clock: { seconds: 0, rate: 0, start_hour: 12, text: "", speed: "" },
      system: { time_speeds: [] },
    };
  };

  async function answer(path, query, method) {
    if (method === "GET") {
      if (path === "/api/world/map") return reply(await map());
      if (path === "/api/world/window") {
        const m = await map();
        const { width, height, step } = m.window;
        return reply(await terrain(), 200, {
          "Content-Type": "application/octet-stream",
          "X-Window": JSON.stringify({ width, height, step, origin_x: 0, origin_y: 0 }),
        });
      }
      if (path === "/api/pois") return reply(await json("pois.json"));
      const model = /^\/api\/poi\/([^/]+)\/model$/.exec(path);
      if (model) {
        const r = await realFetch(`${DATA}poi/${model[1]}.json`);
        return r.ok ? reply(await r.text()) : reply({ error: "no model" }, 404);
      }
      if (path === "/api/state") {
        return reply(query.has("since") ? { seq: 0, patches: [] } : await state());
      }
      if (path === "/api/viewer/camera") return reply({});
      return reply({ error: "Not in this preview." }, 404);
    }
    if (path === "/api/player/position" || path === "/api/viewer/camera" || path === "/api/verbosity") {
      return reply({ seq: 0 });
    }
    return reply({ error: "Not in this preview.", refused: true }, 409);
  }

  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
    const method = (init?.method || input?.method || "GET").toUpperCase();
    return answer(url.pathname, url.searchParams, method);
  };

  // The camera the viewer sends as the page closes.
  const beacon = navigator.sendBeacon?.bind(navigator);
  if (beacon) {
    navigator.sendBeacon = (url, data) =>
      new URL(url, location.href).pathname.startsWith("/api/") ? true : beacon(url, data);
  }
  window.EventSource = undefined;
})();
