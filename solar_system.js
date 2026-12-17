/**
 * solar_system.js — 1-to-1 ES6 port of solar_system.py
 *
 * The fixed Solar System: real distances (km), real orbital periods and axial
 * tilts, procedural textures, GLSL surface/line shaders, and Three.js view.
 */

import * as THREE from "three";
import * as gen from "./generator.js";

export const ORBIT_DAYS_PER_SECOND = 0.008;
export const SPIN_VISUAL_FACTOR = 0.075;
export const SOLAR_VISIBILITY_RADIUS_KM = 5.0e12;
export const ORBIT_VISIBILITY_RADIUS_KM = 3.0e10;

export const SUN_RADIUS_KM = gen.R_SUN_KM * gen.DISPLAY_RADIUS_SCALE;
export const SUN_COLOR = [1.0, 0.86, 0.62];
export const SUN_INFO = "G2V main-sequence star  ·  696,340 km radius  ·  home star";

export const MOON_RADIUS_KM = 1_737.4 * gen.DISPLAY_RADIUS_SCALE;
export const MOON_ORBIT_KM = 384_400.0;
export const MOON_PERIOD_DAYS = 27.322;
export const MOON_PHASE0 = 1.15;
export const MOON_INFO = "Earth's natural satellite  ·  384,400 km from Earth";

const DEG2RAD = Math.PI / 180.0;
const TAU = Math.PI * 2.0;

// ---------------------------------------------------------------------------
// GLSL shaders
// ---------------------------------------------------------------------------
export const SURFACE_VERTEX_SHADER = `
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
`;

export const SURFACE_FRAGMENT_SHADER = `
  uniform sampler2D uTexture;
  uniform vec3 uColorScale;
  uniform vec3 uSunDir;
  uniform float uAmbient;
  uniform vec3 uCameraWorldPos;
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec4 base = texture2D(uTexture, vUv);
    float ndl = max(dot(normalize(vWorldNormal), normalize(uSunDir)), 0.0);
    float light = uAmbient + (1.0 - uAmbient) * pow(ndl, 0.72);
    vec3 viewDir = normalize(uCameraWorldPos - vWorldPos);
    float facing = abs(dot(normalize(vWorldNormal), viewDir));
    float rim = pow(1.0 - clamp(facing, 0.0, 1.0), 3.0) * 0.035;
    gl_FragColor = vec4(base.rgb * uColorScale * (light * 1.18 + rim), 1.0);
  }
`;

export const LINE_VERTEX_SHADER = `
  attribute vec4 color;
  varying vec4 vColor;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vColor = color;
  }
`;

export const LINE_FRAGMENT_SHADER = `
  varying vec4 vColor;
  void main() {
    gl_FragColor = vec4(vColor.rgb * vColor.a, 1.0);
  }
`;

export function makeSurfaceMaterial(texture, tint = [1, 1, 1], ambient = 0.12) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTexture: { value: texture },
      uColorScale: { value: new THREE.Vector3(tint[0], tint[1], tint[2]) },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uAmbient: { value: ambient },
      uCameraWorldPos: { value: new THREE.Vector3(0, 0, 0) },
    },
    vertexShader: SURFACE_VERTEX_SHADER,
    fragmentShader: SURFACE_FRAGMENT_SHADER,
  });
}

export function makeLineMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: LINE_VERTEX_SHADER,
    fragmentShader: LINE_FRAGMENT_SHADER,
  });
}

// ---------------------------------------------------------------------------
// Solar System data
// ---------------------------------------------------------------------------
function makeBody(
  key, name, texture, info,
  semiMajorKm, eccentricity, inclinationDeg, perihelionDeg,
  meanAnomaly0, periodDays, radiusTrueKm, axialTiltDeg, spinHours,
  extras = {}
) {
  const radiusKm = radiusTrueKm * gen.DISPLAY_RADIUS_SCALE;
  return {
    key, name, texture, info,
    semiMajorKm, eccentricity, inclinationDeg, perihelionDeg,
    meanAnomaly0, periodDays,
    radiusKm,
    displayRadiusKm: radiusKm,
    axialTiltDeg, spinHours,
    tint: extras.tint || [1.0, 1.0, 1.0],
    hasRing: Boolean(extras.hasRing),
    ringInner: extras.ringInner || 0.0,
    ringOuter: extras.ringOuter || 0.0,
  };
}

