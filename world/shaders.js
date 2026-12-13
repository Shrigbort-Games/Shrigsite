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
uniform float uMix, uN, uVox, uMaxR, uTime, uCloudT, uAspect, uZoom, uMono;
uniform int uSteps;
uniform float uClouds;
uniform mat3 uInvRot;   // view -> planet
uniform vec3 uSun;      // planet space
uniform vec2 uOffset;   // planet centre on screen (NDC)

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
  // peak ever stands above the clouds or out of the atmosphere.
  const float KNEE = 1.075;
  if (r > KNEE) r = KNEE + (TERRAIN_TOP - KNEE) * tanh((r - KNEE) / (TERRAIN_TOP - KNEE));
  return r;
}

// The plate view cuts every boundary into a chasm: a narrow slot down to a
// lava floor at sea level, between raised lips of dark crust (on land and
// sea alike, so ocean rifts stand as ridges).
float surfaceR(vec3 d, out vec4 A) {
  float r = terrainR(d, A);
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

float cloudDensity(vec3 d, float lat) {
  // Two phases of wind-advected noise, cross-faded so the bands never shear
  // into stripes however long the page stays open.
  float w = mix(-1.0, 1.4, smoothstep(0.35, 0.6, abs(lat))) * (1.0 - 1.7 * smoothstep(0.95, 1.15, abs(lat)));
  float T = 40.0;
  float p0 = fract(uCloudT / T), p1 = fract(uCloudT / T + 0.5);
  float a0 = w * p0 * T * 0.02, a1 = w * p1 * T * 0.02;
  vec3 d0 = vec3(cos(a0) * d.x - sin(a0) * d.z, d.y, sin(a0) * d.x + cos(a0) * d.z);
  vec3 d1 = vec3(cos(a1) * d.x - sin(a1) * d.z, d.y, sin(a1) * d.x + cos(a1) * d.z);
  float n0 = noise(d0 * 0.42 + vec3(0.0, 0.0, uCloudT * 0.0015));
  float n1 = noise(d1 * 0.42 + vec3(5.2, 1.3, uCloudT * 0.0015));
  float n = mix(n0, n1, abs(2.0 * p0 - 1.0));
  // Wet belts (equator, mid-latitude storm tracks) are cloudier.
  float belt = 0.55 + 0.35 * exp(-pow(lat / 0.2, 2.0)) + 0.25 * exp(-pow((abs(lat) - 0.95) / 0.2, 2.0))
             - 0.25 * exp(-pow((abs(lat) - 0.45) / 0.12, 2.0));
  return smoothstep(0.45, 0.78, n * belt + 0.19);
}

// Volumetric clouds: a soft density field marched through a shell above the
// land, sampled on a coarse voxel grid so they stay blocky, and jittered per
// pixel so the march steps never show as layers. Returns premultiplied
// colour and opacity.
// The shell sits above TERRAIN_TOP's knee and well over the highest peak.
const float CLOUD_LO = 1.08, CLOUD_HI = 1.15;
// March one stretch [t0, t1] of a ray through the cloud shell.
void cloudSeg(vec3 ro, vec3 rd, float t0, float t1, inout vec3 acc, inout float T) {
  if (t1 <= t0 || T < 0.04) return;
  const int STEPS = 28;
  float dt = (t1 - t0) / float(STEPS);
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float cv = uVox * 2.2;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + jit) * dt);
    vec3 q = (floor(p / cv) + 0.5) * cv;
    // Blocky across, smooth up and down: the height profile uses the true
    // radius, so cloud tops seen edge-on at the limb have no stair-steps.
    float r = length(p);
    float hf = (r - CLOUD_LO) / (CLOUD_HI - CLOUD_LO);
    if (hf < 0.0 || hf > 1.0) continue;
    vec3 dir = normalize(q);
    float cov = cloudDensity(dir, asin(clamp(dir.y, -1.0, 1.0)));
    if (cov <= 0.0) continue;
    // Billows: 3D noise carves the tops; thick cover reaches higher.
    float billow = noise(q * 4.0 + vec3(0.0, uCloudT * 0.01, 0.0));
    cov *= smoothstep(0.2, 0.75, noise(q * 1.5 + 2.0));
    float top = 0.25 + 0.75 * cov * (0.6 + 0.8 * billow);
    float dens = cov * smoothstep(0.0, 0.12, hf) * smoothstep(top, top - 0.25, hf);
    if (dens <= 0.0) continue;
    float sigma = dens * dt * 220.0;
    float a = 1.0 - exp(-sigma);
    float lit = (0.35 + 0.65 * max(dot(dir, uSun), 0.0)) * mix(0.6, 1.05, hf);
    acc += T * a * vec3(lit);
    T *= 1.0 - a;
    if (T < 0.04) return;
  }
}

