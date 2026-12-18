/**
 * cube_sphere_lod.js — Phase 5 Cube-Sphere Quadtree LOD engine for STELLAR ATLAS.
 *
 * Features:
 * - 6 cube faces (+X, -X, +Y, -Y, +Z, -Z), each a quadtree of 33x33 chunks.
 * - vertex = normalize(cubePoint) * (radius + height).
 * - Distance-based quadtree splitting & merging.
 * - Edge skirts around all 4 chunk borders to hide cracks between LOD levels.
 * - Finite-difference normals computed from the pure height function on the
 *   unit sphere (zero seams across chunk borders).
 * - Vertex-spacing octave clamping passed into sampleTerrainInfo() to prevent
 *   distant shimmering (shader detail normal supplies close-up micro-texture).
 * - Inline Blob Web Worker (works natively on static hosts like Vercel with no
 *   build step or CORS issues), per-frame build cap, and typed-array LRU cache.
 */

import * as THREE from "three";
import { sampleTerrainInfo, sampleTerrainColor } from "./terrain_core.js";

const FACE_BASIS = [
  // [right, up, normal]
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],   // +X
  [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],   // -X
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],   // +Y
  [[1, 0, 0], [0, 0, 1], [0, -1, 0]],   // -Y
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],    // +Z
  [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],  // -Z
];

