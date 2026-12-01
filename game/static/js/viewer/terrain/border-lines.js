/* The region borders, drawn as an overlay.

   Its own scene, drawn after the terrain and before the markers. Depth
   tested against the terrain, so a ridge between you and a border hides
   the stretch behind it, as it hides the ground the border runs over. The
   line sits exactly on the rim it marks, so it is pulled a cell toward the
   camera first: otherwise it z-fights the very top face it lies along.

   The width is in SCREEN pixels and stays there at every zoom. A line with
   a width in world units is either a hairline when the whole map is in
   frame -- the zoom the lines exist for -- or a painted road several cells
   across when you are stood next to it, and there is no width that is
   neither. WebGL's own line primitive cannot do this (gl.lineWidth is
   capped at 1 by every browser that matters), so each segment is drawn as
   an instanced quad that the vertex shader expands sideways in screen
   space: project both ends, step half a width along the screen-space
   normal, project back.

   The quad is also stretched half a width along its own direction at each
   end. Consecutive segments meet at right angles on a cell grid, and
   without that overlap every corner of the staircase shows a notch. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { heightPerLevel } from "../core/vertical-scale.js";

// Line width in CSS pixels: uResolution is the canvas's CSS size, so the
// width holds on screen whatever pixel scale gfx.js draws at.
const LINE_PIXELS = 2.0;
// A bright line with a dark one under it, drawn in two passes. One colour
// cannot win everywhere: a world's palette runs from snowfields to black
// basalt and open water, and whichever of the two the ground is close to,
// the other is standing against it.
const LINE_COLOR = new THREE.Color(1.0, 0.98, 0.86);
const SHADOW_COLOR = new THREE.Color(0.05, 0.05, 0.07);
const SHADOW_EXTRA_PIXELS = 2.0;

const VERTEX = /* glsl */`
precision highp float;

uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec2 uResolution;
uniform float uWidth;
// How far toward the camera the line is pulled, in world units.
uniform float uLift;

// x picks the segment's end (0 or 1), y its side (-1 or +1).
in vec2 aCorner;
in vec3 aStart;
in vec3 aEnd;

void main() {
  // View space looks down -z, so +z is toward the camera.
  vec4 viewStart = modelViewMatrix * vec4(aStart, 1.0);
  vec4 viewEnd = modelViewMatrix * vec4(aEnd, 1.0);
  viewStart.z += uLift;
  viewEnd.z += uLift;
  vec4 clipStart = projectionMatrix * viewStart;
  vec4 clipEnd = projectionMatrix * viewEnd;
  vec2 halfRes = uResolution * 0.5;
  vec2 screenStart = (clipStart.xy / clipStart.w) * halfRes;
  vec2 screenEnd = (clipEnd.xy / clipEnd.w) * halfRes;
  vec2 along = screenEnd - screenStart;
  // A segment can project to nothing at a grazing angle; a zero-length
  // direction would make the normal NaN and take the whole quad with it.
  vec2 dir = length(along) > 1e-5 ? normalize(along) : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  float reach = uWidth * 0.5;
  vec2 screen = mix(screenStart - dir * reach, screenEnd + dir * reach, aCorner.x)
    + normal * reach * aCorner.y;

  vec4 clip = mix(clipStart, clipEnd, aCorner.x);
  clip.xy = screen / halfRes * clip.w;
  gl_Position = clip;
}
`;

const FRAGMENT = /* glsl */`
precision highp float;
uniform vec3 uColor;
uniform float uOpacity;
out vec4 fragColor;
void main() {
  fragColor = vec4(uColor, uOpacity);
}
`;

function createMaterial(color, width, opacity) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uResolution: { value: new THREE.Vector2(1, 1) },
      uWidth: { value: width },
      uLift: { value: 0 },
      uColor: { value: color },
      uOpacity: { value: opacity },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    // A screen-space quad's winding depends on which way its segment points,
    // and gfx.js mirrors the projection on top of that, so half of them face
    // away from the camera and would be culled.
    side: THREE.DoubleSide,
  });
}

/* The unit quad every segment is drawn from. Non-instanced attributes, so
   one copy serves however many segments a world has. */
function quadGeometry() {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("aCorner", new THREE.Float32BufferAttribute(
    [0, -1, 1, -1, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
}

export function createBorderLines() {
  const scene = new THREE.Scene();
  const shadow = createMaterial(SHADOW_COLOR, LINE_PIXELS + SHADOW_EXTRA_PIXELS, 0.85);
  const line = createMaterial(LINE_COLOR, LINE_PIXELS, 1.0);
  let meshes = [];
  let built = null;
  let visible = true;

  function clear() {
    for (const mesh of meshes) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    meshes = [];
  }

  return {
    /* Build the overlay for a loaded window. `win.region` is the region
       plane as fetched; a window without one draws nothing.

       Rebuilt only when the window itself changes, not on every setWindow:
       digging POI pads re-uploads the level grid through the same call, and
       re-deriving tens of thousands of segments for a few flattened cells
       would be the most expensive thing in the frame it happened on. */
    setWindow(win, segments) {
      if (built === win) return;
      clear();
      built = win;
      if (!segments || !segments.length) return;
      const count = segments.length / 6;
      const starts = new Float32Array(count * 3);
      const ends = new Float32Array(count * 3);
      const levelHeight = heightPerLevel(win);
      shadow.uniforms.uLift.value = win.step;
      line.uniforms.uLift.value = win.step;
      for (let i = 0; i < count; i++) {
        const at = i * 6;
        starts[i * 3] = win.originX + segments[at] * win.step;
        starts[i * 3 + 1] = win.originY + segments[at + 1] * win.step;
        starts[i * 3 + 2] = segments[at + 2] * levelHeight;
        ends[i * 3] = win.originX + segments[at + 3] * win.step;
        ends[i * 3 + 1] = win.originY + segments[at + 4] * win.step;
        ends[i * 3 + 2] = segments[at + 5] * levelHeight;
      }
      // Both passes share one set of endpoints; only the width and colour
      // the material carries differ.
      const startAttribute = new THREE.InstancedBufferAttribute(starts, 3);
      const endAttribute = new THREE.InstancedBufferAttribute(ends, 3);
      for (const [order, material] of [shadow, line].entries()) {
        const geometry = quadGeometry();
        geometry.setAttribute("aStart", startAttribute);
        geometry.setAttribute("aEnd", endAttribute);
        geometry.instanceCount = count;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = order;
        mesh.frustumCulled = false;
        meshes.push(mesh);
        scene.add(mesh);
      }
    },
    setVisible(on) {
      visible = !!on;
    },
    render(renderer, camera, size) {
      if (!visible || !meshes.length) return;
      shadow.uniforms.uResolution.value.set(size.width, size.height);
      line.uniforms.uResolution.value.set(size.width, size.height);
      renderer.render(scene, camera);
    },
    segmentCount: () => (meshes.length ? meshes[0].geometry.instanceCount : 0),
    dispose() {
      clear();
      shadow.dispose();
      line.dispose();
    },
  };
}
