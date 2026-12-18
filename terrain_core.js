/**
 * terrain_core.js — Pure deterministic 3D sphere terrain engine for STELLAR ATLAS.
 *
 * Upgraded to fix:
 * (A) Realistic Mountain Ranges:
 *   - Wavelength-tied amplitudes: amp = wavelength * slopeFactor
 *   - Smooth-abs rounded ridged crests (sqrt(n^2 + 0.02)), power ~1.3, weight cap 0.8
 *   - Analytic-derivative 3D gradient noise (iq-style) with fake erosion
 *   - Smooth slope limiter (tanh soft knee, default ~35°, local patches up to 55°)
 *   - Region-masked ranges (mask^1.5 * ridged) with large isotropic domain warp
 *   - Concave talus skirts via smooth-max so mountains flare smoothly into plains
 *   - Strictly isotropic 3D noise sampling (zero axis stretching)
 * (B) Realistic Mars-Style Simple & Complex Craters:
 *   - Simple (small): deep bowl (~0.2 * diameter), parabolic floor, sharp rim
 *   - Complex (large): shallower (~0.05-0.1 * diameter), wide flat floor (~0.55*R),
 *     terraced slumped walls (3-5 steps) + scalloped slump scars, central peak
 *     with ridged rock texture, fading ejecta blanket with radial rays
 *   - Irregular outlines (angular noise + mild polygonal shape on large craters)
 *   - Seeded age (old = shallower/softer/infilled, young = sharp/terraced)
 *   - Big craters processed first so small ones superimpose cleanly onto them
 *   - Smooth-min floors & smooth-max rims (never plain add)
 *
 * RULES:
 * - Pure deterministic: height = f(config, nx, ny, nz). Zero Math.random().
 * - One shared height function across orbit view, ground mesh, and LOD worker.
 * - All tunables centralized in createTerrainConfig(profile).
 */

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

function clamp01(t) {
  return t < 0 ? 0 : (t > 1 ? 1 : t);
}

