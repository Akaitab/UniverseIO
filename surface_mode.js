/**
 * surface_mode.js — Deterministic 3D planetary surface landing & ground walking
 * mode for STELLAR ATLAS.
 *
 * Implements Phases 1-5 on top of terrain_core.js & cube_sphere_lod.js:
 * - Phase 1: Pure deterministic 3D noise (fBm, ridged, billow, warp, masks, erosion).
 * - Phase 2: Multi-scale 3x3x3 seeded grid craters (flat floor, rim, ejecta, peaks, age).
 * - Phase 3: Seeded GPU-instanced rocks (displaced icosphere, power-law sizes,
 *            matching terrain palette, soft dark contact shadows) + shader detail normal.
 * - Phase 4: Height/slope/crater/patch vertex coloring + cheap fake AO.
 * - Phase 5: Cube-sphere quadtree LOD (33x33 chunks, skirts, finite-difference normals,
 *            octave clamping, inline Blob Web Worker, typed-array cache).
 * - Preserves: Land on ANY planet (including gas giants), sky rings, grounded rocky
 *              caves, and Earth-exclusive trees.
 */

import * as THREE from "three";
import { createTerrainConfig, sampleTerrainInfo, sampleTerrainColor, valueNoise3DWithDeriv } from "./terrain_core.js";
import { CubeSphereLOD } from "./cube_sphere_lod.js";

const TAU = Math.PI * 2.0;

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

function hash2(ix, iz, seed) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function lerpRgb(a, b, t) {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function makeOrganicRockGeo(radius, detail, seed, sx = 1, sy = 1, sz = 1) {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const [n1] = valueNoise3DWithDeriv(x * 1.45, y * 1.45, z * 1.45, seed);
    const [n2] = valueNoise3DWithDeriv(x * 3.1, y * 3.1, z * 3.1, seed + 131);
    const s = 0.80 + n1 * 0.22 + n2 * 0.10;
    pos.setXYZ(i, x * s * sx, y * s * sy, z * s * sz);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Inject high-frequency procedural detail normal perturbation into MeshStandardMaterial
 * so close-up terrain has tactile micro-grain without adding geometry (Phase 3).
 */
function makeDetailedTerrainMaterial(isGas, kind) {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: isGas ? 1.0 : (kind === "ice" ? 0.42 : 0.97),
    metalness: kind === "ice" ? 0.14 : 0.03,
  });

  if (!isGas) {
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec3 vDetailWorldPos;
           varying vec3 vDetailWorldNorm;`
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
           vDetailWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vDetailWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec3 vDetailWorldPos;
           varying vec3 vDetailWorldNorm;
           float detHash(vec3 p) {
             p = fract(p * 0.3183099 + 0.1);
             p *= 17.0;
             return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
           }
           float detNoise(vec3 x) {
             vec3 i = floor(x);
             vec3 f = fract(x);
             f = f * f * (3.0 - 2.0 * f);
             return mix(
               mix(mix(detHash(i + vec3(0,0,0)), detHash(i + vec3(1,0,0)), f.x),
                   mix(detHash(i + vec3(0,1,0)), detHash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(detHash(i + vec3(0,0,1)), detHash(i + vec3(1,0,1)), f.x),
                   mix(detHash(i + vec3(0,1,1)), detHash(i + vec3(1,1,1)), f.x), f.y), f.z);
           }`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
           {
             // Fine sandy/regolith albedo grain so flat ground never looks smooth or plastic
             float d = length(vViewPosition);
             float gFade = clamp(1.0 - d / 190.0, 0.0, 1.0);
             if (gFade > 0.01) {
               float coarse = detNoise(vDetailWorldPos * 1.4) - 0.5;
               float medium = detNoise(vDetailWorldPos * 5.2) - 0.5;
               float grit   = detHash(floor(vDetailWorldPos * 16.0)) - 0.5;
               float grain  = coarse * 0.14 + medium * 0.12 + grit * 0.10;
               diffuseColor.rgb = clamp(diffuseColor.rgb + grain * gFade, 0.0, 1.0);
             }
           }`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
           {
             float d = length(vViewPosition);
             float fade = clamp(1.0 - d / 190.0, 0.0, 1.0);
             if (fade > 0.01) {
               // Dual-octave triplanar sand/rock grain normal (zero stretching on steep cliffs)
               vec3 blend = abs(normalize(vDetailWorldNorm));
               blend = pow(blend, vec3(4.0));
               blend /= max(0.0001, blend.x + blend.y + blend.z);
               float e = 0.06;
               float sc1 = 2.6;
               vec3 px = vDetailWorldPos.zyx * sc1;
               vec3 py = vDetailWorldPos.xzy * sc1;
               vec3 pz = vDetailWorldPos.xyz * sc1;
               float gx = (detNoise(px + vec3(e,0,0)) - detNoise(px)) * blend.x +
                          (detNoise(py + vec3(e,0,0)) - detNoise(py)) * blend.y +
                          (detNoise(pz + vec3(e,0,0)) - detNoise(pz)) * blend.z;
               float gz = (detNoise(px + vec3(0,0,e)) - detNoise(px)) * blend.x +
                          (detNoise(py + vec3(0,0,e)) - detNoise(py)) * blend.y +
                          (detNoise(pz + vec3(0,0,e)) - detNoise(pz)) * blend.z;
               float sc2 = 9.5;
               float gx2 = detNoise(vDetailWorldPos * sc2 + vec3(e,0,0)) - detNoise(vDetailWorldPos * sc2);
               float gz2 = detNoise(vDetailWorldPos * sc2 + vec3(0,0,e)) - detNoise(vDetailWorldPos * sc2);
               normal = normalize(normal + vec3(gx * 0.62 + gx2 * 0.36, 0.0, gz * 0.62 + gz2 * 0.36) * fade);
             }
           }`
        );
    };
  }
  return mat;
}

