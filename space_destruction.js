/**
 * space_destruction.js — Upgraded cinematic planet & star destruction engine for STELLAR ATLAS.
 *
 * Phase 0 fixes:
 *  - Space scene has ZERO Three.js Lights; all station/fragment/shell materials
 *    now use custom GLSL ShaderMaterials with star-direction key light + rim light
 *    so they are always crisp and visible (never pitch black!).
 *  - frustumCulled = false on every giant mesh (station, beam, shells, nebula, debris).
 *  - Station placed offset toward the camera side so both bodies frame together cleanly.
 *  - Console diagnostic readout logged on spawn (world pos, scale, cam dist, near/far, layers).
 *
 * Pure function of event time `t`: full timeline scrubbing + phase jump buttons in debug panel!
 * Web Audio synthesis: charge whine, beam hum, sub boom, debris rumble (auto-unlocked on click).
 * Target types: rocky, oceanic/Earth, ice, lava, gas giants (swirling cloud), stars (Crab Nebula).
 */

import * as THREE from "three";

const TAU = Math.PI * 2.0;

export const DESTRUCTION_CONFIG = {
  stationRatio: 10.0,     // exact 10x size of the REAL rendered target (planet/jupiter/sun)
  stationGap: 12.0,       // wide dramatic gap so laser stretches far across space
  warpDuration: 2.8,      // warp-in zoom duration from far away (s)
  chargeDuration: 4.0,    // converging superlaser charge-up (s)
  meltDuration: 10.0,     // planet surface melt / star instability (s)
  explodeDuration: 12.0,  // debris / cloud / nebula expansion (s)
  fragmentCount: 48,      // power-law tumbling chunks
  shockSpeed: 1.0,        // multiplier on shockwave expansion speed
  glowIntensity: 1.25,    // additive glow multiplier
  slowMo: 0.30,           // time dilation factor right at detonation
  cinematicCam: false,    // optional camera framing toggle
  beamColor: "#2eff66",   // emerald superlaser
  audioEnabled: true,
};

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

function ensureSliceableMaterial(mat) {
  if (!mat || !mat.isShaderMaterial || !mat.fragmentShader) return;
  mat.uniforms.uSliceOn = { value: 0.0 };
  mat.uniforms.uSliceDir = { value: new THREE.Vector3(1, 0, 0) };
  mat.uniforms.uSliceCut = { value: 1.5 };
  if (mat.fragmentShader.indexOf("vSliceObjPos") !== -1) {
    mat.side = THREE.DoubleSide;
    return;
  }
  mat.userData._slicePatched = true;
  mat.vertexShader = mat.vertexShader.replace(
    /void\s+main\s*\(\s*\)\s*\{/,
    "varying vec3 vSliceObjPos;\nvoid main() {\n  vSliceObjPos = position;"
  );
  mat.fragmentShader = mat.fragmentShader.replace(
    /void\s+main\s*\(\s*\)\s*\{/,
    "varying vec3 vSliceObjPos;\nuniform float uSliceOn;\nuniform vec3 uSliceDir;\nuniform float uSliceCut;\nvoid main() {\n  if (uSliceOn > 0.5 && dot(normalize(vSliceObjPos), normalize(uSliceDir)) > uSliceCut) discard;"
  );
  mat.side = THREE.DoubleSide;
  mat.needsUpdate = true;
}

function makeWispyNebulaTex(r, g, b) {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s; c.height = s;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, s, s);
  for (let i = 0; i < 24; i++) {
    const x = s * 0.5 + (Math.random() - 0.5) * s * 0.44;
    const y = s * 0.5 + (Math.random() - 0.5) * s * 0.44;
    const rad = s * (0.12 + Math.random() * 0.24);
    const gr = ctx.createRadialGradient(x, y, 2, x, y, rad);
    gr.addColorStop(0.0, `rgba(${Math.min(255, r + 55)},${Math.min(255, g + 55)},${Math.min(255, b + 55)},0.32)`);
    gr.addColorStop(0.45, `rgba(${r},${g},${b},0.16)`);
    gr.addColorStop(1.0, `rgba(${r},${g},${b},0.0)`);
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.ellipse(x, y, rad, rad * (0.45 + Math.random() * 0.5), Math.random() * Math.PI, 0, TAU);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeGlowTex(c0, c1, c2) {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s; c.height = s;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.03, s / 2, s / 2, s * 0.49);
  g.addColorStop(0.0, c0);
  g.addColorStop(0.32, c1);
  g.addColorStop(0.72, c2);
  g.addColorStop(1.0, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/* ---------------------------------------------------------------------------
 * Web Audio procedural SFX (charge whine, beam hum, sub boom, debris rumble)
 * ------------------------------------------------------------------------- */
class DestructionAudio {
  constructor() {
    this.ctx = null;
  }
  _ensure() {
    if (!DESTRUCTION_CONFIG.audioEnabled || window.__STELLAR_AUDIO_MUTED) return null;
    if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
    }
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  playCharge(dur = 4.0) {
    if (window.__stellarAudio && window.__stellarAudio.playDeathStarCharge) {
      window.__stellarAudio.playDeathStarCharge(dur);
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(1420, now + dur);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + dur * 0.85);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.15);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 1800;
    osc.connect(lp); lp.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + dur + 0.2);
  }
  playBeam(dur = 8.0) {
    if (window.__stellarAudio && window.__stellarAudio.playDeathStarBeamAndMelt) {
      window.__stellarAudio.playDeathStarBeamAndMelt(dur);
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.linearRampToValueAtTime(68, now + dur);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.15);
    g.gain.linearRampToValueAtTime(0.28, now + dur * 0.85);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + dur + 0.1);
  }
  playBoom() {
    if (window.__stellarAudio && window.__stellarAudio.playMassiveDetonation) {
      window.__stellarAudio.playMassiveDetonation(1.25);
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(22, now + 2.4);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.8);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + 2.9);

    // Filtered noise rumble
    const len = ctx.sampleRate * 2.5;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.9));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 340;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 2.5);
    src.connect(lp); lp.connect(ng); ng.connect(ctx.destination);
    src.start(now);
  }
  playSlash() {
    if (window.__stellarAudio && window.__stellarAudio.playSwordSlash) {
      window.__stellarAudio.playSwordSlash();
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    // Metallic high-speed whoosh
    const len = Math.floor(ctx.sampleRate * 0.65);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.sin((i / len) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env * 0.6;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(2400, now);
    bp.frequency.exponentialRampToValueAtTime(280, now + 0.55);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    src.connect(bp); bp.connect(g); g.connect(ctx.destination);
    src.start(now);

    // Deep resonant slice ring
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(260, now + 0.12);
    osc.frequency.exponentialRampToValueAtTime(42, now + 1.15);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.20, now + 0.14);
    og.gain.exponentialRampToValueAtTime(0.001, now + 1.25);
    osc.connect(og); og.connect(ctx.destination);
    osc.start(now); osc.stop(now + 1.3);
  }
  playBlackHole() {
    if (window.__stellarAudio && window.__stellarAudio.playBlackHoleSwallow) {
      window.__stellarAudio.playBlackHoleSwallow();
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(68, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 5.5);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(190, now);
    lp.frequency.linearRampToValueAtTime(420, now + 3.8);
    lp.frequency.exponentialRampToValueAtTime(80, now + 6.2);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 1.2);
    g.gain.linearRampToValueAtTime(0.14, now + 4.2);
    g.gain.exponentialRampToValueAtTime(0.001, now + 6.5);
    osc.connect(lp); lp.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + 6.6);
  }
  playWorm() {
    if (window.__stellarAudio && window.__stellarAudio.playWormEat) {
      window.__stellarAudio.playWormEat();
      return;
    }
    const ctx = this._ensure(); if (!ctx) return;
    const now = ctx.currentTime;
    // Deep leviathan approach roar
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(52, now);
    osc.frequency.linearRampToValueAtTime(34, now + 2.4);
    osc.frequency.exponentialRampToValueAtTime(18, now + 5.2);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(140, now);
    lp.frequency.linearRampToValueAtTime(360, now + 2.3);
    lp.frequency.exponentialRampToValueAtTime(75, now + 5.0);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 1.8);
    g.gain.exponentialRampToValueAtTime(0.001, now + 5.2);
    osc.connect(lp); lp.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + 5.4);

    // Gulp / jaw clamp thud at ~2.5s
    const thud = ctx.createOscillator();
    const tg = ctx.createGain();
    thud.type = "sine";
    thud.frequency.setValueAtTime(130, now + 2.35);
    thud.frequency.exponentialRampToValueAtTime(28, now + 3.15);
    tg.gain.setValueAtTime(0.001, now);
    tg.gain.setValueAtTime(0.28, now + 2.35);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 3.25);
    thud.connect(tg); tg.connect(ctx.destination);
    thud.start(now + 2.35); thud.stop(now + 3.3);
  }
}

/* ---------------------------------------------------------------------------
 * Custom GLSL Shaders (ZERO Three.js light dependency!)
 * ------------------------------------------------------------------------- */