function buildChunkArrays(cfg, pal, radius, heightScale, face, u0, v0, u1, v1, seg, skirtDepth) {
  const [rVec, uVec, nVec] = FACE_BASIS[face];
  const vertW = seg + 1;
  const gridVerts = vertW * vertW;
  const skirtVerts = vertW * 4;
  const totalVerts = gridVerts + skirtVerts;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const gridTris = seg * seg * 2;
  const skirtTris = seg * 4 * 2;
  const indices = new Uint32Array((gridTris + skirtTris) * 3);

  const du = (u1 - u0) / seg;
  const dv = (v1 - v0) / seg;
  // Approximate angular vertex spacing on unit sphere for octave clamping
  const vertexSpacing = Math.max(1e-5, Math.hypot(du, dv) * 0.72);
  const eps = vertexSpacing * 0.45;

  const evalDir = (u, v) => {
    const cx = nVec[0] + rVec[0] * u + uVec[0] * v;
    const cy = nVec[1] + rVec[1] * u + uVec[1] * v;
    const cz = nVec[2] + rVec[2] * u + uVec[2] * v;
    const len = Math.hypot(cx, cy, cz) || 1.0;
    return [cx / len, cy / len, cz / len];
  };

  for (let iy = 0; iy < vertW; iy++) {
    const v = v0 + iy * dv;
    for (let ix = 0; ix < vertW; ix++) {
      const u = u0 + ix * du;
      const idx = iy * vertW + ix;
      const [dx, dy, dz] = evalDir(u, v);

      const info = sampleTerrainInfo(cfg, dx, dy, dz, vertexSpacing);
      const r = radius + info.height * heightScale;
      positions[idx * 3] = dx * r;
      positions[idx * 3 + 1] = dy * r;
      positions[idx * 3 + 2] = dz * r;

      // Finite-difference normal directly from the pure height function
      const [ux, uy, uz] = evalDir(u + eps, v);
      const [vx, vy, vz] = evalDir(u, v + eps);
      const hu = sampleTerrainInfo(cfg, ux, uy, uz, vertexSpacing).height;
      const hv = sampleTerrainInfo(cfg, vx, vy, vz, vertexSpacing).height;

      const ru = radius + hu * heightScale;
      const rv = radius + hv * heightScale;
      const tx = ux * ru - dx * r;
      const ty = uy * ru - dy * r;
      const tz = uz * ru - dz * r;
      const bx = vx * rv - dx * r;
      const by = vy * rv - dy * r;
      const bz = vz * rv - dz * r;

      // Cross(tangent, bitangent) -> outward normal
      let nx = ty * bz - tz * by;
      let ny = tz * bx - tx * bz;
      let nz = tx * by - ty * bx;
      const nLen = Math.hypot(nx, ny, nz) || 1.0;
      nx /= nLen; ny /= nLen; nz /= nLen;
      if (nx * dx + ny * dy + nz * dz < 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      normals[idx * 3] = nx;
      normals[idx * 3 + 1] = ny;
      normals[idx * 3 + 2] = nz;

      const slope = 1.0 - Math.max(0.0, nx * dx + ny * dy + nz * dz);
      const rgb = sampleTerrainColor(cfg, pal, dx, dy, dz, info, slope);
      colors[idx * 3] = rgb[0];
      colors[idx * 3 + 1] = rgb[1];
      colors[idx * 3 + 2] = rgb[2];
    }
  }

  // Main grid indices
  let ptr = 0;
  for (let iy = 0; iy < seg; iy++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iy * vertW + ix;
      const b = a + 1;
      const c = a + vertW;
      const d = c + 1;
      indices[ptr++] = a; indices[ptr++] = b; indices[ptr++] = c;
      indices[ptr++] = b; indices[ptr++] = d; indices[ptr++] = c;
    }
  }

  // Edge skirts (hide cracks between adjacent LOD levels)
  let sBase = gridVerts;
  const copySkirtVert = (srcIdx) => {
    const px = positions[srcIdx * 3];
    const py = positions[srcIdx * 3 + 1];
    const pz = positions[srcIdx * 3 + 2];
    const len = Math.hypot(px, py, pz) || 1.0;
    const drop = Math.max(0.0, len - skirtDepth) / len;
    positions[sBase * 3] = px * drop;
    positions[sBase * 3 + 1] = py * drop;
    positions[sBase * 3 + 2] = pz * drop;
    normals[sBase * 3] = normals[srcIdx * 3];
    normals[sBase * 3 + 1] = normals[srcIdx * 3 + 1];
    normals[sBase * 3 + 2] = normals[srcIdx * 3 + 2];
    colors[sBase * 3] = colors[srcIdx * 3] * 0.85;
    colors[sBase * 3 + 1] = colors[srcIdx * 3 + 1] * 0.85;
    colors[sBase * 3 + 2] = colors[srcIdx * 3 + 2] * 0.85;
    return sBase++;
  };

  const addSkirtEdge = (getSrc) => {
    const sIds = new Uint32Array(vertW);
    for (let i = 0; i < vertW; i++) sIds[i] = copySkirtVert(getSrc(i));
    for (let i = 0; i < seg; i++) {
      const t0 = getSrc(i), t1 = getSrc(i + 1);
      const b0 = sIds[i], b1 = sIds[i + 1];
      indices[ptr++] = t0; indices[ptr++] = b0; indices[ptr++] = t1;
      indices[ptr++] = t1; indices[ptr++] = b0; indices[ptr++] = b1;
    }
  };

  addSkirtEdge((i) => i);                         // bottom
  addSkirtEdge((i) => seg * vertW + i);           // top
  addSkirtEdge((i) => i * vertW);                 // left
  addSkirtEdge((i) => i * vertW + seg);           // right

  return { positions, normals, colors, indices };
}