export const PLANETS = [
  makeBody("mercury", "Mercury", "mercury", "Rocky planet  ·  0.39 AU  ·  88 day year",
    57_909_000.0, 0.2056, 7.005, 29.1, 1.9, 87.969, 2_439.7, 0.03, 1407.6),
  makeBody("venus", "Venus", "venus", "Greenhouse world  ·  0.72 AU  ·  retrograde spin",
    108_210_000.0, 0.0068, 3.395, 54.9, 2.7, 224.701, 6_051.8, 177.4, 5832.5),
  makeBody("earth", "Earth", "earth", "Ocean world  ·  1.00 AU  ·  one moon",
    149_598_000.0, 0.0167, 0.0, 0.0, 0.0, 365.256, 6_371.0, 23.44, 23.934),
  makeBody("mars", "Mars", "mars", "Desert planet  ·  1.52 AU  ·  polar ice caps",
    227_956_000.0, 0.0934, 1.850, 286.5, 3.8, 686.980, 3_389.5, 25.19, 24.623),
  makeBody("jupiter", "Jupiter", "jupiter", "Gas giant  ·  5.20 AU  ·  Great Red Spot",
    778_479_000.0, 0.0489, 1.304, 273.9, 4.9, 4332.589, 69_911.0, 3.13, 9.925),
  makeBody("saturn", "Saturn", "saturn", "Ringed gas giant  ·  9.58 AU  ·  bright rings",
    1_432_041_000.0, 0.0565, 2.486, 339.4, 0.7, 10_759.22, 58_232.0, 26.73, 10.56,
    { hasRing: true, ringInner: 1.24, ringOuter: 2.28 }),
  makeBody("uranus", "Uranus", "uranus", "Ice giant  ·  19.2 AU  ·  98 degree tilt",
    2_867_043_000.0, 0.0457, 0.773, 96.7, 2.2, 30_685.4, 25_362.0, 97.77, -17.24),
  makeBody("neptune", "Neptune", "neptune", "Ice giant  ·  30.1 AU  ·  fastest winds",
    4_514_953_000.0, 0.0113, 1.770, 273.2, 5.1, 60_189.0, 24_622.0, 28.32, 16.11),
];

export const BODY_BY_KEY = Object.fromEntries(PLANETS.map((b) => [b.key, b]));

// ---------------------------------------------------------------------------
// Orbital mechanics
// ---------------------------------------------------------------------------
export function solveKepler(meanAnomaly, eccentricity) {
  let m = (((meanAnomaly + Math.PI) % TAU) + TAU) % TAU - Math.PI;
  let e = m + eccentricity * Math.sin(m);
  for (let i = 0; i < 6; i++) {
    const f = e - eccentricity * Math.sin(e) - m;
    const fp = 1.0 - eccentricity * Math.cos(e);
    e -= f / fp;
  }
  return e;
}

export function orbitalOffsetKm(body, simDays, meanAnomalyOverride = null) {
  const m0 = meanAnomalyOverride === null ? body.meanAnomaly0 : meanAnomalyOverride;
  const ma = m0 + (TAU * simDays) / body.periodDays;
  const eAnom = solveKepler(ma, body.eccentricity);
  const xp = body.semiMajorKm * (Math.cos(eAnom) - body.eccentricity);
  const zp = body.semiMajorKm * Math.sqrt(1.0 - body.eccentricity ** 2) * Math.sin(eAnom);
  const peri = body.perihelionDeg * DEG2RAD;
  const inc = body.inclinationDeg * DEG2RAD;
  const x1 = xp * Math.cos(peri) + zp * Math.sin(peri);
  const z1 = -xp * Math.sin(peri) + zp * Math.cos(peri);
  const y2 = -z1 * Math.sin(inc);
  const z2 = z1 * Math.cos(inc);
  return [x1, y2, z2];
}

export function orbitPathKm(body, segments = 180) {
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (TAU * i) / segments;
    pts.push(orbitalOffsetKm(body, 0.0, a));
  }
  return pts;
}

