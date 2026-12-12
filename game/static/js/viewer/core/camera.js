/* The viewer's camera: an orthographic orbit -- free azimuth, free pitch
   between a shallow floor and straight-down.

   The camera's position is an ABSOLUTE world coordinate (targetX/targetY),
   not an offset from whatever terrain window happens to be loaded. That one
   choice is what removes most of the old renderer's camera bookkeeping:
   rotation pivots at screen center for free (the target *is* screen center),
   a window swap needs no pan rebasing at all, and clamping to the map is a
   pair of Math.min/Math.max instead of a screen-space round trip. See
   docs/viewer-rewrite-plan.md section 3A.

   Everything here is a pure function of a plain `camera` object, so the math
   is testable without a WebGL context or a DOM. */

// The true-isometric cone: looking down this axis makes a unit step along
// either world grid axis project to the same screen length. It is where the
// camera starts, not where it is stuck -- pitch is now a camera field.
export const PITCH = Math.asin(1 / Math.sqrt(3)); // ~35.264 degrees

// Where the camera actually rests: steeper than true isometric, so the
// opening view and C read the map more from above -- relief still shows,
// but far rows no longer stack up behind near ones.
export const REST_PITCH = (50 * Math.PI) / 180;

/* How far the pitch may travel. The ceiling is a true bird's eye: straight
   down works exactly because `up` is computed from the pose below rather
   than left at +Z, which would go degenerate as the view axis lines up with
   it. The floor is the real gate -- the ground-plane maps below divide the
   screen's vertical extent by sin(pitch), so a near-horizon camera stretches
   the visible ground toward infinity: every drag pans a wild distance, and
   the window loader is asked for a footprint no cell budget can cover. 8
   degrees keeps a nearly horizon-on view available while sin still
   sits at a workable 0.14. */
export const MIN_PITCH = (8 * Math.PI) / 180;
export const MAX_PITCH = Math.PI / 2;

/* How far back the camera sits, and its depth range, are worked out per pose
   (depthOf) from what is on screen, not fixed. Orthographic, so the distance
   changes nothing about the image -- but the depth buffer splits near..far
   into 2^24 steps, and the vertex shader's float32 sums lose precision with
   the size of the distance. Fixed at 100,000 units back, two surfaces under
   about 0.04 world units apart flickered through each other in a walked
   city (user, 2026-12-02); posed only as far back as the view needs, a city
   is told apart some hundred times finer.

   The heights everything drawn stands between, in world units, when a
   caller names none: room for a local map's tallest building. */
const DEFAULT_HEIGHTS = { low: -3000, high: 6000 };
// World units of clearance in front of the nearest thing and past the
// farthest, so nothing grazes the near or far plane.
const DEPTH_MARGIN = 50;

/* Where to stand an orthographic camera and how deep to look, for a view
   `halfHeight` world units from the middle of the screen to its top edge,
   at `pitch`, of things standing between heights `low` and `high` (world
   units, the target's ground plane at 0): {distance, far}, near being 1.

   A point at height z drawn v units up the screen from the middle lies
   z / sin(pitch) - v * cot(pitch) toward the camera from the target, so
   the nearest thing on screen is the highest at the bottom edge and the
   farthest the lowest at the top edge. */
export function depthOf(halfHeight, pitch, { low, high } = DEFAULT_HEIGHTS) {
  const sin = Math.max(Math.sin(pitch), 1e-3);
  const cot = Math.cos(pitch) / sin;
  const nearest = high / sin + halfHeight * cot;
  const farthest = low / sin - halfHeight * cot;
  const distance = nearest + DEPTH_MARGIN;
  return { distance, far: distance - farthest + DEPTH_MARGIN };
}

export const MIN_PIXELS_PER_UNIT = 0.01;
export const MAX_PIXELS_PER_UNIT = 160;

export function createCamera(targetX = 0, targetY = 0) {
  return {
    targetX, targetY, azimuth: Math.PI / 4, pitch: REST_PITCH, pixelsPerWorldUnit: 1,
    // The floor a wheel zoom may reach, per camera rather than global: the
    // world view raises it to whatever still keeps the sea quad covering
    // the viewport (see main.js), while the local room graph has no such
    // limit and keeps the module default.
    minPixelsPerWorldUnit: MIN_PIXELS_PER_UNIT,
  };
}

