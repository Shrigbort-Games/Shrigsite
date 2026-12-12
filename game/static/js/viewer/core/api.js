/* The viewer's own server calls -- map metadata and the POI list -- each
   returning parsed JSON or throwing with the server's own message. Keeps
   fetch/response plumbing out of the modules that care about rendering.

   Game state is NOT fetched here: it lives in static/js/store.js, which owns
   one mirror of it for every consumer. Anything that reads or changes the
   playthrough goes through the store instead. */

async function request(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `${url} failed (${response.status})`);
  return payload;
}

export const api = {
  map: () => request("/api/world/map"),
  pois: (version) => request(version ? `/api/pois?version=${encodeURIComponent(version)}` : "/api/pois"),
  explored: () => request("/api/explored"),
};
