/**
 * surface_mode.js — Deterministic 3D planetary surface landing & ground walking
 * mode for STELLAR ATLAS.
 *
 * Features:
 * - Land on ANY planet (rocky, ice, volcanic, oceanic, AND gas giants with
 *   ultra-thick cloud-deck fog).
 * - 40% seed-driven chance for non-gas worlds to be "very hilly" (dramatic
 *   rolling/ridged hills); otherwise gentle plains with scattered peaks.
 * - Scattered seed-decided towering mountains (not noisy everywhere).
 * - High seed-driven Barringer-style impact craters (especially dense on the
 *   Moon & Mercury) with flat bowl floors, steep darkened inner walls, and
 *   raised outer ejecta rims.
 * - Giant multi-band planetary ring arch soaring across the sky on ringed
 *   worlds (Saturn, Uranus, and procedural ringed planets).
 * - Grounded, organic rock cavern grottoes embedded deeply into the terrain
 *   (no floating pipes or ocean-blue rock).
 * - Procedural trees EXCLUSIVE to Earth (kept clear of cave mouths).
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

function makeOrganicRockGeo(radius, detail, seed, sx = 1, sy = 1, sz = 1) {
  const geo = new THREE.DodecahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = fbm2D(x * 0.25 + y * 0.19, z * 0.25 - y * 0.17, seed, 3);
    const s = 0.78 + n * 0.44;
    pos.setXYZ(i, x * s * sx, y * s * sy, z * s * sz);
  }
  geo.computeVertexNormals();
  return geo;
}

// Deterministic profiles for ALL hardcoded Solar System bodies (including gas giants!)
export const SOL_SURFACE_PROFILES = {
  mercury: {
    name: "Mercury",
    seedInt: 1011,
    classification: "rocky",
    radiusKm: 2439.7,
    craterDensity: 1.0,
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
    this.isMoon = Boolean(planetName === "Moon" && this.seed === 5055);
    this.isMercury = Boolean(planetName === "Mercury" && this.seed === 1011);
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
    this.caveZones = [];

    const rng = mulberry32(this.seed + 42);
    const hillRng = mulberry32(this.seed + 7777);

    // 40% chance for any non-gas planet to have dramatic very hilly terrain
    this.isVeryHilly = !this.isGas && hillRng() < 0.40;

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

    // Seed-driven crater density (generally high on solid/airless worlds, extreme on Moon & Mercury)
    this.craters = [];
    if (!this.isGas) {
      let craterD = profile.craterDensity ?? 0.55;
      if (this.isMoon) {
        craterD = 1.45;
      } else if (this.isMercury) {
        craterD = 1.30;
      } else if (!this.isEarth) {
        // Seed decides how heavily cratered this world is — biased generally high
        const seedBoost = rng();
        craterD = Math.min(1.35, Math.max(craterD, 0.35 + seedBoost * 0.90));
      }

      if (craterD > 0.04) {
        const smallCount = this.isEarth
          ? Math.round(3 + craterD * 10)
          : Math.round(14 + craterD * 32); // up to ~60 small craters on Moon
        for (let i = 0; i < smallCount; i++) {
          this.craters.push([
            (rng() - 0.5) * this.worldSize * 0.90,
            (rng() - 0.5) * this.worldSize * 0.90,
            4.5 + rng() * 11.5,
            2.0 + rng() * 4.2,
          ]);
        }

        const medCount = this.isEarth
          ? Math.round(craterD * 3)
          : Math.round(4 + craterD * 9); // up to ~17 medium craters on Moon
        for (let i = 0; i < medCount; i++) {
          this.craters.push([
            (rng() - 0.5) * this.worldSize * 0.85,
            (rng() - 0.5) * this.worldSize * 0.85,
            15.0 + rng() * 15.0,
            6.5 + rng() * 6.5,
          ]);
        }

        // Scarce massive craters (Barringer-scale; Moon & Mercury can have 2-3)
        let massiveMax = 0;
        if (this.isMoon || this.isMercury) {
          massiveMax = 2 + (rng() < 0.65 ? 1 : 0);
        } else if (!this.isEarth) {
          massiveMax = rng() < 0.62 * Math.min(1.3, craterD + 0.3) ? (rng() < 0.30 ? 2 : 1) : 0;
        }
        for (let i = 0; i < massiveMax; i++) {
          const ang = (i / Math.max(1, massiveMax)) * TAU + rng() * 1.4;
          const dist = 52 + rng() * 88;
          const massiveR = 38.0 + rng() * 26.0;
          this.craters.push([
            Math.cos(ang) * dist,
            Math.sin(ang) * dist,
            massiveR,
            16.5 + rng() * 11.0,
          ]);
        }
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

    let h = 0.0;
    if (this.isVeryHilly) {
      // Dramatic rolling/ridged hilly terrain (40% of non-gas planets)
      const big = fbm2D(x * 0.011, z * 0.011, this.seed, 4);
      const med = fbm2D(x * 0.028, z * 0.028, this.seed + 131, 3);
      const ridged = 1.0 - Math.abs(fbm2D(x * 0.022, z * 0.022, this.seed + 257, 3) * 2.0 - 1.0);
      h = (big - 0.45) * 28.0 + (med - 0.5) * 9.0 + ridged * 12.0;
    } else {
      // Gentle mostly-flat rolling plains so mountains and craters truly stand out
      const plains = (fbm2D(x * 0.008, z * 0.008, this.seed, 4) - 0.48) * 7.5;
      const fine = (fbm2D(x * 0.045, z * 0.045, this.seed + 221, 2) - 0.5) * 0.9;
      h = plains + fine;
    }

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
          const f = t / 0.62;
          h -= depth * (1.0 - 0.14 * f * f);
        } else if (t < 1.0) {
          const wt = (t - 0.62) / 0.38;
          const steep = wt * wt * (3 - 2 * wt);
          h += -depth * 0.86 * (1.0 - steep) + depth * 0.24 * steep;
        } else {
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
      new THREE.MeshBasicMaterial({ color: this.kind === "volcanic" ? 0xffd2a6 : 0xfff5dc, fog: this.isGas })
    );
    sunMesh.position.copy(sunDir).multiplyScalar(820);
    this.scene.add(sunMesh);

    const sunLight = new THREE.DirectionalLight(0xfff4e0, this.hasAtmosphere ? 1.45 : 1.9);
    sunLight.position.copy(sunDir).multiplyScalar(220);
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight(this.hasAtmosphere ? 0x6b7c99 : 0x242c3a, this.hasAtmosphere ? 0.50 : 0.35));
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
        else if (slope > 0.28) rgb = lerpRgb([0.36, 0.34, 0.30], this.pal[2], 0.32);
        else if (t < 0.62) rgb = lerpRgb(this.pal[1], this.pal[2], t / 0.62);
        else rgb = lerpRgb(this.pal[2], this.pal[3], (t - 0.62) / 0.38);
      } else {
        rgb = t < 0.40 ? lerpRgb(this.pal[1], this.pal[2], t / 0.40) : lerpRgb(this.pal[2], this.pal[3], (t - 0.40) / 0.60);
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
    // Grounded, organic rock cavern grottoes deeply buried in the terrain
    // so they never float in mid-air or turn blue on oceanic planets.
    const rng = mulberry32(this.seed + 808);
    let rockRgb;
    if (this.kind === "oceanic") {
      rockRgb = [0.34, 0.31, 0.27]; // warm granite/stone instead of ocean blue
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
      flatShading: true,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(...rockDarkRgb),
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x050608 });

    const count = 2 + (rng() < 0.5 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      // Pick a reasonably flat-ish spot around the player so the grotto sits naturally on the ground
      let cx = 0, cz = 0, cy = 0, bestSlope = Infinity;
      for (let attempt = 0; attempt < 18; attempt++) {
        const ang = (i / count) * TAU + rng() * 1.1;
        const dist = 36 + rng() * 78;
        const tx = Math.cos(ang) * dist;
        const tz = Math.sin(ang) * dist;
        const ty = this.sampleHeight(tx, tz);
        if (this.kind === "oceanic" && ty < 1.2) continue;
        const sx = Math.abs(this.sampleHeight(tx + 7, tz) - this.sampleHeight(tx - 7, tz));
        const sz = Math.abs(this.sampleHeight(tx, tz + 7) - this.sampleHeight(tx, tz - 7));
        const slope = sx + sz;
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

      // Helper to convert local (lx, lz) into world ground height delta relative to cy
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      const localGround = (lx, lz) => {
        const wx = cx + lx * cosY + lz * sinY;
        const wz = cz - lx * sinY + lz * cosY;
        return this.sampleHeight(wx, wz) - cy;
      };

      // Massive organic rocky back hill forming the solid cavern mass (buried deep)
      const backH = localGround(0, -10.5);
      const backRock = new THREE.Mesh(
        makeOrganicRockGeo(10.5, 1, this.seed + i * 71 + 1, 1.35, 0.92, 1.05),
        rockMat
      );
      backRock.position.set(0, backH + 2.2, -10.8);
      g.add(backRock);

      // Left & right thick flanking stone pillars deeply sunk into the slope
      const leftH = localGround(-6.2, -2.5);
      const leftPillar = new THREE.Mesh(
        makeOrganicRockGeo(5.8, 1, this.seed + i * 71 + 2, 0.92, 1.12, 1.35),
        rockMat
      );
      leftPillar.position.set(-6.2, leftH + 1.8, -2.8);
      g.add(leftPillar);

      const rightH = localGround(6.2, -2.5);
      const rightPillar = new THREE.Mesh(
        makeOrganicRockGeo(5.8, 1, this.seed + i * 71 + 3, 0.92, 1.12, 1.35),
        rockMat
      );
      rightPillar.position.set(6.2, rightH + 1.8, -2.8);
      g.add(rightPillar);

      // Heavy overhanging stone lintel bridging both pillars into a natural arch
      const archY = Math.max(leftH, rightH) + 6.4;
      const roof = new THREE.Mesh(
        makeOrganicRockGeo(6.8, 1, this.seed + i * 71 + 4, 1.55, 0.56, 1.25),
        rockMat
      );
      roof.position.set(0, archY, -4.6);
      g.add(roof);

      // Secondary rocky shoulder mounds wrapping around the sides for seamless blending
      const sideL = new THREE.Mesh(
        makeOrganicRockGeo(6.0, 1, this.seed + i * 71 + 5, 1.1, 0.65, 1.2),
        innerMat
      );
      sideL.position.set(-9.5, localGround(-9.5, -6.5) + 0.4, -6.5);
      g.add(sideL);

      const sideR = new THREE.Mesh(
        makeOrganicRockGeo(6.0, 1, this.seed + i * 71 + 6, 1.1, 0.65, 1.2),
        innerMat
      );
      sideR.position.set(9.5, localGround(9.5, -6.5) + 0.4, -6.5);
      g.add(sideR);

      // Deep dark recessed cave interior backdrop (you can walk right up under the arch)
      const backDark = new THREE.Mesh(new THREE.CircleGeometry(5.6, 14), shadowMat);
      backDark.position.set(0, Math.min(leftH, rightH) + 2.4, -7.8);
      g.add(backDark);

      // Darkened stone entry floor apron embedded flush with terrain
      const floorGeo = new THREE.PlaneGeometry(11.0, 11.0);
      floorGeo.rotateX(-Math.PI * 0.5);
      const floor = new THREE.Mesh(floorGeo, innerMat);
      floor.position.set(0, localGround(0, -3.5) + 0.08, -3.5);
      g.add(floor);

      this.scene.add(g);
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

      // Keep trees clear of cave grottoes
      let inCave = false;
      for (const [cx, cz, cr] of this.caveZones) {
        if (Math.hypot(x - cx, z - cz) < cr + 2.5) {
          inCave = true;
          break;
        }
      }
      if (inCave) continue;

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
