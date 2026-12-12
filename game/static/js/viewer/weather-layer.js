/* What the sky does over the map (game/weather.py, user 2026-11-30): rain
   as slanting streaks, snow as drifting flakes, fog as a drifting haze, in
   the weather row's colour and as heavily as its `intensity` (0 to 1).

   Each region has its own weather, so each is drawn only over the regions
   it falls on, thinning out across their borders (weather-mask.js): from
   afar you can see where a storm ends. Regions drawn alike are one `fall`
   with one mask; a drop shows where a draw of its own (`seed`) is under the
   mask there, so near an edge fewer and fewer drops fall. With the map's
   "Explored area only" setting on, nothing is drawn over ground the
   character has not explored (explored.js), chunk by chunk as the cloud
   hides it (user, 2026-12-01).

   Drawn into the map's own coarse picture after the markers (core/gfx.js),
   so it is pixelated like everything else, and depth tested against the
   ground: a hill hides the weather behind it. A drop has a size in world
   units and falls down the world's z with a fixed wind slant, so zooming
   makes it bigger or smaller and tilting or turning the camera changes how
   the fall looks. As many fall per stretch of ground at every zoom (user,
   2026-12-01), until the view is DROPS_FULL_SPAN world units across; wider,
   fewer and fewer, and none from DROPS_GONE_SPAN: zoomed far out the drops
   were a speckle over the whole map (user, 2026-12-06). Fog and the sky's
   shadows still show there.

   A large place's roofs count as ground (markers.js `roofs`): fog lies over
   a city and drops fall onto its roofs, not inside its houses.

   Every drop falls through the SKY world units just above the ground
   beneath it (the window's levels, weather-mask.js `levelsFor`), never
   through the ground and never so high that turning the camera swings it
   across the map. The drops are one pattern repeated in square tiles fixed
   to the world, a power of two world units a side from the zoom alone, and
   each drop's place in its tile is a function of the time alone (where it
   started, plus its velocity, wrapped into the tile), worked out on the GPU
   from a fixed set of seeds. Panning, dragging, turning or tilting the
   camera only changes how many tiles are drawn, never where a drop is, so
   the drops stay put in the world like real snow. As many fall per world
   unit at every tilt; zoomed in to NEAR_ZOOM or closer, ON_SCREEN of them
   show at REST_PITCH, and further out the same per world unit as at
   NEAR_ZOOM, until they cover MOST_COVER of the picture.

   Fog is a sheet laid over the ground itself: a mesh whose corners sit on
   the ground at fixed world spots (FOG_SIDE of them a side, a power of two
   world units apart that changes only with the zoom), so panning, dragging
   or turning never reshapes it and its patches stay on the same ground. It
   is drawn nudged toward the camera along the line of sight (which moves
   nothing on screen, the camera being orthographic) by enough that the
   ground between its corners cannot poke through it, while a hill standing
   in front still hides it. Thicker and
   thinner in patches FOG_PATCH world units across that drift on the wind,
   its opacity in a few hard steps so it reads as pixel art. Indoors the
   server sends nothing. */
import * as THREE from "../vendor/three/three.module.min.js";
import { REST_PITCH, groundRadius } from "./core/camera.js";
import { heightPerLevel } from "./core/vertical-scale.js";
import { fallKey, fallsIn, levelsFor, maskFor, roofAround, skyMasks, smoothed } from "./weather-mask.js";
import { CLOUD, CLOUD_DRIFT, flashAt, nearness, skyFragment } from "./weather-sky.js";

// Drops on screen at intensity 1 zoomed in, the most in one tile, and the
// most tiles drawn.
const ON_SCREEN = 500;
const MOST_IN_TILE = 200000;
const MOST_TILES = 400;
// The most of the picture's pixels the drops may cover, zoomed far out.
const MOST_COVER = 0.2;
// World units: how high above the ground beneath it a drop falls from,
// and the least it is above it.
const SKY = 40;
const LIFT = 0.5;
// Pixels per world unit at which ON_SCREEN drops show; zoomed out further,
// more of them, each smaller.
const NEAR_ZOOM = 1.5;
// How far a drop moves sideways per unit it falls, in world x and y: the
// wind, fixed to the world so the slant turns with the camera.
const WIND = [0.22, 0.08];
const ALONG_WIND = WIND.map((part) => part / Math.hypot(...WIND));
// A flake's size, world units: about one voxel of a person's figure (a
// figure is 0.8 of a unit tall, 16 voxels), so close up in a city a flake
// is a speck beside the people, not half their height (user, 2026-12-01).
const SNOW_SIZE = 0.06;
/* Each kind of drop (a weather row's `particles`): how fast it falls and
   how fast the wind carries it (world units a second), how high above the
   ground it is (`sky`), its streak from head to tail (none for a flake),
   its share of ON_SCREEN, how far a flake sways, whether drops come and go
   (`blink`: a gust's streaks flicker in and out), the radius of the curl
   its head rolls up into as a share of its length (`curl`: a gust is a
   cartoon wind, a swoosh ending in a spiral, drawn as a moving stroke that
   runs along the line and rolls up into the curl, user 2026-12-07; none for
   a straight streak), and how opaque it is. A gust blows along the ground
   and never falls. */
