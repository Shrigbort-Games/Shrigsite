/* People as small voxel figures, the same on every map: the world map (the
   player, and the people in sight), a grid city's streets and a place's
   floor plan (docs/plans/plan-people-on-maps.md).

   A person's outfit is four names from closed lists (schemas/npc.yaml
   Outfit): what they wear over their tunic (`garb`), the colour of their
   cloth, their hair and their skin. The player picks theirs when the
   character is made; the call that writes a person picks theirs
   (game/outfits.py). Somebody stored before outfits existed gets one worked
   out from their uid -- the same every time.

   A figure is voxels in its own grid -- 8 wide (x), 4 deep (y), 16 tall
   (z), its face on the -y side like the scout it replaces -- as
   {x, y, z, rgb} cells, which `figureFaces` turns into faces with the inner
   ones dropped. Downed (beaten or dead), the same figure lies on its back.

   Every voxel's colour carries a surface (fur, scales, stone, plate...):
   a pattern over the figure's own grid that lightens and darkens it, so no
   body is one flat colour. addFigure then darkens each face corner by how
   many voxels crowd it (ambient occlusion), so the gap between two legs or
   under an arm reads as shadow. */

// The names are schemas/npc.yaml's Outfit enums; the colours are only how a
// map draws them (tests/game/test_outfits.py keeps the two in step).
export const GARB = ["tunic", "cloak", "hood", "apron", "robe", "leathers", "mail", "plate",
  "barbarian", "bard", "cleric", "druid", "fighter", "monk", "paladin", "ranger", "rogue", "sorcerer", "warlock",
  "wizard", "artificer"];
export const CLOTH = {
  undyed_linen: "#9b8f78", oatmeal: "#8a7b62", brown_wool: "#6b5a44", moss: "#5f6650",
  ash_grey: "#7d7468", umber: "#5e5348", sage: "#6f6a5a", slate: "#4f5a52",
  faded_blue: "#56606e", madder_red: "#7e3a30",
};
export const HAIR = {
  black: "#2b2a28", dark_brown: "#3a2e26", brown: "#5a4632", auburn: "#6e3f28",
  fair: "#9a8660", grey: "#7d7a74", white: "#c8c4ba",
};
export const SKIN = {
  pale: "#d8bd9c", fair: "#c9a383", tan: "#a87a56", brown: "#7a5440", deep: "#5a3c2c",
  chalk: "#e6e2da", ash_grey: "#9a958e", stone_grey: "#8a8a84", dusk_violet: "#4e4458", crimson: "#a8463c",
  plum: "#7a4a78", olive_green: "#7a8456", moss_green: "#6c8a44", jade: "#a4ac64", sea_blue: "#5a88a4",
  slate_blue: "#6c7c98", sky: "#a8c8dc", ember: "#d0623a", gold: "#c8a048", bronze: "#9a6a3c", iron: "#7a7e84",
  coral: "#d8704c",
};

// The tones a human is born with; every other SKIN belongs to another people.
export const HUMAN_SKINS = ["pale", "fair", "tan", "brown", "deep"];

/* The skin a person is drawn in: their own, except that somebody with no
   other people in them is drawn in a human tone -- a tone of another
   people's becomes the human one in its place in the list, so the same
   person always gets the same. */
export function skinOf(outfit) {
  const skin = outfit?.skin;
  const human = (!outfit?.ancestry || outfit.ancestry === "human")
    && (!outfit?.mixed_with || outfit.mixed_with === "human");
  if (!human || !(skin in SKIN) || HUMAN_SKINS.includes(skin)) return skin;
  return HUMAN_SKINS[Object.keys(SKIN).indexOf(skin) % HUMAN_SKINS.length];
}

// The peoples a person can be born of (schemas/npc.yaml Ancestry), and two
// of them mixed (Outfit.mixed_with).
export const ANCESTRIES = [
  "human", "elf", "high_elf", "wood_elf", "drow", "sea_elf", "eladrin", "shadar_kai", "half_elf", "dwarf", "duergar",
  "halfling", "gnome", "deep_gnome", "half_orc", "orc", "dragonborn", "tiefling", "aasimar", "genasi_air",
  "genasi_earth", "genasi_fire", "genasi_water", "goliath", "firbolg", "tabaxi", "leonin", "kenku", "aarakocra",
  "owlin", "harengon", "tortle", "lizardfolk", "kobold", "yuan_ti", "triton", "locathah", "grung", "goblin",
  "hobgoblin", "bugbear", "verdan", "githyanki", "githzerai", "changeling", "kalashtar", "shifter", "warforged",
  "autognome", "plasmoid", "thri_kreen", "simic_hybrid", "vedalken", "loxodon", "giff", "hadozee", "minotaur",
  "centaur", "satyr", "fairy",
];

/* What each people adds to the plain person (lineageCells draws it):
   height (tiny, small, short, tall; absent ordinary), broad (a column
   wider), ears, horns, crest, snout, nose, beak, trunk, tusks, beard, mane,
   tail, wings, halo, shell, arms (4: a second pair), ridge (a construct's
   head plate), hairStyle (bald, topknot, flame, water, wisp), lower (horse:
   a centaur's body; goat: a satyr's legs), skinTex (the surface its skin is
   drawn with), eyes (their colour) and glow (whether they shine). `skin`
   and `hair` are what the new-character form switches to when the people is
   picked. A `mix` row is two peoples mixed, as `mixed_with` mixes any two. */
export const ANCESTRY_LOOK = {
  human: {},
  elf: { ears: "pointed" },
  high_elf: { ears: "long", hair: "fair" },
  wood_elf: { ears: "pointed", skin: "tan", hair: "auburn" },
  drow: { ears: "pointed", skin: "dusk_violet", hair: "white", eyes: "#d04a40" },
  sea_elf: { ears: "fins", skin: "sea_blue" },
  eladrin: { ears: "long", eyes: "#9ef0b0", glow: true },
  shadar_kai: { ears: "pointed", skin: "ash_grey", hair: "black" },
  half_elf: { mix: ["human", "elf"] },
  dwarf: { height: "short", broad: true, beard: "full" },
  duergar: { height: "short", broad: true, beard: "full", hairStyle: "bald", skin: "stone_grey", hair: "grey" },
  halfling: { height: "small" },
  gnome: { height: "small", ears: "big", nose: "big" },
  deep_gnome: { height: "small", ears: "big", nose: "big", hairStyle: "bald", skin: "ash_grey" },
  half_orc: { mix: ["human", "orc"] },
  orc: { height: "tall", broad: true, tusks: true, skin: "olive_green", hair: "black" },
  dragonborn: { snout: "reptile", horns: "swept", hairStyle: "bald", skinTex: "scales", skin: "bronze", eyes: "#e8c040" },
  tiefling: { horns: "curled", tail: "thin", skin: "crimson", eyes: "#e8c040" },
  aasimar: { halo: true, eyes: "#ffe080", glow: true },
  genasi_air: { hairStyle: "wisp", skin: "sky" },
  genasi_earth: { horns: "crystal", hairStyle: "bald", skin: "stone_grey", skinTex: "stone" },
  genasi_fire: { hairStyle: "flame", skin: "ember", eyes: "#ffd060", glow: true },
  genasi_water: { hairStyle: "water", skin: "sea_blue" },
  goliath: { height: "tall", broad: true, hairStyle: "bald", skin: "stone_grey", skinTex: "stone" },
  firbolg: { height: "tall", ears: "big", nose: "big", beard: "full", skin: "slate_blue" },
  tabaxi: { ears: "cat", snout: "short", tail: "furry", skinTex: "fur", skin: "tan" },
  leonin: { mane: true, snout: "short", tail: "tuft", skinTex: "fur", skin: "gold", hair: "auburn" },
  kenku: { beak: true, hairStyle: "bald", skinTex: "feathers", skin: "deep" },
  aarakocra: { beak: true, wings: "feather", hairStyle: "bald", skinTex: "feathers", skin: "bronze" },
  owlin: { beak: true, wings: "feather", hairStyle: "bald", skinTex: "feathers", skin: "tan", eyes: "#f0c030" },
  harengon: { ears: "rabbit", tail: "puff", skinTex: "fur", skin: "fair" },
  tortle: { shell: true, broad: true, hairStyle: "bald", skinTex: "hide", skin: "olive_green" },
  lizardfolk: { snout: "reptile", crest: true, tail: "thick", hairStyle: "bald", skinTex: "scales", skin: "moss_green",
    eyes: "#e8c020" },
  kobold: { height: "small", snout: "reptile", horns: "small", tail: "thick", hairStyle: "bald", skinTex: "scales",
    skin: "crimson", eyes: "#e8c020" },
  yuan_ti: { hairStyle: "bald", skinTex: "scales", skin: "jade", eyes: "#f0d020" },
  triton: { ears: "fins", skin: "sea_blue" },
  locathah: { ears: "fins", crest: true, hairStyle: "bald", skinTex: "scales", skin: "sea_blue", eyes: "#101010" },
  grung: { height: "tiny", hairStyle: "bald", skinTex: "warts", skin: "coral", eyes: "#101010" },
  goblin: { height: "small", ears: "big", nose: "big", skin: "moss_green", eyes: "#e8c040" },
  hobgoblin: { ears: "pointed", skin: "crimson", hair: "black" },
  bugbear: { height: "tall", ears: "big", nose: "big", skinTex: "fur", skin: "brown" },
  verdan: { height: "small", ears: "big", hairStyle: "bald", skin: "moss_green" },
  githyanki: { ears: "swept", hairStyle: "topknot", skin: "jade" },
  githzerai: { ears: "swept", hairStyle: "bald", skin: "jade" },
  changeling: { skin: "chalk", hair: "white", eyes: "#d8dce4" },
  kalashtar: { eyes: "#c080ff", glow: true },
  shifter: { ears: "cat", beard: "whiskers" },
  warforged: { hairStyle: "bald", ridge: true, skinTex: "metal", skin: "iron", eyes: "#60d0ff", glow: true },
  autognome: { height: "small", hairStyle: "bald", ridge: true, skinTex: "metal", skin: "iron", eyes: "#ffb040",
    glow: true },
  plasmoid: { hairStyle: "bald", skinTex: "jelly", skin: "plum" },
  thri_kreen: { horns: "antennae", arms: 4, hairStyle: "bald", skinTex: "chitin", skin: "jade", eyes: "#181818" },
  simic_hybrid: { ears: "fins", crest: true, skinTex: "scales" },
  vedalken: { hairStyle: "bald", skin: "slate_blue" },
  loxodon: { height: "tall", broad: true, ears: "elephant", trunk: true, hairStyle: "bald", skinTex: "hide",
    skin: "stone_grey" },
  giff: { height: "tall", broad: true, snout: "hippo", hairStyle: "bald", skinTex: "hide", skin: "slate_blue" },
  hadozee: { tail: "curl", nose: "big", skinTex: "fur", skin: "brown" },
  minotaur: { height: "tall", broad: true, horns: "bull", snout: "muzzle", tail: "tuft", skinTex: "fur", skin: "brown" },
  centaur: { lower: "horse" },
  satyr: { horns: "ram", ears: "pointed", lower: "goat" },
  fairy: { height: "tiny", ears: "pointed", wings: "insect" },
};

// Heights from least to most: a mix stands between its two, rounded away
// from ordinary (a human and a dwarf mixed are short, not ordinary).
const HEIGHTS = ["tiny", "small", "short", "normal", "tall"];

/* One people's look, a `mix` row's worked out from its two. */
function ancestryLook(name, depth = 0) {
  const row = ANCESTRY_LOOK[name];
  if (!row) return {};
  if (row.mix && depth < 3) return mixLooks(ancestryLook(row.mix[0], depth + 1), ancestryLook(row.mix[1], depth + 1));
  return row;
}

/* Two looks mixed: the first's features, the second's where the first has
   none of that kind; broad if either is; the height between the two. */
function mixLooks(first, second) {
  const mixed = { ...second, ...first };
  const a = HEIGHTS.indexOf(first.height || "normal"), b = HEIGHTS.indexOf(second.height || "normal");
  const middle = (a + b) / 2, normal = HEIGHTS.indexOf("normal");
  mixed.height = HEIGHTS[middle < normal ? Math.floor(middle) : Math.ceil(middle)];
  mixed.broad = Boolean(first.broad || second.broad);
  return mixed;
}

/* The look an outfit's ancestry and mixed_with give a person. */
export function lineageLook(outfit) {
  const own = ancestryLook(outfit?.ancestry);
  return outfit?.mixed_with && outfit.mixed_with !== outfit.ancestry
    ? mixLooks(own, ancestryLook(outfit.mixed_with)) : own;
}

// A body that is not a person's (schemas/looks.yaml BodyForm): drawn in its
// `hide` colour, with no garb, cloth, hair or skin. "person" is the figure
// above, dressed as its outfit says.
export const FORM = [
  "person", "ogre", "goblin", "demon", "ghost", "swamp_monster", "skeleton", "lizard_folk", "golem",
  "slime", "hound", "great_beast", "small_beast", "spider", "serpent", "bird", "insect", "android", "heavy_android",
  "drone", "automaton", "orc", "troll", "zombie", "minotaur", "bear", "boar", "deer", "horse", "bat", "scorpion",
  "crab", "toad", "dragon", "treant", "mushroom_folk", "horror", "elemental", "spider_bot",
];
// What a non-person body is coloured (schemas/looks.yaml HideColour).
export const HIDE = {
  ash_grey: "#a29d94", pitch_black: "#3a3542", bone_white: "#e6dfca", ghost_pale: "#d8ecf2",
  bog_green: "#6a8a3e", moss_green: "#7fae4e", sickly_yellow: "#cfc35e", ember_red: "#d8502e",
  blood_red: "#b02a32", rust_brown: "#ad6232", tawny: "#c98f4c", dun: "#b39d70",
  slate_blue: "#5f82ae", deep_violet: "#7a4bb0", frost_blue: "#a2d2f0", chrome: "#cfd6de",
  gunmetal: "#626a74", brass: "#c9a24c", white_plastic: "#f0eee8", gold: "#e8c032",
  bark_brown: "#7a5a3e", charcoal: "#4a4644", corpse_grey: "#9aa392",
};
// A form's own colour when its outfit names none.
export const FORM_HIDE = {
  ogre: "tawny", goblin: "moss_green", demon: "ember_red", ghost: "ghost_pale", swamp_monster: "bog_green",
  skeleton: "bone_white", lizard_folk: "slate_blue", golem: "ash_grey", slime: "frost_blue", hound: "dun",
  great_beast: "rust_brown", small_beast: "tawny", spider: "pitch_black", serpent: "sickly_yellow",
  bird: "deep_violet", insect: "blood_red", android: "white_plastic", heavy_android: "gunmetal", drone: "chrome",
  automaton: "brass", orc: "bog_green", troll: "moss_green", zombie: "corpse_grey", minotaur: "rust_brown",
  bear: "bark_brown", boar: "charcoal", deer: "tawny", horse: "rust_brown", bat: "charcoal", scorpion: "pitch_black",
  crab: "ember_red", toad: "moss_green", dragon: "blood_red", treant: "bark_brown", mushroom_folk: "blood_red",
  horror: "deep_violet", elemental: "ember_red", spider_bot: "gunmetal",
};
// A creature with no form of its own (stored before forms existed): a
// great beast, in one of these by its uid.
const CREATURE_HIDES = ["dun", "rust_brown", "ash_grey", "moss_green"];

const HOSE = ["#4a4036", "#3f3a33", "#544a3e"];
const BOOTS = "#2e2620";
const BELT = "#3a2c20";
const BUCKLE = "#8a7350";
const APRON = "#b8ab90";
const LEATHER = "#5a3f28";
const STEEL = "#7c828a";
// What a hostile person wears, whatever their outfit: the muted red.
const HOSTILE_CLOTH = "#7e3a30";
const HOSTILE_CLOAK = "#5a2a24";
// A hostile body that is not a person's keeps its colour; its eyes glow this.
const HOSTILE_EYES = "#ff2a1a";

