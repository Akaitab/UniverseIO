/**
 * main.js — 1-to-1 ES6 port of main.py
 *
 * STELLAR ATLAS - seeded, streaming 3D universe sandbox for Three.js.
 */

import * as THREE from "three";
import * as gen from "./generator.js";
import * as solar from "./solar_system.js";
import * as exotics from "./exotics.js";
import { SurfaceWorld, SOL_SURFACE_PROFILES, canLandOnTarget } from "./surface_mode.js";
import { SpaceDestruction } from "./space_destruction.js";
import { StellarAudio } from "./audio.js";
import { CameraRig, LOG_SPEED_MAX, formatDistance, formatSpeed } from "./camera_rig.js";

// ---------------------------------------------------------------------------
// Tuning constants (1-to-1 from main.py)
// ---------------------------------------------------------------------------
export const HOME_OFFSET_KM = [-0.55e6, 0.22e6, 0.42e6];
export const HOME_FAR_KM = 1.0e10;
export const CORE_ANGULAR_FACTOR = 0.022;
export const CORE_PHYSICAL_CAP = 0.07;
export const CORE_CLOSE_FACTOR = 0.18;
export const CORE_APPROACH_FACTOR = 0.085;
export const GALAXY_VISTA_FACTOR = 3.2;
export const LOCAL_DETAIL_RADIUS_KM = 0.05 * gen.KM_PER_LY;
export const SYSTEM_TARGET_OFFSET_AU = 0.45;
export const STREAM_INTERVAL = 0.08;
export const STREAM_ADD_GALAXIES = 6;
export const STREAM_ADD_SYSTEMS = 28;

export const SCALE_MODE_NAMES = { 1: "PLANET", 2: "SOLAR SYSTEM", 3: "GALAXY", 4: "UNIVERSE" };
export const SCALE_MODE_NOTES = {
  1: "Interplanetary flight",
  2: "Nearby star systems",
  3: "Galactic crossing",
  4: "Cosmic sectors",
};
export const SCALE_LOG_SPEED = { 1: 6.2, 2: 12.6, 3: 15.2, 4: 16.6 };
export const UNIVERSE_RADIUS_CELLS = 7;
export const UNIVERSE_BIN = 8;

const DEG2RAD = Math.PI / 180.0;
const TAU = Math.PI * 2.0;

function vDist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
function vNorm(v) { return Math.hypot(v[0], v[1], v[2]); }
function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function vScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function vCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

// ---------------------------------------------------------------------------
// GLSL shaders (1-to-1 from main.py)
// ---------------------------------------------------------------------------
const POINT_VERTEX = `
  uniform float uTime;
  uniform float uPointScale;
  uniform float uBrightness;
  uniform float uTwinkleStrength;
  attribute vec4 aColor;
  attribute float aSize;
  attribute float aPhase;
  varying vec4 vColor;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    // Keep particles immune to near/far clipping at every cosmic scale.
    gl_Position.z = 0.0;
    gl_PointSize = clamp(aSize * uPointScale, 1.0, 64.0);
    float w1 = sin(uTime * (1.3 + aPhase * 3.4) + aPhase * 47.0);
    float w2 = sin(uTime * (3.1 + aPhase * 5.2) + aPhase * 113.0);
    float twinkle = 1.0 - uTwinkleStrength * 0.5 + uTwinkleStrength * 0.5 * (0.65 * w1 + 0.35 * w2);
    float sparkle = 1.0 + uTwinkleStrength * 0.28 * pow(max(0.0, w1 * w2), 3.0);
    vColor = vec4(aColor.rgb * uBrightness * sparkle, aColor.a * clamp(twinkle, 0.15, 1.35));
  }
`;

const POINT_FRAGMENT = `
  varying vec4 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float soft = exp(-r2 * 3.4) * (1.0 - r2);
    gl_FragColor = vec4(vColor.rgb * vColor.a * soft, 1.0);
  }
`;

const STAR_SPIKE_VERTEX = `
  uniform float uTime;
  uniform float uBrightness;
  attribute vec4 aColor;
  attribute float aSize;
  attribute float aPhase;
  varying vec4 vColor;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position.z = 0.0;
    float pulse = 0.86 + 0.14 * sin(uTime * (1.8 + aPhase * 3.0) + aPhase * 71.0);
    gl_PointSize = clamp(aSize * (0.94 + 0.12 * pulse), 4.0, 64.0);
    vColor = vec4(aColor.rgb * uBrightness, aColor.a * pulse);
  }
`;

const STAR_SPIKE_FRAGMENT = `
  varying vec4 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 36.0);
    float halo = exp(-r * 4.5) * 0.42;
    float sx = exp(-abs(p.y) * 26.0) * exp(-abs(p.x) * 3.0) * 0.82;
    float sy = exp(-abs(p.x) * 26.0) * exp(-abs(p.y) * 3.0) * 0.82;
    float m = (core + halo + sx + sy) * (1.0 - smoothstep(0.82, 1.0, r));
    vec3 col = mix(vColor.rgb, vec3(1.0, 0.99, 0.98), clamp(core * 0.85, 0.0, 1.0));
    gl_FragColor = vec4(col * vColor.a * m, 1.0);
  }
`;

const SKY_DOME_VERTEX = `
  varying vec3 vDir;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position.z = 0.0;
    vDir = normalize(position);
  }
`;

const SKY_DOME_FRAGMENT = `
  varying vec3 vDir;
  float s_hash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float s_noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(s_hash(i + vec3(0,0,0)), s_hash(i + vec3(1,0,0)), f.x),
          mix(s_hash(i + vec3(0,1,0)), s_hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(s_hash(i + vec3(0,0,1)), s_hash(i + vec3(1,0,1)), f.x),
          mix(s_hash(i + vec3(0,1,1)), s_hash(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }
  float s_fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * s_noise(p);
      p = p * 2.08 + vec3(1.7, 3.2, 2.1);
      a *= 0.5;
    }
    return v;
  }
  void main() {
    vec3 d = normalize(vDir);
    float w = s_fbm(d * 2.2);
    float c1 = s_fbm(d * 2.8 + vec3(w * 0.9, -w * 0.6, w * 0.5));
    float c2 = s_fbm(d * 5.6 + vec3(-w * 0.5, w * 0.8, 1.3));
    float dust = s_fbm(d * 4.2 + vec3(2.4, -1.7, w));

    vec3 bg = vec3(0.006, 0.011, 0.026);
    float blue_mask = smoothstep(0.46, 0.84, c1 * 0.72 + c2 * 0.28);
    vec3 blue_col = mix(vec3(0.020, 0.062, 0.165), vec3(0.065, 0.165, 0.300), smoothstep(0.45, 0.85, c2));
    vec3 col = bg + blue_col * blue_mask;

    // Sparse dark-purple nebula patches (less abundant than the blue).
    float p_noise = s_fbm(d * 3.1 + vec3(-2.6, 1.9, -w * 0.75));
    float purple_mask = smoothstep(0.58, 0.88, p_noise * 0.75 + c2 * 0.25) * (0.35 + 0.65 * (1.0 - blue_mask * 0.7));
    vec3 purple_col = mix(vec3(0.036, 0.014, 0.072), vec3(0.095, 0.036, 0.165), smoothstep(0.48, 0.86, c2));
    col += purple_col * purple_mask * 0.90;

    float dust_mask = smoothstep(0.50, 0.82, dust) * (0.45 + 0.55 * (1.0 - blue_mask));
    vec3 dust_col = mix(vec3(0.042, 0.020, 0.012), vec3(0.115, 0.056, 0.028), smoothstep(0.42, 0.82, c2));
    col = mix(col, col + dust_col, dust_mask * 0.68);

    float dark = smoothstep(0.42, 0.22, c1);
    col *= (1.0 - 0.55 * dark);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const CORE_DISK_3D_VERTEX = `
  varying vec2 vUv;
  varying vec3 vLocal;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vUv = uv;
    vLocal = position;
  }
`;

const CORE_DISK_3D_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uInnerColor;
  uniform vec3 uMidColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vLocal;
  float d_hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float d_noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(d_hash(i), d_hash(i + vec2(1.0, 0.0)), f.x),
               mix(d_hash(i + vec2(0.0, 1.0)), d_hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float d_fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * d_noise(p);
      p = p * 2.05 + vec2(2.7, 1.9);
      a *= 0.5;
    }
    return v;
  }
  void main() {
    float radial = clamp(vUv.x, 0.0, 1.0);
    float ang = atan(vLocal.z, vLocal.x);
    float shear = 1.4 / (radial + 0.35);
    float streaks = d_fbm(vec2(ang * 2.4 + uTime * 0.22 * shear, radial * 8.0)) * 0.65
                  + d_fbm(vec2(ang * 5.0 - uTime * 0.30, radial * 15.0)) * 0.35;
    float inner_fade = smoothstep(0.0, 0.14, radial);
    float outer_fade = 1.0 - smoothstep(0.55, 1.0, radial);
    float hot = exp(-radial * 3.2);
    float lanes = 0.45 + 0.78 * smoothstep(0.22, 0.85, streaks);
    float beam = 0.76 + 0.34 * cos(ang + 0.8);
    vec3 col = mix(uOuterColor, uMidColor, smoothstep(0.95, 0.32, radial));
    col = mix(col, uInnerColor, clamp(hot * 1.35, 0.0, 1.0));
    col = mix(col, vec3(1.0, 0.98, 0.92), clamp(hot * 0.45, 0.0, 1.0));
    float alpha = inner_fade * outer_fade * lanes * beam * uIntensity;
    gl_FragColor = vec4(col * alpha, 1.0);
  }
`;

const CORE_RING_HALO_VERTEX = `
  varying vec2 vUv;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vUv = uv;
  }
`;

