/**
 * terrain_core.js — Pure deterministic 3D sphere terrain engine for STELLAR ATLAS.
 *
 * RULES:
 * - Pure deterministic: height = f(config, nx, ny, nz). Zero Math.random().
 * - Shared by orbit view (exotics.js), ground walking (surface_mode.js),
 *   and the cube-sphere quadtree LOD worker (cube_sphere_lod.js).
 * - All tunables live inside the single config object from createTerrainConfig().
 *
 * Includes:
 * - Phase 1: 3D fBm, weighted ridged noise, billow noise, domain warping,
 *            smoothstep region masks, fake derivative erosion, fine plains detail.
 * - Phase 2: Multi-scale 3x3x3 seeded grid craters with power-law sizes,
 *            flat-floor bowl, rim ring, d^-3 ejecta, central peak (large),
 *            age softening, and smooth overlap blending.
 * - Phase 4: Deterministic height/slope/crater/patch coloring + fake AO.
 * - Phase 5: Optional `vertexSpacing` octave clamping to eliminate shimmering.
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

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerpRgb(a, b, t) {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

// Smooth minimum / maximum blend for natural overlapping craters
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

function hash3Signed(ix, iy, iz, seed) {
  return (hash3U32(ix, iy, iz, seed) / 2147483648.0) - 1.0;
}

/**
 * 3D trilinear value noise with exact analytical derivatives.
 * Returns [value in [-1, 1], dVal/dx, dVal/dy, dVal/dz].
 */
export function valueNoise3DWithDeriv(x, y, z, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;

  const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
  const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
  const uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0);
  const dux = 30.0 * fx * fx * (fx * (fx - 2.0) + 1.0);
  const duy = 30.0 * fy * fy * (fy * (fy - 2.0) + 1.0);
  const duz = 30.0 * fz * fz * (fz * (fz - 2.0) + 1.0);

  const a = hash3Signed(ix, iy, iz, seed);
  const b = hash3Signed(ix + 1, iy, iz, seed);
  const c = hash3Signed(ix, iy + 1, iz, seed);
  const d = hash3Signed(ix + 1, iy + 1, iz, seed);
  const e = hash3Signed(ix, iy, iz + 1, seed);
  const f = hash3Signed(ix + 1, iy, iz + 1, seed);
  const g = hash3Signed(ix, iy + 1, iz + 1, seed);
  const h = hash3Signed(ix + 1, iy + 1, iz + 1, seed);

  const k0 = a;
  const k1 = b - a;
  const k2 = c - a;
  const k3 = e - a;
  const k4 = a - b - c + d;
  const k5 = a - c - e + g;
  const k6 = a - b - e + f;
  const k7 = -a + b + c - d + e - f - g + h;

  const val = k0 + k1 * ux + k2 * uy + k3 * uz + k4 * ux * uy + k5 * uy * uz + k6 * uz * ux + k7 * ux * uy * uz;
  const dx = dux * (k1 + k4 * uy + k6 * uz + k7 * uy * uz);
  const dy = duy * (k2 + k5 * uz + k4 * ux + k7 * uz * ux);
  const dz = duz * (k3 + k6 * ux + k5 * uy + k7 * ux * uy);

  return [val, dx, dy, dz];
}

