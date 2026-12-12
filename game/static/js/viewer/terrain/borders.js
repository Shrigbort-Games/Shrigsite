/* Where one region ends and the next begins, as line segments.

   A world is planned as named regions (mapgen/world/regions.py) and every
   cell carries the id of the one that owns it, but nothing on the map said
   so: two neighbouring regions can share a biome, and where they do not,
   the biome change is the terrain's own and reads as geography rather than
   as a boundary.

   This pass finds the boundary and hands back the edges it runs along.
   Drawing them is border-lines.js's job, and it draws them as an OVERLAY --
   a line laid over the map rather than ink painted into the ground. The
   first version of this inked the terrain cells themselves, and on voxel
   ground that line is subject to everything the ground is: it is lit,
   and on a busy map it reads as one more kind of terrain. A border is the map annotating itself, so it is drawn
   like an annotation.

   Pure typed arrays in, one typed array out, like the level pass it runs
   beside: no DOM, no WebGL, so it is unit tested in node.

   EVERY boundary of an owned region is drawn, including the one against id
   0 -- "no region", which in practice is the sea. Only drawing the seams
   between two owned regions sounds tidier and was the first cut, but on a
   world whose regions are separated by water it left almost nothing on the
   map: regions that never touch have no seam between them. Outlining each
   region whole is what makes a region a shape you can see. */

/* The boundary as segments, in CELL coordinates: six floats per segment,
   x0, y0, level0, x1, y1, level1, with x and y on the cell grid's own
   corners and level the drawn height the line sits at.

   A segment is the shared EDGE between two cells, not either cell, so the
   line falls exactly on the boundary rather than inside one of the two
   regions -- which would read as one region having an outline and the
   other going without.

   The height is the taller of the two cells. A boundary that runs along a
   cliff has one side high and one side low, and the line belongs on the
   rim: taking the lower one would bury it in the cliff face. */
export function regionBoundarySegments(region, level, width, height) {
  const segments = [];
  const push = (x0, y0, x1, y1, a, b) => {
    const z = Math.max(level[a], level[b], 0);
    segments.push(x0, y0, z, x1, y1, z);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const own = region[index];
      // The far side of the window is not a boundary: the window stops
      // there, the world does not, and a rectangle drawn round the whole
      // map is not something anybody planned.
      // Two cells that differ cannot both be 0, so "differs" is already
      // "one of them is owned" and needs no second test.
      if (x + 1 < width && region[index + 1] !== own) {
        push(x + 1, y, x + 1, y + 1, index, index + 1);
      }
      if (y + 1 < height && region[index + width] !== own) {
        push(x, y + 1, x + 1, y + 1, index, index + width);
      }
    }
  }
  return new Float32Array(segments);
}