/* A stable number from a uid and a salt (FNV-1a). */
function hash(text, salt) {
  let h = 2166136261 ^ salt;
  for (const ch of String(text || "")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/* The same, as 0 to 1. */
function unit01(text, salt) {
  return hash(text, salt) / 4294967295;
}

/* An outfit for somebody stored before outfits existed: from their uid, so
   it never changes between draws. A creature's is a great beast's. */
export function outfitFromUid(uid, creature = false) {
  const pick = (list, salt) => list[hash(uid, salt) % list.length];
  if (creature) return { form: "great_beast", hide: pick(CREATURE_HIDES, 7) };
  return {
    form: "person",
    garb: pick(["tunic", "tunic", "tunic", "cloak", "hood", "apron", "robe"], 6),
    cloth: pick(Object.keys(CLOTH).filter((name) => name !== "madder_red"), 1),
    hair: pick(Object.keys(HAIR), 4),
    skin: pick(HUMAN_SKINS, 3),
  };
}

function rgbOf(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function darker(hex, by) {
  return rgbOf(hex).map((v) => v * by);
}

function lighter(hex, by) {
  return rgbOf(hex).map((v) => v + (1 - v) * by);
}

/* A colour with the surface it is drawn with (TEXTURES), and whether it
   glows (an eye, a visor, a flame): a glowing voxel takes no grain, no
   shading and no shadow. */
function paint(rgb, tex, glow = false) {
  const out = [...rgb];
  out.tex = tex;
  out.glow = glow;
  return out;
}

// A body's hide, bone and horn are drawn duller than their names' swatches:
// part way to grey, then darker, so a creature sits in the terrain's muted
// palette instead of glaring off it. Eyes are left as bright as they are.
const HIDE_GREYING = 0.32;
const HIDE_DIMMING = 0.7;
// A person's cloth, hair and skin, drawn a little under their swatches.
const CLOTH_DIMMING = 0.92;
const SKIN_DIMMING = 1;

/* A swatch dulled as HIDE_GREYING and HIDE_DIMMING say, as "#rrggbb". */
function weathered(hex) {
  const rgb = rgbOf(hex);
  const grey = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
  return `#${rgb.map((v) => Math.round(Math.min(1, (v + (grey - v) * HIDE_GREYING) * HIDE_DIMMING) * 255)
    .toString(16).padStart(2, "0")).join("")}`;
}

/* An rgb colour (0-1) as "#rrggbb". */
function hexOf(rgb) {
  return `#${rgb.map((v) => Math.round(Math.min(1, v) * 255).toString(16).padStart(2, "0")).join("")}`;
}

// A ghost's hide is dimmed this much and not greyed, so it stays pale and tinted.
const GHOST_DIMMING = 0.82;

/* A swatch as rgb, `by` darker. */
function dimmed(hex, by) {
  return rgbOf(hex).map((v) => v * by);
}

// The grain every figure's voxels get on top of their surface: each voxel a
// little lighter or darker (VOXEL_GRAIN either way), patches of two by two by
// two the same again (PATCH_GRAIN), and a standing figure darker toward its
// feet (FOOT_SHADE at the ground, none at the top). All by the figure's own
// grid and uid, so the pattern is the same every draw.
const VOXEL_GRAIN = 0.05;
const PATCH_GRAIN = 0.05;
const FOOT_SHADE = 0.28;

/* Surfaces: how much one voxel at (x, y, z) of a surface is lit, about 1.
   `id` is the figure's uid, so two hounds' fur differs. */
const TEXTURES = {
  // Woven cloth: a fine weave, and a fold every third row.
  cloth: (x, y, z) => ((x + y + z) % 2 ? 1.04 : 0.96) * (z % 3 === 0 ? 0.9 : 1),
  // Tanned leather: scuffed and seamed.
  leather: (x, y, z, id) => (unit01(`${id}|l${x},${y},${z}`, 31) < 0.12 ? 1.18 : 1) * (z % 4 === 0 ? 0.82 : 1),
  // Skin: nearly even.
  skin: (x, y, z, id) => 1 + (unit01(`${id}|s${x},${y},${z}`, 32) - 0.5) * 0.05,
  // Hair: strands, light and dark down each column.
  hair: (x, y, z, id) => ((z + (hash(`${id}|h${x},${y}`, 33) % 2)) % 2 ? 1.1 : 0.86),
  // Fur: streaks down each column, the tip of each tuft lighter.
  fur: (x, y, z, id) => {
    const row = (z + (hash(`${id}|f${x},${y}`, 34) % 3)) % 3;
    return row === 0 ? 0.78 : row === 2 ? 1.12 : 1;
  },
  // Scales: two-tall bands, staggered in two-wide columns, each lit at its top.
  scales: (x, y, z) => ((z + (((x + y) >> 1) % 2)) % 2 ? 1.12 : 0.8),
  // Feathers: overlapping rows, edged dark.
  feathers: (x, y, z) => ((z + (x >> 1) + (y >> 1)) % 2 ? 1.08 : 0.84),
  // Rough hide: mottled, pitted.
  hide: (x, y, z, id) => (1 + (unit01(`${id}|m${x >> 1},${y >> 1},${z >> 1}`, 35) - 0.5) * 0.22)
    * (unit01(`${id}|p${x},${y},${z}`, 36) < 0.08 ? 0.78 : 1),
  // Stone: big blocks of shade, and cracks.
  stone: (x, y, z, id) => (1 + (unit01(`${id}|b${Math.floor(x / 3)},${Math.floor(y / 3)},${Math.floor(z / 3)}`, 37) - 0.5) * 0.26)
    * (unit01(`${id}|c${x},${y},${z}`, 38) < 0.09 ? 0.58 : 1),
  // Bone: yellowed in patches, a few cracks.
  bone: (x, y, z, id) => (1 + (unit01(`${id}|y${x >> 1},${y >> 1},${z >> 1}`, 39) - 0.5) * 0.14)
    * (unit01(`${id}|k${x},${y},${z}`, 40) < 0.06 ? 0.7 : 1),
  // Chitin: segment bands along the body, each one shining at its crown.
  chitin: (x, y, z) => (y % 3 === 0 ? 0.7 : y % 3 === 1 ? 1.14 : 1),
  // Plate and panels: seams every fourth row and column, a rivet at some crossings.
  metal: (x, y, z) => {
    if (z % 4 === 0) return 0.7;
    if ((x + y) % 4 === 0) return z % 4 === 2 ? 1.3 : 0.84;
    return 1.04;
  },
  // Mail: tight rings, bright and dark.
  mail: (x, y, z) => ((x + y + z) % 2 ? 1.1 : 0.84),
  // Brass: bands, and the odd bright polish.
  brass: (x, y, z, id) => (z % 3 === 0 ? 0.76 : 1) * (unit01(`${id}|o${x},${y},${z}`, 41) < 0.1 ? 1.25 : 1),
  // Jelly: a few bright bubbles in it.
  jelly: (x, y, z, id) => (unit01(`${id}|j${x},${y},${z}`, 42) < 0.1 ? 1.32 : 0.94),
  // Mist: thin in places, the colour wavering.
  mist: (x, y, z, id) => 1 + (unit01(`${id}|w${x},${y >> 1},${z}`, 43) - 0.5) * 0.24,
  // Moss and muck: big blotches, dripping darker.
  moss: (x, y, z, id) => (1 + (unit01(`${id}|g${x >> 1},${y >> 1},${z >> 1}`, 44) - 0.5) * 0.34)
    * (unit01(`${id}|d${x},${y}`, 45) < 0.15 && z % 2 ? 0.72 : 1),
  // Bark: ridges up the trunk, and knots.
  bark: (x, y, z, id) => ((x + y) % 2 ? 1.06 : 0.76) * (unit01(`${id}|n${x},${y},${z}`, 46) < 0.05 ? 0.55 : 1),
  // Leaves: clumps light and dark.
  leaves: (x, y, z, id) => 1 + (unit01(`${id}|v${x},${y},${z}`, 47) - 0.5) * 0.42,
  // Warty skin: dark spots on the back.
  warts: (x, y, z, id) => (unit01(`${id}|t${x},${y},${z}`, 48) < 0.16 ? 0.66 : 1.04),
  // A mushroom's cap: smooth, its edge darker.
  cap: (x, y, z, id) => 1 + (unit01(`${id}|a${x},${y},${z}`, 49) - 0.5) * 0.08,
  // Living flame: hotter upward, flickering.
  ember: (x, y, z, id) => (0.8 + Math.min(0.5, z * 0.03)) * (1 + (unit01(`${id}|e${x},${y},${z}`, 50) - 0.5) * 0.4),
  // A plain painted or polished surface.
  plain: () => 1,
};

/* How much one voxel at (x, y, z) of a standing figure `minZ` to `maxZ`
   tall is lit by its grain and surface: about 1. */
function grain(uid, x, y, z, minZ, maxZ, standing, tex) {
  const unit = (text, salt) => unit01(text, salt) * 2 - 1;
  const own = unit(`${uid}|${x},${y},${z}`, 11) * VOXEL_GRAIN;
  const patch = unit(`${uid}|${x >> 1},${y >> 1},${z >> 1}`, 12) * PATCH_GRAIN;
  const foot = standing ? FOOT_SHADE * (1 - (z - minZ) / Math.max(1, maxZ - minZ)) : 0;
  const surface = (TEXTURES[tex] || TEXTURES.plain)(x, y, z, uid);
  return (1 + own + patch) * (1 - foot) * surface;
}

/* A grid of cells and a box-filler over it: box(x0, x1, y0, y1, z0, z1, rgb),
   the corners in either order. */
function grid() {
  const cells = new Map();
  const box = (x0, x1, y0, y1, z0, z1, rgb) => {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += 1) {
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y += 1) {
        for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z += 1) cells.set(`${x},${y},${z}`, rgb);
      }
    }
  };
  return { cells, box };
}

// A skeleton's bone, and the hollows of its eyes.
const BONE = "#ddd5c0";
const SOCKET = "#3a332a";

/* A skeleton standing, in the person's 8 by 4 by 16 grid. */
function skeletonCells(box, bone, socket) {
  box(2, 5, 1, 3, 12, 15, bone);                         // the skull
  box(3, 3, 1, 1, 13, 14, socket); box(4, 4, 1, 1, 13, 14, socket);
  box(3, 4, 2, 3, 11, 11, bone);                         // the jaw
  box(3, 3, 1, 1, 11, 11, socket);                       // a missing tooth
  box(0, 7, 3, 3, 10, 10, bone);                         // shoulders
  box(3, 4, 3, 3, 5, 9, bone);                           // the spine
  box(1, 6, 3, 3, 9, 9, bone); box(1, 6, 3, 3, 7, 7, bone);   // ribs
  box(0, 0, 3, 3, 4, 9, bone); box(7, 7, 3, 3, 4, 9, bone);   // arms
  box(0, 0, 2, 3, 3, 3, bone); box(7, 7, 2, 3, 3, 3, bone);   // hands
  box(1, 6, 3, 3, 4, 5, bone);                           // the hips
  box(2, 2, 3, 3, 0, 3, bone); box(5, 5, 3, 3, 0, 3, bone);   // legs
  box(2, 2, 2, 2, 0, 0, bone); box(5, 5, 2, 2, 0, 0, bone);   // feet
}

// A class's kit is drawn over the plain garb it is made of (one or two of
// them), then its own pieces (KIT_EXTRAS).
const KIT_BASE = {
  barbarian: ["tunic"], bard: ["tunic"], cleric: ["mail"], druid: ["robe"], fighter: ["mail"], monk: ["tunic"],
  paladin: ["plate"], ranger: ["cloak", "leathers"], rogue: ["hood", "leathers"], sorcerer: ["robe"],
  warlock: ["cloak"], wizard: ["robe"], artificer: ["apron"],
};
const WOOD = "#6a4a2c";
const GOLD_TRIM = "#c8a040";
const ARCANE = "#a070ff";
const ELDRITCH = "#70ff80";

/* A head of hair by the people's hairStyle: flame, water and wisp are
   elements, not hair; anything else the outfit's own colour. */
function hairPaint(outfit, look) {
  if (look.hairStyle === "flame") return paint(rgbOf("#ff8a2a"), "ember", true);
  if (look.hairStyle === "water") return paint(rgbOf("#6ab4dc"), "jelly");
  if (look.hairStyle === "wisp") return paint(rgbOf("#e4eef2"), "mist");
  return paint(dimmed(HAIR[outfit?.hair] || HAIR.brown, CLOTH_DIMMING), "hair");
}

/* The person: boots, hose, a tunic or robe, sleeves, a head with eyes and
   hair or a hood, in the outfit's colours; armour over it for leathers,
   mail or plate, and a class's kit over those. `look` is their people's
   (lineageLook): the surface of their skin, and whether they have hair. */
