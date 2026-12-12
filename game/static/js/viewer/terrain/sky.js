/* The sky, seen from the ground: what the player's eye (core/first-person.js)
   sees above the horizon. The map seen from above never shows it -- its
   camera looks down, and the sea fills the frame to every edge.

   One full-screen sheet drawn before everything else, with no depth: each
   pixel works out the direction it looks in from the camera's own matrices,
   so the sky turns with the eye and the mirrored projection (core/gfx.js)
   needs nothing special. In it:

     - the blue deepening from a pale haze at the horizon to the zenith;
     - the sun, where the terrain's light comes from (LIGHTING's SUN_DIR),
       so the bright side of every hill faces it;
     - fair-weather clouds on a layer high overhead, thinning to haze toward
       the horizon as real cloud decks do in perspective;
     - stars, once the hour's light has gone.

   Lit by the same daylight uniform as the ground and graded by the same
   grade(), so it darkens with the hour and takes the terminal palette with
   everything else. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { LIGHTING, GRADING, SURFACE_LOOK, tealFilter } from "./terrain.glsl.js";

const SKY_VERTEX = /* glsl */`
precision highp float;
in vec3 position;
out vec2 vClip;
void main() {
  vClip = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const SKY_FRAGMENT = /* glsl */`
precision highp float;

uniform mat4 uInverseViewProjection;
uniform vec3 uEye;
uniform float uTime;

in vec2 vClip;
out vec4 fragColor;

${LIGHTING}
${GRADING}
${SURFACE_LOOK}

const vec3 ZENITH = vec3(0.24, 0.42, 0.78);
const vec3 HORIZON = vec3(0.70, 0.80, 0.90);
const vec3 SUN_DISC = vec3(1.0, 0.96, 0.86);
const vec3 CLOUD_LIT = vec3(1.0, 0.98, 0.95);
const vec3 CLOUD_SHADE = vec3(0.62, 0.66, 0.74);
// The cloud deck's height over the eye and how far it drifts a second, in
// world units, and how much of the sky it covers.
const float CLOUD_HEIGHT = 900.0;
const float CLOUD_SCALE = 1400.0;
const float CLOUD_DRIFT = 8.0;
const float CLOUD_COVER = 0.46;

float cloudNoise(vec2 p) {
  return markNoise(p) * 0.5 + markNoise(p * 2.03 + 11.0) * 0.25
    + markNoise(p * 4.1 + 23.0) * 0.15 + markNoise(p * 8.3 + 5.0) * 0.1;
}

void main() {
  vec4 far = uInverseViewProjection * vec4(vClip, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uEye);
  float up = dir.z;

  // Blue overhead, haze at the horizon; under it the haze carries on, so a
  // gap at the end of the sea is the sky's own colour, not a seam.
  float t = pow(clamp(up, 0.0, 1.0), 0.45);
  vec3 color = mix(HORIZON, ZENITH, t);

  // The sun: a small disc and the glow round it, brightest at the horizon.
  float toSun = max(dot(dir, SUN_DIR), 0.0);
  color += SUN_COLOR * pow(toSun, 24.0) * 0.35;
  color = mix(color, SUN_DISC * 1.4, smoothstep(0.9993, 0.9997, toSun));

  // Clouds where the ray meets the deck overhead.
  if (up > 0.01) {
    vec2 at = uEye.xy + dir.xy * (CLOUD_HEIGHT / up);
    vec2 p = (at + vec2(uTime * CLOUD_DRIFT, uTime * CLOUD_DRIFT * 0.4)) / CLOUD_SCALE;
    float n = cloudNoise(p);
    float cover = smoothstep(1.0 - CLOUD_COVER, 1.0 - CLOUD_COVER + 0.22, n);
    // Their sunward sides lit, their bellies grey.
    float lit = clamp(0.55 + (cloudNoise(p + SUN_DIR.xy * 0.03) - n) * -6.0, 0.0, 1.0);
    vec3 cloud = mix(CLOUD_SHADE, CLOUD_LIT, lit) + SUN_COLOR * pow(toSun, 8.0) * 0.25;
    // Far off, the deck melts into the horizon haze.
    float near = smoothstep(0.02, 0.22, up);
    color = mix(color, cloud, cover * near * 0.92);
  }

  // Stars, as the light goes: fixed to the sky, not to the screen.
  float night = 1.0 - smoothstep(0.25, 0.7, dot(uDaylight, vec3(0.333)));
  if (night > 0.0 && up > 0.0) {
    vec2 cell = floor(dir.xy / (up + 0.6) * 420.0);
    float star = step(0.9965, markHash(cell)) * smoothstep(0.0, 0.25, up);
    color += vec3(star * night * 2.2) / max(uDaylight, vec3(0.05));
  }

  fragColor = vec4(grade(color), 1.0);
}
`;

export function createSky(daylight) {
  const uniforms = {
    uDaylight: daylight,
    uTealFilter: tealFilter,
    uInverseViewProjection: { value: new THREE.Matrix4() },
    uEye: { value: new THREE.Vector3() },
    uTime: { value: 0 },
  };
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    uniforms,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  sheet.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(sheet);
  const sheetCamera = new THREE.Camera();
  return {
    render(renderer, camera) {
      camera.updateMatrixWorld();
      uniforms.uInverseViewProjection.value
        .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
      uniforms.uEye.value.setFromMatrixPosition(camera.matrixWorld);
      uniforms.uTime.value = performance.now() / 1000;
      renderer.render(scene, sheetCamera);
    },
    dispose() {
      sheet.geometry.dispose();
      material.dispose();
    },
  };
}
