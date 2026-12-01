/* What the light looks like at a given hour: the ambient and key the world
   map's terrain shader is tinted by.

   It used to light the local room map too, and the `background` column is
   what used to sit behind it. The local map is now an unlit wireframe
   schematic on the page's own --bg (rooms.scene.js), so only the world map
   reads this -- through daylightTint, which is why the table's shape has not
   changed with it.

   A table of hours and a straight interpolation between them, rather than a
   formula with a sun in it. The hours that matter to the eye are not evenly
   spaced -- dawn and dusk turn over in about an hour each while the middle of
   the afternoon barely moves -- so naming the moments is both simpler to read
   and easier to tune than fitting a curve through them.

   Every row was lifted once, wholesale, because the map was too dark to read
   at any hour and unusable at night -- a near-black background under rooms
   drawn in dark purple. The lift is proportional, so the RELATIVE difference
   between noon and midnight, which is what tells the player the time, is the
   same as it was; there is simply a floor under how dark the darkest hour
   gets now.

   The key light's DIRECTION does not move. It stays west and high, the one
   convention the world map's terrain shading shares, so the same face of a
   cube is the lit one at midnight as at noon and only the colour and the
   strength of the light say what time it is. A sun that swung across the sky
   would read better for a minute and then leave some face of every cube
   unlit and flat for hours at a stretch. */

/* hour, background (no longer drawn; kept so the rows stay comparable to the
   tuning they were lifted with), ambient fill, directional key.

   Night is a HUE and not a dimmer. The obvious first version simply turned
   the lights down after dark, and the map stopped being a map: the room the
   player is standing in, the brightest thing on it, went to a black-green
   smudge you had to hunt for. So the night rows keep nearly the daytime
   strength and put it through moonlight blue instead -- clearly not daytime,
   still a thing you can read at a glance. Ambient carries most of that,
   being the only light some face of every cube gets.

   Only dawn (6) and dusk (18) are orange. 8 and 16 are a shade off white:
   the game starts at 8 and can sit there paused, and a golden-hour tint at
   that hour turned every grey or pale biome brown -- a foggy grey heath read
   as desert sand. */
const HOURS = [
  { at: 0, background: 0x1a2340, ambient: [0x8f9de0, 0.72], key: [0x9fb2f0, 0.60] },
  { at: 4, background: 0x1c2644, ambient: [0x94a2e2, 0.72], key: [0xa3b5f2, 0.61] },
  { at: 6, background: 0x3a2c40, ambient: [0xd0a4a6, 0.74], key: [0xe49a7c, 0.68] },
  { at: 8, background: 0x3a332a, ambient: [0xfff8f0, 0.74], key: [0xfff4e8, 0.80] },
  { at: 12, background: 0x162d21, ambient: [0xffffff, 0.74], key: [0xffffff, 0.84] },
  { at: 16, background: 0x1d3328, ambient: [0xfffaf0, 0.74], key: [0xfff2e0, 0.82] },
  { at: 18, background: 0x46333a, ambient: [0xdeb0a0, 0.74], key: [0xff9c6c, 0.76] },
  { at: 20, background: 0x2a3050, ambient: [0xa4abe4, 0.72], key: [0x9eadec, 0.64] },
  { at: 22, background: 0x1e2744, ambient: [0x94a2e2, 0.72], key: [0xa3b5f2, 0.60] },
  // Midnight again, so the last stretch of the night wraps rather than
  // jumping back to the first row.
  { at: 24, background: 0x1a2340, ambient: [0x8f9de0, 0.72], key: [0x9fb2f0, 0.60] },
];

function mixChannel(from, to, t, shift) {
  const a = (from >> shift) & 0xff;
  const b = (to >> shift) & 0xff;
  return Math.round(a + (b - a) * t) << shift;
}

function mixColor(from, to, t) {
  return mixChannel(from, to, t, 16) | mixChannel(from, to, t, 8) | mixChannel(from, to, t, 0);
}

function mixLight(from, to, t) {
  return { color: mixColor(from[0], to[0], t), intensity: from[1] + (to[1] - from[1]) * t };
}

/* The light at `hour` (0 up to 24, fractional). */
export function daylightAt(hour) {
  const clamped = Math.min(Math.max(hour, 0), 24);
  let index = 0;
  while (index < HOURS.length - 2 && HOURS[index + 1].at <= clamped) index += 1;
  const from = HOURS[index];
  const to = HOURS[index + 1];
  const t = (clamped - from.at) / (to.at - from.at);
  return {
    background: mixColor(from.background, to.background, t),
    ambient: mixLight(from.ambient, to.ambient, t),
    key: mixLight(from.key, to.key, t),
  };
}

/* The same hour as a tint for the world map, whose terrain shader carries a
   sun of its own and only needs to know how much each channel of it the hour
   lets through: the local rig's total light (ambient plus key) divided by
   noon's, so noon is exactly [1, 1, 1] and the world map at midday looks as
   it always has. One table drives both views, so the two can never disagree
   about whether it is dusk. */
const NOON = daylightAt(12);

function totalLight(light, shift) {
  return ((light.ambient.color >> shift) & 0xff) / 255 * light.ambient.intensity
    + ((light.key.color >> shift) & 0xff) / 255 * light.key.intensity;
}

export function daylightTint(hour) {
  const light = daylightAt(hour);
  return [16, 8, 0].map((shift) => totalLight(light, shift) / totalLight(NOON, shift));
}
