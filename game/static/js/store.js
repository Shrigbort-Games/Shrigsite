/* The client's mirror of server game state.

   One module owns the copy, the revision number it is at, and the plumbing
   that keeps them honest; everything that draws game state -- the local map,
   the terminal, the stats and inventory panels -- subscribes here instead of
   fetching for itself. Before this, each consumer fetched its own payload
   shape and two of them could only reach each other through a global
   (window.Terminal), so adding a panel meant adding a fetch.

   The protocol is game/connector.py's: /api/state gives a full snapshot,
   /api/state?since=<seq> gives just the patches after a revision, and every
   mutating route returns the {seq, patches} its own commit produced so the
   common case costs no extra round trip. A gap the store can't bridge comes
   back flagged `reset` and replaces the mirror wholesale -- patching into a
   tree that has already diverged would leave the page silently wrong, which
   is worse than a repaint. */

/* Where the game state server is.

   There is one server and it owns the state; this tool is one of its clients.
   Usually the server also served this page, so its own origin is the answer
   and nothing needs configuring -- that is the packaged-build case.

   A tool can also be hosted somewhere else, though, which is why this is
   overridable. Two ways, in order: an explicit setBaseUrl(), or an `?api=`
   parameter on the page's URL so a separately-hosted tool can be pointed at a
   server without editing anything.

   What it deliberately does NOT do is guess. An earlier version inferred
   "somebody else must be serving me" from the page's port number, and got it
   backwards: served by the server itself at /dev/, it decided it was
   standalone, sent every request to whatever happened to be listening on a
   hardcoded 5001, and reported "backend unreachable" with a perfectly healthy
   server underneath it. Same origin unless told otherwise, and never a
   heuristic. */
let BASE_URL = null;

export function setBaseUrl(url) {
  BASE_URL = url ? String(url).replace(/\/+$/, "") : null;
}

export function getBaseUrl() {
  if (BASE_URL !== null) return BASE_URL;
  if (typeof location === "undefined" || !location.protocol.startsWith("http")) return "";
  const configured = new URLSearchParams(location.search).get("api");
  return configured ? configured.replace(/\/+$/, "") : location.origin;
}

/* The narration-length slider's saved value, 0.2 to 1.0 (null until the
   player touches it, so the server's own default applies). */
export const VERBOSITY_KEY = "aos2.verbosity";
export const PREVIEW_KEY = "aos2.preview";

