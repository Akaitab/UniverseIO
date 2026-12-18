/**
 * generator.js — 1-to-1 ES6 port of generator.py
 *
 * Seeded procedural universe: hashing, galaxies, star systems and planets.
 * Distances are in kilometres; one light-year is KM_PER_LY kilometres.
 * Galaxy sectors are 300,000 ly cubes and star-system sectors are 900 ly cubes.
 */

// ---------------------------------------------------------------------------
// Units and scale
// ---------------------------------------------------------------------------
export const KM_PER_LY = 9.4607304725808e12;
export const KM_PER_AU = 149_597_870.7;
export const R_SUN_KM = 696_340.0;

// Bodies are drawn DISPLAY_RADIUS_SCALE times larger than reality while their
// distances stay real.
export const DISPLAY_RADIUS_SCALE = 8.0;

export const GALAXY_SECTOR_SIZE_LY = 300_000.0;
export const GALAXY_SECTOR_SIZE_KM = GALAXY_SECTOR_SIZE_LY * KM_PER_LY;
export const GALAXY_PROBABILITY = 0.88;
export const GALAXY_NEIGHBOR_RADIUS = 1;

export const SYSTEM_SECTOR_SIZE_LY = 900.0;
export const SYSTEM_SECTOR_SIZE_KM = SYSTEM_SECTOR_SIZE_LY * KM_PER_LY;
export const SYSTEM_STREAM_CELLS = 2;
export const SYSTEM_SPAWN_FACTOR = 1.5;

export const MILKY_WAY_RADIUS_LY = 55_000.0;
export const MILKY_WAY_CENTER_KM = [0.0, 0.0, 0.0];
export const SOL_GALACTIC_LY = [26000.0, 40.0, 3500.0];
export const SOL_ABS_KM = [
  MILKY_WAY_CENTER_KM[0] + SOL_GALACTIC_LY[0] * KM_PER_LY,
  MILKY_WAY_CENTER_KM[1] + SOL_GALACTIC_LY[1] * KM_PER_LY,
  MILKY_WAY_CENTER_KM[2] + SOL_GALACTIC_LY[2] * KM_PER_LY,
];
export const SOL_CELL = [
  Math.floor(SOL_GALACTIC_LY[0] / SYSTEM_SECTOR_SIZE_LY),
  Math.floor(SOL_GALACTIC_LY[1] / SYSTEM_SECTOR_SIZE_LY),
  Math.floor(SOL_GALACTIC_LY[2] / SYSTEM_SECTOR_SIZE_LY),
];

export const DEFAULT_SEED = "ORION-7";
const MASK64 = (1n << 64n) - 1n;
const TAU = Math.PI * 2.0;

function key3(a, b, c) {
  return `${a},${b},${c}`;
}

function matVec3(basis, v) {
  // basis is row-major 3x3: [[b00,b01,b02],[b10,b11,b12],[b20,b21,b22]] (columns = local x,y,z)
  return [
    basis[0][0] * v[0] + basis[0][1] * v[1] + basis[0][2] * v[2],
    basis[1][0] * v[0] + basis[1][1] * v[1] + basis[1][2] * v[2],
    basis[2][0] * v[0] + basis[2][1] * v[1] + basis[2][2] * v[2],
  ];
}

function matTVec3(basis, v) {
  return [
    basis[0][0] * v[0] + basis[1][0] * v[1] + basis[2][0] * v[2],
    basis[0][1] * v[0] + basis[1][1] * v[1] + basis[2][1] * v[2],
    basis[0][2] * v[0] + basis[1][2] * v[1] + basis[2][2] * v[2],
  ];
}

function vecLen(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

function vecDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// ---------------------------------------------------------------------------
// Deterministic seed handling (BigInt 64-bit SplitMix64)
// ---------------------------------------------------------------------------
export function normalizeSeedLabel(text) {
  const raw = String(text ?? "").trim();
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 32 && code !== 127) cleaned += raw[i];
  }
  return cleaned.length > 0 ? cleaned.slice(0, 32) : DEFAULT_SEED;
}

export function mix64(value) {
  let z = (BigInt(value) + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function fnv64String(str) {
  let h = 0xcbf29ce484222325n;
  const enc = new TextEncoder().encode(str);
  for (let i = 0; i < enc.length; i++) {
    h ^= BigInt(enc[i]);
    h = (h * 0x100000001b3n) & MASK64;
  }
  return mix64(h);
}

export function seedToInt(text) {
  return fnv64String(normalizeSeedLabel(text));
}

function partToInt(part) {
  if (typeof part === "string") {
    return fnv64String(part);
  }
  if (typeof part === "bigint") {
    return part & MASK64;
  }
  if (typeof part === "number" && !Number.isInteger(part)) {
    return BigInt(Math.round(part * 1_000_003)) & MASK64;
  }
  return BigInt(Math.trunc(Number(part))) & MASK64;
}

export function deriveSeed(base, ...parts) {
  let salt = 0n;
  if (parts.length > 0 && typeof parts[parts.length - 1] === "object" && parts[parts.length - 1] !== null && "salt" in parts[parts.length - 1]) {
    salt = BigInt(parts.pop().salt) & MASK64;
  }
  let value = BigInt(base) & MASK64;
  for (let i = 0; i < parts.length; i++) {
    const idxMix = (BigInt(i + 1) * 0x9e3779b97f4a7c15n) & MASK64;
    const mixed = mix64(partToInt(parts[i]) ^ idxMix);
    value = mix64(value ^ mixed);
  }
  return mix64(value ^ mix64(salt));
}

/** Deterministic 64-bit SplitMix64 PRNG with numpy-like helpers. */
export class SeededRng {
  constructor(seed64) {
    this.state = BigInt(seed64) & MASK64;
    this._hasSpare = false;
    this._spare = 0.0;
  }

  nextUint64() {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  }

  random() {
    return Number(this.nextUint64() >> 11n) * (1.0 / 9007199254740992.0);
  }

  uniform(lo, hi) {
    return lo + (hi - lo) * this.random();
  }

  integers(lo, hi) {
    if (hi === undefined) {
      hi = lo;
      lo = 0;
    }
    const span = hi - lo;
    return lo + Math.floor(this.random() * span);
  }

  normal(mean = 0.0, std = 1.0) {
    if (this._hasSpare) {
      this._hasSpare = false;
      return mean + std * this._spare;
    }
    let u = 0.0, v = 0.0, s = 0.0;
    do {
      u = this.random() * 2.0 - 1.0;
      v = this.random() * 2.0 - 1.0;
      s = u * u + v * v;
    } while (s >= 1.0 || s === 0.0);
    const mul = Math.sqrt((-2.0 * Math.log(s)) / s);
    this._spare = v * mul;
    this._hasSpare = true;
    return mean + std * (u * mul);
  }

  choiceIndex(probs) {
    const u = this.random();
    let acc = 0.0;
    for (let i = 0; i < probs.length; i++) {
      acc += probs[i];
      if (u < acc) return i;
    }
    return probs.length - 1;
  }
}

export function makeRng(seed, ...tags) {
  return new SeededRng(deriveSeed(seed, ...tags));
}

export function randomBasis(rng, maxTiltDeg = 62.0) {
  const maxTilt = (maxTiltDeg * Math.PI) / 180.0;
  const cosTilt = rng.uniform(Math.cos(maxTilt), 1.0);
  const tilt = Math.acos(cosTilt);
  const azimuth = rng.uniform(0.0, TAU);
  const normal = [
    Math.sin(tilt) * Math.cos(azimuth),
    Math.cos(tilt),
    Math.sin(tilt) * Math.sin(azimuth),
  ];
  const spin = rng.uniform(0.0, TAU);
  let ux = Math.cos(spin), uy = 0.0, uz = Math.sin(spin);
  const dot = ux * normal[0] + uy * normal[1] + uz * normal[2];
  ux -= normal[0] * dot;
  uy -= normal[1] * dot;
  uz -= normal[2] * dot;
  const uLen = Math.hypot(ux, uy, uz) || 1.0;
  ux /= uLen; uy /= uLen; uz /= uLen;
  // v = cross(normal, u)
  const vx = normal[1] * uz - normal[2] * uy;
  const vy = normal[2] * ux - normal[0] * uz;
  const vz = normal[0] * uy - normal[1] * ux;
  // columns = (u, normal, v)
  return [
    [ux, normal[0], vx],
    [uy, normal[1], vy],
    [uz, normal[2], vz],
  ];
}

// ---------------------------------------------------------------------------
// 3D spatial sector hashing
// ---------------------------------------------------------------------------
export function sectorCoords(positionKm, sectorSizeKm) {
  return [
    Math.floor(positionKm[0] / sectorSizeKm),
    Math.floor(positionKm[1] / sectorSizeKm),
    Math.floor(positionKm[2] / sectorSizeKm),
  ];
}

export function sectorCenterKm(sector, sectorSizeKm) {
  return [sector[0] * sectorSizeKm, sector[1] * sectorSizeKm, sector[2] * sectorSizeKm];
}

export function* neighborSectors(sector, radius = 1) {
  const [x, y, z] = sector;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        yield [x + dx, y + dy, z + dz];
      }
    }
  }
}