function personCells(box, outfit, hostile, uid, look = {}) {
  const garb = GARB.includes(outfit?.garb) ? outfit.garb : "tunic";
  const layers = new Set(KIT_BASE[garb] || [garb]);
  const clothHex = hostile ? HOSTILE_CLOTH : CLOTH[outfit?.cloth] || CLOTH.oatmeal;
  const cloth = paint(dimmed(clothHex, CLOTH_DIMMING), "cloth");
  const trim = paint(dimmed(clothHex, CLOTH_DIMMING * 0.7), "cloth");
  const cloak = paint(hostile ? dimmed(HOSTILE_CLOAK, CLOTH_DIMMING) : dimmed(clothHex, CLOTH_DIMMING * 0.68), "cloth");
  const hair = hairPaint(outfit, look);
  const skinHex = SKIN[skinOf(outfit)] || SKIN.fair;
  const skinTex = look.skinTex || "skin";
  const hooded = layers.has("hood") || layers.has("cloak");
  // In a hood's shadow the face is darker.
  const skin = paint(dimmed(skinHex, SKIN_DIMMING * (hooded ? 0.74 : 1)), skinTex);
  const hands = paint(dimmed(skinHex, SKIN_DIMMING * 0.92), skinTex);
  const eyes = paint(rgbOf("#2a201a"), "plain");
  const hose = paint(dimmed(HOSE[hash(uid, 2) % HOSE.length], 0.85), "cloth");
  const boots = paint(rgbOf(BOOTS), "leather");
  const belt = paint(rgbOf(BELT), "leather");
  const leather = paint(dimmed(LEATHER, 0.9), "leather");
  const steel = paint(dimmed(STEEL, 0.7), "metal");
  const mail = paint(dimmed(STEEL, 0.7), "mail");
  // Boots with a turned cuff, then hose, two legs with a gap between.
  box(1, 2, 1, 2, 0, 1, boots); box(5, 6, 1, 2, 0, 1, boots);
  box(1, 2, 0, 0, 0, 0, boots); box(5, 6, 0, 0, 0, 0, boots);           // toes
  box(1, 2, 1, 2, 2, 5, hose); box(5, 6, 1, 2, 2, 5, hose);
  box(1, 2, 1, 1, 2, 2, paint(darker(BOOTS, 1.25), "leather"));
  box(5, 6, 1, 1, 2, 2, paint(darker(BOOTS, 1.25), "leather"));
  if (layers.has("robe")) {
    box(1, 6, 1, 2, 1, 11, cloth);           // to the ankles
    box(1, 6, 1, 2, 1, 1, trim);             // its hem
    box(3, 4, 1, 1, 2, 10, trim);            // a seam down the front
    box(1, 6, 1, 2, 7, 7, belt);             // a cord
    box(5, 5, 0, 0, 5, 7, belt);             // its tail
  } else {
    box(1, 6, 1, 2, 4, 11, cloth);           // a tunic over the thighs
    box(1, 6, 1, 2, 4, 4, trim);             // its hem
    box(1, 6, 1, 1, 7, 7, belt);
    box(3, 4, 1, 1, 7, 7, paint(rgbOf(BUCKLE), "metal"));
    box(6, 6, 0, 0, 5, 6, leather);          // a pouch at the hip
    if (layers.has("apron")) {
      box(2, 5, 0, 0, 4, 10, paint(dimmed(APRON, 0.78), "cloth"));
      box(2, 5, 0, 0, 4, 4, paint(dimmed(APRON, 0.6), "cloth"));
    }
  }
  // The neck of the tunic: skin showing at the collar.
  box(3, 4, 1, 1, 11, 11, skin);
  // Sleeves of the same cloth, cuffed darker, hands below them.
  box(0, 0, 1, 2, 7, 11, cloth); box(7, 7, 1, 2, 7, 11, cloth);
  box(0, 0, 1, 2, 7, 7, trim); box(7, 7, 1, 2, 7, 7, trim);
  box(0, 0, 1, 1, 6, 6, hands); box(7, 7, 1, 1, 6, 6, hands);
  // The head: eyes under a brow, a nose; hair, or a hood (and a cloak down the back).
  box(2, 5, 0, 3, 12, 15, skin);
  box(2, 2, 0, 0, 13, 13, eyes); box(5, 5, 0, 0, 13, 13, eyes);
  box(3, 4, 0, 0, 12, 12, paint(dimmed(skinHex, SKIN_DIMMING * 0.82), "skin"));   // the mouth's shade
  if (hooded) {
    box(1, 6, 1, 3, 12, 15, cloak);
    box(1, 6, 0, 0, 16, 16, cloak);
    box(1, 6, 0, 3, 16, 16, cloak);
    box(1, 1, 0, 0, 12, 15, cloak); box(6, 6, 0, 0, 12, 15, cloak);
    box(3, 4, 3, 4, 16, 16, cloak);          // the hood's peak, falling back
    if (layers.has("cloak")) {
      box(0, 7, 1, 3, 11, 11, cloak);        // over the shoulders
      box(1, 6, 3, 3, 2, 11, cloak);         // down the back
      box(0, 7, 3, 3, 2, 10, cloak);
      box(2, 5, 0, 0, 11, 11, cloak);        // its clasp
      box(4, 4, 0, 0, 11, 11, paint(rgbOf(BUCKLE), "metal"));
    }
  } else if (!["bald", "topknot"].includes(look.hairStyle)) {
    box(2, 5, 0, 3, 15, 16, hair);           // the crown, a fringe at the front
    box(2, 5, 3, 3, 11, 15, hair);           // down the back
    box(2, 2, 2, 2, 13, 14, hair); box(5, 5, 2, 2, 13, 14, hair);   // over the ears
  }
  if (layers.has("leathers")) {
    // A leather jerkin over the tunic, bracers, a strap across the chest.
    box(1, 6, 1, 2, 5, 11, leather);
    box(1, 6, 0, 0, 8, 11, leather);
    for (let i = 0; i < 6; i += 1) box(1 + i, 1 + i, 0, 0, 11 - i, 11 - i, belt);
    box(0, 0, 1, 2, 7, 8, belt); box(7, 7, 1, 2, 7, 8, belt);
    box(2, 5, 3, 3, 7, 11, paint(darker(LEATHER, 0.8), "leather"));   // a quiver's back
    box(5, 5, 3, 4, 12, 13, paint(rgbOf("#8a7a5a"), "plain"));        // fletching
  } else if (layers.has("mail")) {
    // A mail shirt to the thighs, a tabard of the cloth over it, a mail coif.
    box(1, 6, 1, 2, 3, 11, mail);
    box(0, 0, 1, 2, 8, 11, mail); box(7, 7, 1, 2, 8, 11, mail);
    box(2, 5, 0, 0, 4, 11, cloth);
    box(2, 5, 0, 0, 4, 4, trim);
    box(1, 6, 0, 0, 7, 7, belt);
    box(2, 5, 1, 3, 16, 16, mail); box(2, 5, 3, 3, 11, 15, mail);
    box(2, 2, 0, 2, 12, 15, mail); box(5, 5, 0, 2, 12, 15, mail);
    box(2, 5, 0, 0, 15, 16, mail);
  } else if (layers.has("plate")) {
    // Plate: a breastplate and backplate, pauldrons, greaves, a helmet with a slit.
    box(1, 6, 0, 2, 8, 11, steel);
    box(1, 6, 3, 3, 8, 11, steel);
    box(-1, 0, 0, 3, 10, 12, steel); box(7, 8, 0, 3, 10, 12, steel);
    box(1, 2, 0, 2, 2, 5, steel); box(5, 6, 0, 2, 2, 5, steel);
    box(0, 0, 1, 2, 6, 7, steel); box(7, 7, 1, 2, 6, 7, steel);       // gauntlets
    box(1, 6, 1, 2, 4, 7, cloth);            // a skirt of the cloth below
    box(1, 6, 0, 0, 7, 7, belt);
    box(1, 6, 0, 3, 12, 16, steel);          // the helmet
    box(2, 5, 0, 0, 13, 13, paint(rgbOf("#121212"), "plain"));       // the visor's slit
    box(3, 4, 1, 3, 17, 17, trim);           // a plume
    box(3, 4, 3, 4, 16, 16, trim);
  }
  KIT_EXTRAS[garb]?.(box, { cloth, trim, cloak, hair, skin, hands, belt, leather, steel, eyes });
}

/* What each class's kit adds over its garb (KIT_BASE), in the person's
   8 by 4 by 16 grid: the body is y 1 to 2, its front y 0, its back y 3; the
   right hand at x 7, z 6, the left at x 0. */
const KIT_EXTRAS = {
  barbarian(box, p) {                        // bare arms and chest, fur kilt and mantle, a greataxe
    const fur = paint(dimmed("#7a6248", 0.85), "fur");
    box(1, 6, 1, 2, 8, 11, p.skin); box(0, 0, 1, 2, 7, 11, p.skin); box(7, 7, 1, 2, 7, 11, p.skin);
    box(1, 6, 1, 2, 4, 7, fur); box(1, 6, 1, 2, 7, 7, p.belt);
    box(0, 7, 1, 3, 11, 11, fur);            // the mantle over the shoulders
    for (let i = 0; i < 4; i += 1) box(2 + i, 2 + i, 0, 0, 8 + i, 8 + i, p.belt);   // a strap
    for (let i = 0; i < 10; i += 1) box(i - 1, i - 1, 3, 3, 3 + i, 3 + i, paint(rgbOf(WOOD), "bark"));   // the haft
    box(7, 9, 3, 3, 11, 14, p.steel);        // the axe's head, over the shoulder
  },
  bard(box, p) {                             // slashed doublet, feathered cap, a lute
    const gold = paint(rgbOf(GOLD_TRIM), "brass");
    box(1, 6, 0, 0, 8, 10, p.trim);
    box(2, 2, 0, 0, 8, 10, gold); box(5, 5, 0, 0, 8, 10, gold);
    box(1, 6, 0, 3, 16, 16, p.trim); box(2, 5, 0, 3, 17, 17, p.trim);   // the cap
    box(6, 6, 3, 3, 17, 19, paint(rgbOf("#e8e4d8"), "feathers")); box(6, 6, 4, 4, 19, 20, paint(rgbOf("#e8e4d8"), "feathers"));
    box(2, 5, 3, 3, 4, 8, paint(rgbOf("#8a5a30"), "plain"));           // the lute's body
    box(3, 4, 3, 3, 6, 6, paint(rgbOf("#2a1a10"), "plain"));
    box(4, 4, 3, 3, 9, 14, paint(rgbOf(WOOD), "plain"));              // its neck
  },
  cleric(box, p) {                           // a holy symbol on the tabard, a mace
    const gold = paint(rgbOf(GOLD_TRIM), "brass", true);
    box(2, 5, 0, 0, 9, 9, gold); box(3, 4, 0, 0, 8, 10, gold);
    box(7, 7, 0, 0, 3, 7, paint(rgbOf(WOOD), "bark"));
    box(7, 7, -1, 0, 8, 9, p.steel); box(6, 8, 0, 0, 8, 9, p.steel);
  },
  druid(box, p) {                            // antlers, a leafy staff
    const antler = paint(rgbOf(weathered("#e8dcc0")), "bone");
    for (const [a, b, c] of [[2, 1, 0], [5, 6, 7]]) {
      box(a, a, 1, 1, 16, 18, antler); box(b, b, 1, 1, 18, 19, antler); box(c, c, 1, 1, 19, 20, antler);
      box(a, a, 1, 1, 19, 20, antler);
    }
    box(7, 7, 0, 0, 0, 15, paint(rgbOf(WOOD), "bark"));
    box(6, 8, -1, 1, 16, 17, LEAF); box(7, 7, 0, 0, 18, 18, LEAF_DARK);
  },
  fighter(box, p) {                          // a shield on the left arm, a sword in the right hand
    box(-1, 1, -1, -1, 4, 10, p.cloth);
    box(-1, 1, -1, -1, 4, 4, p.steel); box(-1, 1, -1, -1, 10, 10, p.steel);
    box(0, 0, -2, -2, 7, 7, p.steel);        // the boss
    box(7, 7, 0, 0, 4, 5, p.leather);        // the grip
    box(6, 8, 0, 0, 6, 6, p.steel);          // the guard
    box(7, 7, 0, 0, 7, 13, paint(rgbOf("#b8c0c8"), "metal"));
  },
  monk(box, p) {                             // a crossed robe, a wide sash, bound hands, a headband
    const sash = paint(rgbOf("#a8402a"), "cloth");
    const wrap = paint(rgbOf("#d8d0bc"), "cloth");
    box(3, 3, 0, 0, 9, 11, p.trim); box(4, 4, 0, 0, 10, 11, p.trim);
    box(1, 6, 0, 2, 7, 8, sash); box(5, 5, 0, 0, 4, 6, sash);
    box(0, 0, 1, 2, 7, 9, p.hands); box(7, 7, 1, 2, 7, 9, p.hands);   // bare forearms
    box(0, 0, 1, 1, 6, 7, wrap); box(7, 7, 1, 1, 6, 7, wrap);
    box(2, 5, 0, 3, 15, 15, sash); box(3, 4, 4, 4, 13, 14, sash);
  },
  paladin(box, p) {                          // a tabard with a golden emblem, a cape
    const gold = paint(rgbOf(GOLD_TRIM), "brass", true);
    box(2, 5, -1, -1, 5, 11, p.cloth);
    box(3, 4, -1, -1, 6, 10, gold); box(2, 5, -1, -1, 9, 9, gold);
    box(0, 7, 4, 4, 2, 11, p.cloak);
  },
  ranger(box, p) {                           // a bow in the left hand
    const wood = paint(rgbOf(WOOD), "bark");
    box(-1, -1, -1, -1, 5, 11, wood);
    box(-1, -1, 0, 0, 3, 4, wood); box(-1, -1, 0, 0, 12, 13, wood);
    box(-1, -1, 1, 1, 3, 13, paint(rgbOf("#d8d0bc"), "plain"));       // the string
  },
  rogue(box, p) {                            // a mask, a dagger at each hip
    box(2, 5, 0, 0, 12, 12, p.cloak);
    for (const x of [1, 6]) {
      box(x, x, -1, -1, 3, 5, p.steel); box(x, x, -1, -1, 6, 6, p.leather);
    }
  },
  sorcerer(box, p) {                         // a trimmed collar, hands and a mote lit with magic
    const lit = paint(rgbOf(ARCANE), "plain", true);
    box(2, 5, 0, 0, 10, 11, paint(rgbOf(GOLD_TRIM), "brass"));
    box(0, 0, 1, 1, 6, 6, lit); box(7, 7, 1, 1, 6, 6, lit);
    box(8, 9, -1, 0, 9, 10, lit);
  },
  warlock(box, p) {                          // eyes lit in the hood, a glowing tome
    const lit = paint(rgbOf(ELDRITCH), "plain", true);
    box(2, 2, 0, 0, 13, 13, lit); box(5, 5, 0, 0, 13, 13, lit);
    box(7, 8, 0, 1, 4, 6, paint(rgbOf("#4a2a4a"), "leather"));
    box(8, 8, 0, 0, 5, 5, lit);
  },
  wizard(box, p) {                           // a tall pointed hat, a staff with a crystal
    box(0, 7, -1, 4, 16, 16, p.trim);        // the brim
    box(1, 6, 0, 3, 17, 17, paint(rgbOf(GOLD_TRIM), "brass"));
    box(2, 5, 0, 3, 18, 18, p.trim); box(3, 4, 1, 3, 19, 20, p.trim);
    box(3, 4, 2, 3, 21, 21, p.trim); box(3, 3, 3, 4, 22, 22, p.trim);
    box(7, 7, 0, 0, 0, 15, paint(rgbOf(WOOD), "bark"));
    box(6, 8, 0, 0, 15, 15, paint(rgbOf(WOOD), "bark"));
    box(7, 7, 0, 0, 16, 17, paint(rgbOf("#80e0ff"), "plain", true));
  },
  artificer(box, p) {                        // goggles, a hammer, a pack of tubes
    const brass = paint(rgbOf("#b8902c"), "brass");
    box(2, 5, 0, 3, 15, 15, p.leather);
    box(2, 2, -1, -1, 15, 15, paint(rgbOf("#90d0e0"), "plain", true));
    box(5, 5, -1, -1, 15, 15, paint(rgbOf("#90d0e0"), "plain", true));
    box(7, 7, 0, 0, 3, 7, paint(rgbOf(WOOD), "bark")); box(7, 7, -1, 1, 8, 9, p.steel);
    box(2, 5, 3, 4, 6, 11, p.leather);
    box(2, 2, 4, 4, 12, 14, brass); box(5, 5, 4, 4, 12, 13, brass);
    box(5, 5, 4, 4, 14, 14, paint(rgbOf("#ffb040"), "plain", true));
  },
};

// How a people's height reshapes the person: rows of the 16 dropped (shorter)
// or drawn twice (taller), counted from the feet; arms, belt and head kept.
const HEIGHT_ROWS = {
  tiny: { drop: [2, 3, 5, 8, 9, 10] }, small: { drop: [2, 3, 5, 8, 9] }, short: { drop: [3, 9] },
  tall: { double: [3, 9] },
};
// A centaur's legs and hips give way to a horse's body this tall.
const HORSE_LIFT = 8;

/* Where row (or column) `n` of the person's own grid lands once `drop`
   and `double` rows are taken out or doubled, `lift` added. */
function axisAt(n, drop, double, lift = 0) {
  let at = n + lift;
  for (const d of drop) if (d < n) at -= 1;
  for (const d of double) if (d < n) at += 1;
  return at;
}

/* The person's cells reshaped by their people's look -- shorter, taller,
   broader, or on a horse -- in place, and a box that draws in the person's
   own grid onto the reshaped one (each range stretched as its rows were),
   so a feature is drawn once for every height. Also where row z of the
   person's grid now is (`zAt`). */
function reshape(cells, rawBox, look) {
  const rows = HEIGHT_ROWS[look.height] || {};
  const horse = look.lower === "horse";
  const drop = [...(horse ? [0, 1, 2, 3] : []), ...(rows.drop || [])];
  const double = rows.double || [];
  const lift = horse ? HORSE_LIFT : 0;
  const xDouble = look.broad ? [3] : [];
  const zAt = (z) => axisAt(z, drop, double, lift);
  const xAt = (x) => axisAt(x, [], xDouble);
  const before = [...cells];
  cells.clear();
  for (const [key, rgb] of before) {
    const [x, y, z] = key.split(",").map(Number);
    if (drop.includes(z)) continue;
    for (let dz = 0; dz <= (double.includes(z) ? 1 : 0); dz += 1) {
      for (let dx = 0; dx <= (xDouble.includes(x) ? 1 : 0); dx += 1) {
        cells.set(`${xAt(x) + dx},${y},${zAt(z) + dz}`, rgb);
      }
    }
  }
  const span = (a, b, at) => {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const from = at(lo);
    return [from, Math.max(from, at(hi + 1) - 1)];
  };
  const box = (x0, x1, y0, y1, z0, z1, rgb) => {
    const [xa, xb] = span(x0, x1, xAt), [za, zb] = span(z0, z1, zAt);
    rawBox(xa, xb, y0, y1, za, zb, rgb);
  };
  return { box, zAt, xAt };
}

/* A people's features on the reshaped person (`box` from reshape, in the
   person's own grid: head x 2-5, y 0-3, z 12-15, eyes at x 2 and 5, z 13,
   the face toward -y, the back y 3), and a centaur's horse under them
   (`rawBox`, on the reshaped grid). */
