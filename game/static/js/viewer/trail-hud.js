/* The way the player came: a trail of small white dots on the world map,
   one every SPACING cells walked, so a glance shows which way they have
   been going. The newest DOTS are kept; the three oldest fade out, so the
   trail tapers rather than stopping dead.

   Only at a fairly close zoom: zoomed out further, the dots run together
   into a smudge under the player's own marker. This browser's alone -- the
   server has no use for it -- and it starts again after a jump (a reload
   landing somewhere else, a new character), which would otherwise draw a
   line of dots across the map between the two.

   Drawn as points in the map's own picture, after the terrain and the
   markers and against the same depth buffer, so a hill, a place's model or
   the player's figure hides a dot exactly as it hides the ground under it.
   They were page elements laid over the canvas first, and nothing hid
   them: the trail showed through every ridge it went behind. */
import * as THREE from "../vendor/three/three.module.min.js";

const DOTS = 40;
// The oldest dots, oldest first, and how solid each is; every other dot is FULL.
const TAPER = [0.2, 0.45, 0.7];
const FULL = 0.9;
// A dot is left every this many cells walked: forty of them reach back
// about 160 cells.
const SPACING = 4;
// Moved further than this between two frames, the player jumped: start over.
const JUMP = 30;
// Shown once neighbouring dots are drawn at least this many CSS pixels
// apart: any closer and they run together into a solid line.
const MIN_DOT_GAP_PX = 10;
// A dot's size in CSS pixels; drawn at the picture's own coarse pixel.
const DOT_PX = 5;
// How far toward the camera a dot is drawn, in world units, so it is not
// lost in the ground it lies on. Orthographic: this moves its depth only,
// never where it lands on screen.
const LIFT = 0.5;

const VERTEX = /* glsl */`
precision highp float;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uSize;
uniform float uDepthBias;
in vec3 position;
in float aOpacity;
out float vOpacity;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z -= uDepthBias * gl_Position.w;
  gl_PointSize = uSize;
  vOpacity = aOpacity;
}
`;

const FRAGMENT = /* glsl */`
precision highp float;
in float vOpacity;
out vec4 fragColor;
void main() {
  vec2 off = gl_PointCoord - 0.5;
  if (dot(off, off) > 0.25) discard;
  fragColor = vec4(1.0, 1.0, 1.0, vOpacity);
}
`;

export function createTrailHud() {
  const points = [];
  const positions = new Float32Array(DOTS * 3);
  const opacities = new Float32Array(DOTS);
  const geometry = new THREE.BufferGeometry();
  const positionAttribute = new THREE.BufferAttribute(positions, 3);
  const opacityAttribute = new THREE.BufferAttribute(opacities, 1);
  geometry.setAttribute("position", positionAttribute);
  geometry.setAttribute("aOpacity", opacityAttribute);
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { uSize: { value: DOT_PX }, uDepthBias: { value: 0 } },
    transparent: true,
    depthWrite: false,
  });
  const dots = new THREE.Points(geometry, material);
  // The bounding sphere is never recomputed as the trail moves.
  dots.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(dots);

  return {
    /* Where the player is now: a dot if they have walked a cell since the
       last one. */
    record(x, y) {
      const last = points[points.length - 1];
      const moved = last ? Math.hypot(x - last.x, y - last.y) : Infinity;
      if (last && moved > JUMP) points.length = 0;
      // A hop is one cell exactly, give or take rounding: never skipped for it.
      else if (last && moved < SPACING - 1e-6) return;
      points.push({ x, y });
      if (points.length > DOTS) points.shift();
    },
    /* Drawn into the picture after the markers, on the ground as drawn
       (`heightAt`). `pixelScale` is the picture's pixels per CSS pixel
       (core/gfx.js). */
    render({ renderer, camera, view, heightAt, pixelScale }) {
      if (!points.length || view.pixelsPerWorldUnit * SPACING < MIN_DOT_GAP_PX) return;
      points.forEach((point, index) => {
        positions.set([point.x, point.y, heightAt(point.x, point.y)], index * 3);
        opacities[index] = index < TAPER.length && points.length > TAPER.length ? TAPER[index] : FULL;
      });
      positionAttribute.needsUpdate = true;
      opacityAttribute.needsUpdate = true;
      geometry.setDrawRange(0, points.length);
      material.uniforms.uSize.value = Math.max(2, Math.round(DOT_PX * pixelScale));
      material.uniforms.uDepthBias.value = (2 * LIFT) / (camera.far - camera.near);
      renderer.render(scene, camera);
    },
  };
}
