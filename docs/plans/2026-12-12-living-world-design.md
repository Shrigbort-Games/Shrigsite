# Living World — Design

A voxel planet on the studio home page that grows its own history: plates drift,
mountains rise and wear down, ice ages come and go, sea level follows the ice,
and life spreads where the climate allows. Idea: the geology-first world of
Stephenson's *Reamde*. Every visit grows a different world.

## Decisions
- Live sim in the visitor's browser (not baked).
- Raymarched voxel shell renderer (millions of apparent voxels, cost per pixel).
- Full-colour hero on `/`, drag to rotate, auto-spin.
- Timescale control: pause, and speeds from slow to very fast.
- No build step, no dependencies, no WASM (JS sim is fast enough at this size).
  Static files only; `vercel.json` unchanged.

## Files
```
world/main.js        page glue: canvas, drag/rotate, timescale UI, worker, quality tiers
world/render.js      WebGL2 full-screen quad, uploads sim atlas, draws
world/shaders.js     GLSL: voxel shell DDA, water, clouds, atmosphere
world/sim.worker.js  the simulation (module worker)
world/sim/*.js       plates, erosion, climate, ice, life, biomes (pure functions)
tools/dev-server.mjs live-reload local server
```

## Simulation (worker)
Cube-sphere grid, 6 faces × N×N (N=96 default, 64 on low tier). Per cell:
elevation, crust thickness, plate id, temperature, moisture, ice, vegetation.

Per step:
1. **Plates** — 8–12 plates, each an Euler-pole rotation. Semi-Lagrangian
   advection: each cell samples its source position rotated back by its plate.
   Convergence → uplift (mountains, subduction trenches); divergence → new low
   oceanic crust (ridges). Occasional rift/merge keeps the supercontinent cycle.
2. **Erosion** — thermal slump + diffusion toward neighbours, sediment to lows.
3. **Climate** — temperature from latitude, elevation, and a global orbital
   cycle (ice ages); moisture from ocean proximity carried along latitude wind
   bands, rain shadow behind mountains.
4. **Ice / sea level** — ice accumulates below freezing, melts above; sea level
   = base − k·ice volume.
5. **Life** — vegetation spreads/dies by neighbour rule weighted by climate
   suitability. Biome from AOS2's Whittaker temperature/moisture table and
   palette (`AOS2/engine/src/biome.rs`, `palettes.rs`).
6. **Guard-rails** — land fraction held to 25–45%, elevation bounded, stalled
   plates re-kicked.

Fields are packed into a 3×2 face atlas (RGBA float32) and transferred
(zero-copy) to the page each step.

## Timescale
Clock reads in years ("2.31 billion years"). Speeds: pause, 1×, 4×, 16×, 64×
(steps per second scale; the worker runs several steps per post at high speed).
Geology ≈ 1 Myr/step; the climate cycle is compressed so ice ages are visible
within a minute at 1×.

## Renderer
- One full-screen triangle, WebGL2. Ray–sphere into the shell [R, R+H].
- 3D DDA through a Cartesian voxel grid limited to the shell; a voxel is solid
  if its centre radius < R + height(dir), height from the atlas plus fine
  detail noise. Face normal from the DDA step axis; biome colour, snow/ice,
  simple AO from neighbour height, sun lighting.
- Water: sphere at sea level, depth-tinted, specular.
- Clouds: noise shell advected by latitude wind bands, lit; storms where
  moisture is high. Atmosphere rim glow.
- Renderer blends the previous and current atlas for smooth change.
- Quality tiers by frame time: render scale, voxel size, step cap.
- Pauses off-screen (IntersectionObserver) and on hidden tab;
  `prefers-reduced-motion` slows it. No WebGL2 → `assets/world-poster.jpg`.

## Budget
~50 KB gz JS, 60 fps on a mid phone at tier "low", sim step ≤ 3 ms.

## Testing
- Node unit tests for sim modules (`node --test`): land fraction stays in band,
  plate advection conserves area roughly, ice ↔ sea level relation, biome
  lookup matches AOS2 table on sample points.
- Manual: local live-reload server, desktop + phone (LAN) check, frame time
  readout in a `?debug` overlay.
