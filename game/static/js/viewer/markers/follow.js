/* How the people on the world map move between the cells the server puts
   them on (markers.js setPeople): a figure glides there over a few frames
   rather than jumping, turning gradually the way it walks. A companion
   (people_map `follows`) walks the player's own path a few paces behind
   them -- round the corners the player took, not across them -- and once
   stopped faces the way the player faces. One who flies (people_map
   `flies`) hovers over the ground, bobbing. Pure arithmetic, unit tested in
   node (tests/js/follow.test.js). */

// Closing this share of the gap a second, the rate falling away
// exponentially, so a companion keeps up with a player at any speed.
const CATCH_UP = 6;
// Never slower than this, in cells a second, so a last step ends.
const MIN_PACE = 2;
// Turning this share of the way a second toward the way they face: a few
// tenths of a second for a half turn, never a snap.
const TURN = 5;
// Faster than this, in cells a second, they face the way they go.
const WALKING = 0.8;
// More than this many cells off (a teleport, a window loaded late): there at once.
const SNAP_CELLS = 40;
// Along the player's path, in figure widths: the first companion this far
// behind, each next one this much further; and either side of the path by
// turns, so a line of them is not one file.
const FOLLOW_BACK = 1.2;
const FOLLOW_STAGGER = 0.35;
// Somebody in the player's fight: this many figure widths from the player,
// and this far apart round them (radians, 40 degrees).
const FIGHT_NEAR = 1.4;
const FIGHT_FAN = (40 * Math.PI) / 180;
// The path kept: a point every this many cells, as far back as the last
// companion's place can reach at the largest figure size.
const TRAIL_STEP = 0.15;
const TRAIL_CELLS = 60;
// A flyer's hover above the ground and its bob, in figure heights, the bob
// once round every BOB_SECONDS.
const HOVER = 0.45;
const BOB = 0.08;
const BOB_SECONDS = 1.6;

// The way the player faces when nothing has turned them: -y, as authored.
export const DEFAULT_FACING = -Math.PI / 2;

/* The path the player's figure has walked, newest point first. `record`
   each drawn frame with where they stand; a jump (a teleport, a new
   character) starts it again. */
export function createTrail() {
  const points = [];
  return {
    points,
    record(at) {
      const head = points[0];
      if (head && Math.hypot(at.x - head[0], at.y - head[1]) > SNAP_CELLS) points.length = 0;
      if (head && Math.hypot(at.x - head[0], at.y - head[1]) < TRAIL_STEP) return;
      points.unshift([at.x, at.y]);
      let length = 0;
      for (let i = 1; i < points.length; i += 1) {
        length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
        if (length > TRAIL_CELLS) { points.length = i + 1; break; }
      }
    },
  };
}

/* The point `back` cells behind the player at `at` along the trail, and the
   way the path runs there (radians from +x). Past the trail's end -- a
   player who has not walked yet -- straight back from the trail's last
   point, against the way they face. */
function alongTrail(trail, at, facing, back) {
  let [x, y] = [at.x, at.y];
  let heading = facing;
  let left = back;
  for (const [px, py] of trail?.points || []) {
    const run = Math.hypot(x - px, y - py);
    if (run < 1e-6) continue;
    heading = Math.atan2(y - py, x - px);
    if (run >= left) return [x - (left / run) * (x - px), y - (left / run) * (y - py), heading];
    left -= run;
    [x, y] = [px, py];
  }
  return [x - Math.cos(heading) * left, y - Math.sin(heading) * left, heading];
}

/* Where companion `slot` (0 the first) stands behind a player at `at` who
   faces `facing`: on the path they walked, a pace further back each, either
   side of it by turns, in figure sizes (`size`) so they keep apart at every
   zoom. */
export function followSpot(slot, trail, at, facing, size) {
  const [x, y, heading] = alongTrail(trail, at, facing, FOLLOW_BACK * (1 + slot) * size);
  const side = FOLLOW_STAGGER * size * (slot % 2 === 0 ? -1 : 1);
  return [x - Math.sin(heading) * side, y + Math.cos(heading) * side];
}