function savedVerbosity() {
  try {
    const value = parseFloat(localStorage.getItem(VERBOSITY_KEY));
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

async function request(url, options) {
  const response = await fetch(`${getBaseUrl()}${url}`, { credentials: "include", ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    // A refusal is an ordinary outcome, not a bug (web/game_api.py's
    // _refusal), and a caller needs to be able to tell them apart: the
    // message of a refusal is a sentence written for the player, while a
    // failure is something to shout about.
    const error = new Error(payload.error || `${url} failed (${response.status})`);
    error.refused = payload.refused === true;
    throw error;
  }
  return payload;
}

/* JSON Pointer, matching game/connector.py's escaping: stat and flag names
   are open vocabularies, so a '/' in one must not change what is addressed. */
function tokens(path) {
  return path.split("/").slice(1).map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function applyPatches(mirror, patches) {
  for (const patch of patches) {
    const keys = tokens(patch.path);
    if (!keys.length) continue;
    let target = mirror;
    for (const key of keys.slice(0, -1)) {
      if (target == null) break;
      target = target[key];
    }
    if (target == null) continue;
    const last = keys[keys.length - 1];
    if (patch.op === "remove") delete target[last];
    else target[last] = patch.value;
  }
  return mirror;
}

/* Selector results are compared structurally so a panel only re-renders when
   the slice it asked for actually changed. The slices are small (a stat map,
   an inventory list, a log window), so stringifying is cheaper than the
   render it avoids. */
// A stand-in for "there was no value", distinct from any JSON a selector
// could legitimately produce.
const MISSING = "<no value>";

function fingerprint(value) {
  /* A snapshot of a selected value, as a string.

     It has to be a string and not the value itself. Patches are applied to the
     mirror IN PLACE, so a selector that returns part of the tree ({player,
     scene, combat}) hands back live references -- and if those are kept as
     "the previous value", they change along with the new one. The comparison
     then always finds them equal and the subscriber is never called again.

     That bug was invisible for as long as every change happened to arrive as a
     whole-array replacement, which swaps the reference and therefore does
     differ. The moment something updated a nested object in place -- the scene
     gaining an actor, a fight advancing a round -- the panel reading it simply
     stopped repainting, with no error anywhere.

     JSON.stringify is not cheap, but it is far cheaper than the render it
     avoids, and correctness here is not optional: a client that silently
     stops updating is worse than one that repaints too often. */
  if (value === undefined) return MISSING;
  return JSON.stringify(value) ?? MISSING;
}

/* Matches POSITION_REPORT_DISTANCE in game/service.py. Kept in step by hand
   rather than fetched: it is a throttle, so the two drifting slightly costs a
   redundant request, not correctness. */
const POSITION_STEP = 2;

export function createStore() {
  let mirror = null;
  let lastReported = null;
  let plainInFlight = false;
  let seq = -1;
  let version = null;
  let eventSource = null;
  const subscribers = new Set();

  function notify() {
    for (const entry of subscribers) {
      const next = entry.selector(mirror);
      const print = fingerprint(next);
      if (print === entry.last) continue;
      entry.last = print;
      entry.fn(next, mirror);
    }
  }

  function adopt(payload) {
    mirror = {};
    for (const [key, value] of Object.entries(payload)) {
      if (key === "seq" || key === "version" || key === "reset" || key === "patches") continue;
      mirror[key] = value;
    }
    seq = payload.seq;
    version = payload.version;
    notify();
    reassertVerbosity();
  }

  /* The narration length lives in the browser; the server only holds what it
     was last told, in memory (game/state.py's _VERBOSITY). Restart the server
     -- or start a fresh playthrough -- with this page still open and the
     server is back on its own default while the field still reads 0.2. The
     page had no way to notice: it re-sent the number on LOAD, on change, and
     with a typed command, and a room walked into is none of those, so entry
     narration came out at full length.

     Adopting a whole snapshot is exactly the moment the client is looking at
     a server that may never have heard the setting -- a first load, or the
     `reset` push a restarted server sends -- so the browser re-asserts it
     here. Fire-and-forget: nothing is broken if it fails, the next command
     carries the same number. */
  function reassertVerbosity() {
    const value = savedVerbosity();
    if (value === null) return;
    request("/api/verbosity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verbosity: value }),
    }).catch(() => { /* advisory, like a position report */ });
  }

  /* A route's own {seq, patches} is usable only when the store is exactly the
     one revision behind it describes. Anything else -- a concurrent change, a
     missed update, a restart -- means resyncing rather than guessing.

     "Already at or past it" is the one case that must NOT resync, and getting
     that wrong is expensive rather than incorrect: with a live event stream the
     push carrying a mutation's own revision routinely arrives before the
     response to the request that caused it, so an exact-equality test sent
     every such route down the refresh path. That turned one round trip into
     two, in series, before the caller could draw -- and the faster the stream,
     the more often it happened. Moving between rooms visibly lagged for that
     reason and nothing else, because a move's response is what the local map
     waits on. */
  async function absorb(payload) {
    if (mirror === null) {
      // First contact came from a mutation rather than a page load; there is
      // no baseline to patch onto, so take the snapshot the response implies.
      await connect();
      return payload;
    }
    if (typeof payload.seq !== "number") return payload;
    if (payload.seq <= seq) return payload;
    if (payload.seq === seq + 1 && Array.isArray(payload.patches)) {
      applyPatches(mirror, payload.patches);
      seq = payload.seq;
      notify();
      return payload;
    }
    await refresh();
    return payload;
  }

  /* Applies one push from /api/events -- game/service.py's stream_deltas,
     wrapped in SSE framing by web/game_api.py's /api/events route. Same
     "only patch the one revision directly after mine" rule absorb() uses
     for a route's own {seq, patches}; anything else (a gap, a restart)
     falls back to refresh() the same way a poll tick already would. This is
     purely an early notification -- a client that never got it still learns
     the same thing from its next poll, just later. */
  function applyPush(payload) {
    if (mirror === null || typeof payload.seq !== "number") return;
    // A push flagged `reset` is a whole snapshot of a playthrough that has
    // replaced the one mirrored here (game/state.py's reset_state, from any
    // page), and it starts counting again from 0. Taken before the seq check
    // below, which would otherwise read a fresh seq 0 as "already there" and
    // leave this page mirroring a playthrough that no longer exists.
    if (payload.reset) {
      adopt(payload);
      return;
    }
    // Already there, whether from this stream or from a route's own patches
    // arriving first. Not a gap, so not a reason to resync.
    if (payload.seq <= seq) return;
    if (payload.seq === seq + 1 && Array.isArray(payload.patches)) {
      applyPatches(mirror, payload.patches);
      seq = payload.seq;
      notify();
      return;
    }
    refresh();
  }

  /* Server push, so a change (an NPC's turn, narration streaming in) reaches
     a connected client the moment it happens instead of waiting for the
     next poll tick. Not load-bearing: the poll loop every consumer already
     runs is the fallback if this never connects, drops, or is unsupported
     (there is no EventSource outside a browser, which is why tests and any
     non-browser caller of this module simply skip it). Reopened fresh, from
     the CURRENT seq, on every connect() -- including a reconnect after a
     drop -- rather than trying to resume a specific dropped connection. */
  function startLiveUpdates() {
    if (typeof EventSource === "undefined") return;
    eventSource?.close();
    eventSource = new EventSource(`${getBaseUrl()}/api/events?since=${seq}`, { withCredentials: true });
    eventSource.onmessage = (event) => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      applyPush(payload);
    };
  }

  async function connect() {
    adopt(await request("/api/state"));
    startLiveUpdates();
    return mirror;
  }

  async function refresh() {
    if (mirror === null) return connect();
    const from = seq;
    const payload = await request(`/api/state?since=${from}`);
    if (payload.reset) {
      adopt(payload);
      return mirror;
    }
    // The mirror moved on while this was asked (a push, a route's own
    // patches): these patches start further back, and replaying them would
    // put older values over newer ones and wind seq back with them.
    if (seq !== from) return payload.seq > seq ? refresh() : mirror;
    if (payload.patches?.length) {
      applyPatches(mirror, payload.patches);
      notify();
    }
    seq = payload.seq;
    version = payload.version;
    return mirror;
  }

  return {
    getState: () => mirror,
    get seq() { return seq; },
    get version() { return version; },
    /* True while the event stream is open and pushing: a poll then only
       has to prove the server is still there (static/js/game/page.js). */
    get live() { return eventSource?.readyState === 1; },
    connect,
    refresh,

    /* fn is called immediately with the current slice, so a panel mounted
       after the first fetch paints straight away instead of waiting for the
       next change. */
    subscribe(selector, fn) {
      const initial = selector(mirror);
      const entry = { selector, fn, last: fingerprint(initial) };
      subscribers.add(entry);
      fn(initial, mirror);
      return () => subscribers.delete(entry);
    },

    /* Tell the server where the player has walked to. The client stays
       authoritative over movement -- it owns the input and redraws at 60fps --
       but the server needs the position for anything that reacts to WHERE the
       player is. Throttled here as well as on the server: the server drops
       reports below its own threshold, but a request per frame is wasteful
       whoever discards it. */
    async reportPosition(x, y, { force = false, stop = false, beat = null } = {}) {
      /* `force` is for the moment the player STOPS. A throttle that also
         swallows the last value in a run is not a throttle, it is a lost
         update: they came to rest between two thresholds, nothing further was
         sent, and the server's idea of where they are stayed a step behind
         them until they moved again -- which is exactly when something asks.

         `stop` ends a walk (game/travel.py) on the server as well, and
         `beat` says the walk's stop of that number has been reached. Neither
         is ever dropped, even from a position already reported: the report
         is carrying the news, not the coordinates. */
      // A server that has no position at all is told whatever this is, even
      // a position already sent: the earlier report went to a playthrough
      // that has since been replaced (a reset from another page), and the
      // guard below would otherwise keep the new one ignorant for as long
      // as the player stood still.
      const known = Number.isFinite(mirror?.location?.world_x);
      const plain = !force && !stop && beat == null;
      if (!stop && beat == null && known) {
        if (!force && lastReported
            && Math.hypot(x - lastReported.x, y - lastReported.y) < POSITION_STEP) return;
        if (lastReported && lastReported.x === x && lastReported.y === y) return;
      }
      // One plain report on the wire at a time. A fast walk sent a score a
      // second, they piled up on the server, and the walk's next stop (a
      // `beat`'s answer) queued behind them while the figure stood waiting.
      // A skipped report costs nothing: the next one, or the `force` on
      // stopping, carries where they are.
      if (plain && known && plainInFlight) return;
      lastReported = { x, y };
      if (plain) plainInFlight = true;
      try {
        return absorb(await request("/api/player/position", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ x, y, force, stop, beat }),
        }));
      } catch (error) {
        // Position is advisory: losing one report costs nothing, and the next
        // one supersedes it. Never surface this as a failed action.
        console.warn("position report failed:", error.message);
        return null;
      } finally {
        if (plain) plainInFlight = false;
      }
    },

    async command(text) {
      const payload = await request("/api/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: text, verbosity: savedVerbosity() }),
      });
      return absorb(payload);
    },

    /* Everybody stored in the world, [{uid, name, dead}], for a command
       that can reach anybody rather than only who is here (/apply_status). */
    async people() {
      return (await request("/api/people")).people || [];
    },

    /* How a message would be read, before it is sent (static/js/game/
       preview.js). Changes nothing on the server; {preview: null} when there
       is nothing to show. */
    async preview(text) {
      return request("/api/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: text }),
      });
    },

    /* The narration-length setting, sent when the player changes it. Also
       sent with each command above, which is what carries it after a reload:
       the field is restored from the browser, and the server would otherwise
       hold its own default until the number was touched again. */
    async setVerbosity(value) {
      return request("/api/verbosity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verbosity: value }),
      });
    },

    /* `at` ({x, y}) is where the player stands as they press enter: the
       server records it before judging the distance, since the last
       throttled position report can be a step behind them. */
    async enterPoi(uid, at = null) {
      const options = { method: "POST" };
      if (at) {
        options.headers = { "Content-Type": "application/json" };
        options.body = JSON.stringify({ x: at.x, y: at.y });
        lastReported = { x: at.x, y: at.y };
      }
      return absorb(await request(`/api/poi/${encodeURIComponent(uid)}/enter`, options));
    },

    /* Escape while that entry is still building the place: the server
       finishes the build and leaves the player outside. */
    async cancelEntry(uid) {
      return request(`/api/poi/${encodeURIComponent(uid)}/enter/cancel`, { method: "POST" });
    },

    /* Set the player walking across the overworld (game/travel.py): to the
       edge of a place ({ place: uid }) or to a point ({ x, y }). */
    async travel(target) {
      return absorb(await request("/api/travel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      }));
    },

    /* `walked`: walked into on foot in a grid city (city.scene.js), not
       clicked -- described only once the player stands there a while. */
    async moveToRoom(roomId, { walked = false } = {}) {
      return absorb(await request("/api/poi/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: roomId, ...(walked ? { walked: true } : {}) }),
      }));
    },

    /* Where the player stands on a city street, in the city's cells
       (game/service.py report_spot): what is set down or established there
       is kept at that spot. */
    async reportSpot(x, y) {
      return absorb(await request("/api/poi/spot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ x, y }),
      }));
    },

    /* Have a part of the place the player is in made ahead of time (a
       grid city's district or building, game/service.py prepare_section):
       the city's loading zones. Answers at once; nothing to absorb. */
    async prepareSection(uid) {
      try {
        await request(`/api/poi/${encodeURIComponent(uid)}/prepare`, { method: "POST" });
      } catch { /* a loading zone missed only means a wait later */ }
    },

    /* Pause the world's clock, let it run, or run it fast. `name` is one of
       the loaded system's time_speeds rows (see game/clock.py); the server
       refuses anything else rather than guessing a rate. */
    async setTimeSpeed(name) {
      return absorb(await request("/api/time/speed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speed: name }),
      }));
    },

    /* A page of the scrollback older than line `before` (the newest page when
       null), with the rulings of its turns: {lines, rulings, more}. Not part
       of the projection, which carries the last 50 lines only. */
    async logPage(before, limit = 50) {
      const query = new URLSearchParams({ limit: String(limit) });
      if (before != null) query.set("before", String(before));
      return request(`/api/log?${query}`);
    },

    /* The player's journal (game/service.py). Entries are not part of the
       projection -- nothing else on the page reads them -- so each call
       answers with the whole list, newest first, and changes no state. */
    /* Everyone the current character has met who is not here, A to Z
       (game/known.py's `met`), for the Facts tab. Who IS here rides in the
       projection's `known_here`. */
    async knownPeople() {
      return (await request("/api/known/people")).people || [];
    },

    /* Every kind met in this world (game/bestiary.py's `seen`), for the
       Bestiary tab. Changes nothing. */
    async bestiary() {
      return (await request("/api/bestiary")).kinds || [];
    },

    async journal() {
      return (await request("/api/journal")).entries || [];
    },

    /* The world's lore for the World Lore tab (mapgen/world/lore.py's
       for_player): read, never written; the same for the whole world. */
    async worldLore() {
      return (await request("/api/world/lore")) || {};
    },

    async addJournalEntry(text, atSeconds) {
      return (await request("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, at_seconds: atSeconds }),
      })).entries || [];
    },

    async deleteJournalEntry(id) {
      return (await request(`/api/journal/${encodeURIComponent(id)}`, { method: "DELETE" })).entries || [];
    },

    /* Delete a carried item completely -- the whole stack, gone, not
       dropped (game/service.py's discard_item). */
    async discardItem(name) {
      return absorb(await request("/api/item/discard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }));
    },

    /* Tick or untick a power's "use on next relevant roll" box
       (game/service.py's ready_power). Not a turn. */
    async readyPower(name, power, on) {
      return absorb(await request("/api/item/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, power, on }),
      }));
    },

    /* The card's Use button on a power that works on its holder alone
       (game/service.py's use_item): ruled at once, told in the next
       passage; in a fight, a turn like any other. */
    async useItem(name) {
      return absorb(await request("/api/item/use", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }));
    },

    /* `count` of one thing across the loot window, to "me" or "them" (game/service.py's
       loot_move), and the window shut (loot_close). Not turns. */
    async lootMove(key, to, count = 1) {
      return absorb(await request("/api/loot/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, to, count }),
      }));
    },

    /* The card of a thing on whoever the loot window is open on, as the
       inventory draws one (game/service.py's loot_card). */
    async lootCard(key) {
      return (await request(`/api/loot/card?key=${encodeURIComponent(key)}`)).card;
    },

    async lootClose() {
      return absorb(await request("/api/loot/close", { method: "POST" }));
    },

    async exitPoi() {
      return absorb(await request("/api/poi/exit", { method: "POST" }));
    },

    /* The dev "clear state" action: wipe the playthrough AND the world's
       people, conversations and exploration (game/state.py's reset_state).
       The server answers with a whole fresh snapshot rather than patches,
       so this replaces the mirror the same way a `reset` delta would. */
    async reset() {
      return absorb(await request("/api/reset", { method: "POST" }));
    },

    /* Save slots (game/saves.py). A load or an undo answers with a whole
       fresh snapshot, like reset, and is absorbed the same way. */
    async listSaves() {
      return (await request("/api/saves")).saves || [];
    },

    async save(name) {
      return request("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
    },

    async load(name) {
      return absorb(await request("/api/load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }));
    },

    async undo() {
      return absorb(await request("/api/undo", { method: "POST" }));
    },
  };
}

export const store = createStore();
