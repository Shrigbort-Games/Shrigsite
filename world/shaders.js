// GLSL for the voxel planet. One full-screen triangle; every pixel traces a
// ray into a thin shell of cubes around a unit sphere. The cubes are on a
// Cartesian grid (size uVox); a cube is solid if its centre lies below the
// terrain surface read from the simulation atlas. Cost scales with pixels,
// not with the number of cubes.

export const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uA0, uA1, uB0, uB1; // previous / current sim atlases
uniform sampler2D uC0, uC1;           // crust birth position + mountain building
uniform sampler2D uD0, uD1;           // plate view: plate tint rgb + tectonic heat
uniform float uPlates;                // 1 = show the plate heat map
uniform sampler3D uNoise;
uniform float uMix, uN, uVox, uMaxR, uTime, uAspect, uZoom, uMono;
uniform float uLandTop; // 95th-percentile land height now: the top of the colour scale
uniform int uSteps;
uniform mat3 uInvRot;   // view -> planet
uniform vec3 uSun;      // planet space
uniform vec2 uOffset;   // planet centre on screen (NDC)
// Missile strikes (strike.js): up to NC craters and NM missiles at once.
uniform vec4 uCrA[6];   // crater: impact direction xyz, depth (0 = none)
uniform vec4 uCrB[6];   // crater shape: squash axis * amount, seed
uniform vec4 uCrC[6];   // scaffold top radius, refill front radius, scaffold alpha, rim strength
uniform float uCrD[6];  // seconds since its last impact (< 0: blast over; <= -10: a laser trench of -10-uCrD path points)
uniform vec4 uBlastP[6]; // where that impact actually hit (a crater's centre drifts as it's re-hit)
uniform vec4 uMisA[8];  // missile: position xyz, alpha
uniform vec4 uMisB[8];  // missile: where it was a moment ago; w its spin seed
uniform vec4 uWk[48];   // workers: xyz, alpha
uniform vec4 uWkT[48];  // where the strut each worker is laying began, 1 while laying
uniform vec4 uHole[48]; // each worker's hatch: direction xyz, how open
uniform float uClock;   // strike clock (stops when paused)
uniform vec4 uLaserA;   // laser beam from (planet space), intensity
uniform vec4 uLaserB;   // laser beam to (well into the rock: depth-tested), width
uniform vec4 uLaserC;   // where the beam meets the ground
uniform sampler2D uScafH; // how high the crew has built the scaffold, per lattice column (24×24 per crater, NEAREST);
                          // rows 24-26: each trench's path, 6 points (direction xyz, depth) per row
const float TRENCH_W = 0.07; // strike.js TW
uniform float uPix;     // NDC units per pixel

const float PI = 3.14159265;
const float LAND_BASE = 0.0035;  // first block above the waterline
const float KM = 0.0062;         // radius per km of height (exaggerated)
const float ICE_KM = 0.004;
const float TERRAIN_TOP = 1.105;   // highest any ground reaches (render.js maxR)

// Cube-sphere face lookup, mirroring world/sim/grid.js.
vec2 atlasUV(vec3 d) {
  vec3 a = abs(d);
  vec3 n, U, V; float f;
  if (a.x >= a.y && a.x >= a.z) {
    if (d.x > 0.0) { f = 0.0; n = vec3(1,0,0); U = vec3(0,0,-1); V = vec3(0,1,0); }
    else           { f = 1.0; n = vec3(-1,0,0); U = vec3(0,0,1); V = vec3(0,1,0); }
  } else if (a.y >= a.z) {
    if (d.y > 0.0) { f = 2.0; n = vec3(0,1,0); U = vec3(1,0,0); V = vec3(0,0,-1); }
    else           { f = 3.0; n = vec3(0,-1,0); U = vec3(1,0,0); V = vec3(0,0,1); }
  } else {
    if (d.z > 0.0) { f = 4.0; n = vec3(0,0,1); U = vec3(1,0,0); V = vec3(0,1,0); }
    else           { f = 5.0; n = vec3(0,0,-1); U = vec3(-1,0,0); V = vec3(0,1,0); }
  }
  float dn = dot(d, n);
  vec2 uv = atan(vec2(dot(d, U), dot(d, V)) / dn) * (4.0 / PI);
  // Each face is (N+2)² with a one-texel border from its neighbours, so
  // filtering runs smoothly across cube seams.
  float P = uN + 2.0;
  vec2 cell = (uv * 0.5 + 0.5) * uN + 1.0;
  vec2 org = vec2(mod(f, 3.0), floor(f / 3.0)) * P;
  return (org + cell) / vec2(3.0 * P, 2.0 * P);
}

vec4 simA(vec2 uv) { return mix(texture(uA0, uv), texture(uA1, uv), uMix); }
vec4 simB(vec2 uv) { return mix(texture(uB0, uv), texture(uB1, uv), uMix); }
vec4 simC(vec2 uv) { return mix(texture(uC0, uv), texture(uC1, uv), uMix); }
vec4 simD(vec2 uv) { return mix(texture(uD0, uv), texture(uD1, uv), uMix); }

// Plate view: each plate a muted tint, boundaries and young mountain belts
// glowing on a heat ramp (deep violet -> magenta -> orange -> pale yellow).
vec3 heatRamp(float t) {
  vec3 c0 = vec3(0.06, 0.02, 0.14), c1 = vec3(0.6, 0.06, 0.38), c2 = vec3(1.0, 0.42, 0.06), c3 = vec3(1.0, 0.95, 0.55);
  return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
}
// The boundaries themselves are drawn as lava chasms (rift()), so the plate
// colour keeps only a faint warmth over the hot belts.
vec3 plateColour(vec4 D) {
  return mix(D.rgb, heatRamp(D.a) * 0.7, 0.3 * smoothstep(0.3, 0.9, D.a));
}

float noise(vec3 p) { return texture(uNoise, p).r; }

// ---- Missile strikes ----------------------------------------------------
const float CORE_R = 0.34;  // strike.js CORE_R
const float SCAF = 0.04;    // scaffold lattice spacing
const int NC = 6, NM = 8, NW = 48; // strike.js NC, NM, NW

int gMask = 0; // craters this pixel's ray passes near (bit per crater)
float gCover = 0.0; // how much of this pixel fx() covers with something solid (a bomb)
float gVx = 0.0;    // voxel size the march was using where it stopped (coarser deep in a crater)