function lineageCells(box, rawBox, xAt, outfit, look, hostile) {
  const skinHex = SKIN[skinOf(outfit)] || SKIN.fair;
  const tex = look.skinTex || "skin";
  const skin = paint(dimmed(skinHex, SKIN_DIMMING), tex);
  const dark = paint(darker(skinHex, 0.7), tex);
  const light = paint(lighter(skinHex, 0.25), tex);
  const hair = hairPaint(outfit, look);
  const horn = paint(rgbOf(weathered("#3a3036")), "bone");
  const ivory = paint(rgbOf("#e8e0c8"), "bone");
  const beak = paint(rgbOf("#c8a040"), "plain");
  const black = paint(rgbOf("#1a1614"), "plain");
  // Left and its mirror on the right (x to 7 - x).
  const both = (x0, x1, y0, y1, z0, z1, rgb) => { box(x0, x1, y0, y1, z0, z1, rgb); box(7 - x0, 7 - x1, y0, y1, z0, z1, rgb); };

  if (look.lower === "horse") {
    const coat = paint(darker(HAIR[outfit?.hair] || HAIR.brown, 1.1), "hide");
    const tail = paint(darker(HAIR[outfit?.hair] || HAIR.brown, 0.7), "hair");
    const hoof = paint(rgbOf("#2a2420"), "plain");
    const [x0, x1] = [xAt(1), xAt(7) - 1];
    rawBox(x0, x1, 1, 9, 4, 7, coat);        // the barrel
    for (const [a, b] of [[x0, x0 + 1], [x1 - 1, x1]]) {
      for (const y of [1, 8]) { rawBox(a, b, y, y + 1, 1, 3, coat); rawBox(a, b, y, y + 1, 0, 0, hoof); }
    }
    rawBox(xAt(3), xAt(4), 10, 10, 4, 7, tail); rawBox(xAt(3), xAt(4), 11, 11, 2, 5, tail);
  } else if (look.lower === "goat") {
    const fur = paint(darker(HAIR[outfit?.hair] || HAIR.brown, 0.9), "fur");
    both(1, 2, 1, 2, 2, 5, fur);
    both(1, 2, 0, 2, 0, 1, black);           // hooves
  }
  if (look.shell) {
    const shell = paint(rgbOf(weathered("#6a6a3a")), "hide");
    const seam = paint(rgbOf(weathered("#45452a")), "hide");
    box(0, 7, 3, 4, 4, 12, shell); box(0, 7, 4, 4, 8, 8, seam); box(3, 4, 4, 4, 4, 12, seam);
  }
  if (look.wings === "feather") {
    const wing = paint(dimmed(skinHex, 0.85), "feathers");
    box(1, 6, 3, 3, 10, 12, wing);
    both(-1, 0, 3, 3, 7, 13, wing); both(-3, -2, 3, 3, 9, 15, wing); both(-4, -4, 3, 3, 12, 16, wing);
  } else if (look.wings === "insect") {
    const wing = paint(rgbOf("#c8f0ff"), "plain", true);
    both(-3, 0, 3, 3, 10, 15, wing); both(-2, 0, 3, 3, 6, 9, wing);
  }
  if (look.arms === 4) { both(-1, -1, 1, 2, 7, 9, skin); both(-1, -1, 1, 1, 6, 6, dark); }
  if (look.mane) {
    box(1, 6, 1, 4, 11, 16, hair); box(2, 5, 0, 0, 16, 16, hair); box(1, 6, 0, 0, 11, 11, hair);
  }
  if (look.beard === "full") {
    box(2, 5, 0, 0, 12, 12, hair); box(2, 5, -1, -1, 9, 12, hair); box(3, 4, -1, -1, 8, 8, hair);
  } else if (look.beard === "whiskers") {
    both(1, 1, 0, 1, 12, 13, hair);
  }
  const ears = {
    pointed: () => { both(1, 1, 1, 2, 13, 14, skin); both(0, 0, 2, 2, 14, 15, skin); },
    long: () => { ears.pointed(); both(-1, -1, 2, 2, 15, 16, skin); },
    big: () => { both(0, 1, 1, 1, 13, 14, skin); both(-1, -1, 1, 1, 14, 15, skin); },
    cat: () => { both(1, 2, 1, 2, 17, 17, skin); both(2, 2, 1, 1, 18, 18, skin); },
    rabbit: () => { both(2, 2, 1, 2, 17, 21, skin); both(2, 2, 1, 1, 18, 20, light); },
    fins: () => { both(1, 1, 2, 3, 13, 15, dark); both(0, 0, 3, 3, 14, 16, dark); },
    swept: () => { both(1, 1, 2, 3, 13, 14, skin); both(1, 1, 4, 4, 14, 15, skin); },
    elephant: () => { both(0, 1, 1, 3, 11, 15, skin); both(-1, -1, 2, 3, 12, 14, dark); },
  };
  ears[look.ears]?.();
  const horns = {
    curled: () => { both(2, 2, 1, 1, 17, 18, horn); both(1, 1, 2, 2, 18, 19, horn); both(1, 1, 3, 3, 17, 18, horn); },
    ram: () => { both(1, 1, 1, 2, 16, 17, horn); both(0, 0, 1, 3, 14, 16, horn); both(0, 0, 0, 0, 13, 13, horn); },
    bull: () => { both(1, 1, 1, 1, 16, 16, ivory); both(0, 0, 1, 1, 16, 17, ivory); both(-1, -1, 1, 1, 17, 19, ivory); },
    swept: () => { both(2, 2, 2, 3, 16, 17, horn); both(2, 2, 4, 5, 17, 17, horn); },
    small: () => { both(2, 2, 2, 2, 17, 17, horn); },
    antennae: () => { both(2, 2, 0, 0, 17, 19, dark); both(1, 1, -1, -1, 20, 20, dark); },
    crystal: () => {
      const crystal = paint(rgbOf("#e0c8a0"), "plain", true);
      both(2, 2, 1, 1, 17, 18, crystal); box(4, 4, 2, 2, 17, 19, crystal);
    },
  };
  horns[look.horns]?.();
  if (look.crest) { box(3, 4, 1, 4, 16, 17, dark); box(3, 4, 4, 4, 12, 15, dark); }
  if (look.ridge) box(3, 4, 0, 3, 16, 16, dark);
  if (look.hairStyle === "topknot") { box(3, 4, 2, 3, 16, 17, hair); box(3, 4, 3, 4, 18, 18, hair); }
  if (look.hairStyle === "flame") { box(3, 4, 1, 2, 17, 18, hair); both(2, 2, 2, 2, 17, 17, hair); box(4, 4, 2, 2, 19, 19, hair); }
  if (look.halo) {
    const halo = paint(rgbOf("#ffe080"), "plain", true);
    box(2, 5, 0, 0, 18, 18, halo); box(2, 5, 3, 3, 18, 18, halo); both(1, 1, 1, 2, 18, 18, halo);
  }
  const snouts = {
    reptile: () => { box(3, 4, -2, -1, 12, 13, skin); box(2, 5, -1, -1, 12, 12, skin); box(3, 4, -2, -2, 12, 12, dark); },
    short: () => { box(3, 4, -1, -1, 12, 12, light); box(3, 4, -1, -1, 13, 13, black); },
    muzzle: () => { box(2, 5, -1, -1, 12, 12, light); box(3, 4, -1, -1, 13, 13, light); box(3, 4, -2, -2, 12, 12, dark); },
    hippo: () => { box(2, 5, -3, -1, 12, 12, skin); box(3, 4, -3, -1, 13, 13, skin); both(2, 2, -3, -3, 13, 13, dark); },
  };
  snouts[look.snout]?.();
  if (look.nose === "big") box(3, 4, -1, -1, 12, 13, skin);
  if (look.beak) { box(3, 4, -1, -1, 12, 13, beak); box(3, 4, -2, -2, 11, 12, beak); }
  if (look.trunk) { box(3, 4, -1, -1, 10, 13, skin); box(3, 4, -2, -2, 6, 10, skin); }
  if (look.tusks) both(2, 2, -1, -1, 12, 13, ivory);
  const tails = {
    thin: () => {
      box(4, 4, 3, 4, 6, 6, dark); box(4, 4, 5, 5, 4, 5, dark); box(4, 4, 6, 7, 3, 3, dark);
      box(3, 5, 8, 8, 3, 3, dark); box(4, 4, 8, 8, 4, 4, dark);
    },
    thick: () => {
      box(3, 4, 3, 4, 4, 6, skin); box(3, 4, 5, 6, 2, 4, skin); box(3, 4, 7, 8, 1, 2, skin); box(4, 4, 9, 10, 1, 1, skin);
    },
    furry: () => {
      box(3, 4, 3, 3, 5, 6, skin); box(3, 4, 4, 5, 6, 7, skin); box(3, 4, 6, 6, 8, 10, skin); box(3, 4, 5, 5, 11, 11, light);
    },
    tuft: () => { box(4, 4, 3, 3, 6, 7, skin); box(4, 4, 4, 4, 3, 6, skin); box(3, 5, 4, 5, 1, 2, hair); },
    puff: () => { box(3, 4, 3, 3, 5, 6, light); },
    curl: () => { box(4, 4, 3, 4, 5, 5, skin); box(4, 4, 5, 5, 6, 9, skin); box(4, 4, 4, 4, 10, 10, skin); },
  };
  tails[look.tail]?.();
  if (look.eyes && !hostile) {
    const eye = paint(rgbOf(look.eyes), "plain", Boolean(look.glow));
    box(2, 2, 0, 0, 13, 13, eye); box(5, 5, 0, 0, 13, 13, eye);
  }
}

/* The bodies that are not a person's, each a builder of boxes: `c` holds the
   colours -- hide, dark (its shadowed parts), light (its belly or shine),
   eye -- and a few fixed ones. Every body faces -y, as the person does, and
   stands on z = 0 unless it floats. */