/* Cameras built before pitch existed (and any plain object a test hands in)
   still read as the isometric default rather than as pitch 0, which would
   divide by zero in every ground-plane map here. */
function pitchOf(camera) {
  return Number.isFinite(camera.pitch) ? camera.pitch : PITCH;
}

/* The world-plane offset that shows up as (dxPix, dyPix) of screen motion,
   with dyPix measured downward, the way pointer events report it.

   Derivation: the pose in applyTo gives screen-right in world as
   (sinA, -cosA, 0) -- mirrored, see applyTo -- and screen-up as
   (-sinP*cosA, -sinP*sinA, cosP). A ground
   point's screen offset is its dot product with those two, which is a plain
   2D rotation once the screen-up row is divided through by sinP -- so the
   inverse is that rotation transposed. This replaces forwardGridDelta,
   inverseGridDelta, rotationTransform, rotateGrid, project and
   worldToScreen from the old renderer, all six of them. */
export function screenDeltaToWorld(camera, dxPix, dyPix) {
  const sinA = Math.sin(camera.azimuth);
  const cosA = Math.cos(camera.azimuth);
  const alongRight = dxPix / camera.pixelsPerWorldUnit;
  const alongUp = dyPix / camera.pixelsPerWorldUnit / Math.sin(pitchOf(camera));
  return [cosA * alongUp + sinA * alongRight, sinA * alongUp - cosA * alongRight];
}

/* The screen offset, in pixels and with y measured downward, that a world
   offset shows up as -- screenDeltaToWorld run backwards. The ground-plane
   part is a rotation composed with an axis scale, so its inverse is the same
   rotation transposed with the scale divided out again.

   `dz` is height above the ground plane, and it matters more than it looks:
   anything standing ON the terrain -- the player marker above all -- is drawn
   at its surface height, so it appears further UP the screen than the ground
   point it occupies, by cos(pitch) per unit of height. Treating the player as
   a flat (x, y) is exactly what makes a zoom look like it is aimed at a spot
   below them. */
export function worldDeltaToScreen(camera, dx, dy, dz = 0) {
  const sinA = Math.sin(camera.azimuth);
  const cosA = Math.cos(camera.azimuth);
  const alongRight = sinA * dx - cosA * dy;
  const alongUp = cosA * dx + sinA * dy;
  return [
    alongRight * camera.pixelsPerWorldUnit,
    alongUp * camera.pixelsPerWorldUnit * Math.sin(pitchOf(camera))
      - dz * camera.pixelsPerWorldUnit * Math.cos(pitchOf(camera)),
  ];
}

/* The screen offset a pure height of `dz` contributes, which is the term
   above split out so callers can undo it. */
function heightOffsetPixels(camera, dz) {
  return dz * camera.pixelsPerWorldUnit * Math.cos(pitchOf(camera));
}

/* The world point currently under a screen pixel, on the ground plane. */
export function screenToWorld(camera, xPix, yPix, width, height) {
  const [dx, dy] = screenDeltaToWorld(camera, xPix - width / 2, yPix - height / 2);
  return [camera.targetX + dx, camera.targetY + dy];
}

/* Radius of the ground-plane disc the viewport can see. Azimuth-independent
   (the screen-to-world map is a rotation composed with an axis scale, and
   rotations preserve length), which is exactly why one number suffices to
   size the terrain window at any camera angle. It does grow as the pitch
   drops, though -- a raked view sees further -- which is the other half of
   why MIN_PITCH exists. */
export function groundRadius(camera, width, height) {
  const halfWidth = width / (2 * camera.pixelsPerWorldUnit);
  const halfHeight = height / (2 * camera.pixelsPerWorldUnit) / Math.sin(pitchOf(camera));
  return Math.hypot(halfWidth, halfHeight);
}

