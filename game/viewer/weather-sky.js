/* The sky over the map's weather (user, 2026-12-01): cloud shadows drifting
   over the ground, as dark as a weather row's `sky_shade`, and lightning
   lighting a storm's ground `lightning` times a minute (game/weather.py
   `_particles_of`). Drawn by weather-layer.js on the same ground-hugging mesh
   as the fog sheet, through the same region and explored masks, so it stays
   on the world's ground and thins out at a region's edge. */

// World units: how wide a cloud's shadow is, and how fast clouds drift.
export const CLOUD = 160;
export const CLOUD_DRIFT = 6;
// At a row's full `sky_shade`, the clear sky between clouds keeps this share
// of the darkening, so an overcast sky is dim all over and darker under clouds.
const SHADE_FLOOR = 0.4;
const SHADE_STEPS = 4;
// How bright a flash at its height lights the ground, 0 to 1, and its colour.
const FLASH_MOST = 0.55;
const FLASH_COLOR = "vec3(0.91, 0.94, 1.0)";

/* The sky's fragment shader: `amountAt` (the weather layer's mask code)
   gives the shade there; uFlashMask where lightning falls, uFlash how bright
   it is now. Darkening and the flash are one blend: the ground darkened by
   `dark`, then lit by `flash`. */
export function skyFragment(maskGlsl) {
  return /* glsl */`
precision highp float;
#define SHADE_FLOOR ${SHADE_FLOOR}
#define SHADE_STEPS ${SHADE_STEPS}.0
#define FLASH_MOST ${FLASH_MOST}
uniform vec2 uDrift;
uniform float uCloud;
uniform sampler2D uFlashMask;
uniform float uFlash;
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
void main() {
  vec2 p = (vWorld - uDrift) / uCloud;
  float n = 0.6 * noise(p) + 0.3 * noise(p * 2.1 + 7.0) + 0.1 * noise(p * 4.3 + 13.0);
  float cloud = floor(smoothstep(0.35, 0.65, n) * SHADE_STEPS + 0.5) / SHADE_STEPS;
  float dark = amountAt(vWorld) * mix(SHADE_FLOOR, 1.0, cloud);
  float seen = textureLod(uSeen, (vWorld - uSeenBox.xy) / uSeenBox.zw, 0.0).r;
  float flash = FLASH_MOST * uFlash * seen * textureLod(uFlashMask, (vWorld - uMaskBox.xy) / uMaskBox.zw, 0.0).r;
  float alpha = 1.0 - (1.0 - dark) * (1.0 - flash);
  if (alpha <= 0.0) discard;
  fragColor = vec4(${FLASH_COLOR} * (flash / alpha), alpha);
}
`;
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