// Deterministic profiles for ALL hardcoded Solar System bodies (including gas giants!)
export const SOL_SURFACE_PROFILES = {
  mercury: {
    name: "Mercury",
    seedInt: 1011,
    classification: "rocky",
    radiusKm: 2439.7,
    craterDensity: 0.92,
    ridgeFactor: 0.55,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.24, 0.22, 0.20], [0.44, 0.41, 0.38], [0.62, 0.59, 0.55], [0.80, 0.77, 0.72]],
    atmosphere: null,
    rings: null,
  },
  venus: {
    name: "Venus",
    seedInt: 2022,
    classification: "volcanic",
    radiusKm: 6051.8,
    craterDensity: 0.35,
    ridgeFactor: 0.65,
    lavaFactor: 0.55,
    oceanLevel: 0.0,
    palette: [[0.20, 0.12, 0.07], [0.48, 0.28, 0.14], [0.74, 0.50, 0.24], [1.00, 0.58, 0.16]],
    atmosphere: { color: [0.92, 0.68, 0.36], intensity: 0.92 },
    rings: null,
  },
  earth: {
    name: "Earth",
    seedInt: 3033,
    isEarth: true,
    classification: "oceanic",
    radiusKm: 6371.0,
    craterDensity: 0.05,
    ridgeFactor: 0.70,
    lavaFactor: 0.0,
    oceanLevel: 0.30,
    palette: [[0.06, 0.22, 0.50], [0.16, 0.46, 0.22], [0.42, 0.48, 0.32], [0.92, 0.94, 0.97]],
    atmosphere: { color: [0.38, 0.68, 1.00], intensity: 0.85 },
    rings: null,
  },
  mars: {
    name: "Mars",
    seedInt: 4044,
    classification: "rocky",
    radiusKm: 3389.5,
    craterDensity: 0.82,
    ridgeFactor: 0.65,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.30, 0.12, 0.07], [0.58, 0.24, 0.14], [0.80, 0.42, 0.24], [0.92, 0.64, 0.42]],
    atmosphere: { color: [0.86, 0.50, 0.34], intensity: 0.55 },
    rings: null,
  },
  jupiter: {
    name: "Jupiter",
    seedInt: 6066,
    classification: "gas",
    radiusKm: 69911.0,
    craterDensity: 0.0,
    ridgeFactor: 0.0,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.28, 0.18, 0.12], [0.62, 0.44, 0.28], [0.84, 0.68, 0.48], [0.94, 0.86, 0.72]],
    atmosphere: { color: [0.82, 0.64, 0.44], intensity: 1.0 },
    rings: null,
  },
  saturn: {
    name: "Saturn",
    seedInt: 7077,
    classification: "gas",
    radiusKm: 58232.0,
    craterDensity: 0.0,
    ridgeFactor: 0.0,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.36, 0.30, 0.20], [0.68, 0.58, 0.40], [0.88, 0.80, 0.60], [0.96, 0.90, 0.74]],
    atmosphere: { color: [0.88, 0.78, 0.56], intensity: 1.0 },
    rings: {
      inner: 1.4,
      outer: 2.5,
      tiltDeg: 18,
      opacity: 0.88,
      colors: [[0.72, 0.62, 0.46], [0.90, 0.82, 0.64], [0.96, 0.91, 0.78]],
      bandSeed: 70771,
    },
  },
  uranus: {
    name: "Uranus",
    seedInt: 8088,
    classification: "gas",
    radiusKm: 25362.0,
    craterDensity: 0.0,
    ridgeFactor: 0.0,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.20, 0.46, 0.54], [0.38, 0.72, 0.78], [0.62, 0.86, 0.90], [0.84, 0.95, 0.97]],
    atmosphere: { color: [0.56, 0.86, 0.90], intensity: 1.0 },
    rings: {
      inner: 1.5,
      outer: 2.1,
      tiltDeg: 62,
      opacity: 0.45,
      colors: [[0.58, 0.78, 0.84], [0.76, 0.90, 0.94], [0.88, 0.95, 0.98]],
      bandSeed: 80881,
    },
  },
  neptune: {
    name: "Neptune",
    seedInt: 9099,
    classification: "gas",
    radiusKm: 24622.0,
    craterDensity: 0.0,
    ridgeFactor: 0.0,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.06, 0.14, 0.42], [0.14, 0.30, 0.72], [0.28, 0.54, 0.92], [0.68, 0.84, 1.00]],
    atmosphere: { color: [0.24, 0.48, 0.94], intensity: 1.0 },
    rings: null,
  },
  moon: {
    name: "Moon",
    seedInt: 5055,
    classification: "rocky",
    radiusKm: 1737.4,
    craterDensity: 1.0,
    ridgeFactor: 0.50,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.20, 0.20, 0.21], [0.40, 0.40, 0.42], [0.60, 0.60, 0.62], [0.82, 0.82, 0.84]],
    atmosphere: null,
    rings: null,
  },
};

export function canLandOnTarget(target) {
  if (!target) return false;
  if (target.kind === "body") return Boolean(SOL_SURFACE_PROFILES[target.ref]);
  if (target.kind === "proc_planet") return Boolean(target.ref);
  return false;
}

export class SurfaceWorld {
  constructor(planetName, profile) {
    this.planetName = planetName;
    this.profile = profile;
    this.seed = (profile.seedInt || 1337) >>> 0;
    this.kind = profile.classification || "rocky";
    this.isGas = this.kind === "gas";
    this.isEarth = Boolean(profile.isEarth || (planetName === "Earth" && this.seed === 3033));
    this.hasAtmosphere = this.isGas || Boolean(profile.atmosphere);

    // Single source of truth config shared with orbit view & cube-sphere LOD worker
    this.terrainCfg = profile._terrainCfg || createTerrainConfig(profile);
    profile._terrainCfg = this.terrainCfg;
    this.isVeryHilly = this.terrainCfg.isVeryHilly;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.15, 2800);
    this.camera.rotation.order = "YXZ";