const STATION_VERT = `
  varying vec3 vNormalW;
  varying vec3 vPosObj;
  varying vec3 vViewDirW;
  void main() {
    vPosObj = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDirW = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const STATION_FRAG = `
  uniform vec3 uStarDir;
  uniform float uGlow;
  uniform float uCharge;
  uniform vec3 uBeamColor;
  varying vec3 vNormalW;
  varying vec3 vPosObj;
  varying vec3 vViewDirW;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  void main() {
    vec3 n = normalize(vNormalW);
    vec3 p = normalize(vPosObj);
    float diff = max(dot(n, normalize(uStarDir)), 0.0);
    float rim = pow(1.0 - max(dot(n, normalize(vViewDirW)), 0.0), 2.8);

    // Metallic hull panels + greeble grid
    float lat = asin(clamp(p.y, -1.0, 1.0));
    float lon = atan(p.x, p.z);
    float panelA = hash(floor(vec3(lon * 18.0, lat * 24.0, 1.0)));
    float panelB = hash(floor(vec3(lon * 44.0, lat * 54.0, 2.0)));
    float gridLine = step(0.94, fract(lon * 18.0)) + step(0.94, fract(lat * 24.0));
    float trench = smoothstep(0.055, 0.025, abs(p.y));

    vec3 hull = mix(vec3(0.46, 0.50, 0.54), vec3(0.66, 0.70, 0.75), panelA * 0.6 + panelB * 0.4);
    hull *= (1.0 - clamp(gridLine, 0.0, 1.0) * 0.35);
    hull *= (1.0 - trench * 0.62);

    // Tiny warm window lights (brighter on the night side!)
    float winCell = hash(floor(vec3(lon * 95.0, lat * 120.0, 3.0)));
    float winOn = step(0.962, winCell) * (1.0 - trench);
    float nightMask = 1.0 - smoothstep(0.0, 0.38, diff);
    vec3 windows = vec3(1.0, 0.85, 0.55) * winOn * (0.28 + 0.95 * nightMask);

    // Subtle green dish bounce glow during charge-up
    vec3 dishDir = normalize(vec3(0.0, 0.35, 0.94));
    float nearDish = smoothstep(0.75, 0.98, dot(p, dishDir));
    vec3 dishGlow = uBeamColor * nearDish * uCharge * 1.4 * uGlow;

    vec3 col = hull * (0.20 + diff * 0.92) + vec3(0.55, 0.72, 0.95) * rim * 0.55 + windows + dishGlow;
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Expanding jagged melt-front overlay (planet NEVER shrinks!)
const MELT_VERT = `
  varying vec3 vObjDir;
  varying vec3 vNormalW;
  varying vec3 vViewDirW;
  uniform vec3 uImpactDir;
  uniform float uFront;
  uniform float uTime;
  float n3(vec3 p) {
    return sin(p.x * 11.0 + uTime * 2.4) * cos(p.y * 13.0 - uTime * 1.9) * sin(p.z * 9.0 + uTime * 1.5);
  }
  void main() {
    vObjDir = normalize(position);
    float ang = acos(clamp(dot(vObjDir, normalize(uImpactDir)), -1.0, 1.0));
    float edge = exp(-pow((ang - uFront) / 0.16, 2.0));
    vec3 displaced = position * (1.0 + edge * 0.038 * (0.5 + 0.5 * n3(vObjDir)));
    vec4 wp = modelMatrix * vec4(displaced, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDirW = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MELT_FRAG = `
  uniform vec3 uImpactDir;
  uniform float uFront;
  uniform float uTime;
  uniform float uGlow;
  uniform vec3 uBeamColor;
  varying vec3 vObjDir;
  varying vec3 vNormalW;
  varying vec3 vViewDirW;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  void main() {
    float ang = acos(clamp(dot(normalize(vObjDir), normalize(uImpactDir)), -1.0, 1.0));
    float jag = (noise(vObjDir * 7.5 + uTime * 0.25) - 0.5) * 0.22 + (noise(vObjDir * 18.0) - 0.5) * 0.09;
    float d = ang + jag;
    if (d > uFront + 0.22) discard;

    // Slice away melted side completely — reveals flat glowing molten cross-section band!
    if (d < uFront - 0.26) discard;

    float lava = noise(vObjDir * 9.0 + vec3(uTime * 0.4, -uTime * 0.25, uTime * 0.3));
    vec3 col;
    if (d > uFront) {
      float e = 1.0 - (d - uFront) / 0.22;
      col = mix(vec3(0.05, 0.03, 0.02), vec3(1.0, 0.42, 0.04), smoothstep(0.32, 0.95, e));
    } else if (d > uFront - 0.14) {
      float e = (d - (uFront - 0.14)) / 0.14;
      col = mix(vec3(1.0, 0.65, 0.08), vec3(1.0, 0.99, 0.88), e);
      col = mix(col, uBeamColor, smoothstep(0.82, 1.0, e) * 0.45);
    } else {
      col = mix(vec3(0.95, 0.22, 0.02), vec3(1.0, 0.88, 0.25), smoothstep(0.25, 0.78, lava));
    }
    gl_FragColor = vec4(col * (1.05 + 0.55 * uGlow), 1.0);
  }
`;

// Crab Nebula multi-layered filament shell shader (matches attached reference image_4beaf9.jpg!)
const NEBULA_VERT = `
  varying vec3 vObjDir;
  varying vec3 vNormalW;
  varying vec3 vViewDirW;
  void main() {
    vObjDir = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDirW = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const NEBULA_FRAG = `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uLayer;
  uniform float uGlow;
  varying vec3 vObjDir;
  varying vec3 vNormalW;
  varying vec3 vViewDirW;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.05 + vec3(1.3, -0.7, 0.9);
      a *= 0.5;
    }
    return v;
  }
  void main() {
    float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDirW))), 1.35);
    vec3 warp = vec3(
      fbm(vObjDir * 2.8 + uTime * 0.04 + uLayer),
      fbm(vObjDir * 3.1 - uTime * 0.03 + uLayer * 2.0),
      fbm(vObjDir * 2.5 + uLayer * 3.1)
    );
    float f = fbm(vObjDir * (4.2 + uLayer * 1.4) + warp * 1.6);
    float filament = pow(1.0 - abs(f * 2.0 - 1.0), 3.6);

    // Crisp, hollow, lacy Crab Nebula filaments with dark transparent gaps between veins!
    float vein = smoothstep(0.42, 0.84, filament);
    float wisp = smoothstep(0.46, 0.82, f);
    vec3 cCyan   = vec3(0.08, 0.82, 1.00);
    vec3 cPink   = vec3(1.00, 0.38, 0.78);
    vec3 cLime   = vec3(0.48, 1.00, 0.22);
    vec3 cOrange = vec3(1.00, 0.34, 0.06);

    vec3 col;
    if (uLayer < 0.5) {
      col = mix(cCyan, cPink, vein);
    } else if (uLayer < 1.5) {
      col = mix(cCyan * 0.6, cLime, wisp) + cPink * vein * 0.9;
    } else {
      col = mix(cLime * 0.55, cOrange, clamp(rim * 0.8 + wisp * 0.65, 0.0, 1.0)) + cOrange * vein * 1.15;
    }

    float alpha = (vein * 0.92 + wisp * 0.22 * rim) * uOpacity;
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(col * uGlow * 1.25, clamp(alpha, 0.0, 0.95));
  }
`;

// Expanding Fresnel noise shockwave shell
const SHOCK_FRAG = `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  varying vec3 vObjDir;
  varying vec3 vNormalW;
  varying vec3 vViewDirW;
  void main() {
    float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDirW))), 2.4);
    float rip = 0.65 + 0.35 * sin(vObjDir.x * 16.0 + uTime * 8.0) * cos(vObjDir.y * 14.0 - uTime * 6.0);
    gl_FragColor = vec4(uColor * (0.8 + rim * 1.4) * rip, clamp(rim * uOpacity * 1.25, 0.0, 1.0));
  }
`;

const CRACK_FRAG = `
  uniform float uProgress;
  uniform float uTime;
  varying vec3 vObjDir;
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
  }
  void main() {
    float n1 = abs(noise(vObjDir * 5.2) - 0.5) * 2.0;
    float n2 = abs(noise(vObjDir * 11.5 + 3.1) - 0.5) * 2.0;
    float width = 0.025 + uProgress * 0.14;
    float c = max(smoothstep(width, 0.0, n1), smoothstep(width * 0.72, 0.0, n2) * smoothstep(0.25, 0.8, uProgress));
    if (c < 0.05) discard;
    float pulse = 0.85 + 0.25 * sin(uTime * 16.0);
    vec3 col = mix(vec3(1.0, 0.32, 0.02), vec3(1.0, 0.96, 0.65), c * uProgress) * pulse;
    gl_FragColor = vec4(col * 1.4, clamp(c * (0.5 + uProgress * 0.5), 0.0, 1.0));
  }
`;

function buildStationMesh(beamColorHex) {
  const group = new THREE.Group();
  const hullMat = new THREE.ShaderMaterial({
    vertexShader: STATION_VERT,
    fragmentShader: STATION_FRAG,
    uniforms: {
      uStarDir: { value: new THREE.Vector3(0.6, 0.4, 0.7).normalize() },
      uGlow: { value: DESTRUCTION_CONFIG.glowIntensity },
      uCharge: { value: 0.0 },
      uBeamColor: { value: new THREE.Color(beamColorHex) },
    },
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 26), hullMat);
  body.frustumCulled = false;
  group.add(body);

  // Equatorial trench accent ring
  const trench = new THREE.Mesh(
    new THREE.TorusGeometry(0.996, 0.030, 10, 48),
    new THREE.MeshBasicMaterial({ color: 0x1b2028 })
  );
  trench.rotation.x = Math.PI / 2;
  trench.frustumCulled = false;
  group.add(trench);

  // Large concave superlaser dish facing +Z
  const dishPos = new THREE.Vector3(0, 0.35, 0.94).normalize().multiplyScalar(0.91);
  const dish = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 24, 16, 0, TAU, 0, Math.PI * 0.5),
    new THREE.MeshBasicMaterial({ color: 0x3b434d, side: THREE.BackSide })
  );
  dish.position.copy(dishPos);
  dish.lookAt(0, 0.35, 4.0);
  dish.rotateX(Math.PI / 2);
  dish.frustumCulled = false;
  group.add(dish);

  // Concentric emitter rings inside dish
  const rim1 = new THREE.Mesh(
    new THREE.TorusGeometry(0.31, 0.022, 8, 32),
    new THREE.MeshBasicMaterial({ color: 0x2a313a })
  );
  rim1.position.copy(dishPos).multiplyScalar(1.03);
  rim1.lookAt(0, 0.35, 4.0);
  rim1.frustumCulled = false;
  group.add(rim1);

  // Glowing focus lens + convergence point in front of dish
  const lensMat = new THREE.MeshBasicMaterial({ color: beamColorHex, transparent: true, opacity: 0.95 });
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.08, 14, 12), lensMat);
  lens.position.copy(dishPos).multiplyScalar(1.07);
  lens.frustumCulled = false;
  group.add(lens);

  const focusLocal = dishPos.clone().multiplyScalar(1.42);
  const focusOrbMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false });
  const focusOrb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 12), focusOrbMat);
  focusOrb.position.copy(focusLocal);
  focusOrb.frustumCulled = false;
  group.add(focusOrb);

  // 8 thin converging tributary charge beams
  const tribBeams = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const start = dishPos.clone().multiplyScalar(1.02).add(new THREE.Vector3(Math.cos(a) * 0.28, Math.sin(a) * 0.28, 0));
    const len = start.distanceTo(focusLocal);
    const mat = new THREE.MeshBasicMaterial({ color: beamColorHex, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false });
    const bm = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, len, 6, 1, true), mat);
    bm.position.copy(start).lerp(focusLocal, 0.5);
    bm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(focusLocal, start).normalize());
    bm.frustumCulled = false;
    group.add(bm);
    tribBeams.push(mat);
  }

  // Tiny aft thruster engine glow
  const eng = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x66b8ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  eng.position.set(0, 0, -1.04);
  eng.frustumCulled = false;
  group.add(eng);

  group.userData = { hullMat, focusLocal, focusOrb, focusOrbMat, tribBeams, lensMat };
  group.frustumCulled = false;
  return group;
}


const COSMIC_BLADE_VERT = `
  varying vec2 vUv;
  varying vec3 vPos;
  void main() {
    vUv = uv;
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COSMIC_BLADE_FRAG = `
  uniform float uTime;
  uniform float uFade;
  varying vec2 vUv;
  varying vec3 vPos;

  float hash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    float yNorm = clamp((vPos.y + 0.24) / 0.84, 0.0, 1.0);
    float halfW = mix(0.042, 0.004, yNorm);
    float edgeT = clamp(abs(vPos.x) / max(0.005, halfW), 0.0, 1.0);

    // Nebula cloud swirls inside the dark blade
    float neb = noise(vec2(vPos.x * 26.0, vPos.y * 12.0 - uTime * 0.25)) * 0.65
              + noise(vec2(vPos.x * 52.0 + 3.1, vPos.y * 24.0 + uTime * 0.18)) * 0.35;

    // Deep dark obsidian base -> royal purple cosmic nebula -> bright violet veins
    vec3 cObsidian = vec3(0.05, 0.03, 0.08);
    vec3 cPurple   = vec3(0.32, 0.12, 0.56);
    vec3 cViolet   = vec3(0.72, 0.36, 1.00);
    vec3 col = mix(cObsidian, cPurple, smoothstep(0.22, 0.82, neb) * (1.0 - edgeT * 0.6));

    // Glowing wavy violet lightning veins down the center of the blade
    float veinWave = sin(vPos.y * 22.0 + neb * 4.5 - uTime * 1.4) * 0.008;
    float vein = exp(-pow((vPos.x - veinWave) * 165.0, 2.0));
    col += cViolet * vein * 1.15;

    // Dark forged steel outer bevel edge with subtle lavender sheen
    col = mix(col, vec3(0.14, 0.10, 0.22), smoothstep(0.68, 0.96, edgeT));
    col += vec3(0.55, 0.28, 0.92) * smoothstep(0.86, 1.0, edgeT) * 0.55;

    // Tiny twinkling white & golden-yellow stars scattered inside the blade (like image_4dc39b.png!)
    vec2 cell = floor(vPos.xy * 135.0);
    float h = hash(cell);
    float star = step(0.968, h) * (0.55 + 0.45 * sin(uTime * 5.0 + h * 40.0));
    vec3 starCol = (h > 0.986) ? vec3(1.0, 0.88, 0.42) : vec3(0.96, 0.92, 1.0);
    col += starCol * star * 1.75 * (1.0 - edgeT * 0.5);

    gl_FragColor = vec4(col * 1.18, clamp(0.98 * uFade, 0.0, 1.0));
  }
`;

function buildSwordMesh() {
  // Sleek dark obsidian & purple-nebula cosmic longsword (matching image_4dc39b.png!)
  // Normalized unit height (~1.1), scaled to 6.0 * R (3x target diameter)
  const group = new THREE.Group();
  const fadeMats = [];
  const shaderMats = [];

  const mkMat = (color, opacity = 1.0, additive = false) => {
    const m = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: !additive,
      side: THREE.DoubleSide,
    });
    m.userData.baseOp = opacity;
    fadeMats.push(m);
    return m;
  };

  // Long, slender, razor-tapered double-edged blade (y = -0.24 up to tip +0.60)
  const bladeMat = new THREE.ShaderMaterial({
    vertexShader: COSMIC_BLADE_VERT,
    fragmentShader: COSMIC_BLADE_FRAG,
    uniforms: { uTime: { value: 0 }, uFade: { value: 1.0 } },
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  shaderMats.push(bladeMat);

  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(0, 0.60);        // long razor tip
  bladeShape.lineTo(0.022, 0.16);
  bladeShape.lineTo(0.038, -0.14);
  bladeShape.lineTo(0.056, -0.22);   // jagged flared shoulder
  bladeShape.lineTo(0.032, -0.24);
  bladeShape.lineTo(-0.032, -0.24);
  bladeShape.lineTo(-0.056, -0.22);
  bladeShape.lineTo(-0.038, -0.14);
  bladeShape.lineTo(-0.022, 0.16);
  bladeShape.closePath();
  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.004, bevelSegments: 2 });
  bladeGeo.translate(0, 0, -0.006);
  const blade = new THREE.Mesh(bladeGeo, bladeMat);
  blade.frustumCulled = false; blade.renderOrder = 16;
  group.add(blade);

  // Subtle violet aura along the blade
  const auraShape = new THREE.Shape();
  auraShape.moveTo(0, 0.625);
  auraShape.lineTo(0.036, 0.16);
  auraShape.lineTo(0.054, -0.16);
  auraShape.lineTo(0.068, -0.24);
  auraShape.lineTo(-0.068, -0.24);
  auraShape.lineTo(-0.054, -0.16);
  auraShape.lineTo(-0.036, 0.16);
  auraShape.closePath();
  const aura = new THREE.Mesh(new THREE.ShapeGeometry(auraShape), mkMat(0x7d32ff, 0.28, true));
  aura.position.z = -0.008;
  aura.frustumCulled = false; aura.renderOrder = 15;
  group.add(aura);

  // Dark obsidian curved horned crossguard (sweeping outward & upward like crescent horns)
  for (const s of [-1, 1]) {
    const hornShape = new THREE.Shape();
    hornShape.moveTo(0, -0.24);
    hornShape.quadraticCurveTo(s * 0.085, -0.26, s * 0.145, -0.19);
    hornShape.quadraticCurveTo(s * 0.095, -0.29, 0, -0.30);
    hornShape.closePath();
    const hornGeo = new THREE.ExtrudeGeometry(hornShape, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.004, bevelSegments: 1 });
    hornGeo.translate(0, 0, -0.011);
    const horn = new THREE.Mesh(hornGeo, mkMat(0x14101c, 0.99));
    horn.frustumCulled = false; horn.renderOrder = 17;
    group.add(horn);

    // Small lower guard spike
    const spikeShape = new THREE.Shape();
    spikeShape.moveTo(s * 0.028, -0.27);
    spikeShape.lineTo(s * 0.065, -0.315);
    spikeShape.lineTo(s * 0.020, -0.305);
    spikeShape.closePath();
    const spike = new THREE.Mesh(new THREE.ShapeGeometry(spikeShape), mkMat(0x181224, 0.98));
    spike.position.z = 0.012;
    spike.frustumCulled = false; spike.renderOrder = 17;
    group.add(spike);
  }

  // Sculpted dark guard hub with glowing purple rune core
  const hub = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.068, 0.036), mkMat(0x181222, 0.99));
  hub.position.set(0, -0.265, 0);
  hub.frustumCulled = false; hub.renderOrder = 17;
  group.add(hub);

  const hubGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.020, 0), mkMat(0xb65cff, 0.95, true));
  hubGem.position.set(0, -0.265, 0.020);
  hubGem.frustumCulled = false; hubGem.renderOrder = 18;
  group.add(hubGem);

  // Dark ribbed longsword hilt / grip
  const hilt = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.015, 0.21, 10), mkMat(0x120e18, 0.99));
  hilt.position.set(0, -0.39, 0);
  hilt.frustumCulled = false; hilt.renderOrder = 16;
  group.add(hilt);

  // Glowing purple accent rings wrapped along the grip
  for (let i = 0; i < 4; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.0038, 6, 16), mkMat(0x9b44ff, 0.9, true));
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, -0.315 - i * 0.042, 0);
    ring.frustumCulled = false; ring.renderOrder = 17;
    group.add(ring);
  }

  // Angled dark metallic pommel with glowing violet gem
  const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.020, 0.042, 6), mkMat(0x14101c, 0.99));
  pommel.position.set(0, -0.505, 0);
  pommel.frustumCulled = false; pommel.renderOrder = 17;
  group.add(pommel);

  const pomGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.016, 0), mkMat(0xb866ff, 0.95, true));
  pomGem.position.set(0, -0.515, 0.018);
  pomGem.frustumCulled = false; pomGem.renderOrder = 18;
  group.add(pomGem);

  group.userData = { fadeMats, shaderMats };
  group.frustumCulled = false;
  return group;
}


const ACCRETION_VERT = `
  varying vec2 vPos;
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ACCRETION_FRAG = `
  uniform float uTime;
  uniform float uIntensity;
  varying vec2 vPos;

  float hash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.1);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    float r = length(vPos);
    float ang = atan(vPos.y, vPos.x);
    float n1 = noise(vec2(r * 4.2 - uTime * 1.4, ang * 2.5 + uTime * 2.2));
    float n2 = noise(vec2(r * 8.5 + uTime * 0.8, ang * 5.0 - uTime * 3.1));
    float swirl = n1 * 0.65 + n2 * 0.35;

    float ringMask = smoothstep(0.98, 1.28, r) * smoothstep(3.4, 1.65, r);
    float innerHot = exp(-pow((r - 1.18) * 3.2, 2.0));

    vec3 cWhite = vec3(1.0, 0.98, 0.88);
    vec3 cGold  = vec3(1.0, 0.58, 0.14);
    vec3 cDeep  = vec3(0.75, 0.14, 0.28);

    vec3 col = mix(cDeep, cGold, smoothstep(2.9, 1.3, r) * (0.55 + swirl * 0.7));
    col = mix(col, cWhite, innerHot * 0.95);
    float alpha = clamp((ringMask * (0.45 + swirl * 0.85) + innerHot * 0.9) * uIntensity, 0.0, 1.0);
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(col * 1.35, alpha);
  }
`;

