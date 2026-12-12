/* three.js adapter: owns the renderer, the canvas size, and context loss.
   Nothing else in the viewer touches THREE.WebGLRenderer directly, so the
   drawing back end stays swappable and scene code stays testable against a
   fake. */
import * as THREE from "../../vendor/three/three.module.min.js";

// Matches --bg in chat.css, so the map's dead space and the page's are one colour.
export const BACKGROUND = 0x05100f;

/* How many backing-store pixels the map draws per CSS pixel, at its
   chunkiest.

   DELIBERATELY BELOW ONE, and the point is what it is not: device pixel
   ratio. However good the display, the map draws its own coarse grid and
   the present pass below enlarges it nearest-neighbour. The map therefore reads the same
   -- hard-edged, chunky -- on every display instead of turning smooth on a
   good one.

   A SCALE, not a target width: expanding the map shows more terrain rather
   than the same terrain in fatter pixels.

   This is only the floor. Zoomed out, a block or a wall shrinks under one
   backing pixel and nearest-neighbour picks one of several at random, which
   reads as noise; pixelScaleFor raises the scale as the smallest thing that
   has to stay legible shrinks on screen. */
export const PIXEL_SCALE = 1 / 4;

/* The scales the map steps through, chunkiest first, each with the smallest
   on-screen feature size (CSS pixels) it is still used at. Steps rather than
   a continuous scale: every change reallocates the backing store, and a
   ratio drifting with every wheel tick would shimmer. A backing pixel is
   four CSS pixels at the chunkiest, then three, then two (user, 2026-12-07:
   the earlier three, two and one and a half read slightly too smooth), and
   each feature size is set so a block still spans the same
   two backing pixels at every step. */
const SCALE_STEPS = [
  { scale: PIXEL_SCALE, minFeature: 8 },
  { scale: 1 / 3, minFeature: 6 },
  { scale: 0.5, minFeature: 0 },
];
/* How many picture pixels each coarse pixel is drawn from, across and down,
   at pixel scale `scale`: one per CSS pixel, so the picture is drawn at
   about the canvas's CSS resolution at every step (4 at the chunkiest, then
   3, then 2). The present pass shows each coarse pixel as the average of
   its n x n picture pixels.

   Drawn at one sample a coarse pixel, a city's buildings -- a cell each,
   under a coarse pixel when zoomed out -- were picked one at random per
   pixel, a different one at every fraction of a degree of a turn, and the
   city flickered while the camera rotated (user, 2026-12-07). A pan is
   snapped to whole coarse pixels (snapToPixels) and never showed it; a turn
   cannot be snapped. Measured on a walled city at the 0.5 step, the share of
   its pixels changing sharply per 0.2-degree turn: 40% at one sample, 25%
   at 2 x 2, 16% at 4 x 4; at the 1/4 step, 27% at one sample and 11% at
   4 x 4, the street pattern's moire gone. */
export function supersampleFor(scale) {
  return Math.max(1, Math.round(1 / scale));
}
// How far past a threshold the feature size has to go before the scale
// moves off its current step, so a zoom resting on a threshold holds still.
const HYSTERESIS = 0.15;

/* The scale to draw at when the smallest feature that must stay legible is
   `featurePixels` CSS pixels across, given the scale drawn at now. */
export function pixelScaleFor(featurePixels, current = PIXEL_SCALE) {
  const wanted = SCALE_STEPS.find((step) => featurePixels >= step.minFeature);
  const held = SCALE_STEPS.findIndex((step) => step.scale === current);
  if (held < 0 || wanted.scale === current) return wanted.scale;
  const step = SCALE_STEPS[held];
  const above = SCALE_STEPS[held - 1];
  // Still inside the current step's band, widened by the margin each way.
  const low = step.minFeature * (1 - HYSTERESIS);
  const high = above ? above.minFeature * (1 + HYSTERESIS) : Infinity;
  return featurePixels >= low && featurePixels < high ? current : wanted.scale;
}

/* Copies the coarse picture onto the canvas, one canvas pixel at a time:
   each looks up the coarse pixel it falls in, nearest-neighbour unless
   uSmooth (a smooth enlargement; nothing asks for it now -- the CRT's
   softness is the game window's, over the whole frame, shell/screen/).
   A coarse pixel's colour is the average of the uSupersample x uSupersample
   picture pixels it was drawn from (supersampleFor).
   uOffset slides the picture by the fraction of a coarse pixel the camera
   was snapped by (snapToPixels in camera.js), in CSS pixels with y downward. */