export class SpatialSectorHash {
  constructor(seed, sectorSizeKm) {
    this.seed = BigInt(seed) & MASK64;
    this.sectorSizeKm = Number(sectorSizeKm);
  }

  coords(positionKm) {
    return sectorCoords(positionKm, this.sectorSizeKm);
  }

  hashInt(sector, salt = 0) {
    return deriveSeed(this.seed, sector[0], sector[1], sector[2], { salt });
  }

  unit(sector, salt = 0) {
    return Number(this.hashInt(sector, salt) >> 11n) * (1.0 / 9007199254740992.0);
  }

  neighbors(sector, radius = 1) {
    return neighborSectors(sector, radius);
  }
}

// ---------------------------------------------------------------------------
// Galaxy records & palettes
// ---------------------------------------------------------------------------
const ADJECTIVES = [
  "Aether", "Amber", "Astral", "Aurora", "Boreal", "Caldera", "Cinder", "Cobalt",
  "Crimson", "Dawn", "Drift", "Ebon", "Ember", "Frost", "Gilded", "Gossamer",
  "Halcyon", "Hollow", "Iron", "Jade", "Kepler", "Lumen", "Mist", "Nacre",
  "Nova", "Onyx", "Opal", "Pale", "Quiet", "Rift", "Saffron", "Silver",
  "Solar", "Thorn", "Umbra", "Vesper", "Violet", "Wild", "Xenon", "Zephyr",
];
const NOUNS = [
  "Reach", "Spiral", "Drift", "Crown", "Veil", "Expanse", "Haven", "Mire",
  "Nebula", "Arc", "Chorus", "Gate", "Hollow", "Iris", "Knot", "Lantern",
  "Mosaic", "Tide", "Bloom", "Cascade", "Dagger", "Echo", "Filament", "Garden",
  "Helix", "Isle", "Jewel", "Kite", "Loom", "Mirage", "Orchard", "Prism",
  "Quarry", "Ribbon", "Sanctum", "Throne", "Vault", "Whisper", "Yarn", "Zenith",
];
const CATALOG_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const CORE_PALETTES = [
  [[1.00, 0.93, 0.76], [1.00, 0.56, 0.22], [0.62, 0.16, 0.06]],
  [[0.94, 0.99, 1.00], [0.36, 0.73, 1.00], [0.16, 0.22, 0.74]],
  [[1.00, 0.93, 0.98], [1.00, 0.36, 0.72], [0.46, 0.12, 0.54]],
  [[0.92, 1.00, 0.94], [0.34, 0.95, 0.72], [0.07, 0.40, 0.38]],
  [[1.00, 0.97, 0.84], [1.00, 0.78, 0.32], [0.60, 0.30, 0.08]],
  [[0.93, 0.96, 1.00], [0.64, 0.74, 1.00], [0.24, 0.28, 0.74]],
];
const ARM_COLOURS = [
  [0.55, 0.72, 1.00],
  [0.72, 0.60, 1.00],
  [0.46, 0.86, 1.00],
  [1.00, 0.58, 0.78],
  [0.46, 0.92, 0.82],
  [1.00, 0.86, 0.64],
];

export class GalaxyField {
  constructor(seed) {
    this.seed = typeof seed === "string" ? seedToInt(seed) : BigInt(seed) & MASK64;
    this.hash = new SpatialSectorHash(this.seed, GALAXY_SECTOR_SIZE_KM);
    this._cache = new Map();
  }

  static makeName(rng, kind) {
    const adjective = ADJECTIVES[rng.integers(0, ADJECTIVES.length)];
    const noun = NOUNS[rng.integers(0, NOUNS.length)];
    const kindWord = kind === "irregular" ? "Dwarf " : "";
    const catalog =
      CATALOG_LETTERS[rng.integers(0, CATALOG_LETTERS.length)] +
      CATALOG_LETTERS[rng.integers(0, CATALOG_LETTERS.length)] +
      `-${rng.integers(100, 1000)}`;
    return [`${adjective} ${kindWord}${noun}`, catalog];
  }

  galaxyForSector(sector) {
    const s = [Math.trunc(sector[0]), Math.trunc(sector[1]), Math.trunc(sector[2])];
    const k = key3(s[0], s[1], s[2]);
    if (this._cache.has(k)) return this._cache.get(k);
    const galaxy = s[0] === 0 && s[1] === 0 && s[2] === 0 ? this._milkyWay() : this._proceduralGalaxy(s);
    this._cache.set(k, galaxy);
    return galaxy;
  }

  _milkyWay() {
    const seed64 = deriveSeed(this.seed, "galaxy", 0, 0, 0);
    return {
      sector: [0, 0, 0],
      key: "0,0,0",
      name: "Milky Way",
      catalog: "HOME",
      kind: "spiral",
      centerKm: [...MILKY_WAY_CENTER_KM],
      radiusKm: MILKY_WAY_RADIUS_LY * KM_PER_LY,
      radiusLy: MILKY_WAY_RADIUS_LY,
      basis: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      armCount: 4,
      pitchDeg: 13.0,
      axisRatio: 0.25,
      coreInner: [1.00, 0.94, 0.80],
      coreMid: [1.00, 0.62, 0.30],
      coreOuter: [0.72, 0.24, 0.08],
      armColor: [0.56, 0.72, 1.00],
      coreTilt: 0.38,
      coreAspect: 0.38,
      seed64,
      isMilkyWay: true,
    };
  }

  _proceduralGalaxy(sector) {
    if (this.hash.unit(sector, 101) > GALAXY_PROBABILITY) return null;
    const rng = makeRng(this.seed, "galaxy", sector[0], sector[1], sector[2]);
    const roll = rng.random();
    let kind, radiusLy, armCount, pitchDeg, axisRatio;
    if (roll < 0.46) {
      kind = "spiral";
      radiusLy = rng.uniform(20_000.0, 45_000.0);
      armCount = rng.integers(2, 6);
      pitchDeg = rng.uniform(9.0, 22.0);
      axisRatio = 0.5;
    } else if (roll < 0.78) {
      kind = "elliptical";
      radiusLy = rng.uniform(15_000.0, 40_000.0);
      armCount = 0;
      pitchDeg = 0.0;
      axisRatio = rng.uniform(0.55, 0.82);
    } else {
      kind = "irregular";
      radiusLy = rng.uniform(12_000.0, 28_000.0);
      armCount = 0;
      pitchDeg = 0.0;
      axisRatio = rng.uniform(0.6, 0.9);
    }

    const centerKm = [
      (sector[0] + rng.uniform(-0.30, 0.30)) * GALAXY_SECTOR_SIZE_LY * KM_PER_LY,
      (sector[1] + rng.uniform(-0.24, 0.24)) * GALAXY_SECTOR_SIZE_LY * KM_PER_LY,
      (sector[2] + rng.uniform(-0.30, 0.30)) * GALAXY_SECTOR_SIZE_LY * KM_PER_LY,
    ];
    const basis = randomBasis(rng, kind !== "elliptical" ? 68.0 : 90.0);
    const [coreInner, coreMid, coreOuter] = CORE_PALETTES[rng.integers(0, CORE_PALETTES.length)];
    const armColor =
      kind === "elliptical"
        ? [rng.uniform(0.95, 1.0), rng.uniform(0.68, 0.86), rng.uniform(0.42, 0.66)]
        : ARM_COLOURS[rng.integers(0, ARM_COLOURS.length)];
    const [name, catalog] = GalaxyField.makeName(rng, kind);
    const seed64 = deriveSeed(this.seed, "galaxy-appearance", sector[0], sector[1], sector[2]);

    return {
      sector,
      key: key3(sector[0], sector[1], sector[2]),
      name,
      catalog,
      kind,
      centerKm,
      radiusKm: radiusLy * KM_PER_LY,
      radiusLy,
      basis,
      armCount,
      pitchDeg,
      axisRatio,
      coreInner,
      coreMid,
      coreOuter,
      armColor,
      coreTilt: rng.uniform(-0.75, 0.75),
      coreAspect: rng.uniform(0.30, 0.62),
      seed64,
      isMilkyWay: false,
    };
  }