export function fbm3DSigned(x, y, z, seed, octaves = 4, lacunarity = 2.0, gain = 0.5) {
  let sum = 0.0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    const [v] = valueNoise3DWithDeriv(x * freq, y * freq, z * freq, seed + i * 1013);
    sum += v * amp;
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
  const rng = mulberry32(seed + 7777);

  // Deterministic terrain archetype so every planet has distinct personality
  // (not every world has mountains!)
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
    if (archRoll < 0.20) archetype = "flat_plains";
    else if (archRoll < 0.45) archetype = "cratered_plains";
    else if (archRoll < 0.75) archetype = "rolling_hills";
    else archetype = "mountainous";
  }

  const isVeryHilly = archetype === "rolling_hills" || archetype === "mountainous" || archetype === "glacial_ridges";

  // Base crater density (Moon, Mercury, and cratered_plains are packed with small/medium/big craters)
  let craterDensity = 0.0;
  if (!isGas) {
    if (isMoon) craterDensity = 1.0;
    else if (isMercury) craterDensity = 0.94;
    else if (isEarth) craterDensity = 0.05;
    else if (archetype === "cratered_plains") craterDensity = 0.85 + rng() * 0.15;
    else if (archetype === "flat_plains") craterDensity = 0.25 + rng() * 0.45;
    else if (archetype === "glacial_ridges") craterDensity = 0.18 + rng() * 0.30;
    else {
      const base = profile.craterDensity ?? 0.45;
      craterDensity = clamp01(Math.max(base, 0.28 + rng() * 0.62));
    }
  }

  // Per-archetype amplitude & mask shaping
  let surfaceAmp = 72.0;
  let plainsAmp = 0.08;
  let highlandAmp = 0.26;
  let mountainAmp = 0.0;
  let highlandEdge0 = -0.15, highlandEdge1 = 0.18;
  let mountainEdge0 = 0.95, mountainEdge1 = 1.20; // disabled by default unless mountainous!

  if (archetype === "gas_storm") {
    surfaceAmp = 34.0; // bold billowing cloud canyons & storm swells
  } else if (archetype === "flat_plains") {
    surfaceAmp = 44.0;
    plainsAmp = 0.09;
    highlandAmp = 0.06;
    mountainAmp = 0.0;
  } else if (archetype === "cratered_plains") {
    surfaceAmp = 64.0;
    plainsAmp = 0.08;
    highlandAmp = 0.14;
    mountainAmp = 0.0; // NO mountains on Moon / Mercury / cratered worlds — pure craters!
    highlandEdge0 = -0.20; highlandEdge1 = 0.25;
  } else if (archetype === "rolling_hills") {
    surfaceAmp = 82.0;
    plainsAmp = 0.12;
    highlandAmp = 0.48;
    mountainAmp = 0.0; // soft rolling billow hills & craters, no jagged peaks
    highlandEdge0 = -0.35; highlandEdge1 = 0.05;
  } else if (archetype === "glacial_ridges") {
    surfaceAmp = 96.0;
    plainsAmp = 0.10;
    highlandAmp = 0.38;
    mountainAmp = 0.92;
    highlandEdge0 = -0.28; highlandEdge1 = 0.08;
    mountainEdge0 = -0.02; mountainEdge1 = 0.26;
  } else if (archetype === "oceanic_mixed") {
    surfaceAmp = 92.0;
    plainsAmp = 0.09;
    highlandAmp = 0.34;
    mountainAmp = 1.05;
    highlandEdge0 = -0.18; highlandEdge1 = 0.12;
    mountainEdge0 = 0.04; mountainEdge1 = 0.28;
  } else {
    // mountainous
    surfaceAmp = 126.0;
    plainsAmp = 0.12;
    highlandAmp = 0.48;
    mountainAmp = 1.25;
    highlandEdge0 = -0.32; highlandEdge1 = 0.02;
    mountainEdge0 = -0.06; mountainEdge1 = 0.20;
  }

  return {
    seed,
    kind,
    archetype,
    isGas,
    isEarth,
    isMoon,
    isMercury,
    isVeryHilly,

    // Orbit displacement scale (normalized fraction of planet radius)
    orbitAmp: isGas ? 0.0 : (profile.terrainAmp ?? (kind === "oceanic" ? 0.026 : 0.036)),
    // Ground-view vertical scale in meters when walking on the surface
    surfaceAmp,
    // Angular radius (radians on unit sphere) mapped across walking patch
    surfacePatchRadiusRad: isGas ? 0.32 : 0.62,

    // Phase 1: Fractal noise & layers
    lacunarity: 2.0,
    gain: 0.5,
    warpFreq: 1.85 + rng() * 0.85,
    warpAmp: isGas ? 0.42 : (0.36 + rng() * 0.14),

    // Region masks tuned to signed fBm distribution (~[-0.45, +0.45])
    maskFreq: 2.2 + rng() * 0.8,
    highlandEdge0,
    highlandEdge1,
    mountainEdge0,
    mountainEdge1,

    plainsFreq: 4.0 + rng() * 1.4,
    billowFreq: 3.4 + rng() * 1.2,
    ridgeFreq: kind === "ice" ? (5.2 + rng() * 1.8) : (4.2 + rng() * 1.6),
    detailFreq: 18.0 + rng() * 6.0,

    plainsAmp,
    plainsDetailAmp: archetype === "flat_plains" ? 0.055 : 0.04,
    highlandAmp,
    mountainAmp,

    billowOctaves: 4,
    ridgeOctaves: 5,
    detailOctaves: 3,

    erosionK: 0.70 + rng() * 0.60,
    // Oceanic worlds (like Earth) sit so continents & coasts both show nicely
    baseOffset: kind === "oceanic" ? -0.08 : 0.0,

    // Phase 2: Multi-scale 3x3x3 grid craters (dimensionless on unit sphere)
    craterDensity,
    craterBlendK: 0.05,
    craterDepthRatioMin: archetype === "cratered_plains" ? 0.14 : 0.12,
    craterDepthRatioMax: archetype === "cratered_plains" ? 0.22 : 0.20,
    craterHeightScale: archetype === "cratered_plains" ? 8.2 : 6.8,
    craterRimWidth: 0.15,
    craterEjectaFactor: 0.40,
    craterPeakWidth: 0.12,
    craterLargeThreshold: 0.075,
    craterScales: isGas ? [] : [
      // Large basins / massive Barringer-style craters
      { gridFreq: 3.0,  spawnProb: craterDensity * 0.58, minRadFrac: 0.26, maxRadFrac: 0.52, seedOff: 3101 },
      // Medium craters
      { gridFreq: 7.5,  spawnProb: craterDensity * 0.75, minRadFrac: 0.24, maxRadFrac: 0.48, seedOff: 4201 },
      // Small dense craters (lots on Moon, Mercury & cratered_plains)
      { gridFreq: 16.0, spawnProb: craterDensity * 0.90, minRadFrac: 0.22, maxRadFrac: 0.44, seedOff: 5301 },
    ],

    // Phase 3: Rock instancing density per terrain type
    rockDensity: isGas ? 0.0 : (kind === "oceanic" ? 0.42 : (kind === "ice" ? 0.62 : 0.90)),

    // Phase 4: Color variation patch frequency & AO strength
    colorPatchFreq: 2.2 + rng() * 1.4,
    aoStrength: 0.42,
    dustColorBlend: 0.18,
  };
}

