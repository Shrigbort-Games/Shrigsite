/* What the log marks: people's and places' names (the engine is
   chat/highlight.js; these are its rules for the log).

   People: "Ivry Coalter" is marked; "Ivry" alone, or "the old fisher", is
   not. The names are everyone the projection has put in the scene
   (`scene.actors`), remembered once seen (in this browser), so a line about
   somebody who has since walked off is still marked when the log is drawn
   again after a reload.

   Places: every place the player has seen on the map (the viewer hands the
   list over, providePlaces), and the one they stand in. Unseen places
   carry no name, so nothing about them can leak into a mark.

   Every line is always marked; the Display setting only decides whether
   the marks show (`:root[data-npc-names="on"] .hl` in chat.css), so
   turning it on or off restyles the whole log at once with nothing redrawn.

   To mark another sort of thing, add a rule to LOG_RULES (shapes in
   chat/highlight.js) and a colour in its `style`. */

import { findHighlights, markText } from "./highlight.js";

const STORE_KEY = "aos2.npc-names";
const SETTING_KEY = "aos2.highlight-npc-names";
// Enough for every person a long playthrough meets; the oldest go first.
const KEEP = 2000;

let known = [];
try { known = JSON.parse(localStorage.getItem(STORE_KEY) || "[]"); } catch { known = []; }
if (!Array.isArray(known)) known = [];
const names = new Set(known.filter((name) => typeof name === "string"));

/* A species row ("golial", "crab") is a word, not somebody's name: only a
   name starting with a capital is one a person goes by. */
function isName(name) {
  return typeof name === "string" && /^\p{Lu}/u.test(name.trim());
}

/* Take in everyone the scene names now. */
export function rememberNames(state) {
  let added = false;
  for (const actor of state?.scene?.actors || []) {
    const name = String(actor?.name || "").trim();
    if (!isName(name) || names.has(name)) continue;
    names.add(name);
    added = true;
  }
  if (!added) return;
  const list = [...names].slice(-KEEP);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* not saved */ }
}

export const PEOPLE = {
  kind: "person",
  className: "npc-name",
  priority: 2,
  names(state) {
    rememberNames(state);
    const here = new Map((state?.scene?.actors || []).map((actor) => [String(actor?.name || "").trim(), actor]));
    return [...names].map((name) => ({ name, entity: { name, uid: here.get(name)?.uid || null } }));
  },
};

let seenPlaces = [];

/* The viewer's place list (GET /api/pois): only named places count, which
   are the ones the player has seen. Returns true when the names changed,
   and tells the page so lines drawn before the list came are marked again. */
export function providePlaces(pois) {
  const next = (pois || [])
    .filter((poi) => poi && poi.seen !== false && typeof poi.name === "string" && poi.name.trim())
    .map((poi) => ({ name: poi.name.trim(), entity: { name: poi.name.trim(), uid: poi.uid || null } }));
  const before = seenPlaces.map((p) => p.name).join("\u0000");
  seenPlaces = next;
  if (next.map((p) => p.name).join("\u0000") === before) return false;
  if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("aos2:highlights-changed"));
  return true;
}

export const PLACES = {
  kind: "place",
  className: "hl-place",
  style: { color: "var(--warn)" },
  priority: 1,
  names(state) {
    const out = [...seenPlaces];
    const location = state?.location;
    if (location?.poi_name) out.push({ name: location.poi_name, entity: { name: location.poi_name, uid: location.poi_uid || null } });
    return out;
  },
};

export const LOG_RULES = [PEOPLE, PLACES];

/* The marks in one run of text, as rows (see findHighlights). */
export function logHighlights(text, state) {
  return findHighlights(text, state, LOG_RULES);
}

/* A line the narrator wrote says which names it used (`line.mentions`,
   game/chat/prompts.py NAMES_NOTE): those are marked and nothing else, so
   "the mill" in a passage that named no mill is never taken for one. One
   rule per kind, drawn as the log's own rule for that kind draws it. */
const BY_KIND = { person: PEOPLE, place: PLACES };

export function mentionRules(mentions, state) {
  const byKind = new Map();
  for (const mention of mentions || []) {
    const name = String(mention?.name || "").trim();
    if (!name) continue;
    const kind = String(mention.kind || "thing");
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(name);
  }
  return [...byKind].map(([kind, list]) => {
    const like = BY_KIND[kind] || { kind, priority: 0 };
    // The thing in state the name is, where the log's rule knows it.
    const known = new Map((like.names?.(state) || []).map((row) => [row.name, row.entity]));
    return { ...like, names: () => list.map((name) => ({ name, entity: known.get(name) || { name } })) };
  });
}

/* Mark every name inside `node`. Safe to run again on a line that has
   grown (narration that runs on): marked names are skipped. `mentions`
   (the line's own) are kept on the node, gathered across every passage run
   into it; a node with any is marked by them alone. */
export function markNames(node, state, mentions) {
  if (node && mentions?.length) {
    let held = [];
    try { held = JSON.parse(node.dataset.mentions || "[]"); } catch { held = []; }
    node.dataset.mentions = JSON.stringify([...held, ...mentions]);
  }
  let own = [];
  try { own = JSON.parse(node?.dataset.mentions || "[]"); } catch { own = []; }
  return markText(node, state, own.length ? mentionRules(own, state) : LOG_RULES);
}

/* The Display page's button (#npc-names-toggle in templates/game.html). On
   by default; a page without the button still gets the default. */
function attachToggle() {
  let on = true;
  try { on = localStorage.getItem(SETTING_KEY) !== "0"; } catch { /* default: on */ }
  const button = document.getElementById("npc-names-toggle");
  const apply = () => {
    document.documentElement.dataset.npcNames = on ? "on" : "off";
    if (button) {
      button.textContent = on ? "On" : "Off";
      button.setAttribute("aria-pressed", String(on));
    }
  };
  apply();
  button?.addEventListener("click", () => {
    on = !on;
    try { localStorage.setItem(SETTING_KEY, on ? "1" : "0"); } catch { /* not saved */ }
    apply();
  });
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", attachToggle);
  else attachToggle();
}
