/* The point-of-interest HUD: a name tag over every POI on screen, and an
   arrow at the screen edge for the nearest ones that are not.

   The markers themselves are small coloured pillars, easy to lose against
   busy ground and impossible to see at all once they are off the edge of
   the view; this layer is what makes them findable. DOM, not three.js --
   text is what the canvas renders worst, and the tags need none of the
   depth handling the markers do. Like ui.js it never touches three.js, but
   unlike ui.js it does read the camera, because where a tag sits IS the
   projection of its POI. */
import { worldDeltaToScreen } from "./core/camera.js";
import { SITE_COLORS, POI_COLOR, PLAYER_COLOR } from "./markers/markers.js";

// How far inside the viewport an edge arrow sits, in pixels, so the whole
// tag stays readable rather than half clipped.
const EDGE_INSET = 34;
// Gap kept between an edge tag's box and the viewport edge.
const EDGE_MARGIN = 6;
// Gap between the top of a marker and the tag standing over it.
const LABEL_LIFT = 6;
// A far POI's icon (ring, or a city's battlement) is a pin on the map: its
// foot stands this many pixels over the place's ground point, at least
// ICON_LIFT_MIN and at most ICON_LIFT_MAX whatever the model's height, zoom
// or tilt. Standing on the model's far top corner, as a name card does, put
// a city's icon a screen's worth above the city and swung it with every tilt.
const ICON_LIFT_MIN = 4;
const ICON_LIFT_MAX = 24;
// Pixels of slack past the viewport a POI can be and still count as on
// screen, so a tag does not flip to an edge arrow the moment its pillar's
// centre crosses the edge while half of it is still visible.
const ONSCREEN_SLACK = 12;
// Edge arrows are capped to the nearest few: every POI in the world pinned
// around the border reads as noise, not as directions.
const MAX_EDGE_ARROWS = 6;
// And to places within this many cells of the player: an arrow to a place
// a thousand cells off is no help finding the way.
const EDGE_CUTOFF = 300;
// Within this many cells of the player a tag shows the POI's name; further
// out it is only a pointer in the POI's colour. Names everywhere turned a
// zoomed-out map into a wall of text over the places it was naming.
const NAME_RADIUS = 60;
// Edge tags shrink with distance, on a log scale: EDGE_SIZE_MAX px at
// NAME_RADIUS or nearer, down to EDGE_SIZE_MIN px at EDGE_FAR cells and beyond.
const EDGE_SIZE_MAX = 14;
const EDGE_SIZE_MIN = 9;
const EDGE_FAR = 2000;
// The plumb bob over the player shows once their figure is drawn shorter
// than this many CSS pixels (about 23 at its full size): zoomed out, the
// figure shrinks to a speck that is easy to lose on the map.
const BOB_BELOW_PX = 16;
// Gap between the top of the figure and the tip of the bob.
const BOB_LIFT = 2;
// The bob as pixel art, one row per string: O outline, Y the player's
// yellow, H a lighter glint, "." empty. Drawn two CSS pixels per pixel.
const BOB_PIXELS = [
  "..OOOOO..",
  ".OYYYYYO.",
  "OYHHYYYYO",
  "OYHYYYYYO",
  "OYYYYYYYO",
  "OYYYYYYYO",
  ".OYYYYYO.",
  ".OYYYYYO.",
  "..OYYYO..",
  "..OYYYO..",
  "...OYO...",
  "....O....",
];

/* An SVG of BOB_PIXELS: one path per colour, each pixel a unit square. */
function bobSvg() {
  const paths = { O: "", Y: "", H: "" };
  BOB_PIXELS.forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell in paths) paths[cell] += `M${x} ${y}h1v1h-1z`;
  }));
  return `<svg viewBox="0 0 ${BOB_PIXELS[0].length} ${BOB_PIXELS.length}" shape-rendering="crispEdges" aria-hidden="true">`
    + `<path class="bob-line" d="${paths.O}"/><path class="bob-fill" d="${paths.Y}"/>`
    + `<path class="bob-glint" d="${paths.H}"/></svg>`;
}

function edgeSize(distance) {
  const t = Math.log(Math.max(distance, NAME_RADIUS) / NAME_RADIUS) / Math.log(EDGE_FAR / NAME_RADIUS);
  return Math.round(EDGE_SIZE_MAX - (EDGE_SIZE_MAX - EDGE_SIZE_MIN) * Math.min(t, 1));
}