const PRESENT_VERTEX = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const PRESENT_FRAGMENT = /* glsl */`
precision highp float;
uniform sampler2D uPicture;
uniform vec2 uPictureSize;
uniform vec2 uCanvasSize;
uniform vec2 uOffset;
uniform float uScale;
uniform float uRatio;
uniform bool uSmooth;
uniform int uSupersample;
out vec4 fragColor;
void main() {
  float per = float(uSupersample);
  vec2 coarseSize = uPictureSize / per;
  vec2 fromCentre = gl_FragCoord.xy / uRatio - uCanvasSize * 0.5;
  vec2 texel = coarseSize * 0.5 + (fromCentre + vec2(uOffset.x, -uOffset.y)) * uScale;
  if (uSmooth) {
    fragColor = texture(uPicture, texel / coarseSize);
    return;
  }
  ivec2 first = ivec2(floor(texel)) * uSupersample;
  vec4 sum = vec4(0.0);
  for (int y = 0; y < uSupersample; y++) {
    for (int x = 0; x < uSupersample; x++) sum += texelFetch(uPicture, first + ivec2(x, y), 0);
  }
  fragColor = sum / (per * per);
}
`;

/* The coarse picture's own target. Two settings keep it looking exactly as
   drawing straight to the canvas did. three.js only colour-encodes the
   built-in materials (the markers) when it draws to the screen or to an XR
   target, so this one says it is XR and sRGB; and an sRGB texture would be
   stored as sRGB too and encoded a second time by the hardware, so its
   storage is named plainly as RGBA8. The raw shaders (terrain, sea, borders)
   write their colours as they are either way. */
function depthStencilTexture() {
  const texture = new THREE.DepthTexture(1, 1, THREE.UnsignedInt248Type);
  texture.format = THREE.DepthStencilFormat;
  return texture;
}

function pictureTarget(depth = true) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: depth,
    // A stencil with the depth: the sky's shade marks each pixel it has
    // tinted so none is tinted twice (weather-layer.js createSky).
    stencilBuffer: depth,
    // A depth a pixel that a pass after the drawing can read (endFrame's
    // `after`: the volumetric fog, viewer/volumetric-fog.js).
    depthTexture: depth ? depthStencilTexture() : undefined,
  });
  target.isXRRenderTarget = true;
  target.texture.colorSpace = THREE.SRGBColorSpace;
  target.texture.internalFormat = "RGBA8";
  return target;
}

