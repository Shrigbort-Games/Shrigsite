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
import { createFloorplanScene, BAR as PLAN_BAR, CELL as PLAN_CELL } from "./floorplan.scene.js";
import { createCityScene } from "./city.scene.js";
import { setDaylight as setPlanDaylight } from "./floor-look.js";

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
  // The uid of the city drawn now (its plan's `city`), kept from the plan
  // it was drawn from: a view of a section whose plan is still on its way
  // must not blank it, or the world map rebuilt every place twice on each
  // street walked onto (user, 2026-12-02: a lag spike at each new section).
  let shownCity = null;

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
        // A city's plan waits for its model, so it is drawn whole or not at
        // all; so does a building's, whose storeys under the player's floor
        // are drawn from it (floorplan.scene.js drawMass).
        .then((plan) => (plan ? modelOf(plan.kind === "city" ? plan.city : poiUid).then(() => plan) : plan))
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
      shownCity = null;
      return null;
    }
    const next = plan.kind === "city" ? city : plans;
    if (next !== active) active.dispose();
    active = next;
    shownCity = plan.kind === "city" ? plan.city : null;
    // The city hears where the player went when another map drew them, so
    // stepping out of a building puts them at its door.
    if (plan.kind !== "city") city.noteRoom(view.current_room?.uid);
    lastCentre = plan.kind === "city" ? city.render(view, models.get(plan.city))
      : plans.render(view, plan, models.get(view.poi_uid));
    return lastCentre;
  }

  return {
    get scene() { return active.scene; },
    render,
    prepare,
    pick: (raycaster) => active.pick(raycaster),
    roomAt: (raycaster) => active.roomAt(raycaster),
    personAt: (raycaster) => active.personAt(raycaster),
    hover: (raycaster) => active.hover(raycaster),
    popRoom: (uid) => active.popRoom(uid),
    stepPop: (timestamp) => active.stepPop(timestamp),
    // Out to the world map: the city forgets where its walker was too.
    dispose: () => {
      active.dispose();
      city.forget();
    },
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
    /* The city scene while a grid city is the place drawn, else null; and
       the city's uid (its plan's `city`). */
    get cityScene() { return active === city ? city : null; },
    get cityUid() { return active === city ? shownCity : null; },
    /* The city scene while the player stands on one of its streets and can
       walk it (city.scene.js walk/doorNear/gateNear/nearby), else null. */
    get cityWalk() { return active === city && city.walker ? city : null; },
    // The stacked view is the floor plans'; a city is already all one level.
    get canStack() { return active === plans; },
    setStacked: (on) => plans.setStacked(on),
    // The hour's light, drawn as the world map draws it: the city's, and a
    // floor plan's open ground (floor-look.js).
    setDaylight: (tint) => { city.setDaylight(tint); setPlanDaylight(tint); },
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
    // A floor plan's cell, in world units of this scene.
    get cellSize() { return PLAN_CELL; },
    // How far above the ground the floor plan's drawn floor stands.
    get groundBelow() { return active === plans ? plans.groundBelow() : 0; },
    // The floor plan's box in cells, or null.
    get planBounds() { return active === plans ? plans.planBounds() : null; },
    /* The box everything drawn fits in, in world units, or null when
       nothing is: what C frames when it shows the whole place. */
    bounds() {
      const box = new THREE.Box3().setFromObject(active.scene);
      return box.isEmpty() ? null : box;
    },
  };
}