function capital(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/* "3/5": where a word sits on its scale (lowest first), "" with no scale. */
function onScale(word, scale) {
  const at = (scale || []).indexOf(word);
  return at < 0 ? "" : `${at + 1}/${scale.length}`;
}

/* The part of the canvas the tags may use, in canvas pixels. The page's
   own chrome -- the toolbar and the footer on the viewer page -- is laid
   over the canvas rather than beside it, so a tag pinned to the true edge
   lands under a bar and is never seen. The stylesheet says how much to
   keep clear, as the layer's padding, which is the one place a CSS media
   query can change it for a narrow window without this code knowing. */
function safeArea(container, size) {
  const style = getComputedStyle(container);
  return {
    left: parseFloat(style.paddingLeft) || 0,
    top: parseFloat(style.paddingTop) || 0,
    right: size.width - (parseFloat(style.paddingRight) || 0),
    bottom: size.height - (parseFloat(style.paddingBottom) || 0),
  };
}

/* Boxes edge tags must not cover, in the layer's own pixels: the HUD laid
   over the map -- compass, ground readout, ENTER prompt. Measured each frame
   because the prompt wraps to more lines on a narrow map. */
function obstacleBoxes(container) {
  const stage = container.parentElement;
  if (!stage) return [];
  const origin = container.getBoundingClientRect();
  return [...stage.querySelectorAll(".compass, .ground-readout, .poi-prompt")]
    // An <svg> (the compass) has no `hidden` property, so the attribute.
    .filter((element) => !element.hasAttribute("hidden"))
    .map((element) => {
      const box = element.getBoundingClientRect();
      return {
        x: box.left - origin.left + box.width / 2, y: box.top - origin.top + box.height / 2,
        hw: box.width / 2, hh: box.height / 2,
      };
    });
}

/* An edge tag that collides with a box already placed steps inward, away
   from the edge it is pinned to, until it clears them all. Each step goes
   just clear of the box it hit, and never past the far side of the safe
   area: a step of the tag's own width sent a wide name tag across the
   whole view, to hang off the opposite edge pointing back the way it came. */
function clearOfPlaced(placed, { ex, ey, halfTagW, halfTagH, safe, halfW, halfH }) {
  const onSide = ex <= safe.left + halfTagW + 1 || ex >= safe.right - halfTagW - 1;
  const dirX = onSide ? Math.sign(halfW - ex) : 0;
  const dirY = onSide ? 0 : Math.sign(halfH - ey);
  const hit = () => placed.find((box) =>
    Math.abs(box.x - ex) < box.hw + halfTagW && Math.abs(box.y - ey) < box.hh + halfTagH);
  for (let guard = 0, box = hit(); box && guard < MAX_EDGE_ARROWS * 2; guard += 1, box = hit()) {
    const [lastX, lastY] = [ex, ey];
    if (dirX) ex = Math.max(safe.left + halfTagW, Math.min(safe.right - halfTagW, box.x + dirX * (box.hw + halfTagW)));
    if (dirY) ey = Math.max(safe.top + halfTagH, Math.min(safe.bottom - halfTagH, box.y + dirY * (box.hh + halfTagH)));
    // Pressed against the far side and still overlapping: better covered
    // than off screen.
    if (ex === lastX && ey === lastY) break;
  }
  return [ex, ey];
}

export function createPoiHud(container, { onHover } = {}) {
  // uid -> tag element. Tags outlive frames; only their placement changes.
  const tags = new Map();
  // uid -> the last text written to each tag's distance span, so walking
  // does not rewrite the DOM every frame to say the same number.
  const shownDistances = new Map();

  /* A hovered tag takes the pointer (game.css), which would leave the map
     dead over the very place the player wants to look at. A tag is mostly
     read -- it grows to fit, never scrolls; a double-click on it walks to
     the place (main.js, placeAt) -- so
     its wheel and presses are handed on to the map canvas beneath: the
     wheel zooms and a drag pans or rotates as it would anywhere. The press
     is the real pointer, so the canvas's pointer capture holds and the rest
     of the drag goes straight to it. */
  const forwardToCanvas = (Kind, extra) => (event) => {
    const canvas = container.parentElement?.querySelector("canvas");
    if (!canvas) return;
    event.preventDefault();
    canvas.dispatchEvent(new Kind(event.type, {
      clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY,
      ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
      button: event.button, buttons: event.buttons, bubbles: true, cancelable: true, ...extra(event),
    }));
  };
  container?.addEventListener("wheel", forwardToCanvas(WheelEvent, (event) => ({
    deltaX: event.deltaX, deltaY: event.deltaY, deltaZ: event.deltaZ, deltaMode: event.deltaMode,
  })), { passive: false });
  container?.addEventListener("pointerdown", forwardToCanvas(PointerEvent, (event) => ({
    pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
  })));
  // A right-drag rotates; its release must not open the browser's menu.
  container?.addEventListener("contextmenu", (event) => event.preventDefault());

  /* The place whose on-map tag the pointer is over, handed to onHover so
     its model on the map is lit (markers.setHighlight): the tag and the
     building it names are found as one. Edge arrows take no pointer. */
  /* The building's model under the pointer (hoverModel, from main.js) lights
     the place the same way: model and tag, and the tag opens to its full
     card (.poi-tag-lit, game.css). A hovered tag wins over a hovered model. */
  let hovered = null;
  let tagHovered = null;
  let modelHovered = null;
  const refreshHovered = () => {
    const uid = tagHovered ?? modelHovered;
    if (uid === hovered) return;
    tags.get(hovered)?.classList.remove("poi-tag-lit");
    hovered = uid;
    tags.get(hovered)?.classList.add("poi-tag-lit");
    onHover?.(uid);
  };
  const setHovered = (uid) => {
    tagHovered = uid;
    refreshHovered();
  };
  // A tag removed or the layer hidden: nothing is hovered any more.
  const clearHovered = () => {
    tagHovered = null;
    modelHovered = null;
    refreshHovered();
  };
  const tagUid = (element) => element?.closest?.(".poi-tag[data-uid]:not(.poi-tag-edge)")?.dataset.uid ?? null;
  container?.addEventListener("pointerover", (event) => setHovered(tagUid(event.target)));
  // The layer itself takes no pointer, so leaving a tag is its pointerout,
  // to whatever the pointer went to (the canvas, another tag, nothing).
  container?.addEventListener("pointerout", (event) => {
    const to = event.relatedTarget;
    setHovered(to && container.contains(to) ? tagUid(to) : null);
  });

  /* The player's own edge arrow, in the orb's yellow: shown only once the
     camera is panned far enough that the orb is off screen, pointing the
     way back to it with the distance from the view's centre. */
  const playerTag = (() => {
    if (!container) return null;
    const tag = document.createElement("div");
    tag.className = "poi-tag poi-tag-edge poi-tag-far poi-tag-player";
    tag.style.setProperty("--poi-color", `rgb(${PLAYER_COLOR.join(", ")})`);
    tag.hidden = true;
    const arrow = document.createElement("span");
    arrow.className = "poi-tag-arrow";
    arrow.textContent = "➤";
    const distance = document.createElement("span");
    distance.className = "poi-tag-distance";
    tag.append(arrow, distance);
    container.append(tag);
    return tag;
  })();

  /* A plumb bob hung over the player while zoomed out: one rounded
     pixel-art teardrop, in the orb's yellow, its point just over the figure's head.
     Takes no pointer (game.css). */
  const playerBob = (() => {
    if (!container) return null;
    const bob = document.createElement("div");
    bob.className = "player-bob";
    bob.style.setProperty("--poi-color", `rgb(${PLAYER_COLOR.join(", ")})`);
    bob.hidden = true;
    bob.innerHTML = bobSvg();
    container.append(bob);
    return bob;
  })();

  /* Pin an off-screen tag to the view's edge along the line from screen
     centre to its target, clear of the boxes already placed this frame. */
  function pinToEdge(tag, sx, sy, { safe, halfW, halfH, placed }) {
    // Slide the point back along its line from screen centre until it
    // sits inside the inset border: the arrow then points from the
    // middle of the view toward the target, which is the direction to walk.
    const roomX = sx > 0 ? safe.right - EDGE_INSET - halfW : halfW - safe.left - EDGE_INSET;
    const roomY = sy > 0 ? safe.bottom - EDGE_INSET - halfH : halfH - safe.top - EDGE_INSET;
    const scale = Math.min(roomX / Math.abs(sx || 1e-6), roomY / Math.abs(sy || 1e-6));
    const degrees = (Math.atan2(sy, sx) * 180) / Math.PI;
    tag.hidden = false;
    tag.classList.add("poi-tag-edge");
    // The inset keeps the POINT inside the border; the tag around it is
    // a few hundred pixels wide, so at a corner half of it would still
    // hang off the edge. Its box is pulled back inside after the fact.
    const halfTagW = tag.offsetWidth / 2 + EDGE_MARGIN;
    const halfTagH = tag.offsetHeight / 2 + EDGE_MARGIN;
    let ex = Math.max(safe.left + halfTagW, Math.min(safe.right - halfTagW, halfW + sx * scale));
    let ey = Math.max(safe.top + halfTagH, Math.min(safe.bottom - halfTagH, halfH + sy * scale));
    [ex, ey] = clearOfPlaced(placed, { ex, ey, halfTagW, halfTagH, safe, halfW, halfH });
    placed.push({ x: ex, y: ey, hw: halfTagW, hh: halfTagH });
    tag.style.transform = `translate(${ex}px, ${ey}px) translate(-50%, -50%)`;
    tag.querySelector(".poi-tag-arrow").style.transform = `rotate(${degrees}deg)`;
  }

  function makeTag(poi) {
    const tag = document.createElement("div");
    tag.className = "poi-tag";
    // Which place a double-click on the tag walks to (placeAt).
    tag.dataset.uid = poi.uid;
    // The same colour the pillar is painted, so tag and marker read as one.
    const rgb = SITE_COLORS[poi.archetype] || POI_COLOR;
    tag.style.setProperty("--poi-color", `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
    tag.hidden = true;
    const arrow = document.createElement("span");
    arrow.className = "poi-tag-arrow";
    arrow.textContent = "➤";
    // A hollow ring, drawn in CSS rather than as a glyph so it sits dead
    // centre in its box: shown over a far-off pillar in place of the name.
    const ring = document.createElement("span");
    ring.className = "poi-tag-ring";
    // A large place (a city: docs/plans/plan-large-places.md) is a
    // battlement instead: three merlons, one line, as the ring is.
    if (poi.large) {
      ring.classList.add("poi-tag-keep");
      ring.innerHTML = `<svg viewBox="0 0 19 12" shape-rendering="crispEdges" aria-hidden="true">`
        + `<path d="M1 11V1H4V5H8V1H11V5H15V1H18V11Z"/></svg>`;
    }
    const name = document.createElement("span");
    name.className = "poi-tag-name";
    name.textContent = poi.label || poi.name || poi.uid;
    // How hard the place is (its difficulty, coloured by its tier 1-5) and
    // how hostile, each named and placed on its scale ("3/5"); its level
    // once it is built. Shown only while the tag is hovered (game.css),
    // near or far.
    const danger = document.createElement("span");
    danger.className = "poi-tag-danger";
    danger.textContent = poi.difficulty_name
      ? `Difficulty: ${capital(poi.difficulty_name)} ${onScale(poi.difficulty_name, poi.difficulty_scale)}` : "";
    danger.dataset.danger = String(poi.difficulty ?? 1);
    const hostility = document.createElement("span");
    hostility.className = "poi-tag-level";
    hostility.textContent = poi.hostility_name
      ? `Hostility: ${capital(poi.hostility_name)} ${onScale(poi.hostility_name, poi.hostility_scale)}` : "";
    const level = document.createElement("span");
    level.className = "poi-tag-level";
    level.textContent = poi.level != null ? `Level ${poi.level}` : "";
    // A thin rule between the name and the line under it, left out when
    // there is nothing under it to separate.
    const flourish = document.createElement("span");
    flourish.className = "poi-tag-flourish";
    if (danger.textContent || hostility.textContent || level.textContent) flourish.dataset.show = "";
    const distance = document.createElement("span");
    distance.className = "poi-tag-distance";
    tag.append(arrow, ring, name, flourish, danger, hostility, level, distance);
    container.append(tag);
    return tag;
  }

  /* Reconcile the tag set with the POI list, which main.js polls and
     replaces wholesale whenever it changes. */
  function sync(pois) {
    const seen = new Set();
    for (const poi of pois) {
      seen.add(poi.uid);
      // A site is built in place (game/poi_generation.py): same uid, now
      // with a name, a kind and a level. Its tag is drawn again to match.
      const tag = tags.get(poi.uid);
      const label = poi.label || poi.name || poi.uid;
      if (tag && tag.querySelector(".poi-tag-name").textContent !== label) {
        if (hovered === poi.uid) clearHovered();
        tag.remove();
        tags.delete(poi.uid);
        shownDistances.delete(poi.uid);
      }
      if (!tags.has(poi.uid)) tags.set(poi.uid, makeTag(poi));
    }
    for (const [uid, tag] of tags) {
      if (seen.has(uid)) continue;
      if (hovered === uid) clearHovered();
      tag.remove();
      tags.delete(uid);
      shownDistances.delete(uid);
    }
  }

  function setOpacity(tag, opacity) {
    const value = opacity >= 1 ? "" : String(opacity);
    if (tag.style.opacity !== value) tag.style.opacity = value;
  }

  function setDistance(uid, tag, text) {
    if (shownDistances.get(uid) === text) return;
    shownDistances.set(uid, text);
    tag.querySelector(".poi-tag-distance").textContent = text;
  }

  return {
    hide() {
      if (!container) return;
      container.hidden = true;
      clearHovered();
    },
    /* The place whose model is under the pointer on the map, or null
       (main.js raycasts markers.poiUnderRay on pointermove). */
    hoverModel(uid) {
      if (uid === modelHovered) return;
      modelHovered = uid;
      refreshHovered();
    },
    /* The uid of the place whose on-map tag (its name, ring or open card)
       is under a client-space point, or null. Edge arrows take no pointer
       (game.css), so they are never found here. */
    placeAt(clientX, clientY) {
      if (!container || container.hidden) return null;
      for (const element of document.elementsFromPoint(clientX, clientY)) {
        const tag = element.closest?.(".poi-tag[data-uid]");
        if (tag && container.contains(tag) && !tag.hidden && !tag.classList.contains("poi-tag-edge")) {
          return tag.dataset.uid;
        }
      }
      return null;
    },
    /* Place every tag for this frame. `anchors` is markers.poiAnchors():
       where each POI's pillar top is drawn, which is what the tag stands
       on. A POI outside the loaded terrain window has no pillar and no
       anchor, and is tagged at ground level -- it is off screen anyway, so
       only its direction is ever seen. */
    update({ camera, size, state, anchors, playerZ, playerPx }) {
      if (!container) return;
      container.hidden = false;
      sync(state.pois);
      // The projection is centred on the canvas; the tags are kept to the
      // part of it nothing else covers (see safeArea).
      const halfW = size.width / 2;
      const halfH = size.height / 2;
      const safe = safeArea(container, size);
      const offscreen = [];
      for (const poi of state.pois) {
        const tag = tags.get(poi.uid);
        const anchor = anchors.get(poi.uid);
        const worldX = anchor?.worldX ?? poi.world_x + 0.5;
        const worldY = anchor?.worldY ?? poi.world_y + 0.5;
        const [sx, sy] = worldDeltaToScreen(
          camera, worldX - camera.targetX, worldY - camera.targetY, anchor?.topZ ?? 0);
        const px = halfW + sx;
        const py = halfH + sy;
        // The tag stands over the highest point of the model on screen --
        // the top of its farthest corner -- not over its centre, which left
        // the back half of a wide model under the card.
        let topY = py;
        if (anchor?.minX !== undefined) {
          for (const cx of [anchor.minX, anchor.maxX]) {
            for (const cy of [anchor.minY, anchor.maxY]) {
              const [, cornerY] = worldDeltaToScreen(
                camera, cx - camera.targetX, cy - camera.targetY, anchor.topZ);
              topY = Math.min(topY, halfH + cornerY);
            }
          }
        }
        const onScreen = px >= safe.left - ONSCREEN_SLACK && px <= safe.right + ONSCREEN_SLACK
          && py >= safe.top - ONSCREEN_SLACK && py <= safe.bottom + ONSCREEN_SLACK;
        const distance = Math.hypot(worldX - state.player.x, worldY - state.player.y);
        const far = distance > NAME_RADIUS;
        tag.classList.toggle("poi-tag-far", far);
        if (onScreen && far) {
          tag.hidden = false;
          tag.classList.remove("poi-tag-edge");
          // Pinned to the place's own ground point and never pushed inside
          // the safe area: the icon moves exactly as the map does, and goes
          // off the edge with its place (to become an edge arrow).
          const [, groundSy] = worldDeltaToScreen(
            camera, worldX - camera.targetX, worldY - camera.targetY, anchor?.groundZ ?? anchor?.topZ ?? 0);
          const groundY = halfH + groundSy;
          const lift = Math.max(ICON_LIFT_MIN, Math.min(ICON_LIFT_MAX, groundY - py + LABEL_LIFT));
          tag.style.transform = `translate(${px}px, ${groundY - lift}px) translate(-50%, -100%) scale(var(--icon-scale, 1))`;
          setOpacity(tag, anchor?.opacity ?? 1);
          setDistance(poi.uid, tag, "");
          continue;
        }
        if (onScreen) {
          tag.hidden = false;
          tag.classList.remove("poi-tag-edge");
          // Kept whole inside the safe area: a pillar near the edge would
          // otherwise leave half its name off the side of the view. The
          // drawn box, so a shrunk tag is measured at the size it shows
          // (--icon-scale for a far ring, --label-scale for a near name
          // card, both set on the stage by main.js).
          const box = tag.getBoundingClientRect();
          const halfTagW = box.width / 2 + EDGE_MARGIN;
          const tagH = box.height + EDGE_MARGIN;
          const tx = Math.max(safe.left + halfTagW, Math.min(safe.right - halfTagW, px));
          const ty = Math.max(safe.top + tagH, Math.min(safe.bottom - EDGE_MARGIN, topY - LABEL_LIFT));
          const scale = far ? "var(--icon-scale, 1)" : "var(--label-scale, 1)";
          tag.style.transform = `translate(${tx}px, ${ty}px) translate(-50%, -100%) scale(${scale})`;
          // Fades in with the POI's model rather than popping up first.
          setOpacity(tag, anchor?.opacity ?? 1);
          setDistance(poi.uid, tag, "");
          continue;
        }
        setOpacity(tag, 1);
        // A place not seen yet is a "?" where it stands, never an arrow at
        // the edge: those few arrows point to places the player knows.
        if (poi.seen === false || distance > EDGE_CUTOFF) {
          tag.hidden = true;
          continue;
        }
        offscreen.push({ poi, tag, sx, sy, distance });
      }

      offscreen.sort((a, b) => a.distance - b.distance);
      // Boxes of the edge tags placed so far this frame, so two POIs in
      // roughly the same direction do not print on top of each other.
      // The HUD over the map starts on the list (see obstacleBoxes).
      const placed = obstacleBoxes(container);
      const edge = { safe, halfW, halfH, placed };
      // The player's arrow is placed first, so POI arrows step around it.
      let playerOffScreen = false;
      if (playerTag) {
        const [sx, sy] = worldDeltaToScreen(
          camera, state.player.x - camera.targetX, state.player.y - camera.targetY, playerZ ?? 0);
        const px = halfW + sx;
        const py = halfH + sy;
        const onScreen = px >= safe.left && px <= safe.right && py >= safe.top && py <= safe.bottom;
        playerTag.hidden = onScreen;
        playerOffScreen = !onScreen;
        if (playerBob) {
          const show = onScreen && playerPx != null && playerPx < BOB_BELOW_PX;
          playerBob.hidden = !show;
          // The figure's origin is about its middle; the tip sits over its head.
          // Whole pixels, so the pixel art stays crisp.
          if (show) {
            playerBob.style.transform = `translate(${Math.round(px)}px, ${Math.round(py - playerPx / 2 - BOB_LIFT)}px)`;
          }
        }
        if (!onScreen) {
          pinToEdge(playerTag, sx, sy, edge);
          const away = String(Math.round(Math.hypot(
            state.player.x - camera.targetX, state.player.y - camera.targetY)));
          const span = playerTag.querySelector(".poi-tag-distance");
          if (span.textContent !== away) span.textContent = away;
        }
      }
      // A place next to the player, with the player's own arrow showing,
      // gets none: that arrow already points the way to it.
      const shown = offscreen.filter(({ tag, distance }) => {
        if (!playerOffScreen || distance > NAME_RADIUS) return true;
        tag.hidden = true;
        return false;
      });
      shown.forEach(({ poi, tag, sx, sy, distance }, index) => {
        if (index >= MAX_EDGE_ARROWS) {
          tag.hidden = true;
          return;
        }
        // Sized before pinToEdge, which measures the tag to keep it on screen.
        const size = `${edgeSize(distance)}px`;
        if (tag.style.getPropertyValue("--edge-size") !== size) tag.style.setProperty("--edge-size", size);
        pinToEdge(tag, sx, sy, edge);
        setDistance(poi.uid, tag, String(Math.round(distance)));
      });
    },
  };
}