function buildBlackHoleMesh() {
  // Normalized unit radius event horizon (r = 1.0)
  const group = new THREE.Group();
  group.frustumCulled = false;

  // Pitch-black event horizon sphere
  const horizon = new THREE.Mesh(
    new THREE.SphereGeometry(1.0, 36, 26),
    new THREE.MeshBasicMaterial({ color: 0x000000, depthWrite: true })
  );
  horizon.frustumCulled = false;
  horizon.renderOrder = 30;
  group.add(horizon);

  // Blazing thin photon ring around horizon
  const photonMat = new THREE.MeshBasicMaterial({
    color: 0xffd088,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const photonRing = new THREE.Mesh(new THREE.RingGeometry(0.99, 1.24, 56), photonMat);
  photonRing.frustumCulled = false;
  photonRing.renderOrder = 31;
  group.add(photonRing);

  // Wide horizontal-ish slightly tilted relativistic accretion disk wrapping around the black hole!
  const diskMat = new THREE.ShaderMaterial({
    vertexShader: ACCRETION_VERT,
    fragmentShader: ACCRETION_FRAG,
    uniforms: { uTime: { value: 0 }, uIntensity: { value: 1.0 } },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const disk = new THREE.Mesh(new THREE.RingGeometry(1.02, 4.2, 80, 1), diskMat);
  disk.rotation.x = Math.PI * 0.44; // nearly horizontal (~11 deg tilt toward camera)
  disk.rotation.z = -0.18;          // slight diagonal roll
  disk.frustumCulled = false;
  disk.renderOrder = 31;
  group.add(disk);

  // Secondary softer outer plasma halo ring in the same tilted plane
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: 0xff8a2a,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const outerRing = new THREE.Mesh(new THREE.RingGeometry(1.25, 4.7, 72, 1), outerRingMat);
  outerRing.rotation.x = Math.PI * 0.44;
  outerRing.rotation.z = -0.18;
  outerRing.frustumCulled = false;
  outerRing.renderOrder = 29;
  group.add(outerRing);

  // Vertical gravitational lensing arc behind event horizon (Interstellar vibe!)
  const lensDisk = new THREE.Mesh(new THREE.RingGeometry(1.02, 2.45, 56, 1), diskMat);
  lensDisk.frustumCulled = false;
  lensDisk.renderOrder = 28;
  group.add(lensDisk);

  group.userData = { diskMat, photonRing, photonMat, disk, lensDisk };
  return group;
}


function buildSpaceWorm(R) {
  const segCount = 18;
  const group = new THREE.Group();
  group.frustumCulled = false;

  const segments = [];
  const headRadius = R * 1.48; // wide enough to swallow the entire planet or Sun!

  for (let i = 0; i < segCount; i++) {
    const f = i / (segCount - 1);
    const segGroup = new THREE.Group();
    segGroup.frustumCulled = false;

    const baseRad = headRadius * (1.0 - f * 0.68);
    // Deep armored cosmic violet-charcoal carapace
    const shellCol = new THREE.Color().setHSL(0.76 - f * 0.06, 0.36, 0.14 + (1.0 - f) * 0.05);
    const bodyMat = new THREE.MeshBasicMaterial({ color: shellCol, transparent: true, opacity: 1.0 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(baseRad, 22, 16), bodyMat);
    body.scale.set(1.0, 1.0, 1.18);
    body.frustumCulled = false;
    body.renderOrder = 35;
    segGroup.add(body);

    // Glowing bioluminescent cyan-purple ring plate between segments
    const ringMat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0x3ef0ff : 0xb85cff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(baseRad * 1.02, baseRad * 0.055, 8, 28), ringMat);
    ring.frustumCulled = false;
    ring.renderOrder = 36;
    segGroup.add(ring);

    if (i === 0) {
      // Massive gaping circular maw with cavernous dark throat
      const throat = new THREE.Mesh(
        new THREE.CircleGeometry(baseRad * 0.86, 32),
        new THREE.MeshBasicMaterial({ color: 0x050208, side: THREE.DoubleSide })
      );
      throat.position.set(0, 0, baseRad * 0.92);
      throat.frustumCulled = false;
      throat.renderOrder = 37;
      segGroup.add(throat);

      // Glowing inner gullet rim
      const gullet = new THREE.Mesh(
        new THREE.TorusGeometry(baseRad * 0.86, baseRad * 0.075, 10, 32),
        new THREE.MeshBasicMaterial({ color: 0xff5a8a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      gullet.position.set(0, 0, baseRad * 0.90);
      gullet.frustumCulled = false;
      gullet.renderOrder = 37;
      segGroup.add(gullet);

      // 16 curved razor-sharp ivory teeth ringing the jaw!
      const toothMat = new THREE.MeshBasicMaterial({ color: 0xf4eee0 });
      for (let t = 0; t < 16; t++) {
        const ang = (t / 16) * Math.PI * 2;
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(baseRad * 0.11, baseRad * 0.42, 6), toothMat);
        tooth.position.set(Math.cos(ang) * baseRad * 0.80, Math.sin(ang) * baseRad * 0.80, baseRad * 0.98);
        // Point inward toward center of maw!
        tooth.lookAt(0, 0, baseRad * 1.15);
        tooth.rotateX(Math.PI * 0.5);
        tooth.frustumCulled = false;
        tooth.renderOrder = 38;
        segGroup.add(tooth);
      }
    }

    group.add(segGroup);
    segments.push({ group: segGroup, baseRad, bodyMat, ringMat });
  }

  group.userData = { segments, headRadius };
  return group;
}

export class SpaceDestruction {
  constructor(app) {
    this.app = app;
    this.scene = app.scene;
    this.audio = new DestructionAudio();
    this.destroyedKeys = new Set();
    this.remnants = []; // Persistent Crab Nebulas / debris fields
    this.activeEvent = null;
    this.scrubbing = false;
    this.activeWeapon = "deathstar"; // "deathstar" | "detonate"

    this._texGreen = makeGlowTex("rgba(255,255,255,1)", "rgba(70,255,120,0.88)", "rgba(0,180,60,0.18)");
    this._texGold = makeGlowTex("rgba(255,255,235,1)", "rgba(255,160,50,0.82)", "rgba(180,40,10,0.14)");
    this._texCyan = makeGlowTex("rgba(220,255,255,0.95)", "rgba(45,215,255,0.68)", "rgba(20,70,190,0.12)");
    this._texPink = makeGlowTex("rgba(255,235,255,0.9)", "rgba(255,80,185,0.58)", "rgba(120,20,160,0.10)");
    this._texGas = makeGlowTex("rgba(255,255,255,0.78)", "rgba(225,215,200,0.45)", "rgba(180,165,150,0.08)");
    this._nebWispCyan = makeWispyNebulaTex(36, 208, 255);
    this._nebWispPink = makeWispyNebulaTex(255, 84, 178);
    this._nebWispLime = makeWispyNebulaTex(120, 255, 92);
    this._nebWispOrange = makeWispyNebulaTex(255, 102, 28);
    this._nebWispViolet = makeWispyNebulaTex(165, 68, 255);
    this._nebWispGold = makeWispyNebulaTex(255, 202, 48);
    this._nebWispTeal = makeWispyNebulaTex(24, 255, 198);
    this._nebWispCrimson = makeWispyNebulaTex(255, 52, 92);

    this._buildHud();
  }

  _buildHud() {
    if (this._hudEl) this._hudEl.remove();
    const wrap = document.createElement("div");
    wrap.id = "stellar-destruction-hud";
    wrap.className = "hud-interactive";
    wrap.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:44;display:none;flex-direction:column;gap:5px;align-items:flex-end;background:rgba(7,10,17,0.88);border:1px solid rgba(80,255,130,0.42);border-radius:10px;padding:8px 10px;backdrop-filter:blur(10px);font:600 10px/1.2 'Inter',system-ui,sans-serif;color:#dbe9f5;pointer-events:auto;max-width:330px;";

    const top = document.createElement("div");
    top.style.cssText = "width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;";
    const label = document.createElement("span");
    label.style.cssText = "font:700 9px/1 'Inter',sans-serif;letter-spacing:0.08em;color:#8cffaa;";
    label.textContent = "TARGET: EARTH";
    this._targetLabel = label;

    const dbgBtn = document.createElement("button");
    dbgBtn.textContent = "DEBUG";
    dbgBtn.style.cssText = "background:rgba(20,30,45,0.9);border:1px solid rgba(110,170,255,0.4);color:#cde4ff;padding:3px 7px;border-radius:4px;cursor:pointer;font:700 9px/1 'Inter',sans-serif;";
    top.append(label, dbgBtn);
    wrap.appendChild(top);

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;";
    const mkBtn = (txt, bg, border, color = "#f4fff7") => {
      const b = document.createElement("button");
      b.textContent = txt;
      b.style.cssText = `background:${bg};border:1px solid ${border};color:${color};padding:6px 10px;border-radius:6px;cursor:pointer;font:700 10px/1 'Inter',sans-serif;letter-spacing:0.05em;`;
      return b;
    };

    const dsBtn = mkBtn("DEATH STAR", "rgba(18,68,34,0.92)", "rgba(80,255,120,0.65)", "#bfffcf");
    dsBtn.addEventListener("click", (e) => { e.stopPropagation(); this.triggerDeathStar(); });

    const exBtn = mkBtn("DETONATE", "rgba(110,32,12,0.92)", "rgba(255,125,50,0.65)", "#ffe3d1");
    exBtn.addEventListener("click", (e) => { e.stopPropagation(); this.triggerDetonate(); });

    const swBtn = mkBtn("SWORD", "rgba(16,46,84,0.92)", "rgba(95,215,255,0.7)", "#d8f6ff");
    swBtn.addEventListener("click", (e) => { e.stopPropagation(); this.triggerSword(); });

    const bhBtn = mkBtn("BLACK HOLE", "rgba(22,10,36,0.94)", "rgba(255,155,75,0.75)", "#ffe3b8");
    bhBtn.addEventListener("click", (e) => { e.stopPropagation(); this.triggerBlackHole(); });

    const wmBtn = mkBtn("SPACE WORM", "rgba(38,14,56,0.94)", "rgba(88,240,255,0.75)", "#d4fbff");
    wmBtn.addEventListener("click", (e) => { e.stopPropagation(); this.triggerWorm(); });

    const rstBtn = mkBtn("RESET", "rgba(24,36,56,0.92)", "rgba(120,175,255,0.5)", "#d4e8ff");
    rstBtn.addEventListener("click", (e) => { e.stopPropagation(); this.resetAll(); });

    const updateUI = () => {
      dsBtn.style.outline = this.activeWeapon === "deathstar" ? "2px solid #fff3a6" : "none";
      exBtn.style.outline = this.activeWeapon === "detonate" ? "2px solid #fff3a6" : "none";
      swBtn.style.outline = this.activeWeapon === "sword" ? "2px solid #fff3a6" : "none";
      bhBtn.style.outline = this.activeWeapon === "blackhole" ? "2px solid #fff3a6" : "none";
      wmBtn.style.outline = this.activeWeapon === "worm" ? "2px solid #fff3a6" : "none";
    };
    this._updateSpaceWeaponUI = updateUI;
    updateUI();
    row.append(dsBtn, exBtn, swBtn, bhBtn, wmBtn, rstBtn);
    wrap.appendChild(row);

    // Collapsible Phase 6 DEBUG panel with timeline scrub + all tunables
    const dbg = document.createElement("div");
    dbg.style.cssText = "display:none;width:100%;margin-top:4px;padding-top:6px;border-top:1px solid rgba(110,170,255,0.22);font:500 10px/1.3 'Inter',sans-serif;";
    dbgBtn.addEventListener("click", (e) => { e.stopPropagation(); dbg.style.display = dbg.style.display === "none" ? "block" : "none"; });

    const pRow = document.createElement("div");
    pRow.style.cssText = "display:flex;gap:4px;margin-bottom:6px;flex-wrap:wrap;";
    const jump = (lbl, tSec) => {
      const b = mkBtn(lbl, "rgba(28,36,52,0.92)", "rgba(120,180,255,0.38)", "#d8ecff");
      b.style.padding = "4px 6px"; b.style.fontSize = "9px";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!this.activeEvent) this.triggerDeathStar();
        if (this.activeEvent) this.activeEvent.t = tSec;
      });
      pRow.appendChild(b);
    };
    jump("WARP", 0.1);
    jump("CHARGE", DESTRUCTION_CONFIG.warpDuration + 0.1);
    jump("MELT", DESTRUCTION_CONFIG.warpDuration + DESTRUCTION_CONFIG.chargeDuration + 0.5);
    jump("BOOM", DESTRUCTION_CONFIG.warpDuration + DESTRUCTION_CONFIG.chargeDuration + DESTRUCTION_CONFIG.meltDuration + 0.2);
    dbg.appendChild(pRow);

    // Timeline scrubber
    const tlLabel = document.createElement("div");
    tlLabel.style.cssText = "display:flex;justify-content:space-between;margin-bottom:2px;color:#9ccaff;";
    tlLabel.innerHTML = `<span>Timeline</span><span id="sd-t-val">0.0s</span>`;
    const tlSlider = document.createElement("input");
    tlSlider.type = "range"; tlSlider.min = 0; tlSlider.max = 28; tlSlider.step = 0.05; tlSlider.value = 0;
    tlSlider.style.cssText = "width:100%;margin-bottom:6px;";
    tlSlider.addEventListener("input", (e) => {
      e.stopPropagation();
      this.scrubbing = true;
      if (this.activeEvent) this.activeEvent.t = parseFloat(tlSlider.value);
    });
    tlSlider.addEventListener("change", () => { this.scrubbing = false; });
    dbg.append(tlLabel, tlSlider);
    this._tlSlider = tlSlider;
    this._tlVal = tlLabel.querySelector("#sd-t-val");

    const addSlider = (name, key, min, max, step) => {
      const r = document.createElement("label");
      r.style.cssText = "display:block;margin-bottom:4px;";
      const v = document.createElement("span");
      v.style.float = "right";
      v.textContent = String(DESTRUCTION_CONFIG[key]);
      r.innerHTML = `<span>${name}</span>`;
      r.appendChild(v);
      const inp = document.createElement("input");
      inp.type = "range"; inp.min = min; inp.max = max; inp.step = step; inp.value = DESTRUCTION_CONFIG[key];
      inp.style.width = "100%";
      inp.addEventListener("input", (e) => {
        e.stopPropagation();
        DESTRUCTION_CONFIG[key] = parseFloat(inp.value);
        v.textContent = inp.value;
      });
      r.appendChild(inp);
      dbg.appendChild(r);
    };
    addSlider("Station Ratio", "stationRatio", 1.0, 16.0, 0.5);
    addSlider("Gap Ratio", "stationGap", 2.0, 30.0, 0.5);
    addSlider("Melt Duration (s)", "meltDuration", 4, 20, 0.5);
    addSlider("Fragments", "fragmentCount", 12, 100, 4);
    addSlider("Shock Speed", "shockSpeed", 0.3, 2.5, 0.1);
    addSlider("Glow Intensity", "glowIntensity", 0.4, 2.5, 0.1);
    addSlider("Slow-Mo", "slowMo", 0.1, 1.0, 0.05);

    const audioRow = document.createElement("label");
    audioRow.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:4px;cursor:pointer;";
    const audioChk = document.createElement("input");
    audioChk.type = "checkbox"; audioChk.checked = DESTRUCTION_CONFIG.audioEnabled;
    audioChk.addEventListener("change", () => { DESTRUCTION_CONFIG.audioEnabled = audioChk.checked; });
    audioRow.append(audioChk, document.createTextNode("Web Audio SFX"));
    dbg.appendChild(audioRow);

    wrap.appendChild(dbg);
    document.body.appendChild(wrap);
    this._hudEl = wrap;
  }

  _resolveTarget() {
    const app = this.app;
    if (app.trackedTarget) {
      const info = this._describeTarget(app.trackedTarget);
      if (info && !this.destroyedKeys.has(info.key)) return info;
    }
    const camAbs = app.rig.positionAbs;
    let best = null, bestD = Infinity;
    if (app.solar && app.solar.visible) {
      for (const k of ["sun", ...app.solar.bodyKeys, "moon"]) {
        const key = `body:${k}`;
        if (this.destroyedKeys.has(key)) continue;
        const [pos, r] = app._solarBodyAbsRadius(k);
        const d = Math.hypot(pos[0] - camAbs[0], pos[1] - camAbs[1], pos[2] - camAbs[2]);
        if (d < bestD) {
          bestD = d;
          best = this._describeTarget({ key, kind: k === "sun" ? "star" : "planet", name: k.toUpperCase(), radiusKm: r });
        }
      }
    }
    // Search ALL nearby/pinned procedural star systems (stars + planets)!
    if (app.systemViews) {
      for (const v of app.systemViews.values()) {
        if (!v || !v.local || !v.system || v.system.isSol) continue;
        if (v.local.starViews) {
          for (const sv of v.local.starViews) {
            const key = sv.spec && sv.spec.key ? sv.spec.key : (`pstar:${v.system.key}:${sv.spec ? sv.spec.name : "s"}`);
            if (this.destroyedKeys.has(key)) continue;
            const p = (sv.spec && sv.spec.positionKm) || v.system.positionKm;
            if (!p) continue;
            const d = Math.hypot(p[0] - camAbs[0], p[1] - camAbs[1], p[2] - camAbs[2]);
            if (d < bestD) {
              bestD = d;
              best = this._describeTarget({ key, kind: "star", name: (sv.spec && sv.spec.name) || v.system.name || "STAR", _sv: sv, _sys: v.system });
            }
          }
        }
        if (v.local.bodies) {
          for (const b of v.local.bodies) {
            const key = b.record && b.record.key ? b.record.key : (`pbody:${v.system.key}:${b.record ? b.record.name : "p"}`);
            if (this.destroyedKeys.has(key)) continue;
            const p = b.absPos || v.system.positionKm;
            if (!p) continue;
            const d = Math.hypot(p[0] - camAbs[0], p[1] - camAbs[1], p[2] - camAbs[2]);
            if (d < bestD) {
              bestD = d;
              best = this._describeTarget({ key, kind: "planet", name: (b.record && b.record.name) || "PLANET", _pb: b, _sys: v.system });
            }
          }
        }
      }
    }
    return best;
  }

  _describeTarget(target) {
    const app = this.app;
    if (!target || !target.key) return null;

    // Handle procedural stars & planets in other solar systems!
    if (!target.key.startsWith("body:")) {
      let sv = target._sv || null;
      let pb = target._pb || null;
      let sys = target._sys || null;

      if (!sv && !pb && app.systemViews) {
        for (const v of app.systemViews.values()) {
          if (!v || !v.local || !v.system || v.system.isSol) continue;
          if (v.local.starViews) {
            const hitS = v.local.starViews.find((s) => s.spec && (s.spec.key === target.key || s.spec.name === target.name));
            if (hitS) { sv = hitS; sys = v.system; break; }
          }
          if (v.local.bodies) {
            const hitB = v.local.bodies.find((b) => b.record && (b.record.key === target.key || b.record.name === target.name));
            if (hitB) { pb = hitB; sys = v.system; break; }
          }
        }
      }

      if (sv && sv.anchor) {
        const rKm = (sv.sphere && sv.sphere.scale && sv.sphere.scale.x > 0) ? sv.sphere.scale.x : (target.radiusKm || 696340);
        const sc = (sv.spec && sv.spec.starColor) || [1.0, 0.82, 0.45];
        return {
          key: target.key,
          name: ((sv.spec && sv.spec.name) || target.name || "STAR").toUpperCase(),
          kind: "star",
          anchor: sv.anchor,
          sphere: sv.sphere,
          getAbsPos: () => (sv.spec && sv.spec.positionKm) || (sys && sys.positionKm) || [0, 0, 0],
          radiusKm: rKm,
          palette: [sc, [0.25, 0.85, 1.0], [1.0, 0.45, 0.15]],
        };
      }
      if (pb && pb.anchor) {
        const rKm = (pb.sphere && pb.sphere.scale && pb.sphere.scale.x > 0) ? pb.sphere.scale.x : (target.radiusKm || 6371);
        const arch = String((pb.record && (pb.record.archetype || pb.record.kind || pb.record.type)) || "").toLowerCase();
        const isGas = arch.includes("gas") || arch.includes("jupiter") || arch.includes("ice_giant") || arch.includes("giant");
        const isOcean = arch.includes("ocean") || arch.includes("earth") || arch.includes("terrestrial");
        const kind = isGas ? "gas" : (isOcean ? "oceanic" : "rocky");
        const pal = isGas
          ? [[0.55, 0.62, 0.82], [0.78, 0.72, 0.56], [0.92, 0.88, 0.78]]
          : (isOcean ? [[0.14, 0.40, 0.78], [0.22, 0.52, 0.22], [0.85, 0.88, 0.92]] : [[0.52, 0.36, 0.26], [0.72, 0.54, 0.40], [0.88, 0.74, 0.58]]);
        return {
          key: target.key,
          name: ((pb.record && pb.record.name) || target.name || "PLANET").toUpperCase(),
          kind,
          anchor: pb.anchor,
          sphere: pb.sphere,
          getAbsPos: () => pb.absPos || (sys && sys.positionKm) || [0, 0, 0],
          radiusKm: rKm,
          palette: pal,
        };
      }
      return null;
    }
    const bk = target.key.slice(5);
    const isStar = bk === "sun";
    const isMoon = bk === "moon";
    let anchor = null, sphere = null, absPos = null, rKm = target.radiusKm || 6371;
    let kind = isStar ? "star" : "rocky";
    let palette = [[0.45, 0.35, 0.25], [0.65, 0.52, 0.40], [0.85, 0.72, 0.55]];
    if (isStar) {
      anchor = app.solar.sunAnchor; sphere = app.solar.sunEntity; absPos = app.solar.sunAbs; rKm = sphere.scale.x || 696340;
      palette = [[1.0, 0.85, 0.4], [0.25, 0.82, 1.0], [1.0, 0.45, 0.15]];
    } else if (isMoon) {
      anchor = app.solar.moonAnchor; sphere = app.solar.moonEntity; absPos = app.solar.moonAbs; rKm = sphere.scale.x || 1737;
      palette = [[0.45, 0.45, 0.48], [0.62, 0.62, 0.65], [0.80, 0.80, 0.82]];
    } else if (app.solar._bodies && app.solar._bodies[bk]) {
      const b = app.solar._bodies[bk];
      anchor = b.anchor; sphere = b.sphere; absPos = b.absPos; rKm = (b.sphere && b.sphere.scale && b.sphere.scale.x > 0) ? b.sphere.scale.x : (b.spec.radiusKm || 6371);
      if (["jupiter", "saturn", "uranus", "neptune"].includes(bk)) kind = "gas";
      if (bk === "earth") { kind = "oceanic"; palette = [[0.14, 0.40, 0.78], [0.22, 0.52, 0.22], [0.85, 0.88, 0.92]]; }
      else if (bk === "mars") palette = [[0.55, 0.24, 0.14], [0.78, 0.38, 0.22], [0.90, 0.62, 0.42]];
      else if (bk === "jupiter") palette = [[0.72, 0.48, 0.32], [0.88, 0.72, 0.55], [0.95, 0.88, 0.78]];
      else if (bk === "saturn") palette = [[0.75, 0.64, 0.42], [0.90, 0.82, 0.60], [0.96, 0.92, 0.78]];
      else if (bk === "uranus") { kind = "gas"; palette = [[0.42, 0.78, 0.84], [0.62, 0.90, 0.94], [0.80, 0.96, 0.98]]; }
      else if (bk === "neptune") { kind = "gas"; palette = [[0.16, 0.32, 0.82], [0.28, 0.52, 0.96], [0.58, 0.78, 1.0]]; }
      else if (bk === "venus") palette = [[0.78, 0.58, 0.30], [0.92, 0.76, 0.46], [0.98, 0.90, 0.68]];
    }
    if (!anchor) return null;
    return {
      key: target.key,
      name: (target.name || bk).toUpperCase(),
      kind,
      anchor,
      sphere,
      getAbsPos: () => (isStar ? app.solar.sunAbs : isMoon ? app.solar.moonAbs : (app.solar._bodies[bk]?.absPos || absPos)),
      radiusKm: rKm,
      palette,
    };
  }

  _clearActive() {
    if (!this.activeEvent) return;
    const ev = this.activeEvent;
    if (ev.root) this.scene.remove(ev.root);
    if (ev.ds) this.scene.remove(ev.ds);
    if (ev.beamGroup) this.scene.remove(ev.beamGroup);
    if (ev.meltShell) this.scene.remove(ev.meltShell);
    if (ev.sliceDisk) this.scene.remove(ev.sliceDisk);
    if (ev.swordGroup) this.scene.remove(ev.swordGroup);
    if (ev.halvesGroup) this.scene.remove(ev.halvesGroup);
    if (ev.bhGroup) this.scene.remove(ev.bhGroup);
    if (ev.wormGroup) this.scene.remove(ev.wormGroup);
    if (ev.spaghGroup) this.scene.remove(ev.spaghGroup);
    if (ev.spaghStreams) ev.spaghStreams.forEach((st) => { if (st.mesh && st.mesh.parent) st.mesh.parent.remove(st.mesh); });
    if (ev.target && ev.target.sphere && ev.target.sphere.material) {
      const sm = ev.target.sphere.material;
      if (sm.uniforms && sm.uniforms.uSliceOn) sm.uniforms.uSliceOn.value = 0.0;
      sm.clippingPlanes = null;
    }
    this.activeEvent = null;
  }

  _createEvent(target, mode) {
    this._clearActive();
    const R = target.radiusKm;
    const cfg = DESTRUCTION_CONFIG;
    const rng = mulberry32((target.name.charCodeAt(0) * 9973 + 4242) >>> 0);
    const camAbs = this.app.rig.positionAbs;
    const tAbs = target.getAbsPos();
    const toCam = new THREE.Vector3(camAbs[0] - tAbs[0], camAbs[1] - tAbs[1], camAbs[2] - tAbs[2]).normalize();
    if (toCam.lengthSq() < 0.01) toCam.set(0, 0, 1);
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(this.app.camera.quaternion).normalize();
    const upDir = new THREE.Vector3(0, 1, 0).applyQuaternion(this.app.camera.quaternion).normalize();
    const side = camRight.clone().negate(); // always to the LEFT in front of the player
    const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.app.camera.quaternion).normalize();
    const camDist = Math.hypot(camAbs[0] - tAbs[0], camAbs[1] - tAbs[1], camAbs[2] - tAbs[2]);

    const root = new THREE.Group();
    root.frustumCulled = false;
    this.scene.add(root);

    const ds = buildStationMesh(cfg.beamColor);
    const dsRad = R * cfg.stationRatio;
    this.scene.add(ds);

    // Exact screen-space anchor for top-left red circle (NDC -0.84, +0.72) at far depth
    const fovRad = THREE.MathUtils.degToRad(this.app.camera.fov || 60);
    const aspect = this.app.camera.aspect || (window.innerWidth / Math.max(1, window.innerHeight));
    const depthFar = camDist + R + dsRad * 18.0;
    const halfH = depthFar * Math.tan(fovRad * 0.5);
    const halfW = halfH * aspect;
    const farOffset = new THREE.Vector3()
      .addScaledVector(toCam, camDist)
      .addScaledVector(camForward, depthFar)
      .addScaledVector(side, 0.84 * halfW)
      .addScaledVector(upDir, 0.72 * halfH);

    const beamGroup = new THREE.Group();
    beamGroup.frustumCulled = false;
    const haloGeo = new THREE.CylinderGeometry(R * 0.55, R * 0.85, 1.0, 16, 1, true);
    haloGeo.rotateX(Math.PI / 2);
    haloGeo.translate(0, 0, 0.5);
    const haloBeam = new THREE.Mesh(
      haloGeo,
      new THREE.MeshBasicMaterial({ color: 0x00ff44, transparent: true, opacity: 0.38, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    haloBeam.frustumCulled = false;
    haloBeam.renderOrder = 20;

    const outerGeo = new THREE.CylinderGeometry(R * 0.26, R * 0.44, 1.0, 14, 1, true);
    outerGeo.rotateX(Math.PI / 2);
    outerGeo.translate(0, 0, 0.5);
    const outerBeam = new THREE.Mesh(
      outerGeo,
      new THREE.MeshBasicMaterial({ color: cfg.beamColor, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    outerBeam.frustumCulled = false;
    outerBeam.renderOrder = 21;

    const coreGeo = new THREE.CylinderGeometry(R * 0.10, R * 0.18, 1.0, 12, 1, true);
    coreGeo.rotateX(Math.PI / 2);
    coreGeo.translate(0, 0, 0.5);
    const coreBeam = new THREE.Mesh(
      coreGeo,
      new THREE.MeshBasicMaterial({ color: 0xdfffdc, transparent: true, opacity: 0.98, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    coreBeam.frustumCulled = false;
    coreBeam.renderOrder = 22;

    beamGroup.add(haloBeam, outerBeam, coreBeam);
    beamGroup.visible = false;
    this.scene.add(beamGroup);

    // Phase 2 melting overlay shell (planet NEVER shrinks!)
    const meltMat = new THREE.ShaderMaterial({
      vertexShader: MELT_VERT,
      fragmentShader: MELT_FRAG,
      uniforms: {
        uImpactDir: { value: side.clone().normalize() },
        uFront: { value: -0.5 },
        uTime: { value: 0.0 },
        uGlow: { value: cfg.glowIntensity },
        uBeamColor: { value: new THREE.Color(cfg.beamColor) },
      },
      transparent: true,
      depthWrite: true,
    });
    const meltShell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.008, 48, 32), meltMat);
    meltShell.frustumCulled = false;
    meltShell.visible = false;
    this.scene.add(meltShell);

    // True mathematical hemisphere slice plane + glowing molten cross-section disk!
    const slicePlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e12);
    const sliceDiskMat = new THREE.MeshBasicMaterial({
      map: this._texGold,
      color: 0xffb830,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sliceDisk = new THREE.Mesh(new THREE.CircleGeometry(1, 48), sliceDiskMat);
    sliceDisk.frustumCulled = false;
    sliceDisk.visible = false;
    this.scene.add(sliceDisk);

    // Slow glowing fissure crack shell before DETONATE bursts!
    const crackMat = new THREE.ShaderMaterial({
      vertexShader: NEBULA_VERT,
      fragmentShader: CRACK_FRAG,
      uniforms: { uProgress: { value: 0.0 }, uTime: { value: 0.0 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const crackShell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.015, 42, 28), crackMat);
    crackShell.frustumCulled = false;
    crackShell.visible = false;
    root.add(crackShell);

    // Shockwave Fresnel noise shell
    const shockCol = target.kind === "star" ? 0x5ce1ff : (target.kind === "gas" ? new THREE.Color(...target.palette[1]).getHex() : 0xff922e);
    const shockMat = new THREE.ShaderMaterial({
      vertexShader: NEBULA_VERT,
      fragmentShader: SHOCK_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(shockCol) },
        uOpacity: { value: 0.0 },
        uTime: { value: 0.0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const shockShell = new THREE.Mesh(new THREE.SphereGeometry(R, 36, 24), shockMat);
    shockShell.frustumCulled = false;
    shockShell.visible = false;
    root.add(shockShell);

    // Blinding center flash
    const flashMat = new THREE.SpriteMaterial({
      map: target.kind === "star" ? this._texCyan : this._texGold,
      transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.frustumCulled = false;
    root.add(flash);

    // Power-law tumbling chunks (rocky / oceanic) OR gas clouds OR Crab Nebula shells (star)
    const chunks = [];
    const clouds = [];
    const nebulaShells = [];

    if (target.kind === "rocky" || target.kind === "oceanic") {
      const nChunks = Math.min(100, Math.max(12, Math.round(cfg.fragmentCount)));
      const geo = new THREE.DodecahedronGeometry(R * 0.22, 0);
      for (let i = 0; i < nChunks; i++) {
        const sizeLaw = Math.pow(rng(), 2.2); // power-law: few huge, many medium, lots small!
        const sc = 0.28 + sizeLaw * 1.45;
        const cIdx = Math.floor(rng() * target.palette.length);
        const pc = target.palette[cIdx];
        const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(pc[0], pc[1], pc[2]), transparent: true, opacity: 1.0 });
        const m = new THREE.Mesh(geo, mat);
        m.scale.set(sc * (0.7 + rng() * 0.6), sc * (0.6 + rng() * 0.5), sc * (0.7 + rng() * 0.6));
        m.frustumCulled = false;
        m.visible = false;
        root.add(m);
        chunks.push({
          mesh: m, mat,
          dir: new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(),
          speed: R * (0.45 + (1.0 - sizeLaw) * 1.45),
          spin: new THREE.Vector3((rng() - 0.5) * 3.5, (rng() - 0.5) * 3.5, (rng() - 0.5) * 3.5),
          baseCol: new THREE.Color(pc[0], pc[1], pc[2]),
        });
      }
      // 450 instanced glowing debris bits
      const dGeo = new THREE.DodecahedronGeometry(R * 0.035, 0);
      const dMat = new THREE.MeshBasicMaterial({ color: 0xffaa55, transparent: true, opacity: 0.9 });
      const debris = new THREE.InstancedMesh(dGeo, dMat, 450);
      debris.frustumCulled = false;
      debris.visible = false;
      root.add(debris);
      var debrisData = { mesh: debris, mat: dMat, dirs: Array.from({ length: 450 }, () => new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize()), speeds: Array.from({ length: 450 }, () => R * (0.6 + rng() * 2.2)) };
    } else if (target.kind === "gas") {
      for (let i = 0; i < 34; i++) {
        const pc = target.palette[i % target.palette.length];
        const sm = new THREE.SpriteMaterial({ map: this._texGas, color: new THREE.Color(pc[0], pc[1], pc[2]), transparent: true, opacity: 0, depthWrite: false });
        const sp = new THREE.Sprite(sm);
        sp.frustumCulled = false;
        root.add(sp);
        clouds.push({
          sprite: sp, mat: sm,
          dir: new THREE.Vector3(rng() - 0.5, (rng() - 0.5) * 0.72, rng() - 0.5).normalize(),
          speed: R * (0.28 + rng() * 0.78),
          maxSize: R * (2.0 + rng() * 2.6),
        });
      }
    } else if (target.kind === "star") {
      // Gorgeous irregular deep-space Crab Nebula built from 72 layered wispy billboards
      // (electric cyan core, magenta-pink inner veins, lime & fiery orange outer filaments!)
      const palettes = [
        { tex: this._nebWispCyan,    rMin: 0.05, rMax: 0.54, maxS: 3.6 },
        { tex: this._nebWispTeal,    rMin: 0.12, rMax: 0.68, maxS: 3.4 },
        { tex: this._nebWispPink,    rMin: 0.18, rMax: 0.78, maxS: 3.2 },
        { tex: this._nebWispViolet,  rMin: 0.25, rMax: 0.90, maxS: 3.5 },
        { tex: this._nebWispLime,    rMin: 0.42, rMax: 0.96, maxS: 3.0 },
        { tex: this._nebWispGold,    rMin: 0.35, rMax: 1.05, maxS: 3.1 },
        { tex: this._nebWispOrange,  rMin: 0.55, rMax: 1.22, maxS: 3.4 },
        { tex: this._nebWispCrimson, rMin: 0.48, rMax: 1.28, maxS: 3.3 },
      ];
      for (let i = 0; i < 128; i++) {
        const p = palettes[i % palettes.length];
        const sm = new THREE.SpriteMaterial({
          map: p.tex,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          rotation: rng() * TAU,
        });
        const sp = new THREE.Sprite(sm);
        sp.frustumCulled = false;
        root.add(sp);
        // Oval irregular nebula spread (1.55 x 1.0 x 1.25) — lush multi-color clouds!
        const dir = new THREE.Vector3((rng() - 0.5) * 1.55, (rng() - 0.5) * 1.0, (rng() - 0.5) * 1.25).normalize();
        const spd = p.rMin + rng() * (p.rMax - p.rMin);
        clouds.push({
          sprite: sp, mat: sm, dir,
          speed: R * spd * 3.3,
          maxSize: R * (p.maxS * (0.65 + rng() * 0.75)),
        });
      }
    }

    // Phase 0 console diagnostics so placement/culling is always verifiable
    console.log("[SpaceDestruction] Spawned", mode, "on", target.name, {
      targetRadiusKm: R,
      stationRadiusKm: dsRad,
      camNear: this.app.camera.near,
      camFar: this.app.camera.far,
      frustumCulled: ds.frustumCulled,
      layers: ds.layers.mask,
    });

    this.activeEvent = {
      mode,
      target,
      root, ds, dsRad,
      beamGroup, meltShell, meltMat, slicePlane, sliceDisk, sliceDiskMat, crackShell, crackMat,
      shockShell, shockMat,
      flash, flashMat,
      chunks, clouds, nebulaShells,
      debrisData: typeof debrisData !== "undefined" ? debrisData : null,
      toCam, side, upDir, farOffset,
      swordGroup: null, halvesGroup: null, slashArc: null, slashArcMat: null,
      halfA: null, halfB: null, halfAMats: [], halfBMats: [],
      bhGroup: null, spaghGroup: null, spaghMesh: null, spaghStreams: [], bhOffset: null,
      wormGroup: null, wormCurve: null,
      sfxSlash: false, sfxBH: false, sfxWorm: false,
      t: mode === "detonate" ? (cfg.warpDuration + cfg.chargeDuration + cfg.meltDuration) : 0,
      origScale: target.anchor.scale.x || 1,
      sfxCrack: false, sfxCharge: false, sfxBeam: false, sfxBoom: false,
    };
    if (mode === "sword") {
      const sw = buildSwordMesh();
      sw.frustumCulled = false;
      this.scene.add(sw);
      this.activeEvent.swordGroup = sw;

      // Clone the ACTUAL planet/star geometry & material so textures match 100%!
      const halvesGroup = new THREE.Group();
      halvesGroup.frustumCulled = false;
      halvesGroup.visible = false;

      const srcSphere = target.sphere;
      const srcGeo = srcSphere && srcSphere.geometry ? srcSphere.geometry : new THREE.SphereGeometry(1, 48, 32);
      const srcMat = srcSphere && srcSphere.material ? srcSphere.material : new THREE.MeshBasicMaterial({ color: 0x88aaff });
      const worldQ = srcSphere ? srcSphere.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      const qCam = this.app.camera.quaternion.clone();

      // World-space horizontal split axis (camRight) transformed into planet local space!
      const splitRightW = new THREE.Vector3(1, 0, 0).applyQuaternion(qCam).normalize();
      const splitRightLocal = splitRightW.clone().applyQuaternion(worldQ.clone().invert()).normalize();

      const cutCol = target.kind === "star" ? new THREE.Color(0xfff4c2) : new THREE.Color(0xff7718);

      const mkHalf = (isRight) => {
        const hg = new THREE.Group();
        hg.frustumCulled = false;

        const matClone = srcMat.clone();
        matClone.transparent = true;
        matClone.side = THREE.DoubleSide;

        let mesh;
        if (matClone.isShaderMaterial) {
          // Planets with custom GLSL ShaderMaterial: slice cleanly via uSlice uniforms
          ensureSliceableMaterial(matClone);
          matClone.uniforms.uSliceOn = { value: 1.0 };
          matClone.uniforms.uSliceDir = { value: isRight ? splitRightLocal.clone().negate() : splitRightLocal.clone() };
          matClone.uniforms.uSliceCut = { value: 0.0 };
          mesh = new THREE.Mesh(srcGeo, matClone);
          mesh.scale.setScalar(R);
          mesh.quaternion.copy(qCam.clone().invert().multiply(worldQ));
        } else {
          // Sun / MeshBasicMaterial bodies: build a TRUE half-sphere geometry along the exact YZ cut seam!
          // (x <= 0 for Left, x >= 0 for Right — NEVER makes two full suns!)
          const phiStart = isRight ? Math.PI * 0.5 : -Math.PI * 0.5;
          const halfGeo = new THREE.SphereGeometry(R, 48, 28, phiStart, Math.PI, 0, Math.PI);
          mesh = new THREE.Mesh(halfGeo, matClone);
        }
        mesh.frustumCulled = false;
        hg.add(mesh);

        // Vertical glowing molten cross-section cap facing the cut seam
        const capMat = new THREE.MeshBasicMaterial({
          map: target.kind === "star" ? this._texCyan : this._texGold,
          color: cutCol.clone(),
          transparent: true,
          opacity: 0.94,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const cap = new THREE.Mesh(new THREE.CircleGeometry(R * 0.995, 48), capMat);
        cap.rotation.y = Math.PI / 2; // vertical plane along YZ (perpendicular to X split!)
        cap.frustumCulled = false;
        hg.add(cap);

        return { group: hg, mats: [matClone, capMat] };
      };

      const hLeft = mkHalf(false);
      const hRight = mkHalf(true);
      halvesGroup.add(hLeft.group, hRight.group);

      // Sleek luminous vertical violet-cyan slash streak (no chunky flat blue wedge!)
      const arcMat = new THREE.MeshBasicMaterial({
        map: this._texCyan,
        color: 0xa6e8ff,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const arc = new THREE.Mesh(new THREE.PlaneGeometry(R * 0.42, R * 5.2), arcMat);
      arc.frustumCulled = false;
      arc.renderOrder = 25;
      halvesGroup.add(arc);

      halvesGroup.quaternion.copy(qCam); // FIXED at spawn time — never rotates with camera!
      this.scene.add(halvesGroup);
      this.activeEvent.halvesGroup = halvesGroup;
      this.activeEvent.swordQ = qCam.clone();
      this.activeEvent.halfA = hLeft.group;
      this.activeEvent.halfB = hRight.group;
      this.activeEvent.halfAMats = hLeft.mats;
      this.activeEvent.halfBMats = hRight.mats;
      this.activeEvent.slashArc = arc;
      this.activeEvent.slashArcMat = arcMat;
      this.activeEvent.t = 0;
    }
    if (mode === "blackhole") {
      const bh = buildBlackHoleMesh();
      bh.frustumCulled = false;
      this.scene.add(bh);

      // Spaghettified real-textured target group!
      const spaghGroup = new THREE.Group();
      spaghGroup.frustumCulled = false;
      const srcSphere = target.sphere;
      const srcGeo = srcSphere && srcSphere.geometry ? srcSphere.geometry : new THREE.SphereGeometry(1, 48, 32);
      const srcMat = srcSphere && srcSphere.material ? srcSphere.material.clone() : new THREE.MeshBasicMaterial({ color: 0xffaa44 });
      srcMat.transparent = true;
      srcMat.side = THREE.DoubleSide;
      const spaghMesh = new THREE.Mesh(srcGeo, srcMat);
      spaghMesh.scale.setScalar(R);
      spaghMesh.frustumCulled = false;
      spaghGroup.add(spaghMesh);

      // Curved real-textured spaghetti wrap ribbons spiraling around the black hole!
      const streams = [];
      const pc = target.palette[1] || [0.9, 0.7, 0.4];
      const streamColor = new THREE.Color(pc[0], pc[1], pc[2]);
      const bhOffset = new THREE.Vector3()
        .addScaledVector(side.clone().negate(), R * 3.1)
        .addScaledVector(upDir, R * 0.45);

      for (let i = 0; i < 6; i++) {
        const pts = [];
        const steps = 42;
        const turnOffset = (i / 6) * Math.PI * 0.55;
        const rJitter = 0.85 + (i % 3) * 0.22;
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          if (f < 0.35) {
            // Pull arc from target (-bhOffset) into orbit around black hole origin
            const k = f / 0.35;
            const p = new THREE.Vector3().lerpVectors(
              bhOffset.clone().negate(),
              new THREE.Vector3(Math.cos(turnOffset) * R * 1.95 * rJitter, 0, Math.sin(turnOffset) * R * 1.95 * rJitter),
              k
            );
            p.y += Math.sin(k * Math.PI) * R * 0.25 * (i % 2 === 0 ? 1 : -1);
            pts.push(p);
          } else {
            // Wrap 2 full tight spirals around the black hole's tilted accretion plane!
            const k = (f - 0.35) / 0.65;
            const ang = turnOffset + k * Math.PI * 4.2;
            const rad = R * (1.95 * rJitter * (1.0 - k * 0.62) + 0.55 * (1.0 - k));
            const yTilt = Math.sin(ang) * R * 0.22; // matches slight tilt of disk
            pts.push(new THREE.Vector3(Math.cos(ang) * rad, yTilt, Math.sin(ang) * rad));
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const tubeGeo = new THREE.TubeGeometry(curve, 64, R * (0.048 - i * 0.004), 8, false);
        const sMat = srcSphere && srcSphere.material && srcSphere.material.map
          ? new THREE.MeshBasicMaterial({ map: srcSphere.material.map, color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide })
          : new THREE.MeshBasicMaterial({ color: streamColor.clone().offsetHSL(0, 0, (rng() - 0.5) * 0.18), transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
        const sMesh = new THREE.Mesh(tubeGeo, sMat);
        sMesh.frustumCulled = false;
        sMesh.visible = false;
        sMesh.renderOrder = 32;
        this.scene.add(sMesh);
        streams.push({ mesh: sMesh, mat: sMat, baseIdx: i, totalIdx: tubeGeo.index ? tubeGeo.index.count : 0 });
      }

      this.activeEvent.bhGroup = bh;
      this.activeEvent.spaghGroup = spaghGroup;
      this.activeEvent.spaghMesh = spaghMesh;
      this.activeEvent.spaghStreams = streams;
      this.activeEvent.bhOffset = bhOffset;
      this.activeEvent.t = 0;
    }
    if (mode === "worm") {
      const worm = buildSpaceWorm(R);
      worm.frustumCulled = false;
      this.scene.add(worm);

      // Sweeping 3D curve relative to targetLocal (0,0,0):
      // enters from deep lower-left, slams straight through target center (0,0,0), exits deep upper-right!
      const pts = [
        new THREE.Vector3().addScaledVector(side, R * 18).addScaledVector(upDir, -R * 4.5).addScaledVector(toCam, -R * 10),
        new THREE.Vector3().addScaledVector(side, R * 8).addScaledVector(upDir, -R * 1.4).addScaledVector(toCam, -R * 3.0),
        new THREE.Vector3(0, 0, 0), // exact gulp point!
        new THREE.Vector3().addScaledVector(side, -R * 9).addScaledVector(upDir, R * 2.2).addScaledVector(toCam, -R * 4.5),
        new THREE.Vector3().addScaledVector(side, -R * 22).addScaledVector(upDir, R * 6.0).addScaledVector(toCam, -R * 18),
      ];
      const wormCurve = new THREE.CatmullRomCurve3(pts);

      this.activeEvent.wormGroup = worm;
      this.activeEvent.wormCurve = wormCurve;
      this.activeEvent.t = 0;
    }
  }

  cycleWeapon() {
    const order = ["deathstar", "detonate", "sword", "blackhole", "worm"];
    const i = order.indexOf(this.activeWeapon);
    this.activeWeapon = order[(i + 1) % order.length];
    if (this._updateSpaceWeaponUI) this._updateSpaceWeaponUI();
  }

  useWeapon() {
    if (this.activeWeapon === "deathstar") this.triggerDeathStar();
    else if (this.activeWeapon === "sword") this.triggerSword();
    else if (this.activeWeapon === "blackhole") this.triggerBlackHole();
    else if (this.activeWeapon === "worm") this.triggerWorm();
    else this.triggerDetonate();
  }

  triggerWorm() {
    this.activeWeapon = "worm";
    if (this._updateSpaceWeaponUI) this._updateSpaceWeaponUI();
    const t = this._resolveTarget();
    if (!t) return;
    this._createEvent(t, "worm");
  }

  triggerBlackHole() {
    this.activeWeapon = "blackhole";
    if (this._updateSpaceWeaponUI) this._updateSpaceWeaponUI();
    const t = this._resolveTarget();
    if (!t) return;
    this._createEvent(t, "blackhole");
  }

  triggerSword() {
    this.activeWeapon = "sword";
    if (this._updateSpaceWeaponUI) this._updateSpaceWeaponUI();
    const t = this._resolveTarget();
    if (!t) return;
    this._createEvent(t, "sword");
  }

  triggerDeathStar() {
    this.activeWeapon = "deathstar";
    if (this._updateSpaceWeaponUI) this._updateSpaceWeaponUI();
    const t = this._resolveTarget();
    if (!t) return;
    this._createEvent(t, "deathstar");
  }

  triggerDetonate() {
    const t = this._resolveTarget();
    if (!t) return;
    this._createEvent(t, "detonate");
  }

  resetAll() {
    this.destroyedKeys.clear();
    this._clearActive();
    for (const r of this.remnants) this.scene.remove(r);
    this.remnants.length = 0;
    if (this.app.solar) {
      if (this.app.solar.sunAnchor) { this.app.solar.sunAnchor.visible = true; this.app.solar.sunAnchor.scale.setScalar(1); }
      if (this.app.solar.moonAnchor) { this.app.solar.moonAnchor.visible = true; this.app.solar.moonAnchor.scale.setScalar(1); }
      if (this.app.solar._bodies) {
        for (const b of Object.values(this.app.solar._bodies)) {
          b.anchor.visible = true;
          b.anchor.scale.setScalar(1);
          if (b.sphere && b.sphere.material) { b.sphere.material.clippingPlanes = null; if (b.sphere.material.uniforms && b.sphere.material.uniforms.uSliceOn) b.sphere.material.uniforms.uSliceOn.value = 0.0; }
        }
      }
    }
    if (this.app.systemViews) {
      for (const v of this.app.systemViews.values()) {
        if (!v || !v.local) continue;
        if (v.local.starViews) v.local.starViews.forEach((sv) => { if (sv.anchor) { sv.anchor.visible = true; sv.anchor.scale.setScalar(1); } });
        if (v.local.bodies) v.local.bodies.forEach((b) => { if (b.anchor) { b.anchor.visible = true; b.anchor.scale.setScalar(1); } });
      }
    }
  }

  update(dt, originAbs, inSurface, scaleMode) {
    if (this._hudEl) {
      const show = !inSurface && (scaleMode === 1 || scaleMode === 2);
      this._hudEl.style.display = show ? "flex" : "none";
      if (show) {
        const t = this._resolveTarget();
        this._targetLabel.textContent = t ? `TARGET: ${t.name}` : "TARGET: NONE";
      }
    }

    // Keep destroyed bodies hidden permanently until RESET
    if (this.app.solar) {
      for (const k of this.destroyedKeys) {
        if (k === "body:sun" && this.app.solar.sunAnchor) this.app.solar.sunAnchor.visible = false;
        else if (k === "body:moon" && this.app.solar.moonAnchor) this.app.solar.moonAnchor.visible = false;
        else if (k.startsWith("body:")) {
          const bk = k.slice(5);
          if (this.app.solar._bodies && this.app.solar._bodies[bk]) this.app.solar._bodies[bk].anchor.visible = false;
        }
      }
    }
    if (this.app.systemViews && this.destroyedKeys.size > 0) {
      for (const v of this.app.systemViews.values()) {
        if (!v || !v.local) continue;
        if (v.local.starViews) {
          for (const sv of v.local.starViews) {
            if (sv.spec && sv.spec.key && this.destroyedKeys.has(sv.spec.key) && sv.anchor) sv.anchor.visible = false;
          }
        }
        if (v.local.bodies) {
          for (const b of v.local.bodies) {
            if (b.record && b.record.key && this.destroyedKeys.has(b.record.key) && b.anchor) b.anchor.visible = false;
          }
        }
      }
    }

    const ev = this.activeEvent;
    if (!ev) return;

    const cfg = DESTRUCTION_CONFIG;
    const tWarp = cfg.warpDuration;
    const tCharge = tWarp + cfg.chargeDuration;
    const tMelt = tCharge + cfg.meltDuration;
    const tTotal = tMelt + cfg.explodeDuration;

    if (!this.scrubbing) {
      // Brief cinematic slow-motion right at detonation!
      const inSlowMo = ev.t >= tMelt + 3.0 && ev.t < tMelt + 4.2;
      ev.t = Math.min(tTotal, ev.t + dt * (inSlowMo ? cfg.slowMo : 1.0));
      if (this._tlSlider) {
        this._tlSlider.max = tTotal.toFixed(1);
        this._tlSlider.value = ev.t.toFixed(2);
      }
      if (this._tlVal) this._tlVal.textContent = `${ev.t.toFixed(1)}s`;
    }

    const tAbs = ev.target.getAbsPos();
    const targetLocal = new THREE.Vector3(tAbs[0] - originAbs[0], tAbs[1] - originAbs[1], tAbs[2] - originAbs[2]);
    const R = ev.target.radiusKm;
    const dsRad = ev.dsRad;
    ev.root.position.copy(targetLocal);
    ev.meltShell.position.copy(targetLocal);

    // Position station far to the LEFT of the target, and farPos DEEP in front of the player (never behind!)
    const holdPos = targetLocal.clone()
      .addScaledVector(ev.side, R + dsRad + R * cfg.stationGap)
      .addScaledVector(ev.toCam, -R * 0.25)
      .addScaledVector(ev.upDir, R * 0.12);
    const farPos = targetLocal.clone().add(ev.farOffset);

    // Update star lighting uniform on station shader
    const sunAbs = this.app.solar ? this.app.solar.sunAbs : [0, 0, 0];
    const starDir = new THREE.Vector3(sunAbs[0] - tAbs[0], sunAbs[1] - tAbs[1], sunAbs[2] - tAbs[2]).normalize();
    if (starDir.lengthSq() < 0.01) starDir.set(0.6, 0.4, 0.7).normalize();
    ev.ds.userData.hullMat.uniforms.uStarDir.value.copy(starDir);
    ev.ds.userData.hullMat.uniforms.uGlow.value = cfg.glowIntensity;

    // Pure function of event time `ev.t`:
    if (ev.mode === "worm") {
      ev.ds.visible = false;
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.sliceDisk.visible = false;
      ev.crackShell.visible = false;
      ev.shockShell.visible = false;
      const tW = ev.t;
      const worm = ev.wormGroup;
      const curve = ev.wormCurve;
      if (worm && curve) {
        if (!ev.sfxWorm && !this.scrubbing) { ev.sfxWorm = true; this.audio.playWorm(); }
        const segs = worm.userData.segments;
        const totalDur = 6.8;
        const headU = Math.min(1.18, tW / totalDur);
        const fadeOut = tW > 5.0 ? Math.max(0, 1.0 - (tW - 5.0) / 1.8) : 1.0;

        worm.visible = fadeOut > 0.01;
        worm.position.copy(targetLocal);

        // Position each segment smoothly trailing behind the head with sinuous wiggle!
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          const segU = headU - i * 0.022;
          if (segU < 0 || segU > 1.0) {
            s.group.visible = false;
            continue;
          }
          s.group.visible = true;
          const pos = curve.getPointAt(segU);
          const nextPos = curve.getPointAt(Math.min(1.0, segU + 0.01));
          // Subtle serpentine wiggle
          pos.y += Math.sin(tW * 6.5 - i * 0.65) * R * 0.18;
          s.group.position.copy(pos);
          s.group.lookAt(nextPos.clone().add(targetLocal));

          // Visible swallowed planet/Sun bulge traveling down the worm's body!
          const gulpPhase = Math.max(0, tW - 2.65);
          const bulgeDist = Math.abs(i - gulpPhase * 5.2);
          const bulge = tW > 2.65 ? Math.exp(-bulgeDist * bulgeDist * 0.45) * 0.55 : 0;
          s.group.scale.setScalar((1.0 + bulge) * Math.max(0.05, fadeOut));
          s.bodyMat.opacity = fadeOut;
          s.ringMat.opacity = 0.72 * fadeOut;
        }

        // Swallow target right as the head passes (0,0,0) (~headU ≈ 0.42 -> tW ≈ 2.65s)!
        if (tW < 2.25) {
          ev.target.anchor.visible = true;
          ev.target.anchor.scale.setScalar(ev.origScale);
          ev.flashMat.opacity = 0;
        } else if (tW < 2.85) {
          const g = (tW - 2.25) / 0.60;
          ev.target.anchor.visible = true;
          ev.target.anchor.scale.setScalar(ev.origScale * Math.max(0.04, 1.0 - Math.pow(g, 1.6)));
          ev.flash.scale.setScalar(R * (1.2 + Math.sin(g * Math.PI) * 2.4));
          ev.flashMat.opacity = Math.sin(g * Math.PI) * 0.55 * cfg.glowIntensity;
        } else {
          ev.target.anchor.visible = false;
          this.destroyedKeys.add(ev.target.key);
          ev.flashMat.opacity = Math.max(0, 0.35 - (tW - 2.85) * 0.8);
        }
      }
      return;
    }
    if (ev.mode === "blackhole") {
      ev.ds.visible = false;
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.sliceDisk.visible = false;
      ev.crackShell.visible = false;
      ev.shockShell.visible = false;
      const tBH = ev.t;
      const bh = ev.bhGroup;
      const sg = ev.spaghGroup;
      const sm = ev.spaghMesh;
      if (bh && sg && sm && ev.bhOffset) {
        if (!ev.sfxBH && !this.scrubbing) { ev.sfxBH = true; this.audio.playBlackHole(); }
        const bhPos = targetLocal.clone().add(ev.bhOffset);
        const pullDir = new THREE.Vector3().subVectors(bhPos, targetLocal).normalize();
        const qPull = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), pullDir);
        const qCam = this.app.camera.quaternion;

        bh.position.copy(bhPos);
        bh.userData.diskMat.uniforms.uTime.value = tBH;
        bh.userData.photonRing.quaternion.copy(qCam);
        bh.userData.lensDisk.quaternion.copy(qCam);

        if (tBH < 1.8) {
          // Phase 1: Black hole spawns from tiny speck -> grows massive!
          const u = Math.min(1, tBH / 1.8);
          const ease = 1.0 - Math.pow(1.0 - u, 3.0);
          bh.visible = true;
          bh.scale.setScalar(R * (0.015 + ease * 1.15));
          bh.userData.diskMat.uniforms.uIntensity.value = 0.65 + ease * 0.6;
          ev.target.anchor.visible = true;
          sg.visible = false;
          ev.spaghStreams.forEach((st) => { st.mesh.visible = false; });
          ev.flashMat.opacity = 0;
        } else if (tBH < 5.8) {
          // Phase 2: Real-textured spaghettification! Stretches into a long thin noodle into the horizon!
          const u = (tBH - 1.8) / 4.0;
          const easeIn = u * u * (2.2 - 1.2 * u);
          bh.visible = true;
          bh.scale.setScalar(R * (1.16 + Math.sin(u * Math.PI) * 0.22));
          bh.userData.diskMat.uniforms.uIntensity.value = 1.15 + u * 0.65;
          ev.target.anchor.visible = false;
          this.destroyedKeys.add(ev.target.key);

          sg.visible = true;
          sg.position.copy(targetLocal).lerp(bhPos, Math.pow(u, 1.35));
          sg.quaternion.copy(qPull);

          // Extreme tidal stretch along pull axis (Z) & pinch perpendicular (X, Y)
          const stretch = 1.0 + Math.pow(u, 0.85) * 6.5;
          const pinch = Math.max(0.06, 1.0 - Math.pow(u, 0.72) * 0.94);
          sm.scale.set(R * pinch, R * pinch, R * stretch);
          sm.visible = u < 0.96;

          // Wrap the real-textured spaghetti ribbons progressively around the black hole, then absorb!
          for (const st of ev.spaghStreams) {
            st.mesh.visible = u > 0.04 && u < 0.99;
            st.mesh.position.copy(bhPos);
            st.mesh.rotation.y = tBH * (0.45 + st.baseIdx * 0.08);
            st.mesh.rotation.z = -0.18;
            if (st.totalIdx > 0 && st.mesh.geometry) {
              // Grow head from target around black hole (0 -> 0.55), then retract tail into horizon (0.55 -> 1.0)!
              const head = Math.min(1.0, u * 1.65);
              const tail = Math.max(0.0, (u - 0.38) / 0.62);
              const startIdx = Math.floor(tail * st.totalIdx / 3) * 3;
              const countIdx = Math.max(0, Math.floor((head - tail) * st.totalIdx / 3) * 3);
              st.mesh.geometry.setDrawRange(startIdx, countIdx);
            }
            st.mat.opacity = Math.max(0, (1.0 - Math.max(0, u - 0.78) / 0.22) * 0.92);
          }
          ev.flashMat.opacity = Math.max(0, (u - 0.78) * 2.2);
          ev.flash.scale.setScalar(R * (1.5 + u * 2.5));
        } else {
          // Phase 3: Target completely swallowed — black hole shrinks down to nothing!
          const u = Math.min(1, (tBH - 5.8) / 2.4);
          const shrink = Math.max(0.001, 1.0 - Math.pow(u, 1.8));
          ev.target.anchor.visible = false;
          this.destroyedKeys.add(ev.target.key);
          sg.visible = false;
          bh.visible = u < 0.99;
          bh.scale.setScalar(R * 1.16 * shrink);
          bh.userData.diskMat.uniforms.uIntensity.value = shrink * 1.6;
          ev.flash.scale.setScalar(R * (3.2 * shrink));
          ev.flashMat.opacity = Math.max(0, (1.0 - u * 2.2) * 0.65);
        }
      }
      return;
    }
    if (ev.mode === "sword") {
      ev.ds.visible = false;
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.sliceDisk.visible = false;
      ev.crackShell.visible = false;
      ev.shockShell.visible = false;
      const tSw = ev.t;
      const swSize = R * 6.0; // 3x the target's diameter!
      const sw = ev.swordGroup;
      const hg = ev.halvesGroup;
      if (sw && hg) {
        const qBase = ev.swordQ || this.app.camera.quaternion;
        hg.position.copy(targetLocal);
        // DO NOT overwrite hg.quaternion here — halves stay anchored in real 3D space!

        const updSwordShaders = (fadeVal) => {
          if (sw.userData.shaderMats) {
            sw.userData.shaderMats.forEach((sm) => {
              if (sm.uniforms.uTime) sm.uniforms.uTime.value = tSw;
              if (sm.uniforms.uFade) sm.uniforms.uFade.value = fadeVal;
            });
          }
          sw.userData.fadeMats.forEach((m) => { m.opacity = m.userData.baseOp * fadeVal; });
        };

        if (tSw < 1.2) {
          // Phase 1: Giant cosmic sword pops up & winds back diagonally (previous awesome animation!)
          const u = Math.min(1, tSw / 1.2);
          const pop = 1.0 - Math.pow(1.0 - u, 3.0) + Math.sin(u * Math.PI) * 0.14;
          ev.target.anchor.visible = true;
          sw.visible = true;
          sw.scale.setScalar(swSize * Math.max(0.05, pop));
          const offset = new THREE.Vector3(0, R * 1.4, 0).applyQuaternion(qBase);
          sw.position.copy(targetLocal).add(offset);
          sw.quaternion.copy(qBase).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.35 - u * 0.72)));
          updSwordShaders(Math.min(1, u * 2.5));
          hg.visible = false;
          ev.flashMat.opacity = 0;
        } else if (tSw < 1.65) {
          // Phase 2: High-speed diagonal slash straight across center!
          if (!ev.sfxSlash && !this.scrubbing) { ev.sfxSlash = true; this.audio.playSlash(); }
          const u = (tSw - 1.2) / 0.45;
          const ease = u * u * (3 - 2 * u);
          sw.visible = true;
          sw.scale.setScalar(swSize);
          const yOff = (1.4 - ease * 3.1) * R;
          const xOff = (-0.6 + ease * 1.2) * R;
          const offset = new THREE.Vector3(xOff, yOff, 0).applyQuaternion(qBase);
          sw.position.copy(targetLocal).add(offset);
          sw.quaternion.copy(qBase).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -1.07 - ease * 1.35)));
          updSwordShaders(1.0);

          ev.flash.scale.setScalar(R * (1.2 + Math.sin(u * Math.PI) * 2.8));
          ev.flashMat.opacity = Math.sin(u * Math.PI) * 0.72 * cfg.glowIntensity;
          hg.visible = true;
          ev.halfA.position.set(0, 0, 0);
          ev.halfB.position.set(0, 0, 0);
          ev.halfA.scale.setScalar(1);
          ev.halfB.scale.setScalar(1);
          ev.target.anchor.visible = u < 0.5;
          ev.slashArcMat.opacity = Math.sin(u * Math.PI) * 0.92;
          ev.slashArc.rotation.z = -0.35 + ease * 0.7;
        } else {
          // Phase 3: Real-textured halves drift apart & cleanly disappear after ~6.5s!
          const sT = tSw - 1.65;
          ev.target.anchor.visible = false;
          this.destroyedKeys.add(ev.target.key);

          const swFade = Math.max(0, 1.0 - sT / 0.85);
          sw.visible = swFade > 0.01;
          if (sw.visible) {
            sw.scale.setScalar(swSize * (0.72 + swFade * 0.28));
            updSwordShaders(swFade);
          }

          ev.slashArcMat.opacity = Math.max(0, 0.82 - sT * 1.9);
          ev.flashMat.opacity = Math.max(0, 0.36 - sT * 1.2);

          // Fade & shrink both halves away between 4.0s and 6.5s so they completely disappear!
          const hFade = Math.max(0, 1.0 - Math.max(0, sT - 4.0) / 2.5);
          hg.visible = hFade > 0.01;
          if (hg.visible) {
            const sep = R * (0.04 + Math.pow(sT, 0.78) * 0.72);
            ev.halfA.position.set(-sep, 0, 0);
            ev.halfB.position.set(sep, 0, 0);
            ev.halfA.rotation.z = Math.min(0.32, sT * 0.06);
            ev.halfB.rotation.z = -Math.min(0.32, sT * 0.06);
            const hScale = Math.max(0.01, hFade);
            ev.halfA.scale.setScalar(hScale);
            ev.halfB.scale.setScalar(hScale);
            ev.halfAMats.forEach((m) => { if (m.opacity !== undefined) m.opacity = hFade; });
            ev.halfBMats.forEach((m) => { if (m.opacity !== undefined) m.opacity = hFade; });
          }
        }
      }
      return;
    }
    if (ev.t < tMelt && ev.mode === "deathstar") {
      ev.ds.visible = true;
      ev.target.anchor.visible = true;
      ev.target.anchor.scale.setScalar(ev.origScale); // Planet NEVER shrinks!

      if (ev.t < tWarp) {
        // Phase 1: Warp-in entrance
        const u = Math.min(1, ev.t / tWarp);
        const ease = 1.0 - Math.pow(1.0 - u, 3.0);
        ev.ds.position.lerpVectors(farPos, holdPos, ease);
        ev.ds.scale.setScalar(dsRad * (0.04 + ease * 0.96));
        ev.ds.lookAt(targetLocal);
        ev.beamGroup.visible = false;
        ev.meltShell.visible = false;
        ev.ds.userData.hullMat.uniforms.uCharge.value = 0;
        ev.ds.userData.focusOrbMat.opacity = 0;
        ev.ds.userData.tribBeams.forEach((m) => { m.opacity = 0; });
      } else if (ev.t < tCharge) {
        // Phase 2a: Converging 8-beam charge-up (~4s)
        if (!ev.sfxCharge) { ev.sfxCharge = true; this.audio.playCharge(cfg.chargeDuration); }
        const u = (ev.t - tWarp) / cfg.chargeDuration;
        ev.ds.position.copy(holdPos);
        ev.ds.scale.setScalar(dsRad);
        ev.ds.lookAt(targetLocal);
        ev.ds.userData.hullMat.uniforms.uCharge.value = u;
        ev.ds.userData.focusOrbMat.opacity = u;
        ev.ds.userData.focusOrb.scale.setScalar(0.5 + u * 2.2);
        ev.ds.userData.tribBeams.forEach((m) => { m.opacity = u * 0.95; });
        ev.beamGroup.visible = false;
        ev.meltShell.visible = false;
      } else {
        // Phase 2b: Superlaser fire + expanding ragged MELT front (NO shrinking!)
        if (!ev.sfxBeam) { ev.sfxBeam = true; this.audio.playBeam(cfg.meltDuration); }
        const u = (ev.t - tCharge) / cfg.meltDuration;
        ev.ds.position.copy(holdPos);
        ev.ds.scale.setScalar(dsRad);
        ev.ds.lookAt(targetLocal);
        ev.ds.userData.hullMat.uniforms.uCharge.value = 1.0;
        ev.ds.userData.focusOrbMat.opacity = 1.0;
        ev.ds.userData.tribBeams.forEach((m) => { m.opacity = 0.95; });

        ev.ds.updateMatrixWorld(true);
        const focusWorld = ev.ds.userData.focusLocal.clone().applyMatrix4(ev.ds.matrixWorld);
        const impactDir = new THREE.Vector3().subVectors(focusWorld, targetLocal).normalize();
        const impactPos = targetLocal.clone().addScaledVector(impactDir, R * 0.40);
        const dist = focusWorld.distanceTo(impactPos) * 1.06;
        ev.beamGroup.visible = true;
        ev.beamGroup.position.copy(focusWorld);
        ev.beamGroup.lookAt(impactPos);
        const pulse = 0.9 + 0.18 * Math.sin(ev.t * 38.0);
        ev.beamGroup.scale.set(pulse, pulse, dist);

        // TRUE HEMISPHERE SLICE (image_4c6ddf.png): NO shrinking or compressing!
        // Moves a flat clipping plane smoothly from the beam side (+R) to the far side (-R).
        ev.target.anchor.scale.setScalar(ev.origScale);
        // Keep the fiery glowing burning melt rim ON right along the slice edge!
        const sliceOffset = R * (1.0 - 2.0 * u);
        ev.meltShell.visible = true;
        ev.meltShell.scale.setScalar(1.018);
        ev.meltMat.uniforms.uImpactDir.value.copy(impactDir);
        ev.meltMat.uniforms.uFront.value = Math.acos(Math.max(-1, Math.min(1, sliceOffset / Math.max(1, R))));
        ev.meltMat.uniforms.uTime.value = ev.t;
        ev.meltMat.uniforms.uGlow.value = cfg.glowIntensity; // +R (beam side) -> 0 (hemisphere!) -> -R (gone!)
        const keepDir = impactDir.clone().negate(); // normal pointing toward remaining intact half
        const planePoint = targetLocal.clone().addScaledVector(impactDir, sliceOffset);
        ev.slicePlane.setFromNormalAndCoplanarPoint(keepDir, planePoint);
        if (ev.target.sphere && ev.target.sphere.material) {
          const sm = ev.target.sphere.material;
          if (sm.isShaderMaterial) {
            ensureSliceableMaterial(sm);
            sm.uniforms.uSliceOn.value = 1.0;
            // Transform world-space impactDir into sphere local space so slice matches laser angle!
            const invQ = ev.target.sphere.getWorldQuaternion(new THREE.Quaternion()).invert();
            const localImpact = impactDir.clone().applyQuaternion(invQ).normalize();
            sm.uniforms.uSliceDir.value.copy(localImpact);
            sm.uniforms.uSliceCut.value = sliceOffset / Math.max(1, R);
          } else {
            sm.clippingPlanes = [ev.slicePlane];
            sm.side = THREE.DoubleSide;
          }
        }
        // Exact mathematical circle radius of sphere sliced at offset `sliceOffset`!
        const diskR = Math.sqrt(Math.max(0, R * R - sliceOffset * sliceOffset));
        ev.sliceDisk.visible = diskR > R * 0.04;
        ev.sliceDisk.position.copy(planePoint);
        ev.sliceDisk.lookAt(planePoint.clone().add(impactDir));
        ev.sliceDisk.scale.setScalar(diskR * 1.02);
        ev.sliceDiskMat.opacity = 0.96;
      }
      ev.shockShell.visible = false;
      ev.flashMat.opacity = 0;
    } else if (ev.mode === "deathstar") {
      // Death Star melted it completely to NOTHING — no explosion, station retreats!
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.sliceDisk.visible = false;
      ev.shockShell.visible = false;
      ev.flashMat.opacity = 0;
      ev.target.anchor.visible = false;
      this.destroyedKeys.add(ev.target.key);
      const u = Math.min(1.0, (ev.t - tMelt) / 4.0);
      const easeOut = u * u;
      ev.ds.visible = u < 1.0;
      ev.ds.position.lerpVectors(holdPos, farPos, easeOut);
      ev.ds.scale.setScalar(dsRad * Math.max(0.03, 1.0 - easeOut * 0.97));
      ev.ds.lookAt(farPos);
    } else if (ev.t < tMelt + 3.0) {
      // DETONATE Phase A: slowly CRACK the planet open with glowing fissures before boom!
      if (!ev.sfxCrack && !this.scrubbing && window.__stellarAudio && window.__stellarAudio.playCrackBuildUp) {
        ev.sfxCrack = true;
        window.__stellarAudio.playCrackBuildUp(3.0);
      }
      const u = (ev.t - tMelt) / 3.0;
      ev.ds.visible = false;
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.sliceDisk.visible = false;
      ev.shockShell.visible = false;
      ev.flashMat.opacity = 0;
      ev.target.anchor.visible = true;
      if (ev.target.kind === "star") {
        // Gravitational core collapse: brief violent pulse -> implodes down to a tiny blinding pinpoint!
        const collapse = u < 0.35
          ? (1.0 + Math.sin(u / 0.35 * Math.PI) * 0.18)
          : Math.max(0.06, 1.0 - Math.pow((u - 0.35) / 0.65, 1.65) * 0.94);
        ev.target.anchor.scale.setScalar(ev.origScale * collapse);
        ev.crackShell.visible = true;
        ev.crackShell.scale.setScalar(collapse * 1.06);
        ev.flash.scale.setScalar(R * (0.6 + u * 1.8) * (u > 0.7 ? 1.8 : 0.6));
        ev.flashMat.opacity = Math.max(0, (u - 0.45) * 1.8);
      } else {
        ev.target.anchor.scale.setScalar(ev.origScale * (1.0 + u * 0.08));
        ev.crackShell.visible = true;
        ev.crackShell.scale.setScalar(1.0 + u * 0.08);
      }
      ev.crackMat.uniforms.uProgress.value = u;
      ev.crackMat.uniforms.uTime.value = ev.t;
      ev.root.position.x += (Math.random() - 0.5) * R * 0.04 * u;
      ev.root.position.y += (Math.random() - 0.5) * R * 0.04 * u;
    } else {
      // DETONATE Phase B: Massive internal explosion / gas cloud / Crab Nebula supernova!
      ev.crackShell.visible = false;
      if (!ev.sfxBoom && !this.scrubbing) { ev.sfxBoom = true; this.audio.playBoom(); }
      const exT = Math.max(0, ev.t - (tMelt + 3.0));
      const u = Math.min(1.0, exT / cfg.explodeDuration);
      const fade = Math.max(0, 1.0 - Math.pow(u, ev.target.kind === "star" ? 2.1 : 1.4));

      ev.ds.visible = ev.mode === "deathstar" && u < 0.35;
      if (ev.ds.visible) {
        ev.ds.position.lerpVectors(holdPos, farPos, u / 0.35);
      }
      ev.beamGroup.visible = false;
      ev.meltShell.visible = false;
      ev.target.anchor.visible = false;
      this.destroyedKeys.add(ev.target.key);

      // Blinding center flash
      ev.flash.scale.setScalar(R * (2.4 + Math.pow(u, 0.45) * 6.5));
      ev.flashMat.opacity = Math.max(0, (1.0 - u * 4.2) * (ev.target.kind === 'star' ? 0.55 : 1.0) * cfg.glowIntensity);

      // Expanding 8x shockwave Fresnel shell
      ev.shockShell.visible = true;
      ev.shockShell.scale.setScalar(0.5 + Math.pow(u, 0.55) * (ev.target.kind === 'star' ? 12.5 : 7.8) * cfg.shockSpeed);
      ev.shockMat.uniforms.uOpacity.value = Math.max(0, (1.0 - u * 1.15) * cfg.glowIntensity);
      ev.shockMat.uniforms.uTime.value = ev.t;

      // Tumbling power-law chunks (rocky / Earth)
      const cool = Math.min(1, exT / 4.5);
      for (const c of ev.chunks) {
        c.mesh.visible = true;
        c.mesh.position.copy(c.dir).multiplyScalar(c.speed * Math.pow(exT, 0.85));
        c.mesh.rotation.set(c.spin.x * exT, c.spin.y * exT, c.spin.z * exT);
        // Inner heat cools white -> orange -> planet base color
        c.mat.color.copy(c.baseCol).lerp(new THREE.Color(1.0, 0.55, 0.15), Math.max(0, 1.0 - cool) * 0.55);
        c.mat.opacity = fade;
      }

      if (ev.debrisData) {
        ev.debrisData.mesh.visible = true;
        const dummy = new THREE.Object3D();
        for (let i = 0; i < 450; i++) {
          dummy.position.copy(ev.debrisData.dirs[i]).multiplyScalar(ev.debrisData.speeds[i] * Math.pow(exT, 0.82));
          dummy.rotation.set(i + exT * 2, i * 0.7 + exT * 1.5, 0);
          dummy.updateMatrix();
          ev.debrisData.mesh.setMatrixAt(i, dummy.matrix);
        }
        ev.debrisData.mesh.instanceMatrix.needsUpdate = true;
        ev.debrisData.mat.opacity = fade * 0.9;
      }

      // Gas giant swirling clouds / Nebula billboards
      for (const cl of ev.clouds) {
        cl.sprite.position.copy(cl.dir).multiplyScalar(cl.speed * Math.pow(exT, 0.75));
        cl.sprite.scale.setScalar(cl.maxSize * (0.35 + Math.pow(u, 0.55) * 1.35));
        cl.mat.opacity = (ev.target.kind === "star" ? 0.78 : 0.65) * fade;
      }

      // Crab Nebula nested filament shader shells (stars!)
      for (const ns of ev.nebulaShells) {
        ns.mesh.visible = true;
        ns.mesh.scale.setScalar(0.5 + Math.pow(u, 0.55) * 3.8);
        ns.mat.uniforms.uTime.value = ev.t;
        ns.mat.uniforms.uOpacity.value = Math.max(0.22, 1.0 - u * 0.45);
        ns.mat.uniforms.uGlow.value = cfg.glowIntensity;
      }
    }
  }
}