const DROP_KINDS = {
  rain: {
    fall: 60, carry: WIND.map((part) => part * 60), sky: SKY, tail: [-WIND[0] * 4, -WIND[1] * 4, 4],
    share: 1, sway: 0, blink: 0, curl: 0, alpha: 0.75,
  },
  snow: {
    fall: 4, carry: WIND.map((part) => part * 4), sky: SKY, tail: null, share: 0.8, sway: 0.8, blink: 0, curl: 0,
    alpha: 0.9,
  },
  gust: {
    fall: 0, carry: ALONG_WIND.map((part) => part * 4), sky: 6, tail: [-ALONG_WIND[0] * 7, -ALONG_WIND[1] * 7, 0],
    share: 0.1, sway: 0, blink: 0, curl: 0.2, alpha: 0.6,
  },
};
// A curling streak's stroke: how much of the whole swoosh it shows at once,
// and how long after it has rolled into the curl before the next starts, as
// shares of the swoosh; and the seconds from one stroke's start to the next.
const CURL_STROKE = 0.65;
const CURL_GAP = 0.5;
const CURL_SECONDS = 6;
// A curling streak is drawn in CURL_PIECES straight pieces, the first
// CURL_SHARE of them the curl, which turns CURL_TURN radians and tightens to
// CURL_INNER of its radius; a tile holds at most MOST_CURLED of them.
const CURL_PIECES = 24;
const CURL_SHARE = 0.65;
const CURL_TURN = 1.7 * Math.PI;
const CURL_INNER = 0.35;
const MOST_CURLED = 8000;
// The least a curling streak is long on screen, CSS pixels.
const CURL_PIXELS = 60;
// World units across the view: all the drops up to the first, thinning out
// to none at the second.
const DROPS_FULL_SPAN = 300;
const DROPS_GONE_SPAN = 600;
// The streak length, CSS pixels, at which ON_SCREEN streaks are drawn.
const STREAK_PIXELS = 20;
// The box reaches this far past the view's own ground, so a drop is never
// wrapped round in sight.
const MARGIN = 1.15;
// World units over which weather thins out across its region's border.
const EDGE = 100;
// Fog: how wide a patch is, in world units, and how fast it drifts along
// the wind, in world units a second.
const FOG_PATCH = 14;
const FOG_DRIFT = 3;
// The thickest fog's opacity per unit of intensity (capped at 1): the fog row's
// 0.7 gives patches nearly opaque. The thinnest patch is FOG_LEAST of that,
// nearly clear; between them FOG_STEPS hard steps.
const FOG_MOST = 1.35;
const FOG_LEAST = 0.04;
const FOG_STEPS = 5;
// The fog mesh's corners a side, and how many squares of it span the
// view's width at least (so its spacing is the power of two that does, from
// the zoom alone): the mesh reaches far enough for the lowest tilt.
const FOG_SIDE = 385;
const FOG_ACROSS = 80;
// Volumetric fog (volumetric-fog.js): its ceiling, world units above the
// ground smoothed over FOG_TOP_BLUR world units each way.
const FOG_CEILING = 6;
const FOG_TOP_BLUR = 48;
// How far toward the camera the fog is drawn: world units, and as a share
// of the spacing between its corners.
const FOG_NUDGE = [2, 0.75];

// How much of the fall the map has at a world spot, 0 to 1: its mask, and
// none on ground hidden as unexplored (`uSeen`, a byte a chunk).
const MASK_GLSL = /* glsl */`
uniform sampler2D uMask;
uniform vec4 uMaskBox;
uniform sampler2D uSeen;
uniform vec4 uSeenBox;
float amountAt(vec2 world) {
  float seen = textureLod(uSeen, (world - uSeenBox.xy) / uSeenBox.zw, 0.0).r;
  return seen * textureLod(uMask, (world - uMaskBox.xy) / uMaskBox.zw, 0.0).r;
}
`;