const BLACK = paint(rgbOf("#161418"), "plain");
const HORN = paint(rgbOf(weathered("#e8dcc0")), "bone");
const RAG = paint(dimmed("#6b4a30", 0.8), "cloth");
const RAG_DARK = paint(dimmed("#4a3a2c", 0.8), "cloth");
const JOINT = paint(rgbOf("#262a30"), "metal");
const IRON = paint(dimmed(STEEL, 0.7), "metal");
const STRAP = paint(dimmed(LEATHER, 0.85), "leather");
const GOLD = paint(rgbOf("#b8902c"), "brass");
const LEAF = paint(rgbOf(weathered("#4f7a32")), "leaves");
const LEAF_DARK = paint(rgbOf(weathered("#34562a")), "leaves");
const STALK = paint(rgbOf(weathered("#e8dcc4")), "skin");
const SPOT = paint(rgbOf(weathered("#f4efe2")), "plain");
const FLESH = paint(rgbOf(weathered("#b05060")), "moss");
const FORMS = {
  ogre(box, c) {                             // 12 wide, 6 deep, 19 tall: a hulk
    box(2, 4, 2, 4, 0, 6, c.hide); box(7, 9, 2, 4, 0, 6, c.hide);
    box(2, 4, 1, 4, 0, 0, c.dark); box(7, 9, 1, 4, 0, 0, c.dark);
    box(2, 9, 1, 5, 5, 8, RAG);              // a loincloth
    box(2, 9, 1, 5, 8, 8, STRAP);            // its belt
    box(5, 6, 0, 0, 5, 7, RAG_DARK);
    box(1, 10, 1, 5, 9, 15, c.hide);
    box(3, 8, 0, 0, 8, 12, c.light);         // the belly
    box(5, 5, 0, 0, 10, 10, c.dark);         // its navel
    box(0, 0, 1, 4, 6, 15, c.hide); box(11, 11, 1, 4, 6, 15, c.hide);
    box(0, 0, 1, 4, 11, 11, STRAP);          // an armband
    box(0, 0, 0, 3, 4, 5, c.dark); box(11, 11, 0, 3, 4, 5, c.dark);   // fists
    box(11, 11, -1, -1, 1, 6, paint(rgbOf("#4a3626"), "bark"));       // a club
    box(10, 12, -2, 0, 0, 2, paint(rgbOf("#4a3626"), "bark"));
    box(4, 7, 0, 3, 15, 18, c.hide);         // a small head, low
    box(4, 7, 0, 1, 18, 18, c.dark);         // the brow
    box(4, 4, 0, 0, 17, 17, c.eye); box(7, 7, 0, 0, 17, 17, c.eye);
    box(5, 6, -1, -1, 16, 17, c.dark);       // the nose
    box(4, 4, 0, 0, 15, 15, HORN); box(7, 7, 0, 0, 15, 15, HORN);     // tusks
    box(5, 6, 2, 3, 19, 19, BLACK);          // a tuft of hair
  },
  goblin(box, c) {                           // small, big ears
    box(3, 3, 1, 2, 0, 2, c.hide); box(6, 6, 1, 2, 0, 2, c.hide);
    box(3, 3, 0, 0, 0, 0, c.dark); box(6, 6, 0, 0, 0, 0, c.dark);     // long feet
    box(3, 6, 1, 2, 3, 6, RAG);
    box(3, 6, 1, 2, 3, 3, RAG_DARK);
    box(2, 2, 1, 1, 3, 6, c.hide); box(7, 7, 1, 1, 3, 6, c.hide);
    box(7, 7, 0, 0, 2, 5, IRON);             // a knife
    box(3, 6, 0, 2, 7, 10, c.hide);
    box(4, 5, -1, -1, 8, 8, c.dark);         // the nose
    box(3, 6, 0, 0, 7, 7, c.dark);           // a wide mouth
    box(0, 2, 1, 1, 9, 9, c.hide); box(7, 9, 1, 1, 9, 9, c.hide);     // ears
    box(0, 0, 1, 1, 10, 10, c.hide); box(9, 9, 1, 1, 10, 10, c.hide);
    box(3, 3, 0, 0, 9, 9, c.eye); box(6, 6, 0, 0, 9, 9, c.eye);
    box(3, 6, 0, 0, 10, 10, c.dark);         // a heavy brow
  },
  demon(box, c) {                            // horns, wings, a tail, hooves
    box(2, 3, 2, 3, 0, 1, BLACK); box(6, 7, 2, 3, 0, 1, BLACK);
    box(2, 3, 2, 3, 2, 7, c.dark); box(6, 7, 2, 3, 2, 7, c.dark);
    box(1, 8, 1, 3, 8, 14, c.hide);
    box(3, 6, 1, 1, 9, 12, c.light);         // the chest
    box(3, 6, 1, 1, 10, 10, c.dark);         // ribbed
    box(0, 0, 1, 2, 8, 14, c.hide); box(9, 9, 1, 2, 8, 14, c.hide);
    box(0, 0, 1, 1, 7, 7, BLACK); box(9, 9, 1, 1, 7, 7, BLACK);       // claws
    box(3, 6, 0, 3, 15, 18, c.hide);
    box(3, 6, 0, 0, 18, 18, c.dark);         // the brow
    box(3, 3, 0, 0, 17, 17, c.eye); box(6, 6, 0, 0, 17, 17, c.eye);
    box(4, 5, 0, 0, 15, 15, BLACK);          // a grin
    box(3, 3, 1, 2, 19, 19, HORN); box(2, 2, 1, 1, 20, 21, HORN);
    box(6, 6, 1, 2, 19, 19, HORN); box(7, 7, 1, 1, 20, 21, HORN);
    box(-3, 12, 4, 4, 13, 15, c.dark);       // wings, spread behind
    box(-4, -3, 4, 4, 15, 17, c.dark); box(12, 13, 4, 4, 15, 17, c.dark);
    box(-3, -3, 4, 4, 10, 12, c.dark); box(12, 12, 4, 4, 10, 12, c.dark);
    box(-4, 13, 4, 4, 16, 16, c.hide);       // the wings' bones
    box(4, 5, 4, 5, 6, 6, c.hide); box(4, 5, 6, 6, 4, 5, c.hide);     // the tail
    box(4, 5, 7, 7, 2, 3, c.hide); box(4, 5, 8, 8, 2, 2, BLACK);
  },
  ghost(box, c) {                            // a hooded wraith, no legs: a tail of mist
    box(4, 4, 6, 6, 0, 0, c.wisp);           // the tail, curling away behind
    box(3, 4, 5, 5, 1, 1, c.light);
    box(3, 4, 4, 4, 1, 2, c.hide);
    box(2, 5, 3, 4, 3, 4, c.hide);
    box(1, 6, 1, 3, 5, 9, c.hide);           // the robe, widening upward
    box(2, 5, 0, 0, 7, 12, c.hide);
    box(3, 4, 0, 0, 7, 11, c.dark);          // its front, parted
    box(1, 1, 1, 1, 3, 4, c.dark); box(1, 1, 1, 1, 2, 2, c.wisp);    // tatters at the hem
    box(4, 4, 0, 0, 5, 6, c.dark); box(4, 4, 0, 0, 4, 4, c.wisp);
    box(6, 6, 2, 2, 3, 4, c.dark); box(6, 6, 2, 2, 2, 2, c.wisp);
    box(2, 2, 2, 2, 2, 2, c.dark); box(5, 5, 1, 1, 4, 4, c.dark);
    box(0, 7, 1, 3, 10, 13, c.hide);         // the shoulders
    box(0, 0, -2, 1, 11, 12, c.hide); box(7, 7, -2, 1, 11, 12, c.hide);   // arms reaching out
    box(0, 0, -1, 0, 9, 10, c.dark); box(7, 7, -1, 0, 9, 10, c.dark);     // sleeves hanging
    box(0, 0, -2, -2, 11, 12, IRON); box(7, 7, -2, -2, 11, 12, IRON);     // shackles
    box(0, 0, -2, -2, 9, 10, IRON);          // a broken chain
    box(0, 0, -3, -3, 11, 12, c.light); box(7, 7, -3, -3, 11, 12, c.light);   // hands
    box(0, 0, -4, -4, 12, 12, c.light); box(0, 0, -4, -4, 10, 10, c.light);   // claws
    box(7, 7, -4, -4, 12, 12, c.light); box(7, 7, -4, -4, 10, 10, c.light);
    box(1, 6, 0, 3, 14, 17, c.hide);         // the hood
    box(2, 5, 1, 3, 18, 18, c.hide);
    box(3, 4, 3, 4, 19, 19, c.hide); box(3, 4, 5, 5, 17, 18, c.hide);    // its point, drooping
    box(1, 6, -1, -1, 17, 17, c.dark);       // its rim, out over the face
    box(1, 1, -1, -1, 13, 16, c.dark); box(6, 6, -1, -1, 13, 16, c.dark);
    box(2, 5, 0, 0, 13, 16, BLACK);          // no face: dark inside the hood
    box(2, 2, 0, 0, 15, 15, c.eye); box(5, 5, 0, 0, 15, 15, c.eye);
  },
  swamp_monster(box, c) {                    // hunched, weed-hung
    box(1, 3, 1, 3, 0, 5, c.dark); box(6, 8, 1, 3, 0, 5, c.dark);
    box(0, 9, 0, 4, 5, 12, c.hide);
    box(0, 9, 0, 4, 13, 13, c.light);        // moss on the shoulders
    box(2, 7, 0, 3, 13, 15, c.hide);
    box(3, 3, 0, 0, 14, 14, c.eye); box(6, 6, 0, 0, 14, 14, c.eye);
    box(3, 6, 0, 0, 12, 12, BLACK);          // a gaping mouth
    box(-1, -1, 1, 3, 3, 12, c.hide); box(10, 10, 1, 3, 3, 12, c.hide);
    box(1, 1, -1, -1, 6, 9, c.dark); box(4, 4, -1, -1, 4, 8, c.dark);  // weeds
    box(8, 8, -1, -1, 6, 10, c.dark); box(-1, -1, 0, 0, 2, 5, c.dark);
    box(10, 10, 0, 0, 1, 4, c.dark); box(6, 6, -1, -1, 3, 7, c.dark);
    box(2, 3, 4, 4, 2, 9, c.dark);           // weed down the back
  },
  skeleton(box, c) {
    skeletonCells(box, c.hide, c.eye);
    box(0, 0, 1, 1, 2, 7, IRON);             // a rusted sword
    box(-1, 1, 1, 1, 7, 7, IRON);
  },
  lizard_folk(box, c) {                      // a snout ahead, a tail behind
    box(1, 2, 1, 3, 0, 0, c.dark); box(5, 6, 1, 3, 0, 0, c.dark);
    box(1, 2, 2, 3, 1, 5, c.hide); box(5, 6, 2, 3, 1, 5, c.hide);
    box(1, 6, 2, 4, 6, 11, c.hide);
    box(2, 5, 1, 1, 6, 10, c.light);         // the belly
    box(1, 6, 1, 1, 7, 7, STRAP);            // a belt
    box(0, 0, 2, 3, 7, 11, c.hide); box(7, 7, 2, 3, 7, 11, c.hide);
    box(7, 7, 1, 1, 3, 14, paint(rgbOf("#4a3626"), "bark"));          // a spear
    box(7, 7, 1, 1, 15, 16, IRON);
    box(2, 5, 1, 4, 12, 14, c.hide);
    box(2, 5, -3, 0, 12, 13, c.hide);        // the snout
    box(2, 5, -3, 0, 12, 12, c.light); box(3, 3, -3, -3, 13, 13, BLACK); box(4, 4, -3, -3, 13, 13, BLACK);
    box(2, 2, 1, 1, 14, 14, c.eye); box(5, 5, 1, 1, 14, 14, c.eye);
    box(3, 4, 4, 5, 15, 15, c.dark); box(3, 4, 5, 5, 8, 11, c.dark);  // a crest
    box(3, 4, 5, 7, 4, 5, c.hide); box(3, 4, 8, 9, 2, 3, c.hide); box(4, 4, 10, 11, 1, 1, c.hide);
  },
  golem(box, c) {                            // blocks of stone, great arms
    box(1, 4, 1, 4, 0, 5, c.dark); box(7, 10, 1, 4, 0, 5, c.dark);
    box(0, 11, 0, 5, 6, 14, c.hide);
    box(2, 9, 0, 0, 10, 10, c.dark); box(5, 5, 0, 0, 7, 12, c.dark);  // cracks
    box(3, 8, 0, 0, 7, 9, c.light);          // a glowing rune
    box(5, 6, 0, 0, 8, 8, c.eye);
    box(-3, -1, 0, 4, 2, 13, c.hide); box(12, 14, 0, 4, 2, 13, c.hide);
    box(-3, -1, 0, 4, 2, 3, c.dark); box(12, 14, 0, 4, 2, 3, c.dark);
    box(-3, -1, 0, 4, 8, 8, c.dark); box(12, 14, 0, 4, 8, 8, c.dark);
    box(1, 10, 1, 4, 15, 15, LEAF_DARK);     // moss on the shoulders
    box(4, 7, 1, 4, 15, 17, c.hide);
    box(4, 4, 1, 1, 16, 16, c.eye); box(7, 7, 1, 1, 16, 16, c.eye);
  },
  slime(box, c) {                            // a heap of jelly
    box(0, 9, 0, 9, 0, 2, c.hide);
    box(1, 8, 1, 8, 3, 4, c.hide);
    box(2, 7, 2, 7, 5, 5, c.hide);
    box(3, 6, 3, 6, 6, 6, c.hide);
    box(3, 4, 3, 4, 6, 6, c.light);
    box(-1, 0, 3, 5, 0, 0, c.hide); box(9, 10, 5, 7, 0, 0, c.hide);   // spreading
    box(5, 5, 5, 5, 3, 3, BLACK); box(3, 3, 6, 6, 1, 1, paint(rgbOf("#c8c0b0"), "bone"));   // things inside
    box(2, 3, 1, 1, 3, 4, c.eye); box(6, 7, 1, 1, 3, 4, c.eye);
    box(4, 5, 0, 0, 1, 1, c.dark);
  },
  hound(box, c) {                            // four legs, snout first
    box(0, 0, 2, 2, 0, 3, c.dark); box(3, 3, 2, 2, 0, 3, c.dark);
    box(0, 0, 8, 8, 0, 3, c.dark); box(3, 3, 8, 8, 0, 3, c.dark);
    box(0, 3, 2, 9, 4, 6, c.hide);
    box(1, 2, 2, 9, 7, 7, c.dark);           // the darker back
    box(1, 2, 3, 5, 3, 3, c.light);          // the chest
    box(0, 3, -1, 2, 6, 9, c.hide);          // the head, raised
    box(1, 2, -3, -2, 6, 7, c.hide); box(1, 2, -3, -3, 7, 7, BLACK);  // snout, nose
    box(1, 2, -3, -2, 5, 5, c.light);        // the jaw
    box(0, 0, 1, 1, 10, 11, c.dark); box(3, 3, 1, 1, 10, 11, c.dark); // ears
    box(0, 0, -1, -1, 8, 8, c.eye); box(3, 3, -1, -1, 8, 8, c.eye);
    box(1, 2, 10, 10, 6, 7, c.hide); box(1, 2, 11, 11, 8, 9, c.hide); // the tail
  },
  great_beast(box, c) {                      // a hunched bulk on four legs
    box(0, 2, 2, 4, 0, 5, c.dark); box(5, 7, 2, 4, 0, 5, c.dark);
    box(0, 2, 11, 13, 0, 5, c.dark); box(5, 7, 11, 13, 0, 5, c.dark);
    box(0, 2, 1, 1, 0, 0, HORN); box(5, 7, 1, 1, 0, 0, HORN);         // claws
    box(0, 7, 1, 14, 5, 10, c.hide);
    box(1, 6, 2, 8, 11, 12, c.hide);         // the hump
    box(3, 4, 2, 12, 12, 12, c.dark);        // a ridge
    box(1, 6, 1, 13, 5, 5, c.light);         // the belly
    box(1, 6, -3, 1, 4, 9, c.hide);          // the head, low
    box(2, 5, -5, -4, 4, 6, c.light); box(3, 4, -5, -5, 6, 6, BLACK);
    box(2, 2, -5, -5, 2, 3, HORN); box(5, 5, -5, -5, 2, 3, HORN);     // tusks
    box(1, 1, -3, -3, 8, 8, c.eye); box(6, 6, -3, -3, 8, 8, c.eye);
    box(1, 1, -1, -1, 10, 11, c.dark); box(6, 6, -1, -1, 10, 11, c.dark);
  },
  small_beast(box, c) {                      // low and lithe: a cat, a rat, a fox
    box(0, 0, 1, 1, 0, 1, c.dark); box(2, 2, 1, 1, 0, 1, c.dark);
    box(0, 0, 5, 5, 0, 1, c.dark); box(2, 2, 5, 5, 0, 1, c.dark);
    box(0, 2, 1, 5, 2, 3, c.hide);           // the body
    box(1, 1, 2, 3, 2, 2, c.light);          // the belly
    box(0, 2, -1, 0, 3, 5, c.hide);          // the head
    box(1, 1, -2, -2, 3, 3, BLACK);          // the nose
    box(0, 0, 0, 0, 6, 6, c.dark); box(2, 2, 0, 0, 6, 6, c.dark);     // ears
    box(0, 0, -1, -1, 4, 4, c.eye); box(2, 2, -1, -1, 4, 4, c.eye);
    box(1, 1, 6, 6, 3, 4, c.hide); box(1, 1, 7, 7, 5, 6, c.hide);     // the tail, raised
    box(1, 1, 7, 7, 7, 7, c.light);          // its tip
  },
  spider(box, c) {                           // flat, wide, eight legs
    box(4, 9, 6, 12, 2, 6, c.hide);          // the abdomen
    box(5, 8, 7, 11, 7, 7, c.hide);
    box(6, 7, 8, 10, 7, 7, paint(rgbOf("#a82018"), "plain"));       // its mark
    box(5, 8, 1, 5, 2, 4, c.hide);           // the head and thorax
    box(5, 8, 1, 1, 3, 4, c.dark);
    box(5, 5, 1, 1, 4, 4, c.eye); box(8, 8, 1, 1, 4, 4, c.eye);
    box(6, 6, 1, 1, 3, 3, c.eye); box(7, 7, 1, 1, 3, 3, c.eye);
    box(6, 6, 0, 0, 1, 2, c.dark); box(7, 7, 0, 0, 1, 2, c.dark);     // fangs
    for (const [y, foot] of [[2, -1], [3, 2], [4, 6], [5, 9]]) {
      box(2, 4, y, y, 4, 4, c.dark); box(9, 11, y, y, 4, 4, c.dark);
      box(1, 1, y, y, 5, 5, c.dark); box(12, 12, y, y, 5, 5, c.dark);   // knees up
      box(0, 0, foot, foot, 0, 4, c.dark); box(13, 13, foot, foot, 0, 4, c.dark);
      box(0, 0, Math.min(y, foot), Math.max(y, foot), 4, 4, c.dark);
      box(13, 13, Math.min(y, foot), Math.max(y, foot), 4, 4, c.dark);
    }
  },
  serpent(box, c) {                          // coiled, the head reared
    box(0, 7, 2, 9, 0, 1, c.hide); box(2, 5, 4, 7, 0, 1, c.light);
    box(1, 6, 3, 8, 2, 3, c.hide); box(3, 4, 5, 6, 2, 3, c.dark);
    box(0, 7, 2, 2, 1, 1, c.dark); box(1, 6, 8, 8, 3, 3, c.dark);     // bands
    box(3, 4, 1, 2, 4, 9, c.hide); box(3, 4, 1, 1, 4, 8, c.light);
    box(2, 5, 2, 2, 8, 9, c.hide);           // the hood
    box(2, 5, -1, 2, 10, 11, c.hide);        // the head
    box(2, 5, -1, -1, 10, 10, c.dark);
    box(2, 2, -1, -1, 11, 11, c.eye); box(5, 5, -1, -1, 11, 11, c.eye);
    box(3, 4, -2, -2, 10, 10, paint(rgbOf("#b0202e"), "plain"));     // the tongue
  },
  bird(box, c) {                             // wings spread, a beak
    const leg = paint(rgbOf("#a8842a"), "scales");
    box(2, 2, 2, 2, 0, 3, leg); box(5, 5, 2, 2, 0, 3, leg);
    box(1, 3, 1, 2, 0, 0, BLACK); box(4, 6, 1, 2, 0, 0, BLACK);       // talons
    box(1, 6, 1, 5, 4, 9, c.hide);
    box(2, 5, 0, 0, 5, 8, c.light);          // the breast
    box(-5, 0, 2, 3, 8, 9, c.hide); box(7, 12, 2, 3, 8, 9, c.hide);   // wings
    box(-7, -6, 2, 3, 9, 10, c.dark); box(13, 14, 2, 3, 9, 10, c.dark);
    box(-4, -1, 2, 3, 7, 7, c.dark); box(8, 11, 2, 3, 7, 7, c.dark);
    box(2, 5, 0, 3, 10, 12, c.hide);
    box(3, 4, -2, -1, 10, 11, paint(rgbOf("#b8902a"), "plain"));     // the beak
    box(3, 4, -2, -2, 10, 10, BLACK);
    box(2, 2, 0, 0, 11, 11, c.eye); box(5, 5, 0, 0, 11, 11, c.eye);
    box(2, 5, 6, 7, 5, 6, c.dark); box(3, 4, 8, 8, 4, 5, c.dark);     // tail feathers
  },
  insect(box, c) {                           // a great beetle: six legs, mandibles
    box(1, 6, 3, 11, 2, 5, c.hide);
    box(1, 6, 3, 11, 6, 6, c.light);         // the shell's shine
    box(3, 4, 3, 11, 6, 6, c.dark);          // its seam
    box(2, 5, 0, 2, 2, 4, c.dark);           // the head
    box(2, 2, 0, 0, 4, 4, c.eye); box(5, 5, 0, 0, 4, 4, c.eye);
    box(1, 1, -2, -1, 2, 2, BLACK); box(6, 6, -2, -1, 2, 2, BLACK);   // mandibles
    box(2, 2, -2, -1, 5, 6, BLACK); box(5, 5, -2, -1, 5, 6, BLACK);   // feelers
    for (const y of [4, 7, 10]) {
      box(0, 0, y, y, 2, 3, BLACK); box(7, 7, y, y, 2, 3, BLACK);
      box(-1, -1, y, y, 0, 2, BLACK); box(8, 8, y, y, 0, 2, BLACK);
    }
  },
  android(box, c) {                          // sleek, a visor
    box(1, 2, 1, 2, 0, 6, c.hide); box(5, 6, 1, 2, 0, 6, c.hide);
    box(1, 2, 1, 2, 3, 3, JOINT); box(5, 6, 1, 2, 3, 3, JOINT);       // knees
    box(1, 6, 1, 2, 7, 7, JOINT);            // the waist
    box(1, 6, 1, 2, 8, 12, c.hide);
    box(3, 4, 0, 0, 10, 10, c.eye);          // a core light
    box(0, 0, 1, 2, 8, 12, c.hide); box(7, 7, 1, 2, 8, 12, c.hide);
    box(0, 0, 1, 2, 10, 10, JOINT); box(7, 7, 1, 2, 10, 10, JOINT);   // elbows
    box(0, 0, 1, 1, 7, 7, JOINT); box(7, 7, 1, 1, 7, 7, JOINT);       // hands
    box(3, 4, 1, 2, 13, 13, JOINT);          // the neck
    box(2, 5, 0, 3, 14, 17, c.hide);
    box(2, 5, 0, 0, 15, 15, c.eye);          // the visor
  },
  heavy_android(box, c) {                    // boxy and broad
    box(1, 4, 1, 4, 0, 0, JOINT); box(7, 10, 1, 4, 0, 0, JOINT);
    box(1, 4, 1, 4, 1, 6, c.hide); box(7, 10, 1, 4, 1, 6, c.hide);
    box(0, 11, 0, 5, 7, 14, c.hide);
    box(3, 8, 0, 0, 9, 9, JOINT); box(3, 8, 0, 0, 11, 11, JOINT);     // vents
    box(-3, 0, 0, 5, 13, 15, c.light); box(11, 14, 0, 5, 13, 15, c.light);   // shoulders
    box(-2, -1, 1, 4, 5, 12, JOINT); box(12, 13, 1, 4, 5, 12, JOINT);
    box(-3, 0, 0, 4, 3, 5, c.hide); box(11, 14, 0, 4, 3, 5, c.hide);  // fists
    box(4, 7, 1, 4, 15, 17, c.dark);
    box(4, 7, 1, 1, 16, 16, c.eye);          // a slit
    box(1, 2, 5, 5, 15, 18, JOINT); box(9, 10, 5, 5, 15, 18, JOINT);  // exhausts
  },
  drone(box, c) {                            // a hovering orb, rotors out
    box(3, 4, 3, 4, 5, 6, c.eye);            // a thruster's glow
    box(1, 6, 1, 6, 7, 11, c.hide);
    box(0, 7, 2, 5, 8, 10, c.hide); box(2, 5, 0, 7, 8, 10, c.hide);
    box(2, 5, 0, 0, 8, 10, JOINT); box(3, 4, 0, 0, 9, 9, c.eye);      // the lens
    box(-3, 0, 3, 4, 11, 11, JOINT); box(7, 10, 3, 4, 11, 11, JOINT); // arms
    box(-5, -2, 2, 5, 12, 12, c.dark); box(9, 12, 2, 5, 12, 12, c.dark);   // rotors
    box(3, 3, 4, 4, 12, 14, JOINT);          // an aerial
  },
  automaton(box, c) {                        // a brass barrel, wound with a key
    box(1, 3, 0, 2, 0, 0, c.dark); box(4, 6, 0, 2, 0, 0, c.dark);
    box(2, 2, 1, 2, 1, 6, JOINT); box(5, 5, 1, 2, 1, 6, JOINT);
    box(1, 6, 0, 4, 7, 13, c.hide);
    box(1, 6, 0, 4, 8, 8, c.dark); box(1, 6, 0, 4, 12, 12, c.dark);   // bands
    box(3, 4, -1, -1, 9, 11, c.light); box(2, 5, -1, -1, 10, 10, c.light);   // a gear
    box(0, 0, 1, 2, 9, 12, JOINT); box(7, 7, 1, 2, 9, 12, JOINT);
    box(0, 0, 1, 2, 7, 8, c.dark); box(7, 7, 1, 2, 7, 8, c.dark);
    box(1, 6, 1, 4, 14, 16, c.hide);
    box(2, 5, 1, 3, 17, 17, c.dark);         // the dome
    box(2, 2, 1, 1, 15, 15, c.eye); box(5, 5, 1, 1, 15, 15, c.eye);
    box(3, 4, 5, 5, 11, 11, JOINT); box(3, 4, 6, 6, 10, 12, c.light); // the key
  },
  orc(box, c) {                              // broad and stooped, tusked, in a harness
    box(2, 3, 1, 3, 0, 1, STRAP); box(6, 7, 1, 3, 0, 1, STRAP);      // boots
    box(2, 3, 1, 3, 2, 6, RAG_DARK); box(6, 7, 1, 3, 2, 6, RAG_DARK);
    box(1, 8, 1, 4, 6, 7, STRAP);            // a belt
    box(4, 5, 0, 0, 3, 6, RAG);              // its flap
    box(1, 8, 1, 4, 8, 13, c.hide);
    box(2, 7, 0, 0, 9, 12, c.light);         // the chest
    for (let i = 0; i < 6; i += 1) box(2 + i, 2 + i, 0, 0, 13 - i, 13 - i, STRAP);   // the harness
    box(0, 9, 1, 4, 13, 13, c.hide);         // shoulders
    box(-1, 1, 1, 4, 13, 14, IRON);          // a pauldron
    box(-1, 0, 1, 3, 7, 12, c.hide); box(9, 10, 1, 3, 7, 12, c.hide);
    box(-1, 0, 1, 3, 9, 9, STRAP);
    box(-1, 0, 0, 3, 5, 6, c.dark); box(9, 10, 0, 3, 5, 6, c.dark); // fists
    box(10, 10, -1, -1, 2, 9, paint(rgbOf("#4a3626"), "bark"));       // an axe
    box(10, 10, -3, -2, 7, 10, IRON);
    box(3, 6, 0, 3, 14, 17, c.hide);         // the head, thrust forward
    box(3, 6, 0, 0, 17, 17, c.dark);         // the brow
    box(3, 3, 0, 0, 16, 16, c.eye); box(6, 6, 0, 0, 16, 16, c.eye);
    box(3, 6, -1, -1, 14, 14, c.dark);       // the underbite
    box(3, 3, -1, -1, 15, 15, HORN); box(6, 6, -1, -1, 15, 15, HORN);   // tusks
    box(2, 2, 1, 1, 16, 16, c.hide); box(7, 7, 1, 1, 16, 16, c.hide);   // ears
    box(4, 5, 1, 3, 18, 18, paint(rgbOf("#2b2420"), "hair"));   // a topknot
    box(4, 4, 2, 2, 19, 19, paint(rgbOf("#2b2420"), "hair"));
  },
  troll(box, c) {                            // gangly, long arms to the ground, a great nose
    box(1, 3, 1, 3, 0, 0, c.dark); box(7, 9, 1, 3, 0, 0, c.dark);
    box(2, 3, 2, 3, 1, 7, c.hide); box(7, 8, 2, 3, 1, 7, c.hide);
    box(2, 8, 1, 4, 7, 9, RAG);              // a loincloth
    box(1, 9, 1, 4, 10, 16, c.hide);
    box(3, 7, 0, 0, 10, 13, c.light);        // the belly
    box(2, 8, 2, 5, 17, 18, c.hide);         // the hunch
    box(3, 7, 4, 5, 15, 18, c.dark);         // the spine
    box(-1, 0, 2, 3, 4, 16, c.hide); box(10, 11, 2, 3, 4, 16, c.hide);
    box(-2, 0, 1, 3, 1, 3, c.dark); box(10, 12, 1, 3, 1, 3, c.dark);   // knuckles
    box(3, 7, -2, 1, 16, 19, c.hide);        // the head, low and forward
    box(3, 7, -2, -2, 19, 19, c.dark);       // the brow
    box(4, 4, -2, -2, 18, 18, c.eye); box(6, 6, -2, -2, 18, 18, c.eye);
    box(5, 5, -4, -3, 16, 18, c.dark);       // the nose
    box(4, 6, -2, -2, 16, 16, BLACK);        // the mouth
    box(2, 2, 0, 0, 18, 19, c.hide); box(8, 8, 0, 0, 18, 19, c.hide);  // ears
    box(4, 6, 0, 1, 20, 21, LEAF_DARK);      // moss for hair
  },
  zombie(box, c) {                           // shambling, arms out, in rags
    box(1, 2, 1, 2, 0, 1, c.dark); box(5, 6, 1, 2, 0, 1, c.dark);    // bare feet
    box(1, 2, 1, 2, 2, 5, RAG_DARK); box(5, 6, 1, 2, 2, 3, RAG_DARK);
    box(5, 6, 1, 2, 4, 5, c.hide);           // a torn leg
    box(1, 6, 1, 2, 6, 11, RAG);
    box(2, 3, 1, 1, 7, 8, c.hide); box(5, 5, 1, 1, 9, 10, c.hide);   // holes, flesh through
    box(4, 4, 1, 1, 7, 7, FLESH);
    box(1, 6, 1, 2, 6, 6, RAG_DARK);
    box(0, 0, -2, 2, 10, 11, c.hide); box(0, 0, 1, 2, 10, 11, RAG);  // arms reaching
    box(0, 0, -3, -3, 10, 10, c.dark);
    box(7, 7, -3, 2, 10, 10, c.hide); box(7, 7, 1, 2, 10, 11, RAG);
    box(7, 7, -4, -4, 9, 10, c.dark);
    box(2, 5, 0, 3, 12, 15, c.hide);         // the head, lolling
    box(2, 2, 0, 0, 13, 13, c.eye); box(4, 4, 0, 0, 14, 14, c.eye);
    box(5, 5, 0, 0, 13, 13, c.dark);         // an empty socket
    box(3, 4, 0, 0, 12, 12, BLACK);          // the jaw hanging
    box(2, 4, 1, 3, 16, 16, RAG_DARK); box(5, 5, 2, 3, 15, 16, RAG_DARK);   // lank hair
  },
  minotaur(box, c) {                         // a bull's head on a giant's body
    box(2, 4, 1, 3, 0, 1, BLACK); box(7, 9, 1, 3, 0, 1, BLACK);      // hooves
    box(2, 4, 1, 4, 2, 7, c.dark); box(7, 9, 1, 4, 2, 7, c.dark);
    box(2, 9, 1, 4, 7, 9, RAG);              // a loincloth
    box(2, 9, 0, 4, 9, 9, STRAP);
    box(5, 6, 0, 0, 8, 9, GOLD);             // its buckle
    box(1, 10, 1, 4, 10, 16, c.hide);
    box(3, 8, 0, 0, 11, 15, c.light);        // the chest
    box(-1, 0, 1, 4, 7, 16, c.hide); box(11, 12, 1, 4, 7, 16, c.hide);
    box(-1, 0, 0, 3, 5, 6, c.dark); box(11, 12, 0, 3, 5, 6, c.dark);
    box(12, 12, -1, -1, 1, 10, paint(rgbOf("#4a3626"), "bark"));      // a great axe
    box(12, 12, -4, -2, 8, 12, IRON);
    box(12, 12, 0, 1, 8, 12, IRON);
    box(2, 9, 1, 5, 16, 17, c.hide);         // the neck's hump
    box(3, 8, -1, 3, 16, 19, c.hide);        // the head
    box(4, 7, -3, -2, 16, 17, c.light);      // the muzzle
    box(4, 4, -3, -3, 17, 17, BLACK); box(7, 7, -3, -3, 17, 17, BLACK);   // nostrils
    box(5, 6, -4, -4, 15, 15, GOLD);         // a nose ring
    box(3, 3, -1, -1, 18, 18, c.eye); box(8, 8, -1, -1, 18, 18, c.eye);
    box(1, 2, 0, 1, 19, 19, HORN); box(0, 0, 0, 1, 20, 21, HORN);     // horns
    box(9, 10, 0, 1, 19, 19, HORN); box(11, 11, 0, 1, 20, 21, HORN);
    box(2, 2, 1, 1, 18, 18, c.dark); box(9, 9, 1, 1, 18, 18, c.dark); // ears
  },
  bear(box, c) {                             // a heavy bulk, a round head
    box(0, 2, 1, 3, 0, 5, c.dark); box(6, 8, 1, 3, 0, 5, c.dark);
    box(0, 2, 10, 12, 0, 5, c.dark); box(6, 8, 10, 12, 0, 5, c.dark);
    box(0, 2, 0, 0, 0, 0, HORN); box(6, 8, 0, 0, 0, 0, HORN);         // claws
    box(0, 8, 1, 13, 4, 10, c.hide);
    box(1, 7, 2, 7, 11, 11, c.hide);         // the shoulder hump
    box(1, 7, 1, 13, 4, 4, c.light);         // the belly
    box(4, 4, 14, 14, 8, 8, c.hide);         // a stub of a tail
    box(2, 6, -3, 1, 6, 10, c.hide);         // the head
    box(3, 5, -5, -4, 6, 8, c.light);        // the muzzle
    box(4, 4, -5, -5, 8, 8, BLACK);          // the nose
    box(3, 5, -5, -5, 6, 6, c.dark);
    box(2, 2, 0, 0, 11, 11, c.dark); box(6, 6, 0, 0, 11, 11, c.dark); // ears
    box(2, 2, -3, -3, 9, 9, c.eye); box(6, 6, -3, -3, 9, 9, c.eye);
  },
  boar(box, c) {                             // low, bristled, tusked
    for (const [x, y] of [[0, 2], [5, 2], [0, 9], [5, 9]]) {
      box(x, x + 1, y, y + 1, 1, 3, c.dark);
      box(x, x + 1, y, y + 1, 0, 0, BLACK);  // hooves
    }
    box(0, 6, 1, 11, 3, 8, c.hide);
    box(1, 5, 1, 4, 9, 9, c.hide);           // the shoulders, higher
    box(3, 3, 1, 10, 9, 10, c.dark);         // the bristle ridge
    box(1, 5, 1, 11, 3, 3, c.light);
    box(1, 5, -3, 0, 3, 7, c.hide);          // the head, a wedge
    box(2, 4, -5, -4, 3, 5, c.light);        // the snout
    box(2, 2, -5, -5, 4, 4, BLACK); box(4, 4, -5, -5, 4, 4, BLACK);
    box(1, 1, -4, -4, 5, 6, HORN); box(5, 5, -4, -4, 5, 6, HORN);     // tusks
    box(1, 1, -2, -2, 6, 6, c.eye); box(5, 5, -2, -2, 6, 6, c.eye);
    box(1, 1, 0, 0, 8, 9, c.dark); box(5, 5, 0, 0, 8, 9, c.dark);     // ears
    box(3, 3, 12, 12, 6, 7, c.dark);         // the tail
  },
  deer(box, c) {                             // slender legs, antlers
    for (const [x, y] of [[1, 2], [3, 2], [1, 9], [3, 9]]) {
      box(x, x, y, y, 1, 6, c.dark);
      box(x, x, y, y, 0, 0, BLACK);
    }
    box(0, 4, 1, 10, 7, 10, c.hide);
    box(1, 3, 2, 9, 7, 7, c.light);          // the belly
    box(1, 3, 11, 11, 8, 10, c.light);       // the white rump
    box(2, 2, 11, 11, 10, 11, c.hide);       // the tail
    box(1, 3, 0, 2, 10, 13, c.hide);         // the neck
    box(1, 3, -3, 0, 13, 15, c.hide);        // the head
    box(2, 2, -4, -4, 13, 14, c.dark); box(2, 2, -4, -4, 14, 14, BLACK);   // the muzzle
    box(1, 1, -2, -2, 15, 15, c.eye); box(3, 3, -2, -2, 15, 15, c.eye);
    box(0, 0, -1, -1, 15, 16, c.hide); box(4, 4, -1, -1, 15, 16, c.hide);  // ears
    box(1, 1, -1, -1, 16, 18, HORN); box(3, 3, -1, -1, 16, 18, HORN);       // antlers
    box(0, 0, -1, -1, 18, 19, HORN); box(-1, -1, -1, -1, 19, 20, HORN); box(0, 0, -2, -2, 19, 19, HORN);
    box(4, 4, -1, -1, 18, 19, HORN); box(5, 5, -1, -1, 19, 20, HORN); box(4, 4, -2, -2, 19, 19, HORN);
  },
  horse(box, c) {                            // long-legged, a mane and tail
    for (const [x, y] of [[1, 2], [4, 2], [1, 12], [4, 12]]) {
      box(x, x + 1, y, y + 1, 1, 7, c.hide);
      box(x, x + 1, y, y + 1, 1, 2, c.light);   // white socks
      box(x, x + 1, y, y + 1, 0, 0, BLACK);
    }
    box(0, 6, 1, 14, 8, 12, c.hide);
    box(1, 5, 1, 14, 8, 8, c.light);
    box(0, 6, 5, 9, 13, 13, RAG);            // a saddle blanket
    box(1, 5, 6, 8, 13, 13, STRAP);          // the saddle
    box(2, 4, -1, 2, 12, 15, c.hide);        // the neck
    box(2, 4, -2, 0, 15, 17, c.hide);
    box(2, 4, -5, -2, 16, 18, c.hide);       // the head
    box(2, 4, -6, -5, 15, 17, c.dark);       // the muzzle
    box(2, 2, -3, -3, 17, 17, c.eye); box(4, 4, -3, -3, 17, 17, c.eye);
    box(2, 2, -1, -1, 18, 19, c.hide); box(4, 4, -1, -1, 18, 19, c.hide);  // ears
    box(3, 3, -1, 2, 15, 18, BLACK); box(3, 3, 1, 2, 13, 14, BLACK);       // the mane
    box(3, 3, 15, 15, 9, 12, BLACK); box(3, 3, 16, 16, 4, 10, BLACK);      // the tail
  },
  bat(box, c) {                              // a great bat, wings spread
    box(2, 4, 1, 3, 6, 10, c.hide);          // the body
    box(2, 4, 0, 0, 7, 9, c.light);
    box(2, 4, 0, 2, 11, 12, c.hide);         // the head
    box(3, 3, -1, -1, 11, 11, c.dark);       // the snout
    box(2, 2, 0, 0, 12, 12, c.eye); box(4, 4, 0, 0, 12, 12, c.eye);
    box(2, 2, 0, 0, 10, 10, HORN); box(4, 4, 0, 0, 10, 10, HORN);     // fangs
    box(2, 2, 1, 1, 13, 14, c.hide); box(4, 4, 1, 1, 13, 14, c.hide); // ears
    box(2, 2, 2, 2, 4, 5, BLACK); box(4, 4, 2, 2, 4, 5, BLACK);       // feet
    const skin = paint(c.dark, "hide");
    for (const side of [-1, 1]) {
      const at = (x) => (side < 0 ? x : 6 - x);
      box(at(1), at(-1), 2, 2, 6, 11, skin);         // the wing, in scallops
      box(at(-2), at(-4), 2, 2, 7, 12, skin);
      box(at(-5), at(-7), 2, 2, 8, 13, skin);
      box(at(1), at(-7), 2, 2, 13, 13, c.hide);      // its bones
      box(at(-1), at(-1), 2, 2, 6, 12, c.hide);
      box(at(-4), at(-4), 2, 2, 7, 12, c.hide);
    }
  },
  scorpion(box, c) {                         // pincers ahead, the sting curled over
    box(2, 6, 3, 9, 1, 3, c.hide);           // the body
    box(2, 6, 1, 2, 1, 3, c.dark);           // the head
    box(3, 3, 1, 1, 4, 4, c.eye); box(5, 5, 1, 1, 4, 4, c.eye);
    box(1, 1, -1, 2, 2, 2, c.hide); box(7, 7, -1, 2, 2, 2, c.hide);   // arms
    for (const x of [0, 6]) {
      box(x - 1, x + 2, -4, -2, 1, 3, c.hide);    // a pincer
      box(x, x + 1, -5, -5, 1, 1, c.dark); box(x, x + 1, -5, -5, 3, 3, c.dark);
    }
    for (const y of [4, 5, 7, 8]) {
      box(1, 1, y, y, 1, 2, c.dark); box(0, 0, y, y, 0, 1, c.dark);
      box(7, 7, y, y, 1, 2, c.dark); box(8, 8, y, y, 0, 1, c.dark);
    }
    box(3, 5, 10, 11, 2, 4, c.hide);         // the tail
    box(3, 5, 12, 13, 4, 6, c.hide);
    box(3, 5, 12, 13, 7, 9, c.hide);
    box(3, 5, 10, 11, 9, 10, c.hide);
    box(4, 4, 9, 9, 9, 9, c.dark);
    box(4, 4, 8, 8, 8, 8, BLACK);            // the sting
  },
  crab(box, c) {                             // wide and flat, two great claws
    box(1, 9, 2, 7, 2, 4, c.hide);
    box(2, 8, 3, 6, 5, 5, c.light);          // the shell's crown
    box(1, 9, 2, 2, 2, 2, c.dark);
    box(3, 3, 2, 2, 5, 6, c.dark); box(7, 7, 2, 2, 5, 6, c.dark);     // eye stalks
    box(3, 3, 2, 2, 7, 7, c.eye); box(7, 7, 2, 2, 7, 7, c.eye);
    box(0, 0, 1, 2, 3, 3, c.hide); box(10, 10, 1, 2, 3, 3, c.hide);
    box(-2, 0, -3, 0, 2, 5, c.hide); box(10, 12, -3, 0, 2, 5, c.hide);   // claws
    box(-2, 0, -3, -3, 3, 4, BLACK); box(10, 12, -3, -3, 3, 4, BLACK);
    for (const y of [3, 5, 7]) {
      box(0, 0, y, y, 2, 2, c.dark); box(-1, -1, y, y, 0, 1, c.dark);
      box(10, 10, y, y, 2, 2, c.dark); box(11, 11, y, y, 0, 1, c.dark);
    }
  },
  toad(box, c) {                             // squat, wide-mouthed, eyes on top
    box(0, 8, 1, 8, 0, 5, c.hide);
    box(1, 7, 0, 0, 0, 3, c.light);          // the throat
    box(1, 7, -1, 0, 2, 5, c.hide);          // the head
    box(1, 7, -1, -1, 2, 2, c.dark);         // the mouth
    box(1, 2, 0, 1, 6, 7, c.hide); box(6, 7, 0, 1, 6, 7, c.hide);     // eye bumps
    box(1, 2, 0, 0, 6, 6, c.eye); box(6, 7, 0, 0, 6, 6, c.eye);
    box(1, 1, 0, 0, 6, 6, BLACK); box(7, 7, 0, 0, 6, 6, BLACK);       // pupils
    box(0, 0, -1, 0, 0, 2, c.dark); box(8, 8, -1, 0, 0, 2, c.dark);   // forelegs
    box(-1, 0, 5, 8, 0, 3, c.hide); box(8, 9, 5, 8, 0, 3, c.hide);    // haunches
    box(-2, -1, 3, 5, 0, 0, c.dark); box(9, 10, 3, 5, 0, 0, c.dark);  // feet
  },
  dragon(box, c) {                           // four legs, wings raised, a long tail
    box(3, 4, 2, 3, 0, 5, c.dark); box(9, 10, 2, 3, 0, 5, c.dark);
    box(2, 4, 11, 13, 0, 6, c.dark); box(9, 11, 11, 13, 0, 6, c.dark);
    box(3, 4, 1, 1, 0, 0, HORN); box(9, 10, 1, 1, 0, 0, HORN);        // claws
    box(2, 11, 2, 13, 5, 10, c.hide);
    box(4, 9, 1, 1, 5, 9, c.light);          // the chest's plates
    box(4, 9, 2, 12, 5, 5, c.light);
    for (let y = 3; y <= 12; y += 2) box(6, 7, y, y, 11, 11, HORN);  // spines
    box(5, 8, -1, 2, 9, 13, c.hide);         // the neck
    box(5, 8, -3, -1, 13, 16, c.hide);
    box(5, 8, -1, -1, 9, 12, c.light);
    box(4, 9, -7, -3, 16, 18, c.hide);       // the head
    box(5, 8, -8, -6, 15, 16, c.dark);       // the jaw
    box(5, 5, -8, -8, 17, 17, BLACK); box(8, 8, -8, -8, 17, 17, BLACK);   // nostrils
    box(5, 5, -8, -8, 15, 15, HORN); box(8, 8, -8, -8, 15, 15, HORN);     // fangs
    box(4, 4, -5, -5, 18, 18, c.eye); box(9, 9, -5, -5, 18, 18, c.eye);
    box(4, 4, -3, -2, 19, 20, HORN); box(9, 9, -3, -2, 19, 20, HORN);     // horns
    box(4, 4, -1, -1, 20, 21, HORN); box(9, 9, -1, -1, 20, 21, HORN);
    for (const side of [-1, 1]) {
      const at = (x) => (side < 0 ? x : 13 - x);
      box(at(-1), at(1), 6, 6, 10, 15, c.dark);      // the wing, raised
      box(at(-4), at(-2), 6, 6, 12, 18, c.dark);
      box(at(-7), at(-5), 6, 6, 14, 20, c.dark);
      box(at(-1), at(1), 6, 6, 16, 16, c.hide);      // its bones
      box(at(-4), at(-2), 6, 6, 19, 19, c.hide);
      box(at(-7), at(-5), 6, 6, 21, 21, c.hide);
      box(at(1), at(1), 6, 6, 10, 16, c.hide);
    }
    box(5, 8, 14, 16, 5, 8, c.hide);         // the tail
    box(6, 7, 17, 19, 4, 6, c.hide);
    box(6, 7, 20, 22, 3, 4, c.hide);
    box(5, 8, 23, 23, 3, 5, c.dark);         // its spade
  },
  treant(box, c) {                           // a walking tree
    box(2, 4, 1, 4, 1, 6, c.hide); box(7, 9, 1, 4, 1, 6, c.hide);    // root legs
    box(1, 4, 0, 4, 0, 0, c.dark); box(7, 10, 0, 4, 0, 0, c.dark);
    box(0, 0, 2, 2, 0, 1, c.dark); box(11, 11, 3, 3, 0, 1, c.dark);
    box(2, 9, 1, 5, 7, 18, c.hide);          // the trunk
    box(3, 8, 1, 1, 16, 16, c.dark);         // the brow
    box(4, 4, 1, 1, 15, 15, c.eye); box(7, 7, 1, 1, 15, 15, c.eye);
    box(4, 7, 1, 1, 11, 12, BLACK);          // a hollow mouth
    box(5, 5, 0, 0, 13, 14, c.dark);         // a knot for a nose
    box(-2, 1, 2, 3, 14, 15, c.hide); box(10, 13, 2, 3, 14, 15, c.hide);   // branch arms
    box(-3, -2, 2, 3, 9, 15, c.hide); box(13, 14, 2, 3, 9, 15, c.hide);
    box(-4, -4, 2, 2, 8, 10, c.dark); box(15, 15, 2, 2, 8, 10, c.dark);    // twig fingers
    box(-3, -1, 1, 4, 16, 17, LEAF); box(12, 14, 1, 4, 16, 17, LEAF);
    box(0, 11, -1, 7, 19, 22, LEAF);         // the crown
    box(2, 9, 0, 6, 23, 24, LEAF);
    box(1, 10, -1, 7, 19, 19, LEAF_DARK);
    box(3, 8, 1, 5, 25, 25, LEAF_DARK);
    box(1, 2, -1, -1, 17, 18, LEAF); box(9, 9, 6, 6, 17, 18, LEAF);
  },
  mushroom_folk(box, c) {                    // a stout stalk under a spotted cap
    box(2, 3, 1, 2, 0, 0, STALK); box(5, 6, 1, 2, 0, 0, STALK);
    box(2, 6, 1, 3, 1, 7, STALK);
    box(1, 1, 1, 2, 3, 6, STALK); box(7, 7, 1, 2, 3, 6, STALK);       // arms
    box(3, 3, 1, 1, 6, 6, BLACK); box(5, 5, 1, 1, 6, 6, BLACK);       // eyes
    box(4, 4, 1, 1, 4, 4, paint(rgbOf("#6a5a48"), "plain"));          // a small mouth
    box(1, 7, 0, 4, 8, 8, c.dark);           // the gills
    box(0, 8, -1, 5, 9, 10, c.hide);         // the cap
    box(1, 7, 0, 4, 11, 11, c.hide);
    box(2, 6, 1, 3, 12, 12, c.hide);
    box(2, 2, -1, -1, 10, 10, SPOT); box(6, 6, -1, -1, 9, 9, SPOT);   // spots
    box(4, 4, 0, 0, 11, 11, SPOT); box(3, 3, 2, 2, 12, 12, SPOT);
    box(0, 0, 2, 2, 10, 10, SPOT); box(8, 8, 3, 3, 9, 9, SPOT);
    box(5, 5, 2, 2, 12, 12, SPOT); box(7, 7, 4, 4, 11, 11, SPOT);
  },
  horror(box, c) {                           // a heap of flesh, eyes and tentacles
    box(1, 8, 1, 8, 2, 9, c.hide);
    box(2, 7, 2, 7, 10, 12, c.hide);
    box(3, 6, 3, 6, 13, 13, c.hide);
    box(1, 8, 1, 8, 1, 1, c.dark);
    box(3, 6, 1, 1, 3, 4, BLACK);            // a maw
    box(3, 3, 1, 1, 5, 5, HORN); box(5, 5, 1, 1, 5, 5, HORN); box(4, 4, 1, 1, 2, 2, HORN);
    box(2, 2, 1, 1, 8, 8, c.eye); box(5, 5, 1, 1, 9, 9, c.eye);
    box(7, 7, 1, 1, 6, 6, c.eye); box(4, 4, 2, 2, 11, 11, c.eye);
    box(6, 6, 2, 2, 12, 12, c.eye); box(1, 1, 4, 4, 7, 7, c.eye);
    box(-1, 0, 3, 3, 0, 1, c.dark); box(-3, -2, 2, 2, 0, 0, c.dark);  // tentacles
    box(9, 10, 4, 4, 0, 1, c.dark); box(11, 12, 5, 5, 0, 0, c.dark);
    box(4, 4, -1, 0, 0, 1, c.dark); box(4, 4, -3, -2, 0, 0, c.dark);
    box(6, 6, 9, 10, 0, 1, c.dark);
    box(-1, -1, 5, 5, 5, 9, c.dark); box(-2, -2, 5, 5, 10, 12, c.dark); box(-3, -3, 4, 4, 12, 13, c.dark);
    box(9, 9, 2, 2, 6, 10, c.dark); box(10, 10, 2, 2, 11, 12, c.dark); box(11, 11, 1, 1, 12, 12, c.dark);
  },
  elemental(box, c) {                        // a body of living flame
    box(2, 6, 1, 4, 0, 2, c.dark);           // the flames it stands in
    box(1, 1, 2, 2, 0, 0, c.dark); box(7, 7, 3, 3, 0, 1, c.dark);
    box(3, 5, 2, 3, 3, 5, c.hide);
    box(1, 7, 1, 4, 6, 12, c.hide);
    box(3, 5, 1, 1, 8, 10, c.core);          // its burning heart
    box(-1, 0, 2, 3, 8, 12, c.hide); box(8, 9, 2, 3, 8, 12, c.hide);
    box(-1, 0, 2, 3, 6, 7, c.light); box(8, 9, 2, 3, 6, 7, c.light);
    box(2, 6, 1, 4, 13, 16, c.hide);
    box(3, 3, 1, 1, 15, 15, c.eye); box(5, 5, 1, 1, 15, 15, c.eye);
    box(3, 5, 2, 3, 17, 18, c.light); box(4, 4, 2, 2, 19, 20, c.light);   // a crown of flame
    box(2, 2, 3, 3, 17, 17, c.light); box(6, 6, 3, 3, 17, 17, c.light);
    box(1, 1, 2, 2, 13, 14, c.light); box(7, 7, 2, 2, 13, 14, c.light);
  },
  spider_bot(box, c) {                       // a four-legged walking machine
    box(2, 8, 2, 8, 5, 8, c.hide);
    box(3, 7, 3, 7, 9, 9, c.dark);           // its dome
    box(4, 6, 1, 1, 6, 7, JOINT);            // the sensor's housing
    box(5, 5, 0, 0, 7, 7, c.eye);
    box(3, 7, 2, 2, 5, 5, JOINT);
    box(7, 7, 7, 7, 10, 12, JOINT);          // an aerial
    box(7, 7, 7, 7, 13, 13, c.eye);
    for (const [hx, hy, sx, sy] of [[2, 2, -1, -1], [8, 2, 1, -1], [2, 8, -1, 1], [8, 8, 1, 1]]) {
      box(hx, hx + sx, hy, hy + sy, 8, 9, JOINT);    // the hip
      box(hx + 2 * sx, hx + 2 * sx, hy + 2 * sy, hy + 2 * sy, 9, 10, c.hide);   // the knee
      box(hx + 3 * sx, hx + 3 * sx, hy + 3 * sy, hy + 3 * sy, 1, 9, c.hide);
      box(hx + 3 * sx - 1, hx + 3 * sx + 1, hy + 3 * sy - 1, hy + 3 * sy + 1, 0, 0, c.dark);   // the foot
    }
  },
};
// Each form's eyes, unless hostile: what glows or stares.
const FORM_EYES = {
  ogre: "#ffd23a", goblin: "#ffe040", demon: "#ff3a1a", ghost: "#5fd8e8", swamp_monster: "#f0e040",
  skeleton: "#2a221c", lizard_folk: "#ffcc20", golem: "#80f0ff", slime: "#18201c", hound: "#ffd040",
  great_beast: "#ff9a20", small_beast: "#a0f040", spider: "#ff3040", serpent: "#ffe030", bird: "#ffcc20", insect: "#ff4030",
  android: "#3ff0ff", heavy_android: "#ffb020", drone: "#3ff0ff", automaton: "#ffa030",
  orc: "#ff7a20", troll: "#ffd040", zombie: "#d0e8a0", minotaur: "#ff3a1a", bear: "#e0a030", boar: "#ff6020",
  deer: "#201810", horse: "#201810", bat: "#ff3040", scorpion: "#ff3040", crab: "#101010", toad: "#e8c020",
  dragon: "#ffcc20", treant: "#a8ff60", mushroom_folk: "#1a1410", horror: "#f0ff60", elemental: "#fff4b0",
  spider_bot: "#ff3030",
};
// The surface each form's hide is drawn with (TEXTURES).
const FORM_TEX = {
  ogre: "hide", goblin: "hide", demon: "hide", ghost: "mist", swamp_monster: "moss", skeleton: "bone",
  lizard_folk: "scales", golem: "stone", slime: "jelly", hound: "fur", great_beast: "fur", small_beast: "fur",
  spider: "fur", serpent: "scales", bird: "feathers", insect: "chitin", android: "metal", heavy_android: "metal",
  drone: "metal", automaton: "brass", orc: "hide", troll: "hide", zombie: "hide", minotaur: "fur", bear: "fur",
  boar: "fur", deer: "fur", horse: "hide", bat: "fur", scorpion: "chitin", crab: "chitin", toad: "warts",
  dragon: "scales", treant: "bark", mushroom_folk: "cap", horror: "moss", elemental: "ember", spider_bot: "metal",
};
// Forms whose eyes glow (no shade on them): the rest's eyes are only dark or bright.
const GLOWING = new Set(["ghost", "golem", "android", "heavy_android", "drone", "automaton", "demon", "elemental",
  "spider_bot", "treant", "horror"]);