const CORE_RING_HALO_FRAGMENT = `
  uniform vec3 uInnerColor;
  uniform vec3 uMidColor;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float d1 = (r - 0.305) / 0.022;
    float photon = exp(-d1 * d1) * 1.15;
    float d2 = (r - 0.34) / 0.11;
    float bloom = exp(-d2 * d2) * 0.32;
    float soft_outer = exp(-max(r - 0.28, 0.0) * 4.8) * 0.18;
    vec3 col = mix(uMidColor, uInnerColor, clamp(photon * 0.9, 0.0, 1.0));
    col = mix(col, vec3(1.0, 0.98, 0.94), clamp(photon * 0.45, 0.0, 1.0));
    float fade = 1.0 - smoothstep(0.78, 1.0, r);
    gl_FragColor = vec4(col * (photon + bloom + soft_outer) * fade, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// Point clouds & meshes
// ---------------------------------------------------------------------------
function makePointEntity(positions, colors, sizes, phases, {
  brightness = 1.0, pointScale = 1.0, twinkleStrength = 0.16, renderOrder = 10, isSpike = false,
} = {}) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aColor", new THREE.BufferAttribute(colors, 4));
  geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: isSpike
      ? { uTime: { value: 0.0 }, uBrightness: { value: brightness } }
      : {
          uTime: { value: 0.0 },
          uBrightness: { value: brightness },
          uPointScale: { value: pointScale },
          uTwinkleStrength: { value: twinkleStrength },
        },
    vertexShader: isSpike ? STAR_SPIKE_VERTEX : POINT_VERTEX,
    fragmentShader: isSpike ? STAR_SPIKE_FRAGMENT : POINT_FRAGMENT,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = renderOrder;
  return pts;
}

function makeRingLineGeometry(radiusKm, inclinationRad, color) {
  const segments = 128;
  const sinI = Math.sin(inclinationRad), cosI = Math.cos(inclinationRad);
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (TAU * i) / segments;
    const x = radiusKm * Math.cos(a);
    const z = radiusKm * Math.sin(a);
    pts.push([x, -z * sinI, z * cosI]);
  }
  const positions = new Float32Array(segments * 2 * 3);
  const colors = new Float32Array(segments * 2 * 4);
  for (let i = 0; i < segments; i++) {
    const a = pts[i], b = pts[i + 1];
    const base = i * 2;
    positions[base * 3] = a[0]; positions[base * 3 + 1] = a[1]; positions[base * 3 + 2] = a[2];
    positions[(base + 1) * 3] = b[0]; positions[(base + 1) * 3 + 1] = b[1]; positions[(base + 1) * 3 + 2] = b[2];
    for (let k = 0; k < 2; k++) {
      colors[(base + k) * 4] = color[0];
      colors[(base + k) * 4 + 1] = color[1];
      colors[(base + k) * 4 + 2] = color[2];
      colors[(base + k) * 4 + 3] = 0.20;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 4));
  return geo;
}

// ---------------------------------------------------------------------------
// CoreView: 3D Supermassive Black Hole
// ---------------------------------------------------------------------------
class CoreView {
  constructor(scene, camera, galaxy) {
    this.scene = scene;
    this.camera = camera;
    this.galaxy = galaxy;
    this.currentRadius = 1.0;

    this.root = new THREE.Group();
    this.diskPivot = new THREE.Group();
    this.diskPivot.rotation.z = galaxy.coreTilt;
    this.diskPivot.rotation.x = 22.0 * DEG2RAD;
    this.root.add(this.diskPivot);

    this.horizon = new THREE.Mesh(
      new THREE.SphereGeometry(1, 36, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000 })
    );
    this.horizon.frustumCulled = false;
    this.horizon.renderOrder = 20;
    this.root.add(this.horizon);

    this.diskMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0.0 },
        uInnerColor: { value: new THREE.Vector3(...galaxy.coreInner) },
        uMidColor: { value: new THREE.Vector3(...galaxy.coreMid) },
        uOuterColor: { value: new THREE.Vector3(...galaxy.coreOuter) },
        uIntensity: { value: 1.35 },
      },
      vertexShader: CORE_DISK_3D_VERTEX,
      fragmentShader: CORE_DISK_3D_FRAGMENT,
    });
    this.disk = new THREE.Mesh(solar.makeRingGeometry(1.18, 4.15, 160), this.diskMat);
    this.disk.frustumCulled = false;
    this.disk.renderOrder = 22;
    this.diskPivot.add(this.disk);

    this.glowMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uInnerColor: { value: new THREE.Vector3(...galaxy.coreInner) },
        uMidColor: { value: new THREE.Vector3(...galaxy.coreMid) },
      },
      vertexShader: CORE_RING_HALO_VERTEX,
      fragmentShader: CORE_RING_HALO_FRAGMENT,
    });
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.glowMat);
    this.glow.frustumCulled = false;
    this.glow.renderOrder = 21;

    this.scene.add(this.root);
    this.scene.add(this.glow);
  }

  displayRadius(distanceKm) {
    const R = this.galaxy.radiusKm;
    const rNav = Math.min(CORE_PHYSICAL_CAP * R, CORE_ANGULAR_FACTOR * Math.max(distanceKm, 1.0));
    const closeT = Math.max(0.0, 1.0 - distanceKm / (CORE_CLOSE_FACTOR * R));
    const rClose = CORE_PHYSICAL_CAP * R * (closeT ** 1.5);
    return Math.max(rNav, rClose, R * 1.0e-5);
  }

  update(originAbs, cameraAbs, simTime) {
    const toCenter = vSub(this.galaxy.centerKm, cameraAbs);
    const distance = Math.max(1.0, vNorm(toCenter));
    const radius = this.displayRadius(distance);
    this.currentRadius = radius;

    const maxRenderD = Math.min(this.camera.far * 0.25, 2.0e8);
    const minRenderD = Math.max(this.camera.near * 12.0, 500.0);
    const renderD = Math.min(Math.max(distance, minRenderD), Math.max(maxRenderD, minRenderD));
    const scaleF = renderD / distance;
    const camLocal = vSub(cameraAbs, originAbs);
    const rx = camLocal[0] + (toCenter[0] / distance) * renderD;
    const ry = camLocal[1] + (toCenter[1] / distance) * renderD;
    const rz = camLocal[2] + (toCenter[2] / distance) * renderD;

    const horizonR = radius * scaleF * 0.28;
    const haloR = horizonR / 0.28;
    this.root.position.set(rx, ry, rz);
    this.horizon.scale.setScalar(horizonR);
    this.disk.scale.setScalar(horizonR);
    this.diskMat.uniforms.uTime.value = simTime;
    this.glow.position.set(rx, ry, rz);
    this.glow.scale.set(haloR, haloR, 1.0);
    this.glow.lookAt(this.camera.position);
  }

  destroy() {
    this.scene.remove(this.root);
    this.scene.remove(this.glow);
    this.horizon.geometry.dispose();
    this.horizon.material.dispose();
    this.disk.geometry.dispose();
    this.diskMat.dispose();
    this.glow.geometry.dispose();
    this.glowMat.dispose();
  }
}

// ---------------------------------------------------------------------------
// GalaxyView, UniverseLayer, SkyLayer, LocalSystemView, SystemView
// ---------------------------------------------------------------------------
class GalaxyView {
  constructor(scene, camera, galaxy) {
    this.scene = scene;
    this.galaxy = galaxy;
    const data = gen.generateGalaxyParticles(galaxy);
    this.points = makePointEntity(data.positions, data.colors, data.sizes, data.phases, {
      brightness: 2.8, pointScale: 1.5, renderOrder: 10,
    });
    this.scene.add(this.points);
    this.brightness = 0.0;
    this.core = new CoreView(scene, camera, galaxy);
  }

  update(originAbs, cameraAbs, simTime, visible = true, forceCloud = false) {
    const g = this.galaxy;
    const dist = vDist(g.centerKm, cameraAbs);
    let fade = Math.min(1.0, Math.max(0.0, (dist / g.radiusKm - 0.50) / 0.32));
    if (forceCloud) fade = Math.max(fade, 1.0);
    if (!visible) fade = 0.0;
    this.brightness = fade;
    this.points.position.set(g.centerKm[0] - originAbs[0], g.centerKm[1] - originAbs[1], g.centerKm[2] - originAbs[2]);
    this.points.visible = fade > 0.002;
    this.points.material.uniforms.uBrightness.value = 2.8 * Math.max(1.0e-4, fade);
    this.points.material.uniforms.uTime.value = simTime;
    this.core.update(originAbs, cameraAbs, simTime);
    this.core.root.visible = visible;
    this.core.glow.visible = visible;
  }

  destroy() {
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
    this.core.destroy();
  }
}

class UniverseLayer {
  constructor(scene, field) {
    this.scene = scene;
    this.field = field;
    this.cellKey = null;
    this.anchorKm = [0, 0, 0];
    this.entity = null;
    this.galaxies = [];
  }

  ensure(cameraAbs) {
    const cell = this.field.hash.coords(cameraAbs);
    const ck = `${cell[0]},${cell[1]},${cell[2]}`;
    if (this.entity && ck === this.cellKey) return;
    this.clear();
    this.cellKey = ck;
    this.anchorKm = gen.sectorCenterKm(cell, gen.GALAXY_SECTOR_SIZE_KM);
    const palette = { spiral: [0.60, 0.78, 1.0], elliptical: [1.0, 0.85, 0.62], irregular: [0.60, 0.96, 0.90] };
    const rng = gen.makeRng(this.field.seed, "universe-layer");
    const list = [];
    for (const sector of gen.neighborSectors(cell, UNIVERSE_RADIUS_CELLS)) {
      const g = this.field.galaxyForSector(sector);
      if (g) list.push(g);
    }
    this.galaxies = list;
    if (list.length === 0) return;

    const positions = new Float32Array(list.length * 3);
    const colors = new Float32Array(list.length * 4);
    const sizes = new Float32Array(list.length);
    const phases = new Float32Array(list.length);
    list.forEach((g, i) => {
      positions[i * 3] = g.centerKm[0] - this.anchorKm[0];
      positions[i * 3 + 1] = g.centerKm[1] - this.anchorKm[1];
      positions[i * 3 + 2] = g.centerKm[2] - this.anchorKm[2];
      const base = palette[g.kind] || palette.spiral;
      const jit = rng.uniform(0.82, 1.12);
      colors[i * 4] = base[0] * jit;
      colors[i * 4 + 1] = base[1] * jit;
      colors[i * 4 + 2] = base[2] * jit;
      colors[i * 4 + 3] = rng.uniform(0.55, 1.0);
      sizes[i] = 4.0 + 9.0 * Math.min(1.0, g.radiusLy / 45_000.0);
      phases[i] = rng.random();
    });
    this.entity = makePointEntity(positions, colors, sizes, phases, {
      brightness: 1.7, pointScale: 1.0, renderOrder: UNIVERSE_BIN,
    });
    this.entity.visible = false;
    this.scene.add(this.entity);
  }

  update(originAbs, simTime, visible) {
    if (!this.entity) return;
    this.entity.position.set(
      this.anchorKm[0] - originAbs[0],
      this.anchorKm[1] - originAbs[1],
      this.anchorKm[2] - originAbs[2]
    );
    this.entity.visible = visible;
    if (visible) this.entity.material.uniforms.uTime.value = simTime;
  }

  clear() {
    if (this.entity) {
      this.scene.remove(this.entity);
      this.entity.geometry.dispose();
      this.entity.material.dispose();
      this.entity = null;
    }
    this.cellKey = null;
    this.galaxies = [];
  }

  destroy() {
    this.clear();
  }
}

class SkyLayer {
  constructor(scene, seed, homeGalaxy) {
    this.scene = scene;
    this.seed = seed;
    this.radiusKm = 1.5e6;

    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(this.radiusKm * 1.08, 48, 32),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthTest: false,
        depthWrite: false,
        vertexShader: SKY_DOME_VERTEX,
        fragmentShader: SKY_DOME_FRAGMENT,
      })
    );
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    this.scene.add(this.dome);

    const neb = gen.generateSkyNebula(seed);
    const nebPos = new Float32Array(neb.directions.length);
    for (let i = 0; i < nebPos.length; i++) nebPos[i] = neb.directions[i] * this.radiusKm * 1.02;
    this.nebula = makePointEntity(nebPos, neb.colors, neb.sizes, neb.phases, {
      brightness: 0.38, twinkleStrength: 0.04, renderOrder: -2,
    });
    this.scene.add(this.nebula);

    const stars = gen.generateSkyStars(seed);
    const starPos = new Float32Array(stars.directions.length);
    for (let i = 0; i < starPos.length; i++) starPos[i] = stars.directions[i] * this.radiusKm;
    this.stars = makePointEntity(starPos, stars.colors, stars.sizes, stars.phases, {
      brightness: 1.32, twinkleStrength: 0.68, renderOrder: 0,
    });
    this.scene.add(this.stars);

    const spikes = gen.generateSkyHeroSpikes(seed);
    const spPos = new Float32Array(spikes.directions.length);
    for (let i = 0; i < spPos.length; i++) spPos[i] = spikes.directions[i] * this.radiusKm * 0.99;
    this.heroSpikes = makePointEntity(spPos, spikes.colors, spikes.sizes, spikes.phases, {
      brightness: 1.25, renderOrder: 2, isSpike: true,
    });
    this.scene.add(this.heroSpikes);

    this._bands = new Map();
    this._bandOrder = [];
    this.bandKey = null;
    this.ensureBand(homeGalaxy);
  }

  ensureBand(galaxy) {
    const key = galaxy.key;
    if (key === this.bandKey) return;
    this.bandKey = key;
    for (const ent of this._bands.values()) ent.visible = false;
    if (!this._bands.has(key)) {
      const data = gen.generateSkyBand(this.seed, galaxy);
      const pos = new Float32Array(data.directions.length);
      for (let i = 0; i < pos.length; i++) pos[i] = data.directions[i] * this.radiusKm * 1.01;
      const ent = makePointEntity(pos, data.colors, data.sizes, data.phases, {
        brightness: 1.0, renderOrder: 1,
      });
      this.scene.add(ent);
      this._bands.set(key, ent);
      this._bandOrder.push(key);
      if (this._bandOrder.length > 10) {
        const oldKey = this._bandOrder.shift();
        const old = this._bands.get(oldKey);
        this._bands.delete(oldKey);
        if (old) {
          this.scene.remove(old);
          old.geometry.dispose();
          old.material.dispose();
        }
      }
    }
    this._bands.get(key).visible = true;
  }

  hideBand() {
    this.bandKey = null;
    for (const ent of this._bands.values()) ent.visible = false;
  }

  update(cameraLocal, simTime) {
    const [x, y, z] = cameraLocal;
    this.dome.position.set(x, y, z);
    this.nebula.position.set(x, y, z);
    this.nebula.material.uniforms.uTime.value = simTime;
    this.stars.position.set(x, y, z);
    this.stars.material.uniforms.uTime.value = simTime;
    this.heroSpikes.position.set(x, y, z);
    this.heroSpikes.material.uniforms.uTime.value = simTime;
    for (const ent of this._bands.values()) {
      ent.position.set(x, y, z);
      ent.material.uniforms.uTime.value = simTime;
    }
  }

  destroy() {
    this.scene.remove(this.dome); this.dome.geometry.dispose(); this.dome.material.dispose();
    this.scene.remove(this.nebula); this.nebula.geometry.dispose(); this.nebula.material.dispose();
    this.scene.remove(this.stars); this.stars.geometry.dispose(); this.stars.material.dispose();
    this.scene.remove(this.heroSpikes); this.heroSpikes.geometry.dispose(); this.heroSpikes.material.dispose();
    for (const ent of this._bands.values()) {
      this.scene.remove(ent); ent.geometry.dispose(); ent.material.dispose();
    }
    this._bands.clear();
  }
}

class LocalSystemView {
  constructor(scene, camera, system) {
    this.scene = scene;
    this.camera = camera;
    this.system = system;
    this.planets = gen.proceduralPlanets(system);
    this.starRadiusKm = system.starRadiusKm;

    this.starGroup = new THREE.Group();
    this.scene.add(this.starGroup);
    this.starViews = [];

    const starSpecs = (system.stars && system.stars.length) ? system.stars : [{
      index: 0,
      name: system.name,
      starClass: system.starClass || "main",
      spectral: system.spectral,
      starColor: system.starColor,
      starRadiusKm: system.starRadiusKm,
      orbitRadiusKm: 0.0,
      orbitPhase: 0.0,
      orbitSpeedDegDay: 0.0,
      pulsarTiltRad: 0.0,
      pulsarSpinRadSec: 0.0,
    }];

    for (const st of starSpecs) {
      const anchor = new THREE.Group();
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(1, 32, 24),
        exotics.makeStarSurfaceMaterial(st.starColor, st.starClass)
      );
      sphere.scale.setScalar(st.starRadiusKm);
      anchor.add(sphere);

      let corona = null;
      let pulsarRig = null;
      let compactHalo = null;

      if (st.starClass === "red_hypergiant" || st.starClass === "blue_hypergiant") {
        corona = new THREE.Mesh(
          new THREE.SphereGeometry(1, 32, 24),
          exotics.makeHypergiantCoronaMaterial(st.starColor)
        );
        corona.scale.setScalar(st.starRadiusKm * 1.48);
        anchor.add(corona);
      } else if (st.starClass === "white_dwarf" || st.starClass === "neutron" || st.starClass === "pulsar") {
        compactHalo = new THREE.Mesh(
          new THREE.SphereGeometry(1, 24, 18),
          exotics.makeAtmosphereMaterial(st.starColor, st.starClass === "pulsar" ? 1.3 : 1.05)
        );
        compactHalo.scale.setScalar(st.starRadiusKm * 2.6);
        anchor.add(compactHalo);
      }

      let pulsarNebulas = [];
      let pulsarBeamMats = [];
      if (st.starClass === "pulsar") {
        pulsarRig = new THREE.Group();
        const beamTilt = new THREE.Group();
        beamTilt.rotation.z = st.pulsarTiltRad || 0.55;
        const rStar = st.starRadiusKm;
        const beamLen = Math.max(rStar * 34.0, 2.8e6);
        const baseOuter = rStar * 0.16;
        const tipOuter = rStar * 2.15;
        const baseCore = rStar * 0.06;
        const tipCore = rStar * 0.65;

        const outerMat = exotics.makePulsarBeamMaterial(st.starColor, false);
        const coreMat = exotics.makePulsarBeamMaterial(st.starColor, true);
        pulsarBeamMats.push(outerMat, coreMat);

        // Pinpoint-thin near the magnetic poles, gradually flaring outward
        const outerGeo = new THREE.CylinderGeometry(tipOuter, baseOuter, beamLen, 24, 1, true);
        outerGeo.translate(0, beamLen * 0.5, 0);
        const coreGeo = new THREE.CylinderGeometry(tipCore, baseCore, beamLen, 20, 1, true);
        coreGeo.translate(0, beamLen * 0.5, 0);

        const jetOuterN = new THREE.Mesh(outerGeo, outerMat);
        const jetCoreN = new THREE.Mesh(coreGeo, coreMat);
        const jetOuterS = new THREE.Mesh(outerGeo, outerMat);
        const jetCoreS = new THREE.Mesh(coreGeo, coreMat);
        jetOuterS.rotation.x = Math.PI;
        jetCoreS.rotation.x = Math.PI;

        beamTilt.add(jetOuterN, jetCoreN, jetOuterS, jetCoreS);
        pulsarRig.add(beamTilt);
        anchor.add(pulsarRig);

        // Surrounding pulsar wind nebula (layered blue-indigo drifting gas cloud)
        const nebGeo = new THREE.SphereGeometry(1, 32, 24);
        const scales = [rStar * 14.0, rStar * 24.0, rStar * 38.0];
        for (let ni = 0; ni < scales.length; ni++) {
          const nebMat = exotics.makePulsarNebulaMaterial(ni === 0 ? [0.42, 0.72, 1.0] : [0.22, 0.44, 0.92]);
          const nebMesh = new THREE.Mesh(nebGeo, nebMat);
          nebMesh.scale.setScalar(scales[ni]);
          nebMesh.rotation.set(ni * 0.8, ni * 1.3, ni * 0.5);
          nebMesh.frustumCulled = false;
          anchor.add(nebMesh);
          pulsarNebulas.push(nebMesh);
        }
      }

      // Orbit ring for binary/trinary companions
      let starOrbit = null;
      if (st.orbitRadiusKm > 0.0) {
        starOrbit = new THREE.LineSegments(
          makeRingLineGeometry(st.orbitRadiusKm, 0.0, st.starColor),
          solar.makeLineMaterial()
        );
        starOrbit.frustumCulled = false;
        this.starGroup.add(starOrbit);
      }

      this.starGroup.add(anchor);
      this.starViews.push({ spec: st, anchor, sphere, corona, pulsarRig, pulsarNebulas, pulsarBeamMats, compactHalo, starOrbit });
    }

    // Legacy alias kept for compatibility
    this.starAnchor = this.starGroup;

    this.orbitRoot = new THREE.Group();
    this.scene.add(this.orbitRoot);

    this.bodies = [];
    for (const rec of this.planets) {
      const aKm = rec.semiMajorAu * gen.KM_PER_AU;
      const orbit = new THREE.LineSegments(
        makeRingLineGeometry(aKm, rec.inclination, rec.tint),
        solar.makeLineMaterial()
      );
      orbit.frustumCulled = false;
      this.orbitRoot.add(orbit);

      const anchor = new THREE.Group();
      const tilt = new THREE.Group();
      tilt.rotation.z = rec.axialTiltDeg * DEG2RAD;
      anchor.add(tilt);

      const profile = rec.profile;
      const assets = exotics.getProceduralPlanetAssets(profile);
      const geo = exotics.makeDisplacedSphereGeometry(profile, 40, 28);
      const mat = exotics.makeProceduralPlanetMaterial(assets, profile);
      const sphere = new THREE.Mesh(geo, mat);
      sphere.scale.setScalar(rec.displayRadiusKm);
      sphere.frustumCulled = false;
      tilt.add(sphere);

      let atmoMesh = null;
      if (profile.atmosphere) {
        atmoMesh = new THREE.Mesh(
          new THREE.SphereGeometry(1, 28, 20),
          exotics.makeAtmosphereMaterial(profile.atmosphere.color, profile.atmosphere.intensity)
        );
        atmoMesh.scale.setScalar(rec.displayRadiusKm * profile.atmosphere.thickness);
        atmoMesh.frustumCulled = false;
        tilt.add(atmoMesh);
      }

      let ring = null;
      if (profile.rings && assets.ring) {
        ring = new THREE.Mesh(
          solar.makeRingGeometry(profile.rings.inner, profile.rings.outer, 128),
          exotics.makeRingShadowMaterial(assets.ring)
        );
        ring.scale.setScalar(rec.displayRadiusKm);
        ring.rotation.x = (profile.rings.tiltDeg || 0) * DEG2RAD * 0.25;
        ring.frustumCulled = false;
        tilt.add(ring);
      }

      this.scene.add(anchor);
      this.bodies.push({ record: rec, orbit, anchor, tilt, sphere, atmoMesh, ring, aKm, absPos: [...system.positionKm] });
    }
  }

  update(originAbs, simDays, show = true) {
    const sys = this.system;
    const starLocal = vSub(sys.positionKm, originAbs);
    const tSec = simDays * 125.0; // smooth animation clock independent of tiny dt
    this.starGroup.position.set(starLocal[0], starLocal[1], starLocal[2]);
    this.orbitRoot.position.set(starLocal[0], starLocal[1], starLocal[2]);
    this.starGroup.visible = show;
    this.orbitRoot.visible = show;

    const wallSec = performance.now() * 0.001;
    for (const sv of this.starViews) {
      const st = sv.spec;
      if (st.orbitRadiusKm > 0.0) {
        // Real-time visible binary/trinary orbital motion around the shared barycenter
        const radPerSec = 0.22 + (st.orbitSpeedDegDay || 4.0) * 0.045;
        const ang = st.orbitPhase + wallSec * radPerSec;
        sv.anchor.position.set(st.orbitRadiusKm * Math.cos(ang), 0, st.orbitRadiusKm * Math.sin(ang));
      } else {
        sv.anchor.position.set(0, 0, 0);
      }
      sv.sphere.rotation.y = wallSec * 0.12;
      if (sv.sphere.material.uniforms && sv.sphere.material.uniforms.uTime) {
        sv.sphere.material.uniforms.uTime.value = wallSec;
      }
      if (sv.corona) {
        sv.corona.material.uniforms.uTime.value = wallSec;
      }
      if (sv.pulsarRig) {
        const spin = (st.pulsarSpinRadSec || 4.0) * wallSec;
        sv.pulsarRig.rotation.y = spin;
        if (sv.pulsarBeamMats) {
          for (const bm of sv.pulsarBeamMats) bm.uniforms.uTime.value = wallSec;
        }
        if (sv.pulsarNebulas) {
          for (let ni = 0; ni < sv.pulsarNebulas.length; ni++) {
            const nm = sv.pulsarNebulas[ni];
            nm.material.uniforms.uTime.value = wallSec;
            nm.rotation.y += (ni % 2 === 0 ? 0.0004 : -0.00025);
          }
        }
      }
      if (sv.starOrbit) {
        sv.starOrbit.visible = show;
      }
    }

    const camPos = this.camera.position;
    const camAbs = [originAbs[0] + camPos.x, originAbs[1] + camPos.y, originAbs[2] + camPos.z];

    for (const body of this.bodies) {
      const rec = body.record;
      const angle = rec.phase + (TAU * simDays) / rec.periodDays;
      const x = body.aKm * Math.cos(angle);
      const z = body.aKm * Math.sin(angle);
      const sinI = Math.sin(rec.inclination), cosI = Math.cos(rec.inclination);
      const absPos = [sys.positionKm[0] + x, sys.positionKm[1] - z * sinI, sys.positionKm[2] + z * cosI];
      body.absPos = absPos;
      const local = vSub(absPos, originAbs);
      body.anchor.position.set(local[0], local[1], local[2]);
      body.anchor.visible = show;
      body.orbit.visible = show && vDist(absPos, camAbs) > 0.02 * gen.KM_PER_AU;
      const spin = ((simDays * 24.0) / Math.max(Math.abs(rec.spinHours), 0.25)) * 360.0 * 0.045 * (rec.spinHours < 0 ? -1 : 1);
      body.sphere.rotation.y = ((spin + rec.index * 41.0) % 360.0) * DEG2RAD;

      const l = vSub(starLocal, local);
      const ln = vNorm(l) || 1.0;
      const sdx = l[0] / ln, sdy = l[1] / ln, sdz = l[2] / ln;
      body.sphere.material.uniforms.uSunDir.value.set(sdx, sdy, sdz);
      body.sphere.material.uniforms.uCameraWorldPos.value.set(camPos.x, camPos.y, camPos.z);
      if (body.atmoMesh) {
        body.atmoMesh.material.uniforms.uSunDir.value.set(sdx, sdy, sdz);
      }
      if (body.ring) {
        body.ring.material.uniforms.uSunDir.value.set(sdx, sdy, sdz);
        body.ring.material.uniforms.uPlanetRadius.value = rec.displayRadiusKm;
        body.ring.material.uniforms.uPlanetPos.value.set(local[0], local[1], local[2]);
      }
    }
  }

  pickables() {
    return this.bodies.map((b) => [b.record.index, b.record, b.absPos, b.record.displayRadiusKm]);
  }

  destroy() {
    this.scene.remove(this.starGroup);
    this.scene.remove(this.orbitRoot);
    for (const b of this.bodies) {
      this.scene.remove(b.anchor);
      b.sphere.geometry?.dispose();
      b.sphere.material?.dispose();
      b.atmoMesh?.geometry?.dispose();
      b.atmoMesh?.material?.dispose();
      b.ring?.geometry?.dispose();
      b.ring?.material?.dispose();
    }
    this.bodies = [];
    this.starViews = [];
  }
}

class SystemView {
  constructor(scene, camera, system) {
    this.scene = scene;
    this.camera = camera;
    this.system = system;
    this.local = null;
    this.starPoint = null;
    if (!system.isSol) {
      this.starPoint = makePointEntity(
        new Float32Array([0, 0, 0]),
        new Float32Array([system.starColor[0], system.starColor[1], system.starColor[2], 1.0]),
        new Float32Array([system.pointSizePx]),
        new Float32Array([0.37]),
        { brightness: 1.9, renderOrder: 22 }
      );
      this.scene.add(this.starPoint);
    }
  }

  update(originAbs, cameraAbs, simDays, simTime, showLocal = true, showStar = true, isPinned = false) {
    const sys = this.system;
    if (this.starPoint) {
      const local = vSub(sys.positionKm, originAbs);
      this.starPoint.position.set(local[0], local[1], local[2]);
      this.starPoint.material.uniforms.uTime.value = simTime;
      this.starPoint.visible = showStar;
    }
    if (sys.isSol) return;
    const dist = vDist(sys.positionKm, cameraAbs);
    const keepLocal = Boolean(isPinned);
    if (!this.local && (dist < LOCAL_DETAIL_RADIUS_KM || keepLocal)) {
      this.local = new LocalSystemView(this.scene, this.camera, sys);
    } else if (this.local && dist > LOCAL_DETAIL_RADIUS_KM * 1.35 && !keepLocal) {
      this.local.destroy();
      this.local = null;
    }
    if (this.local) this.local.update(originAbs, simDays, showLocal);
  }

  destroy() {
    if (this.starPoint) {
      this.scene.remove(this.starPoint);
      this.starPoint.geometry.dispose();
      this.starPoint.material.dispose();
      this.starPoint = null;
    }
    if (this.local) {
      this.local.destroy();
      this.local = null;
    }
  }
}

// ---------------------------------------------------------------------------
// UniverseSandbox Application (1-to-1 from main.py)
// ---------------------------------------------------------------------------
export class UniverseSandbox {
  constructor(canvas, hudEls) {
    this.canvas = canvas;
    this.hudEls = hudEls;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" });
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(new THREE.Color(0.003, 0.005, 0.012), 1.0);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 2.0, HOME_FAR_KM);

    this.heldKeys = {};
    this.mouse = { vx: 0, vy: 0, x: 0, y: 0, right: false, locked: false, touchLook: false };

    this.seedLabel = gen.DEFAULT_SEED;
    this.field = null;
    this.sky = null;
    this.galaxyViews = new Map();
    this.systemViews = new Map();
    this._systemCache = new Map();
    this.nearbyGalaxies = [];
    this.activeGalaxy = null;
    this.focusGalaxy = null;
    this.universeLayer = null;

    this.scaleMode = 1;
    this.mouseCaptured = false;
    this._clickStart = null;
    this._labelPool = [];
    this._overUiEl = false;
    this._pinnedSys = null;
    this.surface = null;
    if (this.hudEls.speedMaxLabel) {
      this.hudEls.speedMaxLabel.textContent = formatSpeed(10.0 ** LOG_SPEED_MAX);
    }
    this.trackedTarget = null;
    this._trackedPos = null;
    this.hoverTarget = null;
    this.simTime = 0.0;
    this._streamTimer = 0.0;
    this._activePage = null;
    this._initializing = true;

    this.solar = new solar.SolarSystem(this.scene, this.camera);
    this.rig = new CameraRig(this.camera, {
      heldKeys: this.heldKeys,
      mouse: this.mouse,
      domElement: canvas,
    });

    this._bindEvents();
    this._initializing = false;
    this.loadUniverse(gen.DEFAULT_SEED, true);

    this._lastTime = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  applySeed(text) {
    this.loadUniverse(gen.normalizeSeedLabel(text), true);
  }

  randomizeSeed() {
    const prefixes = ["ORION", "VEGA", "LYRA", "NOVA", "CYGNUS", "DRACO", "ATLAS", "AQUILA", "CORVUS", "SIRIUS"];
    const label = `${prefixes[Math.floor(Math.random() * prefixes.length)]}-${100 + Math.floor(Math.random() * 9900)}`;
    this.hudEls.seedInput.value = label;
    this.applySeed(label);
  }

  _destroyViews() {
    for (const v of this.systemViews.values()) v.destroy();
    this.systemViews.clear();
    this._systemCache.clear();
    for (const v of this.galaxyViews.values()) v.destroy();
    this.galaxyViews.clear();
    if (this.sky) { this.sky.destroy(); this.sky = null; }
    if (this.universeLayer) { this.universeLayer.destroy(); this.universeLayer = null; }
    this.nearbyGalaxies = [];
    this.activeGalaxy = null;
    this.focusGalaxy = null;
    this.hoverTarget = null;
    this._pinnedSys = null;
    this._clearTracking();
  }

  loadUniverse(label, resetView = false) {
    this._initializing = true;
    this.seedLabel = gen.normalizeSeedLabel(label);
    this.launchToOrbit();
    this._destroyViews();

    const seedInt = gen.seedToInt(this.seedLabel);
    this.field = new gen.GalaxyField(seedInt);
    const home = this.field.homeGalaxy();
    this.sky = new SkyLayer(this.scene, seedInt, home);
    this.universeLayer = new UniverseLayer(this.scene, this.field);

    this.solar.simDays = 0.0;
    this.simTime = 0.0;
    this.solar.update([0, 0, 0], 0.0, true, true);
    this.spaceDestruction = new SpaceDestruction(this);
    this.audio = new StellarAudio();
    window.__stellarAudio = this.audio;

    if (resetView) {
      const [camAbs, lookAbs] = this.homePose();
      this.scaleMode = 1;
      this.focusGalaxy = null;
      this.rig.cancelTravel();
      this.rig.teleportImmediate(camAbs, lookAbs);
      this.rig.setClipPlanes(1500.0, HOME_FAR_KM);
      this.rig.setLogSpeed(SCALE_LOG_SPEED[1]);
      this.hudEls.seedInput.value = this.seedLabel;
    }

    this._streamTimer = 0.0;
    this._updateStreaming(true);
    this._updateWorld(0.0);
    this._updateClipPlanes();
    this._initializing = false;
  }

  homePose() {
    const earth = this.solar.bodyAbs("earth");
    return [vAdd(earth, HOME_OFFSET_KM), [...earth]];
  }

  goHome() {
    const [cam, look] = this.homePose();
    this.scaleMode = 1;
    this.focusGalaxy = null;
    this.rig.setLogSpeed(SCALE_LOG_SPEED[1]);
    const earth = this.solar.bodyAbs("earth");
    this._startTracking({
      kind: "body", key: "body:earth", name: "Earth",
      subtitle: this.solar.bodySpec("earth").info, absPos: [...earth], ref: "earth",
      radiusKm: this.solar.bodyRadiusKm("earth"),
    });
    this.rig.flyTo(cam, look, null, "Sol System");
  }

  _updateStreaming(allowAll = false) {
    const camAbs = this.rig.positionAbs;
    const nearby = this.field.galaxiesNear(camAbs, gen.GALAXY_NEIGHBOR_RADIUS);
    this.nearbyGalaxies = nearby;
    const desiredGal = new Map(nearby.map((g) => [g.key, g]));

    for (const [k, v] of this.galaxyViews.entries()) {
      if (!desiredGal.has(k)) { v.destroy(); this.galaxyViews.delete(k); }
    }
    let added = 0;
    for (const [k, g] of desiredGal.entries()) {
      if (this.galaxyViews.has(k)) continue;
      if (!allowAll && added >= STREAM_ADD_GALAXIES) break;
      this.galaxyViews.set(k, new GalaxyView(this.scene, this.camera, g));
      added++;
    }

    const desiredSys = new Map();
    const streamCells = this.scaleMode === 2 ? 3 : gen.SYSTEM_STREAM_CELLS;
    for (const g of nearby) {
      if (vDist(camAbs, g.centerKm) <= g.radiusKm * gen.SYSTEM_SPAWN_FACTOR) {
        const cell = gen.systemCameraCell(g, camAbs);
        const ck = `${cell[0]},${cell[1]},${cell[2]}|${streamCells}`;
        let list;
        const cached = this._systemCache.get(g.key);
        if (cached && cached.ck === ck) list = cached.list;
        else {
          list = gen.systemsNear(g, camAbs, streamCells);
          this._systemCache.set(g.key, { ck, list });
        }
        for (const s of list) desiredSys.set(s.key, s);
      }
    }
    if (this._pinnedSys) {
      desiredSys.set(this._pinnedSys.key, this._pinnedSys);
    }
    if (this.scaleMode === 3) {
      const focusG = this.focusGalaxy || nearby[0] || null;
      if (focusG) {
        for (const lm of gen.galaxyLandmarkSystems(focusG, 56)) {
          desiredSys.set(lm.key, lm);
        }
      }
    }
    for (const [k, v] of this.systemViews.entries()) {
      if (!desiredSys.has(k)) { v.destroy(); this.systemViews.delete(k); }
    }
    added = 0;
    for (const [k, s] of desiredSys.entries()) {
      if (this.systemViews.has(k)) continue;
      if (!allowAll && added >= STREAM_ADD_SYSTEMS) break;
      this.systemViews.set(k, new SystemView(this.scene, this.camera, s));
      added++;
    }

    let active = null;
    for (const g of nearby) {
      if (vDist(camAbs, g.centerKm) <= g.radiusKm * 1.38) { active = g; break; }
    }
    this.activeGalaxy = active;
    if (active) this.sky.ensureBand(active);
    else this.sky.hideBand();

    if (this.scaleMode === 3 && !this.rig.isTravelling && !this.trackedTarget) {
      this.focusGalaxy = active || nearby[0] || this.field.homeGalaxy();
    }
    if ((this.scaleMode === 3 || this.scaleMode === 4) && this.universeLayer) {
      this.universeLayer.ensure(camAbs);
    }
  }

  _updateWorld(dt) {
    const origin = this.rig.origin;
    const camAbs = this.rig.positionAbs;
    const editing = this._isEditing();
    const mode = this.scaleMode;

    this.solar.update(origin, dt, editing, mode === 1 || mode === 2);
    if (this.spaceDestruction) this.spaceDestruction.update(dt, origin, Boolean(this.surface), mode);
    if (this.audio) this.audio.update(this, dt);
    for (const v of this.galaxyViews.values()) {
      v.update(origin, camAbs, this.simTime, mode === 3 || mode === 4, mode === 3);
    }
    const showStars = mode === 2 || mode === 3;
    const showBodies = mode === 1 || mode === 2;
    for (const v of this.systemViews.values()) {
      const isPinned = this._pinnedSys && v.system.key === this._pinnedSys.key;
      if (isPinned && !v.local && !v.system.isSol) {
        v.local = new LocalSystemView(this.scene, this.camera, v.system);
      }
      v.update(origin, camAbs, this.solar.simDays, this.simTime, showBodies || isPinned, showStars || isPinned, isPinned);
    }
    this.sky.update(this.rig.positionLocal, this.simTime);
    if (this.universeLayer) {
      this.universeLayer.update(origin, this.simTime, mode === 3 || mode === 4);
    }
  }

  _updateClipPlanes() {
    const camAbs = this.rig.positionAbs;
    let nearest = Infinity;
    if (this.solar.visible) {
      for (const k of ["sun", ...this.solar.bodyKeys, "moon"]) {
        const [p, r] = this._solarBodyAbsRadius(k);
        nearest = Math.min(nearest, vDist(p, camAbs) - r);
      }
    }
    for (const v of this.systemViews.values()) {
      if (!v.local) continue;
      nearest = Math.min(nearest, vDist(v.system.positionKm, camAbs) - v.local.starRadiusKm);
      for (const b of v.local.bodies) {
        nearest = Math.min(nearest, vDist(b.absPos, camAbs) - b.record.displayRadiusKm);
      }
    }
    if (!Number.isFinite(nearest)) nearest = 1.0e12;
    const nearKm = Math.max(2.0, nearest * 0.0015);
    const farKm = Math.max(HOME_FAR_KM, nearKm * 5.0e6);
    this.rig.setClipPlanes(nearKm, farKm);
  }

  _solarBodyAbsRadius(key) {
    if (key === "sun") return [this.solar.sunAbs, solar.SUN_RADIUS_KM];
    if (key === "moon") return [this.solar.moonAbs, solar.MOON_RADIUS_KM];
    return [this.solar.bodyAbs(key), this.solar.bodyRadiusKm(key)];
  }

  _currentGalaxy() {
    if (this.scaleMode === 3 && this.focusGalaxy) return this.focusGalaxy;
    if (this.activeGalaxy) return this.activeGalaxy;
    if (this.nearbyGalaxies.length) return this.nearbyGalaxies[0];
    if (this.focusGalaxy) return this.focusGalaxy;
    return this.field ? this.field.homeGalaxy() : null;
  }

  _targetAbs(target) {
    if (target.kind === "body") return [...this._solarBodyAbsRadius(target.ref)[0]];
    if (target.kind === "proc_planet") {
      const v = this.systemViews.get(target.sysKey);
      if (v && v.local && v.local.bodies[target.index]) return [...v.local.bodies[target.index].absPos];
      return null;
    }
    if (target.kind === "system") return [...target.ref.positionKm];
    if (target.kind === "galaxy" || target.kind === "core") return [...target.ref.centerKm];
    return [...target.absPos];
  }

  _clearTracking() {
    this.trackedTarget = null;
    this._trackedPos = null;
  }

  _startTracking(target) {
    if (!["body", "proc_planet", "system", "core"].includes(target.kind)) {
      this._clearTracking();
      return;
    }
    const pos = this._targetAbs(target);
    if (!pos) { this._clearTracking(); return; }
    this.trackedTarget = target;
    this._trackedPos = pos;
  }

  toggleDynamicSpeed() {
    this.rig.dynamicSpeedEnabled = !this.rig.dynamicSpeedEnabled;
    if (!this.rig.dynamicSpeedEnabled) {
      this.rig.dynamicSpeedCapKmS = null;
      this.rig.dynamicSpeedActive = false;
    }
  }

  _updateDynamicSpeed() {
    const rig = this.rig;
    if (!rig.dynamicSpeedEnabled || rig.isTravelling) {
      rig.dynamicSpeedCapKmS = null;
      return;
    }
    const camAbs = rig.positionAbs;
    const k = this.heldKeys;
    const tm = rig.touchMove || { fwd: 0, strafe: 0, lift: 0 };
    const fwdIn = (k["w"] ? 1 : 0) - (k["s"] ? 1 : 0) + (tm.fwd || 0);
    const strIn = (k["d"] ? 1 : 0) - (k["a"] ? 1 : 0) + (tm.strafe || 0);
    const lftIn = (k[" "] ? 1 : 0) - (k["shift"] ? 1 : 0) + (tm.lift || 0);
    const fwd = rig.forward, right = rig.right, up = rig.up;
    let moveDir = [
      fwd[0] * fwdIn + right[0] * strIn + up[0] * lftIn,
      fwd[1] * fwdIn + right[1] * strIn + up[1] * lftIn,
      fwd[2] * fwdIn + right[2] * strIn + up[2] * lftIn,
    ];
    const mLen = vNorm(moveDir);
    if (mLen <= 1e-9) { rig.dynamicSpeedCapKmS = null; return; }
    moveDir = vScale(moveDir, 1.0 / mLen);

    const candidates = [];
    if (this.trackedTarget) {
      const pos = this._targetAbs(this.trackedTarget);
      if (pos) {
        const tk = this.trackedTarget.kind;
        const kind = (tk === "galaxy" || tk === "core") ? "galaxy" : (tk === "system" || this.trackedTarget.key === "body:sun") ? "star" : "planet";
        candidates.push([pos, this.trackedTarget.radiusKm || 0.0, kind]);
      }
    } else if (this.scaleMode === 1 || this.scaleMode === 2) {
      if (this.solar.visible) {
        for (const key of ["sun", ...this.solar.bodyKeys, "moon"]) {
        if (this.spaceDestruction && this.spaceDestruction.destroyedKeys.has("body:" + key)) continue;

          const [p, r] = this._solarBodyAbsRadius(key);
          candidates.push([p, r, key === "sun" ? "star" : "planet"]);
        }
      }
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        candidates.push([v.system.positionKm, v.local.starRadiusKm, "star"]);
        for (const [, , bAbs, bRad] of v.local.pickables()) candidates.push([bAbs, bRad, "planet"]);
      }
    } else if (this.scaleMode === 3) {
      const g = this._currentGalaxy();
      if (g) candidates.push([g.centerKm, g.radiusKm, "galaxy"]);
    } else if (this.scaleMode === 4 && this.nearbyGalaxies.length) {
      for (const g of this.nearbyGalaxies.slice(0, 4)) candidates.push([g.centerKm, g.radiusKm, "galaxy"]);
    }

    const vSlider = rig.speedKmS;
    const tBrake = this.scaleMode <= 2 ? 0.55 : 0.50;
    const minDot = this.scaleMode <= 2 ? 0.92 : 0.88;
    let bestCap = Infinity;

    for (const [pos, rad, kind] of candidates) {
      const toObj = vSub(pos, camAbs);
      const dist = vNorm(toObj);
      if (dist <= 1e-6) continue;
      if (vDot(moveDir, vScale(toObj, 1.0 / dist)) < minDot) continue;

      let stopDist;
      if (kind === "planet") stopDist = Math.max(rad * 1.4, 500.0);
      else if (kind === "star") stopDist = Math.max(rad * 1.6, 5.0e4);
      else if (this.scaleMode === 3 || (this.trackedTarget && this.trackedTarget.kind === "core")) {
        stopDist = Math.max(rad * 0.008, 40.0 * gen.KM_PER_LY);
      } else {
        stopDist = Math.max(rad * 0.02, 200.0 * gen.KM_PER_LY);
      }

      const remaining = dist - stopDist;
      if (remaining <= 0.0) { bestCap = 0.0; break; }
      const safe = remaining / tBrake;
      if (safe >= vSlider) continue;
      if (safe < bestCap) bestCap = safe;
    }

    rig.dynamicSpeedCapKmS = Number.isFinite(bestCap) ? bestCap : null;
  }

  nearestInterestTarget() {
    if (this.trackedTarget) {
      const pos = this._targetAbs(this.trackedTarget);
      if (pos) return { ...this.trackedTarget, absPos: pos };
    }
    const camAbs = this.rig.positionAbs;
    let best = null, bestDist = Infinity;
    const mode = this.scaleMode;
    if (mode === 1) {
      if (this.solar.visible) {
        for (const key of this.solar.bodyKeys) {
          const [p, r] = this._solarBodyAbsRadius(key);
          const d = vDist(p, camAbs);
          if (d < bestDist) {
            bestDist = d;
            best = { kind: "body", key: `body:${key}`, name: this.solar.bodySpec(key).name, absPos: [...p], ref: key, radiusKm: r };
          }
        }
      }
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        for (const [idx, rec, bAbs, rad] of v.local.pickables()) {
          const d = vDist(bAbs, camAbs);
          if (d < bestDist) {
            bestDist = d;
            best = { kind: "proc_planet", sysKey: v.system.key, index: idx, name: rec.name, absPos: [...bAbs], ref: rec, radiusKm: rad };
          }
        }
      }
    } else if (mode === 2) {
      for (const v of this.systemViews.values()) {
        const d = vDist(v.system.positionKm, camAbs);
        if (d < bestDist) {
          bestDist = d;
          best = { kind: "system", key: `sys:${v.system.key}`, name: v.system.name, absPos: [...v.system.positionKm], ref: v.system };
        }
      }
    } else if (mode === 3 && this.nearbyGalaxies.length) {
      const g = this.nearbyGalaxies[0];
      return { kind: "galaxy", key: `gal:${g.key}`, name: g.name, absPos: [...g.centerKm], ref: g, radiusKm: g.radiusKm };
    } else if (mode === 4 && this.universeLayer && this.universeLayer.galaxies.length) {
      for (const g of this.universeLayer.galaxies) {
        const d = vDist(g.centerKm, camAbs);
        if (d < bestDist) {
          bestDist = d;
          best = { kind: "galaxy", key: `gal:${g.key}`, name: g.name, absPos: [...g.centerKm], ref: g, radiusKm: g.radiusKm };
        }
      }
    }
    if (!best && this.nearbyGalaxies.length) {
      const g = this.nearbyGalaxies[0];
      best = { kind: "galaxy", key: `gal:${g.key}`, name: g.name, absPos: [...g.centerKm], ref: g, radiusKm: g.radiusKm };
    }
    return best;
  }

  _projectToScreen(absPos) {
    const rel = vSub(absPos, this.rig.positionAbs);
    const depth = vDot(rel, this.rig.forward);
    if (depth <= 1e-6) return null;
    const w = window.innerWidth, h = window.innerHeight;
    const k = h / (2.0 * Math.tan((this.camera.fov * DEG2RAD) * 0.5));
    const sx = w * 0.5 + (vDot(rel, this.rig.right) / depth) * k;
    const sy = h * 0.5 - (vDot(rel, this.rig.up) / depth) * k;
    return { sx, sy, depth, k };
  }

  pickTarget() {
    const w = window.innerWidth, h = window.innerHeight;
    const cx = this.mouseCaptured ? w * 0.5 : this.mouse.x;
    const cy = this.mouseCaptured ? h * 0.5 : this.mouse.y;
    const camAbs = this.rig.positionAbs;
    const candidates = [];

    if (this.scaleMode === 4 && this.universeLayer) {
      for (const g of this.universeLayer.galaxies) {
        const pr = this._projectToScreen(g.centerKm);
        if (!pr) continue;
        candidates.push({
          kind: "galaxy", key: `gal:${g.key}`, name: g.name, subtitle: gen.galaxyCatalog(g),
          absPos: g.centerKm, sx: pr.sx, sy: pr.sy, rPx: 18, ref: g, radiusKm: g.radiusKm,
        });
      }
    }
    if (this.scaleMode === 3) {
      for (const v of this.galaxyViews.values()) {
        const g = v.galaxy;
        const pr = this._projectToScreen(g.centerKm);
        if (!pr) continue;
        const dist = Math.max(1, vDist(g.centerKm, camAbs));
        const rPx = Math.max(20, (g.radiusKm / dist) * pr.k * 0.88);
        candidates.push({
          kind: "core", key: `core:${g.key}`, name: `${g.name}  ·  Core`,
          subtitle: "Supermassive black hole  ·  accretion disk",
          absPos: g.centerKm, sx: pr.sx, sy: pr.sy, rPx: Math.min(80, Math.max(22, rPx * 0.25)), ref: g, radiusKm: g.radiusKm,
        });
      }
    }
    if (this.scaleMode === 2 || this.scaleMode === 3) {
      for (const v of this.systemViews.values()) {
        if (v.system.isSol) continue;
        const pr = this._projectToScreen(v.system.positionKm);
        if (!pr) continue;
        const dist = vDist(v.system.positionKm, camAbs);
        const sp = gen.spectralInfo(v.system.spectral)[2] + (v.system.multiplicity >= 2 ? (v.system.multiplicity === 3 ? " · Trinary" : " · Binary") : "");
        const pl = v.system.planetCount === 1 ? "1 planet" : `${v.system.planetCount} planets`;
        candidates.push({
          kind: "system", key: `sys:${v.system.key}`, name: v.system.name,
          subtitle: `${sp}  ·  ${pl}  ·  ${formatDistance(dist)} away`,
          absPos: v.system.positionKm, sx: pr.sx, sy: pr.sy, rPx: 18, ref: v.system, radiusKm: v.system.starRadiusKm,
        });
      }
    }
    if (this.solar.visible && (this.scaleMode === 1 || this.scaleMode === 2)) {
      for (const key of ["sun", ...this.solar.bodyKeys, "moon"]) {
        if (this.spaceDestruction && this.spaceDestruction.destroyedKeys.has("body:" + key)) continue;

        const [p, r] = this._solarBodyAbsRadius(key);
        const pr = this._projectToScreen(p);
        if (!pr) continue;
        const dist = Math.max(1, vDist(p, camAbs));
        const rPx = Math.max(18, Math.min(180, Math.atan(r / dist) * pr.k * 1.15 + 6));
        const name = key === "sun" ? "Sun" : key === "moon" ? "Moon" : this.solar.bodySpec(key).name;
        const subtitle = key === "sun" ? solar.SUN_INFO : key === "moon" ? solar.MOON_INFO : this.solar.bodySpec(key).info;
        candidates.push({ kind: "body", key: `body:${key}`, name, subtitle, absPos: p, sx: pr.sx, sy: pr.sy, rPx, ref: key, radiusKm: r });
      }
    }
    // Planets of the procedural system we are currently visiting (1-to-1 from main.py _collect_targets).
    if (this.scaleMode === 1 || this.scaleMode === 2) {
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        for (const [idx, rec, bodyAbs, radius] of v.local.pickables()) {
          const pr = this._projectToScreen(bodyAbs);
          if (!pr) continue;
          const dist = Math.max(1, vDist(bodyAbs, camAbs));
          const rPx = Math.max(16, Math.min(180, Math.atan(radius / dist) * pr.k * 1.15 + 5));
          const kindLabel = rec.subtitleTag || (rec.kind === "gas" ? "Gas giant" : "Rocky planet");
          candidates.push({
            kind: "proc_planet",
            key: `proc:${v.system.key}:${idx}`,
            sysKey: v.system.key,
            index: idx,
            name: rec.name,
            subtitle: `${kindLabel}  ·  ${rec.semiMajorAu.toFixed(2)} AU  ·  ${formatDistance(dist)} away`,
            absPos: [...bodyAbs],
            sx: pr.sx,
            sy: pr.sy,
            rPx,
            ref: rec,
            radiusKm: radius,
          });
        }
      }
    }

    let best = null, bestScore = Infinity;
    for (const c of candidates) {
      const d = Math.hypot(cx - c.sx, cy - c.sy);
      if (d > c.rPx) continue;
      const score = (c.kind === "galaxy" ? 10 : 0) + d / Math.max(1, c.rPx);
      if (score < bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  setScaleMode(mode, fly = true) {
    if (!SCALE_MODE_NAMES[mode]) return;
    this.scaleMode = mode;
    this.rig.setLogSpeed(SCALE_LOG_SPEED[mode]);
    this.hoverTarget = null;
    if (mode === 3) {
      this.focusGalaxy = this.activeGalaxy || this.nearbyGalaxies[0] || this.field.homeGalaxy();
    }
    if (fly) this._flyForMode(mode);
  }

  _mode1Target() {
    const camAbs = this.rig.positionAbs;
    let best = null;
    let bestDist = Infinity;
    for (const v of this.systemViews.values()) {
      if (!v.local || v.system.isSol) continue;
      for (const [idx, rec, bAbs, radius] of v.local.pickables()) {
        const d = vDist(bAbs, camAbs);
        if (d < bestDist) {
          bestDist = d;
          best = {
            kind: "proc_planet",
            key: `proc:${v.system.key}:${idx}`,
            sysKey: v.system.key,
            index: idx,
            name: rec.name,
            subtitle: `${rec.kind} planet · ${rec.semiMajorAu.toFixed(2)} AU`,
            absPos: [...bAbs],
            radiusKm: radius,
          };
        }
      }
    }
    if (best) return best;
    const earth = this.solar.bodyAbs("earth");
    return {
      kind: "body",
      key: "body:earth",
      name: "Earth",
      subtitle: this.solar.bodySpec("earth").info,
      absPos: [...earth],
      ref: "earth",
      radiusKm: this.solar.bodyRadiusKm("earth"),
    };
  }

  _flyForMode(mode) {
    const camAbs = this.rig.positionAbs;
    if (mode === 1) {
      const target = this._mode1Target();
      if (target) this._launchTravel(target);
      return;
    }
    if (mode === 2) {
      const rawDir = [0.30, 0.88, 0.36];
      const dl = vNorm(rawDir) || 1.0;
      const dir = vScale(rawDir, 1.0 / dl);
      let bestView = null;
      let bestDist = Infinity;
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        const d = vDist(v.system.positionKm, camAbs);
        if (d < bestDist) { bestDist = d; bestView = v; }
      }
      const dSun = vDist(this.solar.sunAbs, camAbs);
      const nearSol = this.solar.visible && dSun < 0.05 * gen.KM_PER_LY;
      if (bestView && !nearSol) {
        const sys = bestView.system;
        const maxA = bestView.local.bodies.reduce((m, b) => Math.max(m, b.aKm), 2.0 * gen.KM_PER_AU);
        const radius = maxA * 1.45;
        this._clearTracking();
        this.rig.flyTo(vAdd(sys.positionKm, vScale(dir, radius)), sys.positionKm, null, `${sys.name} System`);
        return;
      }
      if (this.solar.visible || dSun < 0.08 * gen.KM_PER_LY) {
        this._clearTracking();
        this.rig.flyTo(vAdd(this.solar.sunAbs, vScale(dir, 42.0 * gen.KM_PER_AU)), this.solar.sunAbs, null, "Sol System");
        return;
      }
      if (this.systemViews.size > 0) {
        let nearest = null, nd = Infinity;
        for (const v of this.systemViews.values()) {
          const d = vDist(v.system.positionKm, camAbs);
          if (d < nd) { nd = d; nearest = v; }
        }
        if (nearest) {
          this._clearTracking();
          this.rig.flyTo(vAdd(nearest.system.positionKm, vScale(dir, 4.0 * gen.KM_PER_AU)), nearest.system.positionKm, null, `${nearest.system.name} System`);
          return;
        }
      }
      this._clearTracking();
      this.rig.flyTo(vAdd(this.solar.sunAbs, vScale(dir, 42.0 * gen.KM_PER_AU)), this.solar.sunAbs, null, "Sol System");
      return;
    }
    if (mode === 3) {
      const g = this._currentGalaxy();
      if (!g) return;
      this.focusGalaxy = g;
      this._launchTravel({ kind: "galaxy", key: `gal:${g.key}`, name: g.name, subtitle: gen.galaxyCatalog(g), absPos: g.centerKm, ref: g, radiusKm: g.radiusKm });
      return;
    }
    if (mode === 4) {
      const g = this._currentGalaxy();
      if (!g) return;
      const normal = [g.basis[0][1], g.basis[1][1], g.basis[2][1]];
      const bx = [g.basis[0][0], g.basis[1][0], g.basis[2][0]];
      const approach = vSub(camAbs, g.centerKm);
      const len = vNorm(approach);
      const aNorm = len > 1e-6 ? vScale(approach, 1.0 / len) : bx;
      const sideSign = vDot(aNorm, normal) >= 0 ? 1.0 : -1.0;
      const proj = vDot(aNorm, normal);
      const sideRaw = vSub(aNorm, vScale(normal, proj));
      const sideLen = vNorm(sideRaw);
      const side = sideLen > 1e-6 ? vScale(sideRaw, 1.0 / sideLen) : bx;
      const d = vAdd(vScale(normal, sideSign * 0.88), vScale(side, 0.45));
      const dl = vNorm(d) || 1.0;
      const dest = vAdd(g.centerKm, vScale(d, (3.4 * gen.GALAXY_SECTOR_SIZE_KM) / dl));
      this._clearTracking();
      this.rig.flyTo(dest, g.centerKm, null, "Universe Overview");
    }
  }

  _launchTravel(target) {
    if (["body", "proc_planet", "system", "core"].includes(target.kind)) this._startTracking(target);
    else this._clearTracking();
    this.flyToTarget(target);
  }

  _activateTarget(target) {
    let newMode = this.scaleMode;
    if (target.kind === "galaxy" || target.kind === "core") {
      newMode = 3;
      if (target.ref) this.focusGalaxy = target.ref;
    } else if (target.kind === "system") newMode = 2;
    else if (target.kind === "body" || target.kind === "proc_planet") newMode = 1;
    if (newMode !== this.scaleMode) this.setScaleMode(newMode, false);
    this._launchTravel(target);
  }

  flyToTarget(target) {
    const camAbs = this.rig.positionAbs;
    let dest, look;
    if (target.kind === "galaxy" || target.kind === "core") {
      const g = target.ref;
      const normal = [g.basis[0][1], g.basis[1][1], g.basis[2][1]];
      const bx = [g.basis[0][0], g.basis[1][0], g.basis[2][0]];
      const approach = vSub(camAbs, g.centerKm);
      const len = vNorm(approach);
      const aNorm = len > 1e-6 ? vScale(approach, 1 / len) : bx;
      const sideSign = vDot(aNorm, normal) >= 0 ? 1.0 : -1.0;
      const sideRaw = vSub(aNorm, vScale(normal, vDot(aNorm, normal)));
      const sideLen = vNorm(sideRaw);
      const side = sideLen > 1e-6 ? vScale(sideRaw, 1 / sideLen) : bx;
      const d = target.kind === "galaxy"
        ? vAdd(vScale(normal, sideSign * 0.88), vScale(side, 0.45))
        : vAdd(vScale(normal, sideSign * 0.94), vScale(side, 0.28));
      const dl = vNorm(d) || 1.0;
      const factor = target.kind === "galaxy" ? GALAXY_VISTA_FACTOR : CORE_APPROACH_FACTOR;
      dest = vAdd(g.centerKm, vScale(d, (g.radiusKm * factor) / dl));
      look = g.centerKm;
    } else if (target.kind === "system") {
      const sysPos = target.ref.positionKm;
      const inc = vSub(camAbs, sysPos);
      const len = vNorm(inc);
      const base = len > 1e-6 ? vScale(inc, 1 / len) : [0.55, 0.32, 0.77];
      const dir = vAdd(base, [0.14, 0.28, 0.20]);
      const dl = vNorm(dir) || 1.0;
      dest = vAdd(sysPos, vScale(dir, (SYSTEM_TARGET_OFFSET_AU * gen.KM_PER_AU) / dl));
      look = sysPos;
    } else {
      const bodyAbs = target.absPos;
      const radius = target.radiusKm || 10000;
      const inc = vSub(camAbs, bodyAbs);
      const l = vNorm(inc);
      const base = l > 1e-6 ? vScale(inc, 1 / l) : [0.55, 0.32, 0.77];
      const side = vCross(base, [0, 1, 0]);
      const sl = vNorm(side) || 1;
      const dir = vAdd(base, vAdd(vScale(side, 0.2 / sl), [0, 0.16, 0]));
      const dl = vNorm(dir) || 1;
      const factor = target.ref === "sun" ? 6.5 : 4.8;
      dest = vAdd(bodyAbs, vScale(dir, Math.max(radius * factor, 1500) / dl));
      look = bodyAbs;
    }
    this.rig.flyTo(dest, look, null, target.name);
    this.hoverTarget = null;
    if (this.hudEls.tooltip) this.hudEls.tooltip.style.display = "none";
    if (this.hudEls.hoverReticle) this.hudEls.hoverReticle.style.display = "none";
  }

  _galaxyRegion(galaxy, distance) {
    const frac = distance / Math.max(1.0, galaxy.radiusKm);
    if (frac < 0.20) return "GALACTIC CORE";
    if (frac < 0.60) return "INNER DISK";
    if (frac < 1.05) return "OUTER DISK";
    if (frac < 1.25) return "OUTER HALO";
    return "APPROACH";
  }

  locationBreadcrumb() {
    const camAbs = this.rig.positionAbs;
    if (this.rig.isTravelling && this.rig.travel) {
      const rem = vDist(this.rig.travel.endAbs, camAbs);
      return [
        `IN TRANSIT  ->  ${this.rig.travel.label.toUpperCase()}`,
        `${Math.round(this.rig.travelProgress * 100)}%  ·  ${formatDistance(rem)} remaining  ·  Esc cancels`,
      ];
    }
    const mode = this.scaleMode;
    if (mode === 4) {
      if (this.nearbyGalaxies.length) {
        const g = this.nearbyGalaxies[0];
        return ["UNIVERSE", `Nearest galaxy: ${g.name}  ·  ${formatDistance(vDist(g.centerKm, camAbs))}`];
      }
      return ["UNIVERSE", "Cosmic sectors"];
    }
    if (mode === 3) {
      const g = this.activeGalaxy || this.nearbyGalaxies[0] || this._currentGalaxy();
      return g ? [g.name.toUpperCase(), gen.galaxyCatalog(g)] : ["GALAXY", "Intergalactic space"];
    }
    for (const v of this.systemViews.values()) {
      if (!v.local || v.system.isSol) continue;
      const dStar = vDist(v.system.positionKm, camAbs);
      if (dStar < LOCAL_DETAIL_RADIUS_KM * 1.2) {
        const sys = v.system;
        const gal = this.field ? this.field.galaxyForSector(sys.galaxySector) : null;
        const galName = gal ? gal.name.toUpperCase() : "UNKNOWN GALAXY";
        const title = `${sys.name.toUpperCase()} — ${galName}`;
        if (mode === 1) {
          let bestP = null, bestPd = Infinity;
          for (const [, rec, bAbs] of v.local.pickables()) {
            const pd = vDist(bAbs, camAbs);
            if (pd < bestPd) { bestPd = pd; bestP = rec.name; }
          }
          if (bestP !== null) {
            return [title, `Nearest planet: ${bestP}  ·  ${formatDistance(bestPd)}`];
          }
        }
        const spectral = gen.spectralInfo(sys.spectral)[2];
        const planets = sys.planetCount === 0 ? "no planets" : (sys.planetCount === 1 ? "1 planet" : `${sys.planetCount} planets`);
        return [title, `${spectral}  ·  ${planets}  ·  ${formatDistance(dStar)} from star`];
      }
    }
    if (this.solar.visible) {
      const dSun = vDist(this.solar.sunAbs, camAbs);
      if (dSun < 0.08 * gen.KM_PER_LY) {
        const title = "SOL SYSTEM — MILKY WAY";
        if (mode === 1) {
          let bestK = "earth", bestD = Infinity;
          for (const k of this.solar.bodyKeys) {
            if (this.spaceDestruction && this.spaceDestruction.destroyedKeys.has("body:" + k)) continue;

            const d = vDist(this.solar.bodyAbs(k), camAbs);
            if (d < bestD) { bestD = d; bestK = k; }
          }
          return [title, `Nearest planet: ${this.solar.bodySpec(bestK).name}  ·  ${formatDistance(bestD)}`];
        }
        return [title, `8 planets  ·  ${formatDistance(dSun)} from the Sun`];
      }
    }
    if (this.nearbyGalaxies.length) {
      return [this.nearbyGalaxies[0].name.toUpperCase(), gen.galaxyCatalog(this.nearbyGalaxies[0])];
    }
    return ["UNIVERSE", "No galaxy in range"];
  }

  _updateScreenLabels() {
    const layer = this.hudEls.labelsLayer;
    if (!layer) return;
    const labels = [];
    const camAbs = this.rig.positionAbs;
    const w = window.innerWidth;
    const ht = window.innerHeight;
    const fovRad = (this.camera.fov * Math.PI) / 180.0;
    const kPx = (ht * 0.5) / Math.tan(fovRad * 0.5);
    const padX = w * 0.05;
    const topLim = 84;
    const botLim = ht - 108;

    if (this.scaleMode === 3) {
      const visGal = [];
      for (const v of this.galaxyViews.values()) {
        if (v.brightness < 0.22) continue;
        const pr = this._projectToScreen(v.galaxy.centerKm);
        if (!pr) continue;
        const d = Math.max(1.0, vDist(v.galaxy.centerKm, camAbs));
        const rPx = (v.galaxy.radiusKm / d) * kPx * 0.74;
        if (rPx < 24 || rPx > ht * 0.55) continue;
        const ly = pr.sy + rPx + 15;
        if (pr.sx < padX || pr.sx > w - padX || ly < topLim || ly > botLim) continue;
        visGal.push([rPx, v.galaxy.name.toUpperCase(), pr.sx, ly]);
      }
      visGal.sort((a, b) => b[0] - a[0]);
      for (const [, name, x, y] of visGal.slice(0, 22)) {
        labels.push([name, x, y, 12, "rgba(173, 214, 255, 0.88)"]);
      }
    }

    if (this.solar.visible && (this.scaleMode === 1 || this.scaleMode === 2)) {
      for (const key of ["sun", ...this.solar.bodyKeys, "moon"]) {
        if (this.spaceDestruction && this.spaceDestruction.destroyedKeys.has("body:" + key)) continue;

        const [bAbs, rad] = this._solarBodyAbsRadius(key);
        const pr = this._projectToScreen(bAbs);
        if (!pr) continue;
        const d = Math.max(1.0, vDist(bAbs, camAbs));
        const rPx = Math.atan(rad / d) * kPx;
        const ly = pr.sy + Math.max(rPx, 2) + 14;
        if (pr.sx < padX || pr.sx > w - padX || ly < topLim || ly > botLim) continue;
        let name, color;
        if (key === "sun") { name = "SUN"; color = "rgba(255, 224, 173, 0.92)"; }
        else if (key === "moon") { name = "MOON"; color = "rgba(204, 219, 240, 0.82)"; }
        else { name = key.toUpperCase(); color = "rgba(209, 230, 255, 0.88)"; }
        labels.push([name, pr.sx, ly, 11, color]);
      }
    }

    if (this.scaleMode === 1 || this.scaleMode === 2) {
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        const sys = v.system;
        const sp = this._projectToScreen(sys.positionKm);
        if (sp) {
          const d = Math.max(1.0, vDist(sys.positionKm, camAbs));
          const rPx = Math.atan(sys.starRadiusKm / d) * kPx;
          const ly = sp.sy + Math.max(rPx, 2) + 14;
          if (sp.sx >= padX && sp.sx <= w - padX && ly >= topLim && ly <= botLim) {
            const c = sys.starColor;
            labels.push([
              sys.name.toUpperCase(),
              sp.sx,
              ly,
              11.5,
              `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, 0.95)`,
            ]);
          }
        }
        for (const [, rec, bAbs, rad] of v.local.pickables()) {
          const pr = this._projectToScreen(bAbs);
          if (!pr) continue;
          const d = Math.max(1.0, vDist(bAbs, camAbs));
          const rPx = Math.atan(rad / d) * kPx;
          const ly = pr.sy + Math.max(rPx, 2) + 13;
          if (pr.sx < padX || pr.sx > w - padX || ly < topLim || ly > botLim) continue;
          labels.push([rec.name.toUpperCase(), pr.sx, ly, 10.5, "rgba(217, 237, 255, 0.88)"]);
        }
      }
    }

    while (this._labelPool.length < labels.length) {
      const el = document.createElement("div");
      el.className = "world-label";
      layer.appendChild(el);
      this._labelPool.push(el);
    }
    for (let i = 0; i < this._labelPool.length; i++) {
      const el = this._labelPool[i];
      if (i < labels.length) {
        const [text, x, y, size, color] = labels[i];
        el.style.display = "block";
        el.textContent = text;
        el.style.left = `${x.toFixed(1)}px`;
        el.style.top = `${y.toFixed(1)}px`;
        el.style.fontSize = `${size}px`;
        el.style.color = color;
      } else {
        el.style.display = "none";
      }
    }
  }

  refreshExotics() {
    const listEl = this.hudEls.exoticsList;
    if (!listEl || !this.field) return;
    const g = this._currentGalaxy();
    const camAbs = this.rig.positionAbs;
    const items = gen.findNearbyExotics(this.field, g, camAbs, 10, 6);
    listEl.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "exotic-empty";
      empty.textContent = "No exotic objects in nearby sectors.";
      listEl.appendChild(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `exotic-row cat-${item.category}`;
      const left = document.createElement("span");
      left.className = "exotic-name";
      left.textContent = item.name;
      const badge = document.createElement("span");
      badge.className = "exotic-badge";
      badge.textContent = item.typeLabel;
      const dist = document.createElement("span");
      dist.className = "exotic-dist";
      dist.textContent = formatDistance(item.distKm);
      row.appendChild(left);
      row.appendChild(badge);
      row.appendChild(dist);
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        this.jumpToExotic(item);
      });
      listEl.appendChild(row);
    }
  }

  jumpToExotic(item) {
    if (item.targetKind === "core" && item.galaxy) {
      this._pinnedSys = null;
      this._activateTarget({
        kind: "core",
        key: `core:${item.galaxy.key}`,
        name: `${item.galaxy.name}  ·  Core`,
        subtitle: "Supermassive black hole  ·  accretion disk",
        absPos: [...item.galaxy.centerKm],
        ref: item.galaxy,
        radiusKm: item.galaxy.radiusKm,
      });
      return;
    }
    if (item.system) {
      const sys = item.system;
      this._pinnedSys = sys;
      if (!this.systemViews.has(sys.key)) {
        this.systemViews.set(sys.key, new SystemView(this.scene, this.camera, sys));
      }
      const sv = this.systemViews.get(sys.key);
      if (!sv.local) sv.local = new LocalSystemView(this.scene, this.camera, sys);
      if (item.targetKind === "mega_planet") {
        const mr = (item.planetIndex !== undefined ? sv.local.bodies[item.planetIndex] : null)
          || sv.local.bodies.find((b) => b.record.hasRing)
          || sv.local.bodies[0];
        if (mr) {
          this._activateTarget({
            kind: "proc_planet",
            key: `proc:${sys.key}:${mr.record.index}`,
            sysKey: sys.key,
            index: mr.record.index,
            name: mr.record.name,
            subtitle: `${mr.record.subtitleTag}  ·  ${mr.record.semiMajorAu.toFixed(2)} AU`,
            absPos: [...mr.absPos],
            ref: mr.record,
            radiusKm: mr.record.displayRadiusKm,
          });
          return;
        }
      }
      this._activateTarget({
        kind: "system",
        key: `sys:${sys.key}`,
        name: sys.name,
        subtitle: `${gen.spectralInfo(sys.spectral)[2]}${sys.multiplicity >= 2 ? ` · ${sys.multiplicity === 3 ? "Trinary" : "Binary"}` : ""}`,
        absPos: [...sys.positionKm],
        ref: sys,
        radiusKm: sys.starRadiusKm,
      });
    }
  }

  _getLandableTarget() {
    if (this.surface) return null;
    if (this.trackedTarget && canLandOnTarget(this.trackedTarget)) {
      const pos = this._targetAbs(this.trackedTarget);
      if (pos) {
        const d = vDist(pos, this.rig.positionAbs);
        const rad = this.trackedTarget.radiusKm || 6371 * gen.DISPLAY_RADIUS_SCALE;
        if (d < Math.max(rad * 32.0, 5.0e6)) return this.trackedTarget;
      }
    }
    if (this.scaleMode === 1 || this.scaleMode === 2) {
      const camAbs = this.rig.positionAbs;
      let best = null, bestD = Infinity;
      if (this.solar.visible) {
        for (const k of [...this.solar.bodyKeys, "moon"]) {
          if (!SOL_SURFACE_PROFILES[k]) continue;
          const [p, r] = this._solarBodyAbsRadius(k);
          const d = vDist(p, camAbs);
          if (d < Math.max(r * 28.0, 4.5e6) && d < bestD) {
            bestD = d;
            best = {
              kind: "body",
              key: `body:${k}`,
              name: SOL_SURFACE_PROFILES[k].name,
              ref: k,
              radiusKm: r,
              absPos: [...p],
            };
          }
        }
      }
      for (const v of this.systemViews.values()) {
        if (!v.local || v.system.isSol) continue;
        for (const [idx, rec, bAbs, r] of v.local.pickables()) {
          const d = vDist(bAbs, camAbs);
          if (d < Math.max(r * 28.0, 4.5e6) && d < bestD) {
            bestD = d;
            best = {
              kind: "proc_planet",
              key: `proc:${v.system.key}:${idx}`,
              sysKey: v.system.key,
              index: idx,
              name: rec.name,
              ref: rec,
              radiusKm: r,
              absPos: [...bAbs],
            };
          }
        }
      }
      return best;
    }
    return null;
  }

  landOnPlanet() {
    if (this.surface) {
      this.launchToOrbit();
      return;
    }
    const t = this._getLandableTarget();
    if (!t) return;
    const profile = t.kind === "body"
      ? SOL_SURFACE_PROFILES[t.ref]
      : (t.ref && t.ref.profile ? t.ref.profile : null);
    if (!profile) return;

    this.rig.cancelTravel();
    this.hoverTarget = null;
    if (this.hudEls.hoverReticle) this.hudEls.hoverReticle.style.display = "none";
    if (this.hudEls.tooltip) this.hudEls.tooltip.style.display = "none";
    this.surface = new SurfaceWorld(t.name, profile);
    this.surface.resize(window.innerWidth, window.innerHeight);
    if (this.hudEls.labelsLayer) this.hudEls.labelsLayer.style.display = "none";
    if (this.hudEls.poiArrow) this.hudEls.poiArrow.style.display = "none";
    if (this.hudEls.poiLabel) this.hudEls.poiLabel.style.display = "none";
    if (this.hudEls.touchUp) this.hudEls.touchUp.textContent = "JMP";
  }

  launchToOrbit() {
    if (!this.surface) return;
    this.surface.dispose();
    this.surface = null;
    if (this.hudEls.labelsLayer) this.hudEls.labelsLayer.style.display = "block";
    if (this.hudEls.touchUp) this.hudEls.touchUp.textContent = "UP";
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  _isEditing() {
    return document.activeElement === this.hudEls.seedInput;
  }

  _bindEvents() {
    const h = this.hudEls;
    const togglePage = (page) => {
      this._activePage = this._activePage === page ? null : page;
      h.panelSettings.classList.toggle("open", this._activePage === "settings");
      h.panelControls.classList.toggle("open", this._activePage === "controls");
      h.panelInfo.classList.toggle("open", this._activePage === "info");
      if (h.panelExotics) h.panelExotics.classList.toggle("open", this._activePage === "exotics");
      if (this._activePage === "exotics") this.refreshExotics();
    };
    h.btnSettings.addEventListener("click", () => togglePage("settings"));
    h.btnControls.addEventListener("click", () => togglePage("controls"));
    h.btnInfo.addEventListener("click", () => togglePage("info"));
    if (h.btnExotics) h.btnExotics.addEventListener("click", () => togglePage("exotics"));
    if (h.btnLand) h.btnLand.addEventListener("click", (e) => { e.stopPropagation(); this.landOnPlanet(); });
    if (h.btnRescanExotics) h.btnRescanExotics.addEventListener("click", () => this.refreshExotics());
    h.btnEngage.addEventListener("click", () => { this.applySeed(h.seedInput.value); h.seedInput.blur(); });
    h.btnRandom.addEventListener("click", () => this.randomizeSeed());
    h.seedInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { this.applySeed(h.seedInput.value); h.seedInput.blur(); }
      e.stopPropagation();
    });
    h.sensSlider.addEventListener("input", () => {
      this.rig.setLookSensitivity(parseFloat(h.sensSlider.value));
      h.sensReadout.textContent = `${this.rig.lookSensitivity.toFixed(2)}x`;
    });
    h.speedSlider.addEventListener("input", () => {
      this.rig.setSpeedFraction(parseFloat(h.speedSlider.value));
    });
    h.btnAutoSlow.addEventListener("click", () => this.toggleDynamicSpeed());
    h.btnFullscreen.addEventListener("click", () => this.toggleFullscreen());
    if (h.scaleToggle && h.scalePanel) {
      h.scaleToggle.addEventListener("click", (e) => {
        e.stopPropagation();
        const collapsed = h.scalePanel.classList.toggle("collapsed");
        h.scaleToggle.setAttribute("aria-expanded", String(!collapsed));
        if (h.scaleChevron) h.scaleChevron.textContent = collapsed ? "+" : "−";
      });
    }
    h.scaleButtons.forEach((btn) => {
      btn.addEventListener("click", () => this.setScaleMode(Number(btn.dataset.mode)));
    });

    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button === 2) { this.mouse.right = true; return; }
      if (e.button !== 0) return;
      this._clickStart = [e.clientX, e.clientY];
    });
    window.addEventListener("mouseup", (e) => {
      if (e.button === 2) { this.mouse.right = false; return; }
      if (e.button !== 0) return;
      const start = this._clickStart;
      this._clickStart = null;
      if (!start || this._overUiEl) return;
      const moved = Math.hypot(e.clientX - start[0], e.clientY - start[1]);
      if (moved >= 12) return;
      const isTouchUi = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
      if (isTouchUi) {
        if (!this.rig.isTravelling) {
          const t = this.pickTarget();
          if (t) this._activateTarget(t);
        }
        return;
      }
      if (!this.mouseCaptured || !this.mouse.locked) {
        const t = !this.rig.isTravelling ? this.pickTarget() : null;
        this.mouseCaptured = true;
        if (this.canvas.requestPointerLock && document.pointerLockElement !== this.canvas) {
          try {
            const p = this.canvas.requestPointerLock();
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {}
        }
        if (t) this._activateTarget(t);
      } else if (this.surface) {
        this.surface.fireWeapon();
      } else if (!this.rig.isTravelling) {
        const t = this.pickTarget();
        if (t) this._activateTarget(t);
      }
    });
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    document.addEventListener("pointerlockchange", () => {
      this.mouse.locked = document.pointerLockElement === this.canvas;
      this.mouseCaptured = this.mouse.locked;
    });
    document.addEventListener("mousemove", (e) => {
      this._overUiEl = !this.mouseCaptured && Boolean(e.target?.closest?.(".hud-interactive"));
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      if (this.mouse.locked || this.mouse.right) {
        this.mouse.vx += e.movementX / Math.max(1, window.innerHeight);
        this.mouse.vy += e.movementY / Math.max(1, window.innerHeight);
      }
    });
    window.addEventListener("wheel", (e) => {
      if (this.surface) { e.preventDefault(); this.surface.setWalkSpeed(this.surface.walkSpeed * (e.deltaY < 0 ? 1.25 : 0.80)); return; }
      if (!this.mouseCaptured && e.target?.closest?.(".hud-interactive")) return;
      this.rig.nudgeSpeed(e.deltaY < 0 ? 1.0 : -1.0);
    }, { passive: true });
    window.addEventListener("keydown", (e) => {
      if (this._isEditing()) {
        if (e.key === "Escape") h.seedInput.blur();
        return;
      }
      const k = e.key.toLowerCase();
      this.heldKeys[k] = true;
      if (k === "f11") { e.preventDefault(); this.toggleFullscreen(); }
      else if (k === "escape") {
        this.rig.cancelTravel();
        this._clearTracking();
        this.hoverTarget = null;
        this.mouseCaptured = false;
        document.exitPointerLock?.();
      } else if (k === "tab") {
        e.preventDefault();
        if (this.surface) this.surface.cycleWeapon();
        else if (this.spaceDestruction) this.spaceDestruction.cycleWeapon();
      } else if (k === "m") {
        e.preventDefault();
        this.mouseCaptured = !this.mouseCaptured;
        if (this.mouseCaptured) this.canvas.requestPointerLock?.();
        else document.exitPointerLock?.();
      } else if (k === "v") this.toggleDynamicSpeed();
      else if (k === "l") this.landOnPlanet();
      else if (this.surface && k === "]") this.surface.setWalkSpeed(this.surface.walkSpeed + (this.surface.walkSpeed >= 20 ? 10 : 3));
      else if (this.surface && k === "[") this.surface.setWalkSpeed(this.surface.walkSpeed - (this.surface.walkSpeed > 20 ? 10 : 3));
      else if (this.surface && k === "f") this.surface.fireWeapon();
      else if (this.surface && k === "r") this.surface.useWeapon();
      else if (!this.surface && this.spaceDestruction && k === "r") this.spaceDestruction.useWeapon();
      else if (k === "c") { if (this.surface) this.surface.clearCraters(); else if (this.spaceDestruction) this.spaceDestruction.resetAll(); }
      else if (k === "h") this.goHome();
      else if (["1", "2", "3", "4"].includes(k)) this.setScaleMode(Number(k));
    });
    window.addEventListener("keyup", (e) => { this.heldKeys[e.key.toLowerCase()] = false; });
    // Touch controls for mobile devices (look-drag, tap-to-pick, virtual joystick, UP/DN)
    let lookTouchId = null;
    let lookLastX = 0, lookLastY = 0;
    let tapStartX = 0, tapStartY = 0, tapMoved = 0;
    this.canvas.addEventListener("touchstart", (e) => {
      if (this._isEditing()) return;
      for (const t of e.changedTouches) {
        if (lookTouchId === null) {
          lookTouchId = t.identifier;
          lookLastX = t.clientX;
          lookLastY = t.clientY;
          tapStartX = t.clientX;
          tapStartY = t.clientY;
          tapMoved = 0;
          this.mouse.x = t.clientX;
          this.mouse.y = t.clientY;
          this.mouse.touchLook = true;
        }
      }
    }, { passive: true });
    this.canvas.addEventListener("touchmove", (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === lookTouchId) {
          e.preventDefault();
          const dx = t.clientX - lookLastX;
          const dy = t.clientY - lookLastY;
          lookLastX = t.clientX;
          lookLastY = t.clientY;
          tapMoved = Math.max(tapMoved, Math.hypot(t.clientX - tapStartX, t.clientY - tapStartY));
          this.mouse.x = t.clientX;
          this.mouse.y = t.clientY;
          this.mouse.vx += dx / Math.max(1, window.innerHeight * 0.85);
          this.mouse.vy += dy / Math.max(1, window.innerHeight * 0.85);
        }
      }
    }, { passive: false });
    const endLookTouch = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === lookTouchId) {
          lookTouchId = null;
          this.mouse.touchLook = false;
          if (tapMoved < 14 && !this.rig.isTravelling) {
            this.mouse.x = t.clientX;
            this.mouse.y = t.clientY;
            const target = this.pickTarget();
            if (target) this._activateTarget(target);
          }
        }
      }
    };
    this.canvas.addEventListener("touchend", endLookTouch, { passive: true });
    this.canvas.addEventListener("touchcancel", endLookTouch, { passive: true });

    if (!this.rig.touchMove) this.rig.touchMove = { fwd: 0, strafe: 0, lift: 0 };
    if (h.touchJoy && h.touchJoyKnob) {
      let joyPointerId = null;
      const clearJoyKeys = () => {
        this.heldKeys["w"] = false;
        this.heldKeys["s"] = false;
        this.heldKeys["a"] = false;
        this.heldKeys["d"] = false;
      };
      const updateJoy = (clientX, clientY) => {
        const rect = h.touchJoy.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const maxR = Math.max(20, rect.width * 0.42);
        let dx = clientX - cx;
        let dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) { dx = (dx / dist) * maxR; dy = (dy / dist) * maxR; }
        h.touchJoyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
        const sx = dx / maxR;
        const fy = -dy / maxR;
        this.rig.touchMove.strafe = sx;
        this.rig.touchMove.fwd = fy;
        // Fallback key flags in case camera_rig.js is cached
        this.heldKeys["d"] = sx > 0.25;
        this.heldKeys["a"] = sx < -0.25;
        this.heldKeys["w"] = fy > 0.25;
        this.heldKeys["s"] = fy < -0.25;
        if (this.rig.isTravelling && dist > 8) this.rig.cancelTravel();
      };
      const resetJoy = () => {
        joyPointerId = null;
        h.touchJoyKnob.style.transform = "translate(0px, 0px)";
        this.rig.touchMove.strafe = 0;
        this.rig.touchMove.fwd = 0;
        clearJoyKeys();
      };
      h.touchJoy.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (joyPointerId !== null) return;
        joyPointerId = e.pointerId;
        h.touchJoy.setPointerCapture?.(e.pointerId);
        updateJoy(e.clientX, e.clientY);
      });
      h.touchJoy.addEventListener("pointermove", (e) => {
        if (e.pointerId !== joyPointerId) return;
        e.preventDefault();
        e.stopPropagation();
        updateJoy(e.clientX, e.clientY);
      });
      const endJoy = (e) => {
        if (e.pointerId !== joyPointerId) return;
        e.stopPropagation();
        resetJoy();
      };
      h.touchJoy.addEventListener("pointerup", endJoy);
      h.touchJoy.addEventListener("pointercancel", endJoy);
      h.touchJoy.addEventListener("lostpointercapture", () => { if (joyPointerId !== null) resetJoy(); });
    }
    const bindLift = (btn, dir, keyName) => {
      if (!btn) return;
      let activeId = null;
      const start = (e) => {
        e.preventDefault();
        e.stopPropagation();
        activeId = e.pointerId;
        btn.setPointerCapture?.(e.pointerId);
        this.rig.touchMove.lift = dir;
        this.heldKeys[keyName] = true;
        if (this.rig.isTravelling) this.rig.cancelTravel();
        btn.classList.add("active");
      };
      const stop = (e) => {
        if (e && activeId !== null && e.pointerId !== undefined && e.pointerId !== activeId) return;
        activeId = null;
        if (this.rig.touchMove.lift === dir) this.rig.touchMove.lift = 0;
        this.heldKeys[keyName] = false;
        btn.classList.remove("active");
      };
      btn.addEventListener("pointerdown", start);
      btn.addEventListener("pointerup", stop);
      btn.addEventListener("pointercancel", stop);
      btn.addEventListener("lostpointercapture", () => stop(null));
    };
    bindLift(h.touchUp, 1, " ");
    bindLift(h.touchDown, -1, "shift");

    window.addEventListener("resize", () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      if (this.surface) this.surface.resize(window.innerWidth, window.innerHeight);
    });
  }

  _updateSurfaceHud() {
    const h = this.hudEls;
    const s = this.surface;
    if (!s) return;
    h.crumbTitle.textContent = `SURFACE · ${s.planetName.toUpperCase()}`;
    const atmoTxt = s.isGas ? "GAS CLOUD DECK" : (s.hasAtmosphere ? "ATMOSPHERE" : "AIRLESS");
    h.crumbSub.textContent = `${s.kind.toUpperCase()} · ${atmoTxt} · WASD WALK · SPACE JUMP · L ORBIT`;
    h.speedReadout.textContent = `${s.walkSpeed.toFixed(0)} m/s · SURFACE`;
    h.modeChip.textContent = "SURFACE MODE · ON FOOT";
    if (s.up) {
      const lat = (Math.asin(Math.max(-1, Math.min(1, s.up.y))) * 180) / Math.PI;
      const lon = (Math.atan2(s.up.x, s.up.z) * 180) / Math.PI;
      h.coordsText.textContent = `LAT ${lat.toFixed(1)}° LON ${lon.toFixed(1)}° · ALT ${(s.alt - s.eyeHeight).toFixed(1)}m`;
    } else {
      h.coordsText.textContent = `XZ ${s.pos.x.toFixed(1)}m, ${s.pos.z.toFixed(1)}m · ALT ${(s.pos.y - s.eyeHeight).toFixed(1)}m`;
    }
    if (h.btnLand) {
      h.btnLand.style.display = "block";
      h.btnLand.textContent = "LAUNCH TO ORBIT (L)";
      h.btnLand.classList.add("in-orbit");
    }
    if (h.transitBar) h.transitBar.style.display = "none";
    const isTouchUi = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    h.crosshair.style.display = !isTouchUi && this.mouseCaptured && !this._isEditing() ? "block" : "none";
  }

  _updateHud() {
    const h = this.hudEls;
    const rig = this.rig;
    const [line1, line2] = this.locationBreadcrumb();
    h.crumbTitle.textContent = line1;
    h.crumbSub.textContent = line2;

    const spd = rig.dynamicSpeedActive ? `${rig.effectiveSpeedLabel} · AUTO` : rig.dynamicSpeedEnabled ? `${rig.speedLabel} · AUTO` : rig.speedLabel;
    h.speedReadout.textContent = spd;
    const frac = Math.min(1, Math.max(0, rig.speedFraction));
    h.speedSlider.value = frac.toFixed(4);
    const pct = `${(frac * 100).toFixed(2)}%`;
    if (h.sliderFill) h.sliderFill.style.width = pct;
    if (h.sliderHandle) h.sliderHandle.style.left = pct;
    if (h.transitBar && h.transitFill) {
      if (rig.isTravelling && rig.travel) {
        h.transitBar.style.display = "block";
        h.transitFill.style.width = `${Math.min(100, Math.max(0, rig.travelProgress * 100)).toFixed(1)}%`;
      } else {
        h.transitBar.style.display = "none";
      }
    }
    h.btnAutoSlow.textContent = rig.dynamicSpeedEnabled ? "AUTO-SLOW: ON" : "AUTO-SLOW: OFF";
    h.btnAutoSlow.classList.toggle("active", rig.dynamicSpeedEnabled);
    h.scaleButtons.forEach((b) => b.classList.toggle("active", Number(b.dataset.mode) === this.scaleMode));
    const isTouchUi = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    h.crosshair.style.display = !isTouchUi && this.mouseCaptured && !this._isEditing() ? "block" : "none";

    const camAbs = rig.positionAbs;
    const sec = this.field.hash.coords(camAbs);
    const ly = camAbs.map((v) => v / gen.KM_PER_LY);
    h.modeChip.textContent = `MODE ${this.scaleMode} · ${SCALE_MODE_NAMES[this.scaleMode]}`;
    h.coordsText.textContent = `XYZ ${ly[0].toFixed(1)}, ${ly[1].toFixed(1)}, ${ly[2].toFixed(1)} ly · SEC ${sec[0]},${sec[1]},${sec[2]}`;
    h.infoSector.textContent = `${sec[0]}, ${sec[1]}, ${sec[2]}`;
    h.infoCore.textContent = this.nearbyGalaxies[0] ? formatDistance(vDist(this.nearbyGalaxies[0].centerKm, camAbs)) : "-";
    h.infoSystems.textContent = `${this.systemViews.size} loaded`;
    h.infoShifts.textContent = String(rig.originShifts);
    h.infoOffset.textContent = formatDistance(vNorm(rig.positionLocal));

    // Tooltip & snapping hover reticle
    if (this.hoverTarget && !this.rig.isTravelling) {
      const t = this.hoverTarget;
      const pr = this._projectToScreen(t.absPos);
      const w = window.innerWidth, ht = window.innerHeight;
      const sx = pr ? pr.sx : w * 0.5;
      const sy = pr ? pr.sy : ht * 0.5;
      if (h.hoverReticle) {
        h.hoverReticle.style.display = "block";
        h.hoverReticle.style.left = `${sx.toFixed(1)}px`;
        h.hoverReticle.style.top = `${sy.toFixed(1)}px`;
      }
      const kindMap = { galaxy: "GALAXY", core: "CORE", system: "STAR", body: "PLANET", proc_planet: "PLANET" };
      if (h.tooltipKind) h.tooltipKind.textContent = kindMap[t.kind] || "";
      h.tooltip.style.display = "block";
      h.tooltipName.textContent = t.name;
      h.tooltipSub.textContent = t.subtitle;
      const tx = Math.min(w - 260, Math.max(16, sx + 28));
      const ty = Math.min(ht - 130, Math.max(82, sy - 20));
      h.tooltip.style.left = `${tx.toFixed(1)}px`;
      h.tooltip.style.top = `${ty.toFixed(1)}px`;
    } else {
      h.tooltip.style.display = "none";
      if (h.hoverReticle) h.hoverReticle.style.display = "none";
    }

    if (h.btnLand) {
      const landable = this._getLandableTarget();
      if (landable) {
        h.btnLand.style.display = "block";
        h.btnLand.textContent = `LAND ON ${landable.name.toUpperCase()} (L)`;
        h.btnLand.classList.remove("in-orbit");
      } else {
        h.btnLand.style.display = "none";
      }
    }
    this._updateScreenLabels();

    // Nearest POI Arrow
    const target = this.nearestInterestTarget();
    if (!target || this._isEditing()) {
      h.poiArrow.style.display = "none";
      h.poiLabel.style.display = "none";
    } else {
      const rel = vSub(target.absPos, camAbs);
      const dist = vNorm(rel);
      const pr = this._projectToScreen(target.absPos);
      const w = window.innerWidth, ht = window.innerHeight;
      h.poiArrow.style.display = "block";
      h.poiLabel.style.display = "block";
      h.poiLabel.textContent = `${target.name.toUpperCase().slice(0, 16)} · ${formatDistance(dist)}`;
      if (pr && pr.sx > 60 && pr.sx < w - 60 && pr.sy > 60 && pr.sy < ht - 60) {
        h.poiArrow.style.left = `${pr.sx}px`;
        h.poiArrow.style.top = `${pr.sy - 26}px`;
        h.poiArrow.style.transform = "translate(-50%, -50%) rotate(180deg)";
        h.poiLabel.style.left = `${pr.sx}px`;
        h.poiLabel.style.top = `${pr.sy - 44}px`;
      } else {
        let dx = vDot(rel, rig.right);
        let dy = -vDot(rel, rig.up);
        if (Math.hypot(dx, dy) < 1e-6) dy = 1.0;
        const ang = Math.atan2(dy, dx);
        const rx = Math.max(120, w * 0.41);
        const ry = Math.max(90, ht * 0.36);
        const ax = w * 0.5 + Math.cos(ang) * rx;
        const ay = ht * 0.5 + Math.sin(ang) * ry;
        h.poiArrow.style.left = `${ax}px`;
        h.poiArrow.style.top = `${ay}px`;
        h.poiArrow.style.transform = `translate(-50%, -50%) rotate(${(ang * 180) / Math.PI + 90}deg)`;
        h.poiLabel.style.left = `${ax}px`;
        h.poiLabel.style.top = `${ay + (dy < 0 ? 20 : -20)}px`;
      }
    }
  }

  _loop(now) {
    requestAnimationFrame(this._loop);
    if (this._initializing || !this.field) return;
    const dt = Math.min(Math.max((now - this._lastTime) / 1000.0, 0.0), 0.1);
    this._lastTime = now;

    const editing = this._isEditing();
    if (editing && this.mouseCaptured) {
      this.mouseCaptured = false;
      document.exitPointerLock?.();
    }
    this.rig.controlsEnabled = !editing;
    this.rig.lookEnabled = !editing;
    this.rig.cursorLocked = this.mouseCaptured && !editing;

    if (this.surface) {
      if (!editing) {
        this.surface.update(dt, this.heldKeys, this.mouse, this.rig.touchMove, this.rig.lookSensitivity);
      }
      this.renderer.render(this.surface.scene, this.surface.camera);
      this._updateSurfaceHud();
      return;
    }

    if (this.trackedTarget) {
      const cur = this._targetAbs(this.trackedTarget);
      if (cur && this._trackedPos) {
        const delta = vSub(cur, this._trackedPos);
        if (vNorm(delta) > 0.0) this.rig.translateAbs(delta);
        this._trackedPos = cur;
      }
    }
    this._updateDynamicSpeed();
    this.rig.update(dt);
    if (this.trackedTarget && this.rig.manualInputDown()) this._clearTracking();
    this.simTime += dt;

    this._streamTimer -= dt;
    if (this._streamTimer <= 0.0) {
      this._updateStreaming(false);
      this._streamTimer = STREAM_INTERVAL;
    }
    this._updateWorld(dt);
    this._updateClipPlanes();

    this.hoverTarget = (!editing && !this.rig.isTravelling && !this._overUiEl) ? this.pickTarget() : null;
    this.renderer.render(this.scene, this.camera);
    this._updateHud();
  }
}
