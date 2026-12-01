/* The world map seen through the player's eyes (the 1P key beside the map's
   F key, #first-person).

   A perspective camera stood on the player, at EYE_HEIGHT above the ground
   under them, looking the way the map's screen-up points: world
   (-cos A, -sin A) for the world camera's azimuth A (camera.js). So the
   movement keys need nothing new -- W walks the way the eye looks, A and D
   step sideways -- and turning the eye is turning the world camera.

   The projection is mirrored left for right exactly as camera.js applyTo
   mirrors the map's: the world is right-handed with north at -Y, so an
   unmirrored eye looking north would see east on its left, and gfx.js has
   swapped WebGL's front face for the mirror once for every camera. */
import * as THREE from "../../vendor/three/three.module.min.js";

// World units above the ground under the player. A block is one unit across
// and one level of height is four (vertical-scale.js), so the eye stands
// about half a level up: low enough to be on the ground, high enough to see
// over a one-block lip.
export const EYE_HEIGHT = 2;

/* The zoom the map's other readers see while the eye is down: the place
   models' size (markers.js markerScale) and which copy of the terrain is
   drawn (terrain/lod.js). Close in, so places stand at their smallest size
   and every cell is its own block. The world camera's own zoom is left
   alone, so the map comes back as it was. */
export const FIRST_PERSON_ZOOM = 40;

const MAX_LOOK = (80 * Math.PI) / 180;
const MIN_FOV = 30;
const MAX_FOV = 90;
const DEFAULT_FOV = 70;

export function createFirstPerson() {
  const camera = new THREE.PerspectiveCamera(DEFAULT_FOV, 1, 0.1, 100000);
  // Up and down from level, in radians; up is positive.
  let look = 0;
  return {
    camera,
    on: false,
    /* Look up or down by `radians`, stopping short of straight up or down,
       where the eye's up vector would line up with the way it looks. */
    tilt(radians) {
      look = Math.max(-MAX_LOOK, Math.min(MAX_LOOK, look + radians));
    },
    /* The wheel: a factor above 1 narrows the field of view (zooms in). */
    zoom(factor) {
      camera.fov = Math.max(MIN_FOV, Math.min(MAX_FOV, camera.fov / factor));
    },
    /* Stand the eye at (x, y, z), facing azimuth A's screen-up. */
    pose({ x, y, z, azimuth, width, height, far }) {
      camera.aspect = width / height;
      camera.far = far;
      camera.updateProjectionMatrix();
      // Row 0 of the projection negated: clip-space x flipped, the mirror.
      const m = camera.projectionMatrix.elements;
      m[0] = -m[0]; m[4] = -m[4]; m[8] = -m[8]; m[12] = -m[12];
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      camera.up.set(0, 0, 1);
      camera.position.set(x, y, z);
      const level = Math.cos(look);
      camera.lookAt(
        x - Math.cos(azimuth) * level,
        y - Math.sin(azimuth) * level,
        z + Math.sin(look));
      camera.updateMatrixWorld();
    },
  };
}
