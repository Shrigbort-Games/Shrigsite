/* Highlights: which words in a run of text to mark, how, and why.

   `findHighlights(text, state, rules)` is the whole engine: it returns one
   row per mark -- where it is (`start`, `end`), what it says (`text`), what
   sort of thing it is (`kind`), how to draw it (`className`, `style`) and
   which thing in state it names (`entity`). `markText` applies those rows
   to a DOM node. Nothing here knows about people or places: those are
   rules, written where the surface that uses them is (chat/names.js for
   the log).

   A rule is one of two shapes:

     Named things -- a list out of state, searched for by name:
       { kind: "place", className: "hl-place", style: { color: "var(--warn)" },
         priority: 1,
         names(state) { return [{ name: "The Sunken Mill", entity: {...} }]; },
         accept(hit, text) { return true; } }          // optional veto

     A pattern -- a kind of narration rather than a thing:
       { kind: "speech", className: "hl-speech", pattern: /"[^"\n]+"/g }

   The names come from state and never from the prose: a line is only
   searched for names the rules already hold. Matching a name's letters is
   not enough to mark it -- "the old mill" in a sentence is not The Old
   Mill -- so a named match must also pass these checks:

     1. Case. Every word of the name matches as written; only a leading
        article ("The Sunken Mill" / "the Sunken Mill") is free, and
        optional ("Sunken Mill" alone still names it).
     2. Whole words. No letter, digit, `_` or `-` either side: "Ash" is not
        marked inside "Ashford" or "Ash-grey".
     3. Not after an indefinite word. A one-word name after "a", "an",
        "some", "every"... is the common noun: "a Hollow" is a hollow.
     4. The rule's own `accept`, for anything only that rule knows.
     5. One mark per span. Where two marks overlap, the longer wins
        ("Rurik the Cunning" over "Rurik"), then the higher `priority`.

   Pure down to `markText`, so the matching is tested in node with no
   browser (tests/js/highlight.test.js). */

const WORD = "[\\p{L}\\p{N}_-]";
const ARTICLE = /^(?:the|a|an)\s+/i;
// Words that make the next word a common noun: "a Hollow", "every Ford".
const INDEFINITE = /(?:^|[^\p{L}\p{N}])(?:a|an|another|any|each|every|no|some)\s+$/iu;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* The part of a name that must match as written: the name less a leading
   article, its spaces collapsed. "The  Sunken Mill" -> "Sunken Mill". */
export function coreOf(name) {
  return String(name ?? "").trim().replace(/\s+/g, " ").replace(ARTICLE, "");
}

/* A rule's names as one regex and a lookup from what matched back to the
   entry. Kept per rule and rebuilt only when its list of names changes. */
const compiled = new WeakMap();

function compile(rule, entries) {
  const key = entries.map((entry) => entry.core).join("\u0000");
  const kept = compiled.get(rule);
  if (kept && kept.key === key) return kept;
  const byCore = new Map();
  for (const entry of entries) if (!byCore.has(entry.core)) byCore.set(entry.core, entry);
  // Longest first, so the regex itself prefers "Rurik the Cunning".
  const alternatives = [...byCore.keys()].sort((a, b) => b.length - a.length)
    .map((core) => core.split(" ").map(escape).join("\\s+"));
  const regex = alternatives.length
    ? new RegExp(`(?<!${WORD})(?:(?:[Tt]he|THE)\\s+)?(?:${alternatives.join("|")})(?!${WORD})`, "gu")
    : null;
  const made = { key, byCore, regex };
  compiled.set(rule, made);
  return made;
}

function entriesOf(rule, state) {
  const out = [];
  for (const row of rule.names?.(state) || []) {
    const name = typeof row === "string" ? row : row?.name;
    const core = coreOf(name);
    if (!core) continue;
    out.push({ name: String(name).trim(), core, entity: row?.entity ?? null, single: !core.includes(" ") });
  }
  return out;
}

function hit(rule, start, text, entity) {
  return {
    start,
    end: start + text.length,
    text,
    kind: rule.kind,
    className: rule.className || `hl-${rule.kind}`,
    style: rule.style || null,
    priority: rule.priority || 0,
    entity,
  };
}