function fract(x) {
  return x - Math.floor(x);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpRgb(a, b, t) {
  const k = clamp01(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function smin(a, b, k) {
  const h = clamp01(0.5 + 0.5 * (b - a) / Math.max(1e-6, k));
  return b * (1.0 - h) + a * h - k * h * (1.0 - h);
}

function smax(a, b, k) {
  return -smin(-a, -b, k);
}

// Deterministic integer hashes
function hash3U32(ix, iy, iz, seed) {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function hash3Unit(ix, iy, iz, seed) {
  return hash3U32(ix, iy, iz, seed) / 4294967296.0;
}

function hash1Unit(i, seed) {
  let h = (i * 374761393 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296.0;
}

// 1D periodic angular noise for crater outline irregularity, rim variation, and ejecta rays
function angleNoise(angle, freq, seed) {
  const x = ((angle / (Math.PI * 2.0)) % 1.0 + 1.0) % 1.0 * freq;
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * (3.0 - 2.0 * f);
  const a = hash1Unit(i0 % Math.max(1, Math.round(freq)), seed) * 2.0 - 1.0;
  const b = hash1Unit((i0 + 1) % Math.max(1, Math.round(freq)), seed) * 2.0 - 1.0;
  return a + (b - a) * u;
}

// Deterministic pseudo-random unit gradient vector for iq-style 3D gradient noise
const GRADS = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
  [1, 1, 0], [-1, 1, 0], [0, -1, 1], [0, -1, -1],
];

function gradDot(ix, iy, iz, fx, fy, fz, seed) {
  const g = GRADS[hash3U32(ix, iy, iz, seed) & 15];
  return [g[0] * fx + g[1] * fy + g[2] * fz, g[0], g[1], g[2]];
}

/**
 * Analytic-derivative 3D gradient noise (iq-style).
 * Strictly isotropic in (x, y, z). Returns [val (~[-1,1]), dv/dx, dv/dy, dv/dz].
 */
export function gradNoise3DWithDeriv(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;

  const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
  const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
  const uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0);
  const dux = 30.0 * fx * fx * (fx * (fx - 2.0) + 1.0);
  const duy = 30.0 * fy * fy * (fy * (fy - 2.0) + 1.0);
  const duz = 30.0 * fz * fz * (fz * (fz - 2.0) + 1.0);

  const [va, gax, gay, gaz] = gradDot(ix, iy, iz, fx, fy, fz, seed);
  const [vb, gbx, gby, gbz] = gradDot(ix + 1, iy, iz, fx - 1, fy, fz, seed);
  const [vc, gcx, gcy, gcz] = gradDot(ix, iy + 1, iz, fx, fy - 1, fz, seed);
  const [vd, gdx, gdy, gdz] = gradDot(ix + 1, iy + 1, iz, fx - 1, fy - 1, fz, seed);
  const [ve, gex, gey, gez] = gradDot(ix, iy, iz + 1, fx, fy, fz - 1, seed);
  const [vf, gfx, gfy, gfz] = gradDot(ix + 1, iy, iz + 1, fx - 1, fy, fz - 1, seed);
  const [vg, ggx, ggy, ggz] = gradDot(ix, iy + 1, iz + 1, fx, fy - 1, fz - 1, seed);
  const [vh, ghx, ghy, ghz] = gradDot(ix + 1, iy + 1, iz + 1, fx - 1, fy - 1, fz - 1, seed);

  const k0 = va;
  const k1 = vb - va;
  const k2 = vc - va;
  const k3 = ve - va;
  const k4 = va - vb - vc + vd;
  const k5 = va - vc - ve + vg;
  const k6 = va - vb - ve + vf;
  const k7 = -va + vb + vc - vd + ve - vf - vg + vh;

  const val = k0 + k1 * ux + k2 * uy + k3 * uz + k4 * ux * uy + k5 * uy * uz + k6 * uz * ux + k7 * ux * uy * uz;

  const gx = gax + (gbx - gax) * ux + (gcx - gax) * uy + (gex - gax) * uz +
    (gax - gbx - gcx + gdx) * ux * uy + (gax - gcx - gex + ggx) * uy * uz +
    (gax - gbx - gex + gfx) * uz * ux + (-gax + gbx + gcx - gdx + gex - gfx - ggx + ghx) * ux * uy * uz;
  const gy = gay + (gby - gay) * ux + (gcy - gay) * uy + (gey - gay) * uz +
    (gay - gby - gcy + gdy) * ux * uy + (gay - gcy - gey + ggy) * uy * uz +
    (gay - gby - gey + gfy) * uz * ux + (-gay + gby + gcy - gdy + gey - gfy - ggy + ghy) * ux * uy * uz;
  const gz = gaz + (gbz - gaz) * ux + (gcz - gaz) * uy + (gez - gaz) * uz +
    (gaz - gbz - gcz + gdz) * ux * uy + (gaz - gcz - gez + ggz) * uy * uz +
    (gaz - gbz - gez + gfz) * uz * ux + (-gaz + gbz + gcz - gdz + gez - gfz - ggz + ghz) * ux * uy * uz;

  const dx = gx + dux * (k1 + k4 * uy + k6 * uz + k7 * uy * uz);
  const dy = gy + duy * (k2 + k5 * uz + k4 * ux + k7 * uz * ux);
  const dz = gz + duz * (k3 + k6 * ux + k5 * uy + k7 * ux * uy);

  return [val, dx, dy, dz];
}

// Keep export alias for backward compatibility
export const valueNoise3DWithDeriv = gradNoise3DWithDeriv;

export function fbm3DSigned(x, y, z, seed, octaves = 4, lacunarity = 2.0, gain = 0.5) {
  let sum = 0.0, amp = 0.5, freq = 1.0, norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    sum += gradNoise3DWithDeriv(x * freq, y * freq, z * freq, seed + i * 1013)[0] * amp;
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum / Math.max(1e-6, norm);
}

/**
 * Single centralized terrain configuration object, rolled deterministically
 * from a planet's profile and seed. Every tunable value lives here.
 */
export function createTerrainConfig(profile) {
  const seed = (profile.seedInt || 1337) >>> 0;
  const kind = profile.classification || "rocky";
  const isGas = kind === "gas";
  const isEarth = Boolean(profile.isEarth || (profile.name === "Earth" && seed === 3033));
  const isMoon = Boolean(profile.name === "Moon" && seed === 5055);
  const isMercury = Boolean(profile.name === "Mercury" && seed === 1011);
  const isMars = Boolean(profile.name === "Mars" && seed === 4044);
  const rng = mulberry32(seed + 7777);

  const archRoll = rng();
  let archetype = "rolling_hills";
  if (isGas) {
    archetype = "gas_storm";
  } else if (isMoon || isMercury) {
    archetype = "cratered_plains";
  } else if (isEarth) {
    archetype = "oceanic_mixed";
  } else if (kind === "ice") {
    archetype = "glacial_ridges";
  } else {
    if (archRoll < 0.22) archetype = "flat_plains";
    else if (archRoll < 0.48) archetype = "cratered_plains";
    else if (archRoll < 0.78) archetype = "rolling_hills";
    else archetype = "mountainous";
  }

  const isVeryHilly = archetype === "rolling_hills" || archetype === "mountainous" || archetype === "glacial_ridges";

  let craterDensity = 0.0;
  if (!isGas) {
    if (isMoon) craterDensity = 1.0;
    else if (isMercury) craterDensity = 0.94;
    else if (isEarth) craterDensity = 0.0;
    else if (archetype === "cratered_plains") craterDensity = 0.85 + rng() * 0.15;
    else if (archetype === "flat_plains") craterDensity = 0.25 + rng() * 0.45;
    else if (archetype === "glacial_ridges") craterDensity = 0.18 + rng() * 0.30;
    else craterDensity = clamp01(Math.max(profile.craterDensity ?? 0.45, 0.28 + rng() * 0.62));
  }

  // PART A.1: Slope factors tied to wavelength (amp = wavelength * slopeFactor)
  const plainsSlopeFactor = 0.012 + rng() * 0.014;   // 0.01 - 0.03
  const hillSlopeFactor = 0.06 + rng() * 0.07;       // 0.05 - 0.15
  let mountainSlopeFactor = 0.0;
  if (isMars) mountainSlopeFactor = 0.55;                                          // maxed-out dramatic Mars peaks
  else if (archetype === "mountainous") mountainSlopeFactor = 0.20 + rng() * 0.08; // broad natural alpine ranges
  else if (archetype === "oceanic_mixed") mountainSlopeFactor = 0.18 + rng() * 0.06;
  else if (archetype === "glacial_ridges") mountainSlopeFactor = 0.19 + rng() * 0.06;

  // Spatial scale: angular radius (radians) mapped across the 420m walking patch
  const surfacePatchRadiusRad = isGas ? 0.30 : 0.48;
  // Convert normalized sphere-radian height to meters cleanly so slopes match 1-to-1!
  // 1 radian on the walking patch = (worldSize/2) / surfacePatchRadiusRad = 210 / 0.48 = 437.5 m
  const metersPerRad = isGas ? 160.0 : (210.0 / surfacePatchRadiusRad);

  return {
    seed,
    kind,
    archetype,
    isGas,
    isEarth,
    isMars,
    isMoon,
    isMercury,
    isVeryHilly,

    // Orbit displacement scale (normalized fraction of planet radius)
    orbitAmp: isGas ? 0.0 : (profile.terrainAmp ?? (kind === "oceanic" ? 0.025 : 0.035)),
    // Physical horizontal-to-vertical ratio in meters (keeps peak height 10-30% of base width!)
    metersPerRad,
    surfaceAmp: isGas ? 26.0 : metersPerRad,
    surfacePatchRadiusRad,

    // PART A.1: Wavelength-tied slope factors
    lacunarity: 2.0,
    gain: 0.5,
    plainsSlopeFactor,
    hillSlopeFactor,
    mountainSlopeFactor,

    // PART A.2: Smooth-abs rounded ridged parameters
    ridgeSmoothEps: isMars ? 0.0005 : 0.0008, // razor-sharp alpine peaks (maxed on Mars)
    ridgePower: isMars ? 2.65 : 2.35,
    ridgeWeightCap: isMars ? 0.88 : 0.8,

    // PART A.3: Analytic derivative fake erosion
    erosionK: isMars ? 0.55 : (0.90 + rng() * 0.50),

    // PART A.4: Smooth slope limiter (Mars maxed for soaring spires; Earth/others 30°)
    maxSlopeDeg: isMars ? 55.0 : 30.0,
    localCliffDeg: isMars ? 68.0 : 36.0,
    slopeLimitSoftness: 0.45,

    // PART A.5: Range frequencies & large isotropic domain warp (~0.5 of mountain wavelength)
    plainsFreq: 4.5 + rng() * 1.2,
    hillFreq: 3.8 + rng() * 1.0,
    mountainFreq: 4.2 + rng() * 0.9,
    detailFreq: 20.0,
    maskFreq: 2.0 + rng() * 0.5,
    warpAmp: isGas ? 0.40 : (0.50 / (3.2 + 0.4)), // ~0.5 of mountain wavelength!
    warpFreq: 1.8,

    highlandEdge0: archetype === "flat_plains" ? 0.15 : -0.22,
    highlandEdge1: archetype === "flat_plains" ? 0.45 : 0.16,
    mountainEdge0: isMars ? -0.22 : (archetype === "oceanic_mixed" ? 0.0 : -0.08),
    mountainEdge1: isMars ? 0.06 : (archetype === "oceanic_mixed" ? 0.30 : 0.28),

    // PART A.6: Talus skirt apron blend width (in radians)
    talusBlend: isMars ? 0.012 : 0.018,

    plainsOctaves: 3,
    hillOctaves: 4,
    mountainOctaves: isMars ? 6 : 5,
    detailOctaves: 2,

    // Ephemeral runtime destruction craters (cleared automatically when leaving planet)
    blastCraters: [],

    // Sea-level offset in radians (Earth: balanced green continents + blue oceans)
    baseOffset: kind === "oceanic" ? -0.004 : 0.0,

    // PART B: Realistic sharp craters (Moon/Mercury packed with MANY small craters, no giant ones!)
    craterDensity,
    craterBlendK: 0.004, // crisp overlapping rims instead of curvy mushy blends
    craterTransitionRadius: (isMoon || isMercury) ? 0.065 : 0.048,
    craterScales: isGas ? [] : (
      (isMoon || isMercury)
        ? [
            // Moon/Mercury: dense sea of small crisp craters (plus occasional medium ones)
            { gridFreq: 10.0, spawnProb: craterDensity * 0.68, minRadFrac: 0.16, maxRadFrac: 0.30, seedOff: 3101 },
            { gridFreq: 19.0, spawnProb: craterDensity * 0.88, minRadFrac: 0.18, maxRadFrac: 0.36, seedOff: 4201 },
            { gridFreq: 32.0, spawnProb: craterDensity * 0.94, minRadFrac: 0.20, maxRadFrac: 0.38, seedOff: 5301 },
          ]
        : [
            // Rocky/Mars/Earth: crisp medium & dense small craters (big first)
            { gridFreq: 5.5,  spawnProb: craterDensity * 0.48, minRadFrac: 0.22, maxRadFrac: 0.40, seedOff: 3101 },
            { gridFreq: 13.0, spawnProb: craterDensity * 0.76, minRadFrac: 0.20, maxRadFrac: 0.38, seedOff: 4201 },
            { gridFreq: 26.0, spawnProb: craterDensity * 0.90, minRadFrac: 0.20, maxRadFrac: 0.38, seedOff: 5301 },
          ]
    ),

    // Phase 3: Instanced rocks
    rockDensity: isGas ? 0.0 : (kind === "oceanic" ? 0.42 : (kind === "ice" ? 0.60 : 0.90)),

    // Phase 4: Coloring & AO
    colorPatchFreq: 2.5 + rng() * 1.2,
    aoStrength: 0.44,
    dustColorBlend: 0.18,
  };
}

/**
 * PART B: Realistic Mars-style craters (simple bowl vs complex terraced + central peak).
 * Processed BIG -> SMALL so smaller craters cut naturally into older larger ones.
 * Uses smooth-min for floors and smooth-max for rims.
 */
export function sampleCraters3D(cfg, dx, dy, dz, minRadius = 0.0) {
  if (!cfg.craterScales || cfg.craterScales.length === 0 || cfg.craterDensity <= 0.001) {
    return { delta: 0.0, floorMask: 0.0, rimMask: 0.0, wallMask: 0.0, ejectaRayMask: 0.0, floorEdgeAO: 0.0 };
  }

  let floorAccum = 0.0;
  let rimAccum = 0.0;
  let ejectaAccum = 0.0;
  let floorMask = 0.0;
  let rimMask = 0.0;
  let wallMask = 0.0;
  let ejectaRayMask = 0.0;
  let floorEdgeAO = 0.0;

  // Big craters processed first (s = 0 -> 1 -> 2)
  for (let s = 0; s < cfg.craterScales.length; s++) {
    const sc = cfg.craterScales[s];
    const cellSize = 1.0 / sc.gridFreq;
    if (cellSize * sc.maxRadFrac < minRadius * 1.15 || sc.spawnProb <= 0.005) continue;

    const ix0 = Math.floor(dx * sc.gridFreq);
    const iy0 = Math.floor(dy * sc.gridFreq);
    const iz0 = Math.floor(dz * sc.gridFreq);
    const scaleSeed = cfg.seed + sc.seedOff;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cx = ix0 + ox, cy = iy0 + oy, cz = iz0 + oz;
          if (hash3Unit(cx, cy, cz, scaleSeed) > sc.spawnProb) continue;

          // Jittered center projected onto unit sphere
          const jx = cx + 0.16 + hash3Unit(cx, cy, cz, scaleSeed + 17) * 0.68;
          const jy = cy + 0.16 + hash3Unit(cx, cy, cz, scaleSeed + 31) * 0.68;
          const jz = cz + 0.16 + hash3Unit(cx, cy, cz, scaleSeed + 47) * 0.68;
          const clen = Math.hypot(jx, jy, jz) || 1.0;
          const cnx = jx / clen, cny = jy / clen, cnz = jz / clen;

          // Power-law size distribution (many small, few huge)
          const rRoll = hash3Unit(cx, cy, cz, scaleSeed + 73);
          const radius = (sc.minRadFrac + (sc.maxRadFrac - sc.minRadFrac) * Math.pow(rRoll, 2.0)) * cellSize;
          if (radius < minRadius * 0.6) continue;

          const ddx = dx - cnx, ddy = dy - cny, ddz = dz - cnz;
          const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
          const maxInflu = radius * 2.9;
          if (distSq > maxInflu * maxInflu) continue;

          const dist = Math.sqrt(distSq);
          const dRaw = dist / radius;

          // Tangent-plane angle around crater center for irregular outline, slump scars, and ejecta rays
          const upRefX = Math.abs(cny) < 0.9 ? 0.0 : 1.0;
          const upRefY = Math.abs(cny) < 0.9 ? 1.0 : 0.0;
          const tx = upRefY * cnz;
          const ty = -upRefX * cnz;
          const tz = upRefX * cny - upRefY * cnx;
          const tLen = Math.hypot(tx, ty, tz) || 1.0;
          const ux = tx / tLen, uy = ty / tLen, uz = tz / tLen;
          const vx = cny * uz - cnz * uy;
          const vy = cnz * ux - cnx * uz;
          const vz = cnx * uy - cny * ux;
          const pxLoc = ddx * ux + ddy * uy + ddz * uz;
          const pyLoc = ddx * vx + ddy * vy + ddz * vz;
          const angle = Math.atan2(pyLoc, pxLoc);
          const cSeed = hash3U32(cx, cy, cz, scaleSeed + 193);

          // B.1: Irregular outline (+ mild polygonal shape on larger craters)
          const isComplex = radius >= cfg.craterTransitionRadius;
          const irr = 0.08 * angleNoise(angle, 3, cSeed);
          const poly = isComplex ? 0.032 * Math.cos(angle * (5 + (cSeed % 3)) + (cSeed % 7)) : 0.0;
          const d = dRaw * (1.0 + irr + poly);

          // B.7: Seeded age (0 = young/sharp/terraced, 1 = old/shallow/filled)
          const age = hash3Unit(cx, cy, cz, scaleSeed + 97);
          const diam = radius * 2.0;

          // Bold Mars-style crater relief (deep crisp terraced bowls matching reference photo)
          const rawDepth = isComplex
            ? diam * (0.14 + 0.08 * (1.0 - clamp01((radius - cfg.craterTransitionRadius) / 0.14)))
            : diam * 0.28;
          const depth = rawDepth * (1.0 - age * 0.40);
          const rimH = diam * 0.085 * (1.0 - age * 0.52) * (1.0 + 0.24 * angleNoise(angle, 5, cSeed + 11));

          const floorR = isComplex ? 0.55 : 0.22;
          let localBowl = 0.0;

          if (d < 1.0) {
            if (isComplex) {
              // B.2: Wide flat floor with low-amp infill / dune ripples on old craters
              if (d < floorR) {
                const infill = (age * 0.28 + 0.06) * depth *
                  fbm3DSigned(dx * 32.0, dy * 32.0, dz * 32.0, cSeed + 41, 2);
                const dunes = age > 0.45 ? depth * 0.08 * age * Math.sin(pxLoc * 140.0) : 0.0;
                localBowl = -depth + infill + dunes;
                floorMask = Math.max(floorMask, smoothstep(floorR, floorR * 0.72, d) * (1.0 - age * 0.35));
                floorEdgeAO = Math.max(floorEdgeAO, smoothstep(floorR * 0.55, floorR * 0.98, d) * 0.85);
              } else {
                // B.3: Terraced slumped walls (N = 3-5 steps) + scalloped slump scars
                const t = smoothstep(floorR, 1.0, d);
                const steps = 3 + (cSeed % 3); // 3, 4, or 5 terraces
                const tStep = (Math.floor(t * steps) + smoothstep(0.0, 1.0, fract(t * steps))) / steps;
                const terraceMix = lerp(0.62, 0.18, age); // young=sharp terraced, old=eroded
                const slump = 0.12 * angleNoise(angle, 9, cSeed + 23) * (1.0 - Math.abs(t - 0.5) * 2.0);
                const t2 = clamp01(lerp(t, tStep, terraceMix) + slump);
                localBowl = lerp(-depth, 0.0, t2);
                wallMask = Math.max(wallMask, (1.0 - age * 0.45) * (0.65 + 0.35 * Math.abs(angleNoise(angle, 14, cSeed + 37))));
                floorEdgeAO = Math.max(floorEdgeAO, smoothstep(0.32, 0.0, t) * 0.9);
              }

              // B.6: Central peak (complex only) — uplifted rough mound + ridged rock noise
              if (d < 0.34) {
                const peakH = depth * (0.32 + hash3Unit(cx, cy, cz, scaleSeed + 151) * 0.18) * (1.0 - age * 0.45);
                const [pn] = gradNoise3DWithDeriv(dx * 38.0, dy * 38.0, dz * 38.0, cSeed + 67);
                const rough = 0.65 + 0.45 * (1.0 - Math.sqrt(pn * pn + 0.02));
                localBowl += peakH * Math.exp(-Math.pow(d / 0.15, 2.0)) * rough;
              }
            } else {
              // Simple bowl crater: parabolic floor + sharp rim
              localBowl = -depth * (1.0 - Math.pow(d, 2.8));
              floorMask = Math.max(floorMask, smoothstep(0.82, 0.25, d) * (1.0 - age * 0.35));
              wallMask = Math.max(wallMask, smoothstep(0.35, 0.92, d) * (1.0 - age * 0.4));
              floorEdgeAO = Math.max(floorEdgeAO, smoothstep(0.55, 0.15, d) * 0.65);
            }
          }

          // B.4: Raised rim ring
          const rimW = 0.048 + age * 0.055;
          const localRim = rimH * Math.exp(-Math.pow((d - 1.0) / rimW, 2.0));
          rimMask = Math.max(rimMask, Math.exp(-Math.pow((d - 1.0) / (rimW * 1.15), 2.0)) * (1.0 - age * 0.55));

          // B.5: Fading ejecta blanket (d > 1..2.8) + radial rays + lumpy near-rim texture
          let localEjecta = 0.0;
          if (d > 1.0 && d < 2.8) {
            const fade = smoothstep(2.8, 1.05, d);
            const rays = 0.5 + 0.5 * angleNoise(angle, 16, cSeed + 83);
            const lump = 0.72 + 0.45 * fbm3DSigned(dx * 26.0, dy * 26.0, dz * 26.0, cSeed + 91, 2) * smoothstep(2.0, 1.0, d);
            localEjecta = rimH * 0.5 * Math.pow(d, -3.0) * fade * (0.75 + 0.45 * rays) * lump;
            ejectaRayMask = Math.max(ejectaRayMask, rays * fade * Math.pow(d, -1.6) * (1.0 - age * 0.7));
          }

          // B.8: Smooth-min for floors, smooth-max for rims (never plain add)
          floorAccum = smin(floorAccum, localBowl, cfg.craterBlendK);
          rimAccum = smax(rimAccum, localRim, cfg.craterBlendK * 0.5);
          ejectaAccum = smax(ejectaAccum, localEjecta, cfg.craterBlendK * 0.4);
        }
      }
    }
  }

  return {
    delta: floorAccum + rimAccum + ejectaAccum,
    floorMask: clamp01(floorMask),
    rimMask: clamp01(rimMask),
    wallMask: clamp01(wallMask),
    ejectaRayMask: clamp01(ejectaRayMask),
    floorEdgeAO: clamp01(floorEdgeAO),
  };
}

