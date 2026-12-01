/* Volumetric fog (user, 2026-12-01, on trial: the "Volumetric fog" map
   setting; with it off the map draws weather-layer.js's fog sheet instead,
   and pulling this out is this file, its setting and the few lines that call
   it in main.js, weather-layer.js and core/gfx.js).

   A pass over the finished coarse picture (core/gfx.js endFrame's `after`):
   for each pixel it rebuilds the world point the pixel shows from the
   picture's depth, then walks from there toward the camera, adding up how
   much fog it passes through. The camera is orthographic, so every pixel
   looks along the same line and the walk is the same for all of them.

   The fog fills the ground up to a ceiling a few world units above the
   ground smoothed over FOG_TOP_BLUR (weather-layer.js `fogTop`): valleys
   fill, ridges and city roofs stand out of it, and a low camera looks
   through more of it toward the horizon. Within it, 3D noise drifting on
   the wind makes it thicker and thinner; the region mask and the explored
   mask (the same textures the drops use) say where it falls at all. The
   opacity is cut into a few hard steps, so it reads as pixel art like the
   rest of the map. */
import * as THREE from "../vendor/three/three.module.min.js";

// How many samples a pixel's walk takes, and the longest walk (world units).
const STEPS = 24;
const LONGEST = 600;
// World units: how far above the fog's ceiling it thins out to nothing,
// how wide a patch of thicker fog is and how tall.
const SOFT = 4;
const PATCH = 18;
const PATCH_TALL = 8;
// How opaque a world unit of the thickest fog is.
const DENSITY = 0.12;
const STEPPED = 6;

const VERTEX = /* glsl */`
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */`
precision highp float;
#define STEPS ${STEPS}
#define SOFT ${SOFT.toFixed(1)}
#define STEPPED ${STEPPED.toFixed(1)}
uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform mat4 uWorldFromClip;
uniform vec3 uTowardCamera;   // a world unit's step back along the line of sight
uniform vec3 uColor;
uniform float uDensity;
uniform float uLongest;
uniform vec3 uDrift;          // the noise's drift on the wind (x, y) and its slow churn (z)
uniform vec2 uPatch;          // a patch's width and height
uniform sampler2D uMask;
uniform vec4 uMaskBox;
uniform sampler2D uSeen;
uniform vec4 uSeenBox;
uniform sampler2D uTop;       // the fog's ceiling, in levels
uniform vec4 uTopBox;
uniform float uPerLevel;
in vec2 vUv;
out vec4 fragColor;

float hash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y);
  float b = mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y);
  return mix(a, b, f.z);
}
float at(sampler2D map, vec4 box, vec2 world) {
  return textureLod(map, (world - box.xy) / box.zw, 0.0).r;
}
// How thick the fog is at a world point, 0 to 1.
float thickness(vec3 q) {
  float amount = at(uMask, uMaskBox, q.xy) * at(uSeen, uSeenBox, q.xy);
  if (amount <= 0.0) return 0.0;
  float ceiling = at(uTop, uTopBox, q.xy) * uPerLevel;
  float under = clamp((ceiling + SOFT - q.z) / SOFT, 0.0, 1.0);
  if (under <= 0.0) return 0.0;
  vec3 p = vec3((q.xy - uDrift.xy) / uPatch.x, q.z / uPatch.y + uDrift.z);
  float n = 0.55 * noise(p * vec3(0.4, 0.4, 1.0) + 3.0) + 0.3 * noise(p) + 0.15 * noise(p * 2.3 + 11.0);
  return amount * under * smoothstep(0.3, 0.65, n);
}
void main() {
  vec4 scene = texture(uScene, vUv);
  float depth = texture(uDepth, vUv).r;
  // Nothing drawn here: no ground to fog.
  if (depth >= 1.0) { fragColor = scene; return; }
  vec4 seen = uWorldFromClip * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec3 ground = seen.xyz / seen.w;
  // Back toward the camera as far as the fog's ceiling over the ground seen,
  // climbing uTowardCamera.z a unit.
  float ceiling = at(uTop, uTopBox, ground.xy) * uPerLevel + SOFT;
  float reach = clamp((ceiling - ground.z) / max(uTowardCamera.z, 0.02), 0.0, uLongest);
  if (reach <= 0.0) { fragColor = scene; return; }
  float stride = reach / float(STEPS);
  float through = 0.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 q = ground + uTowardCamera * (stride * (float(i) + 0.5));
    through += thickness(q) * stride;
  }
  float alpha = 1.0 - exp(-through * uDensity);
  alpha = floor(alpha * STEPPED + 0.5) / STEPPED;
  fragColor = vec4(mix(scene.rgb, uColor, alpha), scene.a);
}
`;

export function createVolumetricFog() {
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uScene: { value: null }, uDepth: { value: null },
      uWorldFromClip: { value: new THREE.Matrix4() }, uTowardCamera: { value: new THREE.Vector3() },
      uColor: { value: new THREE.Vector3(1, 1, 1) }, uDensity: { value: DENSITY }, uLongest: { value: LONGEST },
      uDrift: { value: new THREE.Vector3() }, uPatch: { value: new THREE.Vector2(PATCH, PATCH_TALL) },
      uMask: { value: null }, uMaskBox: { value: new THREE.Vector4() },
      uSeen: { value: null }, uSeenBox: { value: new THREE.Vector4() },
      uTop: { value: null }, uTopBox: { value: new THREE.Vector4() }, uPerLevel: { value: 1 },
    },
    depthTest: false,
    depthWrite: false,
    // gfx.js swaps the front face for the mirrored map camera: a quad seen
    // from either side, as the present pass's is.
    side: THREE.DoubleSide,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const screen = new THREE.Camera();

  return {
    /* Draws `picture` fogged into `into` (the render target already set).
       `camera` is the camera the picture was drawn with; `volume` the fog's
       (weather-layer.js fogVolume); `seconds` the time now. */
    render(renderer, picture, into, { camera, volume, seconds }) {
      const { uniforms } = material;
      uniforms.uScene.value = picture.texture;
      uniforms.uDepth.value = picture.depthTexture;
      camera.updateMatrixWorld();
      uniforms.uWorldFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      // The camera looks down its own -z: one unit back toward it.
      uniforms.uTowardCamera.value.set(0, 0, 1).transformDirection(camera.matrixWorld);
      uniforms.uColor.value.copy(volume.color);
      uniforms.uDensity.value = DENSITY * volume.most;
      uniforms.uDrift.value.set(volume.wind[0] * seconds, volume.wind[1] * seconds, seconds * 0.02);
      for (const [name, part] of [["uMask", volume.mask], ["uSeen", volume.seen], ["uTop", volume.top]]) {
        uniforms[name].value = part.texture;
        uniforms[`${name}Box`].value.set(...part.box);
      }
      uniforms.uPerLevel.value = volume.perLevel;
      renderer.setRenderTarget(into);
      renderer.render(scene, screen);
    },
  };
}