/* The figure's voxels for an outfit: [{x, y, z, rgb, glow}], rgb 0-1. An
   outfit whose `form` is not "person" is that body in its `hide` colour.
   `hostile` dresses a person in the muted red, or lights a body's eyes red;
   `one` draws every voxel in that colour (a floor plan's cyan); `down` lays
   them on their back; `bones` draws a skeleton lying there instead. No
   outfit: the one their `uid` gives (outfitFromUid), a great beast's when
   they are a `creature`. */
export function figureVoxels(outfit, { hostile = false, down = false, bones = false, one = null, uid = "", creature = false } = {}) {
  const { cells, box } = grid();
  let form = "person";
  // A standing person's crown (portrait.js frames their bust under it).
  let headTop = null;
  if (bones) {
    skeletonCells(box, paint(rgbOf(weathered(BONE)), "bone"), paint(rgbOf(SOCKET), "plain"));
    down = true;
  } else {
    if (!outfit?.form && !outfit?.garb && (uid || creature)) outfit = outfitFromUid(uid, creature);
    form = FORM.includes(outfit?.form) ? outfit.form : "person";
    if (creature && form === "person" && !outfit?.form) form = "great_beast";
    if (form === "person") {
      const look = lineageLook(outfit);
      personCells(box, outfit, hostile, uid, look);
      const shaped = reshape(cells, box, look);
      lineageCells(shaped.box, box, shaped.xAt, outfit, look, hostile);
      headTop = shaped.zAt(16);
    } else {
      const swatch = HIDE[outfit?.hide] || HIDE[FORM_HIDE[form]];
      // Flame is not dulled: it burns at its own colour, its light parts
      // glowing. A ghost is not greyed either, so it keeps its pale tint.
      const burning = form === "elemental";
      const hide = burning ? swatch : form === "ghost" ? hexOf(dimmed(swatch, GHOST_DIMMING)) : weathered(swatch);
      const tex = FORM_TEX[form] || "plain";
      const glow = hostile || GLOWING.has(form);
      FORMS[form](box, {
        hide: paint(rgbOf(hide), tex), dark: paint(darker(hide, 0.62), tex),
        light: paint(lighter(hide, burning ? 0.55 : 0.28), tex, burning),
        // Marked, so a portrait (portrait.js) can frame the face round them.
        eye: Object.assign(paint(rgbOf(hostile ? HOSTILE_EYES : FORM_EYES[form]), "plain", glow), { eye: true }),
        core: paint(rgbOf("#ffe890"), "plain", true),
        // Its own colour, glowing: a ghost's mist where it is thinnest.
        wisp: paint(lighter(hide, 0.3), "plain", true),
      });
    }
  }
  const voxels = [];
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity, minZ = Infinity;
  for (const key of cells.keys()) {
    const [x, y, z] = key.split(",").map(Number);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z); minZ = Math.min(minZ, z);
  }
  const lies = down ? (bones ? "back" : DOWN_POSE[form] || "back") : null;
  const placed = new Map();
  for (const [key, rgb] of cells) {
    const [x, y, z] = key.split(",").map(Number);
    const glow = !one && Boolean(rgb.glow);
    const lit = one || glow ? 1 : grain(uid, x, y, z, minZ, maxZ, !lies, rgb.tex);
    const colour = one ? rgbOf(one) : rgb.map((v) => Math.min(1, v * lit));
    const at = laid(lies, x, y, z, maxX, maxY, maxZ, minZ);
    placed.set(`${at.x},${at.y},${at.z}`, { ...at, rgb: colour, glow, ...(rgb.eye ? { eye: true } : {}) });
  }
  // A pose can fold two voxels onto one cell (a slumped neck): one each.
  voxels.push(...placed.values());
  if (lies) return sunkIn(voxels);
  if (headTop !== null) voxels.headTop = headTop;
  return voxels;
}