export function moonOffsetKm(simDays) {
  const angle = MOON_PHASE0 + (TAU * simDays) / MOON_PERIOD_DAYS;
  const inc = 5.145 * DEG2RAD;
  return [
    MOON_ORBIT_KM * Math.cos(angle),
    MOON_ORBIT_KM * Math.sin(inc) * Math.sin(angle),
    MOON_ORBIT_KM * Math.sin(angle) * Math.cos(inc),
  ];
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
export function makeRingGeometry(inner = 1.24, outer = 2.28, segments = 192) {
  const positions = new Float32Array((segments + 1) * 2 * 3);
  const uvs = new Float32Array((segments + 1) * 2 * 2);
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const angle = (TAU * i) / segments;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const vi = i * 2;
    positions[vi * 3] = inner * c;
    positions[vi * 3 + 1] = 0.0;
    positions[vi * 3 + 2] = inner * s;
    uvs[vi * 2] = 0.0;
    uvs[vi * 2 + 1] = 0.5;
    positions[(vi + 1) * 3] = outer * c;
    positions[(vi + 1) * 3 + 1] = 0.0;
    positions[(vi + 1) * 3 + 2] = outer * s;
    uvs[(vi + 1) * 2] = 1.0;
    uvs[(vi + 1) * 2 + 1] = 0.5;
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function makeOrbitGeometry(body, color, opacity = 0.13) {
  const path = orbitPathKm(body);
  const nVerts = (path.length - 1) * 2;
  const positions = new Float32Array(nVerts * 3);
  const colors = new Float32Array(nVerts * 4);
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const base = i * 2;
    positions[base * 3] = a[0]; positions[base * 3 + 1] = a[1]; positions[base * 3 + 2] = a[2];
    positions[(base + 1) * 3] = b[0]; positions[(base + 1) * 3 + 1] = b[1]; positions[(base + 1) * 3 + 2] = b[2];
    for (let k = 0; k < 2; k++) {
      colors[(base + k) * 4] = color[0];
      colors[(base + k) * 4 + 1] = color[1];
      colors[(base + k) * 4 + 2] = color[2];
      colors[(base + k) * 4 + 3] = opacity;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 4));
  return geo;
}

// ---------------------------------------------------------------------------
// Procedural runtime textures (1-to-1 port of solar_system.py fallback fBM)
// ---------------------------------------------------------------------------
const _TEX_CACHE = new Map();

function smooth(t) { return t * t * (3.0 - 2.0 * t); }

function makeTexNoise(w, h, cy, cx, rng) {
  const g = new Float32Array(cy * cx);
  for (let i = 0; i < g.length; i++) g[i] = rng.random();
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ys = ((y + 0.5) / h) * cy;
    const y0 = Math.floor(ys) % cy;
    const y1 = (y0 + 1) % cy;
    const fy = smooth(ys - Math.floor(ys));
    for (let x = 0; x < w; x++) {
      const xs = ((x + 0.5) / w) * cx;
      const x0 = Math.floor(xs) % cx;
      const x1 = (x0 + 1) % cx;
      const fx = smooth(xs - Math.floor(xs));
      const a = g[y0 * cx + x0] * (1 - fx) + g[y0 * cx + x1] * fx;
      const b = g[y1 * cx + x0] * (1 - fx) + g[y1 * cx + x1] * fx;
      out[y * w + x] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

function makeFbm(w, h, cy, cx, octaves, rng, gain = 0.5, ridged = false) {
  const total = new Float32Array(w * h);
  let norm = 0.0, amp = 1.0;
  for (let i = 0; i < octaves; i++) {
    const n = makeTexNoise(w, h, Math.max(1, Math.round(cy * 2 ** i)), Math.max(1, Math.round(cx * 2 ** i)), rng);
    for (let j = 0; j < total.length; j++) {
      const val = ridged ? 1.0 - Math.abs(n[j] * 2.0 - 1.0) : n[j];
      total[j] += val * amp;
    }
    norm += amp;
    amp *= gain;
  }
  for (let j = 0; j < total.length; j++) total[j] /= norm;
  return total;
}

function sampleRamp(t, stops) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i];
    const [p1, c1] = stops[i + 1];
    if (t >= p0 && t <= p1 + 1e-6) {
      const tt = Math.min(1, Math.max(0, (t - p0) / Math.max(1e-6, p1 - p0)));
      return [
        (c0[0] * (1 - tt) + c1[0] * tt) / 255.0,
        (c0[1] * (1 - tt) + c1[1] * tt) / 255.0,
        (c0[2] * (1 - tt) + c1[2] * tt) / 255.0,
      ];
    }
  }
  const last = stops[stops.length - 1][1];
  return [last[0] / 255.0, last[1] / 255.0, last[2] / 255.0];
}

