/* Runs the level pass in a worker, with a same-thread fallback.

   The fallback exists because a module worker can fail to construct in some
   embedding contexts, and a viewer that renders slightly jankily is better
   than one that renders nothing. The two paths call the same pure function,
   so they cannot drift apart. */
import { levelize } from "./levelize.js";

let worker;
let forceSync = false;
let nextToken = 1;
const pending = new Map();

/* Headless Chrome's --virtual-time-budget does not advance a dedicated
   worker's clock, so the main thread's virtual time runs ahead and a
   screenshot is taken before any worker reply arrives. Screenshots are the
   primary verification tool here (docs/viewer-rewrite-plan.md section 9), so
   ?sync=1 runs the same pure function on the main thread instead. It is the
   identical code path minus the thread hop, so what a screenshot verifies is
   still what ships. */
export function setForceSync(value) {
  forceSync = !!value;
}

function ensureWorker() {
  if (forceSync) return null;
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL("./levelize.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event) => {
      const { token, level, smooth, rough, biome, levels, deep } = event.data;
      pending.get(token)?.({
        level: new Float32Array(level), smooth: new Uint8Array(smooth), rough: new Float32Array(rough),
        biome: new Uint8Array(biome), levels, deep,
      });
      pending.delete(token);
    };
    worker.onerror = () => { worker = null; }; // fall back from here on
  } catch {
    worker = null;
  }
  return worker;
}

export function levelizeAsync(payload) {
  const active = ensureWorker();
  if (!active) {
    const { level, smooth, rough, levels, deep } = levelize(payload);
    return Promise.resolve({ level, smooth, rough, biome: payload.biome, levels, deep });
  }
  const token = nextToken++;
  return new Promise((resolve) => {
    pending.set(token, resolve);
    active.postMessage(
      {
        token,
        elevation: payload.elevation.buffer,
        biome: payload.biome.buffer,
        width: payload.width,
        height: payload.height,
        waterLut: payload.waterLut.buffer.slice(0),
        seaLevelLut: payload.seaLevelLut.buffer.slice(0),
        reliefLut: payload.reliefLut ? payload.reliefLut.buffer.slice(0) : null,
        isoHeight: payload.isoHeight,
        originX: payload.originX,
        originY: payload.originY,
        step: payload.step,
        levelHeight: payload.levelHeight,
      },
      [payload.elevation.buffer, payload.biome.buffer],
    );
  });
}