// How far a downed body thicker than SINK_THICK voxels settles into the
// ground below where its bulk rests; a thinner one (bones, a slumped neck)
// would vanish, so it only rests on it.
const SINK = 1;
const SINK_THICK = 3;

/* A downed body settled onto its bulk, not propped on one stray voxel (a
   wing tip, a splayed leg): it drops until half its columns touch the
   ground, a thick one SINK more, and what goes under the ground is not
   drawn. */
function sunkIn(voxels) {
  const bottom = new Map();
  let top = 0;
  for (const v of voxels) {
    const key = `${v.x},${v.y}`;
    bottom.set(key, Math.min(bottom.get(key) ?? Infinity, v.z));
    top = Math.max(top, v.z);
  }
  const bottoms = [...bottom.values()].sort((a, b) => a - b);
  const rests = bottoms[Math.floor(bottoms.length / 2)];
  const drop = rests + (top - rests > SINK_THICK ? SINK : 0);
  return voxels.filter((v) => v.z >= drop).map((v) => ({ ...v, z: v.z - drop }));
}

/* How a downed body lies, by form; anything not named lies on its back.
   side: rolled onto its flank about its length, legs out sideways (a
   four-legged beast, a lizard with its tail). belly_up: turned over, legs
   in the air (a spider, an insect). sunk: the same shape, dropped to the
   ground (a slime, a drone that has fallen). slump: a coiled snake's reared
   neck and head fallen forward flat in front of the coil. */