// A drop from its seed: `aSeed` its start as fractions of a tile (x, y,
// height) and a sway phase; `aDraw` its own draw against the mask and how
// far along a streak this point is (0 the head, 1 the tail). Every point of
// a streak shares the head's place and draw, so a streak is kept or dropped
// whole. With `uCurl` above 0 the streak is a cartoon gust: a line along the
// wind whose leading end rolls up into a spiral, to one side or the other by
// the drop's seed.
const DROP_VERTEX = /* glsl */`
precision highp float;
#define LIFT ${LIFT}
#define CURL_SHARE ${CURL_SHARE}
#define CURL_TURN ${CURL_TURN}
#define CURL_INNER ${CURL_INNER}
#define CURL_STROKE ${CURL_STROKE}
#define CURL_GAP ${CURL_GAP}
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uSize;
uniform float uTileSize;  // a tile's side, world units
uniform vec3 uFall;       // how far the wind has carried a drop (x, y; wrapped into a tile) and how far it has fallen (wrapped into uSky)
uniform float uSky;
uniform vec2 uSway;       // the sway's phase now, and how far it reaches
uniform float uBlink;     // 1 where drops come and go with the sway's phase
uniform vec3 uTail;       // from a streak's head to its tail
uniform float uCurl;      // the curl's radius, as a share of the streak's length; 0 straight
uniform float uLife;      // how far through its cycle a curl's stroke is now, 0 to 1, before its own offset
uniform vec3 uSide;      // square to the wind and to the line of sight, as long as the streak
uniform sampler2D uLevels;
uniform vec4 uLevelBox;
uniform float uPerLevel;
in vec4 aSeed;
in vec2 aDraw;
in vec2 aTile;            // this copy's tile corner, in the world
${MASK_GLSL}
void main() {
  float sway = sin(uSway.x + aSeed.w) * uSway.y;
  vec2 head = aTile + mod(aSeed.xy * uTileSize + uFall.xy + vec2(sway, 0.0), uTileSize);
  float pulse = mix(1.0, 0.5 + 0.5 * sin(uSway.x * 2.0 + aSeed.w), uBlink);
  if (aDraw.x >= amountAt(head) * pulse) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float ground = textureLod(uLevels, (head - uLevelBox.xy) / uLevelBox.zw, 0.0).r * uPerLevel;
  float z = max(ground, 0.0) + LIFT + mod(aSeed.z * uSky - uFall.z, uSky);
  vec3 at = vec3(head, z) + aDraw.y * uTail;
  if (uCurl > 0.0) {
    // Along the wind and square to it, each as long as the streak.
    vec2 ahead = -uTail.xy;
    // The curl stands facing the camera, not flat on the ground, so a low
    // tilt never sees it edge on as a dash (user, 2026-12-07).
    vec3 side = uSide * (aSeed.w < 3.14159 ? 1.0 : -1.0);
    // The stroke now: the stretch of the swoosh it shows, from 0 (the back
    // end of the line) to 1 (the curl's inner end). It runs in along the
    // line, rolls up into the curl and shrinks into its middle, and after
    // a gap starts again, each gust at its own point in its cycle.
    float life = fract(uLife + aSeed.z);
    float front = life * (1.0 + CURL_STROKE + CURL_GAP);
    float from = clamp(front - CURL_STROKE, 0.0, 1.0);
    front = clamp(front, 0.0, 1.0);
    if (front - from < 0.01) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    float t = 1.0 - mix(front, from, aDraw.y);
    // Where this point lies, in shares of the streak: ahead and to the side.
    vec2 shape;
    if (t < CURL_SHARE) {
      // The curl, from its tight inner end (t 0) out to where the line
      // meets it, leaving forward along the wind.
      float turn = (1.0 - t / CURL_SHARE) * CURL_TURN;
      float radius = uCurl * mix(1.0, CURL_INNER, turn / CURL_TURN);
      shape = vec2(radius * sin(turn), uCurl - radius * cos(turn));
    } else {
      // The line back from the curl, sagging a little the other way.
      float back = (t - CURL_SHARE) / (1.0 - CURL_SHARE);
      shape = vec2(-back * (1.0 - uCurl), -0.3 * uCurl * sin(3.14159 * back));
    }
    at = vec3(head + ahead * shape.x, z) + side * shape.y;
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(at, 1.0);
  gl_PointSize = uSize;
}
`;

const DROP_FRAGMENT = /* glsl */`
precision highp float;
uniform vec3 uColor;
uniform float uAlpha;
out vec4 fragColor;
void main() {
  fragColor = vec4(uColor, uAlpha);
}
`;

const FOG_VERTEX = /* glsl */`
precision highp float;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uNudge;
in vec3 position;
out vec2 vWorld;
void main() {
  vWorld = position.xy;
  vec4 seen = modelViewMatrix * vec4(position, 1.0);
  // Toward the camera along the line of sight: the same spot on screen,
  // only nearer in the depth test.
  seen.z += uNudge;
  gl_Position = projectionMatrix * seen;
}
`;

// Three octaves of value noise over the world's x and y, drifting, the
// widest giving whole stretches of clear air and of thick fog; the middle of
// the range is stretched so both ends show, then cut into FOG_STEPS steps.
const FOG_FRAGMENT = /* glsl */`
precision highp float;
#define FOG_STEPS ${FOG_STEPS}.0
#define FOG_LEAST ${FOG_LEAST}
#define FOG_MOST ${FOG_MOST}
uniform vec3 uColor;
uniform vec2 uDrift;
uniform float uPatch;
in vec2 vWorld;
out vec4 fragColor;
${MASK_GLSL}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 p = (vWorld - uDrift) / uPatch;
  float n = 0.5 * noise(p * 0.35 + 5.0) + 0.3 * noise(p) + 0.2 * noise(p * 2.3 + 17.0);
  float stepped = floor(smoothstep(0.32, 0.68, n) * FOG_STEPS + 0.5) / FOG_STEPS;
  float most = min(1.0, FOG_MOST * amountAt(vWorld));
  fragColor = vec4(uColor, most * mix(FOG_LEAST, 1.0, stepped));
}
`;