/**
 * Evaluate Phase 2 multi-scale 3x3x3 grid craters on the unit sphere.
 * Returns { delta, floorMask, rimMask }.
 * Optional `minRadius` skips crater grids smaller than vertex spacing (Phase 5 LOD).
 */
export function sampleCraters3D(cfg, dx, dy, dz, minRadius = 0.0) {
  if (!cfg.craterScales || cfg.craterScales.length === 0 || cfg.craterDensity <= 0.001) {
    return { delta: 0.0, floorMask: 0.0, rimMask: 0.0 };
  }

  let bowlAccum = 0.0;
  let rimAccum = 0.0;
  let ejectaAccum = 0.0;
  let floorMask = 0.0;
  let rimMask = 0.0;

  for (let s = 0; s < cfg.craterScales.length; s++) {
    const sc = cfg.craterScales[s];
    const cellSize = 1.0 / sc.gridFreq;
    if (cellSize * sc.maxRadFrac < minRadius * 1.15) continue;
    if (sc.spawnProb <= 0.005) continue;

    const gx = dx * sc.gridFreq;
    const gy = dy * sc.gridFreq;
    const gz = dz * sc.gridFreq;
    const ix0 = Math.floor(gx);
    const iy0 = Math.floor(gy);
    const iz0 = Math.floor(gz);
    const scaleSeed = cfg.seed + sc.seedOff;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cx = ix0 + ox;
          const cy = iy0 + oy;
          const cz = iz0 + oz;

          // Does a crater exist in this cell?
          const existsRoll = hash3Unit(cx, cy, cz, scaleSeed);
          if (existsRoll > sc.spawnProb) continue;

          // Jittered center projected onto unit sphere
          const jx = cx + 0.15 + hash3Unit(cx, cy, cz, scaleSeed + 17) * 0.70;
          const jy = cy + 0.15 + hash3Unit(cx, cy, cz, scaleSeed + 31) * 0.70;
          const jz = cz + 0.15 + hash3Unit(cx, cy, cz, scaleSeed + 47) * 0.70;
          const clen = Math.hypot(jx, jy, jz) || 1.0;
          const cnx = jx / clen;
          const cny = jy / clen;
          const cnz = jz / clen;

          // Power-law radius distribution (many small, few huge)
          const rRoll = hash3Unit(cx, cy, cz, scaleSeed + 73);
          const rFrac = sc.minRadFrac + (sc.maxRadFrac - sc.minRadFrac) * Math.pow(rRoll, 2.2);
          const radius = rFrac * cellSize;
          if (radius < minRadius * 0.65) continue;

          // Fast chord-distance rejection
          const ddx = dx - cnx;
          const ddy = dy - cny;
          const ddz = dz - cnz;
          const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
          const maxInflu = radius * 2.4;
          if (distSq > maxInflu * maxInflu) continue;

          const dist = Math.sqrt(distSq);
          const d = dist / radius;

          // Age in [0 = fresh sharp, 1 = old softened/shallow]
          const age = hash3Unit(cx, cy, cz, scaleSeed + 97);
          const ageDepthMul = 1.0 - age * 0.58;
          const ageRimMul = 1.0 - age * 0.65;
          const rimWidth = cfg.craterRimWidth + age * 0.14;

          // Depth scales with radius (0.10 to 0.20 of radius)
          const depthRatio = cfg.craterDepthRatioMin +
            hash3Unit(cx, cy, cz, scaleSeed + 127) * (cfg.craterDepthRatioMax - cfg.craterDepthRatioMin);
          const depth = radius * depthRatio * ageDepthMul * cfg.craterHeightScale;
          const rimH = depth * 0.42 * ageRimMul;

          // Bowl with flat floor (d < 1)
          let localBowl = 0.0;
          if (d < 1.0) {
            localBowl = Math.max(-depth * (1.0 - d * d), -depth * 0.6);
            // Large craters only: central peak
            if (radius >= cfg.craterLargeThreshold) {
              const peakH = depth * 0.36 * (1.0 - age * 0.5);
              localBowl += peakH * Math.exp(-Math.pow(d / cfg.craterPeakWidth, 2.0));
            }
            floorMask = Math.max(floorMask, smoothstep(0.95, 0.45, d) * (1.0 - age * 0.4));
          }

          // Raised rim ring around d = 1
          const localRim = rimH * Math.exp(-Math.pow((d - 1.0) / rimWidth, 2.0));
          rimMask = Math.max(rimMask, Math.exp(-Math.pow((d - 1.0) / (rimWidth * 1.1), 2.0)) * ageRimMul);

          // Fading ejecta blanket (d > 1)
          let localEjecta = 0.0;
          if (d > 1.0) {
            localEjecta = rimH * cfg.craterEjectaFactor * Math.pow(d, -3.0);
          }

          // Smooth blending for overlapping craters (not plain addition!)
          bowlAccum = smin(bowlAccum, localBowl, cfg.craterBlendK);
          rimAccum = smax(rimAccum, localRim, cfg.craterBlendK * 0.6);
          ejectaAccum = smax(ejectaAccum, localEjecta, cfg.craterBlendK * 0.5);
        }
      }
    }
  }

  return {
    delta: bowlAccum + rimAccum + ejectaAccum,
    floorMask: clamp01(floorMask),
    rimMask: clamp01(rimMask),
  };
}