// Create inline Blob Web Worker source reusing pure math
function createChunkWorker() {
  if (typeof Worker === "undefined" || typeof Blob === "undefined") return null;
  try {
    const code = `
      function clamp01(t) { return t < 0 ? 0 : (t > 1 ? 1 : t); }
      function smoothstep(e0, e1, x) { const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0)); return t * t * (3 - 2 * t); }
      function lerpRgb(a, b, t) { const k = clamp01(t); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }
      function smin(a, b, k) { const h = clamp01(0.5 + 0.5 * (b - a) / Math.max(1e-6, k)); return b * (1 - h) + a * h - k * h * (1 - h); }
      function smax(a, b, k) { return -smin(-a, -b, k); }
      function hash3U32(ix, iy, iz, seed) {
        let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) | 0;
        h = (h ^ (h >>> 13)) | 0;
        h = Math.imul(h, 1274126177);
        return (h ^ (h >>> 16)) >>> 0;
      }
      function hash3Unit(ix, iy, iz, seed) { return hash3U32(ix, iy, iz, seed) / 4294967296.0; }
      function hash3Signed(ix, iy, iz, seed) { return (hash3U32(ix, iy, iz, seed) / 2147483648.0) - 1.0; }
      function valueNoise3DWithDeriv(x, y, z, seed) {
        const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
        const fx = x - ix, fy = y - iy, fz = z - iz;
        const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
        const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
        const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
        const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
        const duy = 30 * fy * fy * (fy * (fy - 2) + 1);
        const duz = 30 * fz * fz * (fz * (fz - 2) + 1);
        const a = hash3Signed(ix, iy, iz, seed), b = hash3Signed(ix + 1, iy, iz, seed);
        const c = hash3Signed(ix, iy + 1, iz, seed), d = hash3Signed(ix + 1, iy + 1, iz, seed);
        const e = hash3Signed(ix, iy, iz + 1, seed), f = hash3Signed(ix + 1, iy, iz + 1, seed);
        const g = hash3Signed(ix, iy + 1, iz + 1, seed), h = hash3Signed(ix + 1, iy + 1, iz + 1, seed);
        const k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + g, k6 = a - b - e + f, k7 = -a + b + c - d + e - f - g + h;
        return [
          a + k1 * ux + k2 * uy + k3 * uz + k4 * ux * uy + k5 * uy * uz + k6 * uz * ux + k7 * ux * uy * uz,
          dux * (k1 + k4 * uy + k6 * uz + k7 * uy * uz),
          duy * (k2 + k5 * uz + k4 * ux + k7 * uz * ux),
          duz * (k3 + k6 * ux + k5 * uy + k7 * ux * uy),
        ];
      }
      function fbm3DSigned(x, y, z, seed, oct, lac, gain) {
        let sum = 0, amp = 0.5, freq = 1, norm = 0;
        for (let i = 0; i < oct; i++) {
          sum += valueNoise3DWithDeriv(x * freq, y * freq, z * freq, seed + i * 1013)[0] * amp;
          norm += amp; freq *= lac; amp *= gain;
        }
        return sum / Math.max(1e-6, norm);
      }
      function sampleCraters3D(cfg, dx, dy, dz, minR) {
        if (!cfg.craterScales || !cfg.craterScales.length || cfg.craterDensity <= 0.001) return { delta: 0, floorMask: 0, rimMask: 0 };
        let bowl = 0, rim = 0, ej = 0, fm = 0, rm = 0;
        for (let s = 0; s < cfg.craterScales.length; s++) {
          const sc = cfg.craterScales[s];
          const cellSize = 1 / sc.gridFreq;
          if (cellSize * sc.maxRadFrac < minR * 1.15 || sc.spawnProb <= 0.005) continue;
          const ix0 = Math.floor(dx * sc.gridFreq), iy0 = Math.floor(dy * sc.gridFreq), iz0 = Math.floor(dz * sc.gridFreq);
          const ss = cfg.seed + sc.seedOff;
          for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
            const cx = ix0 + ox, cy = iy0 + oy, cz = iz0 + oz;
            if (hash3Unit(cx, cy, cz, ss) > sc.spawnProb) continue;
            const jx = cx + 0.15 + hash3Unit(cx, cy, cz, ss + 17) * 0.7;
            const jy = cy + 0.15 + hash3Unit(cx, cy, cz, ss + 31) * 0.7;
            const jz = cz + 0.15 + hash3Unit(cx, cy, cz, ss + 47) * 0.7;
            const cl = Math.hypot(jx, jy, jz) || 1;
            const radius = (sc.minRadFrac + (sc.maxRadFrac - sc.minRadFrac) * Math.pow(hash3Unit(cx, cy, cz, ss + 73), 2.2)) * cellSize;
            if (radius < minR * 0.65) continue;
            const ddx = dx - jx / cl, ddy = dy - jy / cl, ddz = dz - jz / cl;
            const dsq = ddx * ddx + ddy * ddy + ddz * ddz;
            const maxI = radius * 2.4;
            if (dsq > maxI * maxI) continue;
            const d = Math.sqrt(dsq) / radius;
            const age = hash3Unit(cx, cy, cz, ss + 97);
            const depth = radius * (cfg.craterDepthRatioMin + hash3Unit(cx, cy, cz, ss + 127) * (cfg.craterDepthRatioMax - cfg.craterDepthRatioMin)) * (1 - age * 0.58) * cfg.craterHeightScale;
            const rimH = depth * 0.42 * (1 - age * 0.65);
            const rw = cfg.craterRimWidth + age * 0.14;
            let lb = 0;
            if (d < 1) {
              lb = Math.max(-depth * (1 - d * d), -depth * 0.6);
              if (radius >= cfg.craterLargeThreshold) lb += depth * 0.36 * (1 - age * 0.5) * Math.exp(-Math.pow(d / cfg.craterPeakWidth, 2));
              fm = Math.max(fm, smoothstep(0.95, 0.45, d) * (1 - age * 0.4));
            }
            const lr = rimH * Math.exp(-Math.pow((d - 1) / rw, 2));
            rm = Math.max(rm, Math.exp(-Math.pow((d - 1) / (rw * 1.1), 2)) * (1 - age * 0.65));
            const le = d > 1 ? rimH * cfg.craterEjectaFactor * Math.pow(d, -3) : 0;
            bowl = smin(bowl, lb, cfg.craterBlendK);
            rim = smax(rim, lr, cfg.craterBlendK * 0.6);
            ej = smax(ej, le, cfg.craterBlendK * 0.5);
          }
        }
        return { delta: bowl + rim + ej, floorMask: clamp01(fm), rimMask: clamp01(rm) };
      }
      function sampleTerrainInfo(cfg, nx, ny, nz, vs) {
        const len = Math.hypot(nx, ny, nz) || 1;
        const dx = nx / len, dy = ny / len, dz = nz / len;
        if (cfg.isGas) {
          const wx = fbm3DSigned(dx * cfg.warpFreq + 1.7, dy * cfg.warpFreq + 9.2, dz * cfg.warpFreq + 3.1, cfg.seed + 211, 2, 2, 0.5);
          const wz = fbm3DSigned(dx * cfg.warpFreq + 4.1, dy * cfg.warpFreq + 6.5, dz * cfg.warpFreq + 1.3, cfg.seed + 419, 2, 2, 0.5);
          return { height: fbm3DSigned((dx + wx * 0.22) * 3.2, dy * 3.2, (dz + wz * 0.22) * 3.2, cfg.seed + 71, 3, 2, 0.5) * 0.55, craterFloor: 0, craterRim: 0, ridgeMask: 0, mountainMask: 0, valleyAO: 0 };
        }
        const maxFreq = vs > 1e-6 ? 0.45 / vs : 1e9;
        const wf = cfg.warpFreq, wa = cfg.warpAmp;
        const px = dx + wa * fbm3DSigned(dx * wf + 1.7, dy * wf + 9.2, dz * wf + 3.1, cfg.seed + 211, 2, cfg.lacunarity, cfg.gain);
        const py = dy + wa * fbm3DSigned(dx * wf + 8.3, dy * wf + 2.8, dz * wf + 5.7, cfg.seed + 317, 2, cfg.lacunarity, cfg.gain);
        const pz = dz + wa * fbm3DSigned(dx * wf + 4.1, dy * wf + 6.5, dz * wf + 1.3, cfg.seed + 419, 2, cfg.lacunarity, cfg.gain);
        const mf = cfg.maskFreq;
        const hm = smoothstep(cfg.highlandEdge0, cfg.highlandEdge1, fbm3DSigned(dx * mf + 5.2, dy * mf + 1.3, dz * mf + 7.9, cfg.seed + 503, 2, 2, 0.5));
        const mm = smoothstep(cfg.mountainEdge0, cfg.mountainEdge1, fbm3DSigned(px * mf * 1.15 - 3.4, py * mf * 1.15 + 4.1, pz * mf * 1.15 - 2.6, cfg.seed + 613, 2, 2, 0.5));
        const pBase = fbm3DSigned(px * cfg.plainsFreq, py * cfg.plainsFreq, pz * cfg.plainsFreq, cfg.seed + 101, 3, cfg.lacunarity, cfg.gain);
        let pDet = 0;
        if (cfg.detailFreq < maxFreq) {
          let ds = 0, da = 0.5, df = cfg.detailFreq, dn = 0;
          for (let i = 0; i < cfg.detailOctaves; i++) { if (df > maxFreq) break; ds += valueNoise3DWithDeriv(px * df, py * df, pz * df, cfg.seed + 907 + i * 1013)[0] * da; dn += da; df *= cfg.lacunarity; da *= cfg.gain; }
          pDet = dn > 0 ? ds / dn : 0;
        }
        const plainsH = pBase * cfg.plainsAmp + pDet * cfg.plainsDetailAmp;
        let bs = 0, ba = 0.5, bf = cfg.billowFreq, bn = 0, bdx = 0, bdy = 0, bdz = 0;
        for (let i = 0; i < cfg.billowOctaves; i++) {
          if (bf > maxFreq) break;
          const [v, gx, gy, gz] = valueNoise3DWithDeriv(px * bf, py * bf, pz * bf, cfg.seed + 1400 + i * 977);
          const sgn = v >= 0 ? 1 : -1;
          const ea = ba / (1 + cfg.erosionK * 0.45 * (bdx * bdx + bdy * bdy + bdz * bdz));
          bs += Math.abs(v) * ea; bn += ba; bdx += gx * sgn * ea * 0.6; bdy += gy * sgn * ea * 0.6; bdz += gz * sgn * ea * 0.6;
          bf *= cfg.lacunarity; ba *= cfg.gain;
        }
        const billowH = bn > 0 ? (bs / bn) * cfg.highlandAmp : 0;
        let rs = 0, ra = 0.5, rf = cfg.ridgeFreq, rn = 0, w = 1, rdx = 0, rdy = 0, rdz = 0;
        for (let i = 0; i < cfg.ridgeOctaves; i++) {
          if (rf > maxFreq) break;
          const [v, gx, gy, gz] = valueNoise3DWithDeriv(px * rf, py * rf, pz * rf, cfg.seed + 2400 + i * 1013);
          const av = Math.abs(v);
          let n = (1 - av); n = n * n * w; w = clamp01(n * 2);
          const ea = ra / (1 + cfg.erosionK * (rdx * rdx + rdy * rdy + rdz * rdz));
          rs += n * ea; rn += ra;
          const df = -2 * (1 - av) * (v >= 0 ? 1 : -1) * ea * 0.5;
          rdx += gx * df; rdy += gy * df; rdz += gz * df;
          rf *= cfg.lacunarity; ra *= cfg.gain;
        }
        const ridgeNorm = rn > 0 ? rs / rn : 0;
        let h = plainsH * (1 - hm) + (plainsH * 0.45 + billowH) * hm;
        if (cfg.mountainAmp > 0.001) h = h * (1 - mm) + (billowH * 0.35 + ridgeNorm * cfg.mountainAmp) * mm; if (cfg.kind === 'ice') { const ck = Math.abs(fbm3DSigned(px * 9.5, py * 9.5, pz * 9.5, cfg.seed + 733, 2, 2, 0.5)); if (ck < 0.07) h -= (0.07 - ck) * 2.1; h += ridgeNorm * 0.24; }
        const cr = sampleCraters3D(cfg, dx, dy, dz, vs);
        h += cr.delta;
        return { height: h + cfg.baseOffset, craterFloor: cr.floorMask, craterRim: cr.rimMask, ridgeMask: clamp01(ridgeNorm * mm * 1.3), mountainMask: mm, valleyAO: clamp01((0.12 - h) * 1.4 + cr.floorMask * 0.65) };
      }
      function sampleTerrainColor(cfg, pal, nx, ny, nz, info, slope) {
        const h = info.height;
        if (cfg.isGas) return lerpRgb(pal[1], pal[3], clamp01(h + 0.5));
        const t = clamp01((h + 0.16) / 0.92);
        let rgb;
        if (cfg.kind === "oceanic") {
          rgb = h < 0.005 ? pal[0] : (slope > 0.28 ? lerpRgb([0.34, 0.31, 0.27], pal[2], 0.3) : (t < 0.6 ? lerpRgb(pal[1], pal[2], t / 0.6) : lerpRgb(pal[2], pal[3], (t - 0.6) / 0.4)));
        } else if (cfg.kind === "volcanic") {
          rgb = t < 0.45 ? lerpRgb(pal[0], pal[1], t / 0.45) : lerpRgb(pal[1], pal[2], (t - 0.45) / 0.55);
          if (Math.abs(fbm3DSigned(nx * 14, ny * 14, nz * 14, cfg.seed + 411, 2, 2, 0.5)) < 0.08 && h < 0.08) rgb = lerpRgb(rgb, pal[3], 0.85);
        } else {
          rgb = t < 0.38 ? lerpRgb(pal[1], pal[2], t / 0.38) : lerpRgb(pal[2], pal[3], (t - 0.38) / 0.62);
          const patch = fbm3DSigned(nx * cfg.colorPatchFreq, ny * cfg.colorPatchFreq, nz * cfg.colorPatchFreq, cfg.seed + 881, 2, 2, 0.5);
          rgb = lerpRgb(rgb, patch > 0 ? pal[3] : pal[0], Math.abs(patch) * cfg.dustColorBlend);
          if (slope > 0.14) rgb = lerpRgb(rgb, pal[0], clamp01((slope - 0.14) * 2.4) * 0.72);
          const bm = clamp01(info.craterRim * 0.6 + info.ridgeMask * 0.45);
          if (bm > 0.01) rgb = lerpRgb(rgb, pal[3], bm * 0.42);
          if (info.craterFloor > 0.01) rgb = lerpRgb(rgb, pal[0], info.craterFloor * 0.4);
        }
        const ao = 1 - info.valleyAO * cfg.aoStrength;
        return [rgb[0] * ao, rgb[1] * ao, rgb[2] * ao];
      }
      const FACE_BASIS = ${JSON.stringify(FACE_BASIS)};
      ${buildChunkArrays.toString()}
      self.onmessage = function(e) {
        const { key, cfg, pal, radius, heightScale, face, u0, v0, u1, v1, seg, skirtDepth } = e.data;
        const data = buildChunkArrays(cfg, pal, radius, heightScale, face, u0, v0, u1, v1, seg, skirtDepth);
        self.postMessage({ key, ...data }, [data.positions.buffer, data.normals.buffer, data.colors.buffer, data.indices.buffer]);
      };
    `;
    const blob = new Blob([code], { type: "application/javascript" });
    return new Worker(URL.createObjectURL(blob));
  } catch {
    return null;
  }
}