/* Every zoom, rotation and tilt is the same move: change one camera field,
   then put the target back so a chosen world point is left exactly where it
   was on screen. Doing it through one helper is what keeps "pivot on the
   player" and "pivot on the cursor" from being two separate pieces of
   arithmetic that can disagree.

   The pivot carries a height. The target itself is always a ground point, so
   the elevated pivot's screen position is measured with its height included
   and then had that height's contribution removed again at the NEW camera
   settings before inverting -- the height's screen offset scales with zoom
   and pitch, so recomputing it after the change is the whole trick. */
function pivotAround(camera, worldX, worldY, worldZ, change) {
  const [xPix, yPix] = worldDeltaToScreen(
    camera, worldX - camera.targetX, worldY - camera.targetY, worldZ);
  change();
  const [dx, dy] = screenDeltaToWorld(
    camera, xPix, yPix + heightOffsetPixels(camera, worldZ));
  camera.targetX = worldX - dx;
  camera.targetY = worldY - dy;
}

/* Put a world point, height included, exactly at screen center. This is what
   "the camera is on the player" means: the player marker is drawn on top of
   the terrain, so centring their ground square instead leaves them floating
   above the middle of the screen and every zoom then looks aimed below
   them. */
export function centerOn(camera, worldX, worldY, worldZ = 0) {
  const [dx, dy] = screenDeltaToWorld(camera, 0, heightOffsetPixels(camera, worldZ));
  camera.targetX = worldX - dx;
  camera.targetY = worldY - dy;
}

/* Zoom while holding a world point still where it already sits on screen.
   The player is that point while the view is still theirs (see main.js's
   cameraPivot), so zooming after a recenter cannot slide them off-center
   no matter where the pointer is; once the user has panned somewhere of
   their own, the cursor takes over, which is what makes wheel zoom feel
   like a map instead of a slideshow. */
export function zoomAbout(camera, factor, worldX, worldY, worldZ = 0) {
  pivotAround(camera, worldX, worldY, worldZ, () => {
    // A camera may carry its own bounds (main.js city mode holds the zoom
    // to a city): applied here, inside the pivot, so a zoom stopped at a
    // bound stops the pivot's slide with it.
    camera.pixelsPerWorldUnit = clamp(
      camera.pixelsPerWorldUnit * factor,
      camera.minPixelsPerWorldUnit || MIN_PIXELS_PER_UNIT, camera.maxPixelsPerWorldUnit || MAX_PIXELS_PER_UNIT);
  });
}

/* The same zoom, pivoting on whatever the ground point under a screen pixel
   happens to be. */
export function zoomAt(camera, factor, xPix, yPix, width, height) {
  const [pivotX, pivotY] = screenToWorld(camera, xPix, yPix, width, height);
  // A cursor picks a point on the ground plane, so its pivot height is 0.
  zoomAbout(camera, factor, pivotX, pivotY, 0);
}

/* Rotate while holding a world point still where it already sits on screen,
   so the view spins around that point instead of swinging it around screen
   center. The player is the pivot whenever the view is still theirs (see
   main.js's cameraPivot), so rotating after a recenter spins the world
   around them instead of sweeping them across the screen. */
export function rotateAbout(camera, radians, worldX, worldY, worldZ = 0) {
  pivotAround(camera, worldX, worldY, worldZ, () => {
    camera.azimuth = (camera.azimuth + radians) % (Math.PI * 2);
  });
}

/* The same rotation, pivoting on whatever the ground point under a screen
   pixel happens to be. */
export function rotateAt(camera, radians, xPix, yPix, width, height) {
  const [pivotX, pivotY] = screenToWorld(camera, xPix, yPix, width, height);
  // A cursor picks a point on the ground plane, so its pivot height is 0.
  rotateAbout(camera, radians, pivotX, pivotY, 0);
}

/* Tilt while holding a world point still where it already sits on screen --
   the same pivot contract as rotateAbout, so a right-drag that both spins
   and tilts keeps one point of the world under the cursor rather than
   fighting itself. The pitch is clamped, not wrapped: azimuth is a circle,
   elevation is a segment with a floor and a ceiling. */
export function tiltAbout(camera, radians, worldX, worldY, worldZ = 0) {
  pivotAround(camera, worldX, worldY, worldZ, () => {
    camera.pitch = clamp(pitchOf(camera) + radians, MIN_PITCH, MAX_PITCH);
  });
}

