/**
 * destruction.js — Ephemeral planetary surface destruction system for STELLAR ATLAS.
 *
 * Features:
 *  - Rain down flaming meteors (single targeted shot OR continuous Meteor Rain barrage).
 *  - Deployable TNT charges: 1x, 10x, 100x, and thermonuclear NUKE.
 *  - Bold stylized comic/cel-shaded explosion VFX inspired by the reference burst:
 *      * White-hot jagged star core billboard
 *      * Sharp radial orange-yellow flame spikes tipped with crimson sparks
 *      * Billowing vivid orange-red fire lobes
 *      * Thick charcoal & dark-grey base smoke puff clouds with warm underlighting
 *      * Twisting dark ink smoke tendrils curling upward
 *      * Expanding ground shockwave ring + dynamic flash PointLight + camera shake
 *  - Dedicated towering animated NUKE mushroom cloud (blinding flash, Wilson dome,
 *    glowing rising stem, billowing orange-charcoal cap torus, ground surge ring).
 *  - Real-time sphere crater carving (zero persistence: leaving resets the planet).
 */

import * as THREE from "three";

const TAU = Math.PI * 2.0;

export const WEAPON_DEFS = {
  meteor_rain: { id: "meteor_rain", label: "METEOR RAIN", craterR: 0.022, depth: 0.018, rimH: 0.005, scale: 13,  shake: 0.42, fuse: 0.0,  isNuke: false, isRain: true },
  nuke:        { id: "nuke",        label: "NUKE",        craterR: 0.175, depth: 0.145, rimH: 0.042, scale: 112, shake: 5.80, fuse: 1.25, isNuke: true },
  molten:      { id: "molten",      label: "MOLTEN ZONE", craterR: 0.220, depth: 0.020, rimH: 0.004, scale: 68,  shake: 2.60, fuse: 0.0,  isNuke: false },
  quake:       { id: "quake",       label: "EARTHQUAKE",  craterR: 0.340, depth: 0.110, rimH: 0.014, scale: 52,  shake: 6.40, fuse: 0.0,  isNuke: false },
  bore:        { id: "bore",        label: "TUNNEL BORE", craterR: 0.048, depth: 0.030, rimH: 0.0,   scale: 14,  shake: 0.35, fuse: 0.0,  isNuke: false },
};

export const WEAPON_ORDER = ["meteor_rain", "nuke", "molten", "quake", "bore"];

