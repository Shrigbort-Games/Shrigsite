# Living World Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A live, rotatable voxel planet on `/` whose geology, climate, ice, sea level and life evolve over time, with a timescale control.

**Architecture:** A module Web Worker steps a cube-sphere sim and posts a packed RGBA float atlas; a WebGL2 full-screen pass raymarches a voxel shell from that atlas. See `docs/plans/2026-12-12-living-world-design.md`.

**Tech Stack:** Plain ES modules, WebGL2, `node --test` for sim tests. No build, no deps.

Dev: `node tools/dev-server.mjs` → http://localhost:5173 (live reload).

---

### Task 1: Cube-sphere grid (`world/sim/grid.js`)
- Face/coord ↔ unit direction, neighbour table (4-neighbours across face seams), `sample(field, dir)` bilinear.
- Test `world/test/grid.test.js`: dir round-trips; every cell has 4 distinct neighbours; neighbour of neighbour includes self.
- Run `node --test world/test/` → pass. Commit.

### Task 2: World state + plates (`world/sim/plates.js`)
- Seeded RNG; Voronoi plates (8–12) with Euler poles; initial crust (continental/oceanic).
- `stepPlates(state)`: semi-Lagrangian advection, convergence uplift, divergence ridge.
- Test: after 200 steps elevations finite and bounded; plate ids all present.
- Commit.

### Task 3: Erosion, climate, ice, sea level, life, biome (`world/sim/surface.js`, `world/sim/biome.js`)
- Erosion diffusion; temperature (lat, elevation, orbital cycle); moisture (ocean distance along wind bands, rain shadow); ice accumulate/melt; sea level from ice volume; vegetation CA; biome table from AOS2 Whittaker families.
- Guard-rail: land fraction 25–45% via sea level bias.
- Test: land fraction stays in band over 500 steps; more ice → lower sea level; biome samples.
- Commit.

### Task 4: Worker + atlas packing (`world/sim.worker.js`)
- Messages: `init{seed,N}`, `speed{stepsPerSec}`; posts `{atlas, year}` transfer.
- Atlas: 3×2 faces, RGBA32F: R elevation-vs-sea, G temperature, B moisture, A ice/veg packed → use two textures (A: elev, temp, moist, ice; B: veg, biome, plate, cloud).
- Commit.

### Task 5: Renderer (`world/render.js`, `world/shaders.js`)
- WebGL2 fullscreen triangle; textures from atlas; camera orbit uniform.
- Shader: ray-sphere shell, voxel DDA, face shading, water sphere, clouds, atmosphere.
- Blend prev/current atlas.
- Manual check in browser.
- Commit.

### Task 6: Page glue + timescale + hero (`world/main.js`, `index.html`)
- Canvas in header; drag/touch rotate with inertia; auto-spin.
- Timescale: pause, 1×, 4×, 16×, 64×; year readout.
- Quality tiers, IntersectionObserver, visibility pause, reduced motion, WebGL2 fallback poster.
- Manual check desktop + phone over LAN. Commit.

### Task 7: Polish & verify
- `?debug` frame-time overlay; tune palette/lighting; run tests; check payload size.
- Commit.
