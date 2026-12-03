/* People's names, marked where a log line writes them in full.

   "Ivry Coalter" is marked; "Ivry" alone, or "the old fisher", is not. The
   names come from state -- everyone the projection has put in the scene
   (`scene.actors`) -- and never from the prose: the line is only searched
   for names the rules already hold. A name is remembered once seen (in this
   browser), so a line about somebody who has since walked off is still
   marked when the log is drawn again after a reload.

   Every line is always marked; the Display setting only decides whether the
   mark shows (`:root[data-npc-names="on"] .npc-name` in chat.css), so turning
   it on or off restyles the whole log at once with nothing redrawn. */

const STORE_KEY = "aos2.npc-names";
const SETTING_KEY = "aos2.highlight-npc-names";
// Enough for every person a long playthrough meets; the oldest go first.
const KEEP = 2000;

let known = [];
try { known = JSON.parse(localStorage.getItem(STORE_KEY) || "[]"); } catch { known = []; }
if (!Array.isArray(known)) known = [];
const names = new Set(known.filter((name) => typeof name === "string"));
let pattern = null;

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
  pattern = null;
  const list = [...names].slice(-KEEP);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* not saved */ }
}

function namePattern() {
  if (pattern || !names.size) return pattern;
  // Longest first, so "Rurik the Cunning" wins over a "Rurik" also known.
  const escaped = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}])`, "gu");
  return pattern;
}

/* Wrap each full name inside `node` in a `.npc-name` span. Safe to run again
   on a line that has grown (narration that runs on): marked names are skipped. */
export function markNames(node, state) {
  rememberNames(state);
  const regex = namePattern();
  if (!node || !regex) return node;
  const texts = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text.parentElement?.closest(".npc-name, .term")) continue;
    if (text.nodeValue && text.nodeValue.trim()) texts.push(text);
  }
  for (const text of texts) {
    const value = text.nodeValue;
    regex.lastIndex = 0;
    let match = regex.exec(value);
    if (!match) continue;
    const fragment = document.createDocumentFragment();
    let at = 0;
    while (match) {
      if (match.index > at) fragment.appendChild(document.createTextNode(value.slice(at, match.index)));
      const mark = document.createElement("span");
      mark.className = "npc-name";
      mark.textContent = match[0];
      fragment.appendChild(mark);
      at = match.index + match[0].length;
      match = regex.exec(value);
    }
    if (at < value.length) fragment.appendChild(document.createTextNode(value.slice(at)));
    text.parentNode.replaceChild(fragment, text);
  }
  return node;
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
      button.textContent = on ? "Names on" : "Names off";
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
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", attachToggle);
else attachToggle();
