/**
 * surface_mode.js — Deterministic 3D planetary surface landing & ground walking
 * mode for STELLAR ATLAS.
 *
 * Reuses each planet's deterministic seed profile (classification, palette,
 * craterDensity, ridgeFactor, lavaFactor, oceanLevel, atmosphere) to generate
 * matching 3D terrain (craters, ridged mountains, plains, lava fissures,
 * oceans, boulders), custom atmospheric sky dome / airless starfield, realistic
 * walking speed, planet-scaled gravity, and Space-to-jump physics.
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

function fbm2D(x, z, seed, octaves = 5) {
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

// Default deterministic profiles for hardcoded Solar System solid worlds
export const SOL_SURFACE_PROFILES = {
  mercury: {
    name: "Mercury",
    seedInt: 1011,
    classification: "rocky",
    radiusKm: 2439.7,
    craterDensity: 0.95,
    ridgeFactor: 0.6,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.20, 0.19, 0.18], [0.40, 0.38, 0.36], [0.58, 0.56, 0.53], [0.76, 0.74, 0.70]],
    atmosphere: null,
  },
  venus: {
    name: "Venus",
    seedInt: 2022,
    classification: "volcanic",
    radiusKm: 6051.8,
    craterDensity: 0.25,
    ridgeFactor: 0.75,
    lavaFactor: 0.55,
    oceanLevel: 0.0,
    palette: [[0.18, 0.11, 0.06], [0.46, 0.26, 0.12], [0.72, 0.48, 0.22], [1.00, 0.58, 0.16]],
    atmosphere: { color: [0.92, 0.68, 0.36], intensity: 0.9 },
  },
  earth: {
    name: "Earth",
    seedInt: 3033,
    classification: "oceanic",
    radiusKm: 6371.0,
    craterDensity: 0.05,
    ridgeFactor: 0.80,
    lavaFactor: 0.0,
    oceanLevel: 0.32,
    palette: [[0.06, 0.20, 0.46], [0.16, 0.44, 0.24], [0.44, 0.48, 0.36], [0.92, 0.94, 0.97]],
    atmosphere: { color: [0.38, 0.68, 1.00], intensity: 0.85 },
  },
  mars: {
    name: "Mars",
    seedInt: 4044,
    classification: "rocky",
    radiusKm: 3389.5,
    craterDensity: 0.65,
    ridgeFactor: 0.72,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.28, 0.11, 0.07], [0.58, 0.24, 0.14], [0.80, 0.42, 0.24], [0.92, 0.64, 0.42]],
    atmosphere: { color: [0.86, 0.50, 0.34], intensity: 0.55 },
  },
  moon: {
    name: "Moon",
    seedInt: 5055,
    classification: "rocky",
    radiusKm: 1737.4,
    craterDensity: 1.0,
    ridgeFactor: 0.52,
    lavaFactor: 0.0,
    oceanLevel: 0.0,
    palette: [[0.18, 0.18, 0.19], [0.38, 0.38, 0.40], [0.58, 0.58, 0.60], [0.80, 0.80, 0.82]],
    atmosphere: null,
  },
};

export function canLandOnTarget(target) {
  if (!target) return false;
  if (target.kind === "body") return Boolean(SOL_SURFACE_PROFILES[target.ref]);
  if (target.kind === "proc_planet") {
    const p = target.ref;
    return Boolean(p && p.kind !== "gas");
  }
  return false;
}

export class SurfaceWorld {
  constructor(planetName, profile) {
    this.planetName = planetName;
    this.profile = profile;
    this.seed = (profile.seedInt || 1337) >>> 0;
    this.kind = profile.classification || "rocky";
    this.hasAtmosphere = Boolean(profile.atmosphere);

    // Separate dedicated Three.js scene & camera in meters (no km floating-origin jitter!)
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.15, 2200);
    this.camera.rotation.order = "YXZ";

    // Physics tuning (realistic walking speed & planet-scaled gravity)
    const rKm = profile.radiusKm || 6371.0;
    const gScale = Math.min(1.65, Math.max(0.28, rKm / 6371.0));
    this.gravity = 15.0 * gScale; // snappy, fun video-game gravity
    this.jumpSpeed = 8.2 * Math.sqrt(gScale * 0.55 + 0.45);
    this.walkSpeed = 11.0; // ~11 m/s brisk exploration pace
    this.eyeHeight = 1.9;

    // Player state
    this.pos = new THREE.Vector3(0, 10, 0);
    this.velY = 0.0;
    this.grounded = false;
    this.yaw = 0.0;
    this.pitch = 0.0;
    this._jumpQueued = false;

    // Terrain parameters
    this.worldSize = 360;
    this.segments = 140;
    this.ridgeF = profile.ridgeFactor ?? 0.55;
    this.craterD = profile.craterDensity ?? 0.4;
    this.lavaF = profile.lavaFactor ?? 0.0;
    this.pal = profile.palette || [[0.2, 0.2, 0.2], [0.45, 0.45, 0.45], [0.7, 0.7, 0.7], [0.9, 0.9, 0.9]];
    this.heightScale = this.kind === "oceanic" ? 26.0 : (this.kind === "volcanic" ? 30.0 : 34.0);
    this.oceanY = this.kind === "oceanic" ? 0.0 : -9999.0;

    // Pre-generate deterministic impact craters across the walkable zone
    this.craters = [];
    if (this.craterD > 0.08) {
      const rng = mulberry32(this.seed + 77);
      const count = Math.round(14 + this.craterD * 26);
      for (let i = 0; i < count; i++) {
        this.craters.push([
          (rng() - 0.5) * this.worldSize * 0.92,
          (rng() - 0.5) * this.worldSize * 0.92,
          6.0 + rng() * 26.0,
          2.5 + rng() * 7.5,
        ]);
      }
    }

    this._buildSkyAndLighting();
    this._buildTerrain();
    this._buildBoulders();

    // Place player safely on terrain at spawn
    const h0 = this.sampleHeight(0, 0);
    this.pos.set(0, Math.max(h0, this.oceanY + 1.0) + this.eyeHeight + 0.5, 0);
    this._syncCamera();
  }

  sampleHeight(x, z) {
    // Low-frequency rolling plains + medium hills + ridged mountain ranges
    const nBase = fbm2D(x * 0.0085, z * 0.0085, this.seed, 5);
    const nRidgeRaw = fbm2D(x * 0.015 + 13.7, z * 0.015 - 9.2, this.seed + 313, 4);
    const ridge = Math.pow(1.0 - Math.abs(nRidgeRaw * 2.0 - 1.0), 1.85);
    const micro = (fbm2D(x * 0.06, z * 0.06, this.seed + 911, 2) - 0.5) * 1.4;

    let h = ((nBase - 0.44) * this.heightScale) + ridge * this.heightScale * 0.62 * this.ridgeF + micro;

    // Flatten lowlands gently on oceanic worlds
    if (this.kind === "oceanic") {
      h -= 2.2;
    }

    // Stamp deterministic impact craters (depressed bowl + raised rim)
    for (let i = 0; i < this.craters.length; i++) {
      const [cx, cz, cr, depth] = this.craters[i];
      const dx = x - cx, dz = z - cz;
      const d2 = dx * dx + dz * dz;
      const outer = cr * 1.28;
      if (d2 < outer * outer) {
        const d = Math.sqrt(d2);
        const t = d / cr;
        if (t < 0.80) {
          h -= depth * (1.0 - (t / 0.80) ** 2);
        } else if (t < 1.28) {
          const rt = (t - 0.80) / 0.48;
          h += depth * 0.34 * Math.sin(rt * Math.PI);
        }
      }
    }
    return h;
  }

  _buildSkyAndLighting() {
    if (this.hasAtmosphere) {
      const ac = this.profile.atmosphere.color;
      const horizon = new THREE.Color(ac[0] * 0.92 + 0.08, ac[1] * 0.92 + 0.08, ac[2] * 0.92 + 0.08);
      const zenith = new THREE.Color(ac[0] * 0.28, ac[1] * 0.32, ac[2] * 0.44);

      this.scene.background = horizon.clone();
      this.scene.fog = new THREE.FogExp2(horizon.getHex(), 0.0042);

      // Gradient atmospheric sky dome
      const skyGeo = new THREE.SphereGeometry(950, 32, 20);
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
            vec3 col = mix(uHorizon, uZenith, pow(h, 0.58));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      this.scene.add(new THREE.Mesh(skyGeo, skyMat));

      const hemi = new THREE.HemisphereLight(horizon.getHex(), 0x222633, 0.85);
      this.scene.add(hemi);
    } else {
      // Airless world: crisp black space & dense starfield right to the horizon
      this.scene.background = new THREE.Color(0x020308);
      const starCount = 1800;
      const positions = new Float32Array(starCount * 3);
      const rng = mulberry32(this.seed + 5555);
      for (let i = 0; i < starCount; i++) {
        const th = rng() * TAU;
        const ph = Math.acos(2 * rng() - 1);
        const r = 820;
        positions[i * 3] = r * Math.sin(ph) * Math.cos(th);
        positions[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.98 + 12;
        positions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      }
      const sGeo = new THREE.BufferGeometry();
      sGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const sMat = new THREE.PointsMaterial({ color: 0xeaf2ff, size: 1.8, sizeAttenuation: false });
      this.scene.add(new THREE.Points(sGeo, sMat));
    }

    // Visible sun/star disc in the sky
    const sunDir = new THREE.Vector3(0.55, 0.42, -0.72).normalize();
    const sunMesh = new THREE.Mesh(
      new THREE.SphereGeometry(28, 20, 16),
      new THREE.MeshBasicMaterial({ color: this.kind === "volcanic" ? 0xffd2a6 : 0xfff5dc })
    );
    sunMesh.position.copy(sunDir).multiplyScalar(760);
    this.scene.add(sunMesh);

    const sunLight = new THREE.DirectionalLight(0xfff4e0, this.hasAtmosphere ? 1.55 : 1.85);
    sunLight.position.copy(sunDir).multiplyScalar(200);
    this.scene.add(sunLight);

    const ambient = new THREE.AmbientLight(this.hasAtmosphere ? 0x6b7c99 : 0x242c3a, this.hasAtmosphere ? 0.45 : 0.35);
    this.scene.add(ambient);
  }

  _buildTerrain() {
    const geo = new THREE.PlaneGeometry(this.worldSize, this.worldSize, this.segments, this.segments);
    geo.rotateX(-Math.PI * 0.5);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = this.sampleHeight(x, z);
      pos.setY(i, y);
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const slope = 1.0 - Math.max(0.0, nrm.getY(i));
      const t = Math.min(1, Math.max(0, (y + 12.0) / (this.heightScale * 1.15)));
      let rgb;
      if (this.kind === "volcanic") {
        rgb = t < 0.45 ? lerpRgb(this.pal[0], this.pal[1], t / 0.45) : lerpRgb(this.pal[1], this.pal[2], (t - 0.45) / 0.55);
        const crack = Math.abs(fbm2D(x * 0.045, z * 0.045, this.seed + 411, 3) * 2.0 - 1.0);
        if (crack < 0.065 + this.lavaF * 0.045 && y < 3.0) {
          rgb = lerpRgb(rgb, this.pal[3], 0.85);
        }
      } else if (this.kind === "oceanic") {
        if (y < 0.4) rgb = this.pal[0];
        else if (slope > 0.28) rgb = lerpRgb(this.pal[2], this.pal[1], 0.35);
        else if (t < 0.65) rgb = lerpRgb(this.pal[1], this.pal[2], t / 0.65);
        else rgb = lerpRgb(this.pal[2], this.pal[3], (t - 0.65) / 0.35);
      } else {
        if (t < 0.38) rgb = lerpRgb(this.pal[0], this.pal[1], t / 0.38);
        else if (t < 0.72) rgb = lerpRgb(this.pal[1], this.pal[2], (t - 0.38) / 0.34);
        else rgb = lerpRgb(this.pal[2], this.pal[3], (t - 0.72) / 0.28);
        if (slope > 0.32) rgb = lerpRgb(rgb, this.pal[0], 0.32);
      }
      colors[i * 3] = rgb[0];
      colors[i * 3 + 1] = rgb[1];
      colors[i * 3 + 2] = rgb[2];
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: this.kind === "ice" ? 0.42 : 0.90,
      metalness: this.kind === "ice" ? 0.14 : 0.04,
      flatShading: false,
    });
    const terrain = new THREE.Mesh(geo, mat);
    this.scene.add(terrain);

    // Translucent ocean plane for oceanic worlds
    if (this.kind === "oceanic") {
      const wGeo = new THREE.PlaneGeometry(this.worldSize * 1.1, this.worldSize * 1.1);
      wGeo.rotateX(-Math.PI * 0.5);
      const wCol = new THREE.Color(this.pal[0][0] * 0.8 + 0.05, this.pal[0][1] * 1.15 + 0.08, this.pal[0][2] * 1.25 + 0.12);
      const wMat = new THREE.MeshStandardMaterial({
        color: wCol,
        transparent: true,
        opacity: 0.76,
        roughness: 0.16,
        metalness: 0.32,
      });
      const water = new THREE.Mesh(wGeo, wMat);
      water.position.y = this.oceanY;
      this.scene.add(water);
    }

    // Glowing magma pool plane for volcanic worlds
    if (this.kind === "volcanic") {
      const lGeo = new THREE.PlaneGeometry(this.worldSize * 1.1, this.worldSize * 1.1);
      lGeo.rotateX(-Math.PI * 0.5);
      const lMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(...this.pal[3]),
      });
      const lava = new THREE.Mesh(lGeo, lMat);
      lava.position.y = -7.2;
      this.scene.add(lava);
    }
  }

  _buildBoulders() {
    const rng = mulberry32(this.seed + 909);
    const count = 90;
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(this.pal[1][0], this.pal[1][1], this.pal[1][2]),
      roughness: this.kind === "ice" ? 0.35 : 0.92,
      metalness: 0.05,
    });
    const inst = new THREE.InstancedMesh(rockGeo, rockMat, count);
    const dummy = new THREE.Object3D();
    let placed = 0;
    for (let i = 0; i < count * 2 && placed < count; i++) {
      const x = (rng() - 0.5) * this.worldSize * 0.88;
      const z = (rng() - 0.5) * this.worldSize * 0.88;
      if (Math.hypot(x, z) < 8) continue;
      const y = this.sampleHeight(x, z);
      if (this.kind === "oceanic" && y < 0.6) continue;
      const s = 0.45 + rng() * 1.9;
      dummy.position.set(x, y + s * 0.32, z);
      dummy.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
      dummy.scale.set(s * (0.8 + rng() * 0.5), s * (0.55 + rng() * 0.5), s * (0.8 + rng() * 0.5));
      dummy.updateMatrix();
      inst.setMatrixAt(placed, dummy.matrix);
      placed++;
    }
    inst.count = placed;
    inst.instanceMatrix.needsUpdate = true;
    this.scene.add(inst);
  }

  queueJump() {
    this._jumpQueued = true;
  }

  _syncCamera() {
    this.camera.position.copy(this.pos);
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
  }

  update(dt, heldKeys, mouse, touchMove, lookSensitivity = 1.0) {
    // Mouse / touch look
    if (mouse.vx || mouse.vy) {
      const scale = 2.6 * lookSensitivity;
      this.yaw -= mouse.vx * scale;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch - mouse.vy * scale));
      mouse.vx = 0;
      mouse.vy = 0;
    }

    // Ground movement (WASD + mobile joystick)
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

    // Space (or mobile UP button) to jump
    if ((heldKeys[" "] || tm.lift > 0.5 || this._jumpQueued) && this.grounded) {
      this.velY = this.jumpSpeed;
      this.grounded = false;
    }
    this._jumpQueued = false;

    // Gravity & ground collision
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