/**
 * Pure deterministic terrain evaluation returning height + metadata for coloring & AO.
 * Optional `vertexSpacing` (in unit-sphere radians) skips noise/crater octaves
 * finer than the mesh spacing to prevent shimmering at low LOD (Phase 5).
 */
export function sampleTerrainInfo(cfg, nx, ny, nz, vertexSpacing = 0.0) {
  const len = Math.hypot(nx, ny, nz) || 1.0;
  const dx = nx / len;
  const dy = ny / len;
  const dz = nz / len;

  if (cfg.isGas) {
    // Dramatic swirling storm bands + billowing anvil cloud domes + deep vortex troughs
    const wf = cfg.warpFreq;
    const wx = fbm3DSigned(dx * wf + 1.7, dy * wf + 9.2, dz * wf + 3.1, cfg.seed + 211, 3);
    const wz = fbm3DSigned(dx * wf + 4.1, dy * wf + 6.5, dz * wf + 1.3, cfg.seed + 419, 3);
    const band = Math.sin((dz + wz * 0.35) * 10.5 + wx * 2.4) * 0.32;
    const billows = Math.abs(fbm3DSigned((dx + wx * 0.38) * 4.5, dy * 4.5, (dz + wz * 0.38) * 4.5, cfg.seed + 71, 4)) * 1.15;
    const gusts = fbm3DSigned((dx + wz * 0.25) * 12.0, dy * 12.0, (dz + wx * 0.25) * 12.0, cfg.seed + 911, 2) * 0.22;
    const h = band + billows + gusts - 0.35;
    const stormAO = clamp01(0.35 - h * 0.85);
    return { height: h, craterFloor: 0.0, craterRim: 0.0, ridgeMask: clamp01(billows * 0.8), mountainMask: 0.0, valleyAO: stormAO };
  }

  // Max frequency resolvable without shimmering (Nyquist guard for Phase 5)
  const maxFreq = vertexSpacing > 1e-6 ? 0.45 / vertexSpacing : 1e9;

  // --- Phase 1.4: Domain warping ---
  const wf = cfg.warpFreq;
  const wa = cfg.warpAmp;
  const wx = fbm3DSigned(dx * wf + 1.7, dy * wf + 9.2, dz * wf + 3.1, cfg.seed + 211, 2, cfg.lacunarity, cfg.gain);
  const wy = fbm3DSigned(dx * wf + 8.3, dy * wf + 2.8, dz * wf + 5.7, cfg.seed + 317, 2, cfg.lacunarity, cfg.gain);
  const wz = fbm3DSigned(dx * wf + 4.1, dy * wf + 6.5, dz * wf + 1.3, cfg.seed + 419, 2, cfg.lacunarity, cfg.gain);
  const px = dx + wa * wx;
  const py = dy + wa * wy;
  const pz = dz + wa * wz;

  // --- Phase 1.5: Region masks (very low-frequency noise via smoothstep) ---
  const mf = cfg.maskFreq;
  const rawMaskH = fbm3DSigned(dx * mf + 5.2, dy * mf + 1.3, dz * mf + 7.9, cfg.seed + 503, 2, 2.0, 0.5);
  const rawMaskM = fbm3DSigned(px * mf * 1.15 - 3.4, py * mf * 1.15 + 4.1, pz * mf * 1.15 - 2.6, cfg.seed + 613, 2, 2.0, 0.5);
  const highlandMask = smoothstep(cfg.highlandEdge0, cfg.highlandEdge1, rawMaskH);
  const mountainMask = smoothstep(cfg.mountainEdge0, cfg.mountainEdge1, rawMaskM);

  // --- Phase 1.1 & 1.7: Plains layer + fine octaves (clamped by maxFreq) ---
  const pBase = fbm3DSigned(px * cfg.plainsFreq, py * cfg.plainsFreq, pz * cfg.plainsFreq, cfg.seed + 101, 3, cfg.lacunarity, cfg.gain);
  let pDetail = 0.0;
  if (cfg.detailFreq < maxFreq) {
    let dSum = 0.0, dAmp = 0.5, dFreq = cfg.detailFreq, dNorm = 0.0;
    for (let i = 0; i < cfg.detailOctaves; i++) {
      if (dFreq > maxFreq) break;
      const [v] = valueNoise3DWithDeriv(px * dFreq, py * dFreq, pz * dFreq, cfg.seed + 907 + i * 1013);
      dSum += v * dAmp;
      dNorm += dAmp;
      dFreq *= cfg.lacunarity;
      dAmp *= cfg.gain;
    }
    pDetail = dNorm > 0 ? dSum / dNorm : 0.0;
  }
  const plainsH = pBase * cfg.plainsAmp + pDetail * cfg.plainsDetailAmp;

  // --- Phase 1.3: Billow / rounded noise ---
  let billowSum = 0.0, bAmp = 0.5, bFreq = cfg.billowFreq, bNorm = 0.0;
  let bDx = 0.0, bDy = 0.0, bDz = 0.0;
  for (let i = 0; i < cfg.billowOctaves; i++) {
    if (bFreq > maxFreq) break;
    const [v, gx, gy, gz] = valueNoise3DWithDeriv(px * bFreq, py * bFreq, pz * bFreq, cfg.seed + 1400 + i * 977);
    const sgn = v >= 0 ? 1.0 : -1.0;
    const erodedAmp = bAmp / (1.0 + cfg.erosionK * 0.45 * (bDx * bDx + bDy * bDy + bDz * bDz));
    billowSum += Math.abs(v) * erodedAmp;
    bNorm += bAmp;
    bDx += gx * sgn * erodedAmp * 0.6;
    bDy += gy * sgn * erodedAmp * 0.6;
    bDz += gz * sgn * erodedAmp * 0.6;
    bFreq *= cfg.lacunarity;
    bAmp *= cfg.gain;
  }
  const billowH = bNorm > 0 ? (billowSum / bNorm) * cfg.highlandAmp : 0.0;

  // --- Phase 1.2 & 1.6: Weighted ridged multifractal noise + fake erosion ---
  let ridgeSum = 0.0, rAmp = 0.5, rFreq = cfg.ridgeFreq, rNorm = 0.0;
  let weight = 1.0;
  let rDx = 0.0, rDy = 0.0, rDz = 0.0;
  for (let i = 0; i < cfg.ridgeOctaves; i++) {
    if (rFreq > maxFreq) break;
    const [v, gx, gy, gz] = valueNoise3DWithDeriv(px * rFreq, py * rFreq, pz * rFreq, cfg.seed + 2400 + i * 1013);
    const absV = Math.abs(v);
    let n = 1.0 - absV;
    n = n * n * weight;
    weight = clamp01(n * 2.0);
    const erodedAmp = rAmp / (1.0 + cfg.erosionK * (rDx * rDx + rDy * rDy + rDz * rDz));
    ridgeSum += n * erodedAmp;
    rNorm += rAmp;
    const dFactor = -2.0 * (1.0 - absV) * (v >= 0 ? 1.0 : -1.0) * erodedAmp * 0.5;
    rDx += gx * dFactor;
    rDy += gy * dFactor;
    rDz += gz * dFactor;
    rFreq *= cfg.lacunarity;
    rAmp *= cfg.gain;
  }
  const ridgeNorm = rNorm > 0 ? (ridgeSum / rNorm) : 0.0;
  const ridgeH = ridgeNorm * cfg.mountainAmp;

  // Blend terrain layers smoothly by region masks
  let h = plainsH;
  h = h * (1.0 - highlandMask) + (plainsH * 0.45 + billowH) * highlandMask;
  if (cfg.mountainAmp > 0.001) {
    h = h * (1.0 - mountainMask) + (billowH * 0.35 + ridgeH) * mountainMask;
  }
  // Ice worlds get dramatic fractured crevasses & jagged pressure ridges
  if (cfg.kind === "ice") {
    const crack = Math.abs(fbm3DSigned(px * 9.5, py * 9.5, pz * 9.5, cfg.seed + 733, 2));
    if (crack < 0.07) {
      h -= (0.07 - crack) * 2.1; // sharp glacial crevasse
    }
    h += ridgeNorm * 0.24; // crisp serac spines
  }

  // --- Phase 2: Multi-scale 3x3x3 grid craters (clamped by vertex spacing) ---
  const craterRes = sampleCraters3D(cfg, dx, dy, dz, vertexSpacing);
  h += craterRes.delta;

  // Valley bottom fake AO (darker in deep lows & crater floors)
  const valleyAO = clamp01((0.12 - h) * 1.4 + craterRes.floorMask * 0.65);

  return {
    height: h + cfg.baseOffset,
    craterFloor: craterRes.floorMask,
    craterRim: craterRes.rimMask,
    ridgeMask: clamp01(ridgeNorm * mountainMask * 1.3),
    mountainMask,
    valleyAO,
  };
}