export class CubeSphereLOD {
  constructor(cfg, pal, material, opts = {}) {
    this.cfg = cfg;
    this.pal = pal;
    this.material = material;
    this.radius = opts.radius ?? 1600;
    this.heightScale = opts.heightScale ?? cfg.surfaceAmp;
    this.seg = opts.seg ?? 32; // 33x33 vertices per chunk
    this.maxDepth = opts.maxDepth ?? 4;
    this.splitFactor = opts.splitFactor ?? 2.35;
    this.maxBuildsPerFrame = opts.maxBuildsPerFrame ?? 4;
    this.maxCache = opts.maxCache ?? 96;

    this.group = new THREE.Group();
    this.meshes = new Map();       // key -> Mesh
    this.cache = new Map();        // key -> typed arrays (LRU)
    this.inFlight = new Set();     // keys currently building in worker
    this.queue = [];
    this.worker = createChunkWorker();

    if (this.worker) {
      this.worker.onmessage = (e) => {
        const { key, positions, normals, colors, indices } = e.data;
        this.inFlight.delete(key);
        this._storeCache(key, { positions, normals, colors, indices });
        if (this._desiredKeys && this._desiredKeys.has(key) && !this.meshes.has(key)) {
          this._mountMesh(key, this.cache.get(key));
        }
      };
    }
  }

