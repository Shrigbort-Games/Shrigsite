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
   ones dropped. Downed (beaten or dead), the same figure lies on its back. */

// The names are schemas/npc.yaml's Outfit enums; the colours are only how a
// map draws them (tests/game/test_outfits.py keeps the two in step).
export const GARB = ["tunic", "cloak", "hood", "apron", "robe"];
export const CLOTH = {
  undyed_linen: "#9b8f78", oatmeal: "#8a7b62", brown_wool: "#6b5a44", moss: "#5f6650",
  ash_grey: "#7d7468", umber: "#5e5348", sage: "#6f6a5a", slate: "#4f5a52",
  faded_blue: "#56606e", madder_red: "#7e3a30",
};
export const HAIR = {
  black: "#2b2a28", dark_brown: "#3a2e26", brown: "#5a4632", auburn: "#6e3f28",
  fair: "#9a8660", grey: "#7d7a74", white: "#c8c4ba",
};
export const SKIN = { pale: "#d8bd9c", fair: "#c9a383", tan: "#a87a56", brown: "#7a5440", deep: "#5a3c2c" };

const HOSE = ["#4a4036", "#3f3a33", "#544a3e"];
const BOOTS = "#2e2620";
const BELT = "#3a2c20";
const BUCKLE = "#8a7350";
const APRON = "#b8ab90";
// What a hostile person wears, whatever their outfit: the muted red.
const HOSTILE_CLOTH = "#7e3a30";
const HOSTILE_CLOAK = "#5a2a24";

/* A stable number from a uid and a salt (FNV-1a). */
function hash(text, salt) {
  let h = 2166136261 ^ salt;
  for (const ch of String(text || "")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/* An outfit for somebody stored before outfits existed: from their uid, so
   it never changes between draws. */
export function outfitFromUid(uid) {
  const pick = (list, salt) => list[hash(uid, salt) % list.length];
  return {
    garb: pick(["tunic", "tunic", "tunic", "cloak", "hood", "apron", "robe"], 6),
    cloth: pick(Object.keys(CLOTH).filter((name) => name !== "madder_red"), 1),
    hair: pick(Object.keys(HAIR), 4),
    skin: pick(Object.keys(SKIN), 3),
  };
}

function rgbOf(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function darker(hex, by) {
  return rgbOf(hex).map((v) => v * by);
}

/* The figure's voxels for an outfit: [{x, y, z, rgb}], rgb 0-1. `hostile`
   dresses them in the muted red; `one` draws every voxel in that colour
   (a floor plan's cyan); `down` lays them on their back. No outfit: the one
   their `uid` gives (outfitFromUid). */
export function figureVoxels(outfit, { hostile = false, down = false, one = null, uid = "" } = {}) {
  if (!outfit && uid) outfit = outfitFromUid(uid);
  const garb = GARB.includes(outfit?.garb) ? outfit.garb : "tunic";
  const cloth = hostile ? rgbOf(HOSTILE_CLOTH) : rgbOf(CLOTH[outfit?.cloth] || CLOTH.oatmeal);
  const cloak = hostile ? rgbOf(HOSTILE_CLOAK)
    : darker(CLOTH[outfit?.cloth] || CLOTH.oatmeal, 0.72);
  const hair = rgbOf(HAIR[outfit?.hair] || HAIR.brown);
  const skin = rgbOf(SKIN[outfit?.skin] || SKIN.fair);
  const hose = rgbOf(HOSE[hash(uid, 2) % HOSE.length]);
  const cells = new Map();
  const box = (x0, x1, y0, y1, z0, z1, rgb) => {
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) cells.set(`${x},${y},${z}`, rgb);
      }
    }
  };
  // Boots, then hose, two legs with a gap between.
  box(1, 2, 1, 2, 0, 1, rgbOf(BOOTS)); box(5, 6, 1, 2, 0, 1, rgbOf(BOOTS));
  box(1, 2, 1, 2, 2, 5, hose); box(5, 6, 1, 2, 2, 5, hose);
  if (garb === "robe") {
    box(1, 6, 1, 2, 1, 11, cloth);           // to the ankles
    box(1, 6, 1, 2, 7, 7, darker(BELT, 1));  // a cord
  } else {
    box(1, 6, 1, 2, 4, 11, cloth);           // a tunic over the thighs
    box(1, 6, 1, 1, 7, 7, rgbOf(BELT));
    box(3, 4, 1, 1, 7, 7, rgbOf(BUCKLE));
    if (garb === "apron") box(2, 5, 0, 0, 4, 10, rgbOf(APRON));
  }
  // Sleeves of the same cloth, hands below them.
  box(0, 0, 1, 2, 7, 11, cloth); box(7, 7, 1, 2, 7, 11, cloth);
  box(0, 0, 1, 1, 6, 6, skin); box(7, 7, 1, 1, 6, 6, skin);
  // The head; hair, or a hood (and a cloak down the back).
  box(2, 5, 0, 3, 12, 15, skin);
  if (garb === "hood" || garb === "cloak") {
    box(1, 6, 1, 3, 12, 15, cloak);
    box(1, 6, 0, 0, 15, 15, cloak);
    box(1, 1, 0, 0, 12, 15, cloak); box(6, 6, 0, 0, 12, 15, cloak);
    if (garb === "cloak") {
      box(0, 7, 1, 3, 11, 11, cloak);        // over the shoulders
      box(1, 6, 3, 3, 3, 11, cloak);         // down the back
    }
  } else {
    box(2, 5, 0, 3, 15, 15, hair);
    box(2, 5, 3, 3, 12, 15, hair);
  }
  const voxels = [];
  for (const [key, rgb] of cells) {
    const [x, y, z] = key.split(",").map(Number);
    const colour = one ? rgbOf(one) : rgb;
    // Downed: on the back, feet toward +y, the depth becoming the height.
    voxels.push(down ? { x, y: 15 - z, z: 3 - y, rgb: colour } : { x, y, z, rgb: colour });
  }
  return voxels;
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

/* Appends a figure's outer faces to `out` ({positions, normals, colors,
   outline}), as triangles: `voxels` from figureVoxels, each `size` world
   units, the figure's foot-middle at (x, y, z), turned `turn` radians about z
   (0: face toward -y). `bake` darkens each face by its side for an unlit
   material. `out.outline` gets the same shell pushed out round it (each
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
    const shade = bake ? BAKED[face.n.join(",")] : 1;
    for (const i of [0, 1, 2, 0, 2, 3]) {
      out.positions.push(...corners[i]);
      out.normals.push(...normal);
      out.colors.push(v.rgb[0] * shade, v.rgb[1] * shade, v.rgb[2] * shade);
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

// Where the figures of a room's crowd stand, in cells from the crowd's
// middle: two in front, three behind. A room shows at most this many; the
// rest are told as "+N" (local/room-labels.js).
export const CROWD_SLOTS = [[-0.42, 0], [0.42, 0], [-0.84, 0.55], [0, 0.55], [0.84, 0.55]];

/* A fresh {positions, normals, colors, outline} to add figures to. */
export function figureBuffers() {
  return { positions: [], normals: [], colors: [], outline: [] };
}

// The outline's colour: near-black, as the world map's model outlines.
export const OUTLINE_COLOR = 0x0b0f0e;