    // Physics tuning (realistic walking speed & planet-scaled gravity)
    const rKm = profile.radiusKm || 6371.0;
    const gScale = this.isGas ? 1.15 : Math.min(1.65, Math.max(0.28, rKm / 6371.0));
    this.gravity = 15.0 * gScale;
    this.jumpSpeed = 8.4 * Math.sqrt(gScale * 0.55 + 0.45);
    this.walkSpeed = 11.5;
    this.eyeHeight = 1.9;

    this.pos = new THREE.Vector3(0, 10, 0);
    this.velY = 0.0;
    this.grounded = false;
    this.yaw = 0.0;
    this.pitch = 0.0;
    this._jumpQueued = false;

    this.worldSize = 420;
    this.segments = 224;
    this.pal = profile.palette || [[0.2, 0.2, 0.2], [0.45, 0.45, 0.45], [0.7, 0.7, 0.7], [0.9, 0.9, 0.9]];
    this.oceanY = this.kind === "oceanic" ? 0.0 : -9999.0;
    this.caveZones = [];

    this._buildSkyAndLighting();
    this._buildTerrain();
    if (!this.isGas) this._buildInstancedRocks();
    if (!this.isGas) this._buildCaves();
    if (this.isEarth) this._buildEarthTrees();
    if (this.isGas) this._buildGasCloudDeck();
    if (profile.rings) this._buildSkyRings(profile.rings);

