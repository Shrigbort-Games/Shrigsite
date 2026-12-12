/* Room names written inside the rooms of a floor plan, the way the floor
   plan lab (tools/floorplan_lab.html, placeLabel) writes them: the largest
   type that fits, on one line or two, on the row nearest the room's label
   point where the room is wide enough for it all the way down the text's
   height, clear of the walls and of any name already placed. A name too long
   for the room at the smallest type is cut short with "…".

   The lab fits names in the plan's own cells; here the plan is drawn under a
   camera that turns and tilts, so each room's outline is projected to the
   screen first and the same fitting runs on that. The text stays upright and
   always fits the room as it is drawn right now, whatever the angle.

   DOM only, over the canvas: the scene modules never touch document. */
import { worldDeltaToScreen } from "../core/camera.js";

const SIZES = [15, 14, 13, 12, 11, 10];
const LEAD = 1.15;
// Kept off the walls, in pixels: the walls are bars with a thickness, and a
// name touching one reads as written on it.
const WALL = 7;

// The gap, in pixels, between a room's name (or its figures) and its "+N".
const CROWD_GAP = 10;

const widths = new Map();
let measure = null;
let font = null;

function textWidth(text, size) {
  if (!widths.has(text)) {
    measure ||= document.createElement("canvas").getContext("2d");
    font ||= getComputedStyle(document.body).fontFamily;
    measure.font = `100px ${font}`;
    widths.set(text, measure.measureText(text).width / 100);
  }
  return widths.get(text) * size;
}

function splitName(name) {
  if (name.length <= 13 || !name.includes(" ")) return [name];
  const middle = name.length / 2;
  let best = -1;
  for (let i = 0; i < name.length; i += 1) {
    if (name[i] === " " && (best < 0 || Math.abs(i - middle) < Math.abs(best - middle))) best = i;
  }
  return [name.slice(0, best), name.slice(best + 1)];
}

/* Where a horizontal line at `y` is inside the outline, as [x0, x1] spans. */
function spansAt(loops, y) {
  const xs = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i += 1) {
      const [ax, ay] = loop[i];
      const [bx, by] = loop[(i + 1) % loop.length];
      if ((ay <= y) !== (by <= y)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
  }
  xs.sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
  return out;
}

function intersectSpans(a, b) {
  const out = [];
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      const lo = Math.max(a0, b0);
      const hi = Math.min(a1, b1);
      if (hi > lo) out.push([lo, hi]);
    }
  }
  return out;
}

const overlaps = (p, q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];

/* The lab's placeLabel, in screen pixels. Returns null where the room is too
   small on screen to hold even a cut name. */
function placeLabel(loops, [lx, ly], name, obstacles) {
  const ys = loops.flat().map((point) => point[1]);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  // Rows a couple of pixels apart, but never more than ~80 of them: a room
  // zoomed to fill the screen needs no finer search than a small one.
  const step = Math.max(2, (y1 - y0) / 80);
  const rows = [];
  for (let y = y0 + step / 2; y < y1; y += step) rows.push(spansAt(loops, y));
  if (!rows.length) return null;
  const rowAt = (y) => rows[Math.max(0, Math.min(rows.length - 1, Math.round((y - y0 - step / 2) / step)))];
  const options = name.includes(" ") && name.length > 10 ? [[name], splitName(name)] : [[name]];
  const order = [...rows.keys()].sort((a, b) =>
    Math.abs(a * step + y0 - ly) - Math.abs(b * step + y0 - ly));
  for (const size of SIZES) {
    const lead = size * LEAD;
    for (const lines of options) {
      const width = Math.max(...lines.map((line) => textWidth(line, size)));
      const height = lines.length * lead;
      for (const index of order) {
        const yc = y0 + step / 2 + index * step;
        const top = yc - height / 2 - WALL / 2;
        const bottom = yc + height / 2 + WALL / 2;
        if (top < y0 || bottom > y1) continue;
        let free = rowAt(top);
        for (let y = top + step; y < bottom && free.length; y += step) free = intersectSpans(free, rowAt(y));
        free = intersectSpans(free, rowAt(bottom));
        free.sort((p, q) => Math.abs((p[0] + p[1]) / 2 - lx) - Math.abs((q[0] + q[1]) / 2 - lx));
        for (const [a, b] of free) {
          if (b - a < width + 2 * WALL) continue;
          const x = Math.min(Math.max(lx, a + WALL + width / 2), b - WALL - width / 2);
          const spot = [x - width / 2, yc - height / 2, x + width / 2, yc + height / 2];
          if (obstacles.some((o) => overlaps(o, spot))) continue;
          return { x, y: yc, size, lines, box: spot };
        }
      }
    }
  }
  // Nothing fits: the smallest type at the label point, cut to the room's
  // width there.
  const size = SIZES[SIZES.length - 1];
  const span = rowAt(ly).find(([a, b]) => a <= lx && lx <= b);
  if (!span) return null;
  const room = span[1] - span[0] - 2 * WALL;
  let text = name;
  while (text.length > 1 && textWidth(`${text}…`, size) > room) text = text.slice(0, -1);
  if (text !== name) text = `${text.trimEnd()}…`;
  const width = textWidth(text, size);
  if (width > room) return null;
  const x = (span[0] + span[1]) / 2;
  const half = (size * LEAD) / 2;
  return { x, y: ly, size, lines: [text], cut: text !== name, box: [x - width / 2, ly - half, x + width / 2, ly + half] };
}