  _storeCache(key, data) {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, data);
    if (this.cache.size > this.maxCache) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
  }

  _mountMesh(key, data) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(data.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.frustumCulled = true;
    this.meshes.set(key, mesh);
    this.group.add(mesh);
  }

  _chunkCenter(face, u0, v0, u1, v1) {
    const [rVec, uVec, nVec] = FACE_BASIS[face];
    const u = 0.5 * (u0 + u1), v = 0.5 * (v0 + v1);
    const cx = nVec[0] + rVec[0] * u + uVec[0] * v;
    const cy = nVec[1] + rVec[1] * u + uVec[1] * v;
    const cz = nVec[2] + rVec[2] * u + uVec[2] * v;
    const len = Math.hypot(cx, cy, cz) || 1.0;
    return [cx / len * this.radius, cy / len * this.radius, cz / len * this.radius];
  }

  update(camLocalPos) {
    const desired = new Map();
    const stack = [];
    for (let face = 0; face < 6; face++) stack.push([face, -1, -1, 1, 1, 0]);

    while (stack.length > 0) {
      const [face, u0, v0, u1, v1, depth] = stack.pop();
      const [cx, cy, cz] = this._chunkCenter(face, u0, v0, u1, v1);
      const dist = Math.hypot(camLocalPos.x - cx, camLocalPos.y - cy, camLocalPos.z - cz);
      const size = (u1 - u0) * this.radius;

      if (depth < this.maxDepth && dist < size * this.splitFactor) {
        const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
        stack.push([face, u0, v0, um, vm, depth + 1]);
        stack.push([face, um, v0, u1, vm, depth + 1]);
        stack.push([face, u0, vm, um, v1, depth + 1]);
        stack.push([face, um, vm, u1, v1, depth + 1]);
      } else {
        const key = `${face}:${depth}:${u0.toFixed(4)}:${v0.toFixed(4)}`;
        desired.set(key, { face, u0, v0, u1, v1, depth, dist });
      }
    }

    this._desiredKeys = new Set(desired.keys());

    // Remove obsolete meshes
    for (const [key, mesh] of this.meshes.entries()) {
      if (!desired.has(key)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.meshes.delete(key);
      }
    }

    // Prioritize closest chunks first
    const missing = [];
    for (const [key, info] of desired.entries()) {
      if (this.meshes.has(key)) continue;
      const cached = this.cache.get(key);
      if (cached) {
        this._mountMesh(key, cached);
      } else if (!this.inFlight.has(key)) {
        missing.push([key, info]);
      }
    }
    missing.sort((a, b) => a[1].dist - b[1].dist);

    let built = 0;
    for (const [key, info] of missing) {
      if (built >= this.maxBuildsPerFrame) break;
      const skirtDepth = Math.max(4.0, (info.u1 - info.u0) * this.radius * 0.08);
      if (this.worker) {
        this.inFlight.add(key);
        this.worker.postMessage({
          key,
          cfg: this.cfg,
          pal: this.pal,
          radius: this.radius,
          heightScale: this.heightScale,
          face: info.face,
          u0: info.u0,
          v0: info.v0,
          u1: info.u1,
          v1: info.v1,
          seg: this.seg,
          skirtDepth,
        });
      } else {
        const data = buildChunkArrays(this.cfg, this.pal, this.radius, this.heightScale, info.face, info.u0, info.v0, info.u1, info.v1, this.seg, skirtDepth);
        this._storeCache(key, data);
        this._mountMesh(key, data);
      }
      built++;
    }
  }

  dispose() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      this.group.remove(mesh);
    }
    this.meshes.clear();
    this.cache.clear();
    this.inFlight.clear();
  }
}

export { buildChunkArrays };
