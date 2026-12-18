/**
 * surface_mode.js — Deterministic 3D planetary surface landing & ground walking
 * mode for STELLAR ATLAS.
 *
 * Features:
 * - Land on ANY planet (rocky, ice, volcanic, oceanic, AND gas giants with
 *   ultra-thick cloud-deck fog).
 * - Scattered seed-decided towering mountains (not noisy everywhere).
 * - Realistic Barringer-style impact craters (flat bowl floor, steep inner
 *   walls, raised outer rim; scarce massive craters + smaller scattered ones).
 * - Giant multi-band planetary ring arch soaring across the sky on ringed
 *   worlds (Saturn, Uranus, and procedural ringed planets).
 * - Walkable hillside cave entrances / rock caverns on solid worlds.
 * - Procedural trees EXCLUSIVE to Earth.
 * - Clean terrain (tiny weird boulders removed).
 */

import * as THREE from "three";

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

function valueNoise2D(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x, z, seed, octaves = 4) {
  let sum = 0.0, amp = 0.5, freq = 1.0, norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, z * freq, seed + i * 977) * amp;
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

// Deterministic profiles for ALL hardcoded Solar System bodies (including gas giants!)
export const SOL_SURFACE_PROFILES = {
  mercury: {
    name: "Mercury",
    seedInt: 1011,
    classification: "rocky",
    radiusKm: 2439.7,
    craterDensity: 0.95,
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
    craterDensity: 0.25,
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
    craterDensity: 0.06,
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
    craterDensity: 0.70,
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

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.15, 2400);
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
    this.segments = 160;
    this.pal = profile.palette || [[0.2, 0.2, 0.2], [0.45, 0.45, 0.45], [0.7, 0.7, 0.7], [0.9, 0.9, 0.9]];
    this.oceanY = this.kind === "oceanic" ? 0.0 : -9999.0;
    this.lavaF = profile.lavaFactor ?? 0.0;

    const rng = mulberry32(this.seed + 42);

    // Seed decides whether solid planet is worthy of scattered mountains
    this.hasMountains = !this.isGas && (this.isEarth || rng() < 0.65);
    this.mountains = [];
    if (this.hasMountains) {
      const mCount = 3 + Math.floor(rng() * 4); // 3 to 6 scattered towering peaks
      for (let i = 0; i < mCount; i++) {
        const ang = (i / mCount) * TAU + (rng() - 0.5) * 0.7;
        const dist = 68 + rng() * 112; // kept well clear of spawn
        this.mountains.push([
          Math.cos(ang) * dist,
          Math.sin(ang) * dist,
          36 + rng() * 34, // base radius
          34 + rng() * 52, // dramatic peak height
          rng() * TAU,     // ridge orientation
        ]);
      }
    }

    // Realistic Barringer-style craters: many small, a few medium, scarce MASSIVE craters
    this.craters = [];
    const craterD = this.isGas ? 0.0 : (profile.craterDensity ?? 0.35);
    if (craterD > 0.05) {
      // Small craters
      const smallCount = Math.round(5 + craterD * 14);
      for (let i = 0; i < smallCount; i++) {
        this.craters.push([
          (rng() - 0.5) * this.worldSize * 0.88,
          (rng() - 0.5) * this.worldSize * 0.88,
          5.5 + rng() * 11.0,
          2.2 + rng() * 3.8,
        ]);
      }
      // Medium craters
      const medCount = Math.round(1 + craterD * 4);
      for (let i = 0; i < medCount; i++) {
        this.craters.push([
          (rng() - 0.5) * this.worldSize * 0.82,
          (rng() - 0.5) * this.worldSize * 0.82,
          17.0 + rng() * 14.0,
          6.5 + rng() * 6.0,
        ]);
      }
      // Scarce massive crater (0 or 1 per terrain zone, inspired by Barringer Crater)
      if (rng() < 0.48 * Math.min(1.2, craterD + 0.35)) {
        const ang = rng() * TAU;
        const dist = 55 + rng() * 80;
        const massiveR = 42.0 + rng() * 24.0;
        this.craters.push([
          Math.cos(ang) * dist,
          Math.sin(ang) * dist,
          massiveR,
          18.0 + rng() * 10.0,
        ]);
      }
    }

    this._buildSkyAndLighting();
    this._buildTerrain();
    if (!this.isGas) this._buildCaves();
    if (this.isEarth) this._buildEarthTrees();
    if (profile.rings) this._buildSkyRings(profile.rings);

    const h0 = this.sampleHeight(0, 0);
    this.pos.set(0, Math.max(h0, this.oceanY + 1.0) + this.eyeHeight + 0.4, 0);
    this._syncCamera();
  }

  sampleHeight(x, z) {
    if (this.isGas) {
      // Soft billowing dense cloud deck under the player
      const c1 = fbm2D(x * 0.018, z * 0.018, this.seed, 3);
      const c2 = fbm2D(x * 0.055, z * 0.055, this.seed + 71, 2);
      return (c1 - 0.5) * 9.0 + (c2 - 0.5) * 2.5;
    }

    // Gentle mostly-flat rolling plains so mountains and craters truly stand out
    const plains = (fbm2D(x * 0.008, z * 0.008, this.seed, 4) - 0.48) * 7.5;
    const fine = (fbm2D(x * 0.045, z * 0.045, this.seed + 221, 2) - 0.5) * 0.9;
    let h = plains + fine;

    if (this.kind === "oceanic") h -= 0.4;

    // Add scattered towering mountains (seed-decided)
    for (let i = 0; i < this.mountains.length; i++) {
      const [mx, mz, mr, mh, orient] = this.mountains[i];
      const dx = x - mx, dz = z - mz;
      const dist = Math.hypot(dx, dz);
      if (dist < mr * 1.45) {
        const t = dist / mr;
        const falloff = Math.pow(Math.max(0, 1.0 - t / 1.45), 2.15);
        const rx = dx * Math.cos(orient) - dz * Math.sin(orient);
        const rz = dx * Math.sin(orient) + dz * Math.cos(orient);
        const ridge = 1.0 - Math.abs(fbm2D(rx * 0.035, rz * 0.035, this.seed + 411 + i * 37, 3) * 2.0 - 1.0);
        h += falloff * mh * (0.68 + 0.48 * ridge);
      }
    }

    // Realistic Barringer-style craters: flat bottom bowl, steep terraced wall, raised outer rim
    for (let i = 0; i < this.craters.length; i++) {
      const [cx, cz, cr, depth] = this.craters[i];
      const dx = x - cx, dz = z - cz;
      const outer = cr * 1.48;
      if (dx * dx + dz * dz < outer * outer) {
        const d = Math.hypot(dx, dz);
        const t = d / cr;
        if (t < 0.62) {
          // Broad flat-ish crater floor with very slight bowl curve
          const f = t / 0.62;
          h -= depth * (1.0 - 0.14 * f * f);
        } else if (t < 1.0) {
          // Steep dramatic inner crater wall climbing to the sharp rim
          const wt = (t - 0.62) / 0.38;
          const steep = wt * wt * (3 - 2 * wt);
          h += -depth * 0.86 * (1.0 - steep) + depth * 0.24 * steep;
        } else {
          // Raised ejecta rim tapering smoothly out onto the surrounding plain
          const rt = (t - 1.0) / 0.48;
          h += depth * 0.24 * Math.pow(Math.max(0, 1.0 - rt), 1.9);
        }
      }
    }

    return h;
  }

  _buildSkyAndLighting() {
    if (this.hasAtmosphere) {
      const ac = (this.profile.atmosphere && this.profile.atmosphere.color) || this.pal[2];
      const horizon = new THREE.Color(ac[0] * 0.90 + 0.10, ac[1] * 0.90 + 0.10, ac[2] * 0.90 + 0.10);
      const zenith = new THREE.Color(ac[0] * (this.isGas ? 0.42 : 0.28), ac[1] * (this.isGas ? 0.42 : 0.32), ac[2] * (this.isGas ? 0.48 : 0.44));

      this.scene.background = horizon.clone();
      // Gas giants get ultra-thick atmospheric fog!
      const fogDensity = this.isGas ? 0.022 : 0.0034;
      this.scene.fog = new THREE.FogExp2(horizon.getHex(), fogDensity);

      const skyGeo = new THREE.SphereGeometry(1050, 32, 20);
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
        const r = 900;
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
      new THREE.MeshBasicMaterial({ color: this.kind === "volcanic" ? 0xffd2a6 : 0xfff5dc, fog: !this.isGas ? false : true })
    );
    sunMesh.position.copy(sunDir).multiplyScalar(820);
    this.scene.add(sunMesh);

    const sunLight = new THREE.DirectionalLight(0xfff4e0, this.hasAtmosphere ? 1.45 : 1.9);
    sunLight.position.copy(sunDir).multiplyScalar(220);
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight(this.hasAtmosphere ? 0x6b7c99 : 0x242c3a, this.hasAtmosphere ? 0.50 : 0.35));
  }

  _buildSkyRings(rings) {
    // Massive soaring planetary ring arch visible across the sky from the surface!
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

    const rGeo = new THREE.RingGeometry(420, 820, 128, 1);
    const pos = rGeo.attributes.position;
    const uv = rGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const dist = Math.hypot(pos.getX(i), pos.getY(i));
      uv.setXY(i, (dist - 420) / (820 - 420), 0.5);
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
    skyRing.position.set(0, -140, 0);
    skyRing.rotation.x = Math.PI * 0.5 - ((rings.tiltDeg || 24) * Math.PI) / 180.0;
    skyRing.rotation.z = 0.25;
    this.scene.add(skyRing);
  }

  _buildTerrain() {
    const geo = new THREE.PlaneGeometry(this.worldSize, this.worldSize, this.segments, this.segments);
    geo.rotateX(-Math.PI * 0.5);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, this.sampleHeight(pos.getX(i), pos.getZ(i)));
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const slope = 1.0 - Math.max(0.0, nrm.getY(i));
      const t = Math.min(1, Math.max(0, (y + 10.0) / 56.0));
      let rgb;
      if (this.isGas) {
        rgb = lerpRgb(this.pal[1], this.pal[3], Math.min(1, Math.max(0, (y + 6.0) / 12.0)));
      } else if (this.kind === "volcanic") {
        rgb = t < 0.45 ? lerpRgb(this.pal[0], this.pal[1], t / 0.45) : lerpRgb(this.pal[1], this.pal[2], (t - 0.45) / 0.55);
        const crack = Math.abs(fbm2D(x * 0.045, z * 0.045, this.seed + 411, 3) * 2.0 - 1.0);
        if (crack < 0.065 + this.lavaF * 0.045 && y < 3.0) rgb = lerpRgb(rgb, this.pal[3], 0.85);
      } else if (this.kind === "oceanic") {
        if (y < 0.25) rgb = this.pal[0];
        else if (slope > 0.28) rgb = lerpRgb(this.pal[2], this.pal[0], 0.28);
        else if (t < 0.62) rgb = lerpRgb(this.pal[1], this.pal[2], t / 0.62);
        else rgb = lerpRgb(this.pal[2], this.pal[3], (t - 0.62) / 0.38);
      } else {
        rgb = t < 0.40 ? lerpRgb(this.pal[1], this.pal[2], t / 0.40) : lerpRgb(this.pal[2], this.pal[3], (t - 0.40) / 0.60);
        // Darken steep crater walls & mountain cliffs for dramatic Barringer-style definition
        if (slope > 0.16) rgb = lerpRgb(rgb, this.pal[0], Math.min(0.68, (slope - 0.16) * 2.2));
      }
      colors[i * 3] = rgb[0];
      colors[i * 3 + 1] = rgb[1];
      colors[i * 3 + 2] = rgb[2];
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: this.isGas ? 1.0 : (this.kind === "ice" ? 0.42 : 0.90),
      metalness: this.kind === "ice" ? 0.14 : 0.03,
    });
    this.scene.add(new THREE.Mesh(geo, mat));

    if (this.kind === "oceanic") {
      const wGeo = new THREE.PlaneGeometry(this.worldSize * 1.1, this.worldSize * 1.1);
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
      const lGeo = new THREE.PlaneGeometry(this.worldSize * 1.1, this.worldSize * 1.1);
      lGeo.rotateX(-Math.PI * 0.5);
      const lava = new THREE.Mesh(lGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(...this.pal[3]) }));
      lava.position.y = -6.5;
      this.scene.add(lava);
    }
  }

  _buildCaves() {
    // Walkable cavern arches & recessed tunnels nestled near mountains or hills
    const rng = mulberry32(this.seed + 808);
    const rockCol = new THREE.Color(this.pal[0][0], this.pal[0][1], this.pal[0][2]);
    const shellMat = new THREE.MeshStandardMaterial({ color: rockCol, roughness: 0.95, metalness: 0.02, side: THREE.DoubleSide });
    const darkMat = new THREE.MeshBasicMaterial({ color: 0x050608, side: THREE.DoubleSide });

    const anchors = this.mountains.length > 0 ? this.mountains.slice(0, 3) : null;
    const count = anchors ? anchors.length : 2;

    for (let i = 0; i < count; i++) {
      let cx, cz, yaw;
      if (anchors) {
        const [mx, mz, mr] = anchors[i];
        const ang = Math.atan2(-mz, -mx); // face toward spawn so players can spot them!
        cx = mx + Math.cos(ang) * (mr * 0.72);
        cz = mz + Math.sin(ang) * (mr * 0.72);
        yaw = Math.atan2(mx - cx, mz - cz);
      } else {
        const ang = rng() * TAU;
        const dist = 48 + rng() * 55;
        cx = Math.cos(ang) * dist;
        cz = Math.sin(ang) * dist;
        yaw = Math.atan2(-cx, -cz);
      }
      const cy = this.sampleHeight(cx, cz);
      if (this.kind === "oceanic" && cy < 1.0) continue;

      const group = new THREE.Group();
      group.position.set(cx, cy - 0.5, cz);
      group.rotation.y = yaw;

      // Exterior arched rock hood / cave entrance
      const archGeo = new THREE.CylinderGeometry(5.5, 6.8, 16, 14, 1, true, 0, Math.PI);
      archGeo.rotateZ(Math.PI * 0.5);
      archGeo.rotateY(Math.PI * 0.5);
      const arch = new THREE.Mesh(archGeo, shellMat);
      arch.position.set(0, 0.2, -6.0);
      group.add(arch);

      // Recessed dark cavern back wall deep inside so you can walk inside!
      const backGeo = new THREE.CircleGeometry(5.6, 14, 0, Math.PI);
      const back = new THREE.Mesh(backGeo, darkMat);
      back.position.set(0, 0.2, -13.8);
      group.add(back);

      // Ground rock lip framing the cave opening
      const moundGeo = new THREE.SphereGeometry(7.2, 12, 8);
      moundGeo.scale(1.35, 0.88, 1.0);
      const mound = new THREE.Mesh(moundGeo, shellMat);
      mound.position.set(0, 0.8, -11.5);
      group.add(mound);

      this.scene.add(group);
    }
  }

  _buildEarthTrees() {
    // Trees EXCLUSIVE to Earth (never generated on any other planet)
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
      const y = this.sampleHeight(x, z);
      if (y < 0.7 || y > 26.0) continue; // keep out of water & off snowy peaks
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

    this._syncCamera();
  }

  resize(w, h) {
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