export function createRoomLabels(container) {
  const tags = new Map();
  // Each crowded room's "+N" (floorplan.scene.js labels() `crowd.more`).
  const counts = new Map();
  let shownKey = null;

  function countFor(uid) {
    let tag = counts.get(uid);
    if (!tag) {
      tag = document.createElement("div");
      tag.className = "room-crowd";
      container.appendChild(tag);
      counts.set(uid, tag);
    }
    return tag;
  }

  function tagFor(uid) {
    let tag = tags.get(uid);
    if (!tag) {
      tag = document.createElement("div");
      tag.className = "room-label";
      container.appendChild(tag);
      tags.set(uid, tag);
    }
    return tag;
  }

  function hide() {
    if (!container || container.hidden) return;
    container.hidden = true;
    shownKey = null;
  }

  /* `rooms` is the floor plan's labels(): each shown room's outline and
     label point in world units, and its name. Laid out again only when the
     camera, the canvas or the rooms have changed since the last frame. */
  function update({ camera, size, rooms }) {
    if (!container) return;
    if (!rooms || !rooms.length) { hide(); return; }
    const key = [camera.targetX, camera.targetY, camera.azimuth, camera.pitch,
      camera.pixelsPerWorldUnit, size.width, size.height,
      ...rooms.map((room) => `${room.uid}:${room.name}:${room.current}:${room.crowd ? `${room.crowd.boxes.join(";")}:${room.crowd.more}` : ""}`)].join("|");
    container.hidden = false;
    if (key === shownKey) return;
    shownKey = key;
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    const toScreen = ([x, y]) => {
      const [sx, sy] = worldDeltaToScreen(camera, x - camera.targetX, y - camera.targetY);
      return [halfW + sx, halfH + sy];
    };
    const obstacles = [];
    const placed = new Set();
    // A room's figures first: no name is written over them. Each one's box
    // on the ground, raised by how tall it stands on screen; and the box
    // round them all, for a "+N" when the room's name is not written.
    const crowdBoxes = new Map();
    for (const room of rooms) {
      if (!room.crowd?.boxes.length) continue;
      const tall = room.crowd.height * camera.pixelsPerWorldUnit * Math.cos(camera.pitch ?? 0);
      const all = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const [x0, y0, x1, y1] of room.crowd.boxes) {
        const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(toScreen);
        const box = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])) - tall,
          Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
        obstacles.push(box);
        all.x0 = Math.min(all.x0, box[0]); all.y0 = Math.min(all.y0, box[1]);
        all.x1 = Math.max(all.x1, box[2]); all.y1 = Math.max(all.y1, box[3]);
      }
      crowdBoxes.set(room.uid, all);
    }
    const nameBoxes = new Map();
    // The room the player is in is named first, so it is never the one
    // squeezed out by a neighbour's name.
    const ordered = [...rooms].sort((a, b) => Number(b.current) - Number(a.current));
    for (const room of ordered) {
      if (!room.name) continue;
      const loops = room.loops.map((loop) => loop.map(toScreen));
      const spot = placeLabel(loops, toScreen(room.label), room.name, obstacles);
      if (!spot) continue;
      obstacles.push(spot.box);
      nameBoxes.set(room.uid, spot.box);
      placed.add(room.uid);
      const tag = tagFor(room.uid);
      tag.hidden = false;
      tag.classList.toggle("current", Boolean(room.current));
      // A cut name is whole in the hover tooltip (main.js), as in the lab.
      tag.textContent = spot.lines.join("\n");
      tag.style.fontSize = `${spot.size}px`;
      tag.style.lineHeight = `${spot.size * LEAD}px`;
      tag.style.transform = `translate(${spot.x}px, ${spot.y}px) translate(-50%, -50%)`;
    }
    // "+N" for the people past the figures: just right of the room's name,
    // else right of its figures, with a clear gap.
    const counted = new Set();
    for (const room of rooms) {
      if (!(room.crowd?.more > 0)) continue;
      const name = nameBoxes.get(room.uid);
      const figures = crowdBoxes.get(room.uid);
      const [right, middle] = name ? [name[2], (name[1] + name[3]) / 2]
        : figures ? [figures.x1, (figures.y0 + figures.y1) / 2] : [null, null];
      if (right === null) continue;
      const tag = countFor(room.uid);
      tag.hidden = false;
      tag.textContent = `+${room.crowd.more}`;
      tag.style.transform = `translate(${right + CROWD_GAP}px, ${middle}px) translate(0, -50%)`;
      counted.add(room.uid);
    }
    for (const [uid, tag] of counts) {
      if (counted.has(uid)) continue;
      tag.remove();
      counts.delete(uid);
    }
    for (const [uid, tag] of tags) {
      if (placed.has(uid)) continue;
      if (rooms.some((room) => room.uid === uid)) tag.hidden = true;
      else { tag.remove(); tags.delete(uid); }
    }
  }

  return { update, hide };
}