/**
 * Convenience pure height getter for geometry builders & physics queries.
 */
export function sampleTerrainHeight(cfg, nx, ny, nz, vertexSpacing = 0.0) {
  return sampleTerrainInfo(cfg, nx, ny, nz, vertexSpacing).height;
}

/**
 * Phase 4: Deterministic vertex color from height, slope, low-freq color patches,
 * crater floors/rims, ridge tops, and fake ambient occlusion.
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
    return [tinted[0] * ao, tinted[1] * ao, tinted[2] * ao];
  }

  const t = clamp01((h + 0.16) / 0.92);
  let rgb;

  if (cfg.kind === "oceanic") {
    if (h < 0.005) {
      rgb = pal[0];
    } else if (slope > 0.28) {
      rgb = lerpRgb([0.34, 0.31, 0.27], pal[2], 0.30);
    } else if (t < 0.60) {
      rgb = lerpRgb(pal[1], pal[2], t / 0.60);
    } else {
      rgb = lerpRgb(pal[2], pal[3], (t - 0.60) / 0.40);
    }
  } else if (cfg.kind === "volcanic") {
    rgb = t < 0.45 ? lerpRgb(pal[0], pal[1], t / 0.45) : lerpRgb(pal[1], pal[2], (t - 0.45) / 0.55);
    const crack = Math.abs(fbm3DSigned(nx * 14.0, ny * 14.0, nz * 14.0, cfg.seed + 411, 2));
    if (crack < 0.08 && h < 0.08) rgb = lerpRgb(rgb, pal[3], 0.85);
  } else if (cfg.kind === "ice") {
    // Glacial personality: deep cobalt/teal crevasses -> translucent ice shelves -> frost ridges
    const t = clamp01((h + 0.14) / 0.85);
    rgb = t < 0.35
      ? lerpRgb(pal[0], pal[1], t / 0.35)
      : (t < 0.72 ? lerpRgb(pal[1], pal[2], (t - 0.35) / 0.37) : lerpRgb(pal[2], pal[3], (t - 0.72) / 0.28));
    if (slope > 0.14) rgb = lerpRgb(rgb, pal[0], clamp01((slope - 0.14) * 2.8) * 0.78);
    // Sharp white frost along jagged pressure ridges
    const frost = clamp01(info.ridgeMask * 0.75 + info.craterRim * 0.5);
    if (frost > 0.01) rgb = lerpRgb(rgb, [0.95, 0.98, 1.0], frost * 0.58);
    // Pressure cracks
    const crack = Math.abs(fbm3DSigned(nx * 16.0, ny * 16.0, nz * 16.0, cfg.seed + 733, 2));
    if (crack < 0.055) rgb = lerpRgb(rgb, [0.06, 0.16, 0.30], 0.65);
  } else {
    // Dust/sand on flat areas -> midrock -> bright ridge tops
    rgb = t < 0.38
      ? lerpRgb(pal[1], pal[2], t / 0.38)
      : lerpRgb(pal[2], pal[3], (t - 0.38) / 0.62);

    // Subtle low-frequency color variation patches across the sphere
    const patch = fbm3DSigned(nx * cfg.colorPatchFreq, ny * cfg.colorPatchFreq, nz * cfg.colorPatchFreq, cfg.seed + 881, 2);
    rgb = lerpRgb(rgb, patch > 0 ? pal[3] : pal[0], Math.abs(patch) * cfg.dustColorBlend);

    // Steep slopes = exposed darker rock
    if (slope > 0.14) {
      const rockT = clamp01((slope - 0.14) * 2.4);
      rgb = lerpRgb(rgb, pal[0], rockT * 0.72);
    }

    // Crater rims & ridge tops lighter (fresh exposed ejecta / highlights)
    const brightMask = clamp01(info.craterRim * 0.6 + info.ridgeMask * 0.45);
    if (brightMask > 0.01) {
      rgb = lerpRgb(rgb, pal[3], brightMask * 0.42);
    }

    // Crater floors darker
    if (info.craterFloor > 0.01) {
      rgb = lerpRgb(rgb, pal[0], info.craterFloor * 0.40);
    }
  }

  // Cheap fake ambient occlusion in crater floors & valley bottoms
  const ao = 1.0 - info.valleyAO * cfg.aoStrength;
  return [rgb[0] * ao, rgb[1] * ao, rgb[2] * ao];
}