function makeStarburstTexture() {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s; c.height = s;
  const ctx = c.getContext("2d");
  const cx = s / 2, cy = s / 2;

  ctx.clearRect(0, 0, s, s);
  const rays = 14;
  // Outer crimson-orange jagged spikes
  ctx.beginPath();
  for (let i = 0; i < rays * 2; i++) {
    const a = (i / (rays * 2)) * TAU - 0.12;
    const isOuter = i % 2 === 0;
    const r = isOuter ? (s * 0.44 * (0.72 + 0.28 * Math.sin(i * 3.7))) : (s * 0.15 * (0.8 + 0.2 * Math.cos(i * 2.1)));
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  const g1 = ctx.createRadialGradient(cx, cy, s * 0.04, cx, cy, s * 0.46);
  g1.addColorStop(0.0, "#ffffff");
  g1.addColorStop(0.28, "#fff46a");
  g1.addColorStop(0.58, "#ff6a00");
  g1.addColorStop(0.88, "#d91e00");
  g1.addColorStop(1.0, "rgba(180,0,0,0)");
  ctx.fillStyle = g1;
  ctx.fill();

  // Inner sharp white-gold star core
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const r = i % 2 === 0 ? s * 0.24 : s * 0.08;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "#fffde0";
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeSpikeTexture() {
  const w = 64, h = 256;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  // Sharp comic flame wedge pointing upward
  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0.0, "#ffffff");
  grad.addColorStop(0.22, "#ffe140");
  grad.addColorStop(0.55, "#ff5500");
  grad.addColorStop(0.88, "#c81800");
  grad.addColorStop(1.0, "rgba(200,24,0,0)");

  ctx.beginPath();
  ctx.moveTo(w * 0.14, h);
  ctx.lineTo(w * 0.34, h * 0.42);
  ctx.lineTo(w * 0.50, h * 0.02);
  ctx.lineTo(w * 0.66, h * 0.42);
  ctx.lineTo(w * 0.86, h);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Dark tiny ink tip / droplet flick at the top
  ctx.beginPath();
  ctx.ellipse(w * 0.50, h * 0.03, 3.2, 6.5, 0, 0, TAU);
  ctx.fillStyle = "#d41e00";
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function buildBasis(up) {
  const ref = Math.abs(up.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const right = new THREE.Vector3().crossVectors(ref, up).normalize();
  const fwd = new THREE.Vector3().crossVectors(up, right).normalize();
  return { right, fwd };
}

function makeSmokeTendrilGeo(seed, scale) {
  const pts = [];
  const a0 = seed * 2.39996;
  const tilt = 0.25 + (seed % 5) * 0.14;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const h = t * scale * (1.25 + (seed % 3) * 0.35);
    const wave = Math.sin(t * Math.PI * 3.1 + seed) * scale * 0.14 * (0.3 + t);
    const rad = t * scale * tilt + wave;
    pts.push(new THREE.Vector3(Math.cos(a0 + t * 0.7) * rad, h, Math.sin(a0 + t * 0.7) * rad));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 14, Math.max(0.18, scale * 0.032), 5, false);
}

function makeCaveRockTexture() {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s; c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#3a322c";
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 650; i++) {
    const x = Math.random() * s, y = Math.random() * s;
    const r = 4 + Math.random() * 18;
    const v = 30 + Math.floor(Math.random() * 48);
    ctx.fillStyle = `rgb(${v + 12},${v + 5},${v})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * (0.5 + Math.random() * 0.7), Math.random() * Math.PI, 0, TAU);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

export class DestructionSystem {
  constructor(world) {
    this.world = world;
    this.scene = world.scene;
    this.activeWeapon = "meteor_rain";
    this.meteorRain = false;
    this._rainTimer = 0;
    this.boreActive = false;
    this._boreTimer = 0;

    this.meteors = [];
    this.charges = [];
    this.explosions = [];
    this.activeQuakes = [];
    this._lastBorePos = null;
    this._wasUnderground = false;
    this.caveMeshes = [];
    this._caveRockTex = makeCaveRockTexture();
    const cGeo = new THREE.IcosahedronGeometry(7.8, 1);
    const cPos = cGeo.attributes.position;
    for (let i = 0; i < cPos.count; i++) {
      const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
      const jitter = 0.88 + 0.22 * Math.sin(vx * 0.7 + vy * 0.9) * Math.cos(vz * 0.8);
      cPos.setXYZ(i, vx * jitter, vy * jitter, vz * jitter);
    }
    cGeo.computeVertexNormals();
    this._caveChamberGeo = cGeo;
    this._caveMat = new THREE.MeshStandardMaterial({
      map: this._caveRockTex,
      roughness: 0.97,
      metalness: 0.04,
      side: THREE.BackSide,
    });
    this.shakeAmp = 0;

    this._starTex = makeStarburstTexture();
    this._spikeTex = makeSpikeTexture();

    this._sharedSphere = new THREE.SphereGeometry(1, 12, 10);
    this._sharedTorus = new THREE.TorusGeometry(1, 0.42, 12, 24);
    this._sharedRing = new THREE.RingGeometry(0.76, 1.0, 32);
    this._sharedRing.rotateX(-Math.PI / 2);
    this._sharedSpikePlane = new THREE.PlaneGeometry(1, 1);
    this._sharedSpikePlane.translate(0, 0.5, 0);
    this._sharedCyl = new THREE.CylinderGeometry(0.45, 0.55, 1.0, 12);
    this._sharedCyl.translate(0, 0.5, 0);
    this._sharedMeteorRock = new THREE.DodecahedronGeometry(1, 0);
    this._sharedMeteorTail = new THREE.ConeGeometry(1.25, 10, 6);
    this._sharedTendrils = [0, 1, 2, 3, 4].map((i) => makeSmokeTendrilGeo(i * 1.7 + 1.0, 1.0));
  }

  setWeapon(id) {
    if (WEAPON_DEFS[id]) this.activeWeapon = id;
  }

  cycleWeapon() {
    const idx = WEAPON_ORDER.indexOf(this.activeWeapon);
    this.activeWeapon = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
    return this.activeWeapon;
  }

  toggleMeteorRain() {
    this.meteorRain = !this.meteorRain;
    this._rainTimer = 0.05;
    return this.meteorRain;
  }

  toggleBore() {
    this.boreActive = !this.boreActive;
    this._boreTimer = 0;
    return this.boreActive;
  }

  useCurrentWeapon() {
    if (this.activeWeapon === "meteor_rain") {
      return { rainToggled: true, rainOn: this.toggleMeteorRain() };
    }
    if (this.activeWeapon === "bore") {
      return { boreToggled: true, boreOn: this.toggleBore() };
    }
    this.fireCurrent();
    return { rainToggled: false, rainOn: this.meteorRain, boreOn: this.boreActive };
  }

  triggerMoltenZone(targetDir) {
    if (window.__stellarAudio) window.__stellarAudio.playMolten();
    const up = targetDir.clone().normalize();
    const def = WEAPON_DEFS.molten;
    if (this.world.destroyPropsInRadius) {
      this.world.destroyPropsInRadius(up, def.craterR * 1.15);
    }
    if (this.world.lod.deformMolten) {
      this.world.lod.deformMolten(up.x, up.y, up.z, def.craterR);
    }
    // No comic explosion — just a warm low rumble shake!
    this.shakeAmp = Math.max(this.shakeAmp, 0.9);
  }

  triggerEarthquake(targetDir) {
    if (window.__stellarAudio) window.__stellarAudio.playEarthquake();
    const up = targetDir.clone().normalize();
    const { right, fwd } = buildBasis(up);
    const def = WEAPON_DEFS.quake;
    const segments = [];
    const branchCount = 6;
    for (let b = 0; b < branchCount; b++) {
      let a = (b / branchCount) * TAU + (Math.random() - 0.5) * 0.45;
      let cur = up.clone();
      const steps = 6;
      const stepLen = def.craterR / steps;
      for (let s = 0; s < steps; s++) {
        a += (Math.random() - 0.5) * 0.65;
        const dir2 = right.clone().multiplyScalar(Math.cos(a)).addScaledVector(fwd, Math.sin(a));
        const nxt = cur.clone().addScaledVector(dir2, stepLen).normalize();
        const w = 0.022 * (1.0 - s / (steps * 1.35));
        segments.push({ ax: cur.x, ay: cur.y, az: cur.z, bx: nxt.x, by: nxt.y, bz: nxt.z, w });
        // Occasional side branch
        if (s === 2 || s === 4) {
          const ba = a + (Math.random() > 0.5 ? 0.75 : -0.75);
          const bDir = right.clone().multiplyScalar(Math.cos(ba)).addScaledVector(fwd, Math.sin(ba));
          const bEnd = nxt.clone().addScaledVector(bDir, stepLen * 1.4).normalize();
          segments.push({ ax: nxt.x, ay: nxt.y, az: nxt.z, bx: bEnd.x, by: bEnd.y, bz: bEnd.z, w: w * 0.65 });
        }
        cur = nxt;
      }
    }
    // Queue segments to rip open progressively in real time (zero explosion effect!)
    const ordered = segments.map((seg, idx) => ({ seg, delay: (idx % 8) * 0.14 }));
    this.activeQuakes.push({
      queue: ordered,
      elapsed: 0,
      up,
      craterR: def.craterR,
    });
    if (this.world.destroyPropsInRadius) {
      this.world.destroyPropsInRadius(up, def.craterR * 0.45);
    }
    this.shakeAmp = Math.max(this.shakeAmp, def.shake * 0.85);
  }

  clearCraters() {
    this.world.terrainCfg.blastCraters = [];
    this.activeQuakes.length = 0;
    this.world.terrainCfg.boreNodes = [];
    this.world.terrainCfg.cavePortals = [];
    if (this.world.syncCavePortals) this.world.syncCavePortals();
    for (const cm of this.caveMeshes) this.scene.remove(cm);
    this.caveMeshes.length = 0;
    this._lastBorePos = null;
    this._wasUnderground = false;
    if (this.world.restoreAllProps) this.world.restoreAllProps();
    if (this.world.syncOceanBlasts) this.world.syncOceanBlasts();
    this.world.lod.rebuildAll(this.world.pos);
    this.world._computeDebugMetrics();
    if (this.world._renderDebugStats) this.world._renderDebugStats();
  }

  _aimDirOnSphere(maxDistRad = 0.22) {
    const cam = this.world.camera;
    const look = new THREE.Vector3();
    cam.getWorldDirection(look);
    const origin = this.world.pos.clone();
    // March forward along ray until we hit terrain or reach max distance
    const steps = 42;
    const stepLen = 10.0;
    const p = new THREE.Vector3();
    const d = new THREE.Vector3();
    for (let i = 1; i <= steps; i++) {
      p.copy(origin).addScaledVector(look, i * stepLen);
      const distR = p.length();
      d.copy(p).divideScalar(distR);
      const gr = this.world._groundRadiusAtDir(d.x, d.y, d.z);
      if (distR <= gr + 1.0) return d;
    }
    // Fallback: project forward tangent onto sphere ahead of player
    const ahead = this.world.up.clone().addScaledVector(this.world.forward, Math.min(maxDistRad, 0.09)).normalize();
    return ahead;
  }

  fireCurrent() {
    const targetDir = this._aimDirOnSphere();
    if (this.activeWeapon === "meteor_rain") {
      this.spawnMeteor(targetDir, 1.0);
    } else if (this.activeWeapon === "molten") {
      this.triggerMoltenZone(targetDir);
    } else if (this.activeWeapon === "quake") {
      this.triggerEarthquake(targetDir);
    } else if (this.activeWeapon === "bore") {
      this.toggleBore();
    } else if (WEAPON_DEFS[this.activeWeapon]) {
      this.spawnCharge(targetDir, WEAPON_DEFS[this.activeWeapon]);
    }
  }

  spawnMeteor(targetDir, sizeMul = 1.0) {
    if (this.meteors.length >= (this.maxActiveMeteors || 22)) return;
    const up = targetDir.clone().normalize();
    const { right, fwd } = buildBasis(up);
    const gr = this.world._groundRadiusAtDir(up.x, up.y, up.z);
    const impactPos = up.clone().multiplyScalar(gr);

    const startOffset = new THREE.Vector3()
      .addScaledVector(up, 280 + Math.random() * 140)
      .addScaledVector(right, (Math.random() - 0.5) * 180)
      .addScaledVector(fwd, (Math.random() - 0.5) * 180);
    const startPos = impactPos.clone().add(startOffset);

    const group = new THREE.Group();
    const rockRad = (2.8 + Math.random() * 2.2) * sizeMul;
    const rock = new THREE.Mesh(this._sharedMeteorRock, this._sharedMeteorRockMat);
    rock.scale.setScalar(rockRad); group.add(rock);

    const glow = new THREE.Mesh(this._sharedSphere, this._sharedMeteorGlowMat);
    glow.scale.setScalar(rockRad * 1.45); group.add(glow);

    const tail = new THREE.Mesh(this._sharedMeteorTail, this._sharedMeteorTailMat);
    tail.scale.setScalar(rockRad); tail.position.set(0, rockRad * 5.0, 0);
    group.add(tail);

    group.position.copy(startPos);
    const vel = new THREE.Vector3().subVectors(impactPos, startPos).normalize();
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), vel);
    this.scene.add(group);

    this.meteors.push({
      group, rock, up, impactPos,
      speed: 220 + Math.random() * 80,
      vel,
      trailTimer: 0,
      def: WEAPON_DEFS.meteor_rain,
      scaleMul: 0.85 + Math.random() * 0.45,
    });
  }

  spawnCharge(targetDir, def) {
    const up = targetDir.clone().normalize();
    const gr = this.world._groundRadiusAtDir(up.x, up.y, up.z);
    const groundPos = up.clone().multiplyScalar(gr + (def.isNuke ? 2.2 : 1.1));
    const startPos = up.clone().multiplyScalar(gr + (def.isNuke ? 38 : 16));

    const group = new THREE.Group();
    if (def.isNuke) {
      // Sleek dark-steel tactical nuke casing with glowing hazard band
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(1.1, 1.35, 3.8, 12),
        new THREE.MeshStandardMaterial({ color: 0x2a3038, metalness: 0.7, roughness: 0.35 })
      );
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(1.22, 1.22, 0.65, 12),
        new THREE.MeshBasicMaterial({ color: 0xffcf00 })
      );
      band.position.y = 0.6;
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(1.1, 1.6, 12),
        new THREE.MeshStandardMaterial({ color: 0x1a1e24, metalness: 0.8, roughness: 0.25 })
      );
      tip.position.y = 2.7;
      group.add(body, band, tip);
    } else {
      // Iconic red TNT pack scaled by strength
      const sc = def.id === "tnt100" ? 2.1 : (def.id === "tnt10" ? 1.45 : 0.95);
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.6 * sc, 1.6 * sc, 1.6 * sc),
        new THREE.MeshStandardMaterial({ color: 0xd92114, roughness: 0.5, emissive: 0x440500, emissiveIntensity: 0.35 })
      );
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.66 * sc, 0.42 * sc, 1.66 * sc),
        new THREE.MeshBasicMaterial({ color: 0xf4f0e4 })
      );
      group.add(body, stripe);
    }

    group.position.copy(startPos);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    this.scene.add(group);

    this.charges.push({
      group, up, groundPos,
      vel: 0,
      landed: false,
      fuseTimer: def.fuse,
      blinkAcc: 0,
      def,
    });
  }

  _carveCrater(up, def, scaleMul = 1.0) {
    const cfg = this.world.terrainCfg;
    if (!cfg.blastCraters) cfg.blastCraters = [];
    cfg.blastCraters.push({
      dx: up.x, dy: up.y, dz: up.z,
      r: def.craterR * scaleMul,
      depth: def.depth * scaleMul,
      rimH: def.rimH * scaleMul,
    });
    if (cfg.blastCraters.length > 80) cfg.blastCraters.shift();
    if (this.world.destroyPropsInRadius) {
      this.world.destroyPropsInRadius(up, def.craterR * scaleMul * 1.45);
    }
    if (this.world.syncOceanBlasts) {
      this.world.syncOceanBlasts();
    }
    if (!cfg.isGas) {
      if (this.world.lod.deformBlast) {
        this.world.lod.deformBlast(
          up.x, up.y, up.z,
          def.craterR * scaleMul,
          def.depth * scaleMul,
          def.rimH * scaleMul,
          Boolean(cfg.isEarth)
        );
      } else {
        this.world.lod.rebuildAll(this.world.pos);
      }
    }
  }

  _spawnComicExplosion(up, def, scaleMul = 1.0) {
    const S = def.scale * scaleMul;
    const gr = this.world._groundRadiusAtDir(up.x, up.y, up.z);
    const basePos = up.clone().multiplyScalar(gr);

    const group = new THREE.Group();
    group.position.copy(basePos);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    this.scene.add(group);

    // 1. Dynamic flash light illuminating surrounding terrain
    const flash = new THREE.PointLight(def.isNuke ? 0xfff5d6 : 0xff9a2e, def.isNuke ? 18 : 9, S * 7.5, 1.5);
    flash.position.set(0, S * 0.45, 0);
    group.add(flash);

    // 2. White-hot jagged starburst core sprite (matches image_3f3ea4.jpg center)
    const starMat = new THREE.SpriteMaterial({
      map: this._starTex,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const star = new THREE.Sprite(starMat);
    star.position.set(0, S * 0.25, 0);
    star.scale.set(S * 1.1, S * 1.1, 1);
    group.add(star);

    // 3. Sharp radial flame spikes/wedges shooting outward (signature look of image_3f3ea4.jpg!)
    const spikes = [];
    const spikeCount = def.isNuke ? 16 : 10;
    for (let i = 0; i < spikeCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this._spikeTex,
        transparent: true,
        opacity: 1.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this._sharedSpikePlane, mat);
      const az = (i / spikeCount) * TAU + (Math.random() - 0.5) * 0.25;
      const tilt = 0.25 + Math.random() * 0.95;
      mesh.rotation.set(Math.cos(az) * tilt, az, Math.sin(az) * tilt);
      const len = S * (0.95 + Math.random() * 1.15);
      const wid = S * (0.14 + Math.random() * 0.14);
      mesh.scale.set(wid, len * 0.15, 1);
      group.add(mesh);
      spikes.push({ mesh, mat, wid, len, speed: 0.75 + Math.random() * 0.65 });
    }

    // 4. Vivid orange-red billowing fire lobes
    const fireLobes = [];
    const lobeCount = def.isNuke ? 12 : 8;
    for (let i = 0; i < lobeCount; i++) {
      const isYellow = i % 3 === 0;
      const mat = new THREE.MeshBasicMaterial({
        color: isYellow ? 0xffd52e : (i % 2 === 0 ? 0xff5a00 : 0xe02800),
        transparent: true,
        opacity: 0.96,
      });
      const mesh = new THREE.Mesh(this._sharedSphere, mat);
      const a = (i / lobeCount) * TAU + Math.random() * 0.4;
      const r0 = S * (0.08 + Math.random() * 0.26);
      const pos = new THREE.Vector3(Math.cos(a) * r0, S * (0.12 + Math.random() * 0.35), Math.sin(a) * r0);
      mesh.position.copy(pos);
      const maxR = S * (0.28 + Math.random() * 0.30);
      mesh.scale.setScalar(maxR * 0.1);
      group.add(mesh);
      fireLobes.push({ mesh, mat, pos, maxR, vel: pos.clone().normalize().multiplyScalar(S * (0.35 + Math.random() * 0.45)) });
    }

    // 5. Thick charcoal & dark-grey layered smoke puff clouds around base & sides
    const smokePuffs = [];
    const puffCount = def.isNuke ? 14 : 9;
    for (let i = 0; i < puffCount; i++) {
      const shade = i % 3 === 0 ? 0x262626 : (i % 2 === 0 ? 0x3b3b3b : 0x525252);
      const mat = new THREE.MeshBasicMaterial({
        color: shade,
        transparent: true,
        opacity: 0.92,
      });
      const mesh = new THREE.Mesh(this._sharedSphere, mat);
      const a = (i / puffCount) * TAU + Math.random() * 0.35;
      const rad = S * (0.32 + Math.random() * 0.45);
      const pos = new THREE.Vector3(Math.cos(a) * rad, S * (0.08 + Math.random() * 0.38), Math.sin(a) * rad);
      mesh.position.copy(pos);
      const maxR = S * (0.28 + Math.random() * 0.32);
      mesh.scale.setScalar(maxR * 0.08);
      group.add(mesh);
      smokePuffs.push({
        mesh, mat, maxR,
        vel: new THREE.Vector3(Math.cos(a) * S * 0.28, S * (0.24 + Math.random() * 0.35), Math.sin(a) * S * 0.28),
      });
    }

    // 6. Twisting dark ink smoke tendrils curling upward (image_3f3ea4.jpg!)
    const tendrils = [];
    const tendrilCount = def.isNuke ? 5 : 3;
    for (let i = 0; i < tendrilCount; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a, transparent: true, opacity: 0.88 });
      const mesh = new THREE.Mesh(this._sharedTendrils[i % this._sharedTendrils.length], mat); mesh.rotation.y = i * 1.35 + Math.random() * 0.5;
      mesh.scale.setScalar(S * 0.15);
      group.add(mesh);
      tendrils.push({ mesh, mat });
    }

    // 7. Expanding ground shockwave ring
    const ringMat = new THREE.MeshBasicMaterial({
      color: def.isNuke ? 0xfff0c8 : 0xffaa44,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this._sharedRing, ringMat);
    ring.position.y = 0.8;
    ring.scale.setScalar(S * 0.12);
    group.add(ring);

    // 8. NUKE-EXCLUSIVE towering animated mushroom cloud!
    let nukeParts = null;
    if (def.isNuke) {
      const stemMat = new THREE.MeshBasicMaterial({ color: 0x453b36, transparent: true, opacity: 0.92 });
      const stemGlowMat = new THREE.MeshBasicMaterial({ color: 0xff6b14, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false });
      const stem = new THREE.Mesh(this._sharedCyl, stemMat);
      const stemGlow = new THREE.Mesh(this._sharedCyl, stemGlowMat);
      stemGlow.scale.set(0.75, 1.0, 0.75);
      group.add(stem, stemGlow);

      const capMat = new THREE.MeshBasicMaterial({ color: 0x383230, transparent: true, opacity: 0.95 });
      const cap = new THREE.Mesh(this._sharedTorus, capMat);
      cap.rotation.x = Math.PI / 2;
      group.add(cap);

      const capCoreMat = new THREE.MeshBasicMaterial({ color: 0xff6a00, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
      const capCore = new THREE.Mesh(this._sharedTorus, capCoreMat);
      capCore.rotation.x = Math.PI / 2;
      group.add(capCore);

      const wilsonMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
      const wilsonDome = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, TAU, 0, Math.PI * 0.55), wilsonMat);
      group.add(wilsonDome);

      nukeParts = { stem, stemMat, stemGlow, stemGlowMat, cap, capMat, capCore, capCoreMat, wilsonDome, wilsonMat };
    }

    // Distance-attenuated camera shake
    const dist = this.world.pos.distanceTo(basePos);
    const shakeFactor = Math.max(0.18, Math.min(1.0, 1.0 - dist / (def.isNuke ? 950 : 420)));
    this.shakeAmp = Math.max(this.shakeAmp, def.shake * scaleMul * shakeFactor);

    this.explosions.push({
      group, flash, star, starMat, spikes, fireLobes, smokePuffs, tendrils, ring, ringMat, nukeParts,
      S, isNuke: def.isNuke,
      age: 0,
      duration: def.isNuke ? 7.5 : 3.2,
    });
  }

  _detonate(up, def, scaleMul = 1.0) {
    if (window.__stellarAudio) {
      if (def && def.id === "nuke") window.__stellarAudio.playNukeBlast();
      else window.__stellarAudio.playMeteorImpact(scaleMul);
    }
    this._spawnComicExplosion(up, def, scaleMul);
    try {
      this._carveCrater(up, def, scaleMul);
    } catch (err) {
      console.error("Crater carve error:", err);
    }
  }

  update(dt) {
    // Cap explosions & track FPS + active meteor count
    this._fpsAccum = (this._fpsAccum || 0) + dt;
    this._fpsFrames = (this._fpsFrames || 0) + 1;
    if (this._fpsAccum >= 0.4) {
      this._fpsValue = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0; this._fpsFrames = 0;
      if (!this._dbgEl) {
        const el = document.createElement("div");
        el.id = "meteor-dbg-readout";
        el.style.cssText = "position:fixed;top:12px;left:12px;z-index:45;padding:4px 8px;border-radius:6px;background:rgba(7,11,18,0.72);border:1px solid rgba(120,190,255,0.28);color:#b7dfff;font:600 10px/1 'Inter',monospace;pointer-events:none;";
        document.body.appendChild(el);
        this._dbgEl = el;
      }
      if (this._dbgEl) {
        this._dbgEl.textContent = `FPS ${this._fpsValue} · Meteors ${this.meteors.length}/${this.maxActiveMeteors || 22}`;
      }
    }
    while (this.explosions && this.explosions.length > (this.maxActiveExplosions || 10)) {
      const oldEx = this.explosions.shift();
      if (oldEx && oldEx.group) this.scene.remove(oldEx.group);
    }
    // Continuous high-intensity meteor shower across a wide sky!
    if (this.meteorRain) {
      this._rainTimer -= dt;
      if (this._rainTimer <= 0) {
        this._rainTimer = 0.11 + Math.random() * 0.10;
        const { right, fwd } = buildBasis(this.world.up);
        const count = Math.random() < 0.45 ? 2 : 1;
        for (let k = 0; k < count; k++) {
          const dir = this.world.up.clone()
            .addScaledVector(fwd, (Math.random() - 0.20) * 0.62)
            .addScaledVector(right, (Math.random() - 0.50) * 0.62)
            .normalize();
          this.spawnMeteor(dir, 0.85 + Math.random() * 0.85);
        }
      }
    }

    // Real-time animated Earthquake crack propagation
    for (let i = this.activeQuakes.length - 1; i >= 0; i--) {
      const q = this.activeQuakes[i];
      q.elapsed += dt;
      let carved = 0;
      for (let j = q.queue.length - 1; j >= 0; j--) {
        if (q.elapsed >= q.queue[j].delay) {
          const item = q.queue[j];
          q.queue.splice(j, 1);
          if (this.world.lod.deformQuakeSegment) {
            this.world.lod.deformQuakeSegment(item.seg);
          }
          carved++;
          if (carved >= 3) break;
        }
      }
      this.shakeAmp = Math.max(this.shakeAmp, 1.35 * (q.queue.length > 0 ? 1 : 0));
      if (q.queue.length === 0) this.activeQuakes.splice(i, 1);
    }

    // True enclosed TUNNEL BORE: keeps the entire mountain INTACT overhead!
    // Cuts a clean cave mouth portal only where you cross the surface, and carves
    // organic rock-textured cave chambers underneath that you can walk inside in normal mode.
    if (this.boreActive && !this.world.terrainCfg.isGas) {
      const curPos = this.world.pos.clone();
      const up = this.world.up;
      const groundR = this.world._groundRadiusAtDir(up.x, up.y, up.z);
      const isUnderground = curPos.length() < groundR - 1.2;

      // Open a crisp dark cave entrance portal when crossing the surface boundary
      if (isUnderground !== this._wasUnderground) {
        if (!this.world.terrainCfg.cavePortals) this.world.terrainCfg.cavePortals = [];
        this.world.terrainCfg.cavePortals.push({
          dx: up.x, dy: up.y, dz: up.z,
          r: 0.0085,
        });
        if (this.world.terrainCfg.cavePortals.length > 16) {
          this.world.terrainCfg.cavePortals.shift();
        }
        if (this.world.syncCavePortals) this.world.syncCavePortals();
        if (this.world.destroyPropsInRadius) {
          this.world.destroyPropsInRadius(up, 0.015);
        }
        this._wasUnderground = isUnderground;
      }

      if (isUnderground && (!this._lastBorePos || curPos.distanceTo(this._lastBorePos) >= 4.2)) {
        if (!this.world.terrainCfg.boreNodes) this.world.terrainCfg.boreNodes = [];
        this.world.terrainCfg.boreNodes.push({
          x: curPos.x, y: curPos.y, z: curPos.z,
          r: 7.4,
        });
        if (this.world.terrainCfg.boreNodes.length > 360) {
          this.world.terrainCfg.boreNodes.shift();
        }
        const chamber = new THREE.Mesh(this._caveChamberGeo, this._caveMat);
        chamber.position.copy(curPos);
        chamber.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
        this.scene.add(chamber);
        this.caveMeshes.push(chamber);
        if (this.caveMeshes.length > 360) {
          const old = this.caveMeshes.shift();
          this.scene.remove(old);
        }
        this._lastBorePos = curPos;
        this.shakeAmp = Math.max(this.shakeAmp, 0.16);
      }
    } else {
      this._lastBorePos = null;
    }

    // Update falling meteors
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.group.position.addScaledVector(m.vel, m.speed * dt);
      m.rock.rotation.x += dt * 4.5;
      m.rock.rotation.z += dt * 3.1;
      const distR = m.group.position.length();
      const gr = this.world._groundRadiusAtDir(m.up.x, m.up.y, m.up.z);
      if (distR <= gr + 1.5 || m.group.position.distanceTo(m.impactPos) < m.speed * dt * 1.1) {
        this.scene.remove(m.group);
        this.meteors.splice(i, 1);
        this._detonate(m.up, m.def, m.scaleMul);
      }
    }

    // Update dropped TNT / Nuke charges
    for (let i = this.charges.length - 1; i >= 0; i--) {
      const ch = this.charges[i];
      if (!ch.landed) {
        ch.vel += 38.0 * dt;
        ch.group.position.addScaledVector(ch.up, -ch.vel * dt);
        const targetDist = ch.groundPos.length();
        if (ch.group.position.length() <= targetDist) {
          ch.group.position.copy(ch.groundPos);
          ch.landed = true;
        }
      }
      ch.fuseTimer -= dt;
      ch.blinkAcc += dt;
      const blinkRate = Math.max(0.04, ch.fuseTimer * 0.18);
      if (ch.blinkAcc > blinkRate) {
        ch.blinkAcc = 0;
        const s = 1.0 + (ch.fuseTimer < 0.35 ? 0.18 : 0.08);
        ch.group.scale.setScalar(ch.group.scale.x > 1.04 ? 1.0 : s);
      }
      if (ch.fuseTimer <= 0) {
        this.scene.remove(ch.group);
        this.charges.splice(i, 1);
        this._detonate(ch.up, ch.def, 1.0);
      }
    }

    // Update active stylized explosions & mushroom clouds
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const e = this.explosions[i];
      e.age += dt;
      const t = Math.min(1.0, e.age / e.duration);
      const fast = Math.min(1.0, e.age / (e.isNuke ? 0.85 : 0.45));
      const easeOut = 1.0 - Math.pow(1.0 - fast, 3.0);

      // Flash light fade
      e.flash.intensity = (e.isNuke ? 18 : 9) * Math.max(0, 1.0 - e.age / (e.isNuke ? 2.1 : 0.95));

      // Starburst core pop & fade
      const starScale = e.S * (0.45 + easeOut * 1.45) * (1.0 - t * 0.3);
      e.star.scale.set(starScale, starScale, 1);
      e.starMat.opacity = Math.max(0, 1.0 - Math.pow(Math.min(1, e.age / (e.isNuke ? 1.6 : 0.85)), 1.5));

      // Sharp radial flame spikes
      for (const sp of e.spikes) {
        const st = Math.min(1.0, (e.age * sp.speed) / (e.isNuke ? 1.5 : 0.8));
        sp.mesh.scale.set(sp.wid * (1.0 - st * 0.35), sp.len * Math.sin(st * Math.PI * 0.65), 1);
        sp.mat.opacity = Math.max(0, 1.0 - Math.pow(st, 1.6));
      }

      // Billowing orange-red fire lobes
      for (const l of e.fireLobes) {
        l.mesh.position.addScaledVector(l.vel, dt * (1.0 - t * 0.75));
        const sc = l.maxR * Math.sin(Math.min(1, e.age / (e.isNuke ? 2.8 : 1.3)) * Math.PI * 0.62);
        l.mesh.scale.setScalar(Math.max(0.01, sc));
        l.mat.opacity = Math.max(0, 0.95 - Math.pow(t, 1.25));
      }

      // Charcoal billowing smoke clouds
      for (const p of e.smokePuffs) {
        p.mesh.position.addScaledVector(p.vel, dt * (1.0 - t * 0.55));
        const pt = Math.min(1, e.age / (e.isNuke ? 3.5 : 1.4));
        p.mesh.scale.setScalar(Math.max(0.01, p.maxR * (0.25 + pt * 1.15)));
        p.mat.opacity = Math.max(0, 0.92 * (1.0 - Math.pow(t, 1.8)));
      }

      // Twisting black ink tendrils
      for (const tr of e.tendrils) {
        tr.mesh.scale.setScalar(e.S * (0.25 + Math.min(1.0, e.age / 1.2) * 1.05));
        tr.mat.opacity = Math.max(0, 0.88 * (1.0 - Math.pow(t, 1.4)));
      }

      // Ground shockwave ring
      e.ring.scale.setScalar(e.S * (0.2 + Math.pow(t, 0.55) * (e.isNuke ? 4.4 : 3.2)));
      e.ringMat.opacity = Math.max(0, 0.9 * (1.0 - Math.pow(t, 0.9)));

      // Towering NUKE mushroom cloud choreography!
      if (e.nukeParts) {
        const np = e.nukeParts;
        const rise = Math.pow(Math.min(1.0, e.age / 3.8), 0.7);
        const fade = Math.max(0, 1.0 - Math.pow(Math.max(0, (t - 0.55) / 0.45), 1.4));
        const stemH = e.S * (0.2 + rise * 2.9);
        const stemW = e.S * (0.24 + rise * 0.22);
        np.stem.scale.set(stemW, stemH, stemW);
        np.stemGlow.scale.set(stemW * 0.72, stemH * 0.92, stemW * 0.72);
        np.stemMat.opacity = 0.92 * fade;
        np.stemGlowMat.opacity = 0.72 * Math.max(0, 1.0 - t * 1.25);

        const capR = e.S * (0.25 + rise * 1.35);
        np.cap.position.y = stemH;
        np.cap.scale.set(capR, capR, capR * 0.68);
        np.capMat.opacity = 0.95 * fade;

        np.capCore.position.y = stemH - e.S * 0.08;
        np.capCore.scale.set(capR * 0.78, capR * 0.78, capR * 0.42);
        np.capCoreMat.opacity = 0.85 * Math.max(0, 1.0 - t * 1.15);

        const wScale = e.S * (0.4 + Math.pow(Math.min(1, e.age / 2.2), 0.65) * 3.1);
        np.wilsonDome.scale.setScalar(wScale);
        np.wilsonMat.opacity = Math.max(0, 0.52 * (1.0 - Math.min(1, e.age / 2.5)));
      }

      if (e.age >= e.duration) {
        this.scene.remove(e.group);
        this.explosions.splice(i, 1);
      }
    }

    // Smooth camera shake decay
    this.shakeAmp *= Math.exp(-dt * 4.5);
    if (this.shakeAmp < 0.005) this.shakeAmp = 0;
  }

  getShakeOffset(out = new THREE.Vector3()) {
    if (this.shakeAmp <= 0.005) return out.set(0, 0, 0);
    return out.set(
      (Math.random() - 0.5) * this.shakeAmp * 1.2,
      (Math.random() - 0.5) * this.shakeAmp * 1.2,
      (Math.random() - 0.5) * this.shakeAmp * 0.8
    );
  }

  dispose() {
    for (const m of this.meteors) this.scene.remove(m.group);
    for (const c of this.charges) this.scene.remove(c.group);
    for (const e of this.explosions) this.scene.remove(e.group);
    this.meteors.length = 0;
    if (this._dbgEl) { this._dbgEl.remove(); this._dbgEl = null; }
    this.charges.length = 0;
    this.explosions.length = 0;
    this._starTex.dispose();
    this._spikeTex.dispose();
    this._sharedSphere.dispose();
    this._sharedTorus.dispose();
    this._sharedRing.dispose();
    this._sharedSpikePlane.dispose();
    this._sharedCyl.dispose();
    this._sharedMeteorRock.dispose();
    this._sharedMeteorTail.dispose();
    this._sharedTendrils.forEach((g) => g.dispose());
    this._caveChamberGeo.dispose();
    this._caveMat.dispose();
    this._caveRockTex.dispose();
    for (const cm of this.caveMeshes) this.scene.remove(cm);
    this.caveMeshes.length = 0;

  }
}