/* The same tilt, pivoting on whatever the ground point under a screen pixel
   happens to be. */
export function tiltAt(camera, radians, xPix, yPix, width, height) {
  const [pivotX, pivotY] = screenToWorld(camera, xPix, yPix, width, height);
  // A cursor picks a point on the ground plane, so its pivot height is 0.
  tiltAbout(camera, radians, pivotX, pivotY, 0);
}

/* The camera moved onto the nearest whole step of `pixelSize` CSS pixels
   on screen, and how far that moved the picture: [targetX, targetY,
   offsetX, offsetY], the offset in CSS pixels with y downward.

   The map is drawn coarse (gfx.js), and a pan by a fraction of one of its
   pixels re-rounds every edge to a different pixel -- some up, some down --
   so blocks crawl and change width as the view slides. An orthographic pan
   is a pure translation of the whole picture, height included, so a pan
   that only ever lands on whole pixels redraws the same picture moved over.
   gfx.js's present() then slides that picture by the offset, so the motion
   stays smooth while nothing in it is re-rounded. */
export function snapToPixels(camera, pixelSize) {
  const [screenX, screenY] = worldDeltaToScreen(camera, camera.targetX, camera.targetY);
  const offsetX = screenX - Math.round(screenX / pixelSize) * pixelSize;
  const offsetY = screenY - Math.round(screenY / pixelSize) * pixelSize;
  const [dx, dy] = screenDeltaToWorld(camera, -offsetX, -offsetY);
  return [camera.targetX + dx, camera.targetY + dy, offsetX, offsetY];
}

/* Held inside the rectangle `width` by `height` whose corner is (x, y): the
   whole map by default, or a city and the ground round it while it is walked. */
export function clampTarget(camera, worldWidth, worldHeight, x = 0, y = 0) {
  camera.targetX = clamp(camera.targetX, x, x + worldWidth - 1);
  camera.targetY = clamp(camera.targetY, y, y + worldHeight - 1);
}

/* Pose a THREE.OrthographicCamera from this state. The frustum is sized in
   world units directly (pixels / pixelsPerWorldUnit) with camera.zoom left
   at 1, so there is one scale in the system rather than two fighting.

   Left and right are swapped, which mirrors the image. The world is
   right-handed with z up, so seen from above +x turns into +y
   counter-clockwise -- but the map's rows run north to south (north is -Y),
   and east has to turn into south CLOCKWISE for a map to read the right way
   round. No pose can undo a mirror, so the projection does it. gfx.js
   flips WebGL's front face to match, or culling would drop every front
   face.

   `heights` ({low, high}, world units over the target's ground plane)
   bounds everything drawn; the camera's distance and depth are fitted to
   it and to the view (depthOf). Anything outside it is clipped. */
export function applyTo(camera, orthographic, width, height, heights = DEFAULT_HEIGHTS) {
  const halfWidth = width / (2 * camera.pixelsPerWorldUnit);
  const halfHeight = height / (2 * camera.pixelsPerWorldUnit);
  orthographic.left = halfWidth;
  orthographic.right = -halfWidth;
  orthographic.top = halfHeight;
  orthographic.bottom = -halfHeight;
  const pitch = pitchOf(camera);
  const { distance, far } = depthOf(halfHeight, pitch, heights);
  orthographic.near = 1;
  orthographic.far = far;
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const cosAzimuth = Math.cos(camera.azimuth);
  const sinAzimuth = Math.sin(camera.azimuth);
  // Screen-up in world, spelled out rather than left as +Z. It is the same
  // vector the ground-plane maps above are derived from, so the two stay in
  // agreement by construction -- and unlike +Z it stays perpendicular to the
  // view axis at a straight-down bird's eye, where +Z would collapse the
  // lookAt basis into NaNs.
  orthographic.up.set(-sinPitch * cosAzimuth, -sinPitch * sinAzimuth, cosPitch);
  orthographic.position.set(
    camera.targetX + cosPitch * cosAzimuth * distance,
    camera.targetY + cosPitch * sinAzimuth * distance,
    sinPitch * distance,
  );
  orthographic.lookAt(camera.targetX, camera.targetY, 0);
  orthographic.updateProjectionMatrix();
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}