vec4 traceClouds(vec3 ro, vec3 rd, float tLimit) {
  vec2 tOut = sphere(ro, rd, CLOUD_HI);
  if (tOut.x < 0.0) return vec4(0.0);
  vec2 tIn = sphere(ro, rd, CLOUD_LO);
  vec3 acc = vec3(0.0);
  float T = 1.0;
  if (tIn.x > 0.0) {
    // Through the shell's near side, under the cloud base, and (if nothing
    // stops the ray down there) up through its far side: rays skimming the
    // limb see the clouds beyond it instead of a clear ring.
    cloudSeg(ro, rd, tOut.x, min(tLimit, tIn.x), acc, T);
    cloudSeg(ro, rd, tIn.y, min(tLimit, tOut.y), acc, T);
  } else {
    cloudSeg(ro, rd, tOut.x, min(tLimit, tOut.y), acc, T);
  }
  if (T > 0.999) return vec4(0.0);
  // Grazing rays past the limb cross a long slab of cloud: thin them out
  // toward the shell's top so the silhouette fades instead of cutting off.
  float b = dot(ro, rd);
  float dmin = length(ro - rd * b);
  float limb = 1.0 - smoothstep(1.0, CLOUD_HI - 0.004, dmin) * 0.85;
  limb *= 1.0 - smoothstep(CLOUD_HI - 0.02, CLOUD_HI, dmin);
  float k = 0.82 * limb;
  return vec4(acc * k, (1.0 - T) * k);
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
// volume, a bright coastline, clouds as a drifting dot screen.

// Deep sea blue -> teal -> green -> yellow -> orange -> red peaks.
vec3 spectrum(float t) {
  const vec3 s0 = vec3(0.16, 0.32, 1.0), s1 = vec3(0.05, 0.85, 0.85), s2 = vec3(0.3, 1.0, 0.35),
             s3 = vec3(1.0, 0.92, 0.2), s4 = vec3(1.0, 0.5, 0.08), s5 = vec3(1.0, 0.14, 0.12);
  t = clamp(t, 0.0, 1.0) * 5.0;
  return t < 1.0 ? mix(s0, s1, t) : t < 2.0 ? mix(s1, s2, t - 1.0) : t < 3.0 ? mix(s2, s3, t - 2.0)
       : t < 4.0 ? mix(s3, s4, t - 3.0) : mix(s4, s5, t - 4.0);
}

// An isoline of v every spacing, about widthPx pixels wide, with a soft
// halo so lines glow a little like phosphor.
float isoLine(float v, float spacing, float widthPx) {
  float x = v / spacing;
  float fw = max(fwidth(x), 1e-5);
  if (fw > 0.45) return 0.0; // lines closer than ~2 px: leave them out, not moire
  float d = abs(fract(x + 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(widthPx * 0.5, widthPx * 0.5 + 1.0, d) + 0.07 * exp(-d / 2.0);
}

// Clouds as a dot screen on a sphere of radius |p|: one dot per lattice
// cell (jittered, pulled onto the sphere), lit where cover is thick enough.
float cloudDots(vec3 p, float cov) {
  const float S = 0.026;
  float rp = length(p);
  vec3 b = floor(p / S - 0.5);
  float pix = length(fwidth(p));
  float rad = pix * 0.55;
  float m = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 c = b + vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2));
    if (hash3(c + 7.3) > cov) continue;
    vec3 cp = normalize((c + 0.5 + (hash33(c) - 0.5) * 0.7) * S) * rp;
    float d = length(p - cp);
    m = max(m, 1.0 - smoothstep(rad, rad + pix * 1.2, d));
  }
  return m;
}