  homeGalaxy() {
    return this.galaxyForSector([0, 0, 0]);
  }

  galaxiesNear(cameraAbsKm, radius = GALAXY_NEIGHBOR_RADIUS) {
    const sector = this.hash.coords(cameraAbsKm);
    const found = [];
    for (const neighbor of neighborSectors(sector, radius)) {
      const galaxy = this.galaxyForSector(neighbor);
      if (galaxy !== null) found.push(galaxy);
    }
    found.sort((a, b) => vecDist(a.centerKm, cameraAbsKm) - vecDist(b.centerKm, cameraAbsKm));
    return found;
  }
}

// ---------------------------------------------------------------------------
// Galaxy particle clouds
// ---------------------------------------------------------------------------
function mixRgb(a, b, t) {
  return [
    a[0] * (1.0 - t) + b[0] * t,
    a[1] * (1.0 - t) + b[1] * t,
    a[2] * (1.0 - t) + b[2] * t,
  ];
}

function clamp01(v) {
  return v < 0.0 ? 0.0 : v > 1.0 ? 1.0 : v;
}

export function generateGalaxyParticles(galaxy) {
  const rng = makeRng(galaxy.seed64, "particles");
  const R = galaxy.radiusKm;
  const total =
    galaxy.kind === "spiral" ? (galaxy.isMilkyWay ? 18000 : 15000) : galaxy.kind === "elliptical" ? 11000 : 10000;

  const positions = new Float32Array(total * 3);
  const colors = new Float32Array(total * 4);
  const sizes = new Float32Array(total);
  const phases = new Float32Array(total);

  let idx = 0;
  const push = (lx, ly, lz, r, g, b, a, sz) => {
    const len = Math.hypot(lx, ly, lz);
    if (len > 1.04) {
      const s = 1.04 / len;
      lx *= s; ly *= s; lz *= s;
    }
    const w = matVec3(galaxy.basis, [lx * R, ly * R, lz * R]);
    positions[idx * 3] = w[0];
    positions[idx * 3 + 1] = w[1];
    positions[idx * 3 + 2] = w[2];
    colors[idx * 4] = clamp01(r);
    colors[idx * 4 + 1] = clamp01(g);
    colors[idx * 4 + 2] = clamp01(b);
    colors[idx * 4 + 3] = Math.min(1.0, Math.max(0.16, a));
    sizes[idx] = Math.min(4.6, Math.max(0.9, sz));
    phases[idx] = rng.random();
    idx++;
  };

  if (galaxy.kind === "spiral") {
    const nBulge = Math.floor(total * 0.15);
    const nDisk = Math.floor(total * 0.43);
    const nArms = total - nBulge - nDisk;
    const coolDisk = [0.78, 0.84, 1.00];
    const warmDisk = [1.00, 0.86, 0.68];
    const pink = [1.0, 0.46, 0.66];
    const white = [1.0, 0.98, 0.94];
    const pitch = (Math.max(6.0, galaxy.pitchDeg) * Math.PI) / 180.0;
    const cotPitch = 1.0 / Math.tan(pitch);
    const phase0 = rng.uniform(0.0, TAU);

    for (let i = 0; i < nBulge; i++) {
      const rb = Math.min(0.30, Math.abs(rng.normal(0.0, 0.075)));
      let dx = rng.normal(), dy = rng.normal(), dz = rng.normal();
      const l = Math.hypot(dx, dy, dz) || 1.0;
      dx /= l; dy = (dy / l) * 0.72; dz /= l;
      let col = mixRgb(galaxy.coreInner, galaxy.coreMid, clamp01(rb / 0.26));
      col = mixRgb(col, galaxy.coreOuter, Math.min(0.35, clamp01((rb - 0.16) / 0.3)));
      push(dx * rb, dy * rb, dz * rb, col[0], col[1], col[2], rng.uniform(0.55, 1.0), rng.uniform(1.4, 2.8));
    }
    for (let i = 0; i < nDisk; i++) {
      const u = rng.random();
      const rd = Math.min(1.0, Math.max(0.035, -Math.log(1.0 - 0.985 * u) * 0.24));
      const theta = rng.uniform(0.0, TAU);
      const h = rng.normal() * 0.028 * (1.0 - 0.45 * rd);
      const oldStar = mixRgb(warmDisk, coolDisk, clamp01(rng.random() * 0.55 + rd * 0.35));
      const col = mixRgb(oldStar, galaxy.armColor, Math.min(0.5, clamp01(rd - 0.25)) * 0.55);
      const mul = rng.uniform(0.82, 1.08);
      push(
        rd * Math.cos(theta), h, rd * Math.sin(theta),
        col[0] * mul, col[1] * mul, col[2] * mul,
        rng.uniform(0.28, 0.66) * (0.65 + 0.35 * clamp01(1.0 - rd)),
        rng.uniform(0.95, 2.0) * (1.0 - 0.25 * rd)
      );
    }
    for (let i = 0; i < nArms; i++) {
      const armIndex = rng.integers(0, galaxy.armCount);
      const armRoll = Math.pow(rng.random(), 0.72);
      let r = 0.10 + 0.92 * armRoll;
      let theta = armIndex * (TAU / galaxy.armCount) + cotPitch * Math.log(r / 0.10) + phase0;
      theta += rng.normal() * (0.10 + 0.11 * (1.0 - r));
      r = Math.min(1.03, Math.max(0.08, r + rng.normal() * 0.022));
      const h = rng.normal() * 0.016 * (1.0 - 0.35 * r);
      const hot = clamp01(0.45 + 0.4 * rng.random() + 0.15 * (1.0 - r));
      let col = mixRgb(galaxy.armColor, [0.88, 0.93, 1.0], hot * 0.55);
      const mul = rng.uniform(0.86, 1.12);
      col = [col[0] * mul, col[1] * mul, col[2] * mul];
      let sz = rng.uniform(1.05, 2.35);
      const special = rng.random();
      if (special < 0.045) {
        const pm = rng.uniform(0.85, 1.08);
        col = [pink[0] * pm, pink[1] * pm, pink[2] * pm];
        sz = rng.uniform(2.4, 4.0);
      } else if (special < 0.075) {
        col = white;
        sz = rng.uniform(2.1, 3.3);
      }
      push(r * Math.cos(theta), h, r * Math.sin(theta), col[0], col[1], col[2], rng.uniform(0.55, 1.0), sz);
    }
  } else if (galaxy.kind === "elliptical") {
    const squash = galaxy.axisRatio;
    const nCore = Math.floor(total * 0.38);
    for (let i = 0; i < total; i++) {
      const isCore = i < nCore;
      const rr = isCore ? Math.min(0.45, Math.abs(rng.normal(0.0, 0.105))) : 0.10 + 0.92 * Math.pow(rng.random(), 0.78);
      let dx = rng.normal(), dy = rng.normal(), dz = rng.normal();
      const l = Math.hypot(dx, dy, dz) || 1.0;
      dx /= l; dy /= l; dz /= l;
      const lx = dx * rr;
      const ly = dy * rr * (isCore ? squash * 0.8 : squash);
      const lz = dz * rr * (isCore ? 1.0 : rng.uniform(0.72, 0.92));
      let col = mixRgb(galaxy.coreInner, galaxy.coreMid, clamp01(rr / 0.38));
      col = mixRgb(col, galaxy.armColor, clamp01((rr - 0.28) / 0.72) * 0.7);
      const sc = rng.uniform(0.88, 1.10);
      push(lx, ly, lz, col[0] * sc, col[1] * sc, col[2] * sc, rng.uniform(0.28, 0.9) * (1.0 - 0.30 * rr), rng.uniform(1.0, 2.5) * (1.05 - 0.30 * rr));
    }
  } else {
    const clumps = rng.integers(2, 5);
    const weights = Array.from({ length: clumps }, () => rng.uniform(0.55, 1.25));
    const wSum = weights.reduce((a, b) => a + b, 0);
    const counts = weights.map((w) => Math.max(60, Math.floor((w / wSum) * total)));
    counts[counts.length - 1] = total - counts.slice(0, -1).reduce((a, b) => a + b, 0);
    const blue = [0.58, 0.76, 1.0];
    const pink = [1.0, 0.48, 0.70];
    const white = [1.0, 0.97, 0.93];
    for (let c = 0; c < clumps; c++) {
      let cx = rng.normal(), cy = rng.normal(), cz = rng.normal();
      const cl = Math.hypot(cx, cy, cz) || 1.0;
      const cr = c === 0 ? 0.0 : rng.uniform(0.12, 0.45);
      cx = (cx / cl) * cr; cy = (cy / cl) * cr; cz = (cz / cl) * cr;
      const sigma = rng.uniform(0.17, 0.31);
      const stretch = rng.random() < 0.30 ? [1.35, 0.7, 0.85] : [1.0, 1.0, 1.0];
      let tint = mixRgb(galaxy.armColor, galaxy.coreMid, rng.uniform(0.0, 0.35));
      tint = mixRgb(tint, blue, rng.uniform(0.0, 0.55));
      for (let i = 0; i < counts[c]; i++) {
        const lx = (rng.normal(0.0, sigma) + cx) * stretch[0];
        const ly = (rng.normal(0.0, sigma) + cy) * 0.72 * stretch[1];
        const lz = (rng.normal(0.0, sigma) + cz) * stretch[2];
        const mul = rng.uniform(0.78, 1.1);
        let col = [tint[0] * mul, tint[1] * mul, tint[2] * mul];
        let sz = rng.uniform(1.0, 2.4);
        const sp = rng.random();
        if (sp < 0.075) { col = pink; sz = rng.uniform(2.2, 3.8); }
        else if (sp < 0.13) { col = white; sz = rng.uniform(2.0, 3.2); }
        push(lx, ly, lz, col[0], col[1], col[2], rng.uniform(0.42, 0.95), sz);
      }
    }
  }

  return { positions, colors, sizes, phases, count: total };
}