// The top of a serpent's coil (FORMS.serpent): above it, the reared neck.
const SERPENT_COIL_TOP = 3;

const DOWN_POSE = {
  hound: "side", great_beast: "side", small_beast: "side", lizard_folk: "side", serpent: "slump",
  spider: "belly_up", insect: "belly_up", slime: "sunk", drone: "sunk",
  bear: "side", boar: "side", deer: "side", horse: "side", dragon: "side", scorpion: "belly_up", crab: "belly_up",
  toad: "belly_up", spider_bot: "sunk", horror: "sunk", elemental: "sunk",
};

/* One voxel of a figure moved to how it lies (`lies`: DOWN_POSE's, or
   back, or null standing), from the figure's own extents so it rests on
   the ground whatever its size. */
function laid(lies, x, y, z, maxX, maxY, maxZ, minZ) {
  if (lies === "back") return { x, y: maxZ - z, z: maxY - y };   // feet toward +y, back on the ground
  if (lies === "side") return { x: z, y, z: maxX - x };          // its height becomes its width
  if (lies === "belly_up") return { x: maxX - x, y, z: maxZ - z };
  if (lies === "sunk") return { x, y, z: z - minZ };
  if (lies === "slump") return z > SERPENT_COIL_TOP ? { x, y: y - (z - SERPENT_COIL_TOP), z: 0 } : { x, y, z };
  return { x, y, z };
}

/* How big a figure's voxels are: {w, d, h} in voxels (x, y, and z from 0). */
export function figureExtent(voxels) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, h = 0;
  for (const v of voxels) {
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
    y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
    h = Math.max(h, v.z + 1);
  }
  return { w: x1 - x0 + 1, d: y1 - y0 + 1, h };
}

// The six faces of a voxel: outward normal and its four corners (0/1).
const FACES = [
  { n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { n: [0, 0, -1], c: [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]] },
  { n: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { n: [-1, 0, 0], c: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]] },
  { n: [0, 1, 0], c: [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]] },
  { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
];
// Side shading baked into the colour, for a map that draws unlit (a floor
// plan): lit from the north-west as every map is.
const BAKED = { "0,0,1": 1, "0,0,-1": 0.5, "1,0,0": 0.78, "-1,0,0": 0.9, "0,1,0": 0.66, "0,-1,0": 0.95 };

// How far a figure's dark outline stands off it, in voxels: thin, but enough
// that a figure in plain cloth reads against paving or a floor.
const OUTLINE_VOXELS = 0.3;

/* A colour channel from its swatch (sRGB, as every colour here is written)
   to linear light. Only a baked figure needs it: it is drawn with one of
   three.js's own materials (a floor plan, the setup preview), whose sRGB
   output lifts every colour toward grey -- a dark brown #6b5a44 came out the
   beige of #a89a88. The world map's and a city's figures are drawn with the
   model shaders (markers.js), which show a colour as it is written. */
function linear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// How a face corner is lit by how many of the three voxels round it, in front
// of the face, are solid (ambient occlusion): open, one, two, or boxed in.
const AO = [1, 0.8, 0.64, 0.5];

/* How many voxels crowd one corner of voxel `v`'s face with normal `n`: of
   the two beside the corner and the one across it, in the layer the face
   looks out on. Two beside it count as boxed in whatever is across. */
function cornerCrowd(solid, v, n, corner) {
  const axes = [0, 1, 2].filter((a) => n[a] === 0);
  const step = axes.map((a) => (corner[a] ? 1 : -1));
  const base = [v.x + n[0], v.y + n[1], v.z + n[2]];
  const at = (d0, d1) => {
    const p = [...base];
    p[axes[0]] += d0; p[axes[1]] += d1;
    return solid.has(p.join(",")) ? 1 : 0;
  };
  const a = at(step[0], 0), b = at(0, step[1]);
  return a && b ? 3 : a + b + at(step[0], step[1]);
}

/* Appends a figure's outer faces to `out` ({positions, normals, colors,
   outline}), as triangles: `voxels` from figureVoxels, each `size` world
   units, the figure's foot-middle at (x, y, z), turned `turn` radians about z
   (0: face toward -y). `bake` darkens each face by its side for an unlit
   material, and gives the colours in linear light for one of three.js's own. `out.outline` gets the same shell pushed out round it (each
   corner along the faces meeting there), drawn back faces only in a dark
   colour: the figure's outline, as the world map outlines its models. */
export function addFigure(out, voxels, { x, y, z, size, turn = 0, bake = false }) {
  const solid = new Set(voxels.map((v) => `${v.x},${v.y},${v.z}`));
  const cos = Math.cos(turn), sin = Math.sin(turn);
  // Centred on the figure's own footprint (standing 8 by 4, lying 8 by 16),
  // z from 0.
  const xs = voxels.map((v) => v.x), ys = voxels.map((v) => v.y);
  const mx = (Math.min(...xs) + Math.max(...xs) + 1) / 2, my = (Math.min(...ys) + Math.max(...ys) + 1) / 2;
  const place = (vx, vy, vz) => {
    const lx = (vx - mx) * size, ly = (vy - my) * size;
    return [x + lx * cos - ly * sin, y + lx * sin + ly * cos, z + vz * size];
  };
  const faces = [];
  const cornerNormal = new Map();
  for (const v of voxels) {
    for (const face of FACES) {
      if (solid.has(`${v.x + face.n[0]},${v.y + face.n[1]},${v.z + face.n[2]}`)) continue;
      const grid = face.c.map(([cx, cy, cz]) => [v.x + cx, v.y + cy, v.z + cz]);
      for (const g of grid) {
        const key = g.join(",");
        const sum = cornerNormal.get(key) || [0, 0, 0];
        cornerNormal.set(key, [sum[0] + face.n[0], sum[1] + face.n[1], sum[2] + face.n[2]]);
      }
      faces.push({ v, face, grid });
    }
  }
  for (const { v, face, grid } of faces) {
    const corners = grid.map((g) => place(...g));
    const normal = [face.n[0] * cos - face.n[1] * sin, face.n[0] * sin + face.n[1] * cos, face.n[2]];
    const shade = bake && !v.glow ? BAKED[face.n.join(",")] : 1;
    const crowd = face.c.map((corner) => (v.glow ? 0 : cornerCrowd(solid, v, face.n, corner)));
    // Split the quad along the diagonal whose ends are alike, so the shadow
    // runs smooth instead of folding across the face.
    const order = crowd[0] + crowd[2] > crowd[1] + crowd[3] ? [0, 1, 3, 1, 2, 3] : [0, 1, 2, 0, 2, 3];
    for (const i of order) {
      // Shadowed as a swatch is; a baked figure then goes to linear light
      // and takes its side's shade there.
      const rgb = v.rgb.map((c) => c * AO[crowd[i]]);
      const colour = bake ? rgb.map((c) => linear(c) * shade) : rgb;
      out.positions.push(...corners[i]);
      out.normals.push(...normal);
      out.colors.push(...colour);
    }
    if (!out.outline) continue;
    const pushed = grid.map((g) => {
      const n = cornerNormal.get(g.join(","));
      const length = Math.hypot(...n) || 1;
      return place(g[0] + (n[0] / length) * OUTLINE_VOXELS, g[1] + (n[1] / length) * OUTLINE_VOXELS,
        g[2] + (n[2] / length) * OUTLINE_VOXELS);
    });
    for (const i of [0, 1, 2, 0, 2, 3]) out.outline.push(...pushed[i]);
  }
  return out;
}

/* A fresh {positions, normals, colors, outline} to add figures to. */
export function figureBuffers() {
  return { positions: [], normals: [], colors: [], outline: [] };
}

// The outline's colour: near-black, as the world map's model outlines.
export const OUTLINE_COLOR = 0x0b0f0e;
