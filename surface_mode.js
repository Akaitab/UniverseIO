/**
 * surface_mode.js — Full WALKABLE SPHERE planetary surface mode for STELLAR ATLAS.
 *
 * Walk or fly all the way around ANY planet (rocky, Moon, Mars, Earth, ice,
 * volcanic, and gas giants) with zero invisible walls!
 * - Single ground mesh: CubeSphereLOD (6-face quadtree, 33x33 chunks, skirts,
 *   finite-difference normals, octave clamping, inline Blob Web Worker).
 * - Parallel-transported spherical tangent frame (zero gimbal lock at poles).
 * - Grainy sandy albedo + dual-octave triplanar normal bump in shader.
 * - Seamless toroidal gas-giant cloud dome + soaring planetary rings.
 * - Live TERRAIN DEBUG panel with LAT/LON, relief, slope histogram, and
 *   1-100 m/s walk speed slider.
 */

import * as THREE from "three";
import { createTerrainConfig, sampleTerrainInfo, valueNoise3DWithDeriv } from "./terrain_core.js";
import { CubeSphereLOD } from "./cube_sphere_lod.js";
import { DestructionSystem, WEAPON_DEFS } from "./destruction.js";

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

function makeDetailedTerrainMaterial(isGas, kind) {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: isGas ? 1.0 : (kind === "ice" ? 0.42 : 0.97),
    metalness: kind === "ice" ? 0.14 : 0.03,
    side: THREE.DoubleSide,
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
             float d = length(vViewPosition);
             float gFade = clamp(1.0 - d / 760.0, 0.0, 1.0);
             if (gFade > 0.01) {
               vec3 tb = abs(normalize(vDetailWorldNorm));
               tb = pow(tb, vec3(4.0));
               tb /= max(0.0001, tb.x + tb.y + tb.z);
               float nX = detNoise(vDetailWorldPos.zyx * 1.8) - 0.5;
               float nY = detNoise(vDetailWorldPos.xzy * 1.8) - 0.5;
               float nZ = detNoise(vDetailWorldPos.xyz * 1.8) - 0.5;
               float coarse = nX * tb.x + nY * tb.y + nZ * tb.z;
               float medium = detNoise(vDetailWorldPos * 5.6) - 0.5;
               float grit   = detHash(floor(vDetailWorldPos * 16.0)) - 0.5;
               float grain  = coarse * 0.16 + medium * 0.11 + grit * 0.08;
               diffuseColor.rgb = clamp(diffuseColor.rgb + grain * gFade, 0.0, 1.0);
             }
           }`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
           {
             float d = length(vViewPosition);
             float fade = clamp(1.0 - d / 620.0, 0.0, 1.0);
             if (fade > 0.01) {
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

  // Cave entrance cutout uniforms (keeps entire mountain intact overhead while opening crisp cave mouths!)
  const maxPortals = 16;
  mat.userData.caveUniforms = {
    uPortalCount: { value: 0 },
    uPortalCenters: { value: Array.from({ length: maxPortals }, () => new THREE.Vector3(0, 1, 0)) },
    uPortalRadii: { value: new Float32Array(maxPortals) },
  };
  if (!isGas) {
    const prevCompile = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uPortalCount = mat.userData.caveUniforms.uPortalCount;
      shader.uniforms.uPortalCenters = mat.userData.caveUniforms.uPortalCenters;
      shader.uniforms.uPortalRadii = mat.userData.caveUniforms.uPortalRadii;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
           uniform int uPortalCount;
           uniform vec3 uPortalCenters[${maxPortals}];
           uniform float uPortalRadii[${maxPortals}];`
        )
        .replace(
          "#include <clipping_planes_fragment>",
          `#include <clipping_planes_fragment>
           for (int i = 0; i < ${maxPortals}; i++) {
             if (i >= uPortalCount) break;
             vec3 pDir = normalize(vDetailWorldPos);
             if (dot(pDir, uPortalCenters[i]) > cos(uPortalRadii[i])) discard;
           }`
        );
    };
  }
  return mat;
}