/**
 * Un-clamped raw height evaluation on unit sphere (used by slope limiter).
 */
function _sampleRawInfo(cfg, dx, dy, dz, vertexSpacing = 0.0) {
  if (cfg.isGas) {
    const wf = cfg.warpFreq;
    const wx = fbm3DSigned(dx * wf + 1.7, dy * wf + 9.2, dz * wf + 3.1, cfg.seed + 211, 3);
    const wz = fbm3DSigned(dx * wf + 4.1, dy * wf + 6.5, dz * wf + 1.3, cfg.seed + 419, 3);
    const band = Math.sin((dz + wz * 0.35) * 10.5 + wx * 2.4) * 0.32;
    const billows = Math.abs(fbm3DSigned((dx + wx * 0.38) * 4.5, dy * 4.5, (dz + wz * 0.38) * 4.5, cfg.seed + 71, 4)) * 1.15;
    const gusts = fbm3DSigned((dx + wz * 0.25) * 12.0, dy * 12.0, (dz + wx * 0.25) * 12.0, cfg.seed + 911, 2) * 0.22;
    const h = band + billows + gusts - 0.35;
    return {
      height: h,
      craterFloor: 0, craterRim: 0, craterWall: 0, ejectaRay: 0,
      ridgeMask: clamp01(billows * 0.8), mountainMask: 0, valleyAO: clamp01(0.35 - h * 0.85),
    };
  }

  const maxFreq = vertexSpacing > 1e-6 ? 0.45 / vertexSpacing : 1e9;

  // PART A.5 & A.7: Large isotropic 3D domain warp (~0.5 of mountain wavelength)
  const wf = cfg.warpFreq;
  const wa = cfg.warpAmp;
  const wx = fbm3DSigned(dx * wf + 1.7, dy * wf + 9.2, dz * wf + 3.1, cfg.seed + 211, 2, 2.0, 0.5);
  const wy = fbm3DSigned(dx * wf + 8.3, dy * wf + 2.8, dz * wf + 5.7, cfg.seed + 317, 2, 2.0, 0.5);
  const wz = fbm3DSigned(dx * wf + 4.1, dy * wf + 6.5, dz * wf + 1.3, cfg.seed + 419, 2, 2.0, 0.5);
  const px = dx + wa * wx;
  const py = dy + wa * wy;
  const pz = dz + wa * wz;

  // Region masks (very low frequency via smoothstep)
  const mf = cfg.maskFreq;
  const rawMaskH = fbm3DSigned(dx * mf + 5.2, dy * mf + 1.3, dz * mf + 7.9, cfg.seed + 503, 2, 2.0, 0.5);
  const rawMaskM = fbm3DSigned(px * mf * 1.1 - 3.4, py * mf * 1.1 + 4.1, pz * mf * 1.1 - 2.6, cfg.seed + 613, 2, 2.0, 0.5);
  const highlandMask = smoothstep(cfg.highlandEdge0, cfg.highlandEdge1, rawMaskH);
  const mountainMask = smoothstep(cfg.mountainEdge0, cfg.mountainEdge1, rawMaskM);

  // PART A.1: Plains layer (amp = wavelength * plainsSlopeFactor)
  const plainsWavelength = 1.0 / cfg.plainsFreq;
  const pBase = fbm3DSigned(px * cfg.plainsFreq, py * cfg.plainsFreq, pz * cfg.plainsFreq, cfg.seed + 101, cfg.plainsOctaves, cfg.lacunarity, cfg.gain);
  let pDetail = 0.0;
  if (cfg.detailFreq < maxFreq) {
    pDetail = fbm3DSigned(px * cfg.detailFreq, py * cfg.detailFreq, pz * cfg.detailFreq, cfg.seed + 907, cfg.detailOctaves, cfg.lacunarity, cfg.gain);
  }
  const plainsH = (pBase + pDetail * 0.25) * (plainsWavelength * cfg.plainsSlopeFactor);

  // Hills layer (billow/rounded noise, amp = wavelength * hillSlopeFactor)
  let hillSum = 0.0;
  let hFreq = cfg.hillFreq;
  let hDx = 0.0, hDy = 0.0, hDz = 0.0;
  for (let i = 0; i < cfg.hillOctaves; i++) {
    if (hFreq > maxFreq) break;
    const wl = 1.0 / hFreq;
    const amp = wl * cfg.hillSlopeFactor;
    const [v, gx, gy, gz] = gradNoise3DWithDeriv(px * hFreq, py * hFreq, pz * hFreq, cfg.seed + 1400 + i * 977);
    const sgn = v >= 0 ? 1.0 : -1.0;
    const sSq = hDx * hDx + hDy * hDy + hDz * hDz;
    const eAmp = amp / (1.0 + cfg.erosionK * 0.5 * sSq);
    hillSum += Math.sqrt(v * v + 0.015) * eAmp;
    hDx += gx * sgn * eAmp * 0.7;
    hDy += gy * sgn * eAmp * 0.7;
    hDz += gz * sgn * eAmp * 0.7;
    hFreq *= cfg.lacunarity;
  }
  const hillH = hillSum * highlandMask;

  // PART A.2 & A.3: Mountain ranges — smooth-abs rounded ridged noise, power 1.3, weight cap 0.8,
  // analytic derivative fake erosion, broad base profile (mask^1.5 * ridged)
  let ridgeSum = 0.0;
  let rNorm = 0.0;
  let rFreq = cfg.mountainFreq;
  let weight = 1.0;
  let rDx = 0.0, rDy = 0.0, rDz = 0.0;
  let ridgeRawNorm = 0.0;
  if (cfg.mountainSlopeFactor > 0.001 && mountainMask > 0.001) {
    const baseWl = 1.0 / cfg.mountainFreq;
    for (let i = 0; i < cfg.mountainOctaves; i++) {
      if (rFreq > maxFreq) break;
      const wl = 1.0 / rFreq;
      const amp = wl * cfg.mountainSlopeFactor;
      const [v, gx, gy, gz] = gradNoise3DWithDeriv(px * rFreq, py * rFreq, pz * rFreq, cfg.seed + 2400 + i * 1013);
      // Smooth abs sqrt(n^2 + 0.02) -> rounded crests instead of needle spikes!
      const sAbs = Math.sqrt(v * v + cfg.ridgeSmoothEps);
      const baseRidge = Math.max(0.0, 1.0 - sAbs);
      const shaped = Math.pow(baseRidge, cfg.ridgePower) * weight;
      weight = Math.min(cfg.ridgeWeightCap, Math.max(0.0, shaped * 1.4));

      const slopeSq = rDx * rDx + rDy * rDy + rDz * rDz;
      const eAmp = amp / (1.0 + cfg.erosionK * slopeSq);
      ridgeSum += shaped * eAmp;
      rNorm += amp;
      if (i === 0) ridgeRawNorm = shaped;

      const dFactor = -cfg.ridgePower * Math.pow(Math.max(1e-4, baseRidge), cfg.ridgePower - 1.0) * (v / sAbs) * eAmp * 0.5;
      rDx += gx * dFactor;
      rDy += gy * dFactor;
      rDz += gz * dFactor;
      rFreq *= cfg.lacunarity;
    }
    if (rNorm > 1e-6) {
      ridgeSum = (ridgeSum / rNorm) * (baseWl * cfg.mountainSlopeFactor * 2.85);
    }
  }
  const maskBase = Math.pow(mountainMask, 1.5);
  const mountainH = maskBase * ridgeSum;

  // PART A.6: Talus skirt concave apron flaring smoothly into plains via smooth-max
  const baseTerrain = plainsH + hillH;
  let h = baseTerrain + smax(0.0, mountainH, cfg.talusBlend) - cfg.talusBlend * 0.25;

  // Ice worlds get crisp fractured crevasses & moderate serac ridges
  if (cfg.kind === "ice") {
    const crack = Math.abs(fbm3DSigned(px * 9.5, py * 9.5, pz * 9.5, cfg.seed + 733, 2));
    if (crack < 0.06) h -= (0.06 - crack) * 0.14;
  }

  // PART B: Multi-scale Mars-style simple & complex craters (big first)
  const cr = sampleCraters3D(cfg, dx, dy, dz, vertexSpacing);
  h += cr.delta;

  const valleyAO = clamp01(cr.floorEdgeAO * 0.72 + cr.floorMask * 0.28 + (0.02 - h) * 3.5);
  return {
    height: h + cfg.baseOffset,
    craterFloor: cr.floorMask,
    craterRim: cr.rimMask,
    craterWall: cr.wallMask,
    ejectaRay: cr.ejectaRayMask,
    ridgeMask: clamp01(ridgeRawNorm * maskBase * 1.4),
    mountainMask: maskBase,
    valleyAO,
  };
}

