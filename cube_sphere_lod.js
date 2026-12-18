/**
 * cube_sphere_lod.js — Walkable Sphere Cube-Quadtree LOD engine for STELLAR ATLAS.
 *
 * - 6 cube faces (+X, -X, +Y, -Y, +Z, -Z), each a quadtree of 33x33 chunks.
 * - vertex = normalize(cubePoint) * (radius + height).
 * - Distance-based quadtree splitting & merging around the camera.
 * - Inward-dropping edge skirts to hide cracks between adjacent LOD levels.
 * - Finite-difference normals directly from the pure height function (zero seams).
 * - Vertex-spacing octave clamping passed into sampleTerrainInfo() to stop shimmering.
 * - Inline Blob Web Worker (zero CORS/build-step issues on Vercel) synced 1-to-1
 *   with terrain_core.js, plus synchronous warmImmediate() for instant frame-1 ground.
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

  // Edge skirts dropping gently inward toward planet center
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
    colors[sBase * 3] = colors[srcIdx * 3] * 0.90;
    colors[sBase * 3 + 1] = colors[srcIdx * 3 + 1] * 0.90;
    colors[sBase * 3 + 2] = colors[srcIdx * 3 + 2] * 0.90;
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

  addSkirtEdge((i) => i);
  addSkirtEdge((i) => seg * vertW + i);
  addSkirtEdge((i) => i * vertW);
  addSkirtEdge((i) => i * vertW + seg);

  return { positions, normals, colors, indices };
}

// Inline Blob Web Worker synced 1-to-1 with terrain_core.js
function createChunkWorker() {
  if (typeof Worker === "undefined" || typeof Blob === "undefined") return null;
  try {
    const code = `
      function clamp01(t) { return t < 0 ? 0 : (t > 1 ? 1 : t); }
      function fract(x) { return x - Math.floor(x); }
      function lerp(a, b, t) { return a + (b - a) * t; }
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
      function hash1Unit(i, seed) {
        let h = (i * 374761393 + seed * 1274126177) | 0;
        h = (h ^ (h >>> 13)) | 0;
        h = Math.imul(h, 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296.0;
      }
      function angleNoise(angle, freq, seed) {
        const x = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * freq;
        const i0 = Math.floor(x), f = x - i0, u = f * f * (3 - 2 * f);
        const mod = Math.max(1, Math.round(freq));
        const a = hash1Unit(i0 % mod, seed) * 2 - 1;
        const b = hash1Unit((i0 + 1) % mod, seed) * 2 - 1;
        return a + (b - a) * u;
      }
      const GRADS = [
        [1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],
        [0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1],[1,1,0],[-1,1,0],[0,-1,1],[0,-1,-1]
      ];
      function gradDot(ix, iy, iz, fx, fy, fz, seed) {
        const g = GRADS[hash3U32(ix, iy, iz, seed) & 15];
        return [g[0]*fx + g[1]*fy + g[2]*fz, g[0], g[1], g[2]];
      }
      function gradNoise3DWithDeriv(x, y, z, seed) {
        const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
        const fx = x - ix, fy = y - iy, fz = z - iz;
        const ux = fx*fx*fx*(fx*(fx*6-15)+10), uy = fy*fy*fy*(fy*(fy*6-15)+10), uz = fz*fz*fz*(fz*(fz*6-15)+10);
        const dux = 30*fx*fx*(fx*(fx-2)+1), duy = 30*fy*fy*(fy*(fy-2)+1), duz = 30*fz*fz*(fz*(fz-2)+1);
        const [va,gax,gay,gaz] = gradDot(ix,iy,iz,fx,fy,fz,seed);
        const [vb,gbx,gby,gbz] = gradDot(ix+1,iy,iz,fx-1,fy,fz,seed);
        const [vc,gcx,gcy,gcz] = gradDot(ix,iy+1,iz,fx,fy-1,fz,seed);
        const [vd,gdx,gdy,gdz] = gradDot(ix+1,iy+1,iz,fx-1,fy-1,fz,seed);
        const [ve,gex,gey,gez] = gradDot(ix,iy,iz+1,fx,fy,fz-1,seed);
        const [vf,gfx,gfy,gfz] = gradDot(ix+1,iy,iz+1,fx-1,fy,fz-1,seed);
        const [vg,ggx,ggy,ggz] = gradDot(ix,iy+1,iz+1,fx,fy-1,fz-1,seed);
        const [vh,ghx,ghy,ghz] = gradDot(ix+1,iy+1,iz+1,fx-1,fy-1,fz-1,seed);
        const k1=vb-va, k2=vc-va, k3=ve-va, k4=va-vb-vc+vd, k5=va-vc-ve+vg, k6=va-vb-ve+vf, k7=-va+vb+vc-vd+ve-vf-vg+vh;
        const val = va + k1*ux + k2*uy + k3*uz + k4*ux*uy + k5*uy*uz + k6*uz*ux + k7*ux*uy*uz;
        const gx = gax+(gbx-gax)*ux+(gcx-gax)*uy+(gex-gax)*uz+(gax-gbx-gcx+gdx)*ux*uy+(gax-gcx-gex+ggx)*uy*uz+(gax-gbx-gex+gfx)*uz*ux+(-gax+gbx+gcx-gdx+gex-gfx-ggx+ghx)*ux*uy*uz;
        const gy = gay+(gby-gay)*ux+(gcy-gay)*uy+(gey-gay)*uz+(gay-gby-gcy+gdy)*ux*uy+(gay-gcy-gey+ggy)*uy*uz+(gay-gby-gey+gfy)*uz*ux+(-gay+gby+gcy-gdy+gey-gfy-ggy+ghy)*ux*uy*uz;
        const gz = gaz+(gbz-gaz)*ux+(gcz-gaz)*uy+(gez-gaz)*uz+(gaz-gbz-gcz+gdz)*ux*uy+(gaz-gcz-gez+ggz)*uy*uz+(gaz-gbz-gez+gfz)*uz*ux+(-gaz+gbz+gcz-gdz+gez-gfz-ggz+ghz)*ux*uy*uz;
        return [val, gx+dux*(k1+k4*uy+k6*uz+k7*uy*uz), gy+duy*(k2+k5*uz+k4*ux+k7*uz*ux), gz+duz*(k3+k6*ux+k5*uy+k7*ux*uy)];
      }
      function fbm3DSigned(x, y, z, seed, oct, lac=2, gain=0.5) {
        let sum=0, amp=0.5, freq=1, norm=0;
        for (let i=0; i<oct; i++) { sum += gradNoise3DWithDeriv(x*freq,y*freq,z*freq,seed+i*1013)[0]*amp; norm+=amp; freq*=lac; amp*=gain; }
        return sum / Math.max(1e-6, norm);
      }
      function sampleCraters3D(cfg, dx, dy, dz, minR) {
        if (!cfg.craterScales || !cfg.craterScales.length || cfg.craterDensity <= 0.001) return { delta:0, floorMask:0, rimMask:0, wallMask:0, ejectaRayMask:0, floorEdgeAO:0 };
        let fa=0, ra=0, ea=0, fm=0, rm=0, wm=0, em=0, ao=0;
        for (let s=0; s<cfg.craterScales.length; s++) {
          const sc = cfg.craterScales[s];
          const cs = 1/sc.gridFreq;
          if (cs*sc.maxRadFrac < minR*1.15 || sc.spawnProb <= 0.005) continue;
          const ix0=Math.floor(dx*sc.gridFreq), iy0=Math.floor(dy*sc.gridFreq), iz0=Math.floor(dz*sc.gridFreq), ss=cfg.seed+sc.seedOff;
          for (let ox=-1; ox<=1; ox++) for (let oy=-1; oy<=1; oy++) for (let oz=-1; oz<=1; oz++) {
            const cx=ix0+ox, cy=iy0+oy, cz=iz0+oz;
            if (hash3Unit(cx,cy,cz,ss) > sc.spawnProb) continue;
            const jx=cx+0.16+hash3Unit(cx,cy,cz,ss+17)*0.68, jy=cy+0.16+hash3Unit(cx,cy,cz,ss+31)*0.68, jz=cz+0.16+hash3Unit(cx,cy,cz,ss+47)*0.68;
            const cl=Math.hypot(jx,jy,jz)||1, cnx=jx/cl, cny=jy/cl, cnz=jz/cl;
            const radius=(sc.minRadFrac+(sc.maxRadFrac-sc.minRadFrac)*Math.pow(hash3Unit(cx,cy,cz,ss+73),2))*cs;
            if (radius < minR*0.6) continue;
            const ddx=dx-cnx, ddy=dy-cny, ddz=dz-cnz, dsq=ddx*ddx+ddy*ddy+ddz*ddz, maxI=radius*2.9;
            if (dsq > maxI*maxI) continue;
            const dRaw = Math.sqrt(dsq)/radius;
            const urx=Math.abs(cny)<0.9?0:1, ury=Math.abs(cny)<0.9?1:0;
            const tx=ury*cnz, ty=-urx*cnz, tz=urx*cny-ury*cnx, tl=Math.hypot(tx,ty,tz)||1;
            const ux=tx/tl, uy=ty/tl, uz=tz/tl, vx=cny*uz-cnz*uy, vy=cnz*ux-cnx*uz, vz=cnx*uy-cny*ux;
            const pxL=ddx*ux+ddy*uy+ddz*uz, pyL=ddx*vx+ddy*vy+ddz*vz, angle=Math.atan2(pyL,pxL), cSeed=hash3U32(cx,cy,cz,ss+193);
            const isComplex = radius >= cfg.craterTransitionRadius;
            const d = dRaw * (1 + 0.08*angleNoise(angle,3,cSeed) + (isComplex ? 0.032*Math.cos(angle*(5+(cSeed%3))+(cSeed%7)) : 0));
            const age = hash3Unit(cx,cy,cz,ss+97), diam = radius*2;
            const rawD = isComplex ? diam*(0.14+0.08*(1-clamp01((radius-cfg.craterTransitionRadius)/0.14))) : diam*0.28;
            const depth = rawD*(1-age*0.40), rimH = diam*0.085*(1-age*0.52)*(1+0.24*angleNoise(angle,5,cSeed+11));
            const floorR = isComplex ? 0.55 : 0.22;
            let lb=0;
            if (d<1) {
              if (isComplex) {
                if (d<floorR) {
                  lb = -depth + (age*0.28+0.06)*depth*fbm3DSigned(dx*32,dy*32,dz*32,cSeed+41,2) + (age>0.45?depth*0.08*age*Math.sin(pxL*140):0);
                  fm = Math.max(fm, smoothstep(floorR,floorR*0.72,d)*(1-age*0.35));
                  ao = Math.max(ao, smoothstep(floorR*0.55,floorR*0.98,d)*0.85);
                } else {
                  const t=smoothstep(floorR,1,d), steps=3+(cSeed%3), tS=(Math.floor(t*steps)+smoothstep(0,1,fract(t*steps)))/steps;
                  const t2=clamp01(lerp(t,tS,lerp(0.62,0.18,age)) + 0.12*angleNoise(angle,9,cSeed+23)*(1-Math.abs(t-0.5)*2));
                  lb=lerp(-depth,0,t2);
                  wm=Math.max(wm,(1-age*0.45)*(0.65+0.35*Math.abs(angleNoise(angle,14,cSeed+37))));
                  ao=Math.max(ao,smoothstep(0.32,0,t)*0.9);
                }
                if (d<0.34) {
                  const peakH = depth*(0.32+hash3Unit(cx,cy,cz,ss+151)*0.18)*(1-age*0.45);
                  const pn = gradNoise3DWithDeriv(dx*38,dy*38,dz*38,cSeed+67)[0];
                  lb += peakH*Math.exp(-Math.pow(d/0.15,2))*(0.65+0.45*(1-Math.sqrt(pn*pn+0.02)));
                }
              } else {
                lb = -depth*(1-Math.pow(d,2.8));
                fm = Math.max(fm, smoothstep(0.82,0.25,d)*(1-age*0.35));
                wm = Math.max(wm, smoothstep(0.35,0.92,d)*(1-age*0.4));
                ao = Math.max(ao, smoothstep(0.55,0.15,d)*0.65);
              }
            }
            const rw = 0.048 + age*0.055;
            const lr = rimH*Math.exp(-Math.pow((d-1)/rw,2));
            rm = Math.max(rm, Math.exp(-Math.pow((d-1)/(rw*1.15),2))*(1-age*0.55));
            let le = 0;
            if (d>1 && d<2.8) {
              const fade=smoothstep(2.8,1.05,d), rays=0.5+0.5*angleNoise(angle,16,cSeed+83);
              le = rimH*0.5*Math.pow(d,-3)*fade*(0.75+0.45*rays)*(0.72+0.45*fbm3DSigned(dx*26,dy*26,dz*26,cSeed+91,2)*smoothstep(2,1,d));
              em = Math.max(em, rays*fade*Math.pow(d,-1.6)*(1-age*0.7));
            }
            fa=smin(fa,lb,cfg.craterBlendK); ra=smax(ra,lr,cfg.craterBlendK*0.5); ea=smax(ea,le,cfg.craterBlendK*0.4);
          }
        }
        return { delta:fa+ra+ea, floorMask:clamp01(fm), rimMask:clamp01(rm), wallMask:clamp01(wm), ejectaRayMask:clamp01(em), floorEdgeAO:clamp01(ao) };
      }
      function _raw(cfg, dx, dy, dz, vs) {
        if (cfg.isGas) {
          const wf=cfg.warpFreq, wx=fbm3DSigned(dx*wf+1.7,dy*wf+9.2,dz*wf+3.1,cfg.seed+211,3), wz=fbm3DSigned(dx*wf+4.1,dy*wf+6.5,dz*wf+1.3,cfg.seed+419,3);
          const band=Math.sin((dz+wz*0.35)*10.5+wx*2.4)*0.32, bill=Math.abs(fbm3DSigned((dx+wx*0.38)*4.5,dy*4.5,(dz+wz*0.38)*4.5,cfg.seed+71,4))*1.15;
          const gust=fbm3DSigned((dx+wz*0.25)*12,dy*12,(dz+wx*0.25)*12,cfg.seed+911,2)*0.22;
          const h=band+bill+gust-0.35;
          return { height:h, craterFloor:0, craterRim:0, craterWall:0, ejectaRay:0, ridgeMask:clamp01(bill*0.8), mountainMask:0, valleyAO:clamp01(0.35-h*0.85) };
        }
        const maxF = vs>1e-6 ? 0.45/vs : 1e9;
        const wf=cfg.warpFreq, wa=cfg.warpAmp;
        const px=dx+wa*fbm3DSigned(dx*wf+1.7,dy*wf+9.2,dz*wf+3.1,cfg.seed+211,2);
        const py=dy+wa*fbm3DSigned(dx*wf+8.3,dy*wf+2.8,dz*wf+5.7,cfg.seed+317,2);
        const pz=dz+wa*fbm3DSigned(dx*wf+4.1,dy*wf+6.5,dz*wf+1.3,cfg.seed+419,2);
        const mf=cfg.maskFreq;
        const hm=smoothstep(cfg.highlandEdge0,cfg.highlandEdge1,fbm3DSigned(dx*mf+5.2,dy*mf+1.3,dz*mf+7.9,cfg.seed+503,2));
        const mm=smoothstep(cfg.mountainEdge0,cfg.mountainEdge1,fbm3DSigned(px*mf*1.1-3.4,py*mf*1.1+4.1,pz*mf*1.1-2.6,cfg.seed+613,2));
        const plainsH = (fbm3DSigned(px*cfg.plainsFreq,py*cfg.plainsFreq,pz*cfg.plainsFreq,cfg.seed+101,cfg.plainsOctaves) + (cfg.detailFreq<maxF?fbm3DSigned(px*cfg.detailFreq,py*cfg.detailFreq,pz*cfg.detailFreq,cfg.seed+907,cfg.detailOctaves)*0.25:0)) * ((1/cfg.plainsFreq)*cfg.plainsSlopeFactor);
        let hSum=0, hFreq=cfg.hillFreq, hdx=0, hdy=0, hdz=0;
        for (let i=0;i<cfg.hillOctaves;i++){
          if(hFreq>maxF)break; const amp=(1/hFreq)*cfg.hillSlopeFactor;
          const [v,gx,gy,gz]=gradNoise3DWithDeriv(px*hFreq,py*hFreq,pz*hFreq,cfg.seed+1400+i*977);
          const sgn=v>=0?1:-1, ea=amp/(1+cfg.erosionK*0.5*(hdx*hdx+hdy*hdy+hdz*hdz));
          hSum+=Math.sqrt(v*v+0.015)*ea; hdx+=gx*sgn*ea*0.7; hdy+=gy*sgn*ea*0.7; hdz+=gz*sgn*ea*0.7; hFreq*=cfg.lacunarity;
        }
        let rSum=0, rNorm=0, rFreq=cfg.mountainFreq, w=1, rdx=0, rdy=0, rdz=0, rRaw=0;
        if (cfg.mountainSlopeFactor>0.001 && mm>0.001) {
          const bWl=1/cfg.mountainFreq;
          for (let i=0;i<cfg.mountainOctaves;i++){
            if(rFreq>maxF)break; const amp=(1/rFreq)*cfg.mountainSlopeFactor;
            const [v,gx,gy,gz]=gradNoise3DWithDeriv(px*rFreq,py*rFreq,pz*rFreq,cfg.seed+2400+i*1013);
            const sA=Math.sqrt(v*v+cfg.ridgeSmoothEps), bR=Math.max(0,1-sA), sh=Math.pow(bR,cfg.ridgePower)*w;
            w=Math.min(cfg.ridgeWeightCap,Math.max(0,sh*1.4));
            const ea=amp/(1+cfg.erosionK*(rdx*rdx+rdy*rdy+rdz*rdz));
            rSum+=sh*ea; rNorm+=amp; if(i===0)rRaw=sh;
            const df=-cfg.ridgePower*Math.pow(Math.max(1e-4,bR),cfg.ridgePower-1)*(v/sA)*ea*0.5;
            rdx+=gx*df; rdy+=gy*df; rdz+=gz*df; rFreq*=cfg.lacunarity;
          }
          if(rNorm>1e-6) rSum=(rSum/rNorm)*(bWl*cfg.mountainSlopeFactor*2.85);
        }
        const mb=Math.pow(mm,1.5), base=plainsH+hSum*hm;
        let h=base+smax(0,mb*rSum,cfg.talusBlend)-cfg.talusBlend*0.25;
        if(cfg.kind==='ice'){const ck=Math.abs(fbm3DSigned(px*9.5,py*9.5,pz*9.5,cfg.seed+733,2)); if(ck<0.06) h-=(0.06-ck)*0.14;}
        const cr=sampleCraters3D(cfg,dx,dy,dz,vs); h+=cr.delta;
        return { height:h+cfg.baseOffset, craterFloor:cr.floorMask, craterRim:cr.rimMask, craterWall:cr.wallMask, ejectaRay:cr.ejectaRayMask, ridgeMask:clamp01(rRaw*mb*1.4), mountainMask:mb, valleyAO:clamp01(cr.floorEdgeAO*0.72+cr.floorMask*0.28+(0.02-h)*3.5) };
      }
      function applyBlastCraters(cfg, dx, dy, dz, info) {
        if(!cfg.blastCraters || !cfg.blastCraters.length) return info;
        let bMask=0, bRim=0;
        for(let i=0;i<cfg.blastCraters.length;i++){
          const bc=cfg.blastCraters[i];
          const dot=dx*bc.dx+dy*bc.dy+dz*bc.dz;
          if(dot<Math.cos(bc.r*2.15)) continue;
          const d=Math.acos(Math.max(-1,Math.min(1,dot)))/bc.r;
          if(d<1){ const ff=Math.min(1,(1-d*d)*1.45); info.height-=bc.depth*ff*ff; bMask=Math.max(bMask,Math.min(1,(1-d)*2.2)); }
          else if(d<2.1){ const t=(d-1)/1.1, rim=Math.exp(-Math.pow((d-1.06)/0.24,2))*(1-t*0.5); info.height+=bc.rimH*rim; bRim=Math.max(bRim,rim*0.9); }
          if(d>=0.85&&d<1.45){ info.height+=bc.rimH*0.45*Math.exp(-Math.pow((d-1.02)/0.16,2)); }
        }
        if(bMask>0) info.blastMask=bMask;
        if(bRim>0) info.blastRim=bRim;
        return info;
      }
      function sampleTerrainInfo(cfg, nx, ny, nz, vs) {
        const l=Math.hypot(nx,ny,nz)||1, dx=nx/l, dy=ny/l, dz=nz/l;
        const info=_raw(cfg,dx,dy,dz,vs);
        if(cfg.isGas || info.craterWall>0.04 || info.craterRim>0.04) return applyBlastCraters(cfg,dx,dy,dz,info);
        const eps=0.008;
        const hx=_raw(cfg,dx+eps,dy,dz,vs).height-info.height, hz=_raw(cfg,dx,dy,dz+eps,vs).height-info.height;
        const rs=Math.hypot(hx,hz)/eps;
        const mt=Math.tan((lerp(cfg.maxSlopeDeg,cfg.localCliffDeg,smoothstep(0.18,0.42,fbm3DSigned(dx*5,dy*5,dz*5,cfg.seed+887,2)))*Math.PI)/180);
        if(rs>mt*0.75){
          const hxm=_raw(cfg,dx-eps,dy,dz,vs).height, hzm=_raw(cfg,dx,dy,dz-eps,vs).height;
          const mean=0.25*(info.height+hx+info.height+hz+hxm+hzm);
          const comp=mt*(0.75+cfg.slopeLimitSoftness*Math.tanh((rs-mt*0.75)/(mt*cfg.slopeLimitSoftness)));
          info.height=lerp(mean,info.height,comp/Math.max(1e-5,rs));
        }
        return applyBlastCraters(cfg,dx,dy,dz,info);
      }
      function sampleTerrainColor(cfg, pal, nx, ny, nz, info, slope) {
        const h=info.height;
        if(cfg.isGas){
          const t=clamp01(h*0.95+0.52), b=t<0.35?lerpRgb(pal[0],pal[1],t/0.35):(t<0.72?lerpRgb(pal[1],pal[2],(t-0.35)/0.37):lerpRgb(pal[2],pal[3],(t-0.72)/0.28));
          const sw=fbm3DSigned(nx*5,ny*5,nz*5,cfg.seed+619,2), tn=lerpRgb(b,sw>0?pal[3]:pal[0],Math.abs(sw)*0.24), ao=1-info.valleyAO*0.36;
          return [tn[0]*ao,tn[1]*ao,tn[2]*ao];
        }
        const t=clamp01((h+0.04)/0.30);
        let rgb;
        if(cfg.kind==='oceanic') rgb=h<0?pal[0]:(slope>0.22?lerpRgb([0.34,0.31,0.27],pal[2],0.28):(t<0.62?lerpRgb(pal[1],pal[2],t/0.62):lerpRgb(pal[2],pal[3],(t-0.62)/0.38)));
        else if(cfg.kind==='ice'){ rgb=t<0.35?lerpRgb(pal[0],pal[1],t/0.35):(t<0.72?lerpRgb(pal[1],pal[2],(t-0.35)/0.37):lerpRgb(pal[2],pal[3],(t-0.72)/0.28)); if(slope>0.14)rgb=lerpRgb(rgb,pal[0],clamp01((slope-0.14)*2.5)*0.76); if(info.ridgeMask>0.02)rgb=lerpRgb(rgb,[0.95,0.98,1],info.ridgeMask*0.55); }
        else if(cfg.kind==='volcanic'){ rgb=t<0.45?lerpRgb(pal[0],pal[1],t/0.45):lerpRgb(pal[1],pal[2],(t-0.45)/0.55); if(Math.abs(fbm3DSigned(nx*14,ny*14,nz*14,cfg.seed+411,2))<0.08&&h<0.02)rgb=lerpRgb(rgb,pal[3],0.85); }
        else { rgb=t<0.4?lerpRgb(pal[1],pal[2],t/0.4):lerpRgb(pal[2],pal[3],(t-0.4)/0.6); const pt=fbm3DSigned(nx*cfg.colorPatchFreq,ny*cfg.colorPatchFreq,nz*cfg.colorPatchFreq,cfg.seed+881,2); rgb=lerpRgb(rgb,pt>0?pal[3]:pal[0],Math.abs(pt)*cfg.dustColorBlend); if(slope>0.14)rgb=lerpRgb(rgb,pal[0],clamp01((slope-0.14)*2.2)*0.7); }
        if(info.craterWall>0.02){ const st=fbm3DSigned(nx*28,ny*28,nz*28,cfg.seed+1777,2); const pd=[Math.min(1,pal[3][0]*1.12),Math.min(1,pal[3][1]*1.08),Math.min(1,pal[3][2]*1.04)], dr=[pal[0][0]*0.58,pal[0][1]*0.46,pal[0][2]*0.38]; rgb=lerpRgb(rgb,st>0.08?lerpRgb(rgb,pd,0.58):lerpRgb(rgb,dr,0.68),info.craterWall*0.78); }
        if(info.craterFloor>0.02) rgb=lerpRgb(rgb,[pal[0][0]*0.82,pal[0][1]*0.76,pal[0][2]*0.72],info.craterFloor*0.52);
        const wl=[Math.min(1,pal[3][0]*1.10),Math.min(1,pal[3][1]*1.06),pal[3][2]*0.98];
        if(info.craterRim>0.02) rgb=lerpRgb(rgb,wl,info.craterRim*0.68);
        if(info.ejectaRay>0.02) rgb=lerpRgb(rgb,wl,info.ejectaRay*0.30);
        if(cfg.kind!=='volcanic'&&!cfg.isGas){ const sn=fbm3DSigned(nx*14,ny*14,nz*14,cfg.seed+1999,2)*0.14; const sa=Math.max(smoothstep(0.84,0.98,t+sn*0.55),smoothstep(0.58,0.82,info.ridgeMask+sn*0.45))*(slope<0.42?1:0.45); if(sa>0.01)rgb=lerpRgb(rgb,[0.95,0.96,0.98],Math.min(0.95,sa*0.92)); }
        if(info.blastMask>0.01){ const bm=clamp01(info.blastMask); const dirt=cfg.isEarth?[0.34,0.23,0.13]:[0.08,0.065,0.055]; const deep=cfg.isEarth?[0.20,0.13,0.075]:[0.32,0.10,0.02]; rgb=lerpRgb(rgb,dirt,cfg.isEarth?Math.min(1,bm*1.65):bm*0.88); if(bm>0.65) rgb=lerpRgb(rgb,deep,(bm-0.65)*(cfg.isEarth?2.1:1.6)); }
        if(info.blastRim>0.02) rgb=lerpRgb(rgb,cfg.isEarth?[0.46,0.34,0.22]:[0.16,0.13,0.10],clamp01(info.blastRim)*(cfg.isEarth?0.85:0.65));
        const ao=1-info.valleyAO*cfg.aoStrength;
        return [rgb[0]*ao,rgb[1]*ao,rgb[2]*ao];
      }
      const FACE_BASIS = ${JSON.stringify(FACE_BASIS)};
      ${buildChunkArrays.toString()}
      self.onmessage = function(e) {
        const { key, gen, cfg, pal, radius, heightScale, face, u0, v0, u1, v1, seg, skirtDepth } = e.data;
        const data = buildChunkArrays(cfg, pal, radius, heightScale, face, u0, v0, u1, v1, seg, skirtDepth);
        self.postMessage({ key, gen, ...data }, [data.positions.buffer, data.normals.buffer, data.colors.buffer, data.indices.buffer]);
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
    this.radius = opts.radius ?? 1000;
    this.heightScale = opts.heightScale ?? cfg.surfaceAmp;
    this.seg = opts.seg ?? 32; // 33x33 vertices per chunk
    this.maxDepth = opts.maxDepth ?? 4;
    this.splitFactor = opts.splitFactor ?? 2.35;
    this.maxBuildsPerFrame = opts.maxBuildsPerFrame ?? 4;
    this.maxCache = opts.maxCache ?? 128;

    this.group = new THREE.Group();
    this.meshes = new Map();
    this.cache = new Map();
    this.inFlight = new Set();
    this._gen = 0;
    this.worker = createChunkWorker();

    if (this.worker) {
      this.worker.onmessage = (e) => {
        const { key, gen, positions, normals, colors, indices } = e.data;
        if (gen !== undefined && gen !== this._gen) return;
        this.inFlight.delete(key);
        const data = { positions, normals, colors, indices };
        this._storeCache(key, data);
        if (this._desiredKeys && this._desiredKeys.has(key)) {
          const prev = this.meshes.get(key);
          if (prev) {
            this.group.remove(prev);
            prev.geometry.dispose();
            this.meshes.delete(key);
          }
          this._mountMesh(key, data);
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

  _collectDesired(camLocalPos) {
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
    return desired;
  }

  /**
   * Synchronously build the closest chunks right on frame 1 so the player
   * never spawns above empty sky.
   */
  warmImmediate(camLocalPos, maxSync = 8) {
    const desired = this._collectDesired(camLocalPos);
    this._desiredKeys = new Set(desired.keys());
    const list = [...desired.entries()].sort((a, b) => a[1].dist - b[1].dist);
    let built = 0;
    for (const [key, info] of list) {
      if (built >= maxSync) break;
      if (this.meshes.has(key)) continue;
      const skirtDepth = Math.max(8.0, (info.u1 - info.u0) * this.radius * 0.045);
      const data = buildChunkArrays(this.cfg, this.pal, this.radius, this.heightScale, info.face, info.u0, info.v0, info.u1, info.v1, this.seg, skirtDepth);
      this._storeCache(key, data);
      this._mountMesh(key, data);
      built++;
    }
  }

  rebuildAll(camLocalPos) {
    this._gen++;
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      this.group.remove(mesh);
    }
    this.meshes.clear();
    this.cache.clear();
    this.inFlight.clear();
    this.warmImmediate(camLocalPos, 4);
  }

  /**
   * Non-blocking crater rebuild: keeps unaffected chunks intact and re-dispatches
   * only chunks overlapping the blast crater to the background Web Worker.
   * Zero main-thread freeze and zero empty-sky holes!
   */
  rebuildNear(camLocalPos, dirX, dirY, dirZ, blastRad) {
    if (!this.worker) {
      this.rebuildAll(camLocalPos);
      return;
    }
    this._gen++;
    this.inFlight.clear();
    const desired = this._collectDesired(camLocalPos);
    this._desiredKeys = new Set(desired.keys());
    const affectAng = blastRad * 2.25;

    // Clear stale cache only for affected chunks (and queue them in worker)
    const toQueue = [];
    for (const [key, info] of desired.entries()) {
      const um = 0.5 * (info.u0 + info.u1);
      const vm = 0.5 * (info.v0 + info.v1);
      const [rVec, uVec, nVec] = FACE_BASIS[info.face];
      let cx = nVec[0] + um * rVec[0] + vm * uVec[0];
      let cy = nVec[1] + um * rVec[1] + vm * uVec[1];
      let cz = nVec[2] + um * rVec[2] + vm * uVec[2];
      const cl = Math.hypot(cx, cy, cz) || 1;
      cx /= cl; cy /= cl; cz /= cl;
      const chunkAng = Math.max(0.08, (info.u1 - info.u0) * 0.85);
      const dot = cx * dirX + cy * dirY + cz * dirZ;
      if (dot >= Math.cos(Math.min(Math.PI, affectAng + chunkAng))) {
        this.cache.delete(key);
        toQueue.push([key, info]);
      }
    }
    toQueue.sort((a, b) => a[1].dist - b[1].dist);
    for (const [key, info] of toQueue) {
      const skirtDepth = Math.max(8.0, (info.u1 - info.u0) * this.radius * 0.045);
      this.inFlight.add(key);
      this.worker.postMessage({
        key, gen: this._gen, cfg: this.cfg, pal: this.pal, radius: this.radius, heightScale: this.heightScale,
        face: info.face, u0: info.u0, v0: info.v0, u1: info.u1, v1: info.v1, seg: this.seg, skirtDepth,
      });
    }
  }


  /**
   * Instant 1-frame crater carving directly on mounted chunk BufferGeometries.
   * Zero main-thread noise freeze and zero waiting on the Web Worker — matches
   * the exact bowl/rim/color math in applyBlastCraters() so the player never
   * falls underneath an un-updated ground mesh!
   */
  deformBlast(dirX, dirY, dirZ, blastR, depth, rimH, isEarth) {
    const affectAng = blastR * 2.15;
    const cosAffect = Math.cos(Math.min(Math.PI, affectAng));
    const hScale = this.heightScale;

    for (const [key, mesh] of this.meshes.entries()) {
      const geo = mesh.geometry;
      const bs = geo.boundingSphere;
      if (bs) {
        const bl = Math.hypot(bs.center.x, bs.center.y, bs.center.z) || 1;
        const bDot = (bs.center.x * dirX + bs.center.y * dirY + bs.center.z * dirZ) / bl;
        const bAng = Math.min(Math.PI, bs.radius / Math.max(1, this.radius));
        if (bDot < Math.cos(Math.min(Math.PI, affectAng + bAng + 0.05))) continue;
      }

      const posAttr = geo.attributes.position;
      const colAttr = geo.attributes.color;
      if (!posAttr || !colAttr) continue;
      const pos = posAttr.array;
      const col = colAttr.array;
      let touched = false;

      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const rLen = Math.hypot(px, py, pz) || 1;
        const vx = px / rLen, vy = py / rLen, vz = pz / rLen;
        const dot = vx * dirX + vy * dirY + vz * dirZ;
        if (dot < cosAffect) continue;

        const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
        const d = ang / blastR;
        let dh = 0;
        let bm = 0, br = 0;
        if (d < 1.0) {
          const ff = Math.min(1.0, (1.0 - d * d) * 1.45);
          dh -= depth * ff * ff;
          bm = Math.min(1.0, (1.0 - d) * 2.2);
        } else if (d < 2.1) {
          const t = (d - 1.0) / 1.1;
          const rim = Math.exp(-Math.pow((d - 1.06) / 0.24, 2.0)) * (1.0 - t * 0.5);
          dh += rimH * rim;
          br = rim * 0.9;
        }
        if (d >= 0.85 && d < 1.45) {
          dh += rimH * 0.45 * Math.exp(-Math.pow((d - 1.02) / 0.16, 2.0));
        }

        if (dh !== 0) {
          const newR = Math.max(10, rLen + dh * hScale);
          const sc = newR / rLen;
          pos[i] = px * sc;
          pos[i + 1] = py * sc;
          pos[i + 2] = pz * sc;
          touched = true;
        }

        if (bm > 0.01 || br > 0.02) {
          let r = col[i], g = col[i + 1], b = col[i + 2];
          if (bm > 0.01) {
            const k = isEarth ? Math.min(1.0, bm * 1.65) : bm * 0.88;
            const dr = isEarth ? 0.34 : 0.08;
            const dg = isEarth ? 0.23 : 0.065;
            const db = isEarth ? 0.13 : 0.055;
            r += (dr - r) * k; g += (dg - g) * k; b += (db - b) * k;
            if (bm > 0.65) {
              const dk = Math.min(1.0, (bm - 0.65) * (isEarth ? 2.1 : 1.6));
              const er = isEarth ? 0.20 : 0.32;
              const eg = isEarth ? 0.13 : 0.10;
              const eb = isEarth ? 0.075 : 0.02;
              r += (er - r) * dk; g += (eg - g) * dk; b += (eb - b) * dk;
            }
          }
          if (br > 0.02) {
            const rk = Math.min(1.0, br * (isEarth ? 0.85 : 0.65));
            const rr = isEarth ? 0.46 : 0.16;
            const rg = isEarth ? 0.34 : 0.13;
            const rb = isEarth ? 0.22 : 0.10;
            r += (rr - r) * rk; g += (rg - g) * rk; b += (rb - b) * rk;
          }
          col[i] = r; col[i + 1] = g; col[i + 2] = b;
          touched = true;
        }
      }

      if (touched) {
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        this.cache.delete(key);
      }
    }
  }


  /**
   * Instant 1-frame MOLTEN ZONE painting & slight basin depression.
   * Turns a huge area into glowing orange/yellow lava with dark cooled crust veins.
   */
  deformMolten(dirX, dirY, dirZ, zoneR) {
    const affectAng = zoneR * 1.35;
    const cosAffect = Math.cos(Math.min(Math.PI, affectAng));
    const hScale = this.heightScale;

    for (const [key, mesh] of this.meshes.entries()) {
      const geo = mesh.geometry;
      const bs = geo.boundingSphere;
      if (bs) {
        const bl = Math.hypot(bs.center.x, bs.center.y, bs.center.z) || 1;
        const bDot = (bs.center.x * dirX + bs.center.y * dirY + bs.center.z * dirZ) / bl;
        const bAng = Math.min(Math.PI, bs.radius / Math.max(1, this.radius));
        if (bDot < Math.cos(Math.min(Math.PI, affectAng + bAng + 0.05))) continue;
      }

      const posAttr = geo.attributes.position;
      const colAttr = geo.attributes.color;
      if (!posAttr || !colAttr) continue;
      const pos = posAttr.array;
      const col = colAttr.array;
      let touched = false;

      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const rLen = Math.hypot(px, py, pz) || 1;
        const vx = px / rLen, vy = py / rLen, vz = pz / rLen;
        const dot = vx * dirX + vy * dirY + vz * dirZ;
        if (dot < cosAffect) continue;

        const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
        const d = ang / zoneR;
        if (d > 1.25) continue;

        // Slight molten basin sink so lava pools naturally
        if (d < 0.95) {
          const pool = Math.cos(d / 0.95 * Math.PI * 0.5);
          const dh = -0.020 * pool * pool;
          const sc = Math.max(10, rLen + dh * hScale) / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
        }

        // Procedural glowing lava & cooled basalt crust pattern
        const v1 = Math.sin(vx * 78 + vy * 52 + vz * 64) * Math.cos(vz * 91 - vx * 44);
        const v2 = Math.sin(vy * 130 - vz * 88 + vx * 112);
        const crust = Math.abs(v1 * 0.65 + v2 * 0.35);
        const blend = d < 0.82 ? 1.0 : Math.max(0.0, (1.25 - d) / 0.43);

        let lr, lg, lb;
        if (d > 0.95) {
          // Charred dark basalt rim
          lr = 0.14; lg = 0.09; lb = 0.07;
        } else if (crust < 0.22) {
          // White-hot incandescent magma cracks
          lr = 1.0; lg = 0.92; lb = 0.32;
        } else if (crust < 0.48) {
          // Bright molten orange
          lr = 1.0; lg = 0.36; lb = 0.02;
        } else {
          // Glowing crimson-dark cooled slag crust
          lr = 0.34; lg = 0.08; lb = 0.03;
        }

        col[i]     += (lr - col[i]) * blend;
        col[i + 1] += (lg - col[i + 1]) * blend;
        col[i + 2] += (lb - col[i + 2]) * blend;
        touched = true;
      }

      if (touched) {
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        this.cache.delete(key);
      }
    }
  }

  /**
   * Instant 1-frame EARTHQUAKE massive jagged branching fault cracks.
   */
  deformQuake(dirX, dirY, dirZ, quakeR, segments) {
    const affectAng = quakeR * 1.25;
    const cosAffect = Math.cos(Math.min(Math.PI, affectAng));
    const hScale = this.heightScale;

    for (const [key, mesh] of this.meshes.entries()) {
      const geo = mesh.geometry;
      const bs = geo.boundingSphere;
      if (bs) {
        const bl = Math.hypot(bs.center.x, bs.center.y, bs.center.z) || 1;
        const bDot = (bs.center.x * dirX + bs.center.y * dirY + bs.center.z * dirZ) / bl;
        const bAng = Math.min(Math.PI, bs.radius / Math.max(1, this.radius));
        if (bDot < Math.cos(Math.min(Math.PI, affectAng + bAng + 0.05))) continue;
      }

      const posAttr = geo.attributes.position;
      const colAttr = geo.attributes.color;
      if (!posAttr || !colAttr) continue;
      const pos = posAttr.array;
      const col = colAttr.array;
      let touched = false;

      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const rLen = Math.hypot(px, py, pz) || 1;
        const vx = px / rLen, vy = py / rLen, vz = pz / rLen;
        if (vx * dirX + vy * dirY + vz * dirZ < cosAffect) continue;

        let maxCrack = 0;
        let maxLip = 0;
        for (let s = 0; s < segments.length; s++) {
          const seg = segments[s];
          // Closest point on chord segment (ax,ay,az) -> (bx,by,bz)
          const abx = seg.bx - seg.ax, aby = seg.by - seg.ay, abz = seg.bz - seg.az;
          const ab2 = abx * abx + aby * aby + abz * abz || 1e-8;
          const t = Math.max(0, Math.min(1, ((vx - seg.ax) * abx + (vy - seg.ay) * aby + (vz - seg.az) * abz) / ab2));
          const cx = seg.ax + abx * t, cy = seg.ay + aby * t, cz = seg.az + abz * t;
          const dist = Math.hypot(vx - cx, vy - cy, vz - cz);
          if (dist < seg.w) {
            const c = 1.0 - dist / seg.w;
            maxCrack = Math.max(maxCrack, c * c);
          } else if (dist < seg.w * 2.1) {
            const lip = 1.0 - (dist - seg.w) / (seg.w * 1.1);
            maxLip = Math.max(maxLip, lip * 0.65);
          }
        }

        if (maxCrack > 0.01) {
          const dh = -0.11 * maxCrack;
          const sc = Math.max(10, rLen + dh * hScale) / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
          // Deep shadowed dark rocky chasm + faint magma hint at deepest bottom
          const deepGlow = maxCrack > 0.85 ? (maxCrack - 0.85) * 3.5 : 0;
          const tr = 0.06 + deepGlow * 0.55;
          const tg = 0.045 + deepGlow * 0.14;
          const tb = 0.04;
          col[i]     += (tr - col[i]) * Math.min(1, maxCrack * 1.3);
          col[i + 1] += (tg - col[i + 1]) * Math.min(1, maxCrack * 1.3);
          col[i + 2] += (tb - col[i + 2]) * Math.min(1, maxCrack * 1.3);
          touched = true;
        } else if (maxLip > 0.02) {
          const dh = 0.014 * maxLip;
          const sc = Math.max(10, rLen + dh * hScale) / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
          col[i]     *= (1 - maxLip * 0.22);
          col[i + 1] *= (1 - maxLip * 0.25);
          col[i + 2] *= (1 - maxLip * 0.28);
          touched = true;
        }
      }

      if (touched) {
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        this.cache.delete(key);
      }
    }
  }

  /**
   * Instant 1-frame TUNNEL BORE excavation: clears vertices smoothly down to
   * targetR around the player direction so you can tunnel through mountains
   * in any direction without ever falling infinitely!
   */
  deformBore(dirX, dirY, dirZ, boreAngR, targetFloorR) {
    const cosAffect = Math.cos(Math.min(Math.PI, boreAngR * 1.25));
    const bedrockR = 12.0;
    const clampedFloorR = Math.max(bedrockR, targetFloorR);

    for (const [key, mesh] of this.meshes.entries()) {
      const geo = mesh.geometry;
      const bs = geo.boundingSphere;
      if (bs) {
        const bl = Math.hypot(bs.center.x, bs.center.y, bs.center.z) || 1;
        const bDot = (bs.center.x * dirX + bs.center.y * dirY + bs.center.z * dirZ) / bl;
        const bAng = Math.min(Math.PI, bs.radius / Math.max(1, this.radius));
        if (bDot < Math.cos(Math.min(Math.PI, boreAngR * 1.3 + bAng + 0.04))) continue;
      }

      const posAttr = geo.attributes.position;
      const colAttr = geo.attributes.color;
      if (!posAttr || !colAttr) continue;
      const pos = posAttr.array;
      const col = colAttr.array;
      let touched = false;

      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const rLen = Math.hypot(px, py, pz) || 1;
        const vx = px / rLen, vy = py / rLen, vz = pz / rLen;
        const dot = vx * dirX + vy * dirY + vz * dirZ;
        if (dot < cosAffect) continue;

        const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (ang > boreAngR * 1.15) continue;
        const t = Math.min(1.0, ang / boreAngR);
        const smooth = t < 0.72 ? 1.0 : (1.0 - (t - 0.72) / 0.43);
        const goalR = rLen + (clampedFloorR - rLen) * Math.max(0, smooth);
        if (goalR < rLen - 0.15) {
          const sc = goalR / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
          // Excavated tunnel rock color
          const k = Math.max(0, smooth) * 0.75;
          col[i]     += (0.28 - col[i]) * k;
          col[i + 1] += (0.22 - col[i + 1]) * k;
          col[i + 2] += (0.17 - col[i + 2]) * k;
          touched = true;
        }
      }

      if (touched) {
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        this.cache.delete(key);
      }
    }
  }


  /**
   * Real-time single-segment earthquake crack carver (called progressively per frame).
   */
  deformQuakeSegment(seg) {
    const midX = (seg.ax + seg.bx) * 0.5;
    const midY = (seg.ay + seg.by) * 0.5;
    const midZ = (seg.az + seg.bz) * 0.5;
    const ml = Math.hypot(midX, midY, midZ) || 1;
    const dx = midX / ml, dy = midY / ml, dz = midZ / ml;
    const segLen = Math.hypot(seg.bx - seg.ax, seg.by - seg.ay, seg.bz - seg.az);
    const affectAng = segLen * 0.75 + seg.w * 2.4;
    const cosAffect = Math.cos(Math.min(Math.PI, affectAng));
    const hScale = this.heightScale;

    for (const [key, mesh] of this.meshes.entries()) {
      const geo = mesh.geometry;
      const bs = geo.boundingSphere;
      if (bs) {
        const bl = Math.hypot(bs.center.x, bs.center.y, bs.center.z) || 1;
        const bDot = (bs.center.x * dx + bs.center.y * dy + bs.center.z * dz) / bl;
        const bAng = Math.min(Math.PI, bs.radius / Math.max(1, this.radius));
        if (bDot < Math.cos(Math.min(Math.PI, affectAng + bAng + 0.04))) continue;
      }

      const posAttr = geo.attributes.position;
      const colAttr = geo.attributes.color;
      if (!posAttr || !colAttr) continue;
      const pos = posAttr.array;
      const col = colAttr.array;
      let touched = false;
      const abx = seg.bx - seg.ax, aby = seg.by - seg.ay, abz = seg.bz - seg.az;
      const ab2 = abx * abx + aby * aby + abz * abz || 1e-8;

      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const rLen = Math.hypot(px, py, pz) || 1;
        const vx = px / rLen, vy = py / rLen, vz = pz / rLen;
        if (vx * dx + vy * dy + vz * dz < cosAffect) continue;

        const t = Math.max(0, Math.min(1, ((vx - seg.ax) * abx + (vy - seg.ay) * aby + (vz - seg.az) * abz) / ab2));
        const cx = seg.ax + abx * t, cy = seg.ay + aby * t, cz = seg.az + abz * t;
        const dist = Math.hypot(vx - cx, vy - cy, vz - cz);

        if (dist < seg.w) {
          const c = Math.pow(1.0 - dist / seg.w, 1.8);
          const sc = Math.max(12, rLen - 0.11 * c * hScale) / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
          const deepGlow = c > 0.78 ? (c - 0.78) * 2.8 : 0;
          const k = Math.min(1, c * 1.4);
          col[i]     += ((0.06 + deepGlow * 0.6) - col[i]) * k;
          col[i + 1] += ((0.045 + deepGlow * 0.15) - col[i + 1]) * k;
          col[i + 2] += (0.04 - col[i + 2]) * k;
          touched = true;
        } else if (dist < seg.w * 2.0) {
          const lip = (1.0 - (dist - seg.w) / seg.w) * 0.5;
          const sc = Math.max(12, rLen + 0.012 * lip * hScale) / rLen;
          pos[i] = px * sc; pos[i + 1] = py * sc; pos[i + 2] = pz * sc;
          col[i] *= (1 - lip * 0.22);
          col[i + 1] *= (1 - lip * 0.24);
          col[i + 2] *= (1 - lip * 0.26);
          touched = true;
        }
      }

      if (touched) {
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        this.cache.delete(key);
      }
    }
  }

  update(camLocalPos) {
    const desired = this._collectDesired(camLocalPos);
    this._desiredKeys = new Set(desired.keys());

    for (const [key, mesh] of this.meshes.entries()) {
      if (!desired.has(key)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.meshes.delete(key);
      }
    }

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
      const skirtDepth = Math.max(8.0, (info.u1 - info.u0) * this.radius * 0.045);
      if (this.worker) {
        this.inFlight.add(key);
        this.worker.postMessage({
          key, gen: this._gen, cfg: this.cfg, pal: this.pal, radius: this.radius, heightScale: this.heightScale,
          face: info.face, u0: info.u0, v0: info.v0, u1: info.u1, v1: info.v1, seg: this.seg, skirtDepth,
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
