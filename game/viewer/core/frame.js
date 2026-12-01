/* One rAF loop drives everything, so a frame is drawn at most once no matter
   how many things asked for it.

   The ask (requestDraw) lives in its own dependency-free module, with the
   real callback registered by main.js, so input/camera/loader modules can
   request a frame without importing main.js and creating a cycle. */

let framePending = false;
let onFrame = null;

export function setFrameCallback(callback) {
  onFrame = callback;
}

export function requestDraw() {
  if (framePending) return;
  framePending = true;
  requestAnimationFrame((timestamp) => {
    framePending = false;
    onFrame?.(timestamp);
  });
}