/**
 * Pure deterministic terrain evaluation WITH PART A.4 smooth slope limiter.
 * Estimates slope via finite differences and softly compresses steepness above
 * maxSlope (default ~35°, with small seeded cliff patches up to 55°).
 */
function applyBlastCraters(cfg, dx, dy, dz, info) {
  if (!cfg.blastCraters || cfg.blastCraters.length === 0) return info;
  let bMask = 0.0;
  let bRim = 0.0;
  for (let i = 0; i < cfg.blastCraters.length; i++) {
    const bc = cfg.blastCraters[i];
    const dot = dx * bc.dx + dy * bc.dy + dz * bc.dz;
    const maxAng = bc.r * 2.15;
    if (dot < Math.cos(maxAng)) continue;
    const ang = Math.acos(Math.max(-1.0, Math.min(1.0, dot)));
    const d = ang / bc.r;
    if (d < 1.0) {
      const bowl = 1.0 - d * d;
      const flatFloor = Math.min(1.0, bowl * 1.45);
      info.height -= bc.depth * (flatFloor * flatFloor);
      bMask = Math.max(bMask, Math.min(1.0, (1.0 - d) * 2.2));
    } else if (d < 2.1) {
      const t = (d - 1.0) / 1.1;
      const rim = Math.exp(-Math.pow((d - 1.06) / 0.24, 2.0)) * (1.0 - t * 0.5);
      info.height += bc.rimH * rim;
      bRim = Math.max(bRim, rim * 0.9);
    }
    if (d >= 0.85 && d < 1.45) {
      const rBump = Math.exp(-Math.pow((d - 1.02) / 0.16, 2.0));
      info.height += bc.rimH * 0.45 * rBump;
    }
  }
  if (bMask > 0.0) info.blastMask = bMask;
  if (bRim > 0.0) info.blastRim = bRim;
  return info;
}