function buildRgbaTexture(w, h, rgba) {
  const tex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function tex(name) {
  if (_TEX_CACHE.has(name)) return _TEX_CACHE.get(name);
  let result;
  if (name === "saturn_ring") {
    const rw = 512, rh = 32;
    const rgba = new Uint8Array(rw * rh * 4);
    for (let x = 0; x < rw; x++) {
      const rx = (x + 0.5) / rw;
      const edge = Math.min(1, rx / 0.03) * Math.min(1, (1 - rx) / 0.04);
      let prof = Math.min(1, Math.max(0.15,
        0.62 + 0.22 * Math.sin(rx * TAU * 23) + 0.14 * Math.sin(rx * TAU * 61 + 1.2) + 0.08 * Math.sin(rx * TAU * 131 + 0.3)
      ));
      for (const [c, wdt, depth] of [[0.61, 0.035, 0.9], [0.86, 0.012, 0.6], [0.22, 0.020, 0.35], [0.43, 0.010, 0.3]]) {
        prof *= 1 - depth * Math.exp(-(((rx - c) / wdt) ** 2));
      }
      const alpha = Math.min(1, Math.max(0, prof * 0.92 * edge));
      const bright = Math.min(1.15, Math.max(0, 0.80 + 0.25 * Math.sin(rx * TAU * 37 + 0.4) + 0.12 * Math.sin(rx * TAU * 11)));
      const [r, g, b] = sampleRamp(Math.min(1, bright * 0.78), [
        [0.0, [120, 102, 78]], [0.35, [186, 164, 126]], [0.65, [224, 204, 164]], [1.0, [244, 230, 198]],
      ]);
      for (let y = 0; y < rh; y++) {
        const i = (y * rw + x) * 4;
        rgba[i] = Math.round(r * 255);
        rgba[i + 1] = Math.round(g * 255);
        rgba[i + 2] = Math.round(b * 255);
        rgba[i + 3] = Math.round(alpha * 255);
      }
    }
    result = buildRgbaTexture(rw, rh, rgba);
  } else {
    const w = 256, h = 128;
    const rgba = new Uint8Array(w * h * 4);
    const seedMap = { sun: 11, mercury: 21, venus: 31, earth: 41, mars: 51, jupiter: 61, saturn: 71, uranus: 81, neptune: 91, moon: 101 };
    const rng = gen.makeRng(BigInt(seedMap[name] || 42), "tex", name);
    const f1 = makeFbm(w, h, 4, 8, 5, rng, 0.5, name === "sun");
    const f2 = makeFbm(w, h, 10, 20, 3, rng);
    const f3 = makeFbm(w, h, 6, 12, 4, rng);

    for (let y = 0; y < h; y++) {
      const V = (y + 0.5) / h;
      const lat = (V - 0.5) * 180.0;
      const absLat = Math.abs(lat);
      for (let x = 0; x < w; x++) {
        const U = (x + 0.5) / w;
        const idx = y * w + x;
        let r = 1, g = 1, b = 1;
        if (name === "sun") {
          const t = Math.min(1, Math.max(0, f1[idx] * 0.75 + f2[idx] * 0.35));
          [r, g, b] = sampleRamp(t, [[0, [150, 52, 8]], [0.35, [238, 120, 18]], [0.62, [255, 190, 62]], [0.85, [255, 232, 140]], [1, [255, 250, 226]]]);
          const sp = Math.min(1, Math.max(0, (0.30 - f3[idx]) * 8.0)) * Math.min(1, Math.max(0, 1.4 - absLat / 45.0));
          r *= 1 - sp * 0.62; g *= 1 - sp * 0.62; b *= 1 - sp * 0.62;
        } else if (name === "mercury") {
          const t = 0.48 + (f1[idx] - 0.5) * 0.45 + (f2[idx] - 0.5) * 0.22;
          [r, g, b] = sampleRamp(t, [[0, [52, 48, 46]], [0.35, [105, 96, 88]], [0.6, [148, 137, 126]], [0.82, [178, 166, 152]], [1, [200, 190, 176]]]);
        } else if (name === "venus") {
          const yw = V + 0.10 * (f1[idx] - 0.5);
          const bands = 0.5 + 0.5 * Math.sin(yw * 38.0 + f3[idx] * 5.0);
          const t = 0.42 + (f2[idx] - 0.5) * 0.55 + (bands - 0.5) * 0.22 + 0.12 * Math.cos(lat * DEG2RAD);
          [r, g, b] = sampleRamp(t, [[0, [168, 118, 52]], [0.3, [210, 164, 86]], [0.55, [232, 198, 126]], [0.8, [246, 225, 174]], [1, [255, 244, 214]]]);
        } else if (name === "earth") {
          const elev = f1[idx] * 0.80 + f2[idx] * 0.20 + 0.055 * Math.cos(lat * DEG2RAD) ** 2 - 0.11 * Math.abs(Math.sin(lat * DEG2RAD)) ** 3;
          if (elev > 0.535) {
            [r, g, b] = sampleRamp(f3[idx], [[0, [26, 56, 28]], [0.35, [38, 82, 38]], [0.58, [86, 104, 48]], [0.75, [140, 120, 70]], [1, [168, 146, 96]]]);
            const snow = Math.min(1, Math.max(0, (elev - 0.73) * 12));
            r = r * (1 - snow) + 0.9 * snow; g = g * (1 - snow) + 0.92 * snow; b = b * (1 - snow) + 0.94 * snow;
          } else {
            const sea = Math.min(1, Math.max(0, (0.535 - elev) * 5.0));
            [r, g, b] = sampleRamp(1 - sea, [[0, [4, 16, 48]], [0.35, [8, 38, 88]], [0.7, [12, 66, 122]], [1, [26, 104, 140]]]);
          }
          const ice = Math.min(1, Math.max(0, (absLat - 74.0) / 7.0));
          r = r * (1 - ice) + 0.88 * ice; g = g * (1 - ice) + 0.92 * ice; b = b * (1 - ice) + 0.95 * ice;
          const cl = Math.min(1, Math.max(0, (f3[idx] - 0.56) * 3.0)) * 0.65;
          r = r * (1 - cl) + 0.96 * cl; g = g * (1 - cl) + 0.97 * cl; b = b * (1 - cl) + 1.0 * cl;
        } else if (name === "mars") {
          const t = 0.55 + (f1[idx] - 0.5) * 0.5 + (f2[idx] - 0.5) * 0.16;
          [r, g, b] = sampleRamp(t, [[0, [72, 28, 16]], [0.3, [126, 52, 28]], [0.55, [168, 78, 40]], [0.75, [196, 104, 58]], [1, [220, 146, 92]]]);
          const cap = Math.min(1, Math.max(0, (absLat - 79.0) / 5.0));
          r = r * (1 - cap) + 0.93 * cap; g = g * (1 - cap) + 0.92 * cap; b = b * (1 - cap) + 0.90 * cap;
        } else if (name === "jupiter") {
          const vv = V + 0.032 * (f1[idx] - 0.5);
          const ph = TAU * vv;
          const bands = 0.42 + 0.30 * Math.sin(ph * 7 + 0.4) + 0.16 * Math.sin(ph * 13 + 1.3) + 0.09 * Math.sin(ph * 23 + 2.1);
          [r, g, b] = sampleRamp(0.5 + (bands - 0.5) * 0.85, [[0, [92, 52, 32]], [0.22, [138, 88, 54]], [0.42, [188, 142, 96]], [0.6, [224, 196, 154]], [0.78, [242, 224, 190]], [1, [250, 240, 218]]]);
          const dx = (((U - 0.64 + 0.5) % 1 + 1) % 1 - 0.5) / 0.062;
          const dy = (V - 0.635) / 0.032;
          const spot = Math.min(1, Math.max(0, (1 - Math.hypot(dx, dy)) * 3.5));
          r = r * (1 - 0.85 * spot) + 0.74 * 0.85 * spot;
          g = g * (1 - 0.85 * spot) + 0.28 * 0.85 * spot;
          b = b * (1 - 0.85 * spot) + 0.16 * 0.85 * spot;
        } else if (name === "saturn") {
          const vv = V + 0.022 * (f1[idx] - 0.5);
          const bands = 0.5 + 0.26 * Math.sin(vv * TAU * 9 + 0.6) + 0.17 * Math.sin(vv * TAU * 17 + 1.8) + 0.08 * Math.sin(vv * TAU * 31);
          [r, g, b] = sampleRamp(bands, [[0, [144, 112, 66]], [0.28, [188, 156, 98]], [0.52, [220, 190, 132]], [0.75, [238, 214, 164]], [1, [250, 232, 192]]]);
        } else if (name === "uranus") {
          const bands = 0.5 + 0.10 * Math.sin((V + 0.03 * (f1[idx] - 0.5)) * TAU * 5) + 0.06 * Math.sin(V * TAU * 11 + 0.8);
          [r, g, b] = sampleRamp(bands, [[0, [92, 156, 170]], [0.35, [130, 196, 204]], [0.65, [164, 224, 226]], [1, [202, 240, 238]]]);
        } else if (name === "neptune") {
          const bands = 0.45 + 0.16 * Math.sin((V + 0.05 * (f1[idx] - 0.5)) * TAU * 6 + 0.3) + 0.07 * Math.sin(V * TAU * 13 + 1.1);
          [r, g, b] = sampleRamp(bands, [[0, [16, 34, 118]], [0.3, [30, 64, 172]], [0.58, [54, 104, 214]], [0.82, [92, 144, 236]], [1, [146, 186, 246]]]);
        } else {
          const t = 0.55 + (f1[idx] - 0.5) * 0.35 + (f2[idx] - 0.5) * 0.15;
          [r, g, b] = sampleRamp(t, [[0, [48, 46, 44]], [0.4, [104, 100, 96]], [0.7, [154, 150, 144]], [1, [196, 192, 184]]]);
        }
        const o = idx * 4;
        rgba[o] = Math.round(Math.min(1, Math.max(0, r)) * 255);
        rgba[o + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
        rgba[o + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255);
        rgba[o + 3] = 255;
      }
    }
    result = buildRgbaTexture(w, h, rgba);
  }
  _TEX_CACHE.set(name, result);
  return result;
}

// ---------------------------------------------------------------------------
// SolarSystem runtime view
// ---------------------------------------------------------------------------
export class SolarSystem {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.sunAbs = [...gen.SOL_ABS_KM];
    this.simDays = 0.0;
    this.visible = true;
    this.orbitLines = [];
    this._bodies = {};
    this._absPositions = {};
    this.planetAbsPositions = {};
    this.moonAbs = [...this.sunAbs];
    this._build();
  }

  _build() {
    this.orbitRoot = new THREE.Group();
    this.scene.add(this.orbitRoot);

    this.sunAnchor = new THREE.Group();
    this.sunEntity = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.MeshBasicMaterial({ map: tex("sun"), color: new THREE.Color(1.0, 0.97, 0.9) })
    );
    this.sunEntity.scale.setScalar(SUN_RADIUS_KM);
    this.sunAnchor.add(this.sunEntity);
    this.scene.add(this.sunAnchor);

    for (const body of PLANETS) {
      const line = new THREE.LineSegments(makeOrbitGeometry(body, body.tint), makeLineMaterial());
      line.frustumCulled = false;
      this.orbitRoot.add(line);
      this.orbitLines.push(line);
    }

    for (const body of PLANETS) {
      const anchor = new THREE.Group();
      const tilt = new THREE.Group();
      tilt.rotation.z = body.axialTiltDeg * DEG2RAD;
      anchor.add(tilt);
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(1, 48, 32),
        makeSurfaceMaterial(tex(body.texture), [1, 1, 1], 0.12)
      );
      sphere.scale.setScalar(body.radiusKm);
      sphere.frustumCulled = false;
      tilt.add(sphere);

      let ring = null;
      if (body.hasRing) {
        ring = new THREE.Mesh(
          makeRingGeometry(body.ringInner, body.ringOuter, 192),
          new THREE.MeshBasicMaterial({
            map: tex("saturn_ring"),
            color: new THREE.Color(1.0, 0.97, 0.9),
            transparent: true,
            opacity: 0.95,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        ring.scale.setScalar(body.radiusKm);
        ring.frustumCulled = false;
        tilt.add(ring);
      }

      this.scene.add(anchor);
      this._bodies[body.key] = { spec: body, anchor, tilt, sphere, ring, absPos: [...this.sunAbs] };
      this._absPositions[body.key] = [...this.sunAbs];
    }

    this.moonAnchor = new THREE.Group();
    this.moonTilt = new THREE.Group();
    this.moonTilt.rotation.z = 6.7 * DEG2RAD;
    this.moonAnchor.add(this.moonTilt);
    this.moonEntity = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 24),
      makeSurfaceMaterial(tex("moon"), [1, 1, 1], 0.12)
    );
    this.moonEntity.scale.setScalar(MOON_RADIUS_KM);
    this.moonEntity.frustumCulled = false;
    this.moonTilt.add(this.moonEntity);
    this.scene.add(this.moonAnchor);
  }

  get bodyKeys() {
    return PLANETS.map((b) => b.key);
  }

  bodySpec(key) {
    return BODY_BY_KEY[key];
  }

  bodyAbs(key) {
    return this._absPositions[key];
  }

  bodyRadiusKm(key) {
    return BODY_BY_KEY[key].radiusKm;
  }

  update(originAbs, dt, paused = false, show = true) {
    if (!paused) {
      this.simDays += Math.min(dt, 0.1) * ORBIT_DAYS_PER_SECOND;
    }
    const sunLocal = [
      this.sunAbs[0] - originAbs[0],
      this.sunAbs[1] - originAbs[1],
      this.sunAbs[2] - originAbs[2],
    ];
    this.sunAnchor.position.set(sunLocal[0], sunLocal[1], sunLocal[2]);
    this.sunEntity.rotation.y = ((this.simDays * 21.0) % 360.0) * DEG2RAD;

    const distToSun = Math.hypot(sunLocal[0], sunLocal[1], sunLocal[2]);
    this.visible = Boolean(show) && distToSun < SOLAR_VISIBILITY_RADIUS_KM;
    this.sunAnchor.visible = this.visible;
    this.orbitRoot.position.set(sunLocal[0], sunLocal[1], sunLocal[2]);

    const showOrbits = this.visible && distToSun < ORBIT_VISIBILITY_RADIUS_KM;
    const camPos = this.camera.position;
    const camAbs = [originAbs[0] + camPos.x, originAbs[1] + camPos.y, originAbs[2] + camPos.z];

    PLANETS.forEach((body, idx) => {
      const bAbs = this._absPositions[body.key];
      const nearOwn = bAbs && Math.hypot(bAbs[0] - camAbs[0], bAbs[1] - camAbs[1], bAbs[2] - camAbs[2]) < 4.5e6;
      this.orbitLines[idx].visible = showOrbits && !nearOwn;
    });

    for (const [key, view] of Object.entries(this._bodies)) {
      const body = view.spec;
      const off = orbitalOffsetKm(body, this.simDays);
      const absPos = [this.sunAbs[0] + off[0], this.sunAbs[1] + off[1], this.sunAbs[2] + off[2]];
      view.absPos = absPos;
      this._absPositions[key] = absPos;
      const lx = absPos[0] - originAbs[0];
      const ly = absPos[1] - originAbs[1];
      const lz = absPos[2] - originAbs[2];
      view.anchor.position.set(lx, ly, lz);
      view.anchor.visible = this.visible;
      view.sphere.rotation.y = (((this.simDays * 24.0) / body.spinHours) * 360.0 * SPIN_VISUAL_FACTOR) * DEG2RAD;

      const sdx = sunLocal[0] - lx, sdy = sunLocal[1] - ly, sdz = sunLocal[2] - lz;
      const n = Math.hypot(sdx, sdy, sdz) || 1.0;
      view.sphere.material.uniforms.uSunDir.value.set(sdx / n, sdy / n, sdz / n);
      view.sphere.material.uniforms.uCameraWorldPos.value.set(camPos.x, camPos.y, camPos.z);
    }

    const mOff = moonOffsetKm(this.simDays);
    const eAbs = this._absPositions["earth"];
    this.moonAbs = [eAbs[0] + mOff[0], eAbs[1] + mOff[1], eAbs[2] + mOff[2]];
    const mlx = this.moonAbs[0] - originAbs[0];
    const mly = this.moonAbs[1] - originAbs[1];
    const mlz = this.moonAbs[2] - originAbs[2];
    this.moonAnchor.position.set(mlx, mly, mlz);
    this.moonAnchor.visible = this.visible;
    this.moonEntity.rotation.y = ((this.simDays / MOON_PERIOD_DAYS) * 360.0) * DEG2RAD;
    const msx = sunLocal[0] - mlx, msy = sunLocal[1] - mly, msz = sunLocal[2] - mlz;
    const mn = Math.hypot(msx, msy, msz) || 1.0;
    this.moonEntity.material.uniforms.uSunDir.value.set(msx / mn, msy / mn, msz / mn);
    this.moonEntity.material.uniforms.uCameraWorldPos.value.set(camPos.x, camPos.y, camPos.z);
    this.planetAbsPositions = this._absPositions;
  }
}