/* The bearings (radians from +x) the people in the player's fight stand at
   round a player at `at`: `fighters` [{uid, x, y}] where the server has
   them. A fan centred on where they are as a group, FIGHT_FAN apart, in the
   order they stand round it, so each is drawn on their own side. Keyed by
   uid. */
export function fightBearings(fighters, at) {
  const out = new Map();
  if (!fighters.length) return out;
  let sx = 0;
  let sy = 0;
  for (const f of fighters) {
    const d = Math.hypot(f.x - at.x, f.y - at.y) || 1;
    sx += (f.x - at.x) / d;
    sy += (f.y - at.y) / d;
  }
  const centre = Math.hypot(sx, sy) > 1e-6 ? Math.atan2(sy, sx) : 0;
  const off = (f) => {
    const a = Math.atan2(f.y - at.y, f.x - at.x) - centre;
    return Math.atan2(Math.sin(a), Math.cos(a));
  };
  const ordered = [...fighters].sort((a, b) => off(a) - off(b) || (a.uid < b.uid ? -1 : 1));
  ordered.forEach((f, i) => out.set(f.uid, centre + (i - (ordered.length - 1) / 2) * FIGHT_FAN));
  return out;
}

/* Where somebody in the player's fight stands, at `bearing` from a player
   at `at`: FIGHT_NEAR figure sizes off, so they read as in the fight at
   every zoom. */
export function fightSpot(bearing, at, size) {
  return [at.x + Math.cos(bearing) * FIGHT_NEAR * size, at.y + Math.sin(bearing) * FIGHT_NEAR * size];
}

/* Moves figure `d` ({x, y, facing, goalX, goalY, follows, fight}) on by
   `dt` seconds toward where it should be -- a companion its place on the
   player's path, one in the player's fight their spot beside them
   (`fight`, a bearing), anybody else the cell the server last put them on
   -- turning it gradually the way it walks; a companion who has stopped
   faces the way the player faces, a fighter the player. True while it is
   still moving or turning. */
export function stepPerson(d, trail, at, playerFacing, size, dt) {
  const fights = d.fight !== null && d.fight !== undefined;
  const [gx, gy] = d.follows !== null ? followSpot(d.follows, trail, at, playerFacing, size)
    : fights ? fightSpot(d.fight, at, size) : [d.goalX, d.goalY];
  const dx = gx - d.x;
  const dy = gy - d.y;
  const far = Math.hypot(dx, dy);
  if (far > SNAP_CELLS) {
    [d.x, d.y] = [gx, gy];
    if (d.follows !== null) d.facing = playerFacing;
    return false;
  }
  let want = null;
  if (dt > 0 && far > 1e-3) {
    const pace = Math.min(far, Math.max(far * (1 - Math.exp(-CATCH_UP * dt)), MIN_PACE * dt));
    d.x += (dx / far) * pace;
    d.y += (dy / far) * pace;
    if (pace / dt > WALKING) want = Math.atan2(dy, dx);
  }
  if (want === null && d.follows !== null) want = playerFacing;
  if (want === null && fights) want = d.fight + Math.PI;
  let turn = 0;
  if (want !== null) {
    turn = Math.atan2(Math.sin(want - d.facing), Math.cos(want - d.facing));
    d.facing += turn * (dt > 0 ? 1 - Math.exp(-TURN * dt) : 0);
    // Kept between -pi and pi, so it never winds up round and round.
    d.facing = Math.atan2(Math.sin(d.facing), Math.cos(d.facing));
  }
  return far > 1e-3 || Math.abs(turn) > 1e-2;
}

/* How high above the ground a figure `size` tall (the model is 2 units)
   is drawn at `seconds`: nothing for a walker; for a flyer a hover with a
   slow bob, `phase` (0..1) apart from any other flyer's. */
export function hoverAt(flies, size, seconds, phase = 0) {
  if (!flies) return 0;
  const tall = 2 * size;
  return tall * (HOVER + BOB * Math.sin(2 * Math.PI * (seconds / BOB_SECONDS + phase)));
}