// ---------------------------------------------------------------------------
// Star systems & spectral table
// ---------------------------------------------------------------------------
const SPECTRAL = [
  [0.56, "M", [1.00, 0.62, 0.38], 0.42, "M-type red dwarf", 2.7],
  [0.73, "K", [1.00, 0.78, 0.50], 0.80, "K-type orange star", 3.3],
  [0.85, "G", [1.00, 0.93, 0.74], 1.00, "G-type yellow star", 3.9],
  [0.925, "F", [1.00, 0.97, 0.90], 1.30, "F-type white star", 4.5],
  [0.970, "A", [0.84, 0.90, 1.00], 1.85, "A-type blue-white star", 5.1],
  [0.992, "B", [0.64, 0.77, 1.00], 4.20, "B-type blue giant", 6.3],
  [1.001, "O", [0.50, 0.64, 1.00], 7.80, "O-type blue supergiant", 7.6],
];
const SPECTRAL_MASS = { M: 0.35, K: 0.75, G: 1.0, F: 1.3, A: 2.0, B: 6.0, O: 18.0 };
const PLANET_STARS = [
  "Cygni", "Draconis", "Lyrae", "Orionis", "Aquilae", "Carinae", "Velorum", "Hydrae",
  "Pegasi", "Ceti", "Leonis", "Tauri", "Serpentis", "Corvi", "Lupi", "Aurigae",
  "Centauri", "Persei", "Andromedae", "Cassiopeiae",
];
const ROCKY_TEXTURES = ["mercury", "mars", "moon", "mercury", "mars"];
const ROCKY_TINTS = [
  [0.96, 0.92, 0.86], [0.94, 0.74, 0.56], [0.72, 0.82, 0.96],
  [1.00, 0.86, 0.66], [0.84, 0.66, 0.60], [0.70, 0.92, 0.82],
];
const GAS_TEXTURES = ["jupiter", "saturn", "neptune", "uranus", "jupiter"];
const GAS_TINTS = [
  [0.96, 0.94, 0.98], [1.00, 0.84, 0.68], [0.74, 0.90, 0.98],
  [0.88, 0.74, 1.00], [0.98, 0.78, 0.72], [0.70, 0.96, 0.94],
];

export const EXOTIC_STAR_INFO = {
  red_hypergiant:  { label: "Red Hypergiant",  color: [1.0, 0.12, 0.04], radiusSun: 6.2,  point: 5.8, mass: 18.0 },
  blue_hypergiant: { label: "Blue Hypergiant", color: [0.10, 0.48, 1.0], radiusSun: 5.2,  point: 5.6, mass: 24.0 },
  white_dwarf:     { label: "White Dwarf",     color: [0.92, 0.96, 1.0], radiusSun: 0.24, point: 3.3, mass: 0.85 },
  neutron:         { label: "Neutron Star",    color: [0.35, 0.80, 1.0], radiusSun: 0.16, point: 3.7, mass: 1.7 },
  pulsar:          { label: "Pulsar",          color: [0.16, 0.96, 1.0], radiusSun: 0.17, point: 4.2, mass: 1.8 },
};

export function spectralInfo(spectral) {
  if (EXOTIC_STAR_INFO[spectral]) {
    const e = EXOTIC_STAR_INFO[spectral];
    return [e.color, e.radiusSun, e.label, e.point];
  }
  for (const [, code, rgb, radius, label, point] of SPECTRAL) {
    if (code === spectral) return [rgb, radius, label, point];
  }
  return [[1.0, 0.93, 0.74], 1.0, "G-type yellow star", 3.9];
}

function spectralFor(u) {
  for (const [threshold, code] of SPECTRAL) {
    if (u < threshold) return code;
  }
  return "M";
}

function systemName(rng) {
  return `KEP-${rng.integers(1000, 10000)} ${PLANET_STARS[rng.integers(0, PLANET_STARS.length)]}`;
}

export function solSystem(galaxy = null) {
  const gs = galaxy ? galaxy.sector : [0, 0, 0];
  const [rgb] = spectralInfo("G");
  return {
    galaxySector: gs,
    sectorLocal: [...SOL_CELL],
    key: `${key3(gs[0], gs[1], gs[2])}|${key3(SOL_CELL[0], SOL_CELL[1], SOL_CELL[2])}`,
    name: "Sol",
    spectral: "G2V",
    starColor: rgb,
    starRadiusKm: R_SUN_KM * DISPLAY_RADIUS_SCALE,
    pointSizePx: 8.0,
    positionKm: [...SOL_ABS_KM],
    planetCount: 8,
    localSeed: 0n,
    isSol: true,
  };
}

