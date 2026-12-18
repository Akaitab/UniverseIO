/**
 * exotics.js — Procedural planet textures/normal maps, displaced oblate
 * geometries, Fresnel atmospheres, ring-shadow shaders, hypergiant coronas,
 * and pulsar relativistic plasma beams for STELLAR ATLAS.
 *
 * Keeps the hardcoded Solar System (solar_system.js) 100% untouched.
 */

import * as THREE from "three";

const TAU = Math.PI * 2.0;

// Fast deterministic PRNG (Mulberry32) seeded from planet profile seedInt
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(ix, iy, iz, seed) {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise3D(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);
  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function fbm3D(x, y, z, seed, octaves = 4) {
  let sum = 0.0, amp = 0.5, freq = 1.0, norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise3D(x * freq, y * freq, z * freq, seed + i * 1013) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

function lerpRgb(a, b, t) {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function rampPalette(pal, t) {
  const k = Math.min(1, Math.max(0, t));
  if (k < 0.38) return lerpRgb(pal[0], pal[1], k / 0.38);
  if (k < 0.74) return lerpRgb(pal[1], pal[2], (k - 0.38) / 0.36);
  return lerpRgb(pal[2], pal[3], (k - 0.74) / 0.26);
}

// ---------------------------------------------------------------------------
// Shared terrain heightfield (reusable for future 3D landing & ground walking)
// ---------------------------------------------------------------------------
export function samplePlanetHeight(profile, nx, ny, nz) {
  const amp = profile.terrainAmp || 0.0;
  if (amp <= 0.0) return 0.0;
  const seed = profile.seedInt >>> 0;
  const freq = profile.terrainFreq || 3.4;
  const n = fbm3D(nx * freq, ny * freq, nz * freq, seed, 3);
  const ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
  return (n - 0.5) * amp * 1.6 + ridge * amp * (profile.ridgeFactor || 0.4) * 0.5;
}

// ---------------------------------------------------------------------------
// 3D displaced sphere geometry (polar oblateness + rocky vertex noise)
// ---------------------------------------------------------------------------
export function makeDisplacedSphereGeometry(profile, widthSegs = 40, heightSegs = 28) {
  const geo = new THREE.SphereGeometry(1, widthSegs, heightSegs);
  const pos = geo.attributes.position;
  const oblate = 1.0 - (profile.oblateness || 0.0);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const disp = 1.0 + samplePlanetHeight(profile, x, y, z);
    pos.setXYZ(i, x * disp, y * disp * oblate, z * disp);
  }
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Cached procedural albedo, normal, emissive, and ring textures
// ---------------------------------------------------------------------------
const _ASSET_CACHE = new Map();
const MAX_CACHE_ENTRIES = 64;

function _evictIfNeeded() {
  if (_ASSET_CACHE.size <= MAX_CACHE_ENTRIES) return;
  const oldestKey = _ASSET_CACHE.keys().next().value;
  const old = _ASSET_CACHE.get(oldestKey);
  if (old) {
    old.albedo?.dispose();
    old.normal?.dispose();
    old.emissive?.dispose();
    old.ring?.dispose();
  }
  _ASSET_CACHE.delete(oldestKey);
}

function _buildRingTexture(rings) {
  const rw = 512, rh = 8;
  const canvas = document.createElement("canvas");
  canvas.width = rw;
  canvas.height = rh;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(rw, rh);
  const data = img.data;
  const rng = mulberry32(rings.bandSeed);
  const c0 = rings.colors[0], c1 = rings.colors[1], c2 = rings.colors[2];
  const f1 = 14 + rng() * 24;
  const f2 = 42 + rng() * 68;
  const f3 = 95 + rng() * 90;
  const gaps = [
    [0.24 + rng() * 0.10, 0.018 + rng() * 0.022, 0.88],
    [0.54 + rng() * 0.14, 0.022 + rng() * 0.032, 0.94],
    [0.80 + rng() * 0.08, 0.012 + rng() * 0.018, 0.78],
  ];

  for (let x = 0; x < rw; x++) {
    const rx = (x + 0.5) / rw;
    const edge = Math.min(1, rx / 0.04) * Math.min(1, (1 - rx) / 0.05);
    let prof = 0.58 + 0.24 * Math.sin(rx * TAU * f1) + 0.14 * Math.sin(rx * TAU * f2 + 1.1) + 0.08 * Math.sin(rx * TAU * f3 + 0.4);
    prof = Math.min(1, Math.max(0.08, prof));
    for (const [gc, gw, gd] of gaps) {
      prof *= 1.0 - gd * Math.exp(-(((rx - gc) / gw) ** 2));
    }
    const alpha = Math.min(1, Math.max(0, prof * edge * rings.opacity));
    const mixT = 0.5 + 0.5 * Math.sin(rx * TAU * (f1 * 0.5) + 0.7);
    const col = mixT < 0.5 ? lerpRgb(c0, c1, mixT * 2) : lerpRgb(c1, c2, (mixT - 0.5) * 2);
    const r = Math.round(Math.min(1, col[0] * 1.15) * 255);
    const g = Math.round(Math.min(1, col[1] * 1.15) * 255);
    const b = Math.round(Math.min(1, col[2] * 1.15) * 255);
    const a = Math.round(alpha * 255);
    for (let y = 0; y < rh; y++) {
      const i = (y * rw + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export function getProceduralPlanetAssets(profile) {
  if (_ASSET_CACHE.has(profile.seed)) return _ASSET_CACHE.get(profile.seed);

  const w = 256, h = 128;
  const seed = profile.seedInt >>> 0;
  const rng = mulberry32(seed);
  const kind = profile.classification;
  const pal = profile.palette;
  const heights = new Float32Array(w * h);

  // Pre-generate impact craters for rocky / ice worlds
  const craters = [];
  if (profile.craterDensity > 0.0) {
    const count = Math.round(18 + profile.craterDensity * 28);
    for (let i = 0; i < count; i++) {
      const th = rng() * TAU;
      const ph = Math.acos(2 * rng() - 1);
      craters.push([
        Math.sin(ph) * Math.cos(th),
        Math.cos(ph),
        Math.sin(ph) * Math.sin(th),
        0.06 + rng() * 0.16,
        0.16 + rng() * 0.28,
      ]);
    }
  }

  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = w; albedoCanvas.height = h;
  const albedoCtx = albedoCanvas.getContext("2d");
  const albedoImg = albedoCtx.createImageData(w, h);
  const ad = albedoImg.data;

  const isVolcanic = kind === "volcanic";
  const emCanvas = isVolcanic ? document.createElement("canvas") : null;
  let emCtx = null, emImg = null, ed = null;
  if (isVolcanic) {
    emCanvas.width = w; emCanvas.height = h;
    emCtx = emCanvas.getContext("2d");
    emImg = emCtx.createImageData(w, h);
    ed = emImg.data;
  }

  const freq = profile.terrainFreq || 3.4;
  const ridgeF = profile.ridgeFactor || 0.5;
  const oceanLvl = profile.oceanLevel || 0.52;
  const lavaF = profile.lavaFactor || 0.7;

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi), cosP = Math.cos(phi);
    const lat = Math.abs(cosP);
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const theta = u * TAU;
      const sx = sinP * Math.cos(theta);
      const sy = cosP;
      const sz = sinP * Math.sin(theta);

      let ht = 0.5;
      let rgb;
      let emR = 0, emG = 0, emB = 0;

      if (kind === "gas") {
        const gStyle = profile.gasStyle || 0;
        const bFreq = profile.gasBandFreq || 9.0;
        const gSwirl = profile.gasSwirl || 1.8;
        if (gStyle === 1) {
          // Turbulent storm swirls + diagonal shear
          const swirl = fbm3D(sx * 3.1, sy * 3.8, sz * 3.1, seed + 17, 4);
          const eddy = fbm3D(sx * 6.2 + swirl * 1.4, sy * 6.2, sz * 6.2, seed + 91, 3);
          ht = Math.min(1, Math.max(0, swirl * 0.55 + eddy * 0.45));
          const vortex = Math.exp(-(((sy + 0.25) / 0.14) ** 2) - (((Math.sin(theta * 0.5) * 0.8) / 0.22) ** 2));
          ht = Math.min(1, ht + vortex * 0.28);
          rgb = rampPalette(pal, ht);
        } else if (gStyle === 2) {
          // Smooth Neptunian haze with subtle high-altitude wispy streaks
          const smoothGrad = 0.5 + 0.5 * Math.sin(sy * 2.6 + 0.4);
          const wisps = fbm3D(sx * 2.2, sy * 8.5, sz * 2.2, seed + 53, 3);
          const streak = Math.pow(Math.max(0, wisps - 0.52) * 2.1, 1.5);
          ht = Math.min(1, smoothGrad * 0.68 + streak * 0.42);
          rgb = rampPalette(pal, ht);
        } else if (gStyle === 3) {
          // Dramatic polar vortex & wavy chevron bands
          const swirl = fbm3D(sx * 2.4, sy * 4.4, sz * 2.4, seed + 29, 3);
          const wave = Math.sin(theta * 3.0 + sy * 8.0) * 0.08 * gSwirl;
          const bands = Math.sin((sy * bFreq + swirl * gSwirl * 0.6 + wave) * Math.PI) * 0.5 + 0.5;
          const polarDark = Math.pow(lat, 3.0) * 0.35;
          ht = Math.min(1, Math.max(0, bands * (1.0 - polarDark) + polarDark * 0.15));
          rgb = rampPalette(pal, ht);
        } else {
          // Multi-band zonal flow with unique seed frequency & swirl
          const swirl = fbm3D(sx * 2.5, sy * 5.0, sz * 2.5, seed + 17, 4);
          const band = Math.sin((sy * bFreq + swirl * gSwirl) * Math.PI) * 0.5 + 0.5;
          const fine = Math.sin((sy * bFreq * 2.4 + swirl * 1.2) * Math.PI) * 0.5 + 0.5;
          ht = band * 0.72 + fine * 0.28;
          rgb = rampPalette(pal, ht);
        }
      } else {
        const n1 = fbm3D(sx * freq, sy * freq, sz * freq, seed, 4);
        const n2 = fbm3D(sx * freq * 2.3, sy * freq * 2.3, sz * freq * 2.3, seed + 411, 3);
        const ridge = 1.0 - Math.abs(n2 * 2.0 - 1.0);
        ht = n1 * (1.0 - ridgeF * 0.4) + ridge * ridgeF * 0.4;

        if (craters.length) {
          for (let ci = 0; ci < craters.length; ci++) {
            const [cx, cy, cz, cr, cd] = craters[ci];
            const d = Math.hypot(sx - cx, sy - cy, sz - cz);
            if (d < cr) {
              const t = d / cr;
              if (t < 0.76) ht -= cd * (1.0 - (t / 0.76) ** 2);
              else ht += cd * 0.32 * (1.0 - ((t - 0.76) / 0.24) ** 2);
            }
          }
        }
        ht = Math.min(1, Math.max(0, ht));

        if (kind === "oceanic") {
          if (lat > 0.84) {
            rgb = [0.90, 0.94, 0.98];
          } else if (ht < oceanLvl) {
            const t = ht / oceanLvl;
            rgb = lerpRgb(pal[0], pal[1], t);
          } else {
            const t = (ht - oceanLvl) / Math.max(0.05, 1.0 - oceanLvl);
            rgb = lerpRgb(pal[2], pal[3], Math.min(1, t * 1.4));
          }
        } else if (kind === "volcanic") {
          rgb = rampPalette(pal, ht * 0.85);
          // Tectonic glowing lava cracks
          const crackNoise = Math.abs(n2 * 2.0 - 1.0);
          const crack = Math.max(0, 1.0 - crackNoise / (0.09 + lavaF * 0.08));
          if (crack > 0.02) {
            const glow = crack * crack;
            rgb = lerpRgb(rgb, pal[3], glow);
            emR = pal[3][0] * glow * 1.4;
            emG = pal[3][1] * glow * 1.1;
            emB = pal[3][2] * glow * 0.6;
          }
        } else {
          rgb = rampPalette(pal, ht);
          if (kind === "ice" && lat > 0.72) {
            rgb = lerpRgb(rgb, [0.95, 0.98, 1.0], (lat - 0.72) * 2.0);
          }
        }
      }

      const idx = y * w + x;
      heights[idx] = ht;
      const p4 = idx * 4;
      ad[p4] = Math.round(Math.min(1, rgb[0]) * 255);
      ad[p4 + 1] = Math.round(Math.min(1, rgb[1]) * 255);
      ad[p4 + 2] = Math.round(Math.min(1, rgb[2]) * 255);
      ad[p4 + 3] = 255;

      if (ed) {
        ed[p4] = Math.round(Math.min(1, emR) * 255);
        ed[p4 + 1] = Math.round(Math.min(1, emG) * 255);
        ed[p4 + 2] = Math.round(Math.min(1, emB) * 255);
        ed[p4 + 3] = 255;
      }
    }
  }
  albedoCtx.putImageData(albedoImg, 0, 0);
  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.needsUpdate = true;

  // Derive tangent-space normal map from heightfield gradients
  const normCanvas = document.createElement("canvas");
  normCanvas.width = w; normCanvas.height = h;
  const normCtx = normCanvas.getContext("2d");
  const normImg = normCtx.createImageData(w, h);
  const nd = normImg.data;
  const strength = kind === "gas" ? 0.6 : 3.2;
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1), yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w, xp = (x + 1) % w;
      const dx = (heights[y * w + xp] - heights[y * w + xm]) * strength;
      const dy = (heights[yp * w + x] - heights[ym * w + x]) * strength;
      const inv = 1.0 / Math.hypot(dx, dy, 1.0);
      const nx = -dx * inv, ny = -dy * inv, nz = inv;
      const p4 = (y * w + x) * 4;
      nd[p4] = Math.round((nx * 0.5 + 0.5) * 255);
      nd[p4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nd[p4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nd[p4 + 3] = 255;
    }
  }
  normCtx.putImageData(normImg, 0, 0);
  const normal = new THREE.CanvasTexture(normCanvas);
  normal.wrapS = THREE.RepeatWrapping;
  normal.wrapT = THREE.ClampToEdgeWrapping;
  normal.needsUpdate = true;

  let emissive = null;
  if (emCanvas) {
    emCtx.putImageData(emImg, 0, 0);
    emissive = new THREE.CanvasTexture(emCanvas);
    emissive.wrapS = THREE.RepeatWrapping;
    emissive.wrapT = THREE.ClampToEdgeWrapping;
    emissive.needsUpdate = true;
  }

  const ring = profile.rings ? _buildRingTexture(profile.rings) : null;
  const assets = { albedo, normal, emissive, ring };
  _ASSET_CACHE.set(profile.seed, assets);
  _evictIfNeeded();
  return assets;
}

// ---------------------------------------------------------------------------
// Custom Shaders: Planet Surface, Atmosphere Fresnel, Ring Shadow,
// Hypergiant Corona, Pulsar Relativistic Beams
// ---------------------------------------------------------------------------
export function makeProceduralPlanetMaterial(assets, profile) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAlbedo: { value: assets.albedo },
      uNormal: { value: assets.normal },
      uEmissive: { value: assets.emissive || assets.albedo },
      uHasEmissive: { value: assets.emissive ? 1.0 : 0.0 },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uCameraWorldPos: { value: new THREE.Vector3(0, 0, 0) },
      uAmbient: { value: 0.14 },
      uAtmoColor: {
        value: profile.atmosphere
          ? new THREE.Vector3(...profile.atmosphere.color)
          : new THREE.Vector3(0.55, 0.72, 1.0),
      },
      uRimStrength: { value: profile.atmosphere ? profile.atmosphere.intensity * 0.45 : 0.06 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
      }
    `,
    fragmentShader: `
      uniform sampler2D uAlbedo;
      uniform sampler2D uNormal;
      uniform sampler2D uEmissive;
      uniform float uHasEmissive;
      uniform vec3 uSunDir;
      uniform vec3 uCameraWorldPos;
      uniform float uAmbient;
      uniform vec3 uAtmoColor;
      uniform float uRimStrength;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 base = texture2D(uAlbedo, vUv).rgb;
        vec3 nPert = texture2D(uNormal, vUv).xyz * 2.0 - 1.0;
        vec3 N = normalize(vWorldNormal);
        vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N) + vec3(0.001, 0.0, 0.0));
        vec3 B = normalize(cross(N, T));
        vec3 bumped = normalize(N + (T * nPert.x + B * nPert.y) * 0.55);

        float ndl = max(dot(bumped, normalize(uSunDir)), 0.0);
        float light = uAmbient + (1.0 - uAmbient) * pow(ndl, 0.75);
        vec3 viewDir = normalize(uCameraWorldPos - vWorldPos);
        float fres = pow(1.0 - clamp(abs(dot(N, viewDir)), 0.0, 1.0), 3.0);
        vec3 rim = uAtmoColor * fres * uRimStrength * (0.25 + 0.75 * ndl);
        vec3 emissive = uHasEmissive > 0.5 ? texture2D(uEmissive, vUv).rgb * (1.0 - 0.35 * ndl) : vec3(0.0);
        gl_FragColor = vec4(base * light * 1.16 + rim + emissive, 1.0);
      }
    `,
  });
}

export function makeAtmosphereMaterial(color, intensity = 0.65) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uIntensity: { value: intensity },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform vec3 uSunDir;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float fres = pow(clamp(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0), 2.8);
        float sunWrap = 0.30 + 0.70 * clamp(dot(normalize(vNormal), normalize(uSunDir)) * 0.5 + 0.5, 0.0, 1.0);
        float a = fres * uIntensity * sunWrap * 0.82;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
}

export function makeRingShadowMaterial(ringTexture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uRingTex: { value: ringTexture },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uPlanetRadius: { value: 1.0 },
      uPlanetPos: { value: new THREE.Vector3(0, 0, 0) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uRingTex;
      uniform vec3 uSunDir;
      uniform float uPlanetRadius;
      uniform vec3 uPlanetPos;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec4 tex = texture2D(uRingTex, vUv);
        if (tex.a < 0.02) discard;
        // Soft geometric planet shadow cast across the night-side ring plane
        vec3 rel = vWorldPos - uPlanetPos;
        vec3 sun = normalize(uSunDir);
        float proj = dot(rel, sun);
        float shadow = 1.0;
        if (proj < 0.0) {
          vec3 perp = rel - sun * proj;
          float d = length(perp) / max(1.0, uPlanetRadius);
          shadow = smoothstep(0.86, 1.06, d);
          shadow = 0.16 + 0.84 * shadow;
        }
        gl_FragColor = vec4(tex.rgb * shadow, tex.a);
      }
    `,
  });
}

