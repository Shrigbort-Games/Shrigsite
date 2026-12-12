/* The page chrome around the canvas: view tabs, the POI prompt bar, the local
   room heading. All DOM, no rendering -- so the scene modules never touch
   document, and this never touches three.js. */

const elements = {
  tabWorld: document.getElementById("tab-world"),
  tabLocal: document.getElementById("tab-local"),
  prompt: document.getElementById("poi-prompt"),
  promptText: document.getElementById("poi-prompt-text"),
  hud: document.getElementById("local-hud"),
  hudName: document.getElementById("local-structure-name"),
  hudDescription: document.getElementById("local-room-description"),
  rotateLeft: document.getElementById("voxel-rotate-left"),
  rotateRight: document.getElementById("voxel-rotate-right"),
  clearState: document.getElementById("clear-state"),
  coords: document.getElementById("world-coords"),
  ground: document.getElementById("ground-readout"),
  moveSpeed: document.getElementById("move-speed"),
  clock: document.getElementById("world-clock"),
  weather: document.getElementById("world-weather"),
  speeds: document.getElementById("time-speeds"),
  restZoom: document.getElementById("rest-zoom"),
  // Every compass on the page with its points by label.
  compasses: [...document.querySelectorAll("svg.compass")].map((svg) => ({
    svg,
    points: new Map([...svg.querySelectorAll("[data-dir]")].map((group) => [group.dataset.dir, group])),
  })),
  // The controls that mean something in one view only, each marked with the
  // view it belongs to. The game page has none: its map switches are in the
  // settings menu, where all of them stay up whichever view is showing.
  viewOnly: [...document.querySelectorAll("[data-view]")],
};

// The last thing written to the coordinate readout. Walking asks for an
// update every frame and the position it reports is a float, so without this
// the DOM would be rewritten sixty times a second to say the same thing.
let shownCoords = null;
// Same for the ground readout under the player's feet.
let shownGround = null;
// Same for the movement-speed badge: Shift changes it, nothing else does.
let shownMoveSpeed = null;
// Same idea for the compass: it is asked every frame, and the camera only
// turns when the user turns it.
let shownBearings = null;
// Which speed buttons are currently drawn, so the row is rebuilt when the
// system's vocabulary arrives and not on every revision of the clock.
let shownSpeeds = null;

/* The one fast-forward button: shows the step the world is on, remembers it
   so the next press knows where to go, and names the step that press gives.
   Returns whether the world is on any fast step at all. */
function paintFastButton(button, steps, current) {
  const step = steps.find((row) => row.name === current);
  button.dataset.speed = step ? step.name : "";
  button.textContent = step ? `▶▶ ${step.label}` : "▶▶";
  const next = steps[step ? (steps.indexOf(step) + 1) % steps.length : 0];
  button.title = `Fast forward -- press for ${next.label} `
    + `(${next.rate} seconds of game time every real second)`;
  return Boolean(step);
}

/* The one play/pause button: says what a press does, and remembers whether
   the world is running so the press knows which way to go. Fast forward
   counts as running, so a press there pauses too. */
function paintPlayButton(button, running) {
  button.dataset.running = String(running);
  button.textContent = running ? "❚❚ Pause" : "▶ Play";
  button.title = running ? "Stop time" : "Let time run";
}

function speedButton(flag, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset[flag] = "";
  button.addEventListener("click", () => onClick(button));
  return button;
}

/* The play/pause toggle and the fast-forward button, each only when the
   system has the rows it needs. */
function speedButtons(play, pause, steps, onSetSpeed) {
  const buttons = [];
  if (play && pause) {
    buttons.push(speedButton("toggle", (button) =>
      onSetSpeed(button.dataset.running === "true" ? pause.name : play.name)));
  }
  if (steps.length) {
    buttons.push(speedButton("fast", (button) => {
      const at = steps.findIndex((row) => row.name === button.dataset.speed);
      // Not on a step yet (paused or play) starts at the first one; on the
      // last one wraps round to it.
      onSetSpeed(steps[at < 0 ? 0 : (at + 1) % steps.length].name);
    }));
  }
  return buttons;
}

