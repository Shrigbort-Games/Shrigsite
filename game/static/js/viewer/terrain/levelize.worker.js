/* Runs levelize off the main thread. The window's planes arrive as
   transferred ArrayBuffers and the height grid goes back the same way, so a
   window swap costs no copying and no main-thread work beyond the texture
   uploads.

   The pass takes seconds on a large map (the erosion most of all), and the
   same map is loaded again on every page load. So its result is kept in the
   browser's IndexedDB, keyed by everything it is worked out from: the input
   planes and tables, the window's placement, and the source of the pass
   itself -- change levelize.js, relief.js or erode.js and every kept result
   is stale, with nothing to remember to bump. */
import { levelize } from "./levelize.js";

const SOURCES = ["./levelize.js", "./relief.js", "./erode.js"];
const DB_NAME = "aos2-terrain";
const STORE = "levels";

/* FNV-1a over 32-bit words, then the tail bytes: fast enough for tens of
   megabytes, and any change to the input changes it. */
function hashBytes(bytes, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  const words = Math.floor(bytes.byteLength / 4);
  const view = new Uint32Array(bytes.buffer, bytes.byteOffset, words);
  for (let i = 0; i < words; i++) h = Math.imul(h ^ view[i], 16777619);
  for (let i = words * 4; i < bytes.byteLength; i++) h = Math.imul(h ^ bytes[i], 16777619);
  return (h >>> 0).toString(36);
}

let sourceHash;
function codeVersion() {
  sourceHash ??= Promise.all(SOURCES.map((path) =>
    fetch(new URL(path, import.meta.url)).then((r) => r.text())))
    .then((texts) => hashBytes(new TextEncoder().encode(texts.join("\n"))))
    .catch(() => null);
  return sourceHash;
}

let dbPromise;
function openDb() {
  dbPromise ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function done(request) {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
}

async function cached(key) {
  const db = await openDb();
  if (!db || !key) return undefined;
  return done(db.transaction(STORE).objectStore(STORE).get(key));
}

/* Called before the buffers are transferred away: put() copies them. Only
   the latest result is kept -- a large map's is over a hundred megabytes. */
function keep(db, key, value) {
  if (!db || !key) return;
  try {
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    store.clear();
    store.put(value, key);
  } catch {
    // Out of quota or storage refused: the result is simply not kept.
  }
}

self.onmessage = async (event) => {
  const { token, elevation, biome, waterLut, seaLevelLut, reliefLut, ...rest } = event.data;
  const payload = {
    ...rest,
    elevation: new Uint8Array(elevation),
    biome: new Uint8Array(biome),
    waterLut: new Uint8Array(waterLut),
    seaLevelLut: new Uint8Array(seaLevelLut),
    reliefLut: reliefLut ? new Uint8Array(reliefLut) : null,
  };
  const version = await codeVersion();
  const key = version && [
    version, rest.width, rest.height, rest.isoHeight, rest.originX, rest.originY, rest.step, rest.levelHeight,
    hashBytes(payload.elevation), hashBytes(payload.biome), hashBytes(payload.waterLut),
    hashBytes(payload.seaLevelLut), payload.reliefLut ? hashBytes(payload.reliefLut) : "-",
  ].join(":");

  let result = await cached(key);
  if (!result) {
    const { level, smooth, rough, levels, deep } = levelize(payload);
    result = { level: level.buffer, smooth: smooth.buffer, rough: rough.buffer, levels, deep };
    keep(await openDb(), key, result);
  }
  // biome is handed back too: the caller needs it for the biome texture, and
  // transferring it in meant giving up its own copy.
  self.postMessage(
    { token, level: result.level, smooth: result.smooth, rough: result.rough, biome,
      levels: result.levels, deep: result.deep },
    [result.level, result.smooth, result.rough, biome]);
};