export const SOL_SURFACE_PROFILES = {
  mercury: {
    name: "Mercury", seedInt: 1011, classification: "rocky", radiusKm: 2439.7,
    craterDensity: 0.92, ridgeFactor: 0.55, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.24, 0.22, 0.20], [0.44, 0.41, 0.38], [0.62, 0.59, 0.55], [0.80, 0.77, 0.72]],
    atmosphere: null, rings: null,
  },
  venus: {
    name: "Venus", seedInt: 2022, classification: "volcanic", radiusKm: 6051.8,
    craterDensity: 0.35, ridgeFactor: 0.65, lavaFactor: 0.55, oceanLevel: 0.0,
    palette: [[0.20, 0.12, 0.07], [0.48, 0.28, 0.14], [0.74, 0.50, 0.24], [1.00, 0.58, 0.16]],
    atmosphere: { color: [0.92, 0.68, 0.36], intensity: 0.92 }, rings: null,
  },
  earth: {
    name: "Earth", seedInt: 3033, isEarth: true, classification: "oceanic", radiusKm: 6371.0,
    craterDensity: 0.0, ridgeFactor: 0.70, lavaFactor: 0.0, oceanLevel: 0.30,
    palette: [[0.06, 0.22, 0.50], [0.16, 0.46, 0.22], [0.42, 0.48, 0.32], [0.92, 0.94, 0.97]],
    atmosphere: { color: [0.38, 0.68, 1.00], intensity: 0.85 }, rings: null,
  },
  mars: {
    name: "Mars", seedInt: 4044, classification: "rocky", radiusKm: 3389.5,
    craterDensity: 0.82, ridgeFactor: 0.65, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.30, 0.12, 0.07], [0.58, 0.24, 0.14], [0.80, 0.42, 0.24], [0.92, 0.64, 0.42]],
    atmosphere: { color: [0.86, 0.50, 0.34], intensity: 0.55 }, rings: null,
  },
  jupiter: {
    name: "Jupiter", seedInt: 6066, classification: "gas", radiusKm: 69911.0,
    craterDensity: 0.0, ridgeFactor: 0.0, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.28, 0.18, 0.12], [0.62, 0.44, 0.28], [0.84, 0.68, 0.48], [0.94, 0.86, 0.72]],
    atmosphere: { color: [0.82, 0.64, 0.44], intensity: 1.0 }, rings: null,
  },
  saturn: {
    name: "Saturn", seedInt: 7077, classification: "gas", radiusKm: 58232.0,
    craterDensity: 0.0, ridgeFactor: 0.0, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.36, 0.30, 0.20], [0.68, 0.58, 0.40], [0.88, 0.80, 0.60], [0.96, 0.90, 0.74]],
    atmosphere: { color: [0.88, 0.78, 0.56], intensity: 1.0 },
    rings: {
      inner: 1.4, outer: 2.5, tiltDeg: 18, opacity: 0.88,
      colors: [[0.72, 0.62, 0.46], [0.90, 0.82, 0.64], [0.96, 0.91, 0.78]],
      bandSeed: 70771,
    },
  },
  uranus: {
    name: "Uranus", seedInt: 8088, classification: "gas", radiusKm: 25362.0,
    craterDensity: 0.0, ridgeFactor: 0.0, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.20, 0.46, 0.54], [0.38, 0.72, 0.78], [0.62, 0.86, 0.90], [0.84, 0.95, 0.97]],
    atmosphere: { color: [0.56, 0.86, 0.90], intensity: 1.0 },
    rings: {
      inner: 1.5, outer: 2.1, tiltDeg: 62, opacity: 0.45,
      colors: [[0.58, 0.78, 0.84], [0.76, 0.90, 0.94], [0.88, 0.95, 0.98]],
      bandSeed: 80881,
    },
  },
  neptune: {
    name: "Neptune", seedInt: 9099, classification: "gas", radiusKm: 24622.0,
    craterDensity: 0.0, ridgeFactor: 0.0, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.06, 0.14, 0.42], [0.14, 0.30, 0.72], [0.28, 0.54, 0.92], [0.68, 0.84, 1.00]],
    atmosphere: { color: [0.24, 0.48, 0.94], intensity: 1.0 }, rings: null,
  },
  moon: {
    name: "Moon", seedInt: 5055, classification: "rocky", radiusKm: 1737.4,
    craterDensity: 1.0, ridgeFactor: 0.50, lavaFactor: 0.0, oceanLevel: 0.0,
    palette: [[0.20, 0.20, 0.21], [0.40, 0.40, 0.42], [0.60, 0.60, 0.62], [0.82, 0.82, 0.84]],
    atmosphere: null, rings: null,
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

    this.terrainCfg = profile._terrainCfg || createTerrainConfig(profile);
    profile._terrainCfg = this.terrainCfg;
    this.pal = profile.palette || [[0.2, 0.2, 0.2], [0.45, 0.45, 0.45], [0.7, 0.7, 0.7], [0.9, 0.9, 0.9]];

    // Playable walkable globe radius (meters)
    const rKm = profile.radiusKm || 6371.0;
    this.radius = this.isGas ? 1400 : (rKm < 3000 ? 900 : 1200);
    this.heightScale = this.isGas ? 58.0 : (this.terrainCfg.isMoon ? 220.0 : 380.0);
    this.oceanAlt = this.kind === "oceanic" ? 0.0 : -9999.0;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.2, 6500);

    // Physics (planet-scaled gravity, 1-100 m/s walk speed)
    const gScale = this.isGas ? 1.1 : Math.min(1.65, Math.max(0.28, rKm / 6371.0));
    this.gravity = 15.0 * gScale;
    this.jumpSpeed = 8.8 * Math.sqrt(gScale * 0.55 + 0.45);
    this.walkSpeed = 14.0;
    this.eyeHeight = 1.9;

    // Spherical tangent frame (no gimbal lock anywhere on the sphere!)
    this.up = new THREE.Vector3(0, 1, 0);
    this.forward = new THREE.Vector3(0, 0, -1);
    this.right = new THREE.Vector3(1, 0, 0);
    this.pitch = 0.0;
    this.velRad = 0.0;
    this.grounded = false;
    this._jumpQueued = false;

    const startGround = this._groundRadiusAtDir(this.up.x, this.up.y, this.up.z);
    this.alt = Math.max(startGround - this.radius, this.oceanAlt + 0.8) + this.eyeHeight + 0.4;
    this.pos = this.up.clone().multiplyScalar(this.radius + this.alt);

    this._buildSkyAndLighting();
    this._buildPlanetSphere();
    if (!this.isGas) this._buildSpawnRegionRocks();
    if (this.isEarth) this._buildEarthTrees();
    if (this.isGas) this._buildGasCloudDome();
    if (profile.rings) this._buildSkyRings(profile.rings);
    this.destruction = new DestructionSystem(this);
    this._computeDebugMetrics();
    this._buildDebugPanel();
    this._buildDestructionPanel();
    this._headlamp = new THREE.PointLight(0xffe9c2, 0.0, 58.0, 1.6);
    this.scene.add(this._headlamp);
    this._syncCamera();
  }

  syncOceanBlasts() {
    if (!this._oceanUniforms) return;
    const list = this.terrainCfg.blastCraters || [];
    const maxCraters = 40;
    const start = Math.max(0, list.length - maxCraters);
    const count = list.length - start;
    this._oceanUniforms.uBlastCount.value = count;
    for (let i = 0; i < count; i++) {
      const bc = list[start + i];
      this._oceanUniforms.uBlastCenters.value[i].set(bc.dx, bc.dy, bc.dz);
      this._oceanUniforms.uBlastRadii.value[i] = bc.r;
    }
  }

  _isInsideBlastCrater(dx, dy, dz) {
    const list = this.terrainCfg.blastCraters;
    if (list && list.length > 0) {
      for (let i = 0; i < list.length; i++) {
        const bc = list[i];
        if (dx * bc.dx + dy * bc.dy + dz * bc.dz > Math.cos(bc.r * 1.18)) return true;
      }
    }
    const carves = this.terrainCfg.boreCarves;
    if (carves && carves.length > 0) {
      for (let i = 0; i < carves.length; i++) {
        const bc = carves[i];
        if (dx * bc.dx + dy * bc.dy + dz * bc.dz > Math.cos(bc.r * 1.12)) return true;
      }
    }
    return false;
  }

  destroyPropsInRadius(up, angRad) {
    const cosThresh = Math.cos(angRad);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    if (this._rocksData) {
      let dirty = false;
      for (let i = 0; i < this._rocksData.items.length; i++) {
        const it = this._rocksData.items[i];
        if (!it.alive) continue;
        if (it.dir.dot(up) > cosThresh) {
          it.alive = false;
          this._rocksData.mesh.setMatrixAt(i, zero);
          dirty = true;
        }
      }
      if (dirty) this._rocksData.mesh.instanceMatrix.needsUpdate = true;
    }
    if (this._treesData) {
      let dirty = false;
      for (let i = 0; i < this._treesData.items.length; i++) {
        const it = this._treesData.items[i];
        if (!it.alive) continue;
        if (it.dir.dot(up) > cosThresh) {
          it.alive = false;
          this._treesData.trunks.setMatrixAt(i, zero);
          this._treesData.leaves.setMatrixAt(i, zero);
          dirty = true;
        }
      }
      if (dirty) {
        this._treesData.trunks.instanceMatrix.needsUpdate = true;
        this._treesData.leaves.instanceMatrix.needsUpdate = true;
      }
    }
  }

  restoreAllProps() {
    if (this._rocksData) {
      for (let i = 0; i < this._rocksData.items.length; i++) {
        const it = this._rocksData.items[i];
        it.alive = true;
        this._rocksData.mesh.setMatrixAt(i, it.matrix);
      }
      this._rocksData.mesh.instanceMatrix.needsUpdate = true;
    }
    if (this._treesData) {
      for (let i = 0; i < this._treesData.items.length; i++) {
        const it = this._treesData.items[i];
        it.alive = true;
        this._treesData.trunks.setMatrixAt(i, it.matrix);
        this._treesData.leaves.setMatrixAt(i, it.matrix);
      }
      this._treesData.trunks.instanceMatrix.needsUpdate = true;
      this._treesData.leaves.instanceMatrix.needsUpdate = true;
    }
  }

  syncCavePortals() {
    const cu = this.terrainMat && this.terrainMat.userData && this.terrainMat.userData.caveUniforms;
    if (!cu) return;
    const list = this.terrainCfg.cavePortals || [];
    const maxP = 16;
    const start = Math.max(0, list.length - maxP);
    const count = list.length - start;
    cu.uPortalCount.value = count;
    for (let i = 0; i < count; i++) {
      const p = list[start + i];
      cu.uPortalCenters.value[i].set(p.dx, p.dy, p.dz);
      cu.uPortalRadii.value[i] = p.r;
    }
  }

  _isInCavePortal(dx, dy, dz) {
    const list = this.terrainCfg.cavePortals;
    if (!list || !list.length) return false;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (dx * p.dx + dy * p.dy + dz * p.dz > Math.cos(p.r)) return true;
    }
    return false;
  }

  _findEnclosingCaveNode(posVec) {
    const nodes = this.terrainCfg.boreNodes;
    if (!nodes || !nodes.length) return null;
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const d = Math.hypot(posVec.x - n.x, posVec.y - n.y, posVec.z - n.z);
      if (d < n.r * 1.15 && d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  }

  _groundRadiusAtDir(dx, dy, dz) {
    const h = sampleTerrainInfo(this.terrainCfg, dx, dy, dz, 0.0).height;
    return this.radius + h * this.heightScale;
  }

  _buildSkyAndLighting() {
    if (this.hasAtmosphere) {
      const ac = (this.profile.atmosphere && this.profile.atmosphere.color) || this.pal[2];
      const horizon = new THREE.Color(ac[0] * 0.90 + 0.10, ac[1] * 0.90 + 0.10, ac[2] * 0.90 + 0.10);
      const zenith = new THREE.Color(ac[0] * (this.isGas ? 0.42 : 0.28), ac[1] * (this.isGas ? 0.42 : 0.32), ac[2] * (this.isGas ? 0.48 : 0.44));

      this.scene.background = horizon.clone();
      this.scene.fog = new THREE.FogExp2(horizon.getHex(), this.isGas ? 0.0028 : 0.00075);

      const skyGeo = new THREE.SphereGeometry(5200, 32, 20);
      const skyMat = new THREE.ShaderMaterial({
        uniforms: { uZenith: { value: zenith }, uHorizon: { value: horizon } },
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          varying vec3 vDir;
          void main() {
            float h = clamp(abs(vDir.y), 0.0, 1.0);
            vec3 col = mix(uHorizon, uZenith, pow(h, 0.56));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      this.scene.add(new THREE.Mesh(skyGeo, skyMat));
      this.scene.add(new THREE.HemisphereLight(horizon.getHex(), 0x222633, this.isGas ? 1.15 : 0.85));
    } else {
      this.scene.background = new THREE.Color(0x020308);
      const starCount = 2400;
      const positions = new Float32Array(starCount * 3);
      const rng = mulberry32(this.seed + 5555);
      for (let i = 0; i < starCount; i++) {
        const th = rng() * TAU;
        const ph = Math.acos(2 * rng() - 1);
        const r = 4600;
        positions[i * 3] = r * Math.sin(ph) * Math.cos(th);
        positions[i * 3 + 1] = r * Math.cos(ph);
        positions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      }
      const sGeo = new THREE.BufferGeometry();
      sGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      this.scene.add(new THREE.Points(sGeo, new THREE.PointsMaterial({ color: 0xeaf2ff, size: 1.8, sizeAttenuation: false })));
    }

    const sunDir = new THREE.Vector3(0.58, 0.45, -0.68).normalize();
    const sunMesh = new THREE.Mesh(
      new THREE.SphereGeometry(this.isGas ? 80 : 110, 20, 16),
      new THREE.MeshBasicMaterial({ color: this.kind === "volcanic" ? 0xffd2a6 : 0xfff5dc, fog: this.isGas })
    );
    sunMesh.position.copy(sunDir).multiplyScalar(4200);
    this.scene.add(sunMesh);

    const sunLight = new THREE.DirectionalLight(0xfff4e0, this.hasAtmosphere ? 1.5 : 1.9);
    sunLight.position.copy(sunDir).multiplyScalar(3200);
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight(this.hasAtmosphere ? 0x6b7c99 : 0x2a3345, this.hasAtmosphere ? 0.52 : 0.38));
  }

  _buildPlanetSphere() {
    this.terrainMat = makeDetailedTerrainMaterial(this.isGas, this.kind);
    this.lod = new CubeSphereLOD(this.terrainCfg, this.pal, this.terrainMat, {
      radius: this.radius,
      heightScale: this.heightScale,
      seg: 32,          // 33x33 vertices per chunk
      maxDepth: 4,      // crisp close-up detail anywhere on the globe
      splitFactor: 2.35,
      maxBuildsPerFrame: 12,
      maxCache: 160,
    });
    this.scene.add(this.lod.group);
    // Synchronously build the closest chunks so frame 1 has solid ground immediately!
    this.lod.warmImmediate(this.pos, 18);

    if (this.kind === "oceanic") {
      const maxCraters = 40;
      const centers = Array.from({ length: maxCraters }, () => new THREE.Vector3(0, 1, 0));
      const radii = new Float32Array(maxCraters);
      this._oceanUniforms = {
        uBlastCount: { value: 0 },
        uBlastCenters: { value: centers },
        uBlastRadii: { value: radii },
      };
      const wGeo = new THREE.SphereGeometry(this.radius + this.oceanAlt, 64, 48);
      const wMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(this.pal[0][0] + 0.04, this.pal[0][1] + 0.10, this.pal[0][2] + 0.18),
        transparent: true,
        opacity: 0.80,
        roughness: 0.16,
        metalness: 0.28,
      });
      wMat.onBeforeCompile = (shader) => {
        shader.uniforms.uBlastCount = this._oceanUniforms.uBlastCount;
        shader.uniforms.uBlastCenters = this._oceanUniforms.uBlastCenters;
        shader.uniforms.uBlastRadii = this._oceanUniforms.uBlastRadii;
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vOceanDir;")
          .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvOceanDir = normalize(position);");
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
             varying vec3 vOceanDir;
             uniform int uBlastCount;
             uniform vec3 uBlastCenters[${maxCraters}];
             uniform float uBlastRadii[${maxCraters}];`
          )
          .replace(
            "#include <clipping_planes_fragment>",
            `#include <clipping_planes_fragment>
             for (int i = 0; i < ${maxCraters}; i++) {
               if (i >= uBlastCount) break;
               float d = dot(normalize(vOceanDir), uBlastCenters[i]);
               if (d > cos(uBlastRadii[i] * 1.18)) discard;
             }`
          );
      };
      this.scene.add(new THREE.Mesh(wGeo, wMat));
    }

    if (this.kind === "volcanic") {
      const lGeo = new THREE.SphereGeometry(this.radius - 14.0, 48, 32);
      this.scene.add(new THREE.Mesh(lGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(...this.pal[3]) })));
    }
  }

  _buildGasCloudDome() {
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

    const domeGeo = new THREE.SphereGeometry(this.radius + 950, 32, 20);
    const domeMat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity: 0.48, depthWrite: false, side: THREE.BackSide, fog: true,
    });
    this.scene.add(new THREE.Mesh(domeGeo, domeMat));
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

    const rIn = this.radius * 1.65;
    const rOut = this.radius * 3.1;
    const rGeo = new THREE.RingGeometry(rIn, rOut, 128, 1);
    const pos = rGeo.attributes.position;
    const uv = rGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const dist = Math.hypot(pos.getX(i), pos.getY(i));
      uv.setXY(i, (dist - rIn) / (rOut - rIn), 0.5);
    }
    const skyRing = new THREE.Mesh(rGeo, new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity: this.isGas ? 0.65 : 0.88,
      side: THREE.DoubleSide, depthWrite: false, fog: false,
    }));
    // Tilted cleanly around the planet center so rings arch overhead from the spawn pole & vary as you walk!
    const tiltDeg = Math.min(68, Math.max(40, (rings.tiltDeg || 24) + 22));
    skyRing.rotation.x = Math.PI * 0.5 - (tiltDeg * Math.PI) / 180.0;
    skyRing.rotation.z = 0.22;
    this.scene.add(skyRing);
  }

  _buildSpawnRegionRocks() {
    const dens = this.terrainCfg.rockDensity;
    if (dens <= 0.02) return;
    const rockGeo = makeOrganicRockGeo(1.0, 2, this.seed + 999);
    const rockRgb = this.kind === "oceanic" ? [0.40, 0.37, 0.33] : lerpRgb(this.pal[0], this.pal[2], 0.42);
    const rockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(...rockRgb), roughness: this.kind === "ice" ? 0.38 : 0.92,
      metalness: this.kind === "ice" ? 0.12 : 0.02, flatShading: false,
    });
    const maxRocks = 320;
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, maxRocks);
    const dummy = new THREE.Object3D();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    let placed = 0;
    const rockItems = [];

    for (let i = 0; i < 900 && placed < maxRocks; i++) {
      if (hash2(i, 7, this.seed + 301) > dens * 0.55) continue;
      const ang = hash2(i, 1, this.seed + 317) * TAU;
      const radAng = 0.008 + Math.sqrt(hash2(i, 2, this.seed + 331)) * 0.24; // ~±14° cap around spawn
      dir.set(Math.sin(radAng) * Math.cos(ang), Math.cos(radAng), Math.sin(radAng) * Math.sin(ang)).normalize();
      const gr = this._groundRadiusAtDir(dir.x, dir.y, dir.z);
      if (this.kind === "oceanic" && gr < this.radius + this.oceanAlt + 0.6) continue;

      const u = hash2(i, 3, this.seed + 353);
      const size = 0.26 + Math.pow(u, 3.0) * 2.4;
      const sx = size * (0.85 + hash2(i, 4, this.seed + 373) * 0.55);
      const sy = size * (0.55 + hash2(i, 5, this.seed + 389) * 0.55);
      const sz = size * (0.85 + hash2(i, 6, this.seed + 401) * 0.55);

      dummy.position.copy(dir).multiplyScalar(gr - sy * 0.32);
      dummy.quaternion.setFromUnitVectors(yAxis, dir);
      dummy.rotateY(hash2(i, 8, this.seed + 433) * TAU);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      rocks.setMatrixAt(placed, dummy.matrix);
      rockItems.push({ dir: dir.clone(), matrix: dummy.matrix.clone(), alive: true });
      placed++;
    }
    rocks.count = placed;
    rocks.instanceMatrix.needsUpdate = true;
    this.scene.add(rocks);
    this._rocksData = { mesh: rocks, items: rockItems };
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
    const yAxis = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    let placed = 0;
    const treeItems = [];

    for (let i = 0; i < 800 && placed < maxTrees; i++) {
      const ang = rng() * TAU;
      const radAng = 0.01 + Math.sqrt(rng()) * 0.28;
      dir.set(Math.sin(radAng) * Math.cos(ang), Math.cos(radAng), Math.sin(radAng) * Math.sin(ang)).normalize();
      const gr = this._groundRadiusAtDir(dir.x, dir.y, dir.z);
      const alt = gr - this.radius;
      if (alt < 1.2 || alt > 28.0) continue;

      const sc = 0.75 + rng() * 0.85;
      dummy.position.copy(dir).multiplyScalar(gr - 0.2);
      dummy.quaternion.setFromUnitVectors(yAxis, dir);
      dummy.rotateY(rng() * TAU);
      dummy.scale.set(sc, sc * (0.9 + rng() * 0.35), sc);
      dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);
      leaves.setMatrixAt(placed, dummy.matrix);
      treeItems.push({ dir: dir.clone(), matrix: dummy.matrix.clone(), alive: true });
      placed++;
    }
    trunks.count = placed;
    leaves.count = placed;
    trunks.instanceMatrix.needsUpdate = true;
    leaves.instanceMatrix.needsUpdate = true;
    this.scene.add(trunks);
    this.scene.add(leaves);
    this._treesData = { trunks, leaves, items: treeItems };
  }

  _computeDebugMetrics() {
    let over30 = 0, over45 = 0, over60 = 0, maxDeg = 0;
    let minH = Infinity, maxH = -Infinity;
    const grid = 16;
    const total = grid * grid;
    const eps = 0.004;
    for (let iz = 0; iz < grid; iz++) {
      for (let ix = 0; ix < grid; ix++) {
        const dx = ((ix / (grid - 1)) * 2 - 1) * 0.35;
        const dz = ((iz / (grid - 1)) * 2 - 1) * 0.35;
        const l = Math.hypot(dx, 1, dz);
        const h0 = sampleTerrainInfo(this.terrainCfg, dx / l, 1 / l, dz / l, 0).height;
        const hm = h0 * this.heightScale;
        if (hm < minH) minH = hm;
        if (hm > maxH) maxH = hm;
        const hx = sampleTerrainInfo(this.terrainCfg, (dx + eps) / l, 1 / l, dz / l, 0).height - h0;
        const hz = sampleTerrainInfo(this.terrainCfg, dx / l, 1 / l, (dz + eps) / l, 0).height - h0;
        const slopeTan = (Math.hypot(hx, hz) * this.heightScale) / (eps * this.radius);
        const deg = (Math.atan(slopeTan) * 180) / Math.PI;
        if (deg > maxDeg) maxDeg = deg;
        if (deg > 30) over30++;
        if (deg > 45) over45++;
        if (deg > 60) over60++;
      }
    }
    this.debugStats = {
      over30: ((over30 / total) * 100).toFixed(1),
      over45: ((over45 / total) * 100).toFixed(1),
      over60: ((over60 / total) * 100).toFixed(1),
      maxDeg: maxDeg.toFixed(1),
      minH: minH.toFixed(1),
      maxH: maxH.toFixed(1),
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
    body.style.cssText = "display:none;margin-top:6px;background:rgba(8,13,22,0.88);border:1px solid rgba(110,170,255,0.28);border-radius:8px;padding:10px 12px;width:236px;backdrop-filter:blur(8px);";
    const c = this.terrainCfg;
    const statsDiv = document.createElement("div");
    const renderStats = () => {
      const ds = this.debugStats || {};
      const lat = (Math.asin(Math.max(-1, Math.min(1, this.up.y))) * 180) / Math.PI;
      const lon = (Math.atan2(this.up.x, this.up.z) * 180) / Math.PI;
      statsDiv.innerHTML =
        `<div style="color:#7fb8ff;font-weight:700;margin-bottom:4px;">SPHERE R=${this.radius}m · ${c.archetype.toUpperCase()}</div>` +
        `<div>Lat ${lat.toFixed(1)}° · Lon ${lon.toFixed(1)}°</div>` +
        `<div>Relief: ${ds.minH}m .. ${ds.maxH}m</div>` +
        `<div>Slope &gt;30°: ${ds.over30}% · &gt;45°: ${ds.over45}% · Max ${ds.maxDeg}°</div>` +
        `<div style="margin-bottom:8px;opacity:0.75;">Walk all the way around the globe!</div>`;
    };
    renderStats();
    this._renderDebugStats = renderStats;
    body.appendChild(statsDiv);

    // Walk speed slider (1 - 100 m/s)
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
        this.lod.rebuildAll(this.pos);
        this._computeDebugMetrics();
        renderStats();
      });
      row.appendChild(inp);
      body.appendChild(row);
    };

    if (!this.isGas) {
      addSlider("Mountain Slope", "mountainSlopeFactor", 0.0, 0.65, 0.02);
      addSlider("Max Slope (°)", "maxSlopeDeg", 18, 75, 1);
      addSlider("Crater Density", "craterDensity", 0.0, 1.0, 0.05);
    }

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      body.style.display = body.style.display === "none" ? "block" : "none";
      if (body.style.display === "block") renderStats();
    });
    wrap.appendChild(btn);
    wrap.appendChild(body);
    document.body.appendChild(wrap);
    this._debugEl = wrap;
  }

  _buildDestructionPanel() {
    if (this._destEl) this._destEl.remove();
    const wrap = document.createElement("div");
    wrap.className = "hud-interactive";
    wrap.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:45;display:flex;flex-wrap:wrap;gap:5px;align-items:center;justify-content:flex-end;max-width:480px;background:rgba(12,10,14,0.84);border:1px solid rgba(255,120,40,0.42);border-radius:10px;padding:7px 9px;backdrop-filter:blur(8px);font:600 10px/1 'Inter',system-ui,sans-serif;color:#ffe4d1;pointer-events:auto;";

    const mkBtn = (label, bg, border) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.style.cssText = `background:${bg};border:1px solid ${border};color:#fff2e8;padding:6px 9px;border-radius:6px;cursor:pointer;font:700 10px/1 'Inter',sans-serif;letter-spacing:0.05em;transition:transform 0.08s;`;
      b.addEventListener("pointerdown", (e) => { e.stopPropagation(); b.style.transform = "scale(0.94)"; });
      b.addEventListener("pointerup", () => { b.style.transform = "scale(1)"; });
      return b;
    };

    const hint = document.createElement("span");
    hint.textContent = "TAB: SWITCH · R: USE";
    hint.style.cssText = "width:100%;text-align:right;font:600 9px/1 'Inter',sans-serif;letter-spacing:0.08em;color:#ffbb88;opacity:0.85;margin-bottom:2px;";
    wrap.appendChild(hint);

    const wBtns = {};
    const updateActive = () => {
      for (const [id, b] of Object.entries(wBtns)) {
        const on = this.destruction.activeWeapon === id;
        const rainActive = id === "meteor_rain" && this.destruction.meteorRain;
        const boreActive = id === "bore" && this.destruction.boreActive;
        b.style.background = rainActive
          ? "rgba(235,44,18,0.95)"
          : boreActive
            ? "rgba(0,180,220,0.92)"
            : on
              ? (id === "nuke" ? "rgba(255,190,0,0.90)" : id === "molten" ? "rgba(255,98,0,0.92)" : id === "quake" ? "rgba(155,92,46,0.92)" : id === "bore" ? "rgba(0,145,190,0.90)" : "rgba(255,92,24,0.90)")
              : "rgba(32,24,26,0.9)";
        b.style.borderColor = (on || rainActive || boreActive) ? "#fff3a6" : "rgba(255,120,60,0.34)";
        b.style.color = (on && id === "nuke" && !rainActive && !boreActive) ? "#1a1100" : "#fff2e8";
        if (id === "meteor_rain") b.textContent = rainActive ? "RAIN: ON" : "METEOR RAIN";
        if (id === "bore") b.textContent = boreActive ? "BORE: ON" : "TUNNEL BORE";
      }
    };
    this._updateWeaponUI = updateActive;

    for (const def of Object.values(WEAPON_DEFS)) {
      const b = mkBtn(def.label, "rgba(32,24,26,0.9)", "rgba(255,120,60,0.34)");
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this.destruction.setWeapon(def.id);
        this.destruction.useCurrentWeapon();
        updateActive();
      });
      wBtns[def.id] = b;
      wrap.appendChild(b);
    }

    const resetBtn = mkBtn("RESET (C)", "rgba(24,32,48,0.9)", "rgba(120,170,255,0.4)");
    resetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.destruction.clearCraters();
    });
    wrap.appendChild(resetBtn);

    updateActive();
    document.body.appendChild(wrap);
    this._destEl = wrap;
  }

  cycleWeapon() {
    if (!this.destruction) return;
    this.destruction.cycleWeapon();
    if (this._updateWeaponUI) this._updateWeaponUI();
  }

  useWeapon() {
    if (!this.destruction) return;
    this.destruction.useCurrentWeapon();
    if (this._updateWeaponUI) this._updateWeaponUI();
  }

  fireWeapon() {
    this.useWeapon();
  }

  toggleMeteorRain() {
    if (!this.destruction) return;
    this.destruction.toggleMeteorRain();
    if (this._updateWeaponUI) this._updateWeaponUI();
  }

  clearCraters() {
    if (this.destruction) this.destruction.clearCraters();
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
    this.pos.copy(this.up).multiplyScalar(this.radius + this.alt);
    this.camera.position.copy(this.pos);
    if (this.destruction && this.destruction.shakeAmp > 0.005) {
      const sh = this.destruction.getShakeOffset();
      this.camera.position.add(sh);
    }
    const cosP = Math.cos(this.pitch), sinP = Math.sin(this.pitch);
    const look = new THREE.Vector3()
      .addScaledVector(this.forward, cosP)
      .addScaledVector(this.up, sinP)
      .normalize();
    this.camera.up.copy(this.up);
    this.camera.lookAt(
      this.pos.x + look.x * 20,
      this.pos.y + look.y * 20,
      this.pos.z + look.z * 20
    );
  }

  update(dt, heldKeys, mouse, touchMove, lookSensitivity = 1.0) {
    if (mouse.vx || mouse.vy) {
      const scale = 2.6 * lookSensitivity;
      const yawDelta = -mouse.vx * scale;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch - mouse.vy * scale));
      mouse.vx = 0;
      mouse.vy = 0;
      // Rotate forward around local sphere up normal
      this.forward.applyAxisAngle(this.up, yawDelta).normalize();
    }

    // Re-orthogonalize tangent basis cleanly (zero pole gimbal lock!)
    this.right.crossVectors(this.forward, this.up).normalize();
    this.forward.crossVectors(this.up, this.right).normalize();

    const tm = touchMove || { fwd: 0, strafe: 0, lift: 0 };
    const fwdIn = (heldKeys["w"] ? 1 : 0) - (heldKeys["s"] ? 1 : 0) + (tm.fwd || 0);
    const strIn = (heldKeys["d"] ? 1 : 0) - (heldKeys["a"] ? 1 : 0) + (tm.strafe || 0);
    const mag = Math.hypot(fwdIn, strIn);
    if (mag > 0.02) {
      const nf = fwdIn / Math.max(1, mag);
      const ns = strIn / Math.max(1, mag);
      const move = new THREE.Vector3()
        .addScaledVector(this.forward, nf)
        .addScaledVector(this.right, ns)
        .normalize();
      const curSpeed = this.walkSpeed * (heldKeys["control"] ? 3.0 : 1.0);
      const angStep = (curSpeed * dt) / (this.radius + this.alt);
      // Parallel transport both `up` and `forward` along great circle!
      const axis = new THREE.Vector3().crossVectors(this.up, move).normalize();
      this.up.applyAxisAngle(axis, angStep).normalize();
      this.forward.applyAxisAngle(axis, angStep).normalize();
      this.right.crossVectors(this.forward, this.up).normalize();
      this.forward.crossVectors(this.up, this.right).normalize();
    }

    if ((heldKeys[" "] || tm.lift > 0.5 || this._jumpQueued) && this.grounded) {
      this.velRad = this.jumpSpeed;
      this.grounded = false;
    }
    this._jumpQueued = false;

    const boring = Boolean(this.destruction && this.destruction.boreActive);
    if (boring) {
      // Smooth free-direction tunnel boring with bedrock safety floor (never falls forever!)
      const vDir = (heldKeys[" "] || tm.lift > 0.5 ? 1 : 0) - (heldKeys["shift"] || heldKeys["c"] || tm.lift < -0.5 ? 1 : 0);
      const boreSpeed = Math.max(12, this.walkSpeed * (heldKeys["control"] ? 2.5 : 1.0));
      this.alt = Math.max(-this.radius + 12.0, this.alt + vDir * boreSpeed * dt);
      this.velRad = 0.0;
      this.grounded = true;
    } else {
      this.velRad -= this.gravity * dt;
      this.alt += this.velRad * dt;

      const gAlt = this._groundRadiusAtDir(this.up.x, this.up.y, this.up.z) - this.radius;
      const curPos = this.up.clone().multiplyScalar(this.radius + this.alt);
      const caveNode = this._findEnclosingCaveNode(curPos);
      const inPortal = this._isInCavePortal(this.up.x, this.up.y, this.up.z);

      if (caveNode || (inPortal && this.alt < gAlt + this.eyeHeight + 1.5)) {
        // Walking inside a carved underground cave (normal mode!)
        const caveFloorR = caveNode ? (Math.hypot(caveNode.x, caveNode.y, caveNode.z) - caveNode.r + 1.6) : (this.radius + gAlt - 4.5);
        const floorAlt = Math.max(-this.radius + 12.0, caveFloorR - this.radius) + this.eyeHeight;
        if (this.alt <= floorAlt) {
          this.alt = floorAlt;
          this.velRad = 0.0;
          this.grounded = true;
        } else {
          this.grounded = false;
        }
      } else {
        // Normal intact surface walking right OVER your tunnel!
        const inDryCrater = this.kind === "oceanic" && this._isInsideBlastCrater(this.up.x, this.up.y, this.up.z);
        const floorAlt = Math.max(-this.radius + 12.0, inDryCrater ? gAlt : Math.max(gAlt, this.oceanAlt - 0.15)) + this.eyeHeight;
        if (this.alt <= floorAlt) {
          this.alt = floorAlt;
          this.velRad = 0.0;
          this.grounded = true;
        } else {
          this.grounded = false;
        }
      }
    }

    if (this._gasCloudTex) {
      this._gasCloudTex.offset.x = (this._gasCloudTex.offset.x + dt * 0.015) % 1.0;
      this._gasCloudTex.offset.y = (this._gasCloudTex.offset.y + dt * 0.006) % 1.0;
    }

    if (this.destruction) this.destruction.update(dt);
    this._syncCamera();
    if (this._headlamp) {
      this._headlamp.position.copy(this.pos);
      const gR = this._groundRadiusAtDir(this.up.x, this.up.y, this.up.z);
      const underground = (this.radius + this.alt) < (gR - 1.5);
      this._headlamp.intensity = underground ? 2.6 : 0.0;
    }
    this.lod.update(this.pos);
  }

  resize(w, h) {
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    if (this._debugEl) { this._debugEl.remove(); this._debugEl = null; }
    if (this._destEl) { this._destEl.remove(); this._destEl = null; }
    if (this.destruction) { this.destruction.dispose(); this.destruction = null; }
    if (this.lod) { this.lod.dispose(); this.lod = null; }
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