export function createGfx(canvas, onResize) {
  // Antialiasing off: it exists to smooth exactly the edges PIXEL_SCALE is
  // there to keep hard, and it costs fill rate to undo our own look.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setClearColor(BACKGROUND, 1);
  // A frame is several render() calls -- coarse terrain, detail terrain,
  // markers -- and each has to compose onto the last. Leaving autoClear on
  // means every pass but the first wipes what came before it, so clearing is
  // the frame loop's job, explicitly, once per frame.
  renderer.autoClear = false;
  // camera.js's applyTo mirrors the projection so the map reads north-up
  // with east on the right, and a mirror reverses every triangle's winding
  // on screen. three.js only accounts for mirrored objects, not a mirrored
  // camera, so the front face is swapped here at the one call that sets it.
  // The reset re-issues it through the swap: three set it once already.
  const gl = renderer.getContext();
  const frontFace = gl.frontFace.bind(gl);
  gl.frontFace = (mode) => frontFace(mode === gl.CW ? gl.CCW : gl.CW);
  renderer.state.reset();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1000);
  const scene = new THREE.Scene();
  const size = { width: 1, height: 1 };
  let pixelScale = PIXEL_SCALE;

  /* The map is drawn into `picture`, not onto the canvas, and present()
     shows it in coarse pixels, each the average of the n x n picture pixels
     it covers (supersampleFor). The picture is one coarse pixel wider than the
     canvas on every side, so sliding it by the snap offset never shows an
     edge; drawSize is how much it covers, in CSS pixels, for the camera's
     frustum and anything else sized in screen pixels. The canvas itself
     draws at the display's own resolution, so the slide can be a fraction
     of a coarse pixel. */
  const picture = pictureTarget();
  // What a pass after the drawing writes, the picture then read from it:
  // made the first time one is asked for.
  let afterPicture = null;
  const drawSize = { width: 1, height: 1 };
  const present = presenter();

  // Each target says how many of its pixels make a coarse one, for present()
  // and for a pass that sizes things in coarse pixels from the target it
  // draws into (local/city.scene.js shiftedMaterial).
  function sizeTarget(target) {
    const per = supersampleFor(pixelScale);
    target.setSize(coarse.width * per, coarse.height * per);
    target.texture.userData.supersample = per;
  }

  // The picture's size in coarse pixels.
  const coarse = { width: 1, height: 1 };
  function sizePicture() {
    const width = Math.ceil(size.width * pixelScale) + 2;
    const height = Math.ceil(size.height * pixelScale) + 2;
    coarse.width = width;
    coarse.height = height;
    sizeTarget(picture);
    if (afterPicture) sizeTarget(afterPicture);
    drawSize.width = width / pixelScale;
    drawSize.height = height / pixelScale;
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    size.width = Math.max(1, rect.width);
    size.height = Math.max(1, rect.height);
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(size.width, size.height, false);
    sizePicture();
    onResize?.();
  }

  /* Only touches the picture when the step changes: resizing it
     reallocates it, which is not a per-frame cost. */
  function setPixelScale(scale) {
    if (scale === pixelScale) return;
    pixelScale = scale;
    sizePicture();
  }

  /* Every render() between these two lands in the picture. */
  function beginFrame() {
    renderer.setRenderTarget(picture);
    renderer.clear();
  }

  /* `after`, if given, is a pass over the finished picture before it is
     shown: after(renderer, picture, into) draws into `into` from `picture`
     (its colours and its depth texture), and `into` is shown instead. */
  function endFrame(offsetX, offsetY, smooth, after = null) {
    let shown = picture;
    if (after) {
      if (!afterPicture) {
        afterPicture = pictureTarget(false);
        sizeTarget(afterPicture);
      }
      renderer.setRenderTarget(afterPicture);
      after(renderer, picture, afterPicture);
      shown = afterPicture;
    }
    renderer.setRenderTarget(null);
    present(renderer, shown, {
      canvasSize: size, scale: pixelScale, ratio: renderer.getPixelRatio(),
      offsetX, offsetY, smooth,
    });
  }

  // The canvas can change size without the window doing so -- switching
  // between the World and Local tabs hides and shows its container -- so
  // watch the element, not just the window.
  window.addEventListener("resize", resize);
  if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    renderer, scene, camera, size, drawSize, canvas, resize, setPixelScale, beginFrame, endFrame,
    // Coarse pixels per CSS pixel: the grid the map reads in and snaps to.
    get pixelScale() { return pixelScale; },
    // Picture pixels per CSS pixel, for anything drawn a set number of
    // picture pixels across (gl_PointSize): the coarse scale, supersampled.
    get drawScale() { return pixelScale * supersampleFor(pixelScale); },
  };
}

/* One full-canvas quad drawn with PRESENT_FRAGMENT. The vertex shader
   ignores the camera, so any camera will do; both faces are kept because
   createGfx swaps the front face for the mirrored projection. */
function presenter() {
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: PRESENT_VERTEX,
    fragmentShader: PRESENT_FRAGMENT,
    uniforms: {
      uPicture: { value: null },
      uPictureSize: { value: new THREE.Vector2(1, 1) },
      uCanvasSize: { value: new THREE.Vector2(1, 1) },
      uOffset: { value: new THREE.Vector2(0, 0) },
      uScale: { value: 1 },
      uRatio: { value: 1 },
      uSmooth: { value: false },
      uSupersample: { value: 1 },
    },
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const camera = new THREE.Camera();
  return (renderer, picture, { canvasSize, scale, ratio, offsetX, offsetY, smooth }) => {
    const { uniforms } = material;
    uniforms.uPicture.value = picture.texture;
    uniforms.uPictureSize.value.set(picture.width, picture.height);
    uniforms.uCanvasSize.value.set(canvasSize.width, canvasSize.height);
    uniforms.uOffset.value.set(offsetX, offsetY);
    uniforms.uScale.value = scale;
    uniforms.uRatio.value = ratio;
    uniforms.uSmooth.value = !!smooth;
    uniforms.uSupersample.value = picture.texture.userData.supersample || 1;
    renderer.render(scene, camera);
  };
}

/* An Electron GPU-process restart kills the WebGL context. Everything the
   viewer draws is rebuildable from application state (textures re-upload,
   geometry rebuilds), so restoring is a re-upload rather than a reload --
   but it has to be wired from the start, because a lost context silently
   stops drawing rather than throwing. */
export function watchContext(gfx, { onLost, onRestored } = {}) {
  gfx.canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault(); // without this the context is never restored
    onLost?.();
  });
  gfx.canvas.addEventListener("webglcontextrestored", () => {
    gfx.renderer.setClearColor(BACKGROUND, 1);
    gfx.resize();
    onRestored?.();
  });
}

export function disposeObject(object) {
  object.traverse?.((node) => {
    node.geometry?.dispose();
    for (const material of asArray(node.material)) material?.dispose();
  });
}

function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}