/* The slider is logarithmic: the useful spans run from a dozen voxels to
   thousands, and a linear bar spent nearly all its travel on the widest
   views. Position 0..SLIDER_STEPS maps to span min..max, so every doubling
   of the view is the same distance along the bar. */
const SLIDER_STEPS = 1000;
let spanMin = 1;
let spanMax = 2;
const spanAt = (position) => spanMin * (spanMax / spanMin) ** (position / SLIDER_STEPS);
const positionOf = (span) => SLIDER_STEPS * Math.log(span / spanMin) / Math.log(spanMax / spanMin);

/* One tick per doubling, drawn as background stripes on the input itself so
   they line up with the thumb's travel. The input is dir="rtl", so a span's
   tick sits at (1 - position) from the left. */
function tickBackground() {
  const ticks = [];
  for (let span = 2 ** Math.ceil(Math.log2(spanMin)); span <= spanMax; span *= 2) {
    const left = 1 - positionOf(span) / SLIDER_STEPS;
    ticks.push(`linear-gradient(currentColor, currentColor) calc(7px + (100% - 14px) * ${left.toFixed(4)}) 100% / 1px 7px no-repeat`);
  }
  return ticks.join(", ");
}

/* Shows the compass, or hides it while the map has no north (`shown` false). */
function showCompass(shown) {
  for (const compass of elements.compasses) {
    // An <svg> has no `hidden` property and the browser's [hidden] rule
    // does not reach it, so the attribute is set and the stylesheet hides it.
    compass.svg.toggleAttribute("hidden", !shown);
  }
}

/* The room's name opens and shuts its description. Left as the player set
   it from room to room: someone reading every room keeps it open, someone
   watching the map keeps it shut. */
function toggleDescription() {
  const open = elements.hudName.getAttribute("aria-expanded") !== "true";
  elements.hudName.setAttribute("aria-expanded", String(open));
  elements.hudDescription.hidden = !open || !elements.hudDescription.textContent;
}

