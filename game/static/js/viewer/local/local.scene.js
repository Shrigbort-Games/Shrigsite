/* The local map: a place's floor plan (floorplan.scene.js), or, in a grid
   city (docs/plans/plan-large-places.md, Phase 3c), the city itself
   (city.scene.js). Every place has a plan -- an outdoor place's is drawn from
   its areas (game/service.py poi_floorplan) -- so there is no other way to
   draw a place.

   A place's plan is fetched once (GET /api/poi/<uid>/floorplan) and kept; a
   city's plan only names the city, whose model (GET /api/poi/<city>/model,
   the same the world map stands up) is fetched with it and kept per city.
   `prepare(uid)` fetches ahead of the first draw; a place whose plan has not
   arrived yet keeps the last drawing on screen, and is drawn the moment its
   plan lands (`onPlanLoaded`) -- crossing between the sections of a city
   swaps one plan for the next with nothing drawn in between. */
import * as THREE from "../../vendor/three/three.module.min.js";
import { createFloorplanScene, BAR as PLAN_BAR } from "./floorplan.scene.js";
import { createCityScene } from "./city.scene.js";

export { EXIT_PICK } from "./floorplan.scene.js";

export function createLocalScene({ onPlanLoaded } = {}) {
  const plans = createFloorplanScene();
  const city = createCityScene();
  // poi uid -> its plan, or null for a place known to have none.
  const cache = new Map();
  const pending = new Map();
  // city uid -> its model (a promise while it is on its way).
  const models = new Map();
  let lastView = null;
  let lastCentre = null;
  // Which of the two draws the place shown: the floor plans or the city.
  let active = plans;

  function modelOf(cityUid) {
    if (!models.has(cityUid)) {
      models.set(cityUid, fetch(`/api/poi/${encodeURIComponent(cityUid)}/model`)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null)
        .then((model) => { models.set(cityUid, model); return model; }));
    }
    return Promise.resolve(models.get(cityUid));
  }

  function prepare(poiUid) {
    if (!poiUid || cache.has(poiUid)) return Promise.resolve(cache.get(poiUid) ?? null);
    if (!pending.has(poiUid)) {
      pending.set(poiUid, fetch(`/api/poi/${encodeURIComponent(poiUid)}/floorplan`)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null)
        // A city's plan waits for its model, so it is drawn whole or not at all.
        .then((plan) => (plan?.kind === "city" ? modelOf(plan.city).then(() => plan) : plan))
        .then((plan) => {
          cache.set(poiUid, plan);
          pending.delete(poiUid);
          return plan;
        }));
    }
    return pending.get(poiUid);
  }

  function render(view) {
    lastView = view;
    if (!cache.has(view.poi_uid)) {
      prepare(view.poi_uid).then(() => {
        if (lastView && lastView.poi_uid === view.poi_uid && onPlanLoaded) onPlanLoaded();
      });
      return lastCentre;
    }
    const plan = cache.get(view.poi_uid);
    if (!plan) {
      active.dispose();
      lastCentre = null;
      return null;
    }
    const next = plan.kind === "city" ? city : plans;
    if (next !== active) active.dispose();
    active = next;
    // The city hears where the player went when another map drew them, so
    // stepping out of a building puts them at its door.
    if (plan.kind !== "city") city.noteRoom(view.current_room?.uid);
    lastCentre = plan.kind === "city" ? city.render(view, models.get(plan.city)) : plans.render(view, plan);
    return lastCentre;
  }

  return {
    get scene() { return active.scene; },
    render,
    prepare,
    pick: (raycaster) => active.pick(raycaster),
    roomAt: (raycaster) => active.roomAt(raycaster),
    hover: (raycaster) => active.hover(raycaster),
    popRoom: (uid) => active.popRoom(uid),
    stepPop: (timestamp) => active.stepPop(timestamp),
    dispose: () => active.dispose(),
    // The view last asked for, drawn or waiting on its plan.
    get view() { return lastView; },
    floorLabel: () => active.floorLabel(),
    // Both hear it, not just the one on screen: a fight that ended while the
    // city was drawn left the floor plans red, and the next building entered
    // was drawn in fight colours with no fight on.
    setFighting: (fighting, roomUid) => {
      plans.setFighting(fighting, roomUid);
      city.setFighting(fighting, roomUid);
    },
    labels: () => active.labels(),
    /* The city scene while the player stands on one of its streets and can
       walk it (city.scene.js walk/doorNear/gateNear/nearby), else null. */
    get cityWalk() { return active === city && city.walker ? city : null; },
    // The stacked view is the floor plans'; a city is already all one level.
    get canStack() { return active === plans; },
    setStacked: (on) => plans.setStacked(on),
    // The hour's light, for the city, drawn as the world map draws it.
    setDaylight: (tint) => city.setDaylight(tint),
    /* The people the place's map draws (game/people_map.py's list): by
       room on a floor plan, by street in a city. Both hear it; the one
       drawing shows it. */
    setPeople(list) {
      plans.setPeople(list);
      city.setPeople(list);
    },
    /* The camera's zoom, for figures that keep a size on screen. */
    setZoom: (pixelsPerWorldUnit) => city.setZoom(pixelsPerWorldUnit),
    get hasNorth() { return true; },
    // The thinnest line drawn, in world units: what has to stay legible
    // when the pixel scale is chosen (pixelScaleFor in core/gfx.js).
    get barWidth() { return PLAN_BAR; },
    /* The box everything drawn fits in, in world units, or null when
       nothing is: what C frames when it shows the whole place. */
    bounds() {
      const box = new THREE.Box3().setFromObject(active.scene);
      return box.isEmpty() ? null : box;
    },
  };
}