function material(vertexShader, fragmentShader, uniforms = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms: {
      uColor: { value: new THREE.Vector3(1, 1, 1) }, uAlpha: { value: 1 },
      uMask: { value: null }, uMaskBox: { value: new THREE.Vector4(0, 0, 1, 1) },
      uSeen: { value: null }, uSeenBox: { value: new THREE.Vector4(0, 0, 1, 1) }, ...uniforms,
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
}

/* "#rrggbb" as 0-1 channels, as written: these shaders write their colour
   straight into the picture, which three.js would otherwise get linear. */
function setColor(uniform, hex) {
  const value = parseInt(String(hex || "#ffffff").replace("#", ""), 16) || 0xffffff;
  uniform.value.set(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

/* How far toward the camera, in world x and y per unit of height, a point
   moves to stay on the same spot of screen: the camera orbits a point at
   height 0 (camera.js applyTo), standing off along the azimuth. */
function towardCamera(view) {
  const pitch = Number.isFinite(view.pitch) ? view.pitch : Math.PI / 4;
  const shear = Math.cos(pitch) / Math.max(Math.sin(pitch), 1e-3);
  return [Math.cos(view.azimuth) * shear, Math.sin(view.azimuth) * shear];
}

/* How long a drop of `kind` looks on screen, in CSS pixels: a flake its
   size, a streak its length, foreshortened as the camera looks down on a fall. */
function dropPixels(kind, view) {
  if (!kind.tail) return SNOW_SIZE * view.pixelsPerWorldUnit;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : Math.PI / 4;
  const [x, y, z] = kind.tail;
  return Math.max(z * Math.cos(pitch), Math.hypot(x, y)) * view.pixelsPerWorldUnit * curlStretch(kind, view);
}

/* How much longer than its own a curling streak is drawn, so zoomed out its
   curl stays CURL_PIXELS long on screen rather than shrinking to a blob. */
function curlStretch(kind, view) {
  if (!(kind.curl > 0)) return 1;
  return Math.max(1, CURL_PIXELS / (Math.hypot(...kind.tail) * view.pixelsPerWorldUnit));
}

/* Fewer streaks the longer each looks, so zoomed in the rain stays rain
   rather than a curtain: ON_SCREEN of them are STREAK_PIXELS long. */
function streakShare(kind, view) {
  if (!kind.tail) return 1;
  return Math.max(0.1, Math.min(1, STREAK_PIXELS / Math.max(1, dropPixels(kind, view))));
}

// `value` wrapped into [0, span).
function wrap(value, span) {
  return ((value % span) + span) % span;
}

/* How far past the view's centre, in world units, the view's own ground
   reaches, with a margin. */
function reachFor(view, drawSize) {
  return MARGIN * groundRadius(view, drawSize.width, drawSize.height);
}

/* A flake's side in picture pixels: one, the least the picture can show,
   until zoomed in far enough that a flake covers more (user, 2026-12-01). */
function flakePixels(view, pixelScale) {
  return Math.max(1, Math.round(SNOW_SIZE * view.pixelsPerWorldUnit * pixelScale));
}

/* A tile's side: the power of two world units at least as wide as the
   view, from the zoom alone, so tilting never changes it. */
function tileFor(view, drawSize) {
  return 2 ** Math.ceil(Math.log2(drawSize.width / view.pixelsPerWorldUnit));
}

/* How many drops a tile holds: as many per world unit as ON_SCREEN make
   on screen at REST_PITCH and NEAR_ZOOM (more zoomed in, as many on screen),
   the same at every tilt, and at most as many as cover MOST_COVER of the
   picture. */
function countFor({ view, drawSize, pixelScale }, tile, kind) {
  const pitch = Number.isFinite(view.pitch) ? view.pitch : Math.PI / 4;
  const across = drawSize.width / view.pixelsPerWorldUnit;
  const deep = drawSize.height / view.pixelsPerWorldUnit;
  const out = Math.max(1, (NEAR_ZOOM / view.pixelsPerWorldUnit) ** 2);
  const wanted = ON_SCREEN * kind.share * streakShare(kind, view) * out;
  const perUnit = wanted * Math.sin(REST_PITCH) / (across * deep);
  const dot = kind.tail ? Math.max(1, dropPixels(kind, view) * pixelScale) : flakePixels(view, pixelScale) ** 2;
  const most = (MOST_COVER * drawSize.width * drawSize.height * pixelScale * pixelScale) / dot;
  const seen = (across * deep) / Math.max(Math.sin(pitch), 1e-3);
  return Math.min(MOST_IN_TILE, Math.round(Math.min(perUnit, most / seen) * tile * tile));
}

/* Two triangles a square of a `squares`-a-side grid of corners. */
function gridIndex(squares) {
  const index = [];
  const side = squares + 1;
  for (let row = 0; row < squares; row += 1) {
    for (let column = 0; column < squares; column += 1) {
      const corner = row * side + column;
      index.push(corner, corner + 1, corner + side + 1, corner, corner + side + 1, corner + side);
    }
  }
  return index;
}

// Every drop's seed, made once and shared by every fall of its shape, by
// how many straight pieces a drop is drawn in: none for a flake (one point a
// drop), one for a straight streak (two), CURL_PIECES for a curling one
// (two points a piece). Uniform, so the first `count` of them are as even as
// all.
const seedBuffers = new Map();

function seedsFor(pieces) {
  if (!seedBuffers.has(pieces)) {
    const most = pieces > 1 ? MOST_CURLED : MOST_IN_TILE;
    const ends = pieces ? pieces * 2 : 1;
    const seeds = new Float32Array(most * ends * 4);
    const draws = new Float32Array(most * ends * 2);
    for (let index = 0; index < most; index += 1) {
      const seed = [Math.random(), Math.random(), Math.random(), Math.random() * Math.PI * 2];
      const draw = Math.random();
      for (let end = 0; end < ends; end += 1) {
        // A piece's two ends, as far along the streak as each lies.
        const along = pieces ? (Math.floor(end / 2) + (end % 2)) / pieces : 0;
        seeds.set(seed, (index * ends + end) * 4);
        draws.set([draw, along], (index * ends + end) * 2);
      }
    }
    seedBuffers.set(pieces, {
      aSeed: new THREE.BufferAttribute(seeds, 4), aDraw: new THREE.BufferAttribute(draws, 2), most, ends,
    });
  }
  return seedBuffers.get(pieces);
}

/* The window's ground levels as a texture, for drops to stand above. */
function levelsTexture(win, roofs) {
  if (!win?.level) {
    const texture = new THREE.DataTexture(new Float32Array([0]), 1, 1, THREE.RedFormat, THREE.FloatType);
    texture.needsUpdate = true;
    return { texture, box: [0, 0, 1, 1], perLevel: 0 };
  }
  const levels = levelsFor(win, roofs, heightPerLevel(win));
  const texture = new THREE.DataTexture(levels.data, levels.width, levels.height, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return { texture, box: [win.originX, win.originY, ...levels.span], perLevel: heightPerLevel(win), levels };
}

/* The volumetric fog's ceiling, in levels like `levels`: the ground (and
   roofs) smoothed, so valleys fill and ridges stand out, FOG_CEILING above. */
function fogTopTexture(levels) {
  if (!levels.levels) return { texture: levels.texture, box: levels.box, shared: true };
  const { data, width, height, span } = levels.levels;
  const radius = Math.max(1, Math.round(FOG_TOP_BLUR / (span[0] / width)));
  const top = smoothed(data, width, height, radius);
  const lift = FOG_CEILING / (levels.perLevel || 1);
  for (let index = 0; index < top.length; index += 1) top[index] += lift;
  const texture = new THREE.DataTexture(top, width, height, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return { texture, box: levels.box };
}

/* The mask a fall is drawn through, as a texture over the window: where
   the window has no regions (a map from before them), the weather here
   everywhere. */
function maskTexture(win, regions, here, key) {
  if (win && regions.length) {
    const mask = maskFor(win, regions, key, EDGE);
    const texture = new THREE.DataTexture(mask.data, mask.width, mask.height, THREE.RedFormat, THREE.UnsignedByteType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    // Rows of one byte: not a multiple of four wide in general.
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    return { texture, box: [win.originX, win.originY, ...mask.span] };
  }
  const amount = here && fallKey(here) === key ? Math.round(255 * Math.max(0, Math.min(1, here.intensity ?? 0.5))) : 0;
  const texture = new THREE.DataTexture(new Uint8Array([amount]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  texture.needsUpdate = true;
  return { texture, box: [0, 0, 1, 1] };
}

/* Rain, snow or gusts (DROP_KINDS): a streak a drop, or a flake, placed on
   the GPU. */
function createDrops(name, levels) {
  const kind = DROP_KINDS[name] || DROP_KINDS.rain;
  const streaks = Boolean(kind.tail);
  const seeds = seedsFor(!streaks ? 0 : kind.curl > 0 ? CURL_PIECES : 1);
  // One copy of the drops a tile.
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("aSeed", seeds.aSeed);
  geometry.setAttribute("aDraw", seeds.aDraw);
  // Only so three.js knows how many points there are; the shader never reads it.
  geometry.setAttribute("position", seeds.aSeed);
  const tiles = new THREE.InstancedBufferAttribute(new Float32Array(MOST_TILES * 2), 2);
  tiles.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aTile", tiles);
  const dropMaterial = material(DROP_VERTEX, DROP_FRAGMENT, {
    uSize: { value: 1 }, uTileSize: { value: 1 }, uFall: { value: new THREE.Vector3() }, uSky: { value: SKY },
    uSway: { value: new THREE.Vector2() }, uTail: { value: new THREE.Vector3(...(kind.tail || [0, 0, 0])) },
    uBlink: { value: kind.blink }, uCurl: { value: kind.curl }, uLife: { value: 0 }, uSide: { value: new THREE.Vector3() }, uLevels: { value: levels.texture }, uLevelBox: { value: new THREE.Vector4(...levels.box) },
    uPerLevel: { value: levels.perLevel },
  });
  // On the ground as drawn: hills in front hide the drops behind them.
  dropMaterial.depthTest = true;
  dropMaterial.uniforms.uSky.value = kind.sky;
  const mesh = streaks ? new THREE.LineSegments(geometry, dropMaterial) : new THREE.Points(geometry, dropMaterial);
  return { mesh, kind, tiles, seeds };
}

/* A mesh laid on the ground, its heights set as the view moves: the fog
   sheet (FOG_FRAGMENT) or the sky's shadows and lightning (weather-sky.js). */
function createGroundSheet(fragmentShader = FOG_FRAGMENT, uniforms = {}) {
  const corners = new Float32Array(FOG_SIDE ** 2 * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(corners, 3));
  geometry.setIndex(gridIndex(FOG_SIDE - 1));
  const sheetMaterial = material(FOG_VERTEX, fragmentShader, {
    uDrift: { value: new THREE.Vector2() }, uPatch: { value: FOG_PATCH }, uNudge: { value: 0 }, ...uniforms,
  });
  sheetMaterial.side = THREE.DoubleSide;
  // On the ground as drawn: hills in front hide what lies behind them.
  sheetMaterial.depthTest = true;
  return { mesh: new THREE.Mesh(geometry, sheetMaterial), corners, laid: null };
}

function createFog() {
  return createGroundSheet();
}

/* The mesh's corners from (left, top), each on the ground. Laid again only
   when it moves by a corner, the spacing changes or a new window loads. */
function layFog(fog, left, top, spacing, { heightAt, win, roofs }) {
  const laid = fog.laid;
  if (laid && laid.left === left && laid.top === top && laid.spacing === spacing && laid.win === win
    && laid.roofs === roofs) return;
  fog.laid = { left, top, spacing, win, roofs };
  for (let row = 0; row < FOG_SIDE; row += 1) {
    for (let column = 0; column < FOG_SIDE; column += 1) {
      const x = left + column * spacing;
      const y = top + row * spacing;
      const at = (row * FOG_SIDE + column) * 3;
      fog.corners[at] = x;
      fog.corners[at + 1] = y;
      // Over a city, the highest roof the corner's square holds.
      fog.corners[at + 2] = Math.max(heightAt(x, y), roofAround(roofs, x, y, spacing / 2));
    }
  }
  fog.mesh.geometry.attributes.position.needsUpdate = true;
}

function drawFog(fog, frame) {
  layGround(fog, frame);
  fog.mesh.material.uniforms.uDrift.value.set(ALONG_WIND[0] * FOG_DRIFT * frame.seconds,
    ALONG_WIND[1] * FOG_DRIFT * frame.seconds);
}

/* A ground sheet laid over the view's ground. */
function layGround(fog, { view, drawSize, groundZ, heightAt, win, roofs }) {
  const [towardX, towardY] = towardCamera(view);
  // A power of two world units apart, from the zoom alone: neither the
  // tilt nor the ground under the camera changes it.
  const spacing = 2 ** Math.ceil(Math.log2(drawSize.width / view.pixelsPerWorldUnit / FOG_ACROSS));
  // Ground at height h shows h * toward from where height 0 would: the
  // mesh is centred between the ground at the centre's height and the sea
  // at 0, so a low camera over a cliff still fogs the water below it.
  // Corners on whole multiples of the spacing, so a corner keeps its spot
  // (and its height) as the view slides.
  const half = groundZ / 2;
  const across = ((FOG_SIDE - 1) * spacing) / 2;
  const left = Math.floor((view.targetX + half * towardX - across) / spacing) * spacing;
  const top = Math.floor((view.targetY + half * towardY - across) / spacing) * spacing;
  layFog(fog, left, top, spacing, { heightAt, win, roofs });
  fog.mesh.material.uniforms.uNudge.value = FOG_NUDGE[0] + FOG_NUDGE[1] * spacing;
}

/* The tiles covering the view's ground, by their corners: ground at height
   h shows h * toward from where height 0 would, so they span the ground
   from the sea at 0 to the centre's height and SKY above it, as the fog's
   mesh does. Returns how many. */
function layTiles(drops, { view, reach, groundZ }, tile) {
  const [towardX, towardY] = towardCamera(view);
  const half = groundZ / 2;
  const { sky } = drops.kind;
  const wide = reach + (half + sky) * Math.hypot(towardX, towardY);
  const centreX = view.targetX + (half + sky / 2) * towardX;
  const centreY = view.targetY + (half + sky / 2) * towardY;
  const [fromX, toX] = [Math.floor((centreX - wide) / tile), Math.floor((centreX + wide) / tile)];
  const [fromY, toY] = [Math.floor((centreY - wide) / tile), Math.floor((centreY + wide) / tile)];
  const corners = drops.tiles.array;
  let count = 0;
  for (let ty = fromY; ty <= toY && count < MOST_TILES; ty += 1) {
    for (let tx = fromX; tx <= toX && count < MOST_TILES; tx += 1) {
      corners[count * 2] = tx * tile;
      corners[count * 2 + 1] = ty * tile;
      count += 1;
    }
  }
  drops.tiles.needsUpdate = true;
  return count;
}

/* A curling streak's uniforms this frame: its length, its stroke's point in
   the cycle, and the way its curl rolls: square to the wind and to the line
   of sight (camera.js applyTo: the camera stands off along the azimuth,
   raised by the pitch). */
function placeCurls(uniforms, kind, view, seconds) {
  const stretch = curlStretch(kind, view);
  uniforms.uTail.value.set(...kind.tail).multiplyScalar(stretch);
  uniforms.uLife.value = wrap(seconds / CURL_SECONDS, 1);
  const pitch = Number.isFinite(view.pitch) ? view.pitch : Math.PI / 4;
  const toward = new THREE.Vector3(Math.cos(view.azimuth) * Math.cos(pitch),
    Math.sin(view.azimuth) * Math.cos(pitch), Math.sin(pitch));
  const ahead = new THREE.Vector3(-kind.tail[0], -kind.tail[1], 0);
  const side = new THREE.Vector3().crossVectors(toward, ahead);
  // Wind straight at the camera: roll it upright instead.
  if (side.lengthSq() < 1e-6) side.set(0, 0, 1);
  uniforms.uSide.value.copy(side.normalize().multiplyScalar(ahead.length() * stretch));
}

/* Where the drops are this frame: which tiles, and how far they have fallen. */
function placeDrops(drops, frame) {
  const { view, drawSize, seconds, pixelScale } = frame;
  const { kind } = drops;
  const { uniforms } = drops.mesh.material;
  const shown = dropsShown(drawSize.width / view.pixelsPerWorldUnit);
  drops.mesh.visible = shown > 0;
  if (!drops.mesh.visible) return;
  const tile = tileFor(view, drawSize);
  drops.mesh.geometry.instanceCount = layTiles(drops, frame, tile);
  uniforms.uTileSize.value = tile;
  // Wrapped here, in doubles, so the shader's floats never grow with the time.
  uniforms.uFall.value.set(wrap(seconds * kind.carry[0], tile), wrap(seconds * kind.carry[1], tile),
    wrap(seconds * kind.fall, kind.sky));
  uniforms.uSway.value.set(wrap(seconds * 1.5, Math.PI * 2), kind.sway);
  uniforms.uAlpha.value = kind.alpha;
  if (kind.curl > 0) placeCurls(uniforms, kind, view, seconds);
  uniforms.uSize.value = flakePixels(view, pixelScale);
  // The map's height scale can be changed while it is open.
  if (frame.win?.level) uniforms.uPerLevel.value = heightPerLevel(frame.win);
  const count = Math.min(drops.seeds.most, Math.round(countFor(frame, tile, kind) * shown));
  drops.mesh.geometry.setDrawRange(0, count * drops.seeds.ends);
}

/* The share of the drops drawn with the view `span` world units across:
   1 up to DROPS_FULL_SPAN, 0 from DROPS_GONE_SPAN, eased between. */
export function dropsShown(span) {
  if (!(span > 0)) return 1;
  const t = Math.min(1, Math.max(0, (span - DROPS_FULL_SPAN) / (DROPS_GONE_SPAN - DROPS_FULL_SPAN)));
  return 1 - t * t * (3 - 2 * t);
}

/* One way of drawing weather, over every region that has it. */
function createFall({ key, kind, color }, mask, levels) {
  const fogging = kind === "fog";
  const part = fogging ? createFog() : createDrops(kind, levels);
  part.mesh.frustumCulled = false;
  const { uniforms } = part.mesh.material;
  setColor(uniforms.uColor, color);
  uniforms.uMask.value = mask.texture;
  uniforms.uMaskBox.value.set(...mask.box);
  return {
    key, fogging, part, mesh: part.mesh, mask, color: uniforms.uColor.value,
    draw(frame) {
      if (fogging) {
        // With volumetric fog on, a pass after the drawing fogs the map instead.
        part.mesh.visible = !frame.volumetric;
        if (!frame.volumetric) drawFog(part, frame);
        return;
      }
      placeDrops(part, frame);
    },
    dispose() {
      part.mesh.geometry.dispose();
      part.mesh.material.dispose();
      mask.texture.dispose();
    },
  };
}

/* A mask ({data, width, height}) as a texture, smoothly sampled. */
function byteTexture(mask) {
  const texture = new THREE.DataTexture(mask.data, mask.width, mask.height, THREE.RedFormat, THREE.UnsignedByteType);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  // Rows of one byte: not a multiple of four wide in general.
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/* How the sky's shade is blended (weather-sky.js "shade"): the ground's
   colour times what is drawn, and its alpha kept. */
const SHADE_BLEND = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.DstColorFactor,
  blendDst: THREE.ZeroFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
};

/* Each pixel is shaded once: the first of the sky's shade fragments that
   lands on it marks the stencil, and any later one there is dropped. The
   sheet can cross itself on screen (behind a hill, over a roof), and a
   multiply laid twice darkened the overlap. */
const ONCE_A_PIXEL = {
  stencilWrite: true,
  stencilRef: 1,
  stencilFunc: THREE.NotEqualStencilFunc,
  stencilZPass: THREE.ReplaceStencilOp,
};

/* The lightning over the sky's `shade` mesh: the same ground and uniforms,
   lit after the shade is laid (weather-sky.js "flash"). */
function flashOver(shade) {
  const lit = material(FOG_VERTEX, skyFragment(MASK_GLSL, "flash"));
  lit.uniforms = shade.material.uniforms;
  lit.side = THREE.DoubleSide;
  lit.depthTest = true;
  const mesh = new THREE.Mesh(shade.geometry, lit);
  mesh.frustumCulled = false;
  mesh.renderOrder = -0.5;
  return mesh;
}

/* The sky's cloud shadows and lightning (weather-sky.js) over every region
   whose weather has them, or null with none. `regions` as the server sends
   them; with none (a map from before regions), the weather here everywhere. */
function createSky(win, regions, here) {
  const skies = regions.length ? regions : [here];
  if (!skies.some((each) => each?.shade > 0 || each?.lightning > 0)) return null;
  const everywhere = { width: 1, height: 1, step: 1, originX: 0, originY: 0, region: new Uint8Array(1) };
  const ground = regions.length && win ? win : everywhere;
  const masks = skyMasks(ground, skies, EDGE);
  const shade = byteTexture(masks.shade);
  const flash = byteTexture(masks.flash);
  const tint = new THREE.DataTexture(masks.tint.data, masks.tint.width, masks.tint.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tint.magFilter = THREE.LinearFilter;
  tint.minFilter = THREE.LinearFilter;
  tint.needsUpdate = true;
  const sheet = createGroundSheet(skyFragment(MASK_GLSL), {
    uCloud: { value: CLOUD }, uFlashMask: { value: flash }, uFlash: { value: 0 }, uTint: { value: tint },
    uNear: { value: 0 },
  });
  const { uniforms } = sheet.mesh.material;
  uniforms.uMask.value = shade;
  uniforms.uMaskBox.value.set(ground.originX, ground.originY, ...masks.shade.span);
  Object.assign(sheet.mesh.material, SHADE_BLEND, ONCE_A_PIXEL);
  sheet.mesh.frustumCulled = false;
  // Under the drops and the fog: the shadow falls on the ground.
  sheet.mesh.renderOrder = -1;
  // The sheet lies on the ground and the roofs at its corners only, so a
  // roof's edge or a wall standing above its slope failed the depth test and
  // kept its own colour, which edges depending on the camera's turn (user,
  // 2026-12-01: red rain left roof edges uncoloured). A second pass with no
  // depth test colours what the first left, from the sheet in front of it.
  const above = new THREE.Mesh(sheet.mesh.geometry, sheet.mesh.material.clone());
  above.material.uniforms = uniforms;
  above.material.depthTest = false;
  above.frustumCulled = false;
  above.renderOrder = -0.9;
  sheet.mesh.add(above);
  const rate = Math.max(...skies.map((each) => each?.lightning || 0));
  if (rate > 0) sheet.mesh.add(flashOver(sheet.mesh));
  return {
    mesh: sheet.mesh,
    draw(frame) {
      layGround(sheet, frame);
      uniforms.uDrift.value.set(ALONG_WIND[0] * CLOUD_DRIFT * frame.seconds, ALONG_WIND[1] * CLOUD_DRIFT * frame.seconds);
      uniforms.uFlash.value = flashAt(frame.seconds, rate);
      // Up close, no sky shade at all.
      uniforms.uNear.value = nearness(frame.drawSize.width / frame.view.pixelsPerWorldUnit);
    },
    dispose() {
      sheet.mesh.geometry.dispose();
      for (const mesh of [sheet.mesh, ...sheet.mesh.children]) mesh.material.dispose();
      shade.dispose();
      flash.dispose();
      tint.dispose();
    },
  };
}

/* Which chunks may show weather, a byte each, as a texture over the
   window: every one with `explored` null (the setting off). */
function seenTexture(win, explored) {
  if (!win || !explored?.chunk) {
    const texture = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    texture.needsUpdate = true;
    return { texture, box: [0, 0, 1, 1] };
  }
  const { chunk } = explored;
  const columns = Math.ceil((win.originX + win.width * win.step) / chunk);
  const rows = Math.ceil((win.originY + win.height * win.step) / chunk);
  const data = new Uint8Array(columns * rows);
  for (const key of explored.keys) {
    const [cx, cy] = key.split(",").map(Number);
    if (cx >= 0 && cy >= 0 && cx < columns && cy < rows) data[cy * columns + cx] = 255;
  }
  const texture = new THREE.DataTexture(data, columns, rows, THREE.RedFormat, THREE.UnsignedByteType);
  // Rows of one byte: not a multiple of four wide in general.
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return { texture, box: [0, 0, columns * chunk, rows * chunk] };
}

export function createWeatherLayer() {
  const scene = new THREE.Scene();
  let sky = { here: null, regions: [] };
  let falls = [];
  // The sky's shadows and lightning (createSky), or null.
  let shadow = null;
  let levels = null;
  // Where weather may show, and what it was made from: [win, keys, size].
  let seen = null;
  let seenFor = null;

  /* The explored chunks (the setting on) or null (off), made a texture
     again when the setting, the window or the chunks change. */
  function showOnly(win, explored) {
    const key = [win, explored?.keys ?? null, explored?.keys.size ?? 0];
    if (!seenFor || key.some((part, index) => part !== seenFor[index])) {
      seen?.texture.dispose();
      seen = seenTexture(win, explored);
      seenFor = key;
    }
    for (const part of parts()) {
      const { uniforms } = part.mesh.material;
      uniforms.uSeen.value = seen.texture;
      uniforms.uSeenBox.value.set(...seen.box);
    }
  }
  // What the falls were built from, so they are built again only on a change.
  let builtFor = null;
  // Volumetric fog (the map setting) and its ceiling, made with the falls.
  let volumetric = false;
  let fogTop = null;

  // Everything drawn: the falls and the sky's shadows.
  const parts = () => (shadow ? [...falls, shadow] : falls);

  function clear() {
    for (const part of parts()) {
      scene.remove(part.mesh);
      part.dispose();
    }
    levels?.texture.dispose();
    if (!fogTop?.shared) fogTop?.texture.dispose();
  }

  function build(win, roofs) {
    clear();
    levels = levelsTexture(win, roofs);
    fogTop = fogTopTexture(levels);
    const regions = win && sky.regions.length ? sky.regions : [];
    const kinds = regions.length ? fallsIn(regions) : fallsIn([sky.here]);
    falls = kinds.map((kind) => createFall(kind, maskTexture(win, regions, sky.here, kind.key), levels));
    shadow = createSky(win, regions, sky.here);
    for (const part of parts()) scene.add(part.mesh);
  }

  return {
    /* The `weather` of the state (game/connector.py): `particles` where the
       player stands and `regions`, each region's by its code on the map's
       region plane; null indoors. */
    set(weather) {
      const next = { here: weather?.particles || null, regions: weather?.regions || [] };
      if (JSON.stringify(next) === JSON.stringify(sky)) return;
      sky = next;
      builtFor = null;
    },

    /* Volumetric fog on (true) or the fog sheet (false). */
    setVolumetric(on) {
      volumetric = Boolean(on);
    },

    /* What the volumetric fog pass needs this frame (volumetric-fog.js), or
       null with it off or no fog anywhere: drawn after render(). */
    fogVolume() {
      const fall = volumetric ? falls.find((each) => each.fogging) : null;
      if (!fall || !seen) return null;
      const windSpeed = Math.hypot(...WIND);
      return {
        color: fall.color, most: 1, wind: WIND.map((part) => (part / windSpeed) * FOG_DRIFT),
        mask: fall.mask, seen, top: fogTop, perLevel: levels.perLevel,
      };
    },

    /* Whether anything is drawn: the frame loop keeps drawing while so. */
    active() {
      return Boolean(sky.here) || sky.regions.some(Boolean);
    },

    /* Drawn into the picture after the markers. `view` is camera.js's
       camera, `drawSize` the picture's size in CSS pixels, `win` the loaded
       terrain window (its region plane), `roofs` the large places' roofs
       (markers.js), `explored` the explored map to
       show weather over only (null for all of it), `heightAt` the ground's height at a
       world spot, `seconds` the time now, and `pixelScale` the picture's
       pixels per CSS pixel. */
    render({ renderer, camera, view, drawSize, win, roofs = [], explored, heightAt, seconds, pixelScale }) {
      if (!builtFor || builtFor[0] !== win || builtFor[1] !== roofs) {
        build(win, roofs);
        builtFor = [win, roofs];
      }
      if (!falls.length && !shadow) return;
      showOnly(win, explored);
      const groundZ = heightAt(view.targetX, view.targetY);
      const reach = reachFor(view, drawSize);
      const frame = { view, drawSize, win, roofs, reach, groundZ, seconds, heightAt, pixelScale, volumetric };
      shadow?.draw(frame);
      for (const fall of falls) fall.draw(frame);
      renderer.render(scene, camera);
    },
  };
}