export function systemAtCell(galaxy, cell) {
  const c = [Math.trunc(cell[0]), Math.trunc(cell[1]), Math.trunc(cell[2])];
  if (galaxy.isMilkyWay && c[0] === SOL_CELL[0] && c[1] === SOL_CELL[1] && c[2] === SOL_CELL[2]) {
    return solSystem(galaxy);
  }
  const rng = makeRng(galaxy.seed64, "system", c[0], c[1], c[2]);
  const rawX = rng.random();
  const rawZ = rng.random();
  const localX = (c[0] + 0.5 + (rawX - 0.5) * 0.72) * SYSTEM_SECTOR_SIZE_LY;
  const localZ = (c[2] + 0.5 + (rawZ - 0.5) * 0.72) * SYSTEM_SECTOR_SIZE_LY;
  const rXz = Math.hypot(localX, localZ);
  const radiusLy = galaxy.radiusLy;
  const presence = rng.random();
  const gauss = rng.normal();
  let localY;

  if (galaxy.kind === "elliptical") {
    const limit = radiusLy * 0.90;
    if (rXz > limit || presence > 0.42) return null;
    localY = gauss * 0.42 * Math.sqrt(Math.max(0.0, limit * limit - rXz * rXz));
  } else {
    const limit = radiusLy * 0.92;
    if (rXz > limit || rXz < 0.045 * radiusLy) return null;
    const density = galaxy.kind === "spiral" ? 0.58 : 0.50;
    if (presence > density) return null;
    const thickness = Math.max(160.0, 0.018 * radiusLy) * Math.sqrt(Math.max(0.0, 1.0 - (rXz / limit) ** 2));
    const bulge = 0.04 * radiusLy * Math.exp(-rXz / (0.10 * radiusLy));
    localY = gauss * thickness + rng.normal() * bulge;
  }

  if (Math.sqrt(localX * localX + localY * localY + localZ * localZ) < 0.055 * radiusLy) {
    return null;
  }

  const offsetKm = matVec3(galaxy.basis, [localX * KM_PER_LY, localY * KM_PER_LY, localZ * KM_PER_LY]);
  const positionKm = [
    galaxy.centerKm[0] + offsetKm[0],
    galaxy.centerKm[1] + offsetKm[1],
    galaxy.centerKm[2] + offsetKm[2],
  ];

  const exoticRoll = rng.random();
  let starClass = "main";
  if (exoticRoll < 0.06) starClass = "pulsar";
  else if (exoticRoll < 0.13) starClass = "neutron";
  else if (exoticRoll < 0.19) starClass = "white_dwarf";
  else if (exoticRoll < 0.25) starClass = "red_hypergiant";
  else if (exoticRoll < 0.30) starClass = "blue_hypergiant";

  let spectral = spectralFor(rng.random());
  let color, radiusSun, point, primaryMass;
  if (starClass !== "main") {
    const info = EXOTIC_STAR_INFO[starClass];
    color = [...info.color];
    radiusSun = info.radiusSun;
    point = info.point;
    primaryMass = info.mass;
    spectral = starClass;
  } else {
    [color, radiusSun, , point] = spectralInfo(spectral);
    primaryMass = SPECTRAL_MASS[spectral[0]] ?? 1.0;
  }

  const multRoll = rng.random();
  let multiplicity = 1;
  if (starClass === "main") {
    if (multRoll < 0.09) multiplicity = 3;
    else if (multRoll < 0.31) multiplicity = 2;
  } else if (multRoll < 0.16) {
    multiplicity = 2;
  }

  const name = systemName(rng);
  const radiusJitter = rng.uniform(0.88, 1.15);
  const primaryRadiusKm = R_SUN_KM * radiusSun * DISPLAY_RADIUS_SCALE * radiusJitter;

  const stars = [];
  const suffixes = ["A", "B", "C"];
  const totalMassApprox = multiplicity === 1 ? primaryMass : primaryMass * (multiplicity === 2 ? 1.55 : 2.1);
  const baseSepKm = starClass === "red_hypergiant" || starClass === "blue_hypergiant"
    ? 0.22 * KM_PER_AU
    : (starClass === "pulsar" || starClass === "neutron" || starClass === "white_dwarf"
      ? 0.035 * KM_PER_AU
      : 0.09 * KM_PER_AU);

  if (multiplicity === 1) {
    stars.push({
      index: 0,
      name,
      starClass,
      spectral,
      starColor: color,
      starRadiusKm: primaryRadiusKm,
      mass: primaryMass,
      orbitRadiusKm: 0.0,
      orbitPhase: 0.0,
      orbitSpeedDegDay: 0.0,
      pulsarTiltRad: starClass === "pulsar" ? rng.uniform(0.32, 0.85) : 0.0,
      pulsarSpinRadSec: starClass === "pulsar" ? rng.uniform(2.8, 7.5) : 0.0,
    });
  } else {
    const sep = baseSepKm * rng.uniform(0.85, 1.45);
    const orbitSpeed = rng.uniform(2.5, 9.5) * (starClass === "pulsar" || starClass === "neutron" ? 2.2 : 1.0);
    const p0 = rng.uniform(0.0, TAU);
    for (let si = 0; si < multiplicity; si++) {
      let sc = starClass;
      let sp = spectral;
      let sCol = color;
      let sRad = primaryRadiusKm;
      let sMass = primaryMass;
      if (si > 0) {
        const compSpec = spectralFor(rng.random());
        const [cc, cr] = spectralInfo(compSpec);
        sc = "main";
        sp = compSpec;
        sCol = [...cc];
        sMass = (SPECTRAL_MASS[compSpec[0]] ?? 0.8) * rng.uniform(0.7, 1.05);
        sRad = R_SUN_KM * cr * DISPLAY_RADIUS_SCALE * rng.uniform(0.75, 1.05);
      }
      const distFrac = si === 0 ? 0.42 : (si === 1 ? 0.58 : 1.45);
      const phase = si === 0 ? p0 : (si === 1 ? p0 + Math.PI : p0 + Math.PI * 0.5);
      const speed = si === 2 ? orbitSpeed * 0.48 : orbitSpeed;
      stars.push({
        index: si,
        name: `${name} ${suffixes[si]}`,
        starClass: sc,
        spectral: sp,
        starColor: sCol,
        starRadiusKm: sRad,
        mass: sMass,
        orbitRadiusKm: sep * distFrac,
        orbitPhase: phase,
        orbitSpeedDegDay: speed,
        pulsarTiltRad: sc === "pulsar" ? rng.uniform(0.32, 0.85) : 0.0,
        pulsarSpinRadSec: sc === "pulsar" ? rng.uniform(2.8, 7.5) : 0.0,
      });
    }
  }

  const planetRoll = rng.random();
  let planetCount;
  if (starClass === "pulsar" || starClass === "neutron") {
    planetCount = planetRoll < 0.72 ? rng.integers(1, 5) : 0;
  } else if (starClass === "red_hypergiant" || starClass === "blue_hypergiant") {
    planetCount = planetRoll < 0.82 ? rng.integers(2, 6) : 1;
  } else if (spectral === "M" || spectral === "K") {
    planetCount = planetRoll < 0.88 ? rng.integers(2, 6) : rng.integers(4, 8);
  } else if (spectral === "G" || spectral === "F") {
    planetCount = planetRoll < 0.92 ? rng.integers(2, 8) : 1;
  } else {
    planetCount = planetRoll < 0.80 ? rng.integers(1, 5) : 0;
  }

  const maxStarOrbitAu = stars.reduce((m, s) => Math.max(m, s.orbitRadiusKm / KM_PER_AU), 0.0);
  const localSeed = deriveSeed(galaxy.seed64, "planets", c[0], c[1], c[2]);

  return {
    galaxySector: galaxy.sector,
    sectorLocal: c,
    key: `${key3(galaxy.sector[0], galaxy.sector[1], galaxy.sector[2])}|${key3(c[0], c[1], c[2])}`,
    name,
    spectral,
    starClass,
    multiplicity,
    stars,
    totalMass: totalMassApprox,
    maxStarOrbitAu,
    starColor: color,
    starRadiusKm: primaryRadiusKm,
    pointSizePx: point,
    positionKm,
    planetCount,
    localSeed,
    hasMegaRinged: (planetRoll > 0.56 && planetCount >= 2) || (starClass !== "main" && planetCount >= 2),
    isSol: false,
  };
}