export function makeHypergiantCoronaMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uTime: { value: 0.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vLocalPos = position;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float fres = pow(clamp(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0), 2.2);
        vec3 p = normalize(vLocalPos);
        float turb = 0.5 + 0.5 * sin(p.x * 11.0 + uTime * 1.4) * cos(p.y * 9.0 - uTime * 1.1) * sin(p.z * 13.0 + uTime * 0.9);
        float glow = fres * (0.48 + 0.52 * turb);
        vec3 col = mix(uColor, vec3(1.0, 0.95, 0.85), glow * 0.45);
        gl_FragColor = vec4(col * glow * 1.35, glow);
      }
    `,
  });
}

export function makePulsarBeamMaterial(color, isCore = false) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uTime: { value: 0.0 },
      uIsCore: { value: isCore ? 1.0 : 0.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uIsCore;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float along = vUv.y;
        // Soft edge falloff so the beam looks cylindrical and volumetric from any angle
        float facing = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float radial = uIsCore > 0.5 ? pow(facing, 1.4) : pow(facing, 2.3);
        float pulse = 0.78 + 0.22 * sin(along * 22.0 - uTime * 9.5);
        float fade = smoothstep(0.0, 0.025, along) * (1.0 - smoothstep(0.18, 1.0, along));
        float baseBright = uIsCore > 0.5 ? 1.25 : 0.62;
        float alpha = radial * fade * pulse * baseBright;
        vec3 deepBlue = vec3(0.20, 0.42, 0.96);
        vec3 beamCol = uIsCore > 0.5
          ? mix(vec3(0.62, 0.84, 1.0), vec3(1.0, 1.0, 1.0), pow(1.0 - along, 1.3))
          : mix(deepBlue, mix(uColor, vec3(0.86, 0.94, 1.0), 0.35), (1.0 - along) * 0.65);
        gl_FragColor = vec4(beamCol * alpha * 1.45, alpha);
      }
    `,
  });
}