function namedHits(rule, text, state) {
  const entries = entriesOf(rule, state);
  if (!entries.length) return [];
  const { byCore, regex } = compile(rule, entries);
  if (!regex) return [];
  const hits = [];
  regex.lastIndex = 0;
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    const core = match[0].replace(/\s+/g, " ").replace(ARTICLE, "");
    const entry = byCore.get(core);
    if (!entry) continue;
    if (entry.single && INDEFINITE.test(text.slice(Math.max(0, match.index - 12), match.index))) continue;
    const found = hit(rule, match.index, match[0], entry.entity);
    found.name = entry.name;
    if (rule.accept && !rule.accept(found, text, state)) continue;
    hits.push(found);
  }
  return hits;
}

function patternHits(rule, text, state) {
  const regex = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
  const hits = [];
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    if (!match[0]) { regex.lastIndex += 1; continue; }
    const found = hit(rule, match.index, match[0], null);
    if (rule.accept && !rule.accept(found, text, state)) continue;
    hits.push(found);
  }
  return hits;
}

/* Every mark in `text`, in reading order, none overlapping. */
export function findHighlights(text, state, rules = []) {
  const value = String(text ?? "");
  if (!value || !rules.length) return [];
  const all = [];
  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    all.push(...(rule.pattern ? patternHits(rule, value, state) : namedHits(rule, value, state)));
  }
  // Longest, then highest priority, claims its span first.
  const ranked = all.sort((a, b) => (b.end - b.start) - (a.end - a.start) || b.priority - a.priority || a.start - b.start);
  const kept = [];
  for (const candidate of ranked) {
    if (kept.some((k) => candidate.start < k.end && k.start < candidate.end)) continue;
    kept.push(candidate);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/* `text` cut at its marks: `{ text }` is plain, `{ text, hit }` is marked. */
export function segments(text, hits) {
  const value = String(text ?? "");
  const pieces = [];
  let at = 0;
  for (const h of hits) {
    if (h.start > at) pieces.push({ text: value.slice(at, h.start) });
    pieces.push({ text: value.slice(h.start, h.end), hit: h });
    at = h.end;
  }
  if (at < value.length) pieces.push({ text: value.slice(at) });
  return pieces;
}

/* Wrap every mark inside `node` in a span: `hl <className>`, with
   data-kind (and data-uid when the thing has one). A rule's `style` is set
   as custom properties (--hl-color, --hl-weight, --hl-decoration), so the
   stylesheet decides whether a mark shows at all (chat.css).

   Safe to run again on a node that has grown or whose rules have learned
   more names: text already inside a mark (or a rules term) is left alone.
   The node is flagged `data-hl` so it can be found and marked again. */
export function markText(node, state, rules) {
  if (!node) return node;
  node.dataset.hl = "";
  const texts = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text.parentElement?.closest(".hl, .term")) continue;
    if (text.nodeValue && text.nodeValue.trim()) texts.push(text);
  }
  for (const text of texts) {
    const hits = findHighlights(text.nodeValue, state, rules);
    if (!hits.length) continue;
    const fragment = document.createDocumentFragment();
    for (const piece of segments(text.nodeValue, hits)) {
      if (!piece.hit) {
        fragment.appendChild(document.createTextNode(piece.text));
        continue;
      }
      const mark = document.createElement("span");
      mark.className = `hl ${piece.hit.className}`;
      mark.textContent = piece.text;
      mark.dataset.kind = piece.hit.kind;
      if (piece.hit.entity?.uid) mark.dataset.uid = piece.hit.entity.uid;
      const style = piece.hit.style || {};
      if (style.color) mark.style.setProperty("--hl-color", style.color);
      if (style.weight) mark.style.setProperty("--hl-weight", style.weight);
      if (style.decoration) mark.style.setProperty("--hl-decoration", style.decoration);
      fragment.appendChild(mark);
    }
    text.parentNode.replaceChild(fragment, text);
  }
  return node;
}