export function systemCameraCell(galaxy, cameraAbsKm) {
  const relLy = [
    (cameraAbsKm[0] - galaxy.centerKm[0]) / KM_PER_LY,
    (cameraAbsKm[1] - galaxy.centerKm[1]) / KM_PER_LY,
    (cameraAbsKm[2] - galaxy.centerKm[2]) / KM_PER_LY,
  ];
  const local = matTVec3(galaxy.basis, relLy);
  return [
    Math.floor(local[0] / SYSTEM_SECTOR_SIZE_LY),
    Math.floor(local[1] / SYSTEM_SECTOR_SIZE_LY),
    Math.floor(local[2] / SYSTEM_SECTOR_SIZE_LY),
  ];
}

export function systemsNear(galaxy, cameraAbsKm, radiusCells = SYSTEM_STREAM_CELLS) {
  if (vecDist(cameraAbsKm, galaxy.centerKm) > galaxy.radiusKm * SYSTEM_SPAWN_FACTOR) return [];
  const cameraCell = systemCameraCell(galaxy, cameraAbsKm);
  const result = [];
  for (const cell of neighborSectors(cameraCell, radiusCells)) {
    const sys = systemAtCell(galaxy, cell);
    if (sys !== null) result.push(sys);
  }
  result.sort((a, b) => vecDist(a.positionKm, cameraAbsKm) - vecDist(b.positionKm, cameraAbsKm));
  return result;
}

const PLANET_PALETTES = {
  rocky: [
    [[0.22, 0.19, 0.16], [0.46, 0.38, 0.31], [0.72, 0.62, 0.50], [0.85, 0.78, 0.68]],
    [[0.18, 0.17, 0.19], [0.38, 0.34, 0.36], [0.62, 0.55, 0.52], [0.82, 0.74, 0.66]],
    [[0.28, 0.16, 0.11], [0.58, 0.31, 0.19], [0.80, 0.51, 0.32], [0.92, 0.74, 0.56]],
    [[0.16, 0.21, 0.18], [0.34, 0.42, 0.35], [0.58, 0.64, 0.50], [0.80, 0.80, 0.72]],
  ],
  gas: [
    [[0.05, 0.16, 0.42], [0.10, 0.38, 0.78], [0.26, 0.66, 0.94], [0.74, 0.92, 1.00]],
    [[0.22, 0.08, 0.34], [0.48, 0.18, 0.62], [0.78, 0.36, 0.74], [0.98, 0.72, 0.88]],
    [[0.06, 0.26, 0.24], [0.12, 0.52, 0.46], [0.34, 0.78, 0.66], [0.78, 0.96, 0.88]],
    [[0.36, 0.10, 0.06], [0.72, 0.24, 0.10], [0.96, 0.54, 0.20], [1.00, 0.84, 0.54]],
    [[0.18, 0.20, 0.26], [0.42, 0.46, 0.56], [0.72, 0.76, 0.84], [0.95, 0.96, 0.99]],
    [[0.18, 0.14, 0.06], [0.44, 0.34, 0.12], [0.82, 0.68, 0.28], [0.98, 0.90, 0.62]],
    [[0.08, 0.10, 0.26], [0.18, 0.22, 0.54], [0.38, 0.44, 0.82], [0.78, 0.82, 0.98]],
    [[0.24, 0.16, 0.12], [0.54, 0.38, 0.26], [0.80, 0.64, 0.46], [0.94, 0.86, 0.72]],
  ],
  ice: [
    [[0.30, 0.42, 0.56], [0.58, 0.72, 0.84], [0.82, 0.90, 0.96], [0.96, 0.98, 1.00]],
    [[0.28, 0.34, 0.48], [0.52, 0.60, 0.78], [0.76, 0.82, 0.94], [0.94, 0.96, 1.00]],
    [[0.24, 0.44, 0.48], [0.46, 0.70, 0.74], [0.74, 0.88, 0.90], [0.92, 0.98, 0.98]],
  ],
  volcanic: [
    [[0.06, 0.05, 0.06], [0.16, 0.12, 0.11], [0.30, 0.18, 0.14], [1.00, 0.42, 0.08]],
    [[0.05, 0.05, 0.08], [0.15, 0.13, 0.16], [0.32, 0.22, 0.18], [1.00, 0.62, 0.14]],
    [[0.08, 0.04, 0.05], [0.22, 0.10, 0.09], [0.42, 0.16, 0.11], [1.00, 0.28, 0.06]],
  ],
  oceanic: [
    [[0.04, 0.14, 0.32], [0.09, 0.31, 0.58], [0.24, 0.58, 0.42], [0.86, 0.88, 0.82]],
    [[0.05, 0.18, 0.28], [0.10, 0.42, 0.56], [0.34, 0.62, 0.48], [0.90, 0.92, 0.86]],
    [[0.08, 0.12, 0.34], [0.16, 0.28, 0.64], [0.42, 0.52, 0.68], [0.90, 0.94, 0.98]],
  ],
};

const ATMO_COLORS = {
  rocky:    [[0.55, 0.72, 0.96], [0.88, 0.66, 0.46], [0.72, 0.78, 0.86]],
  gas:      [[0.92, 0.78, 0.54], [0.45, 0.76, 1.00], [0.82, 0.58, 0.94], [0.54, 0.88, 0.76]],
  ice:      [[0.62, 0.86, 1.00], [0.78, 0.88, 1.00]],
  volcanic: [[1.00, 0.46, 0.18], [0.94, 0.34, 0.16]],
  oceanic:  [[0.36, 0.74, 1.00], [0.44, 0.86, 0.96]],
};