export function sampleTerrainInfo(cfg, nx, ny, nz, vertexSpacing = 0.0) {
  const len = Math.hypot(nx, ny, nz) || 1.0;
  const dx = nx / len, dy = ny / len, dz = nz / len;

  const info = _sampleRawInfo(cfg, dx, dy, dz, vertexSpacing);
  if (cfg.isGas || info.craterWall > 0.04 || info.craterRim > 0.04) return applyBlastCraters(cfg, dx, dy, dz, info);

  // Soft slope limiter (Part A.4): allow small local cliff patches up to 55 deg
  const eps = 0.008;
  const hx = _sampleRawInfo(cfg, dx + eps, dy, dz, vertexSpacing).height - info.height;
  const hz = _sampleRawInfo(cfg, dx, dy, dz + eps, vertexSpacing).height - info.height;
  const rawSlope = Math.hypot(hx, hz) / eps;

  const patchRoll = fbm3DSigned(dx * 5.0, dy * 5.0, dz * 5.0, cfg.seed + 887, 2);
  const localMaxDeg = lerp(cfg.maxSlopeDeg, cfg.localCliffDeg, smoothstep(0.18, 0.42, patchRoll));
  const maxTan = Math.tan((localMaxDeg * Math.PI) / 180.0);

  if (rawSlope > maxTan * 0.75) {
    // True smooth tanh soft-knee compression toward local neighborhood mean (zero kinks!)
    const hxm = _sampleRawInfo(cfg, dx - eps, dy, dz, vertexSpacing).height;
    const hzm = _sampleRawInfo(cfg, dx, dy, dz - eps, vertexSpacing).height;
    const localMean = 0.25 * (info.height + hx + info.height + hz + hxm + hzm);
    const excess = (rawSlope - maxTan * 0.75) / (maxTan * cfg.slopeLimitSoftness);
    const compressed = maxTan * (0.75 + cfg.slopeLimitSoftness * Math.tanh(excess));
    const ratio = compressed / Math.max(1e-5, rawSlope);
    info.height = lerp(localMean, info.height, ratio);
  }

  return applyBlastCraters(cfg, dx, dy, dz, info);
}