export function createUi({ onSelectView, onRotate, onClearState, onRestSpan, onSetSpeed }) {
  elements.tabWorld?.addEventListener("click", () => onSelectView("world"));
  elements.hudName?.addEventListener("click", () => { toggleDescription(); elements.hudName.blur(); });
  /* The slider's value IS the ground span C frames, in world units; the
     input is dir="rtl" so that dragging right means closer, which is what a
     zoom slider is expected to do, without a second unit to convert. `input`
     rather than `change` so the camera follows the thumb while it is being
     dragged -- the whole point is seeing what C will give you. */
  elements.restZoom?.addEventListener("input", () => onRestSpan(spanAt(Number(elements.restZoom.value))));
  /* Let go of the slider and the keys are the game's again. The key handler
     (core/input.js) ignores every key while an <input> has focus, which is
     right for a text field and wrong here: after adjusting this, C and WASD
     did nothing until the map was clicked. `change` fires on release, so
     arrow keys still nudge the thumb while it is held. */
  elements.restZoom?.addEventListener("change", () => elements.restZoom.blur());
  elements.tabLocal?.addEventListener("click", () => onSelectView("local"));
  // Signs follow camera.js's mirrored projection, where a growing azimuth
  // turns the picture clockwise.
  elements.rotateLeft?.addEventListener("click", () => onRotate(Math.PI / 4));
  elements.rotateRight?.addEventListener("click", () => onRotate(-Math.PI / 4));
  /* The confirmation moved into onClearState (viewer/main.js): the game page
     reaches the same action by typing /clear, with no button to hang it on,
     and one of the two routes to deleting every NPC in the world asking
     first is not a safeguard. This handler keeps only what is about the
     button itself -- that it goes dead and says so while the work runs. */
  elements.clearState?.addEventListener("click", async () => {
    const button = elements.clearState;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "resetting…";
    try {
      await onClearState();
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  return {
    /* The world's clock, already in words from the server ("Day 2, 14:20
       (afternoon)") -- what a day is called and what hour it starts at are
       the rule system's to say, so nothing is formatted here. */
    setClock(text) {
      if (!elements.clock) return;
      elements.clock.hidden = !text;
      if (text) elements.clock.textContent = text;
    },
    /* The sky out of doors where the player stands (game/weather.py): one
       word beside the clock (a rule between them, dungeon.css), what it does
       on hover; hidden indoors. */
    setWeather(weather) {
      if (!elements.weather) return;
      elements.weather.hidden = !weather;
      if (!weather) return;
      elements.weather.textContent = weather.label;
      elements.weather.title = weather.means || "";
    },
    /* The pause/play/fast-forward row, built from the speeds the loaded
       system authored (schemas/game.yaml's TimeSpeed) rather than from a set
       of buttons in the markup -- a system with no speeds shows no row.

       Rows arrive slowest first. The first stopped row and the first running
       row (paused, play) share ONE toggle button; every row past play is a
       fast-forward step, and they share one more button that moves to the
       next step on each press (x10, x30, x100) and wraps back to the first.
       A system with a single running row therefore shows no fast button. */
    setSpeeds(rows, current) {
      const container = elements.speeds;
      if (!container) return;
      const firstRunning = rows.findIndex((row) => row.rate > 0);
      const play = rows[firstRunning];
      const pause = rows.find((row) => !(row.rate > 0));
      const steps = firstRunning < 0 ? [] : rows.slice(firstRunning + 1);
      const key = rows.map((row) => row.name).join(" ");
      if (key !== shownSpeeds) {
        shownSpeeds = key;
        container.replaceChildren(...speedButtons(play, pause, steps, onSetSpeed));
      }
      container.hidden = !rows.length;
      const running = rows.find((row) => row.name === current)?.rate > 0;
      for (const button of container.children) {
        if (button.dataset.toggle !== undefined) paintPlayButton(button, running);
        const active = button.dataset.fast !== undefined
          ? paintFastButton(button, steps, current) : current === play?.name;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      }
    },
    /* Bounds and current value of the C-zoom slider, from the camera code
       that owns them, so the markup does not carry a second copy. */
    setRestSpan({ min, max, step, value }) {
      const input = elements.restZoom;
      if (!input) return;
      spanMin = min;
      spanMax = max;
      input.min = "0";
      input.max = String(SLIDER_STEPS);
      input.step = "1";
      input.value = String(Math.round(positionOf(value)));
      input.style.background = tickBackground();
    },
    /* Keep the thumb on the zoom the camera is actually at, so the slider
       reads as the view's zoom rather than a separate setting that only C
       applies. Cheap enough to call every frame: the DOM is written only
       when the rounded position moves. Never while the slider itself has
       focus -- that is the user dragging, and the camera is following them,
       not the other way round. */
    showRestSpan(value) {
      const input = elements.restZoom;
      if (!input || input === document.activeElement) return;
      const position = String(Math.round(positionOf(value)));
      if (position !== input.value) input.value = position;
    },
    setView(name, { canEnterLocal }) {
      const local = name === "local";
      elements.tabWorld?.classList.toggle("active", !local);
      elements.tabLocal?.classList.toggle("active", local);
      elements.tabWorld?.setAttribute("aria-selected", String(!local));
      elements.tabLocal?.setAttribute("aria-selected", String(local));
      if (elements.tabLocal) elements.tabLocal.disabled = !canEnterLocal;
      if (elements.hud) elements.hud.hidden = !local;
      for (const control of elements.viewOnly) control.hidden = control.dataset.view !== name;
    },
    /* Where the player is standing, in world cells.

       Rounded, because the walk integrates position from elapsed time and so
       lands on fractions the map has no way to mean -- a cell is a voxel, and
       half a voxel is not a place. Pass no position to hide the readout,
       which is what the local view does: the room graph has its own
       coordinate space and the world position would be a stale number
       sitting under a floor plan it does not describe. */
    setCoords(x, y) {
      if (!elements.coords) return;
      const text = Number.isFinite(x) && Number.isFinite(y)
        // The cell the player stands in: a block spans x..x+1, so a player
        // at 215.5 is on cell 215, which Math.round would report as 216.
        ? `X ${Math.floor(x)}  Y ${Math.floor(y)}` : null;
      if (text === shownCoords) return;
      shownCoords = text;
      elements.coords.hidden = !text;
      if (text) elements.coords.textContent = text;
    },
    /* Where the player is: the planned region they are standing in, and
       what is under their feet -- a palette name like "temperate_forest",
       shown as words. The region is dropped where the map has none (the
       sea, or a world generated before regions). Pass nothing to hide the
       whole readout, as the local view does. */
    /* Two labelled lines, the wide area first and the ground under the
       player's feet second: run together on one line, "Glacial Tundras ·
       On: Glacial Pine Forest" read as one long name. */
    setGround(name, region) {
      if (!elements.ground) return;
      const rows = [["Region", region], ["Ground", name ? name.replace(/_/g, " ") : null]]
        .filter(([, value]) => value);
      const text = rows.map((row) => row.join(":")).join("|") || null;
      if (text === shownGround) return;
      shownGround = text;
      elements.ground.hidden = !text;
      elements.ground.replaceChildren(...rows.map(([label, value]) => {
        const row = document.createElement("div");
        row.className = "ground-row";
        const tag = document.createElement("span");
        tag.className = "ground-label";
        tag.textContent = label;
        const shown = document.createElement("span");
        shown.className = "ground-value";
        shown.textContent = value;
        row.append(tag, shown);
        return row;
      }));
    },
    /* How fast the player walks, as the multiplier Shift has them on. Shown
       at all times, including at 1x: a badge that appears only when the
       player is already fast is no help in finding out that Shift does
       anything. Pass nothing to hide it, as the local view does -- the room
       graph is not walked at world speed. */
    setMoveSpeed(multiplier) {
      if (!elements.moveSpeed) return;
      const text = multiplier ? `${multiplier}x` : null;
      if (text === shownMoveSpeed) return;
      shownMoveSpeed = text;
      elements.moveSpeed.hidden = !text;
      if (text) elements.moveSpeed.textContent = text;
    },
    /* Where each compass point lies on screen: a list of [label, degrees],
       the angle clockwise from screen-up, one per <g data-dir> in the
       markup. The caller works the bearings out from the camera, so this
       never has to know which world axis north is. Pass nothing
       to hide the compass, as the local view does over a room graph, which
       has no north. Both compasses are turned, so a swap shows the new one
       already pointing the right way. */
    setCompass(bearings) {
      if (!elements.compasses.length) return;
      const key = bearings
        ? bearings.map(([label, degrees]) => `${label}${Math.round(degrees)}`).join(" ") : null;
      if (key === shownBearings) return;
      shownBearings = key;
      showCompass(key !== null);
      if (key === null) return;
      for (const [label, degrees] of bearings) {
        const heading = Math.round(degrees);
        for (const compass of elements.compasses) {
          const group = compass.points.get(label);
          if (!group) continue;
          // Swing the point out to its bearing, then turn the letter back
          // upright about its own spot.
          group.setAttribute("transform", `rotate(${heading})`);
          // Only the four quarters are lettered; the points between are ticks.
          group.querySelector("text")?.setAttribute("transform", `rotate(${-heading})`);
        }
      }
    },
    setPrompt(text) {
      if (!elements.prompt) return;
      elements.prompt.hidden = !text;
      if (text) elements.promptText.textContent = text;
    },
    /* The heading names the room the player is standing in -- the structure
       is the same for every room inside it, so showing it here reads as a
       stuck label. */
    /* The room the player is in, and the floor it is on where the place
       has a floor plan with more than one ("2F", "B1"). */
    setRoom(view, floor = null) {
      if (!elements.hudName || !view) return;
      const room = view.current_room;
      const name = room?.name || view.structure_name || view.poi_name || "";
      elements.hudName.textContent = floor ? `${name} · ${floor}` : name;
      elements.hudDescription.textContent = room?.description || "";
      elements.hudDescription.hidden = elements.hudName.getAttribute("aria-expanded") !== "true"
        || !elements.hudDescription.textContent;
    },
  };
}