export function makePulsarNebulaMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uTime: { value: 0.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      float hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
      float noise(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
              mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
              mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
          f.z
        );
      }
      float fbm(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.07;
          a *= 0.5;
        }
        return v;
      }
      void main() {
        vec3 p = normalize(vLocalPos);
        float t = uTime * 0.04;
        float n1 = fbm(p * 3.1 + vec3(t, -t * 0.6, t * 0.4));
        float n2 = fbm(p * 6.4 - vec3(t * 0.8, t * 0.5, -t * 0.3));
        float cloud = smoothstep(0.28, 0.82, n1 * 0.65 + n2 * 0.35);
        float rim = abs(dot(normalize(vNormal), normalize(vViewDir)));
        // Soft billowing cloud visible across the whole interior, fading smoothly at the outer shell edge
        float edge = smoothstep(0.0, 0.55, rim);
        float alpha = cloud * edge * 0.34;
        vec3 deepNebula = vec3(0.11, 0.22, 0.58);
        vec3 brightWisp = mix(uColor, vec3(0.68, 0.84, 1.0), 0.45);
        vec3 col = mix(deepNebula, brightWisp, cloud * 0.72);
        gl_FragColor = vec4(col * alpha * 1.35, alpha);
      }
    `,
  });
}

export function makeStarSurfaceMaterial(color, starClass = "main") {
  const isHot = starClass === "blue_hypergiant" || starClass === "pulsar" || starClass === "neutron" || starClass === "white_dwarf";
  const boost = starClass === "pulsar" ? 1.55
    : starClass === "white_dwarf" || starClass === "neutron" ? 1.45
    : starClass === "blue_hypergiant" || starClass === "red_hypergiant" ? 1.32
    : 1.18;
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uTime: { value: 0.0 },
      uBoost: { value: boost },
      uIsHot: { value: isHot ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vLocalPos = position;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uBoost;
      uniform float uIsHot;
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec3 p = normalize(vLocalPos);
        float t = uTime * 0.9;
        float g1 = sin(p.x * 13.0 + t) * cos(p.y * 11.0 - t * 0.7) * sin(p.z * 12.0 + t * 0.5);
        float g2 = sin(p.x * 27.0 - t * 1.4) * sin(p.y * 23.0 + t * 1.1) * cos(p.z * 29.0 - t * 0.8);
        float plasma = 0.5 + 0.30 * g1 + 0.20 * g2;
        float facing = clamp(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0);
        // Subtle limb darkening keeps color saturated at edges and blazing near center
        vec3 hotCore = uIsHot > 0.5 ? mix(uColor, vec3(0.96, 0.99, 1.0), 0.32 * pow(facing, 1.8) * plasma)
                                    : mix(uColor, vec3(1.0, 0.94, 0.82), 0.28 * pow(facing, 2.0) * plasma);
        vec3 col = hotCore * (0.72 + 0.45 * plasma) * uBoost;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}
