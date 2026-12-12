/* The sky over the map's weather (user, 2026-12-01): cloud shadows drifting
   over the ground, as dark as a weather row's `sky_shade`, and lightning
   lighting a storm's ground `lightning` times a minute (game/weather.py
   `_particles_of`). A row's `sky_tint` colours the shadows: red rain's
   ground lies under a blood-red sky. Drawn by weather-layer.js on the same
   ground-hugging mesh as the fog sheet, through the same region and
   explored masks, so it stays on the world's ground and thins out at a
   region's edge. */

// World units: how wide a cloud's shadow is, and how fast clouds drift.
export const CLOUD = 160;
export const CLOUD_DRIFT = 6;
// At a row's full `sky_shade`, the clear sky between clouds keeps this share
// of the darkening, so an overcast sky is dim all over and darker under clouds.
const SHADE_FLOOR = 0.4;
const SHADE_STEPS = 4;
// A view this many world units across or fewer is not shaded by the sky at
// all; one PATTERN_SPAN or more across shows the clouds' shadows; between,
// they fade in (nearness). Up close the sky only ever got in the way of
// seeing the player and the streets: a shadow's edge across them, then an
// even tint over everything (user, 2026-12-02).
const CLEAR_SPAN = CLOUD;
const PATTERN_SPAN = CLOUD * 3;
// How bright a flash at its height lights the ground, 0 to 1, and its colour.
const FLASH_MOST = 0.55;
const FLASH_COLOR = "vec3(0.91, 0.94, 1.0)";

/* The sky's fragment shaders, `part` "shade" or "flash", drawn one over the
   other with the same uniforms; `amountAt` (the weather layer's mask code)
   gives the shade there.

   "shade" scales the ground's own colour, channel by channel (the
   material's blend multiplies the ground by what is drawn, weather-layer.js
   SHADE_BLEND): under a full shadow by uTint, the colour of the light
   there, so a tint of 00 blacks a colour out and ff leaves it; black (no
   tint) only darkens. Never above 1: a shadow never lightens the ground
   (user, 2026-12-01: red rain glowed).

   Up close (uNear toward 1) the shade fades out entirely (nearness).

   "flash" lights the ground toward the flash's colour where lightning
   falls (uFlashMask), as bright as uFlash is now. */
export function skyFragment(maskGlsl, part = "shade") {
  return /* glsl */`
precision highp float;
#define SHADE_FLOOR ${SHADE_FLOOR}
#define SHADE_STEPS ${SHADE_STEPS}.0
#define FLASH_MOST ${FLASH_MOST}
#define FLASH ${part === "flash" ? 1 : 0}
uniform vec2 uDrift;
uniform float uCloud;
uniform sampler2D uFlashMask;
uniform sampler2D uTint;
uniform float uFlash;
uniform float uNear;
in vec2 vWorld;
out vec4 fragColor;
${maskGlsl}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// How clouded the sky is over a world spot, 0 to 1, unstepped.
float cloudAt(vec2 world) {
  vec2 p = (world - uDrift) / uCloud;
  float n = 0.6 * noise(p) + 0.3 * noise(p * 2.1 + 7.0) + 0.1 * noise(p * 4.3 + 13.0);
  return smoothstep(0.35, 0.65, n);
}
void main() {
  vec2 inMask = (vWorld - uMaskBox.xy) / uMaskBox.zw;
#if FLASH
  float seen = textureLod(uSeen, (vWorld - uSeenBox.xy) / uSeenBox.zw, 0.0).r;
  float flash = FLASH_MOST * uFlash * seen * textureLod(uFlashMask, inMask, 0.0).r;
  if (flash <= 0.0) discard;
  fragColor = vec4(${FLASH_COLOR}, flash);
#else
  float cloud = floor(cloudAt(vWorld) * SHADE_STEPS + 0.5) / SHADE_STEPS;
  float dark = amountAt(vWorld) * mix(SHADE_FLOOR, 1.0, cloud) * (1.0 - uNear);
  if (dark <= 0.0) discard;
  fragColor = vec4(mix(vec3(1.0), textureLod(uTint, inMask, 0.0).rgb, dark), 1.0);
#endif
}
`;
}

/* How much of the sky's shade a view `span` world units across leaves out:
   1 at CLEAR_SPAN or less (none drawn), 0 at PATTERN_SPAN or more (all of
   it), eased between. */
export function nearness(span) {
  if (!(span > 0)) return 0;
  const t = Math.min(1, Math.max(0, (span - CLEAR_SPAN) / (PATTERN_SPAN - CLEAR_SPAN)));
  return 1 - t * t * (3 - 2 * t);
}

function hash(index) {
  const value = Math.sin(index * 12.9898) * 43758.5453;
  return value - Math.floor(value);
}

/* How bright lightning is at `seconds`, 0 to 1, striking `perMinute` times a
   minute at moments drawn from the time alone: a bright stroke, a dip, a
   second stroke, then a fade. */
export function flashAt(seconds, perMinute) {
  if (!(perMinute > 0)) return 0;
  const gap = 60 / perMinute;
  const index = Math.floor(seconds / gap);
  const since = seconds - (index * gap + hash(index) * Math.max(0, gap - 1));
  if (since < 0 || since > 0.6) return 0;
  if (since < 0.07) return 1;
  if (since < 0.13) return 0.25;
  if (since < 0.22) return 0.8;
  return 0.8 * (1 - (since - 0.22) / 0.38);
}
