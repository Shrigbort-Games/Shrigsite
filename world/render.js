// WebGL2 renderer: uploads sim atlases, draws the planet in one pass.
import { VERT, FRAG } from "./shaders.js";

const KM = 0.0062, LAND_BASE = 0.0035, ICE_KM = 0.004;

export function createRenderer(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return null;

  const prog = link(gl, VERT, FRAG);
  gl.useProgram(prog);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  for (const n of ["uA0", "uA1", "uB0", "uB1", "uC0", "uC1", "uNoise", "uMix", "uN", "uVox", "uMaxR", "uTime", "uCloudT",
    "uAspect", "uZoom", "uSteps", "uClouds", "uInvRot", "uSun", "uOffset"]) U[n] = gl.getUniformLocation(prog, n);

  // Textures: units 0..3 are the atlases (A0, B0, A1, B1 by slot), 4 is noise.
  const tex = [0, 1, 2, 3].map(() => makeTex(gl));
  const ctex = [0, 1].map(() => makeTex(gl)); // crust coords, prev/cur
  let cur = 0; // tex[cur*2], tex[cur*2+1] hold the newest atlases
  let N = 0, maxR = 1.03, blendStart = 0, blendDur = 150, haveFrames = 0;
  const noise = makeNoise(gl);

  function upload(frame) {
    const W = 3 * (frame.N + 2), H = 2 * (frame.N + 2); // bordered faces, see grid.js
    if (frame.N !== N) {
      N = frame.N;
      for (const t of [...tex, ...ctex]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.FLOAT, null); }
      haveFrames = 0;
    }
    cur ^= 1;
    gl.bindTexture(gl.TEXTURE_2D, tex[cur * 2]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, frame.a);
    gl.bindTexture(gl.TEXTURE_2D, tex[cur * 2 + 1]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, frame.b);
    gl.bindTexture(gl.TEXTURE_2D, ctex[cur]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, frame.c);
    // Highest point bounds the shell the rays search.
    let hmax = 0;
    const a = frame.a;
    for (let i = 0; i < a.length; i += 4) { const h = a[i] * KM + a[i + 3] * ICE_KM; if (h > hmax) hmax = h; }
    maxR = 1 + LAND_BASE + hmax * 1.4 + 0.1;
    const now = performance.now();
    // Blend over the time between frames, so even 1 step/s glides.
    blendDur = haveFrames ? Math.min(1200, Math.max(60, now - blendStart)) : 1;
    blendStart = now;
    haveFrames++;
  }

  function draw(view) {
    const { width, height } = canvas;
    gl.viewport(0, 0, width, height);
    const prev = cur ^ 1, mixT = haveFrames > 1 ? Math.min(1, (performance.now() - blendStart) / blendDur) : 1;
    bind(gl, 0, tex[prev * 2]); bind(gl, 1, tex[cur * 2]);
    bind(gl, 2, tex[prev * 2 + 1]); bind(gl, 3, tex[cur * 2 + 1]);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_3D, noise);
    gl.uniform1i(U.uA0, 0); gl.uniform1i(U.uA1, 1); gl.uniform1i(U.uB0, 2); gl.uniform1i(U.uB1, 3);
    gl.uniform1i(U.uNoise, 4);
    bind(gl, 5, ctex[prev]); bind(gl, 6, ctex[cur]);
    gl.uniform1i(U.uC0, 5); gl.uniform1i(U.uC1, 6);
    gl.uniform1f(U.uMix, mixT);
    gl.uniform1f(U.uN, N);
    gl.uniform1f(U.uVox, view.vox);
    gl.uniform1f(U.uMaxR, maxR);
    gl.uniform1f(U.uTime, view.time);
    gl.uniform1f(U.uCloudT, view.cloudT);
    gl.uniform1f(U.uAspect, width / height);
    gl.uniform1f(U.uZoom, view.zoom);
    gl.uniform1i(U.uSteps, view.steps);
    gl.uniform1f(U.uClouds, view.clouds === false ? 0 : 1);
    gl.uniformMatrix3fv(U.uInvRot, false, view.invRot);
    gl.uniform3fv(U.uSun, view.sun);
    gl.uniform2fv(U.uOffset, view.offset);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return { gl, upload, draw, ready: () => haveFrames > 0 };
}

function bind(gl, unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }

function makeTex(gl) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

// Tileable value noise, 32³, sampled with hardware trilinear filtering.
function makeNoise(gl) {
  // R is the terrain noise; G, B, A are an independent vector for warping.
  const S = 32, data = new Uint8Array(S * S * S * 4);
  let seed = 1234567, seed2 = 7654321;
  for (let i = 0; i < S * S * S; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0; data[i * 4] = seed >>> 24;
    for (let c = 1; c < 4; c++) { seed2 = (seed2 * 1664525 + 1013904223) >>> 0; data[i * 4 + c] = seed2 >>> 24; }
  }
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, S, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

function link(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