    const h0 = this.sampleHeight(0, 0);
    this.pos.set(0, Math.max(h0, this.oceanY + 1.0) + this.eyeHeight + 0.4, 0);
    this._buildDebugPanel();
    this._syncCamera();
  }

  _dirFromXZ(x, z) {
    const half = this.worldSize * 0.5;
    const angScale = this.terrainCfg.surfacePatchRadiusRad / half;
    const dx = x * angScale, dy = 1.0, dz = z * angScale;
    const len = Math.hypot(dx, dy, dz) || 1.0;
    return [dx / len, dy / len, dz / len];
  }

  sampleInfo(x, z) {
    const [dx, dy, dz] = this._dirFromXZ(x, z);
    const info = sampleTerrainInfo(this.terrainCfg, dx, dy, dz, 0.0);
    return {
      ...info,
      heightM: info.height * this.terrainCfg.surfaceAmp,
      dx, dy, dz,
    };
  }

  sampleHeight(x, z) {
    const [dx, dy, dz] = this._dirFromXZ(x, z);
    return sampleTerrainInfo(this.terrainCfg, dx, dy, dz, 0.0).height * this.terrainCfg.surfaceAmp;
  }

  sampleSlope(x, z) {
    const eps = 1.6;
    const hx = this.sampleHeight(x + eps, z) - this.sampleHeight(x - eps, z);
    const hz = this.sampleHeight(x, z + eps) - this.sampleHeight(x, z - eps);
    const nx = -hx / (2 * eps);
    const nz = -hz / (2 * eps);
    const nLen = Math.hypot(nx, 1.0, nz);
    return 1.0 - (1.0 / nLen);
  }

  _buildSkyAndLighting() {
    if (this.hasAtmosphere) {
      const ac = (this.profile.atmosphere && this.profile.atmosphere.color) || this.pal[2];
      const horizon = new THREE.Color(ac[0] * 0.90 + 0.10, ac[1] * 0.90 + 0.10, ac[2] * 0.90 + 0.10);
      const zenith = new THREE.Color(ac[0] * (this.isGas ? 0.42 : 0.28), ac[1] * (this.isGas ? 0.42 : 0.32), ac[2] * (this.isGas ? 0.48 : 0.44));

      this.scene.background = horizon.clone();
      const fogDensity = this.isGas ? 0.011 : 0.0032;
      this.scene.fog = new THREE.FogExp2(horizon.getHex(), fogDensity);

      const skyGeo = new THREE.SphereGeometry(1400, 32, 20);
      const skyMat = new THREE.ShaderMaterial({
        uniforms: {
          uZenith: { value: zenith },
          uHorizon: { value: horizon },
        },
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `
          varying vec3 vWorldPos;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          varying vec3 vWorldPos;
          void main() {
            float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
            vec3 col = mix(uHorizon, uZenith, pow(h, 0.56));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      this.scene.add(new THREE.Mesh(skyGeo, skyMat));
      this.scene.add(new THREE.HemisphereLight(horizon.getHex(), 0x222633, this.isGas ? 1.1 : 0.85));
    } else {
      this.scene.background = new THREE.Color(0x020308);
      const starCount = 1800;
      const positions = new Float32Array(starCount * 3);
      const rng = mulberry32(this.seed + 5555);
      for (let i = 0; i < starCount; i++) {
        const th = rng() * TAU;
        const ph = Math.acos(2 * rng() - 1);
        const r = 1200;
        positions[i * 3] = r * Math.sin(ph) * Math.cos(th);
        positions[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.98 + 12;
        positions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      }
      const sGeo = new THREE.BufferGeometry();
      sGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      this.scene.add(new THREE.Points(sGeo, new THREE.PointsMaterial({ color: 0xeaf2ff, size: 1.8, sizeAttenuation: false })));
    }

    const sunDir = new THREE.Vector3(0.55, 0.42, -0.72).normalize();
    const sunMesh = new THREE.Mesh(
      new THREE.SphereGeometry(this.isGas ? 18 : 28, 20, 16),
      new THREE.MeshBasicMaterial({ color: this.kind === "volcanic" ? 0xffd2a6 : 0xfff5dc, fog: this.isGas })
    );
    sunMesh.position.copy(sunDir).multiplyScalar(1050);
    this.scene.add(sunMesh);

    const sunLight = new THREE.DirectionalLight(0xfff4e0, this.hasAtmosphere ? 1.45 : 1.9);
    sunLight.position.copy(sunDir).multiplyScalar(220);
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight(this.hasAtmosphere ? 0x6b7c99 : 0x242c3a, this.hasAtmosphere ? 0.50 : 0.35));
  }

  _buildGasCloudDeck() {
    // Seamless toroidal-wrapped cloud texture on a curved upper sky dome
    // (eliminates the flat tiled square ceiling edges!)
    const size = 256;
    const c = document.createElement("canvas");
    c.width = size; c.height = size;
    const ctx = c.getContext("2d");
    const rng = mulberry32(this.seed + 606);
    ctx.clearRect(0, 0, size, size);
    for (let i = 0; i < 42; i++) {
      const cx = rng() * size, cy = rng() * size, r = 28 + rng() * 48;
      const col = this.pal[i % 2 === 0 ? 2 : 3];
      const rgb = `${Math.round(col[0]*255)},${Math.round(col[1]*255)},${Math.round(col[2]*255)}`;
      // Stamp across toroidal wraps so UV repeat has ZERO visible seams
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          const x = cx + ox, y = cy + oy;
          if (x + r < 0 || x - r > size || y + r < 0 || y - r > size) continue;
          const g = ctx.createRadialGradient(x, y, 2, x, y, r);
          g.addColorStop(0, `rgba(${rgb},0.22)`);
          g.addColorStop(0.55, `rgba(${rgb},0.08)`);
          g.addColorStop(1, `rgba(${rgb},0.0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
        }
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 2);
    this._gasCloudTex = tex;

    const domeGeo = new THREE.SphereGeometry(1220, 32, 16, 0, TAU, 0, Math.PI * 0.48);
    const domeMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.BackSide,
      fog: true,
    });
    const dome = new THREE.Mesh(domeGeo, domeMat);
    this.scene.add(dome);
  }

  _buildSkyRings(rings) {
    const rw = 512, rh = 4;
    const canvas = document.createElement("canvas");
    canvas.width = rw; canvas.height = rh;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(rw, rh);
    const data = img.data;
    const rng = mulberry32(rings.bandSeed || (this.seed + 333));
    const cols = rings.colors || [this.pal[1], this.pal[2], this.pal[3]];
    const gaps = [[0.28, 0.025, 0.9], [0.58, 0.035, 0.95], [0.82, 0.018, 0.8]];

    for (let x = 0; x < rw; x++) {
      const rx = (x + 0.5) / rw;
      const edge = Math.min(1, rx / 0.04) * Math.min(1, (1 - rx) / 0.04);
      let prof = 0.62 + 0.25 * Math.sin(rx * TAU * (16 + rng() * 0.1)) + 0.14 * Math.sin(rx * TAU * 47);
      prof = Math.min(1, Math.max(0.1, prof));
      for (const [gc, gw, gd] of gaps) prof *= 1.0 - gd * Math.exp(-(((rx - gc) / gw) ** 2));
      const a = Math.round(Math.min(1, Math.max(0, prof * edge * (rings.opacity ?? 0.8))) * 255);
      const t = 0.5 + 0.5 * Math.sin(rx * TAU * 6);
      const c = t < 0.5 ? lerpRgb(cols[0], cols[1], t * 2) : lerpRgb(cols[1], cols[2], (t - 0.5) * 2);
      const r = Math.round(c[0] * 255), g = Math.round(c[1] * 255), b = Math.round(c[2] * 255);
      for (let y = 0; y < rh; y++) {
        const i = (y * rw + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;

    const rGeo = new THREE.RingGeometry(480, 960, 128, 1);
    const pos = rGeo.attributes.position;
    const uv = rGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const dist = Math.hypot(pos.getX(i), pos.getY(i));
      uv.setXY(i, (dist - 480) / (960 - 480), 0.5);
    }
    const rMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: this.isGas ? 0.55 : 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });
    const skyRing = new THREE.Mesh(rGeo, rMat);
    skyRing.position.set(0, -24, 0);
    const elevDeg = Math.min(68, Math.max(40, (rings.tiltDeg || 24) + 22));
    skyRing.rotation.x = Math.PI * 0.5 - (elevDeg * Math.PI) / 180.0;
    skyRing.rotation.z = 0.22;
    this.scene.add(skyRing);
  }

  _buildTerrain() {
    this.terrainMat = makeDetailedTerrainMaterial(this.isGas, this.kind);

    // Frame-1 instant high-detail local mesh with finite-difference normals + Phase 4 coloring
    const geo = new THREE.PlaneGeometry(this.worldSize, this.worldSize, this.segments, this.segments);
    geo.rotateX(-Math.PI * 0.5);
    const pos = geo.attributes.position;
    const normals = new Float32Array(pos.count * 3);
    const colors = new Float32Array(pos.count * 3);
    const eps = 1.6;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const info = this.sampleInfo(x, z);
      const y = info.heightM;
      pos.setY(i, y);

      // Finite-difference normal directly from pure height function (zero mesh seams)
      const hx = this.sampleHeight(x + eps, z) - this.sampleHeight(x - eps, z);
      const hz = this.sampleHeight(x, z + eps) - this.sampleHeight(x, z - eps);
      let nx = -hx / (2 * eps), ny = 1.0, nz = -hz / (2 * eps);
      const nLen = Math.hypot(nx, ny, nz) || 1.0;
      nx /= nLen; ny /= nLen; nz /= nLen;
      normals[i * 3] = nx; normals[i * 3 + 1] = ny; normals[i * 3 + 2] = nz;

      const slope = 1.0 - Math.max(0.0, ny);
      const rgb = sampleTerrainColor(this.terrainCfg, this.pal, info.dx, info.dy, info.dz, info, slope);
      colors[i * 3] = rgb[0]; colors[i * 3 + 1] = rgb[1]; colors[i * 3 + 2] = rgb[2];
    }
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    if (this._terrainMesh) { this.scene.remove(this._terrainMesh); this._terrainMesh.geometry.dispose(); }
    this._terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.scene.add(this._terrainMesh);

    // Compute slope histogram & biggest mountain H/W ratio for the Debug HUD readout
    this._computeDebugMetrics();

    if (this.kind === "oceanic") {
      const wGeo = new THREE.PlaneGeometry(this.worldSize * 1.15, this.worldSize * 1.15);
      wGeo.rotateX(-Math.PI * 0.5);
      const wMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(this.pal[0][0] + 0.04, this.pal[0][1] + 0.10, this.pal[0][2] + 0.18),
        transparent: true,
        opacity: 0.78,
        roughness: 0.16,
        metalness: 0.30,
      });
      const water = new THREE.Mesh(wGeo, wMat);
      water.position.y = this.oceanY;
      this.scene.add(water);
    }

    if (this.kind === "volcanic") {
      const lGeo = new THREE.PlaneGeometry(this.worldSize * 1.15, this.worldSize * 1.15);
      lGeo.rotateX(-Math.PI * 0.5);
      const lava = new THREE.Mesh(lGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(...this.pal[3]) }));
      lava.position.y = -6.5;
      this.scene.add(lava);
    }
  }

  _buildInstancedRocks() {
    // Phase 3: Seeded grid scatter with GPU instancing, power-law sizing,
    // matching terrain palette, smooth normals, and soft dark contact shadows.
    const dens = this.terrainCfg.rockDensity;
    if (dens <= 0.02) return;

    const rockGeo = makeOrganicRockGeo(1.0, 2, this.seed + 999);
    const rockRgb = this.kind === "oceanic"
      ? [0.40, 0.37, 0.33]
      : lerpRgb(this.pal[0], this.pal[2], 0.42);
    const rockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(...rockRgb),
      roughness: this.kind === "ice" ? 0.38 : 0.92,
      metalness: this.kind === "ice" ? 0.12 : 0.02,
      flatShading: false, // smooth normals matching terrain style
    });

    // Soft radial gradient contact shadow texture
    const sc = document.createElement("canvas");
    sc.width = 64; sc.height = 64;
    const sctx = sc.getContext("2d");
    const grad = sctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    grad.addColorStop(0.0, "rgba(0,0,0,0.52)");
    grad.addColorStop(0.6, "rgba(0,0,0,0.22)");
    grad.addColorStop(1.0, "rgba(0,0,0,0.0)");
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 64, 64);
    const shadowTex = new THREE.CanvasTexture(sc);
    const shadowGeo = new THREE.PlaneGeometry(2.6, 2.6);
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const cell = 12.0;
    const halfCells = 14;
    const maxRocks = 420;
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, maxRocks);
    const shadows = new THREE.InstancedMesh(shadowGeo, shadowMat, maxRocks);
    const dummy = new THREE.Object3D();
    const sDummy = new THREE.Object3D();
    let placed = 0;

    for (let gz = -halfCells; gz <= halfCells && placed < maxRocks; gz++) {
      for (let gx = -halfCells; gx <= halfCells && placed < maxRocks; gx++) {
        if (hash2(gx, gz, this.seed + 301) > dens * 0.52) continue;
        const jx = (hash2(gx, gz, this.seed + 317) - 0.5) * cell * 0.92;
        const jz = (hash2(gx, gz, this.seed + 331) - 0.5) * cell * 0.92;
        const x = gx * cell + jx;
        const z = gz * cell + jz;
        if (Math.hypot(x, z) < 5.5) continue;

        const y = this.sampleHeight(x, z);
        if (this.kind === "oceanic" && y < 0.35) continue;
        // Skip steep slopes
        if (this.sampleSlope(x, z) > 0.24) continue;

        // Power-law size distribution (lots of pebbles, few boulders)
        const u = hash2(gx, gz, this.seed + 353);
        const size = 0.22 + Math.pow(u, 3.2) * 2.15;
        const sx = size * (0.85 + hash2(gx, gz, this.seed + 373) * 0.55);
        const sy = size * (0.55 + hash2(gx, gz, this.seed + 389) * 0.55);
        const sz = size * (0.85 + hash2(gx, gz, this.seed + 401) * 0.55);

        // Sink ~35% into the ground
        dummy.position.set(x, y - sy * 0.32, z);
        dummy.rotation.set(
          hash2(gx, gz, this.seed + 419) * TAU,
          hash2(gx, gz, this.seed + 433) * TAU,
          hash2(gx, gz, this.seed + 449) * TAU
        );
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        rocks.setMatrixAt(placed, dummy.matrix);

        // Soft contact shadow directly underneath
        sDummy.position.set(x, y + 0.06, z);
        sDummy.rotation.set(0, 0, 0);
        sDummy.scale.set(Math.max(sx, sz) * 0.95, 1.0, Math.max(sx, sz) * 0.95);
        sDummy.updateMatrix();
        shadows.setMatrixAt(placed, sDummy.matrix);
        placed++;
      }
    }

    rocks.count = placed;
    shadows.count = placed;
    rocks.instanceMatrix.needsUpdate = true;
    shadows.instanceMatrix.needsUpdate = true;
    this.scene.add(shadows);
    this.scene.add(rocks);
  }

  _buildCaves() {
    const rng = mulberry32(this.seed + 808);
    let rockRgb;
    if (this.kind === "oceanic") {
      rockRgb = [0.34, 0.31, 0.27];
    } else if (this.kind === "ice") {
      rockRgb = lerpRgb(this.pal[0], this.pal[1], 0.55);
    } else {
      rockRgb = lerpRgb(this.pal[0], this.pal[1], 0.35);
    }
    const rockDarkRgb = [rockRgb[0] * 0.68, rockRgb[1] * 0.68, rockRgb[2] * 0.68];

    const rockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(...rockRgb),
      roughness: 0.96,
      metalness: 0.02,
      flatShading: false,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(...rockDarkRgb),
      roughness: 1.0,
      metalness: 0.0,
      flatShading: false,
    });
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x050608 });

    const count = 2 + (rng() < 0.5 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      let cx = 0, cz = 0, cy = 0, bestSlope = Infinity;
      for (let attempt = 0; attempt < 18; attempt++) {
        const ang = (i / count) * TAU + rng() * 1.1;
        const dist = 36 + rng() * 78;
        const tx = Math.cos(ang) * dist;
        const tz = Math.sin(ang) * dist;
        const ty = this.sampleHeight(tx, tz);
        if (this.kind === "oceanic" && ty < 1.2) continue;
        const slope = this.sampleSlope(tx, tz);
        if (slope < bestSlope) {
          bestSlope = slope;
          cx = tx; cz = tz; cy = ty;
        }
      }
      if (this.kind === "oceanic" && cy < 1.0) continue;

      this.caveZones.push([cx, cz, 14.0]);

      const yaw = Math.atan2(-cx, -cz) + (rng() - 0.5) * 0.6;
      const g = new THREE.Group();
      g.position.set(cx, cy, cz);
      g.rotation.y = yaw;

      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      const localGround = (lx, lz) => {
        const wx = cx + lx * cosY + lz * sinY;
        const wz = cz - lx * sinY + lz * cosY;
        return this.sampleHeight(wx, wz) - cy;
      };

      const backRock = new THREE.Mesh(
        makeOrganicRockGeo(10.5, 2, this.seed + i * 71 + 1, 1.35, 0.92, 1.05),
        rockMat
      );
      backRock.position.set(0, localGround(0, -10.5) + 2.2, -10.8);
      g.add(backRock);

      const leftH = localGround(-6.2, -2.5);
      const leftPillar = new THREE.Mesh(
        makeOrganicRockGeo(5.8, 2, this.seed + i * 71 + 2, 0.92, 1.12, 1.35),
        rockMat
      );
      leftPillar.position.set(-6.2, leftH + 1.8, -2.8);
      g.add(leftPillar);

      const rightH = localGround(6.2, -2.5);
      const rightPillar = new THREE.Mesh(
        makeOrganicRockGeo(5.8, 2, this.seed + i * 71 + 3, 0.92, 1.12, 1.35),
        rockMat
      );
      rightPillar.position.set(6.2, rightH + 1.8, -2.8);
      g.add(rightPillar);

      const roof = new THREE.Mesh(
        makeOrganicRockGeo(6.8, 2, this.seed + i * 71 + 4, 1.55, 0.56, 1.25),
        rockMat
      );
      roof.position.set(0, Math.max(leftH, rightH) + 6.4, -4.6);
      g.add(roof);

      const sideL = new THREE.Mesh(
        makeOrganicRockGeo(6.0, 2, this.seed + i * 71 + 5, 1.1, 0.65, 1.2),
        innerMat
      );
      sideL.position.set(-9.5, localGround(-9.5, -6.5) + 0.4, -6.5);
      g.add(sideL);

      const sideR = new THREE.Mesh(
        makeOrganicRockGeo(6.0, 2, this.seed + i * 71 + 6, 1.1, 0.65, 1.2),
        innerMat
      );
      sideR.position.set(9.5, localGround(9.5, -6.5) + 0.4, -6.5);
      g.add(sideR);

      const backDark = new THREE.Mesh(new THREE.CircleGeometry(5.6, 14), shadowMat);
      backDark.position.set(0, Math.min(leftH, rightH) + 2.4, -7.8);
      g.add(backDark);

      const floorGeo = new THREE.PlaneGeometry(11.0, 11.0);
      floorGeo.rotateX(-Math.PI * 0.5);
      const floor = new THREE.Mesh(floorGeo, innerMat);
      floor.position.set(0, localGround(0, -3.5) + 0.08, -3.5);
      g.add(floor);

      this.scene.add(g);
    }
  }

  _buildEarthTrees() {
    const rng = mulberry32(303399);
    const maxTrees = 180;
    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.34, 2.8, 6);
    trunkGeo.translate(0, 1.4, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4f3622, roughness: 0.96 });

    const leafGeo = new THREE.ConeGeometry(1.85, 5.2, 7);
    leafGeo.translate(0, 4.6, 0);
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x1e5c29, roughness: 0.88 });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, maxTrees);
    const leaves = new THREE.InstancedMesh(leafGeo, leafMat, maxTrees);
    const dummy = new THREE.Object3D();
    let placed = 0;

    for (let i = 0; i < maxTrees * 4 && placed < maxTrees; i++) {
      const x = (rng() - 0.5) * this.worldSize * 0.86;
      const z = (rng() - 0.5) * this.worldSize * 0.86;
      if (Math.hypot(x, z) < 9.0) continue;

      let inCave = false;
      for (const [cx, cz, cr] of this.caveZones) {
        if (Math.hypot(x - cx, z - cz) < cr + 2.5) {
          inCave = true;
          break;
        }
      }
      if (inCave) continue;

      const y = this.sampleHeight(x, z);
      if (y < 0.7 || y > 26.0) continue;
      if (this.sampleSlope(x, z) > 0.28) continue;
      const sc = 0.75 + rng() * 0.85;
      dummy.position.set(x, y - 0.15, z);
      dummy.rotation.set(0, rng() * TAU, 0);
      dummy.scale.set(sc, sc * (0.9 + rng() * 0.35), sc);
      dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);
      leaves.setMatrixAt(placed, dummy.matrix);
      placed++;
    }
    trunks.count = placed;
    leaves.count = placed;
    trunks.instanceMatrix.needsUpdate = true;
    leaves.instanceMatrix.needsUpdate = true;
    this.scene.add(trunks);
    this.scene.add(leaves);
  }

  _computeDebugMetrics() {
    let over30 = 0, over45 = 0, over60 = 0, maxDeg = 0;
    let minH = Infinity, maxH = -Infinity;
    const grid = 20;
    const total = grid * grid;
    const eps = 2.0 / this.terrainCfg.metersPerRad;
    for (let iz = 0; iz < grid; iz++) {
      for (let ix = 0; ix < grid; ix++) {
        const dx = ((ix / (grid - 1)) * 2 - 1) * this.terrainCfg.surfacePatchRadiusRad;
        const dz = ((iz / (grid - 1)) * 2 - 1) * this.terrainCfg.surfacePatchRadiusRad;
        const h0 = sampleTerrainInfo(this.terrainCfg, dx, 1.0, dz, 0).height;
        const hm = h0 * this.terrainCfg.surfaceAmp;
        if (hm < minH) minH = hm;
        if (hm > maxH) maxH = hm;
        const hx = sampleTerrainInfo(this.terrainCfg, dx + eps, 1.0, dz, 0).height - h0;
        const hz = sampleTerrainInfo(this.terrainCfg, dx, 1.0, dz + eps, 0).height - h0;
        const deg = (Math.atan(Math.hypot(hx, hz) / eps) * 180) / Math.PI;
        if (deg > maxDeg) maxDeg = deg;
        if (deg > 30) over30++;
        if (deg > 45) over45++;
        if (deg > 60) over60++;
      }
    }
    const baseWidthM = this.terrainCfg.metersPerRad / Math.max(0.5, this.terrainCfg.mountainFreq);
    this.debugStats = {
      over30: ((over30 / total) * 100).toFixed(1),
      over45: ((over45 / total) * 100).toFixed(1),
      over60: ((over60 / total) * 100).toFixed(1),
      maxDeg: maxDeg.toFixed(1),
      minH: minH.toFixed(1),
      maxH: maxH.toFixed(1),
      hwRatio: ((maxH - minH) / baseWidthM).toFixed(2),
    };
  }

  _buildDebugPanel() {
    if (this._debugEl) this._debugEl.remove();
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:45;font:11px/1.4 'Inter',system-ui,sans-serif;color:#dbe7f5;pointer-events:auto;";
    const btn = document.createElement("button");
    btn.textContent = "TERRAIN DEBUG";
    btn.style.cssText = "background:rgba(10,16,28,0.82);border:1px solid rgba(110,170,255,0.38);color:#cfe4ff;padding:5px 10px;border-radius:6px;cursor:pointer;font:600 10px/1 'Inter',sans-serif;letter-spacing:0.08em;";
    const body = document.createElement("div");
    body.style.cssText = "display:none;margin-top:6px;background:rgba(8,13,22,0.88);border:1px solid rgba(110,170,255,0.28);border-radius:8px;padding:10px 12px;width:230px;backdrop-filter:blur(8px);";
    const s = this.debugStats || {};
    const c = this.terrainCfg;
    const statsDiv = document.createElement("div");
    const renderStats = () => {
      const ds = this.debugStats || {};
      statsDiv.innerHTML =
        `<div style="color:#7fb8ff;font-weight:700;margin-bottom:4px;">${c.archetype.toUpperCase()} · SEED ${c.seed}</div>` +
        `<div>Relief: ${ds.minH}m .. ${ds.maxH}m · H/W ${ds.hwRatio}</div>` +
        `<div>Slope &gt;30°: ${ds.over30}% · &gt;45°: ${ds.over45}% · &gt;60°: ${ds.over60}%</div>` +
        `<div style="margin-bottom:8px;">Max slope: ${ds.maxDeg}°</div>`;
    };
    renderStats();
    body.appendChild(statsDiv);

    const addSlider = (label, key, min, max, step) => {
      const row = document.createElement("label");
      row.style.cssText = "display:block;margin-bottom:6px;";
      const valSpan = document.createElement("span");
      valSpan.style.float = "right";
      valSpan.textContent = Number(c[key]).toFixed(2);
      row.innerHTML = `<span>${label}</span>`;
      row.appendChild(valSpan);
      const inp = document.createElement("input");
      inp.type = "range"; inp.min = min; inp.max = max; inp.step = step; inp.value = c[key];
      inp.style.cssText = "width:100%;margin-top:2px;";
      inp.addEventListener("input", (e) => {
        e.stopPropagation();
        c[key] = parseFloat(inp.value);
        valSpan.textContent = c[key].toFixed(2);
      });
      inp.addEventListener("change", () => {
        this._rebuildTerrainOnly();
        renderStats();
      });
      row.appendChild(inp);
      body.appendChild(row);
    };

    // Walk speed slider (1 - 100 m/s) always available on surface
    {
      const row = document.createElement("label");
      row.style.cssText = "display:block;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid rgba(110,170,255,0.2);";
      const valSpan = document.createElement("span");
      valSpan.style.float = "right";
      valSpan.textContent = `${this.walkSpeed.toFixed(0)} m/s`;
      row.innerHTML = `<span>Walk Speed (Scroll)</span>`;
      row.appendChild(valSpan);
      const inp = document.createElement("input");
      inp.type = "range"; inp.min = 1; inp.max = 100; inp.step = 1; inp.value = this.walkSpeed;
      inp.style.cssText = "width:100%;margin-top:2px;";
      inp.addEventListener("input", (e) => {
        e.stopPropagation();
        this.walkSpeed = parseFloat(inp.value);
        valSpan.textContent = `${this.walkSpeed.toFixed(0)} m/s`;
      });
      row.appendChild(inp);
      body.appendChild(row);
      this._speedSliderEl = inp;
      this._speedValEl = valSpan;
    }

    if (!this.isGas) {
      addSlider("Mountain Slope", "mountainSlopeFactor", 0.0, 0.45, 0.02);
      addSlider("Max Slope (°)", "maxSlopeDeg", 18, 55, 1);
      addSlider("Erosion k", "erosionK", 0.0, 2.5, 0.1);
      addSlider("Crater Density", "craterDensity", 0.0, 1.0, 0.05);
    }

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      body.style.display = body.style.display === "none" ? "block" : "none";
    });
    wrap.appendChild(btn);
    wrap.appendChild(body);
    document.body.appendChild(wrap);
    this._debugEl = wrap;
  }

  _rebuildTerrainOnly() {
    if (!this._terrainMesh) return;
    const geo = new THREE.PlaneGeometry(this.worldSize, this.worldSize, this.segments, this.segments);
    geo.rotateX(-Math.PI * 0.5);
    const pos = geo.attributes.position;
    const normals = new Float32Array(pos.count * 3);
    const colors = new Float32Array(pos.count * 3);
    const eps = 1.6;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const info = this.sampleInfo(x, z);
      pos.setY(i, info.heightM);
      const hx = this.sampleHeight(x + eps, z) - this.sampleHeight(x - eps, z);
      const hz = this.sampleHeight(x, z + eps) - this.sampleHeight(x, z - eps);
      let nx = -hx / (2 * eps), ny = 1.0, nz = -hz / (2 * eps);
      const nLen = Math.hypot(nx, ny, nz) || 1.0;
      nx /= nLen; ny /= nLen; nz /= nLen;
      normals[i * 3] = nx; normals[i * 3 + 1] = ny; normals[i * 3 + 2] = nz;
      const slope = 1.0 - Math.max(0.0, ny);
      const rgb = sampleTerrainColor(this.terrainCfg, this.pal, info.dx, info.dy, info.dz, info, slope);
      colors[i * 3] = rgb[0]; colors[i * 3 + 1] = rgb[1]; colors[i * 3 + 2] = rgb[2];
    }
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this._terrainMesh.geometry.dispose();
    this._terrainMesh.geometry = geo;
    this._computeDebugMetrics();
  }

  setWalkSpeed(speed) {
    this.walkSpeed = Math.max(1.0, Math.min(100.0, speed));
    if (this._speedSliderEl) this._speedSliderEl.value = this.walkSpeed;
    if (this._speedValEl) this._speedValEl.textContent = `${this.walkSpeed.toFixed(0)} m/s`;
  }

  queueJump() {
    this._jumpQueued = true;
  }

  _syncCamera() {
    this.camera.position.copy(this.pos);
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
  }

  update(dt, heldKeys, mouse, touchMove, lookSensitivity = 1.0) {
    if (mouse.vx || mouse.vy) {
      const scale = 2.6 * lookSensitivity;
      this.yaw -= mouse.vx * scale;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch - mouse.vy * scale));
      mouse.vx = 0;
      mouse.vy = 0;
    }

    const tm = touchMove || { fwd: 0, strafe: 0, lift: 0 };
    const fwdIn = (heldKeys["w"] ? 1 : 0) - (heldKeys["s"] ? 1 : 0) + (tm.fwd || 0);
    const strIn = (heldKeys["d"] ? 1 : 0) - (heldKeys["a"] ? 1 : 0) + (tm.strafe || 0);
    const mag = Math.hypot(fwdIn, strIn);
    if (mag > 0.02) {
      const nf = fwdIn / Math.max(1, mag);
      const ns = strIn / Math.max(1, mag);
      const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
      const dx = (-sinY * nf + cosY * ns) * this.walkSpeed * dt;
      const dz = (-cosY * nf - sinY * ns) * this.walkSpeed * dt;
      const half = this.worldSize * 0.46;
      this.pos.x = Math.max(-half, Math.min(half, this.pos.x + dx));
      this.pos.z = Math.max(-half, Math.min(half, this.pos.z + dz));
    }

    if ((heldKeys[" "] || tm.lift > 0.5 || this._jumpQueued) && this.grounded) {
      this.velY = this.jumpSpeed;
      this.grounded = false;
    }
    this._jumpQueued = false;

    this.velY -= this.gravity * dt;
    this.pos.y += this.velY * dt;

    const floorY = Math.max(this.sampleHeight(this.pos.x, this.pos.z), this.oceanY - 0.15) + this.eyeHeight;
    if (this.pos.y <= floorY) {
      this.pos.y = floorY;
      this.velY = 0.0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }

    if (this._gasCloudTex) {
      this._gasCloudTex.offset.x = (this._gasCloudTex.offset.x + dt * 0.018) % 1.0;
      this._gasCloudTex.offset.y = (this._gasCloudTex.offset.y + dt * 0.007) % 1.0;
    }
    this._syncCamera();

    // Update Phase 5 Cube-Sphere Quadtree LOD around the camera
    if (this.lod) {
      const localCam = {
        x: this.pos.x - this.lod.group.position.x,
        y: this.pos.y - this.lod.group.position.y,
        z: this.pos.z - this.lod.group.position.z,
      };
      this.lod.update(localCam);
    }
  }

  resize(w, h) {
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    if (this._debugEl) { this._debugEl.remove(); this._debugEl = null; }
    if (this.lod) {
      this.lod.dispose();
      this.lod = null;
    }
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