// Crater i's tangent frame, as strike.js frame3 builds it.
void craterFrame(vec3 P, out vec3 T1, out vec3 T2) {
  T1 = normalize(cross(P, abs(P.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  T2 = cross(P, T1);
}

// Width of a crater's mouth for its depth (strike.js craterW).
float craterW(float depth) { float x = clamp(depth / 0.7, 0.0, 1.0); return 0.16 + 0.16 * x * x * (3.0 - 2.0 * x); }
// The refill front is ragged and boils a little, so blocks come back in
// organic clumps rather than as one rising shell; scaled to the hole.
float fillNoise(vec3 c, float depth) {
  float k = clamp(depth * 2.5, 0.25, 1.0);
  // One broad, slow octave only: a smooth surface never leaves a lone
  // block standing (or a lone hole) where it crosses the voxel grid.
  return (noise(c * 2.2 + vec3(0.0, uClock * 0.02, 0.0)) - 0.5) * 0.07 * k;
}
// A crater is a paraboloid bowl round its impact axis, made ragged: squashed
// into an oval along a random axis, its outline lobed and its floor uneven,
// so no two blasts leave the same hole. > 0 inside (roughly the distance
// to its wall).
// The laser's trench: the same paraboloid profile as a crater, swept along
// its path, each stretch as deep as the beam lingered there.
vec4 pathPt(int i, int k) {
  ivec2 t = ivec2(i * 24 + (k % 6) * 4, 24 + k / 6);
  return vec4(texelFetch(uScafH, t, 0).r, texelFetch(uScafH, t + ivec2(1, 0), 0).r,
              texelFetch(uScafH, t + ivec2(2, 0), 0).r, texelFetch(uScafH, t + ivec2(3, 0), 0).r);
}
float trenchEdge(vec3 c, int i) {
  float r = length(c);
  vec3 dn = c / max(r, 1e-4);
  float W = TRENCH_W;
  int n = int(-10.0 - uCrD[i]);
  float best = -9.0;
  vec4 B = pathPt(i, 0);
  for (int k = 0; k < 15; k++) {
    if (k >= max(n - 1, 1)) break;
    vec4 A = B;
    B = pathPt(i, min(k + 1, n - 1));
    vec3 e = B.xyz - A.xyz;
    float s = clamp(dot(dn - A.xyz, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
    float dist = length(dn - A.xyz - e * s) * r;
    float depth = mix(A.w, B.w, s), bottom = 1.0 - depth;
    float rad = W * sqrt(clamp((r - bottom) / depth, 0.0, 1.6));
    best = max(best, rad - dist - max(bottom - r, 0.0));
  }
  return best + (noise(c * 6.0) - 0.5) * 0.008;
}
bool isTrench(int i) { return uCrD[i] <= -10.0; }
// Width of hole i at the surface.
float holeW(int i) { return isTrench(i) ? TRENCH_W : craterW(uCrA[i].w); }

float biteEdge(vec3 c, int i) {
  if (isTrench(i)) return trenchEdge(c, i);
  vec4 A = uCrA[i], B = uCrB[i];
  float depth = A.w;
  float al = dot(c, A.xyz);
  vec3 v = c - A.xyz * al;
  float sq = length(B.xyz);
  vec3 ax = B.xyz / max(sq, 1e-4);
  v -= ax * dot(v, ax) * (1.0 - 1.0 / max(sq, 0.3)); // stretched along ax
  vec3 dn = c / max(length(c), 1e-4);
  float lobes = 0.7 + 0.6 * noise(dn * 4.0 + B.w);
  float dd = depth * (0.8 + 0.4 * noise(dn * 3.5 + B.w * 1.7)), bottom = 1.0 - dd;
  float rad = craterW(depth) * lobes * sqrt(clamp((al - bottom) / dd, 0.0, 1.6));
  return rad - length(v) - max(bottom - al, 0.0) + (noise(c * 6.0 + B.w) - 0.5) * 0.008;
}
// Bounding sphere of crater i, rim and scorch included, for the ray tests.
vec4 biteBound(int i) {
  if (isTrench(i)) return uCrB[i]; // strike.js works it out
  float depth = uCrA[i].w, W = craterW(depth);
  return vec4(uCrA[i].xyz * (1.0 - depth * 0.5 + 0.03), length(vec2(depth * 0.5 + 0.1, W * 2.6)) + 0.03);
}
// > 0 where the ground at c (radius r) is blown away and not yet refilled,
// and which crater did it.
float craterIn(vec3 c, float r, out int which) {
  float best = -1.0; which = -1;
  for (int i = 0; i < NC; i++) {
    if ((gMask & (1 << i)) == 0) continue;
    float e = min(biteEdge(c, i), r - (uCrC[i].y + fillNoise(c, uCrA[i].w)));
    if (e > best) { best = e; which = i; }
  }
  return best;
}
float craterIn(vec3 c, float r) { int w; return craterIn(c, r, w); }
// Both at once for the march: how open the ground is (craterIn) and how
// near any crater's bowl (biteAny), sharing the bowl test.
float craterBoth(vec3 c, float r, out float bite) {
  float best = -1.0; bite = -9.0;
  for (int i = 0; i < NC; i++) {
    if ((gMask & (1 << i)) == 0) continue;
    float b = biteEdge(c, i);
    bite = max(bite, b);
    if (b <= best) continue; // can't beat it
    best = max(best, min(b, r - (uCrC[i].y + fillNoise(c, uCrA[i].w))));
  }
  return best;
}
// The crater whose bowl c lies deepest in, and how deep.
float biteAny(vec3 c, out int which) {
  float best = -9.0; which = 0;
  for (int i = 0; i < NC; i++) {
    if ((gMask & (1 << i)) == 0) continue;
    float e = biteEdge(c, i);
    if (e > best) { best = e; which = i; }
  }
  return best;
}

// Where the plate boundaries run: 1 on a boundary, falling to 0 about one
// sim cell away. The plate tint changes across a boundary, so the tint's
// difference over half a cell, against its difference over a cell and a
// half, gives a sharp tent centred on the line. A little noise warp keeps it
// off the grid. heat: how hard the plates there are grinding (D.a).
float rift(vec3 d, out float heat) {
  heat = simD(atlasUV(d)).a;
  if (heat < 0.18) return 0.0; // far from any boundary
  float cellA = 1.5708 / uN;
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(d, t1);
  vec3 w = vec3(noise(d * 2.3), noise(d * 2.3 + 7.1), noise(d * 2.3 + 13.7)) - 0.5;
  w += (vec3(noise(d * 9.0 + 3.3), noise(d * 9.0 + 5.9), noise(d * 9.0 + 1.7)) - 0.5) * 0.35;
  vec3 q = normalize(d + w * cellA * 1.4);
  float e1 = cellA * 0.5, e2 = cellA * 1.5;
  vec3 a1 = simD(atlasUV(normalize(q + t1 * e2))).rgb - simD(atlasUV(normalize(q - t1 * e2))).rgb;
  vec3 b1 = simD(atlasUV(normalize(q + t2 * e2))).rgb - simD(atlasUV(normalize(q - t2 * e2))).rgb;
  float g2 = length(vec2(length(a1), length(b1)));
  if (g2 < 0.004) return 0.0; // one plate all round (the ratio below is contrast-free)
  vec3 a0 = simD(atlasUV(normalize(q + t1 * e1))).rgb - simD(atlasUV(normalize(q - t1 * e1))).rgb;
  vec3 b0 = simD(atlasUV(normalize(q + t2 * e1))).rgb - simD(atlasUV(normalize(q - t2 * e1))).rgb;
  float g1 = length(vec2(length(a0), length(b0)));
  return clamp(g1 / g2, 0.0, 1.0);
}
const float RIFT_CORE = 0.8;   // inside this the ground opens down to the lava

// Terrain radius in direction d (unit). Below sea level returns < 1.
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// Distance to the nearest scattered point (cellular noise), 2×2×2 cells.
float cells(vec3 p) {
  vec3 b = floor(p - 0.5);
  float m = 9.0;
  for (int i = 0; i < 8; i++) {
    vec3 c = b + vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2));
    vec3 o = c + 0.15 + 0.7 * hash33(c);
    vec3 v = o - p;
    m = min(m, dot(v, v));
  }
  return sqrt(m);
}

// Terrain radius in direction d (unit). Below sea level returns < 1.
float terrainR(vec3 d, out vec4 A) {
  vec2 uv = atlasUV(d);
  A = simA(uv);
  // Terrain detail is laid out on the crust, not the globe: o is where this
  // crust was born, so ranges and coasts travel with their continent.
  vec4 Cr = simC(uv);
  vec3 o = normalize(Cr.xyz + d * 1e-4);
  float oro = Cr.w;
  // Fractal coastline: the sim's coast is a few hundred km wide per cell,
  // so roughen where land meets water below that scale.
  float h = A.r + (noise(o * 0.55) - 0.5) * 0.9 + (noise(o * 1.6) - 0.5) * 0.45;
  if (h <= 0.0) {
    // Floating ice: shelves and pack ice stand as blocks above the sea,
    // thickest at the core, ragged at the edge.
    float pack = A.a - 0.08 + (noise(d * 2.0 + 5.0) - 0.5) * 0.25;
    if (pack > 0.0) return 1.0 + 0.0015 + pack * 0.009;
    return 1.0 + h * 0.002 - 0.01;
  }
  float relief = smoothstep(0.0, 0.5, h);

  // Regions: a slow field gives each part of a continent its own character,
  // from flat plains to broken highlands.
  float region = noise(o * 0.22 + 40.0);
  // Plate collisions leave the land around them broken and high.
  float rugged = mix(0.35, 1.9, smoothstep(0.25, 0.8, region)) + 1.4 * oro;
  float hills = ((noise(o * 0.8 + 7.0) - 0.35) * 0.018 + (noise(o * 2.4) - 0.5) * 0.007) * rugged;

  // Ridged mountain belts: strongest where the sim has raised the crust,
  // plus old worn ranges scattered across every continent.
  float ridge = 1.0 - abs(2.0 * noise(o * 0.9 + 3.0) - 1.0);
  ridge = ridge * ridge * ridge * (0.7 + 0.3 * noise(o * 2.8 + 1.0));
  float belt = smoothstep(0.35, 1.6, h) + 0.45 * smoothstep(0.55, 0.72, noise(o * 0.3 + 11.0)) + 1.2 * oro;
  float peaks = ridge * min(belt, 1.3) * 0.06;

  // Plains: broad stretches where the hills and peaks lie down flat.
  float plain = smoothstep(0.5, 0.36, noise(o * 0.26 + 60.0));
  hills *= 1.0 - 0.75 * plain;
  peaks *= 1.0 - 0.85 * plain;
  float lift = max(hills, -0.002) * relief + peaks * relief;

  // Mesa country: the ground breaks into flat-topped steps.
  float mesa = smoothstep(0.62, 0.7, noise(o * 0.35 + 33.0));
  if (mesa > 0.0) {
    float step = 0.0075;
    lift = mix(lift, floor((lift + 0.01) / step) * step, mesa);
  }

  // Deserts get dune fields; forests a lumpy canopy of trees.
  float t = A.g, m = A.b;
  float desert = smoothstep(0.45, 0.6, t) * smoothstep(0.32, 0.18, m);
  if (desert > 0.0) {
    float w = dot(o, vec3(0.6, 0.2, 0.77)) * 260.0 + noise(o * 3.0) * 9.0;
    float dune = 0.5 + 0.5 * sin(w);
    lift += dune * dune * 0.0035 * desert;
  }
  float forest = smoothstep(0.42, 0.6, m) * smoothstep(0.25, 0.4, t) * relief;
  if (forest > 0.0) lift += (noise(o * 11.0) - 0.35) * 0.0045 * forest;

  // Pitted ground: rare small regions riddled with clusters of round holes
  // (sinkholes, collapsed karst).
  float pitted = smoothstep(0.74, 0.8, noise(o * 0.6 + 21.0)) * relief;
  if (pitted > 0.0) {
    float c = cells(o * 85.0);
    float pit = 1.0 - smoothstep(0.18, 0.34, c);
    float rim = smoothstep(0.3, 0.38, c) * (1.0 - smoothstep(0.38, 0.5, c));
    lift += (rim * 0.002 - pit * 0.009) * pitted;
  }

  float r = 1.0 + LAND_BASE + h * KM * 1.4 + lift + A.a * ICE_KM;
  // The tallest ranges are squeezed under a ceiling (TERRAIN_TOP), so no
  // peak ever stands out of the atmosphere.
  const float KNEE = 1.075;
  if (r > KNEE) r = KNEE + (TERRAIN_TOP - KNEE) * tanh((r - KNEE) / (TERRAIN_TOP - KNEE));
  return r;
}

// The plate view cuts every boundary into a chasm: a narrow slot down to a
// lava floor at sea level, between raised lips of dark crust (on land and
// sea alike, so ocean rifts stand as ridges).
float surfaceR(vec3 d, out vec4 A) {
  float r = terrainR(d, A);
  for (int i = 0; i < NC; i++) {
    // Ejecta thrown up into a ragged ring just outside each crater's lip.
    if ((gMask & (1 << i)) == 0 || uCrC[i].w <= 0.0) continue;
    float W = holeW(i);
    if (!isTrench(i) && dot(d, uCrA[i].xyz) < cos(W * 1.6 + 0.05)) continue; // well clear of this one
    float x = -biteEdge(d, i) / (W * 0.5);
    if (x > -0.3 && x < 1.0) r += uCrC[i].w * 0.05 * W * smoothstep(-0.3, 0.05, x) * (1.0 - smoothstep(0.05, 1.0, x)) * (0.7 + 0.6 * noise(d * 4.0));
  }
  if (uPlates < 0.5) return r;
  float heat, p = rift(d, heat);
  if (p <= 0.0) return r;
  if (p > RIFT_CORE) return min(r, 0.995);
  float lip = smoothstep(0.15, 0.65, p) * (0.0025 + 0.0065 * heat);
  if (r > 1.0) return r + lip;
  return lip > 0.0012 ? 1.0 + LAND_BASE + lip : r;
}

vec2 sphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd), c = dot(ro, ro) - r * r, h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

float hash3(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

vec3 sunLight(vec3 n, vec3 up) {
  float l = max(dot(up, uSun), 0.0) * 1.05;
  float day = smoothstep(-0.25, 0.25, dot(up, uSun));
  return vec3(1.0, 0.96, 0.88) * l + vec3(0.12, 0.16, 0.26) * (0.35 + 0.65 * day);
}

// Monochrome phosphor, after Age of Shrigbort 2's green (#5dffa6) nudged
// toward blue (#57f7bd), highlights
// #d6ffdc, black #000801).
vec3 phosphor(vec3 c) {
  float L = dot(c, vec3(0.30, 0.55, 0.15));
  // Soft shoulder: bright sand and ice roll off instead of clipping white.
  L = max(L, 0.0);
  L = pow(1.3 * L / (1.0 + 0.45 * L), 0.85);
  vec3 g = vec3(0.0, 0.03, 0.018) + vec3(0.34, 0.97, 0.74) * smoothstep(0.0, 1.0, L * 0.85 + 0.03);
  return mix(g, vec3(0.83, 1.0, 0.92), smoothstep(0.9, 1.2, L));
}

// Final grade: real colour washed with the phosphor green; uMono (the page's
// slider) sets how far toward pure aquamarine monochrome it goes.
vec3 grade(vec3 c) {
  vec3 tone = c * 1.25 / (1.0 + 0.35 * c);
  float l = dot(tone, vec3(0.3, 0.55, 0.15));
  tone = max(mix(vec3(l), tone, 1.35), 0.0); // a touch more saturation
  return mix(pow(tone, vec3(0.9)), phosphor(c), uMono) + vec3(0.0, 0.01, 0.006) * uMono;
}

// Space must be the page's own #000: the grade's green floor fades out as
// the light goes to nothing, so the canvas has no visible edge.
vec3 gradeOut(vec3 c) {
  vec3 floor0 = grade(vec3(0.0));
  float k = smoothstep(0.0, 0.04, dot(max(c, 0.0), vec3(1.0)));
  return max(grade(c) - floor0 * (1.0 - k), 0.0);
}

// ---- Vector style -------------------------------------------------------
// The planet is drawn like a 70s vector display: a near-black solid body,
// height contours running through the spectrum, faint cyan block edges for
// volume, a bright coastline.

// Deep sea blue -> teal -> green -> yellow -> orange -> red peaks.
vec3 spectrum(float t) {
  const vec3 s0 = vec3(0.16, 0.32, 1.0), s1 = vec3(0.05, 0.85, 0.85), s2 = vec3(0.3, 1.0, 0.35),
             s3 = vec3(1.0, 0.92, 0.2), s4 = vec3(1.0, 0.5, 0.08), s5 = vec3(1.0, 0.14, 0.12);
  t = clamp(t, 0.0, 1.0) * 5.0;
  return t < 1.0 ? mix(s0, s1, t) : t < 2.0 ? mix(s1, s2, t - 1.0) : t < 3.0 ? mix(s2, s3, t - 2.0)
       : t < 4.0 ? mix(s3, s4, t - 3.0) : mix(s4, s5, t - 4.0);
}

// The height field the land contours trace: the sim's height, lightly
// blurred so the coarse grid's bilinear kinks round off, plus a gentle
// large-scale wobble. Kept free of the crust-origin noise the terrain uses:
// that jumps across plate boundaries and tangled the lines there.
float contourH(vec3 d) {
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(d, t1);
  float e = 0.9 / uN; // about half a sim cell, in radians
  float h = simA(atlasUV(d)).r * 0.4
          + (simA(atlasUV(normalize(d + t1 * e))).r + simA(atlasUV(normalize(d - t1 * e))).r
           + simA(atlasUV(normalize(d + t2 * e))).r + simA(atlasUV(normalize(d - t2 * e))).r) * 0.15;
  // Wobble in a few octaves, on the globe (steady across plate seams).
  return h + (noise(d * 0.55 + 21.0) - 0.5) * 0.8 + (noise(d * 1.6 + 5.0) - 0.5) * 0.45
           + (noise(d * 4.2 + 9.0) - 0.5) * 0.18;
}

// An isoline of v every spacing, about widthPx pixels wide, with a soft
// halo so lines glow a little like phosphor.
float isoLine(float v, float spacing, float widthPx) {
  float x = v / spacing;
  float fw = max(fwidth(x), 1e-5);
  // Lines closer than ~2-3 px fade out rather than moire; a gradual fade, as
  // a hard cutoff chopped dense slopes into flickering dashes.
  float keep = 1.0 - smoothstep(0.28, 0.5, fw);
  if (keep <= 0.0) return 0.0;
  float d = abs(fract(x + 0.5) - 0.5) / fw;
  return (1.0 - smoothstep(widthPx * 0.5, widthPx * 0.5 + 1.0, d) + 0.04 * exp(-d / 2.0)) * keep;
}

// Lines on the cube face the ray entered: the voxel edges.
float blockEdge(vec3 hp, vec3 n) {
  float vx = gVx > 0.0 ? gVx : uVox;
  vec3 fv = fract(hp / vx), ev = min(fv, 1.0 - fv), an = abs(n);
  float eMin = an.x > 0.5 ? min(ev.y, ev.z) : an.y > 0.5 ? min(ev.x, ev.z) : min(ev.x, ev.y);
  float pxV = length(fwidth(hp / vx));
  return (1.0 - smoothstep(pxV * 0.5, pxV * 1.5, eMin)) * (1.0 - smoothstep(0.12, 0.4, pxV));
}

// The crater's walls: the planet in cross-section. Strata run round the
// globe as glowing rings, cooler crust giving way to hotter mantle the
// deeper they go, lit from below by the core.
vec3 wallShade(vec3 c, vec3 n, vec3 hp, int i) {
  float r = length(c);
  float dep = clamp((1.0 - r) / (1.0 - CORE_R), 0.0, 1.0);
  vec3 lc = heatRamp(0.22 + 0.78 * dep);
  float rs = r + (noise(c * 9.0) - 0.5) * 0.014;
  float strata = isoLine(rs, 0.03, 1.0);
  float major = isoLine(rs, 0.12, 1.6);
  float diff = clamp((dot(n, uSun) + 0.45) / 1.45, 0.0, 1.0);
  float coreLit = max(dot(n, -c / r), 0.0) * dep * dep;
  vec3 col = vec3(0.03, 0.025, 0.035) * (0.4 + 0.6 * diff) + lc * (0.04 + 0.3 * coreLit + 0.12 * dep * dep * dep);
  col += lc * max(strata * 0.18, major * 0.5) + vec3(0.25, 0.85, 1.0) * blockEdge(hp, n) * 0.1;
  // Freshly laid blocks flash white-cyan and cool.
  if (i >= 0 && uCrC[i].y > 0.0 && biteEdge(c, i) > 0.0) {
    // Each new block lights up with a bright outline, then cools.
    float fresh = 1.0 - smoothstep(0.0, 0.05, uCrC[i].y + fillNoise(c, uCrA[i].w) - r);
    float pop = pow(fresh, 3.0);
    col = mix(col, vec3(0.015, 0.03, 0.04), 0.5 * (1.0 - fresh))
        + vec3(0.4, 1.0, 1.0) * (blockEdge(hp, n) * fresh * 0.9 + pop * 0.12);
  }
  return col;
}

// The core: a solid sphere of phosphor aquamarine (the page's #57f7bd),
// its surface a digital grid of cells that flicker and shift like data,
// with a scan band sweeping over it and a white-hot limb.
vec3 coreShade(vec3 ro, vec3 rd, vec2 tc, float rc) {
  float T = uClock;
  const vec3 AQ = vec3(0.34, 0.97, 0.74), AQ_HI = vec3(0.83, 1.0, 0.92), AQ_LO = vec3(0.03, 0.22, 0.16);
  vec3 n = normalize(ro + rd * tc.x);
  // Slowly turning, so the grid drifts.
  float a = T * 0.15, ca = cos(a), sa = sin(a);
  vec3 q = vec3(ca * n.x + sa * n.z, n.y, -sa * n.x + ca * n.z);
  float lat = asin(clamp(q.y, -1.0, 1.0)), lon = atan(q.z, q.x);
  // Cells: a lat/long grid, each cell its own level, re-rolled a few times a second.
  vec2 g = vec2(lon / 0.105, lat / 0.105);
  vec2 cell = floor(g);
  float tick = floor(T * 3.0 + hash3(vec3(cell, 7.0)) * 4.0);
  float lvl = hash3(vec3(cell, tick));
  lvl = lvl * lvl;
  vec2 f = fract(g);
  vec2 fw = max(fwidth(g), vec2(1e-3));
  float gap = 1.0 - smoothstep(0.4, 1.2, min(min(f.x, 1.0 - f.x) / fw.x, min(f.y, 1.0 - f.y) / fw.y));
  // Lit from within: brighter toward the middle of the disc, a hot limb.
  float mu = max(dot(n, -rd), 0.0);
  vec3 col = mix(AQ * 0.55, AQ, mu) * (0.7 + 0.3 * sin(T * 2.0));
  col = mix(col, AQ_HI, lvl * 0.45);
  col = mix(col, AQ_LO, gap * 0.6);
  // A scan band sweeping pole to pole.
  float band = exp(-pow((q.y - sin(T * 0.7)) / 0.06, 2.0));
  col += AQ_HI * band * 0.5;
  col += AQ_HI * pow(1.0 - mu, 4.0) * 0.8;
  return col;
}

// The scaffold: a lattice of struts filling the hole, standing wherever the
// crew has raised it (from the floor up to uBuild.x) and below the old ground. Traced as a
// lattice: wherever the ray crosses a lattice plane, a line is drawn where
// that plane's own grid runs. Additive, so it reads as glowing wire.
vec3 scaffold(vec3 ro, vec3 rd, float t0, float t1, int k) {
  vec3 P = uCrA[k].xyz, T1, T2;
  craterFrame(P, T1, T2);
  vec3 acc = vec3(0.0);
  float trans = 1.0; // nearer struts hide those behind, a little
  float pxA = uZoom * uPix / 1.6;
  vec3 stp = sign(rd);
  vec3 tDelta = abs(SCAF / rd);
  vec3 cell = floor((ro + rd * t0) / SCAF);
  vec3 tMax = ((cell + max(stp, 0.0)) * SCAF - ro) / rd;
  for (int i = 0; i < 110; i++) {
    float t; int ax;
    if (tMax.x < tMax.y && tMax.x < tMax.z) { t = tMax.x; tMax.x += tDelta.x; ax = 0; }
    else if (tMax.y < tMax.z)               { t = tMax.y; tMax.y += tDelta.y; ax = 1; }
    else                                    { t = tMax.z; tMax.z += tDelta.z; ax = 2; }
    if (t > t1) break;
    vec3 x = ro + rd * t;
    float r = length(x);
    // Only where the crew has got to: each lattice column is built up to
    // the height in uScafH.
    ivec2 col = ivec2(clamp(floor(vec2(dot(x, T1), dot(x, T2)) / SCAF) + 12.0, 0.0, 23.0));
    float built = texelFetch(uScafH, ivec2(k * 24 + col.x, col.y), 0).r;
    if (r > built || r < CORE_R + 0.01 || biteEdge(x, k) < 0.0) continue;
    if (r < uCrC[k].y + fillNoise(x, uCrA[k].w) + 0.01) continue; // buried by the refill
    float surf = 1.0 + LAND_BASE + max(simA(atlasUV(x / r)).r, 0.0) * KM * 1.4;
    if (r > surf) continue;
    vec2 pp = ax == 0 ? x.yz : ax == 1 ? x.xz : x.xy;
    vec2 g = abs(fract(pp / SCAF + 0.5) - 0.5) * SCAF;
    float px = t * pxA;
    float line = 1.0 - smoothstep(1.2 * px, 2.4 * px, min(g.x, g.y)); // thick struts
    float fresh = exp(-(built - r) * 50.0);
    float depthK = 0.6 + 0.4 * smoothstep(CORE_R, 1.0, r);
    acc += mix(vec3(0.2, 0.75, 1.0), vec3(0.85, 1.0, 1.0), fresh) * line * (0.16 + 0.6 * fresh) * depthK * trans;
    trans *= 1.0 - 0.3 * line;
    if (trans < 0.05) break;
  }
  return acc * uCrC[k].z;
}

// Shock rings sweeping out over the ground from each impact.
vec3 shock(vec3 up) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < NC; i++) {
    float a = uCrD[i];
    if (a < 0.0) continue;
    float ang = acos(clamp(dot(up, normalize(uBlastP[i].xyz)), -1.0, 1.0));
    c += vec3(1.0, 0.75, 0.4) * exp(-pow((ang - a * 1.1) / (0.015 + a * 0.02), 2.0)) * exp(-a * 1.3) * 1.4;
  }
  return c;
}

// The bomb: a dark armoured sphere, spinning as it falls. Plated in
// staggered panels of slightly different tone, some recessed, seams lit
// faintly from inside; rivets at the panel corners, vent slats on a few
// plates, a glowing orange seam round its middle with a chase of running
// lights, and beacons blinking at the poles.
// The bomb's own frame: spinning about a tilted axis. bombRot takes planet
// space into it, bombUnrot back out.
vec3 bombRot(vec3 v, float seed) {
  float a = uClock * 2.4 + seed * 6.0, ca = cos(a), sa = sin(a);
  v = vec3(ca * v.x + sa * v.z, v.y, -sa * v.x + ca * v.z);
  const float ct = cos(0.35), st = sin(0.35);
  return vec3(v.x, ct * v.y - st * v.z, st * v.y + ct * v.z);
}
vec3 bombUnrot(vec3 v, float seed) {
  const float ct = cos(0.35), st = sin(0.35);
  v = vec3(v.x, ct * v.y + st * v.z, -st * v.y + ct * v.z);
  float a = uClock * 2.4 + seed * 6.0, ca = cos(a), sa = sin(a);
  return vec3(ca * v.x - sa * v.z, v.y, sa * v.x + ca * v.z);
}
// Its body: a block with chamfered corners and bevelled edges, so it reads
// as machined armour rather than a ball. Ray (in its frame) against 26
// planes; returns entry t (or -1) and the face normal there.
float bombHit(vec3 ro, vec3 rd, float s, out vec3 nIn) {
  float tIn = -1e9, tOut = 1e9;
  nIn = vec3(0.0, 1.0, 0.0);
  for (int k = 0; k < 26; k++) {
    vec3 n; float d;
    if (k < 6) { n = vec3(0.0); n[k / 2] = (k & 1) == 0 ? 1.0 : -1.0; d = s; }
    else if (k < 14) { int m = k - 6; n = vec3((m & 1) == 0 ? 1.0 : -1.0, (m & 2) == 0 ? 1.0 : -1.0, (m & 4) == 0 ? 1.0 : -1.0) * 0.57735; d = s * 1.3; }
    else {
      int m = k - 14, ax = m / 4; // edges: drop one axis, signs on the other two
      vec2 sg = vec2((m & 1) == 0 ? 1.0 : -1.0, (m & 2) == 0 ? 1.0 : -1.0) * 0.70711;
      n = ax == 0 ? vec3(0.0, sg) : ax == 1 ? vec3(sg.x, 0.0, sg.y) : vec3(sg, 0.0);
      d = s * 1.3;
    }
    float den = dot(n, rd), num = d - dot(n, ro);
    if (abs(den) < 1e-7) { if (num < 0.0) return -1.0; continue; }
    float t = num / den;
    if (den < 0.0) { if (t > tIn) { tIn = t; nIn = n; } }
    else tOut = min(tOut, t);
  }
  return tIn < tOut && tIn > 0.0 ? tIn : -1.0;
}

vec3 bomb(vec3 n, vec3 q, vec3 rd, float seed, float px) {
  float T = uClock;
  float lat = asin(clamp(q.y, -1.0, 1.0)), lon = atan(q.z, q.x);

  // Panels: latitude bands, each split into staggered plates.
  float band = lat / 0.3;
  float row = floor(band);
  float perRow = max(4.0, floor(12.0 * cos((row + 0.5) * 0.3) + 0.5)); // fewer plates near the poles
  float mer = (lon / 6.2832 + 0.5) * perRow + row * 0.5;
  vec2 cell = vec2(floor(mer), row);
  vec2 f = vec2(fract(mer), fract(band));
  float h = hash3(vec3(cell, seed * 13.0));
  float fwB = max(fwidth(band), 1e-3), fwM = max(fwidth(mer), 1e-3);
  vec2 e = vec2((0.5 - abs(f.x - 0.5)) / fwM, (0.5 - abs(f.y - 0.5)) / fwB); // pixels to the plate edge
  float seam = 1.0 - smoothstep(0.5, 1.4, min(e.x, e.y));
  float recess = step(0.72, h); // a few plates sit lower and darker

  // Metal: dark gunmetal, each plate its own tone, brushed along its length.
  vec3 metal = vec3(0.018, 0.02, 0.024) * (0.75 + 0.5 * h) * (1.0 - 0.45 * recess);
  metal *= 0.9 + 0.2 * noise(vec3(mer * 3.0, band * 40.0, seed));
  float diff = max(dot(n, uSun), 0.0);
  vec3 hv = normalize(uSun - rd);
  float rough = mix(40.0, 120.0, h);
  float spec = pow(max(dot(n, hv), 0.0), rough) * (0.5 + 0.5 * (1.0 - recess));
  float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
  vec3 col = metal * (0.4 + 1.1 * diff) + vec3(0.5, 0.48, 0.45) * spec * 0.22 + vec3(0.1, 0.2, 0.28) * fres * 0.1;

  // Seams: dark grooves with a faint hot glow down in them.
  col = mix(col, vec3(0.01), seam * 0.85) + vec3(1.0, 0.35, 0.05) * seam * 0.05;
  // A bevel catching the light along each plate's upper edge.
  col += vec3(0.08) * (1.0 - smoothstep(0.5, 1.6, e.y)) * step(0.5, f.y) * diff * (1.0 - seam) * 0.35;
  // Rivets at the plate corners.
  vec2 rc = min(f, 1.0 - f) / vec2(fwM, fwB);
  float rivet = 1.0 - smoothstep(1.0, 1.8, length(rc - vec2(2.4)));
  col += vec3(0.07, 0.075, 0.08) * rivet * (0.3 + 0.7 * diff);
  // Vent slats on some plates.
  if (h > 0.45 && h < 0.6 && abs(lat) < 1.1) {
    float slat = abs(fract(f.y * 5.0) - 0.5) * 2.0;
    float inPlate = step(0.2, f.x) * step(f.x, 0.8) * step(0.2, f.y) * step(f.y, 0.8);
    col = mix(col, vec3(0.005), inPlate * (1.0 - smoothstep(0.35, 0.6, slat)) * 0.9);
    col += vec3(1.0, 0.4, 0.06) * inPlate * (1.0 - smoothstep(0.2, 0.5, slat)) * 0.08 * (0.6 + 0.4 * sin(T * 5.0 + h * 20.0));
  }

  // The equator: a glowing orange seam, with running lights chasing round it.
  vec3 orange = vec3(1.0, 0.42, 0.06);
  float eq = 1.0 - smoothstep(0.02, 0.045, abs(lat));
  col = mix(col, orange * 0.6, eq * 0.8);
  float slot = floor(lon / 0.524);
  float lamp = (1.0 - smoothstep(0.15, 0.3, abs(fract(lon / 0.524) - 0.5))) * (1.0 - smoothstep(0.05, 0.09, abs(lat)));
  float blink = step(0.55, fract(T * 2.2 - slot * 0.083 + seed));
  col += orange * lamp * (0.15 + 1.8 * blink);
  // Scattered warning pips on a few plates, each on its own beat.
  float pip = (1.0 - smoothstep(0.08, 0.16, length(f - 0.5))) * step(0.9, h);
  col += orange * pip * step(0.6, fract(T * 1.7 + h * 7.0)) * 1.2;
  // Pole beacons.
  col += orange * (1.0 - smoothstep(0.06, 0.12, abs(abs(lat) - 1.45))) * (0.3 + 1.0 * step(0.5, fract(T * 1.3 + seed)));
  return col;
}

// The missiles, the fireballs and the workers, over everything else; tStop
// is where the ray met something solid.
vec3 fx(vec3 ro, vec3 rd, float tStop) {
  vec3 c = vec3(0.0);
  float pxA = uZoom * uPix / 1.6;
  // The orbital laser: a white-hot core in a red-orange sheath, flickering,
  // with a blinding splash where it meets the ground.
  if (uLaserA.w > 0.0) {
    float I = uLaserA.w;
    vec3 a = uLaserA.xyz, ab = uLaserB.xyz - a, w0 = ro - a;
    float bb = dot(rd, ab), cc = dot(ab, ab), dd = dot(rd, w0), ee = dot(ab, w0);
    float den = cc - bb * bb;
    float s = clamp(den > 1e-9 ? (ee - bb * dd) / den : 1.0, 0.0, 1.0);
    vec3 q = a + ab * s;
    float t = dot(q - ro, rd);
    if (t > 0.0 && t < tStop + 0.01) {
      float dist = length(ro + rd * t - q), px = t * pxA;
      float flick = 0.85 + 0.15 * sin(uClock * 60.0 + s * 40.0);
      float taper = mix(0.15, 1.0, s * s); // thin where it leaves us, full where it lands
      float wCore = max(px * 2.0, 0.011 * I * taper), wSheath = max(px * 4.0, 0.035 * I * taper);
      float core = 1.0 - smoothstep(wCore * 0.5, wCore, dist);
      float sheath = exp(-dist / wSheath);
      c += (vec3(1.0, 0.97, 0.9) * core * 1.4 + vec3(1.0, 0.25, 0.08) * sheath * 0.9) * I * flick;
    }
    vec3 P = uLaserC.xyz;
    float tp = dot(P - ro, rd);
    if (tp > 0.0 && tp < tStop + 0.08) {
      float d = length(ro + rd * tp - P), px = tp * pxA;
      float R = 0.045 + 0.012 * sin(uClock * 37.0);
      c += (vec3(1.0, 0.9, 0.7) * exp(-d / (R * 0.4)) + vec3(1.0, 0.4, 0.1) * exp(-d / R) * 0.8) * I;
      // Sparks: a crackle of bright points round the splash.
      vec3 v = (ro + rd * tp - P) * uInvRot;
      vec2 g = floor(v.xy / (px * 3.0));
      float sp = hash3(vec3(g, floor(uClock * 24.0)));
      c += vec3(1.0, 0.7, 0.3) * step(0.985, sp) * exp(-d / (R * 2.0)) * 2.0 * I;
    }
    c += vec3(1.0, 0.5, 0.25) * 0.05 * I; // the whole sky lit a little
  }
  for (int i = 0; i < NM; i++) {
    vec4 M = uMisA[i];
    if (M.w <= 0.0) continue;
    const float BR = 0.014; // bomb radius
    vec3 Mc = M.xyz;
    // A thin orange ion trail.
    vec3 a = uMisB[i].xyz, ab = Mc - a, w0 = ro - a;
    float bb = dot(rd, ab), cc = dot(ab, ab), dd = dot(rd, w0), ee = dot(ab, w0);
    float den = cc - bb * bb;
    float s = clamp(den > 1e-9 ? (ee - bb * dd) / den : 1.0, 0.0, 1.0);
    vec3 q = a + ab * s;
    float t = dot(q - ro, rd);
    if (t > 0.0 && t < tStop) {
      float dist = length(ro + rd * t - q), px = t * pxA;
      float w = max(px * 1.2, BR * 0.35 * s);
      c += vec3(1.0, 0.45, 0.1) * (exp(-dist / w) * 0.5) * s * s * M.w;
    }
    // The bomb itself, and a faint orange halo round it.
    float seed = uMisB[i].w; // each bomb's own, so its spin never jumps
    vec2 tb = sphere(ro - Mc, rd, BR * 1.05);
    float th = -1.0;
    vec3 nL;
    if (tb.x > 0.0 && tb.x < tStop) th = bombHit(bombRot(ro - Mc, seed), bombRot(rd, seed), BR * 0.78, nL);
    if (th > 0.0 && th < tStop) {
      vec3 hl = bombRot(ro - Mc, seed) + bombRot(rd, seed) * th;
      // Solid: it hides the planet and the trail behind it.
      c = bomb(bombUnrot(nL, seed), normalize(hl), rd, seed, th * pxA) * M.w;
      gCover = max(gCover, M.w);
      tStop = min(tStop, th);
    } else {
      float tc = dot(Mc - ro, rd);
      if (tc > 0.0 && tc < tStop) {
        float d = length(ro + rd * tc - Mc);
        float px = tc * pxA;
        c += vec3(1.0, 0.5, 0.15) * exp(-max(d - BR, 0.0) / max(px * 3.0, BR * 0.4)) * 0.25 * M.w;
      }
    }
  }
  for (int i = 0; i < NC; i++) {
    float age = uCrD[i];
    if (age < 0.0) continue;
    vec3 P = uBlastP[i].xyz;
    float R = 0.03 + 0.16 * (1.0 - exp(-age * 4.0));
    float fade = exp(-age * 1.8);
    float tp = dot(P - ro, rd);
    float d = length(ro + rd * tp - P);
    float px = max(tp, 0.1) * pxA;
    float ball = smoothstep(R, 0.0, d);
    c += heatRamp(clamp(1.0 - age * 0.5 - d / R * 0.3, 0.0, 1.0)) * ball * ball * fade * 2.0 * (tp < tStop + R ? 1.0 : 0.25);
    // The fireball's wireframe shell.
    c += vec3(1.0, 0.8, 0.5) * exp(-pow((d - R * 1.15) / (px * 1.5), 2.0)) * fade * 0.8;
    c += vec3(1.0, 0.92, 0.8) * exp(-age * 9.0) * 0.4; // the flash
  }
  // Workers: small solid amber hexagons, stretched tall, crisp-edged and a
  // few pixels across however close you are; hidden by anything solid in
  // front. Each one lays a strut as it goes: a white-hot line from where
  // it started to where it is now.
  for (int i = 0; i < NW; i++) {
    if ((gMask & (1 << (i / 8))) == 0) continue;
    vec4 w = uWk[i];
    if (w.w <= 0.0) continue;
    vec4 T = uWkT[i];
    if (T.w > 0.0) {
      vec3 a = T.xyz, ab = w.xyz - a, w0 = ro - a;
      float bb = dot(rd, ab), cc = dot(ab, ab), dd = dot(rd, w0), ee = dot(ab, w0);
      float den = cc - bb * bb;
      float s = clamp(den > 1e-9 ? (ee - bb * dd) / den : 1.0, 0.0, 1.0);
      vec3 q = a + ab * s;
      float t = dot(q - ro, rd);
      if (t > 0.0 && t < tStop + 0.004) {
        float dist = length(ro + rd * t - q), px = t * pxA;
        float line = 1.0 - smoothstep(1.1 * px, 2.0 * px, dist);
        c += vec3(0.75, 1.0, 1.0) * line * (0.4 + 0.6 * s) * w.w;
      }
    }
    float tw = dot(w.xyz - ro, rd);
    if (tw <= 0.0 || tw > tStop + 0.004) continue;
    vec3 v = (ro + rd * tw - w.xyz) * uInvRot;
    float px = tw * pxA;
    // Hexagon, pointy top and bottom, 1.6 times as tall as wide.
    vec2 h = abs(v.xy) / px;
    h.y /= 1.6;
    float hex = max(h.x * 0.866 + h.y * 0.5, h.y) - 3.2;
    float body = 1.0 - smoothstep(-0.5, 0.5, hex);
    if (body <= 0.0) continue;
    float edge = 1.0 - smoothstep(0.6, 1.4, abs(hex + 1.0)); // a darker outline just inside
    vec3 wc = mix(vec3(1.0, 0.72, 0.18), vec3(0.35, 0.18, 0.02), edge * 0.7);
    wc += vec3(1.0, 0.95, 0.75) * (1.0 - smoothstep(0.5, 1.5, length(vec2(v.x, v.y - 2.0 * px)) / px)) * 0.6; // a lit eye
    // A welding spark while laying.
    wc += vec3(1.0) * T.w * step(0.5, fract(uClock * 9.0 + float(i) * 0.37)) * (1.0 - smoothstep(0.5, 1.5, length(v.xy) / px));
    float k = body * w.w;
    c = c * (1.0 - k) + wc * k;
    gCover = 1.0 - (1.0 - gCover) * (1.0 - k);
  }
  return c;
}

void main() {
  vec2 p = vUv - uOffset;
  p.x *= uAspect;
  vec3 roV = vec3(0.0, 0.0, 3.2);
  vec3 rdV = normalize(vec3(p * uZoom, -1.6));
  vec3 ro = uInvRot * roV, rd = uInvRot * rdV;

  vec3 col = vec3(0.0);
  vec2 tOuter = sphere(ro, rd, 1.152); // past the limb ring and its halo

  // Atmosphere glow around the limb.
  float b = dot(ro, rd);
  vec3 closest = ro - rd * b;
  float dmin = length(closest);
  vec3 limbUp = closest / max(dmin, 1e-4);
  float sunSide = smoothstep(-0.4, 0.6, dot(limbUp, uSun));
  // The glow is the sky beyond the limb: peaks that stand out
  // past the edge block it (added on top, it cut a bright arc across them
  // where the ray's closest approach crosses the surface).
  // Vector style: one thin cyan line just off the surface, a faint halo.
  vec3 glow = dmin > 1.0 ? vec3(0.2, 0.85, 1.0) * (exp(-pow((dmin - 1.018) / 0.0035, 2.0)) * 0.9 + exp(-(dmin - 1.0) / 0.035) * 0.1)
                           * (0.3 + 0.7 * sunSide) : vec3(0.0);

  if (tOuter.x < 0.0) { vec3 f = fx(ro, rd, 1e9); outColor = vec4(gradeOut(glow * (1.0 - gCover) + f), 1.0); return; }

  vec2 tShell = sphere(ro, rd, uMaxR);
  vec2 tSea = sphere(ro, rd, 1.0);
  float tEnd = tSea.x > 0.0 ? tSea.x : tShell.y;
  float seaT = tSea.x;

  // Craters: rays that fall into one go on past the sea level, down the
  // walls, as far as the core.
  float tBexit = -1.0;
  for (int i = 0; i < NC; i++) {
    if (uCrA[i].w <= 0.0) continue;
    vec4 bb = biteBound(i);
    vec2 tb = sphere(ro - bb.xyz, rd, bb.w);
    if (tb.y > 0.0) { gMask |= 1 << i; tBexit = max(tBexit, tb.y); }
  }
  bool crater = gMask != 0;
  vec2 tCore = vec2(-1.0);
  float coreR = CORE_R * (1.0 + 0.02 * sin(uClock * 2.0));
  int steps = uSteps;
  if (crater) {
    if (seaT > 0.0 && craterIn(ro + rd * seaT, 1.0) > 0.0) { seaT = -1.0; tEnd = tBexit + 0.08; }
    tCore = sphere(ro, rd, coreR);
    if (tCore.x > 0.0) tEnd = min(tEnd, tCore.x);
    steps = min(uSteps + 120, 400);
  }

  bool hit = false;
  vec3 hitN = vec3(0.0), hitC = vec3(0.0);
  vec4 hitA = vec4(0.0);
  float hitDepth = 0.0, hitT = 0.0, tLast = 0.0;

  if (tShell.x > 0.0) {
    float t = tShell.x + 1e-4;
    vec3 pos = ro + rd * t;
    vec3 cell = floor(pos / uVox);
    vec3 stp = sign(rd);
    vec3 tDelta = abs(uVox / rd);
    vec3 tMax = ((cell + max(stp, 0.0)) * uVox - ro) / rd;
    vec3 nrm = -stp * vec3(0.0, 0.0, 1.0);
    vec3 lastAxis = vec3(0.0);
    // Inside a crater, once the ray is below the surface, the planet's
    // interior is drawn in blocks three times the size: less busy, and
    // far fewer steps.
    float vx = uVox;
    for (int i = 0; i < 400; i++) {
      tLast = t;
      if (i >= steps || t > tEnd) break;
      vec3 c = (cell + 0.5) * vx;
      float r = length(c);
      if (crater && vx == uVox && r < 0.97) {
        vx = uVox * 3.0;
        pos = ro + rd * t;
        cell = floor(pos / vx);
        tDelta = abs(vx / rd);
        tMax = ((cell + max(stp, 0.0)) * vx - ro) / rd;
        lastAxis = vec3(0.0);
        continue;
      }
      vec4 A = vec4(0.0);
      // Deep inside the planet (only reachable through a crater) the
      // ground is solid wherever the crater isn't: no need for the terrain.
      float sR = r < 0.975 ? 2.0 : surfaceR(c / r, A);
      float cin = -1.0;
      bool near = false;
      if (crater) { float bite; cin = craterBoth(c, r, bite); near = bite > -0.06; }
      if (r < sR && (r > 1.0 || near) && cin <= 0.0) {
        hit = true; hitC = c; hitA = A; hitDepth = sR - r; hitT = t; gVx = vx;
        hitN = dot(lastAxis, lastAxis) > 0.0 ? -stp * lastAxis : normalize(c);
        break;
      }
      // Out of the hole into open water below the sea surface.
      if (near && cin <= 0.0 && r < 1.0) { seaT = t; break; }
      float gap = r - sR;
      if (crater) gap = max(gap, cin * 0.5 - 0.03);
      if (gap > 5.0 * vx) {
        // Far above the ground: leap, then resume cube stepping.
        t += gap * 0.55;
        pos = ro + rd * t;
        cell = floor(pos / vx);
        tMax = ((cell + max(stp, 0.0)) * vx - ro) / rd;
        lastAxis = vec3(0.0);
        continue;
      }
      if (tMax.x < tMax.y && tMax.x < tMax.z) { t = tMax.x; tMax.x += tDelta.x; cell.x += stp.x; lastAxis = vec3(1,0,0); }
      else if (tMax.y < tMax.z)               { t = tMax.y; tMax.y += tDelta.y; cell.y += stp.y; lastAxis = vec3(0,1,0); }
      else                                    { t = tMax.z; tMax.z += tDelta.z; cell.z += stp.z; lastAxis = vec3(0,0,1); }
    }
  }

  vec3 surfP;
  vec3 emis = vec3(0.0); // lava light, added after the haze
  int wallI = -1;
  bool wallHit = hit && crater && (hitDepth > 2.0 * uVox || gVx > uVox) && biteAny(hitC, wallI) > -0.1;
  bool coreHit = crater && !hit && seaT <= 0.0 && tCore.x > 0.0 && tLast >= tCore.x - 0.01;
  if (wallHit) {
    col = wallShade(hitC, hitN, ro + rd * hitT, wallI);
    surfP = hitC;
  } else if (coreHit) {
    col = coreShade(ro, rd, tCore, coreR);
  } else if (crater && seaT <= 0.0 && tLast > tShell.x && length(ro + rd * tLast) < 1.0) {
    // Ran out of steps deep in a crater: call it the wall it was nearing.
    vec3 p = ro + rd * tLast;
    int wi; biteAny(p, wi);
    col = wallShade(p, -rd, p, wi);
    coreHit = true; // no haze, no limb glow
  } else if (hit) {
    vec3 up = normalize(hitC);
    vec2 uv = atlasUV(up);
    vec4 B = simB(uv);
    vec3 base = B.rgb;
    // Ice sheets, and snow on cold peaks.
    // Ice: thin at the edges, dense and bright toward the centre of a sheet.
    float iceAmt = smoothstep(0.02, 0.2, hitA.a);
    float iceCore = smoothstep(0.1, 1.1, hitA.a);
    float snow = max(iceAmt, smoothstep(0.24, 0.12, hitA.g) * smoothstep(0.6, 1.4, hitA.r) * 0.7);
    base = mix(base, vec3(0.5, 0.56, 0.62) + 0.4 * iceCore, snow);
    float riftP = 0.0, riftHeat = 0.0;
    if (uPlates > 0.5) {
      base = plateColour(simD(uv)) * 1.15; snow = 0.0;
      // The chasm's lips: dark basalt, lit from below by the lava.
      riftP = rift(up, riftHeat);
      base = mix(base, vec3(0.07, 0.05, 0.06), smoothstep(0.2, 0.6, riftP));
      emis = heatRamp(0.55 + 0.3 * riftHeat) * smoothstep(0.45, RIFT_CORE, riftP) * (0.5 + riftHeat)
           * (0.6 + 0.4 * (1.0 - abs(dot(hitN, up))));
    }
    // The slope around this cube, measured once at its column's centre so
    // the whole cube shades evenly (measured at the hit point, the shading
    // slid around inside each cube and smeared across edges like oil).
    vec3 cu = normalize((floor(hitC / uVox) + 0.5) * uVox);
    vec3 t1 = normalize(cross(cu, abs(cu.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 t2 = cross(cu, t1);
    float e = uVox * 2.5;
    vec4 Ad;
    float h0 = surfaceR(cu, Ad);
    float h1 = surfaceR(normalize(cu + t1 * e), Ad);
    float h2 = surfaceR(normalize(cu + t2 * e), Ad);
    vec3 sn = normalize(cu - t1 * (h1 - h0) / e - t2 * (h2 - h0) / e);
    vec3 ln = sn;
    // Steep, broken ground: fade out the per-cube detail there.
    float steep = smoothstep(0.08, 0.45, 1.0 - dot(sn, cu));
    float level = 1.0 - steep;
    float jitter = (hash3(floor(hitC / uVox)) * 0.1 - 0.05) * level;
    base *= 1.0 + jitter;
    float ao = mix(0.7, 1.0, smoothstep(3.0 * uVox, 0.0, hitDepth));
    ao = mix(ao, 1.0, steep * 0.7);
    // Cube faces facing up are a touch brighter: the voxel look, kept on
    // level ground and softened on slopes.
    float side = mix(mix(0.9, 1.0, smoothstep(0.35, 0.95, abs(dot(hitN, up)))), 1.0, steep * 0.8);
    // Each cube's own faces take the sun: no smoothing across blocks.
    vec3 lnF = hitN;
    // Broad, soft sunlight: wrapped diffuse, so faces turned slightly away
    // still catch light the way a big bright sky lights real terrain.
    float diff = clamp((dot(lnF, uSun) + 0.45) / 1.45, 0.0, 1.0);
    // Faint, wide-penumbra sun shadows from the height field: only real
    // ridges shade their lee, and never into blackness.
    float sh = 1.0;
    vec3 sT = normalize(uSun - cu * dot(uSun, cu) + 1e-5);
    float sUp = max(dot(uSun, cu), 0.05);
    float slope = sUp / sqrt(max(1.0 - sUp * sUp, 0.02));
    for (int k = 1; k <= 4; k++) {
      float dist = uVox * float(k * k) * 2.5;
      float ray = h0 + dist * slope;
      float clear = (ray - surfaceR(normalize(cu + sT * dist), Ad)) / (dist * 1.0);
      sh = min(sh, clamp(clear + 0.5, 0.0, 1.0));
    }
    sh = smoothstep(0.0, 1.0, sh);
    float day = smoothstep(-0.25, 0.25, dot(up, uSun));
    // Sky from above, a little warm bounce from the ground below.
    float skyW = 0.5 + 0.5 * dot(ln, up);
    vec3 amb = (vec3(0.17, 0.21, 0.33) * skyW + vec3(0.1, 0.09, 0.07) * (1.0 - skyW)) * (0.35 + 0.65 * day);
    vec3 light = vec3(1.0, 0.95, 0.85) * diff * 1.0 * mix(0.72, 1.0, sh) + amb;
    // High ground catches more light, so ranges stand out.
    float alt = smoothstep(1.0, 1.06, length(hitC));
    col = base * light * ao * side * mix(1.15 + 0.45 * alt, 1.0, snow);
    // Vector style: the lit colour above only tints the fill in plate view.
    {
      vec3 hp = ro + rd * hitT;
      vec3 hd = normalize(hp);
      float dayV = smoothstep(-0.12, 0.25, dot(hd, uSun));
      float vis = mix(0.2, 1.0, dayV);
      // Contours are a clean topographic map of the broad landform. Each
      // block carries the map at its own top height (the ray met against a
      // sphere through the top of the block it hit), so lines step with the
      // terraces and the relief reads even looking straight down. Sampling
      // the block faces directly smeared lines down every cliff side.
      vec2 tg = sphere(ro, rd, length(hitC) + 0.5 * uVox);
      vec3 gd = tg.x > 0.0 ? normalize(ro + rd * tg.x) : hd;
      float hs = contourH(gd);
      // Toward the limb the sphere and the blocks part ways (peaks stand
      // past it, the ray grazes it), and the lines there broke into
      // speckle and streaks: fade them out as the view turns edge-on.
      float graze = tg.x > 0.0 ? smoothstep(0.12, 0.35, dot(gd, -rd)) : 0.0;
      // Colours span the land's current height range, so an old world with
      // tall ranges still runs green to red instead of saturating.
      float hn = clamp(hs / uLandTop, 0.0, 1.0);
      // Eased so typical land sits in green-yellow and only the true high
      // ranges reach orange and red.
      vec3 lc = spectrum(0.4 + 0.6 * pow(hn, 1.5));
      float iso = isoLine(hs, 0.25, 1.25) * graze;
      float major = isoLine(hs, 1.0, 1.75) * graze;
      // Block edges on the face the ray entered.
      vec3 fv = fract(hp / uVox), ev = min(fv, 1.0 - fv), an = abs(hitN);
      float eMin = an.x > 0.5 ? min(ev.y, ev.z) : an.y > 0.5 ? min(ev.x, ev.z) : min(ev.x, ev.y);
      float pxV = length(fwidth(hp / uVox));
      float edge = (1.0 - smoothstep(pxV * 0.5, pxV * 1.5, eMin)) * (1.0 - smoothstep(0.12, 0.4, pxV));
      float top = abs(dot(hitN, hd));
      vec3 fill = vec3(0.02, 0.026, 0.034) * mix(0.55, 1.0, top) * (0.45 + 0.55 * dayV);
      if (uPlates > 0.5) fill += base * 0.07;
      // Where the lines fade (edge-on, or peaks standing past the sphere),
      // tint the ground in its band colour so it never drops to a black void.
      fill += lc * (1.0 - graze) * 0.16;
      // Hillshade from the smoothed slope: sun-facing slopes lift, lee
      // slopes sink, so ranges have form between the lines.
      float rel = clamp((dot(sn, uSun) - dot(cu, uSun)) * 5.0, -1.0, 1.0);
      // Lee slopes only dim a little; sunlit ones lift more.
      fill = fill * (1.0 + (rel > 0.0 ? 0.7 : 0.3) * rel) + lc * 0.07 * max(rel, 0.0);
      float lineK = 1.0 + (rel > 0.0 ? 0.2 : 0.1) * rel;
      col = fill + (lc * max(iso * 0.27, major * 0.62) * lineK + vec3(0.25, 0.85, 1.0) * edge * 0.14) * vis;
    }
    surfP = hitC;
  } else if (seaT > 0.0) {
    vec3 sp = ro + rd * seaT;
    vec3 up = normalize(sp);
    // Colour the sea per voxel column so shallows read as blocks too.
    vec3 q = normalize((floor(sp / uVox) + 0.5) * uVox);
    vec2 quv = atlasUV(q);
    vec4 A = simA(quv);
    vec3 qo = normalize(simC(quv).xyz + q * 1e-4);
    A.r += (noise(qo * 0.55) - 0.5) * 0.9 + (noise(qo * 1.6) - 0.5) * 0.45;
    float depth = -A.r;
    float shallow = smoothstep(0.5, 0.0, depth);
    vec3 water = mix(vec3(0.05, 0.12, 0.3), vec3(0.15, 0.42, 0.5), shallow);
    float seaIce = smoothstep(0.0, 0.1, A.a) * 0.7;
    float lava = 0.0;
    vec3 lavaC = vec3(0.0);
    if (uPlates > 0.5) {
      water = plateColour(simD(quv)) * 0.9; seaIce = 0.0;
      // Lava on the chasm floor: a bright core with darker crust drifting
      // along it and cracking open.
      float lh, lp = rift(up, lh);
      lava = smoothstep(RIFT_CORE - 0.12, RIFT_CORE + 0.02, lp);
      if (lava > 0.0) {
        vec3 fq = up * 70.0 + vec3(uTime * 0.11, uTime * -0.07, uTime * 0.09);
        float crust = smoothstep(0.42, 0.68, noise(fq)) * smoothstep(0.55, 0.9, cells(up * 260.0 + fq * 0.5));
        float t = 0.62 + 0.38 * smoothstep(RIFT_CORE, 1.0, lp) + 0.15 * (noise(fq * 2.1) - 0.5);
        lavaC = heatRamp(clamp(t, 0.0, 1.0)) * mix(1.0, 0.25, crust) * (1.4 + 1.4 * lh);
      }
    }
    // Waves: each water block gets its own tilt and brightness, drifting with
    // time, so the sea reads as moving voxels rather than glass.
    // Each block tilts on its own, easing between random facets over time,
    // so neighbours never share a slope and the sea stays faceted.
    vec3 cellW = floor(sp / uVox);
    float ph = uTime * 0.35 / 6.283 + hash3(cellW + 17.0);
    float fi = floor(ph), fk = smoothstep(0.0, 1.0, fract(ph));
    vec3 tA = vec3(hash3(cellW + fi), hash3(cellW + fi + 31.0), hash3(cellW + fi + 57.0)) - 0.5;
    vec3 tB = vec3(hash3(cellW + fi + 1.0), hash3(cellW + fi + 32.0), hash3(cellW + fi + 58.0)) - 0.5;
    vec3 wq = q * 6.0 + vec3(uTime * 0.05, 0.0, uTime * 0.035);
    vec3 tilt = mix(tA, tB, fk) + (vec3(noise(wq), noise(wq + 4.1), noise(wq + 8.3)) - 0.5) * 0.6;
    vec3 wn = normalize(up + tilt * 0.45);
    float swell = noise(q * 2.2 + vec3(0.0, uTime * 0.02, 0.0));
    water *= 0.76 + 0.4 * swell + (hash3(cellW) - 0.5) * 0.38;
    // Dark seams where blocks meet.
    vec3 fw = fract(sp / uVox);
    vec3 eg = min(fw, 1.0 - fw);
    // Fade them out once blocks shrink toward a pixel, or they alias into rings.
    float pxW = length(fwidth(sp / uVox));
    float seamK = 1.0 - smoothstep(0.12, 0.35, pxW);
    water *= mix(1.0, mix(0.55, 1.0, smoothstep(0.02, 0.12, min(min(eg.x, eg.y), eg.z))), seamK);
    float diff = max(dot(wn, uSun), 0.0);
    vec3 h = normalize(uSun - rd);
    float spec = pow(max(dot(wn, h), 0.0), 220.0) * 0.5 * (1.0 - seaIce);
    float fres = pow(1.0 - max(dot(up, -rd), 0.0), 4.0);
    vec3 ice = vec3(0.85, 0.9, 0.95);
    col = mix(water, ice, seaIce) * (diff * 0.9 + 0.1) + spec + fres * vec3(0.25, 0.45, 0.8) * 0.5 * (0.2 + diff);
    // Vector style: dark water, depth contours, a bright coastline.
    {
      vec2 puv = atlasUV(up);
      vec3 po = normalize(simC(puv).xyz + up * 1e-4);
      float hS = simA(puv).r + (noise(po * 0.55) - 0.5) * 0.9 + (noise(po * 1.6) - 0.5) * 0.45;
      float dayV = smoothstep(-0.12, 0.25, dot(up, uSun));
      float vis = mix(0.2, 1.0, dayV);
      float iso = isoLine(hS, 0.6, 1.0);
      float coast = isoLine(hS, 1000.0, 1.6) * step(abs(hS), 0.5);
      vec3 lc = spectrum(0.32 * (1.0 - clamp(-hS / 4.5, 0.0, 1.0)));
      vec3 fill = vec3(0.004, 0.009, 0.02) * (0.4 + 0.6 * dayV) + spec * 0.25;
      if (uPlates > 0.5) fill += water * 0.08;
      col = fill + (lc * iso * 0.22 + vec3(0.75, 1.0, 1.0) * coast * 0.9) * vis;
    }
    col *= 1.0 - lava;
    emis = lavaC * lava;
    surfP = sp;
  }

  if ((hit && !wallHit) || (seaT > 0.0 && !coreHit)) {
    vec3 up = normalize(surfP);
    // Around a crater: scorched ground with embers, and the shock ring.
    float burn = 0.0;
    for (int i = 0; i < NC; i++) {
      if ((gMask & (1 << i)) == 0 || uCrC[i].w <= 0.0) continue;
      float W = holeW(i);
      burn = max(burn, uCrC[i].w * (1.0 - smoothstep(0.0, W * 0.9, -biteEdge(up, i) + (noise(up * 6.0) - 0.5) * W * 0.4)));
    }
    if (burn > 0.0) {
      float ember = smoothstep(0.6, 0.75, noise(up * 4.5 + vec3(0.0, uClock * 0.04, 0.0)));
      col = col * (1.0 - 0.6 * burn) + heatRamp(0.62) * ember * burn * 0.25;
    }
    emis += shock(up);
    // Workers' hatches: a dark round opening with a glowing amber lip.
    for (int i = 0; i < NW; i++) {
      vec4 H = uHole[i];
      if (H.w <= 0.0 || (gMask & (1 << (i / 8))) == 0) continue;
      float d = acos(clamp(dot(up, H.xyz), -1.0, 1.0));
      float rh = 0.006 * H.w;
      float px = length(fwidth(up));
      col *= mix(1.0, 0.05, 1.0 - smoothstep(rh - px, rh, d));
      emis += vec3(1.0, 0.6, 0.15) * exp(-pow((d - rh) / max(px * 1.2, 0.0012), 2.0)) * H.w * 0.9;
    }
    // Vector style: only a faint cyan rim where the surface turns away.
    float mu = max(dot(up, -rd), 0.0);
    float sunUp = max(dot(up, uSun), 0.0);
    float hz = pow(1.0 - mu, 5.0);
    col = col * (1.0 - hz * 0.5) + vec3(0.1, 0.45, 0.6) * hz * 0.12 * (0.3 + 0.7 * sunUp);
    col += emis;
  }

  col += glow * (hit || coreHit ? 0.0 : 1.0);

  float tStop = hit ? hitT : seaT > 0.0 ? seaT : coreHit ? tCore.x : 1e9;
  for (int i = 0; i < NC; i++) {
    if ((gMask & (1 << i)) == 0 || uCrC[i].z <= 0.0) continue;
    vec4 bb = biteBound(i);
    vec2 tb = sphere(ro - bb.xyz, rd, bb.w);
    col += scaffold(ro, rd, max(tb.x, 0.0), min(tStop, tb.y), i);
  }
  vec3 f = fx(ro, rd, tStop);
  col = col * (1.0 - gCover) + f;

  outColor = vec4(gradeOut(col), 1.0);
}`;
