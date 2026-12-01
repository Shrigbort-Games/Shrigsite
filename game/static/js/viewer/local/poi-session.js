/* Being inside a POI: entering, moving between rooms, leaving, and the
   "walk onto a POI and press Enter" prompt that precedes it.

   Owns when the player changes rooms; it no longer owns the resulting data.
   Entering and moving go through the shared store (static/js/store.js), and
   the room graph is read back from the mirrored state -- so the local map,
   the terminal, and any later panel are all looking at the same revision of
   the same state rather than each parsing its own response body. */
import { store } from "../../store.js";

export function createPoiSession({ state, rooms, markers, onChange, onError, onRefused }) {
  let nearest = null;
  // The room `showLocal` last actually drew, and (while a click-driven move
  // is in flight) the room it is headed to -- so the mirror subscription
  // below can tell a move it already knows about from one that arrived some
  // other way and needs a render of its own.
  let lastShownRoomUid = null;
  let pendingRoomUid = null;

  function showLocal({ ifShown = false } = {}) {
    const local = store.getState()?.local;
    if (!local) return;
    state.inPoi = true;
    state.movementEnabled = false;
    state.localCenter = rooms.render(local);
    lastShownRoomUid = local.current_room?.uid ?? null;
    onChange("local", { ifShown });
  }

  // Inside or out is the server's to say, and the mirror's `local` says it
  // for every way in -- the Enter key, a typed "go into the Hollow", a walk
  // that ends at the door, a reload -- and every way out. The map follows it
  // here. It used to switch views only from the Enter key and the exit
  // button, so a typed way in told the player they were inside while the map
  // stayed on the overworld.
  let shownPoiUid = null;

  async function follow(uid) {
    if (uid === shownPoiUid) return;
    shownPoiUid = uid;
    if (uid == null) {
      state.inPoi = false;
      state.movementEnabled = true;
      rooms.dispose();
      onChange("world");
      return;
    }
    // The floor plan is fetched once the server has let them in: an
    // unbuilt place has no plan until entering builds it.
    await rooms.prepare?.(uid);
    if (shownPoiUid === uid) showLocal();
  }

  // The place being walked into while the server answers (a place nobody has
  // built yet takes seconds). The player is held still until it lands, unless
  // Escape calls it off (cancelEntry).
  let entering = null;

  async function enter(uid) {
    if (entering) return;
    entering = uid;
    state.movementEnabled = false;
    try {
      await store.enterPoi(uid, { x: state.player.x, y: state.player.y });
    } catch (error) {
      // A refusal is the game's answer, said briefly and gone; only a real
      // failure is reported as one.
      (error.refused ? onRefused : onError)(error.message);
    } finally {
      if (entering === uid) entering = null;
      // Still outside (refused, or called off): free again. Inside, `follow`
      // keeps them still; the mirror says inside before the map has switched.
      if (!entering && store.getState()?.local?.poi_uid == null) state.movementEnabled = true;
    }
  }

  // Free to walk again at once; the server builds the place anyway and then
  // leaves the player outside it.
  function cancelEntry() {
    if (!entering) return false;
    const uid = entering;
    entering = null;
    state.movementEnabled = true;
    store.cancelEntry(uid).catch((error) => onError(error.message));
    return true;
  }

  // Clicks made faster than the server answers used to fire overlapping
  // requests: the server saw them in any order (so a click from a room the
  // player had not "reached" yet was refused), and every answer redrew the
  // whole map. Moves now go one at a time, in click order, and the map is
  // redrawn once the last queued one has landed.
  let moveChain = Promise.resolve();
  let movesQueued = 0;

  function move(roomId) {
    pendingRoomUid = roomId;
    movesQueued += 1;
    moveChain = moveChain.then(async () => {
      try {
        await store.moveToRoom(roomId);
      } catch (error) {
        (error.refused ? onRefused : onError)(error.message);
      } finally {
        movesQueued -= 1;
        if (movesQueued === 0) {
          pendingRoomUid = null;
          showLocal();
        }
      }
    });
    return moveChain;
  }

  // A room change reaches the mirror the same way whether the player clicked
  // a room on the map or typed their way through an exit -- `/move <room>`,
  // or prose the server reads the same way (game/chat/session.py). A click
  // pops and redraws itself (`move` above, and the raycast handler that pops
  // the room the instant it is clicked, before the server even answers), but
  // nothing previously repainted the local map for a room change that
  // arrived any other way: it sat correctly updated in the mirror, invisible
  // until something else -- a reload calling `restore()` -- happened to call
  // `showLocal()` again. Watching the mirror directly is what a text-driven
  // move was missing.
  store.subscribe(
    (mirror) => mirror?.local?.current_room?.uid ?? null,
    (uid) => {
      // Mid-chain answers are redrawn once, by the last queued move.
      if (!state.inPoi || uid == null || uid === lastShownRoomUid || movesQueued > 0) return;
      // A click already started this exact room's pop optimistically
      // (before the server even answered); starting it again here would
      // restart the animation partway through instead of letting it finish.
      if (uid !== pendingRoomUid) rooms.popRoom(uid);
      showLocal();
    },
  );

  // A gate opened in play (game/gates.py) changes a passage, not the room:
  // redraw so its red door turns back to a plain one without a reload.
  store.subscribe(
    (mirror) => (mirror?.local?.passages || [])
      .filter((p) => p.locked).map((p) => `${p.from_room_id}|${p.to_room_id}`).join(","),
    () => {
      if (!state.inPoi || movesQueued > 0 || !store.getState()?.local) return;
      showLocal({ ifShown: true });
    },
  );

  async function leave() {
    // A refused exit leaves the player INSIDE: the server says no while a
    // fight is running, and tearing the local view down anyway would put the
    // viewer on the overworld while the server still had the player in the
    // room. The refusal's own sentence is already in the log, said by the
    // game (game/announce.py's CANNOT_LEAVE_FIGHT), so it is not reported
    // here as a failure as well.
    try {
      await store.exitPoi();
    } catch (error) {
      if (!error.refused) onError(error.message);
    }
  }

  return {
    enter,
    cancelEntry,
    get entering() { return entering; },
    move,
    leave,
    /* Whether the player is standing on an enterable POI right now. Recomputed
       from their position each frame rather than polled on a timer. */
    refreshPrompt() {
      nearest = state.inPoi ? null
        : markers.nearestPoi(store.getState()?.location?.entry_radius);
      return nearest;
    },
    get nearest() { return nearest; },
    /* Starts following the mirror once the map is standing. Its first call
       restores a session that was already inside a POI -- the server keeps
       that state per player, across restarts too, so a page reload should
       not silently teleport them back outside. */
    async restore() {
      try {
        // Boot connects before it can place the player, so by the time this
        // runs the snapshot is normally already here; connecting a second
        // time would refetch it and reopen the event stream for nothing.
        if (!store.getState()) await store.connect();
      } catch (error) {
        onError(error.message);
      }
      // Settles once the first view is up -- the world, or a reload's place
      // with its floor plan drawn -- so boot keeps the map black until then.
      let first = null;
      store.subscribe((mirror) => mirror?.local?.poi_uid ?? null, (uid) => {
        const done = follow(uid);
        first ??= done;
      });
      await first?.catch((error) => onError(error.message));
    },
  };
}