export function sampleTerrainHeight(cfg, nx, ny, nz, vertexSpacing = 0.0) {
  return sampleTerrainInfo(cfg, nx, ny, nz, vertexSpacing).height;
}

/**
 * PART B + Phase 4 Coloring:
 * - Rim & fresh ejecta: lighter & slightly warmer
 * - Crater floor: distinct darker/smoother albedo
 * - Crater wall: darker vertical streaks running down slope
 * - Radial ejecta rays: faint lighter streaks
 * - Fake AO darkening crater floor edges & wall base
 */
export function sampleTerrainColor(cfg, pal, nx, ny, nz, info, slope) {
  const h = info.height;
  if (cfg.isGas) {
    const t = clamp01(h * 0.95 + 0.52);
    const bandRgb = t < 0.35
      ? lerpRgb(pal[0], pal[1], t / 0.35)
      : (t < 0.72 ? lerpRgb(pal[1], pal[2], (t - 0.35) / 0.37) : lerpRgb(pal[2], pal[3], (t - 0.72) / 0.28));
    const swirl = fbm3DSigned(nx * 5.0, ny * 5.0, nz * 5.0, cfg.seed + 619, 2);
    const tinted = lerpRgb(bandRgb, swirl > 0 ? pal[3] : pal[0], Math.abs(swirl) * 0.24);
    const ao = 1.0 - info.valleyAO * 0.36;
    if (info.blastMask > 0.01) {
    const bm = clamp01(info.blastMask);
    const dirt = cfg.isEarth ? [0.34, 0.23, 0.13] : [0.08, 0.065, 0.055];
    const deep = cfg.isEarth ? [0.20, 0.13, 0.075] : [0.32, 0.10, 0.02];
    rgb = lerpRgb(rgb, dirt, cfg.isEarth ? Math.min(1.0, bm * 1.65) : bm * 0.88);
    if (bm > 0.65) {
      rgb = lerpRgb(rgb, deep, (bm - 0.65) * (cfg.isEarth ? 2.1 : 1.6));
    }
  }
  if (info.blastRim > 0.02) {
    const rimCol = cfg.isEarth ? [0.46, 0.34, 0.22] : [0.16, 0.13, 0.10];
    rgb = lerpRgb(rgb, rimCol, clamp01(info.blastRim) * (cfg.isEarth ? 0.85 : 0.65));
  }
  return [tinted[0] * ao, tinted[1] * ao, tinted[2] * ao];
  }

  const t = clamp01((h + 0.04) / 0.30);
  let rgb;

  if (cfg.kind === "oceanic") {
    if (h < 0.0) {
      rgb = pal[0];
    } else if (slope > 0.22) {
      rgb = lerpRgb([0.34, 0.31, 0.27], pal[2], 0.28);
    } else if (t < 0.62) {
      rgb = lerpRgb(pal[1], pal[2], t / 0.62);
    } else {
      rgb = lerpRgb(pal[2], pal[3], (t - 0.62) / 0.38);
    }
  } else if (cfg.kind === "ice") {
    rgb = t < 0.35
      ? lerpRgb(pal[0], pal[1], t / 0.35)
      : (t < 0.72 ? lerpRgb(pal[1], pal[2], (t - 0.35) / 0.37) : lerpRgb(pal[2], pal[3], (t - 0.72) / 0.28));
    if (slope > 0.14) rgb = lerpRgb(rgb, pal[0], clamp01((slope - 0.14) * 2.5) * 0.76);
    if (info.ridgeMask > 0.02) rgb = lerpRgb(rgb, [0.95, 0.98, 1.0], info.ridgeMask * 0.55);
  } else if (cfg.kind === "volcanic") {
    rgb = t < 0.45 ? lerpRgb(pal[0], pal[1], t / 0.45) : lerpRgb(pal[1], pal[2], (t - 0.45) / 0.55);
    if (Math.abs(fbm3DSigned(nx * 14.0, ny * 14.0, nz * 14.0, cfg.seed + 411, 2)) < 0.08 && h < 0.02) {
      rgb = lerpRgb(rgb, pal[3], 0.85);
    }
  } else {
    rgb = t < 0.40 ? lerpRgb(pal[1], pal[2], t / 0.40) : lerpRgb(pal[2], pal[3], (t - 0.40) / 0.60);
    const patch = fbm3DSigned(nx * cfg.colorPatchFreq, ny * cfg.colorPatchFreq, nz * cfg.colorPatchFreq, cfg.seed + 881, 2);
    rgb = lerpRgb(rgb, patch > 0 ? pal[3] : pal[0], Math.abs(patch) * cfg.dustColorBlend);
    if (slope > 0.14) rgb = lerpRgb(rgb, pal[0], clamp01((slope - 0.14) * 2.2) * 0.70);
  }

  // Crater walls: dramatic vertical dust/rust gully streaks matching Mars reference photo
  if (info.craterWall > 0.02) {
    const streak = fbm3DSigned(nx * 28.0, ny * 28.0, nz * 28.0, cfg.seed + 1777, 2);
    const paleDust = [Math.min(1, pal[3][0] * 1.12), Math.min(1, pal[3][1] * 1.08), Math.min(1, pal[3][2] * 1.04)];
    const darkRust = [pal[0][0] * 0.58, pal[0][1] * 0.46, pal[0][2] * 0.38];
    const wallCol = streak > 0.08 ? lerpRgb(rgb, paleDust, 0.58) : lerpRgb(rgb, darkRust, 0.68);
    rgb = lerpRgb(rgb, wallCol, info.craterWall * 0.78);
  }
  // Crater floor: distinct darker/smoother basin floor
  if (info.craterFloor > 0.02) {
    rgb = lerpRgb(rgb, [pal[0][0] * 0.82, pal[0][1] * 0.76, pal[0][2] * 0.72], info.craterFloor * 0.52);
  }
  // Crater rim & fresh ejecta: crisp bright pale-warm ring
  const warmLight = [Math.min(1, pal[3][0] * 1.10), Math.min(1, pal[3][1] * 1.06), pal[3][2] * 0.98];
  if (info.craterRim > 0.02) {
    rgb = lerpRgb(rgb, warmLight, info.craterRim * 0.68);
  }
  if (info.ejectaRay > 0.02) {
    rgb = lerpRgb(rgb, warmLight, info.ejectaRay * 0.30);
  }
  // White alpine / frost-capped mountain peaks (organic noisy snowline!)
  if (cfg.kind !== "volcanic" && !cfg.isGas) {
    const snowNoise = fbm3DSigned(nx * 14.0, ny * 14.0, nz * 14.0, cfg.seed + 1999, 2) * 0.14;
    const elevSnow = smoothstep(0.84, 0.98, t + snowNoise * 0.55);
    const peakSnow = smoothstep(0.58, 0.82, info.ridgeMask + snowNoise * 0.45);
    const snowAmt = Math.max(elevSnow, peakSnow) * (slope < 0.42 ? 1.0 : 0.45);
    if (snowAmt > 0.01) {
      rgb = lerpRgb(rgb, [0.95, 0.96, 0.98], Math.min(0.95, snowAmt * 0.92));
    }
  }

  // Fake AO darkening crater floor edges & valley bottoms
  const ao = 1.0 - info.valleyAO * cfg.aoStrength;
  return [rgb[0] * ao, rgb[1] * ao, rgb[2] * ao];
}