void main() {
  vec2 p = vUv - uOffset;
  p.x *= uAspect;
  vec3 roV = vec3(0.0, 0.0, 3.2);
  vec3 rdV = normalize(vec3(p * uZoom, -1.6));
  vec3 ro = uInvRot * roV, rd = uInvRot * rdV;

  vec3 col = vec3(0.0);
  vec2 tOuter = sphere(ro, rd, CLOUD_HI + 0.002);

  // Atmosphere glow around the limb.
  float b = dot(ro, rd);
  vec3 closest = ro - rd * b;
  float dmin = length(closest);
  vec3 limbUp = closest / max(dmin, 1e-4);
  float sunSide = smoothstep(-0.4, 0.6, dot(limbUp, uSun));
  // The glow is the sky beyond the limb: peaks and clouds that stand out
  // past the edge block it (added on top, it cut a bright arc across them
  // where the ray's closest approach crosses the surface).
  // Vector style: one thin cyan line just off the surface, a faint halo.
  vec3 glow = dmin > 1.0 ? vec3(0.2, 0.85, 1.0) * (exp(-pow((dmin - 1.018) / 0.0035, 2.0)) * 0.9 + exp(-(dmin - 1.0) / 0.035) * 0.1)
                           * (0.3 + 0.7 * sunSide) : vec3(0.0);

  if (tOuter.x < 0.0) { outColor = vec4(gradeOut(glow), 1.0); return; }

  vec2 tShell = sphere(ro, rd, uMaxR);
  vec2 tSea = sphere(ro, rd, 1.0);
  float tEnd = tSea.x > 0.0 ? tSea.x : tShell.y;

  bool hit = false;
  vec3 hitN = vec3(0.0), hitC = vec3(0.0);
  vec4 hitA = vec4(0.0);
  float hitDepth = 0.0, hitT = 0.0;

  if (tShell.x > 0.0) {
    float t = tShell.x + 1e-4;
    vec3 pos = ro + rd * t;
    vec3 cell = floor(pos / uVox);
    vec3 stp = sign(rd);
    vec3 tDelta = abs(uVox / rd);
    vec3 tMax = ((cell + max(stp, 0.0)) * uVox - ro) / rd;
    vec3 nrm = -stp * vec3(0.0, 0.0, 1.0);
    vec3 lastAxis = vec3(0.0);
    for (int i = 0; i < 400; i++) {
      if (i >= uSteps || t > tEnd) break;
      vec3 c = (cell + 0.5) * uVox;
      float r = length(c);
      vec4 A;
      float sR = surfaceR(c / r, A);
      if (r < sR && r > 1.0) {
        hit = true; hitC = c; hitA = A; hitDepth = sR - r; hitT = t;
        hitN = dot(lastAxis, lastAxis) > 0.0 ? -stp * lastAxis : normalize(c);
        break;
      }
      float gap = r - sR;
      if (gap > 5.0 * uVox) {
        // Far above the ground: leap, then resume cube stepping.
        t += gap * 0.55;
        pos = ro + rd * t;
        cell = floor(pos / uVox);
        tMax = ((cell + max(stp, 0.0)) * uVox - ro) / rd;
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
  if (hit) {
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
      // Contours follow the broad landform (the sim's height with the
      // coastline roughening), not every hill and tree, so they read as a
      // clean topographic map.
      vec2 huv = atlasUV(hd);
      vec3 ho = normalize(simC(huv).xyz + hd * 1e-4);
      float hs = simA(huv).r + (noise(ho * 0.55) - 0.5) * 0.9 + (noise(ho * 1.6) - 0.5) * 0.45;
      // Sim heights: lowlands ~0.5, most ranges ~3, peaks past 4.
      float hn = clamp(hs / 4.4, 0.0, 1.0);
      vec3 lc = spectrum(0.4 + 0.6 * hn * hn * (3.0 - 2.0 * hn));
      float iso = isoLine(hs, 0.25, 1.0);
      float major = isoLine(hs, 1.0, 1.5);
      // Block edges on the face the ray entered.
      vec3 fv = fract(hp / uVox), ev = min(fv, 1.0 - fv), an = abs(hitN);
      float eMin = an.x > 0.5 ? min(ev.y, ev.z) : an.y > 0.5 ? min(ev.x, ev.z) : min(ev.x, ev.y);
      float pxV = length(fwidth(hp / uVox));
      float edge = (1.0 - smoothstep(pxV * 0.5, pxV * 1.5, eMin)) * (1.0 - smoothstep(0.12, 0.4, pxV));
      float top = abs(dot(hitN, hd));
      vec3 fill = vec3(0.02, 0.026, 0.034) * mix(0.55, 1.0, top) * (0.45 + 0.55 * dayV);
      if (uPlates > 0.5) fill += base * 0.07;
      col = fill + (lc * max(iso * 0.32, major * 0.75) + vec3(0.25, 0.85, 1.0) * edge * 0.14) * vis;
    }
    surfP = hitC;
  } else if (tSea.x > 0.0) {
    vec3 sp = ro + rd * tSea.x;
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

  if (hit || tSea.x > 0.0) {
    vec3 up = normalize(surfP);
    // Vector style: only a faint cyan rim where the surface turns away.
    float mu = max(dot(up, -rd), 0.0);
    float sunUp = max(dot(up, uSun), 0.0);
    float hz = pow(1.0 - mu, 5.0);
    col = col * (1.0 - hz * 0.5) + vec3(0.1, 0.45, 0.6) * hz * 0.12 * (0.3 + 0.7 * sunUp);
    col += emis;
  }

  // Volumetric cloud blocks, in front of whatever the ray hit.
  float tHit = 1e9;
  if (hit) tHit = length(hitC - ro);
  else if (tSea.x > 0.0) tHit = tSea.x;
  // Clouds: a dot screen on a sphere above the peaks, drifting with the
  // weather.
  float dots = 0.0;
  if (uClouds > 0.5) {
    vec2 tc = sphere(ro, rd, 1.112);
    if (tc.x > 0.0 && tc.x < tHit) {
      vec3 cp = ro + rd * tc.x;
      vec3 cd = normalize(cp);
      float cov = cloudDensity(cd, asin(clamp(cd.y, -1.0, 1.0)));
      float dayC = smoothstep(-0.15, 0.25, dot(cd, uSun));
      dots = cloudDots(cp, cov * 0.5) * mix(0.15, 0.6, dayC) * smoothstep(0.05, 0.4, dot(cd, -rd));
    }
  }
  col = col * (1.0 - 0.7 * dots) + vec3(0.92, 0.96, 1.0) * dots + glow * (hit ? 0.0 : 1.0);

  outColor = vec4(gradeOut(col), 1.0);
}`;
