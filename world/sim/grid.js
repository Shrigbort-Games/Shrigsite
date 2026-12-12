// Cube-sphere grid. Six faces of N×N cells; cell i = f*N*N + y*N + x.
// Face coords a,b in [-1,1] are tangent-warped (u = tan(a·π/4)) so cells are
// close to equal area. The same mapping is mirrored in the shader (shaders.js).

// Per face: normal n, axis U, axis V. dir ∝ n + u·U + v·V.
export const FACES = [
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

const Q = Math.PI / 4;

export function faceOf(x, y, z) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) return x > 0 ? 0 : 1;
  if (ay >= az) return y > 0 ? 2 : 3;
  return z > 0 ? 4 : 5;
}

// Direction → [face, a, b] with a,b in [-1,1].
export function dirToFace(x, y, z) {
  const f = faceOf(x, y, z);
  const [n, U, V] = FACES[f];
  const d = x * n[0] + y * n[1] + z * n[2];
  const u = (x * U[0] + y * U[1] + z * U[2]) / d;
  const v = (x * V[0] + y * V[1] + z * V[2]) / d;
  return [f, Math.atan(u) / Q, Math.atan(v) / Q];
}

// Allocation-free face lookup for hot loops: writes [face, a, b] into out.
export function dirToFaceInto(x, y, z, out) {
  const f = faceOf(x, y, z);
  const F = FACES[f], n = F[0], U = F[1], V = F[2];
  const d = x * n[0] + y * n[1] + z * n[2];
  out[0] = f;
  out[1] = Math.atan((x * U[0] + y * U[1] + z * U[2]) / d) / Q;
  out[2] = Math.atan((x * V[0] + y * V[1] + z * V[2]) / d) / Q;
  return out;
}

export function faceToDir(f, a, b, out = [0, 0, 0]) {
  const [n, U, V] = FACES[f];
  const u = Math.tan(a * Q), v = Math.tan(b * Q);
  const x = n[0] + u * U[0] + v * V[0];
  const y = n[1] + u * U[1] + v * V[1];
  const z = n[2] + u * U[2] + v * V[2];
  const l = Math.hypot(x, y, z);
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return out;
}

export function makeGrid(N) {
  const C = 6 * N * N;
  const pos = new Float32Array(C * 3);
  const nbr = new Int32Array(C * 4);
  const lat = new Float32Array(C);
  const g = { N, C, pos, nbr, lat };
  const d = [0, 0, 0];
  for (let f = 0; f < 6; f++)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const i = f * N * N + y * N + x;
        faceToDir(f, ((x + 0.5) / N) * 2 - 1, ((y + 0.5) / N) * 2 - 1, d);
        pos[i * 3] = d[0]; pos[i * 3 + 1] = d[1]; pos[i * 3 + 2] = d[2];
        lat[i] = Math.asin(Math.max(-1, Math.min(1, d[1])));
      }
  const step = 2 / N;
  for (let f = 0; f < 6; f++)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const i = f * N * N + y * N + x;
        const a = ((x + 0.5) / N) * 2 - 1, b = ((y + 0.5) / N) * 2 - 1;
        const off = [[step, 0], [-step, 0], [0, step], [0, -step]];
        for (let k = 0; k < 4; k++) {
          // Off-face neighbours: extend the face plane past its edge, then
          // re-project; tan stays finite for |a| < 2.
          faceToDir(f, a + off[k][0], b + off[k][1], d);
          nbr[i * 4 + k] = cellOf(g, d[0], d[1], d[2]);
        }
      }
  return g;
}

export function cellOf(g, x, y, z) {
  const N = g.N;
  const [f, a, b] = dirToFace(x, y, z);
  const cx = Math.min(N - 1, Math.max(0, Math.floor((a * 0.5 + 0.5) * N)));
  const cy = Math.min(N - 1, Math.max(0, Math.floor((b * 0.5 + 0.5) * N)));
  return f * N * N + cy * N + cx;
}

// Rotate v about unit axis k by angle t (Rodrigues).
export function rotate(v, k, t, out = [0, 0, 0]) {
  const c = Math.cos(t), s = Math.sin(t);
  const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - c);
  out[0] = v[0] * c + (k[1] * v[2] - k[2] * v[1]) * s + k[0] * d;
  out[1] = v[1] * c + (k[2] * v[0] - k[0] * v[2]) * s + k[1] * d;
  out[2] = v[2] * c + (k[0] * v[1] - k[1] * v[0]) * s + k[2] * d;
  return out;
}

// Atlas layout: six faces in a 3×2 grid, each face (N+2)×(N+2) with a
// one-texel border copied from the neighbouring face, so hardware bilinear
// filtering blends across cube seams instead of stopping at them.
export const atlasSize = (N) => [3 * (N + 2), 2 * (N + 2)];

function atlasMap(g) {
  if (g.atlasMap) return g.atlasMap;
  const N = g.N, P = N + 2, [W, H] = atlasSize(N);
  const map = new Int32Array(W * H);
  const d = [0, 0, 0];
  for (let f = 0; f < 6; f++) {
    const ox = (f % 3) * P, oy = Math.floor(f / 3) * P;
    for (let y = -1; y <= N; y++)
      for (let x = -1; x <= N; x++) {
        let i;
        if (x >= 0 && y >= 0 && x < N && y < N) i = f * N * N + y * N + x;
        else {
          faceToDir(f, ((x + 0.5) / N) * 2 - 1, ((y + 0.5) / N) * 2 - 1, d);
          i = cellOf(g, d[0], d[1], d[2]);
        }
        map[(oy + y + 1) * W + ox + x + 1] = i;
      }
  }
  return (g.atlasMap = map);
}

// Pack per-cell values (4 channels) into the bordered face atlas.
export function packAtlas(g, channels, out) {
  const map = atlasMap(g);
  const [c0, c1, c2, c3] = channels;
  for (let t = 0, o = 0; t < map.length; t++, o += 4) {
    const i = map[t];
    out[o] = c0[i]; out[o + 1] = c1[i]; out[o + 2] = c2[i]; out[o + 3] = c3[i];
  }
  return out;
}