export function proceduralPlanets(system) {
  if (system.isSol || system.planetCount <= 0) return [];
  const mass = system.totalMass ?? (SPECTRAL_MASS[system.spectral[0]] ?? 1.0);
  const minSafeAu = Math.max(
    0.34,
    (system.maxStarOrbitAu ?? 0.0) * 3.1,
    system.starClass === "red_hypergiant" || system.starClass === "blue_hypergiant" ? 0.95 : 0.34
  );
  const baseRng = makeRng(system.localSeed, "orbits");
  let semiMajor = minSafeAu + baseRng.uniform(0.08, 0.34);
  const planets = [];
  const letters = "bcdefghij";

  for (let i = 0; i < system.planetCount; i++) {
    const profileSeed = deriveSeed(system.localSeed, "planet_profile", system.sectorLocal[0], system.sectorLocal[1], system.sectorLocal[2], 0, i);
    const rng = makeRng(profileSeed, "phys");
    if (i > 0) semiMajor *= rng.uniform(1.36, 1.72);
    const periodDays = 365.25 * Math.sqrt((semiMajor ** 3) / Math.max(0.15, mass));

    const typeRoll = rng.random();
    let kind;
    if (semiMajor < minSafeAu + 0.55) {
      kind = typeRoll < 0.45 ? "volcanic" : (typeRoll < 0.82 ? "rocky" : "oceanic");
    } else if (i >= 2 && semiMajor > 1.35) {
      kind = typeRoll < 0.62 ? "gas" : (typeRoll < 0.88 ? "ice" : "rocky");
    } else {
      if (typeRoll < 0.30) kind = "rocky";
      else if (typeRoll < 0.54) kind = "oceanic";
      else if (typeRoll < 0.72) kind = "ice";
      else if (typeRoll < 0.86) kind = "volcanic";
      else kind = "gas";
    }

    const hasRing = rng.random() < 0.10;
    const isSuperEarth = (kind === "rocky" || kind === "oceanic" || kind === "ice") && rng.random() < 0.28;
    const isMegaRinged = hasRing && kind === "gas";

    let radiusTrue, oblateness, terrainAmp;
    if (kind === "gas") {
      radiusTrue = isMegaRinged ? rng.uniform(54_000.0, 92_000.0) : rng.uniform(28_000.0, 68_000.0);
      oblateness = rng.uniform(0.05, 0.12);
      terrainAmp = 0.0;
    } else if (isSuperEarth) {
      radiusTrue = rng.uniform(9_800.0, 16_500.0);
      oblateness = rng.uniform(0.01, 0.04);
      terrainAmp = rng.uniform(0.018, 0.036);
    } else {
      radiusTrue = rng.uniform(2_600.0, 9_200.0);
      oblateness = rng.uniform(0.004, 0.025);
      terrainAmp = rng.uniform(0.016, 0.042);
    }

    const palList = PLANET_PALETTES[kind] || PLANET_PALETTES.rocky;
    const palette = palList[rng.integers(0, palList.length)];
    const rings = hasRing ? {
      inner: isMegaRinged ? rng.uniform(1.32, 1.55) : rng.uniform(1.35, 1.60),
      outer: isMegaRinged ? rng.uniform(3.05, 4.35) : rng.uniform(2.05, 2.75),
      tiltDeg: rng.uniform(-22, 22),
      opacity: isMegaRinged ? rng.uniform(0.84, 0.96) : rng.uniform(0.65, 0.88),
      colors: [palette[1], palette[2], palette[3]],
      bandSeed: Number(profileSeed & 0xffffffffn),
    } : null;

    const hasAtmo = kind !== "rocky" ? rng.random() < 0.88 : rng.random() < 0.46;
    const atmoList = ATMO_COLORS[kind] || ATMO_COLORS.rocky;
    const atmosphere = hasAtmo ? {
      color: atmoList[rng.integers(0, atmoList.length)],
      intensity: kind === "gas" ? rng.uniform(0.55, 0.85) : rng.uniform(0.45, 0.78),
      thickness: rng.uniform(1.06, 1.13),
    } : null;

    const tilt = rng.uniform(2.0, 29.0);
    let spin = rng.uniform(7.0, 46.0);
    if (rng.random() < 0.16) spin = -spin;
    const displayRadiusKm = radiusTrue * DISPLAY_RADIUS_SCALE;

    const texture = kind === "gas"
      ? GAS_TEXTURES[rng.integers(0, GAS_TEXTURES.length)]
      : ROCKY_TEXTURES[rng.integers(0, ROCKY_TEXTURES.length)];

    const profile = {
      seed: profileSeed.toString(16),
      seedInt: Number(profileSeed & 0xffffffffn),
      classification: kind,
      isSuperEarth,
      isMegaRinged,
      radiusKm: radiusTrue,
      displayRadiusKm,
      oblateness,
      terrainAmp,
      terrainFreq: rng.uniform(2.8, 5.6),
      craterDensity: kind === "rocky" || kind === "ice" ? rng.uniform(0.35, 0.95) : 0.0,
      ridgeFactor: kind === "rocky" || kind === "ice" || kind === "volcanic" ? rng.uniform(0.3, 0.95) : 0.15,
      lavaFactor: kind === "volcanic" ? rng.uniform(0.45, 0.95) : 0.0,
      oceanLevel: kind === "oceanic" ? rng.uniform(0.46, 0.68) : 0.0,
      gasBandFreq: kind === "gas" ? rng.uniform(4.0, 18.0) : 0.0,
      gasSwirl: kind === "gas" ? rng.uniform(0.6, 3.8) : 0.0,
      gasStyle: kind === "gas" ? rng.integers(0, 4) : 0,
      palette,
      atmosphere,
      rings,
    };

    const subtitleTag = isMegaRinged ? "Mega-Ringed Giant"
      : isSuperEarth ? `Super-Earth (${kind})`
      : kind.charAt(0).toUpperCase() + kind.slice(1);

    planets.push({
      index: i,
      name: `${system.name} ${letters[Math.min(i, letters.length - 1)]}`,
      kind,
      subtitleTag,
      texture,
      tint: palette[2],
      semiMajorAu: semiMajor,
      periodDays,
      displayRadiusKm,
      hasRing,
      axialTiltDeg: tilt,
      spinHours: spin,
      phase: rng.uniform(0.0, TAU),
      inclination: rng.normal(0.0, 0.025),
      profile,
    });
  }
  return planets;
}

export function findNearbyExotics(field, galaxy, cameraAbsKm, radiusCells = 10, maxPerCategory = 8) {
  const entries = [];
  const counts = {};
  const push = (category, item) => {
    counts[category] = (counts[category] || 0);
    if (counts[category] >= maxPerCategory) return;
    counts[category]++;
    entries.push({ category, ...item });
  };

  if (field) {
    const gals = field.galaxiesNear(cameraAbsKm, 1);
    for (const g of gals.slice(0, 6)) {
      push("black_hole", {
        name: `${g.name} Core`,
        typeLabel: "BLACK HOLE",
        distKm: vecDist(g.centerKm, cameraAbsKm),
        targetKind: "core",
        galaxy: g,
        absPos: g.centerKm,
        radiusKm: g.radiusKm,
      });
    }
  }

  if (galaxy) {
    const list = systemsNear(galaxy, cameraAbsKm, radiusCells);
    for (const sys of list) {
      if (sys.isSol) continue;
      const distKm = vecDist(sys.positionKm, cameraAbsKm);
      if (sys.starClass === "pulsar") {
        push("pulsar", { name: sys.name, typeLabel: "PULSAR", distKm, targetKind: "system", system: sys, absPos: sys.positionKm, radiusKm: sys.starRadiusKm });
      } else if (sys.starClass === "neutron") {
        push("neutron", { name: sys.name, typeLabel: "NEUTRON STAR", distKm, targetKind: "system", system: sys, absPos: sys.positionKm, radiusKm: sys.starRadiusKm });
      } else if (sys.starClass === "red_hypergiant") {
        push("hypergiant", { name: sys.name, typeLabel: "RED HYPERGIANT", distKm, targetKind: "system", system: sys, absPos: sys.positionKm, radiusKm: sys.starRadiusKm });
      } else if (sys.starClass === "blue_hypergiant") {
        push("hypergiant", { name: sys.name, typeLabel: "BLUE HYPERGIANT", distKm, targetKind: "system", system: sys, absPos: sys.positionKm, radiusKm: sys.starRadiusKm });
      } else if (sys.starClass === "white_dwarf") {
        push("white_dwarf", { name: sys.name, typeLabel: "WHITE DWARF", distKm, targetKind: "system", system: sys, absPos: sys.positionKm, radiusKm: sys.starRadiusKm });
      }
      if (sys.multiplicity >= 2) {
        push("binary", {
          name: sys.name,
          typeLabel: sys.multiplicity === 3 ? "TRINARY" : "BINARY",
          distKm,
          targetKind: "system",
          system: sys,
          absPos: sys.positionKm,
          radiusKm: sys.starRadiusKm,
        });
      }
      if (sys.planetCount >= 2 && (counts.mega_ringed || 0) < maxPerCategory) {
        const pls = proceduralPlanets(sys);
        const ringed = pls.find((p) => p.hasRing && p.kind === "gas") || pls.find((p) => p.hasRing);
        if (ringed) {
          push("mega_ringed", {
            name: ringed.name,
            typeLabel: ringed.profile.isMegaRinged ? "MEGA-RINGED" : "RINGED",
            distKm,
            targetKind: "mega_planet",
            system: sys,
            planetIndex: ringed.index,
            absPos: sys.positionKm,
            radiusKm: ringed.displayRadiusKm,
          });
        }
      }
    }
  }

  entries.sort((a, b) => a.distKm - b.distKm);
  return entries;
}

// ---------------------------------------------------------------------------
// Sky helpers
// ---------------------------------------------------------------------------
export function generateSkyStars(seed, count = 16000) {
  const rng = makeRng(seed, "sky-stars");
  const directions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const palette = [
    [0.52, 0.76, 1.00],
    [0.74, 0.90, 1.00],
    [0.98, 0.98, 1.00],
    [1.00, 0.92, 0.76],
    [1.00, 0.76, 0.44],
    [0.98, 0.60, 0.34],
  ];
  const probs = [0.20, 0.22, 0.24, 0.14, 0.12, 0.08];
  for (let i = 0; i < count; i++) {
    let dx = rng.normal(), dy = rng.normal(), dz = rng.normal();
    const l = Math.hypot(dx, dy, dz) || 1.0;
    directions[i * 3] = dx / l;
    directions[i * 3 + 1] = dy / l;
    directions[i * 3 + 2] = dz / l;
    const p = palette[rng.choiceIndex(probs)];
    const m = rng.uniform(0.84, 1.15);
    const brightness = 0.32 + 0.68 * Math.pow(rng.random(), 2.1);
    colors[i * 4] = clamp01(p[0] * m);
    colors[i * 4 + 1] = clamp01(p[1] * m);
    colors[i * 4 + 2] = clamp01(p[2] * m);
    colors[i * 4 + 3] = brightness;
    sizes[i] = 1.05 + 2.25 * brightness;
    phases[i] = rng.random();
  }
  return { directions, colors, sizes, phases, count };
}

