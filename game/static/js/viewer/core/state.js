/* Application state: data only, no logic. Every field is written by exactly
   one module, named below, so "who changed this?" has a single answer. */

export function createState() {
  return {
    // written by main.js, from /api/world/map
    map: null,          // the /api/world/map payload
    worldWidth: 0,
    worldHeight: 0,

    // written by terrain/window-loader.js
    window: null,       // the whole map: { originX, originY, step, width, height, level, biome }

    // written by markers/player.js
    player: { x: 0, y: 0 },
    movementEnabled: true,
    // Whether WASD and the arrow keys walk the player by hand. Off in play,
    // where a walk is a double-click or a typed order; a debugging switch
    // in the settings menu. Written by main.js.
    freeMovement: false,
    // A walk in progress (game/travel.py), as the server projects it at
    // location.travel ({kind, label, goal, stop: {x, y, n}}), or null.
    // Written by main.js: from the store when the server sets it, back to
    // null the moment the player stops it.
    travel: null,
    // Which step of the movement-speed ladder the player is on: an index
    // into main.js's MOVE_SPEED_STEPS, cycled by Shift. Written by input.js.
    speedStep: 0,
    followPlayer: false,
    // Whether the view still belongs to the player: true until a pan drag
    // takes it somewhere else, true again on recenter. Zooming does not
    // clear it, even though zoom pivots on the cursor and so leaves the
    // player off-center -- that is exactly the case where rotation should
    // still spin around the player. Written by input.js and main.js.
    cameraOnPlayer: true,

    // written by main.js, from /api/pois
    pois: [],

    // written by local/poi-session.js
    inPoi: false,
    localCenter: null,

    // written by terrain/textures.js's biomeLuts, read by the level pass
    waterLut: null,
    seaLevelLut: null,
    wayLut: null,
  };
}