export function generateSkyHeroSpikes(seed, count = 150) {
  const rng = makeRng(seed, "sky-spikes");
  const directions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const palette = [
    [0.78, 0.92, 1.00],
    [0.98, 0.99, 1.00],
    [1.00, 0.84, 0.56],
    [1.00, 0.68, 0.42],
  ];
  const probs = [0.32, 0.32, 0.22, 0.14];
  for (let i = 0; i < count; i++) {
    let dx = rng.normal(), dy = rng.normal(), dz = rng.normal();
    const l = Math.hypot(dx, dy, dz) || 1.0;
    directions[i * 3] = dx / l;
    directions[i * 3 + 1] = dy / l;
    directions[i * 3 + 2] = dz / l;
    const p = palette[rng.choiceIndex(probs)];
    colors[i * 4] = p[0];
    colors[i * 4 + 1] = p[1];
    colors[i * 4 + 2] = p[2];
    colors[i * 4 + 3] = rng.uniform(0.68, 1.0);
    sizes[i] = rng.uniform(14.0, 32.0);
    phases[i] = rng.random();
  }
  return { directions, colors, sizes, phases, count };
}

export function generateSkyNebula(seed, count = 860) {
  const rng = makeRng(seed, "sky-nebula");
  const nBlueClouds = 8;
  const blueCenters = [];
  for (let i = 0; i < nBlueClouds; i++) {
    let cx = rng.normal(), cy = rng.normal(), cz = rng.normal();
    const l = Math.hypot(cx, cy, cz) || 1.0;
    blueCenters.push([cx / l, cy / l, cz / l]);
  }
  const bluePal = [
    [0.14, 0.36, 0.78], [0.24, 0.56, 0.92], [0.42, 0.78, 0.98], [0.28, 0.44, 0.72],
  ];
  const dustPal = [
    [0.58, 0.32, 0.18], [0.74, 0.44, 0.24], [0.40, 0.22, 0.16], [0.62, 0.42, 0.28],
  ];
  const nBlue = Math.floor(count * 0.62);
  const directions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const isBlue = i < nBlue;
    const center = blueCenters[rng.integers(0, nBlueClouds)];
    let ox = rng.normal(), oy = rng.normal(), oz = rng.normal();
    if (!isBlue) {
      const ol = Math.hypot(ox, oy, oz) || 1.0;
      ox /= ol; oy /= ol; oz /= ol;
    }
    const spread = isBlue ? rng.uniform(0.16, 0.44) : rng.uniform(0.24, 0.62);
    let dx = center[0] + ox * spread;
    let dy = center[1] + oy * spread;
    let dz = center[2] + oz * spread;
    const l = Math.hypot(dx, dy, dz) || 1.0;
    directions[i * 3] = dx / l;
    directions[i * 3 + 1] = dy / l;
    directions[i * 3 + 2] = dz / l;
    const pal = isBlue ? bluePal[rng.integers(0, bluePal.length)] : dustPal[rng.integers(0, dustPal.length)];
    const m = isBlue ? rng.uniform(0.80, 1.15) : rng.uniform(0.75, 1.12);
    colors[i * 4] = clamp01(pal[0] * m);
    colors[i * 4 + 1] = clamp01(pal[1] * m);
    colors[i * 4 + 2] = clamp01(pal[2] * m);
    colors[i * 4 + 3] = isBlue ? rng.uniform(0.045, 0.105) : rng.uniform(0.040, 0.095);
    sizes[i] = isBlue ? rng.uniform(34.0, 64.0) : rng.uniform(28.0, 58.0);
    phases[i] = rng.random();
  }
  return { directions, colors, sizes, phases, count };
}

export function generateSkyBand(seed, galaxy, count = 2800) {
  const rng = makeRng(seed, "sky-band");
  const directions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const solLen = vecLen(SOL_GALACTIC_LY);
  const coreDir = galaxy.isMilkyWay
    ? [-SOL_GALACTIC_LY[0] / solLen, -SOL_GALACTIC_LY[1] / solLen, -SOL_GALACTIC_LY[2] / solLen]
    : matVec3(galaxy.basis, [1.0, 0.0, 0.0]);
  const blue = [0.66, 0.79, 1.00];
  const gold = [1.00, 0.86, 0.68];

  for (let i = 0; i < count; i++) {
    const lon = rng.uniform(0.0, TAU);
    let lat = rng.normal() * 0.115;
    if (rng.random() < 0.4) lat += rng.normal() * 0.035;
    const cosLat = Math.cos(lat);
    const local = [cosLat * Math.cos(lon), Math.sin(lat), cosLat * Math.sin(lon)];
    const w = galaxy.isMilkyWay ? local : matVec3(galaxy.basis, local);
    directions[i * 3] = w[0];
    directions[i * 3 + 1] = w[1];
    directions[i * 3 + 2] = w[2];
    const align = Math.max(-1.0, Math.min(1.0, w[0] * coreDir[0] + w[1] * coreDir[1] + w[2] * coreDir[2]));
    const warm = clamp01(align * 0.5 + 0.5);
    const glow = clamp01((0.26 + 0.55 * warm * warm) * rng.uniform(0.55, 1.15));
    const col = mixRgb(blue, gold, warm * 0.8);
    const mul = rng.uniform(0.85, 1.08);
    colors[i * 4] = clamp01(col[0] * mul);
    colors[i * 4 + 1] = clamp01(col[1] * mul);
    colors[i * 4 + 2] = clamp01(col[2] * mul);
    colors[i * 4 + 3] = glow;
    sizes[i] = rng.uniform(1.0, 2.3);
    phases[i] = rng.random();
  }
  return { directions, colors, sizes, phases, count };
}

export function galaxyCatalog(galaxy) {
  const kind = galaxy.kind.charAt(0).toUpperCase() + galaxy.kind.slice(1);
  if (galaxy.isMilkyWay) {
    return `${kind} galaxy  ·  ${((2.0 * galaxy.radiusLy) / 1000).toFixed(0)} kly across`;
  }
  return `${kind} galaxy  ·  ${((2.0 * galaxy.radiusLy) / 1000).toFixed(1)} kly across  ·  ${galaxy.catalog}`;
}

export function galaxyLandmarkSystems(galaxy, count = 48) {
  const rng = makeRng(galaxy.seed64, "landmarks");
  const systems = [];
  const seen = new Set();
  if (galaxy.isMilkyWay) {
    systems.push(solSystem(galaxy));
    seen.add(key3(SOL_CELL[0], SOL_CELL[1], SOL_CELL[2]));
  }
  let attempts = 0;
  while (systems.length < count && attempts < count * 8) {
    attempts++;
    const rFrac = 0.14 + 0.72 * Math.sqrt(rng.random());
    const ang = rng.uniform(0.0, TAU);
    const localX = rFrac * galaxy.radiusLy * Math.cos(ang);
    const localZ = rFrac * galaxy.radiusLy * Math.sin(ang);
    const cell = [
      Math.floor(localX / SYSTEM_SECTOR_SIZE_LY),
      0,
      Math.floor(localZ / SYSTEM_SECTOR_SIZE_LY),
    ];
    const ck = key3(cell[0], cell[1], cell[2]);
    if (seen.has(ck)) continue;
    seen.add(ck);
    const sys = systemAtCell(galaxy, cell);
    if (sys !== null) systems.push(sys);
  }
  return systems;
}
