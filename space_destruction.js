/**
 * space_destruction.js — Space-scale planet & star destruction for STELLAR ATLAS.
 *
 * Works on ANY planet, moon, gas giant, or star (including Sol, Earth, Mars,
 * Jupiter, Saturn, Uranus, Neptune, and procedural star systems) without
 * modifying solar_system.js.
 *
 * Abilities:
 *  1. DEATH STAR: Colossal Death Star zooms in from far away, charges converging
 *     green beams in its superlaser dish, and fires a sustained emerald beam that
 *     slowly evaporates the target planet/star over ~10 seconds.
 *  2. DETONATE (massive internal explosion):
 *       - Rocky/Earth/Ice/Moon: shatters from the inside out into tumbling rock chunks.
 *       - Gas giants: bursts into an enormous expanding gas cloud that slowly fades.
 *       - Stars: goes supernova into a vibrant glowing multi-layered nebula.
 *  3. RESET: instantly restores all destroyed bodies and clears active effects.
 */

import * as THREE from "three";

const TAU = Math.PI * 2.0;

function makeDeathStarTexture() {
  const w = 512, h = 256;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#8a929b";
  ctx.fillRect(0, 0, w, h);

  // Armored plating panels
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const pw = 6 + Math.random() * 28;
    const ph = 4 + Math.random() * 14;
    const v = 105 + Math.floor(Math.random() * 58);
    ctx.fillStyle = `rgb(${v},${v + 3},${v + 7})`;
    ctx.fillRect(x, y, pw, ph);
    ctx.strokeStyle = "rgba(45,50,58,0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, pw, ph);
  }
  // Equatorial trench band
  ctx.fillStyle = "#3a4048";
  ctx.fillRect(0, h * 0.47, w, h * 0.06);
  ctx.fillStyle = "#22262c";
  ctx.fillRect(0, h * 0.49, w, h * 0.02);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeNebulaSpriteTex(inner, mid, outer) {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s; c.height = s;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.04, s / 2, s / 2, s * 0.48);
  g.addColorStop(0.0, inner);
  g.addColorStop(0.35, mid);
  g.addColorStop(0.72, outer);
  g.addColorStop(1.0, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function buildDeathStarMesh(tex) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(1, 32, 24),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.72, metalness: 0.35 })
  );
  group.add(body);

  // Equatorial recessed trench ring
  const trench = new THREE.Mesh(
    new THREE.TorusGeometry(0.995, 0.032, 10, 48),
    new THREE.MeshBasicMaterial({ color: 0x262a30 })
  );
  trench.rotation.x = Math.PI / 2;
  group.add(trench);

  // Superlaser dish crater facing +Z
  const dishPos = new THREE.Vector3(0, 0.36, 0.90).normalize().multiplyScalar(0.92);
  const dish = new THREE.Mesh(
    new THREE.SphereGeometry(0.31, 20, 14, 0, TAU, 0, Math.PI * 0.5),
    new THREE.MeshStandardMaterial({ color: 0x555d66, roughness: 0.65, metalness: 0.4, side: THREE.BackSide })
  );
  dish.position.copy(dishPos);
  dish.lookAt(0, 0.36, 3.0);
  dish.rotateX(Math.PI / 2);
  group.add(dish);

  // Glowing green focal emitter inside dish
  const emitter = new THREE.Mesh(
    new THREE.SphereGeometry(0.085, 14, 12),
    new THREE.MeshBasicMaterial({ color: 0x4dff6b, transparent: true, opacity: 0.85 })
  );
  emitter.position.copy(dishPos).multiplyScalar(1.06);
  group.add(emitter);

  // Dish emitter rim ring
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.28, 0.02, 8, 28),
    new THREE.MeshBasicMaterial({ color: 0x3b424c })
  );
  rim.position.copy(dishPos).multiplyScalar(1.02);
  rim.lookAt(0, 0.36, 3.0);
  group.add(rim);

  group.userData.emitterLocal = emitter.position.clone();
  group.userData.emitterMesh = emitter;
  return group;
}

export class SpaceDestruction {
  constructor(app) {
    this.app = app;
    this.scene = app.scene;
    this.destroyedKeys = new Set();
    this.activeEvents = [];
    this._dsTex = makeDeathStarTexture();
    this._glowGreenTex = makeNebulaSpriteTex("rgba(255,255,255,1)", "rgba(80,255,120,0.85)", "rgba(0,180,60,0.22)");
    this._nebCyan = makeNebulaSpriteTex("rgba(220,255,255,0.95)", "rgba(40,210,255,0.65)", "rgba(30,80,200,0.12)");
    this._nebPink = makeNebulaSpriteTex("rgba(255,230,255,0.9)", "rgba(255,60,180,0.58)", "rgba(120,20,160,0.10)");
    this._nebGold = makeNebulaSpriteTex("rgba(255,250,210,0.95)", "rgba(255,140,40,0.62)", "rgba(180,40,10,0.10)");
    this._gasTex = makeNebulaSpriteTex("rgba(255,255,255,0.75)", "rgba(220,210,195,0.45)", "rgba(180,165,150,0.08)");
    this._buildHud();
  }

  _buildHud() {
    if (this._hudEl) this._hudEl.remove();
    const wrap = document.createElement("div");
    wrap.className = "hud-interactive";
    wrap.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:44;display:none;flex-direction:column;gap:5px;align-items:flex-end;background:rgba(8,11,18,0.84);border:1px solid rgba(90,255,130,0.35);border-radius:10px;padding:8px 10px;backdrop-filter:blur(8px);font:600 10px/1 'Inter',system-ui,sans-serif;color:#dbe9f5;pointer-events:auto;";

    const label = document.createElement("div");
    label.style.cssText = "font:700 9px/1 'Inter',sans-serif;letter-spacing:0.09em;color:#8cffaa;margin-bottom:2px;";
    label.textContent = "SUPERWEAPON · SELECT TARGET";
    wrap.appendChild(label);
    this._targetLabel = label;

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:5px;";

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

    const rstBtn = mkBtn("RESET", "rgba(24,36,56,0.92)", "rgba(120,175,255,0.5)", "#d4e8ff");
    rstBtn.addEventListener("click", (e) => { e.stopPropagation(); this.resetAll(); });

    row.append(dsBtn, exBtn, rstBtn);
    wrap.appendChild(row);
    document.body.appendChild(wrap);
    this._hudEl = wrap;
  }

  _resolveTarget() {
    const app = this.app;
    if (app.trackedTarget) {
      const info = this._describeTarget(app.trackedTarget);
      if (info && !this.destroyedKeys.has(info.key)) return info;
    }
    // Fallback: pick closest intact Sol body or pinned system body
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
    return best;
  }

  _describeTarget(target) {
    const app = this.app;
    if (!target || !target.key) return null;
    if (target.key.startsWith("body:")) {
      const bk = target.key.slice(5);
      const isStar = bk === "sun";
      const isMoon = bk === "moon";
      let anchor = null, sphere = null, absPos = null, rKm = target.radiusKm || 6000;
      let kind = isStar ? "star" : (isMoon ? "rocky" : "rocky");
      let color = [0.65, 0.52, 0.42];
      if (isStar) {
        anchor = app.solar.sunAnchor;
        sphere = app.solar.sunEntity;
        absPos = app.solar.sunAbs;
        rKm = 696340;
        color = [1.0, 0.72, 0.25];
      } else if (isMoon) {
        anchor = app.solar.moonAnchor;
        sphere = app.solar.moonEntity;
        absPos = app.solar.moonAbs;
        rKm = 1737;
        color = [0.62, 0.62, 0.64];
      } else if (app.solar._bodies && app.solar._bodies[bk]) {
        const b = app.solar._bodies[bk];
        anchor = b.anchor;
        sphere = b.sphere;
        absPos = b.absPos;
        rKm = b.spec.radiusKm || 6371;
        if (["jupiter", "saturn", "uranus", "neptune"].includes(bk)) kind = "gas";
        if (bk === "earth") color = [0.22, 0.48, 0.85];
        else if (bk === "mars") color = [0.80, 0.36, 0.22];
        else if (bk === "jupiter") color = [0.84, 0.64, 0.46];
        else if (bk === "saturn") color = [0.88, 0.78, 0.56];
        else if (bk === "uranus") color = [0.55, 0.85, 0.90];
        else if (bk === "neptune") color = [0.25, 0.45, 0.95];
        else if (bk === "venus") color = [0.88, 0.72, 0.45];
      }
      if (!anchor) return null;
      return {
        key: target.key,
        name: target.name || bk.toUpperCase(),
        kind,
        anchor,
        sphere,
        getAbsPos: () => (isStar ? app.solar.sunAbs : isMoon ? app.solar.moonAbs : (app.solar._bodies[bk]?.absPos || absPos)),
        radiusKm: rKm,
        color,
      };
    }
    return null;
  }

  triggerDeathStar() {
    const t = this._resolveTarget();
    if (!t) return;
    if (this.activeEvents.some((e) => e.type === "deathstar" && e.target.key === t.key)) return;

    const ds = buildDeathStarMesh(this._dsTex);
    const dsRad = Math.max(t.radiusKm * 1.15, 2200);
    this.scene.add(ds);

    // Emerald superlaser beam (glow sheath + white-hot core)
    const beamGroup = new THREE.Group();
    const outerBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(dsRad * 0.085, dsRad * 0.14, 1.0, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x22ff55, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    outerBeam.rotation.x = Math.PI / 2;
    outerBeam.translateZ(0.5);
    const coreBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(dsRad * 0.028, dsRad * 0.048, 1.0, 10, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xeafff0, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    coreBeam.rotation.x = Math.PI / 2;
    coreBeam.translateZ(0.5);
    beamGroup.add(outerBeam, coreBeam);
    beamGroup.visible = false;
    this.scene.add(beamGroup);

    // Glowing impact flare & expanding evaporation rings on the target
    const flareMat = new THREE.SpriteMaterial({ map: this._glowGreenTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const flare = new THREE.Sprite(flareMat);
    this.scene.add(flare);

    const ringMat = new THREE.MeshBasicMaterial({ color: 0x55ff80, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 48), ringMat);
    ring.visible = false;
    this.scene.add(ring);

    const camAbs = this.app.rig.positionAbs;
    const tAbs = t.getAbsPos();
    const toCam = new THREE.Vector3(camAbs[0] - tAbs[0], camAbs[1] - tAbs[1], camAbs[2] - tAbs[2]);
    if (toCam.lengthSq() < 1) toCam.set(0, 0, 1);
    toCam.normalize();
    const side = new THREE.Vector3(-toCam.z, 0.25, toCam.x).normalize();

    this.activeEvents.push({
      type: "deathstar",
      target: t,
      ds, dsRad,
      beamGroup, outerBeam, coreBeam,
      flare, flareMat,
      ring, ringMat,
      side, toCam,
      age: 0,
      zoomDur: 2.8,
      chargeDur: 1.0,
      evapDur: 10.0,
      retreatDur: 2.6,
      origScale: t.anchor.scale.x || 1,
    });
  }

  triggerDetonate() {
    const t = this._resolveTarget();
    if (!t) return;
    if (this.activeEvents.some((e) => e.type === "detonate" && e.target.key === t.key)) return;

    const R = t.radiusKm;
    const group = new THREE.Group();
    this.scene.add(group);

    // Core flash sprite
    const flashTex = t.kind === "star" ? this._nebGold : (t.kind === "gas" ? this._gasTex : this._nebGold);
    const flashMat = new THREE.SpriteMaterial({ map: flashTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(R * 0.5);
    group.add(flash);

    // Expanding shockwave ring
    const ringColor = t.kind === "star" ? 0x66e8ff : (t.kind === "gas" ? new THREE.Color(...t.color).getHex() : 0xff8c2e);
    const ringMat = new THREE.MeshBasicMaterial({ color: ringColor, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 1.0, 56), ringMat);
    ring.scale.setScalar(R * 0.2);
    group.add(ring);

    const chunks = [];
    const clouds = [];

    if (t.kind === "rocky") {
      // Shatter into 42 glowing tumbling chunks from the inside out!
      const geo = new THREE.DodecahedronGeometry(R * 0.19, 0);
      for (let i = 0; i < 42; i++) {
        const isHot = i % 3 === 0;
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(t.color[0] * (isHot ? 1.1 : 0.72), t.color[1] * (isHot ? 0.6 : 0.72), t.color[2] * (isHot ? 0.3 : 0.72)),
          emissive: isHot ? 0xff4800 : 0x220a00,
          emissiveIntensity: isHot ? 0.9 : 0.25,
          roughness: 0.9,
        });
        const m = new THREE.Mesh(geo, mat);
        const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
        const sc = 0.45 + Math.random() * 1.15;
        m.scale.set(sc * (0.7 + Math.random() * 0.6), sc * (0.6 + Math.random() * 0.5), sc * (0.7 + Math.random() * 0.6));
        m.visible = false;
        group.add(m);
        chunks.push({
          mesh: m,
          dir,
          speed: R * (0.45 + Math.random() * 1.35),
          spin: new THREE.Vector3((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4),
        });
      }
    } else if (t.kind === "gas") {
      // Massive swirling gas cloud that slowly expands and disappears!
      const cCol = new THREE.Color(...t.color);
      for (let i = 0; i < 30; i++) {
        const sm = new THREE.SpriteMaterial({
          map: this._gasTex,
          color: cCol.clone().offsetHSL((Math.random() - 0.5) * 0.06, 0.05, (Math.random() - 0.5) * 0.14),
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(sm);
        const dir = new THREE.Vector3(Math.random() - 0.5, (Math.random() - 0.5) * 0.75, Math.random() - 0.5).normalize();
        sp.scale.setScalar(R * 0.5);
        group.add(sp);
        clouds.push({
          sprite: sp, mat: sm, dir,
          speed: R * (0.28 + Math.random() * 0.72),
          maxSize: R * (1.8 + Math.random() * 2.4),
        });
      }
    } else if (t.kind === "star") {
      // Supernova bursting into a vibrant multi-colored NEBULA!
      const texs = [this._nebCyan, this._nebPink, this._nebGold];
      for (let i = 0; i < 38; i++) {
        const sm = new THREE.SpriteMaterial({
          map: texs[i % texs.length],
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(sm);
        const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
        sp.scale.setScalar(R * 0.8);
        group.add(sp);
        clouds.push({
          sprite: sp, mat: sm, dir,
          speed: R * (0.45 + Math.random() * 1.15),
          maxSize: R * (2.6 + Math.random() * 3.8),
        });
      }
    }

    this.activeEvents.push({
      type: "detonate",
      target: t,
      group, flash, flashMat, ring, ringMat, chunks, clouds, R,
      age: 0,
      shudderDur: 0.75,
      burstDur: t.kind === "star" ? 16.0 : (t.kind === "gas" ? 11.5 : 8.5),
      bursted: false,
      origScale: t.anchor.scale.x || 1,
    });
  }

  resetAll() {
    this.destroyedKeys.clear();
    for (const ev of this.activeEvents) {
      if (ev.target && ev.target.anchor) {
        ev.target.anchor.visible = true;
        ev.target.anchor.scale.setScalar(ev.origScale || 1);
      }
      if (ev.ds) this.scene.remove(ev.ds);
      if (ev.beamGroup) this.scene.remove(ev.beamGroup);
      if (ev.flare) this.scene.remove(ev.flare);
      if (ev.ring) this.scene.remove(ev.ring);
      if (ev.group) this.scene.remove(ev.group);
    }
    this.activeEvents.length = 0;

    // Also make sure all Sol bodies are restored
    if (this.app.solar) {
      if (this.app.solar.sunAnchor) { this.app.solar.sunAnchor.visible = true; this.app.solar.sunAnchor.scale.setScalar(1); }
      if (this.app.solar.moonAnchor) { this.app.solar.moonAnchor.visible = true; this.app.solar.moonAnchor.scale.setScalar(1); }
      if (this.app.solar._bodies) {
        for (const b of Object.values(this.app.solar._bodies)) {
          b.anchor.visible = true;
          b.anchor.scale.setScalar(1);
        }
      }
    }
  }

  update(dt, originAbs, inSurface, scaleMode) {
    // Show HUD only in Space Mode (scale 1 or 2)
    if (this._hudEl) {
      const show = !inSurface && (scaleMode === 1 || scaleMode === 2);
      this._hudEl.style.display = show ? "flex" : "none";
      if (show) {
        const t = this._resolveTarget();
        this._targetLabel.textContent = t ? `TARGET: ${t.name}` : "SUPERWEAPON · SELECT TARGET";
      }
    }

    // Keep destroyed bodies hidden every frame (even after solar_system.update!)
    if (this.app.solar) {
      for (const k of this.destroyedKeys) {
        if (k === "body:sun" && this.app.solar.sunAnchor) this.app.solar.sunAnchor.visible = false;
        else if (k === "body:moon" && this.app.solar.moonAnchor) this.app.solar.moonAnchor.visible = false;
        else if (k.startsWith("body:")) {
          const bk = k.slice(5);
          if (this.app.solar._bodies && this.app.solar._bodies[bk]) {
            this.app.solar._bodies[bk].anchor.visible = false;
          }
        }
      }
    }

    // Update active destruction sequences
    for (let i = this.activeEvents.length - 1; i >= 0; i--) {
      const ev = this.activeEvents[i];
      ev.age += dt;
      const tAbs = ev.target.getAbsPos();
      const tx = tAbs[0] - originAbs[0];
      const ty = tAbs[1] - originAbs[1];
      const tz = tAbs[2] - originAbs[2];
      const targetLocal = new THREE.Vector3(tx, ty, tz);

      if (ev.type === "deathstar") {
        const { zoomDur, chargeDur, evapDur, retreatDur, dsRad } = ev;
        const holdPos = targetLocal.clone().addScaledVector(ev.side, ev.target.radiusKm * 3.4 + dsRad * 1.45).addScaledVector(ev.toCam, dsRad * 0.55);
        const farPos = holdPos.clone().addScaledVector(ev.side, dsRad * 18).addScaledVector(ev.toCam, dsRad * 14);

        if (ev.age < zoomDur) {
          // Dramatic zoom-in from far away!
          const u = ev.age / zoomDur;
          const ease = 1.0 - Math.pow(1.0 - u, 3.0);
          ev.ds.position.lerpVectors(farPos, holdPos, ease);
          ev.ds.scale.setScalar(dsRad * (0.12 + ease * 0.88));
          ev.ds.lookAt(targetLocal);
        } else if (ev.age < zoomDur + chargeDur) {
          // Charge green dish emitter
          const u = (ev.age - zoomDur) / chargeDur;
          ev.ds.position.copy(holdPos);
          ev.ds.scale.setScalar(dsRad);
          ev.ds.lookAt(targetLocal);
          ev.ds.userData.emitterMesh.scale.setScalar(1.0 + u * 2.2);
          ev.beamGroup.visible = false;
        } else if (ev.age < zoomDur + chargeDur + evapDur) {
          // Sustained ~10s evaporation laser!
          const u = (ev.age - zoomDur - chargeDur) / evapDur;
          ev.ds.position.copy(holdPos);
          ev.ds.scale.setScalar(dsRad);
          ev.ds.lookAt(targetLocal);

          const emitterWorld = ev.ds.userData.emitterLocal.clone().applyMatrix4(ev.ds.matrixWorld);
          const dist = emitterWorld.distanceTo(targetLocal);
          ev.beamGroup.visible = true;
          ev.beamGroup.position.copy(emitterWorld);
          ev.beamGroup.lookAt(targetLocal);
          const pulse = 0.88 + 0.22 * Math.sin(ev.age * 36.0);
          ev.beamGroup.scale.set(pulse, pulse, dist);

          // Target shudders & slowly evaporates away over 10s
          const remain = Math.max(0.001, 1.0 - Math.pow(u, 1.35));
          ev.target.anchor.scale.setScalar(ev.origScale * remain);
          ev.target.anchor.position.x += (Math.random() - 0.5) * ev.target.radiusKm * 0.08 * (0.4 + u);
          ev.target.anchor.position.y += (Math.random() - 0.5) * ev.target.radiusKm * 0.08 * (0.4 + u);

          // Blinding green impact flare & evaporation ring
          ev.flare.position.copy(targetLocal);
          ev.flare.scale.setScalar(ev.target.radiusKm * (1.2 + u * 2.8) * pulse);
          ev.flareMat.opacity = Math.min(1.0, 0.75 + u * 0.25);

          ev.ring.visible = true;
          ev.ring.position.copy(targetLocal);
          ev.ring.lookAt(ev.ds.position);
          ev.ring.scale.setScalar(ev.target.radiusKm * (0.5 + u * 4.2));
          ev.ringMat.opacity = Math.max(0, 0.78 * (1.0 - u * 0.45));

          if (u >= 0.99) {
            this.destroyedKeys.add(ev.target.key);
            ev.target.anchor.visible = false;
          }
        } else {
          // Death Star vanishes & smoothly retreats back into space
          this.destroyedKeys.add(ev.target.key);
          ev.target.anchor.visible = false;
          ev.beamGroup.visible = false;
          const u = Math.min(1.0, (ev.age - zoomDur - chargeDur - evapDur) / retreatDur);
          ev.ds.position.lerpVectors(holdPos, farPos, u * u);
          ev.ds.scale.setScalar(dsRad * (1.0 - u * 0.85));
          ev.flareMat.opacity = Math.max(0, 1.0 - u * 1.4);
          ev.ringMat.opacity = Math.max(0, 0.4 * (1.0 - u));
          if (u >= 1.0) {
            this.scene.remove(ev.ds);
            this.scene.remove(ev.beamGroup);
            this.scene.remove(ev.flare);
            this.scene.remove(ev.ring);
            this.activeEvents.splice(i, 1);
          }
        }
      } else if (ev.type === "detonate") {
        ev.group.position.copy(targetLocal);
        if (ev.age < ev.shudderDur) {
          const u = ev.age / ev.shudderDur;
          ev.target.anchor.scale.setScalar(ev.origScale * (1.0 + u * 0.14));
          ev.target.anchor.position.x += (Math.random() - 0.5) * ev.R * 0.08;
          ev.target.anchor.position.y += (Math.random() - 0.5) * ev.R * 0.08;
          ev.flash.scale.setScalar(ev.R * (0.8 + u * 2.5));
          ev.flashMat.opacity = u * 0.85;
        } else {
          if (!ev.bursted) {
            ev.bursted = true;
            this.destroyedKeys.add(ev.target.key);
            ev.target.anchor.visible = false;
            for (const c of ev.chunks) c.mesh.visible = true;
          }
          const t = Math.min(1.0, (ev.age - ev.shudderDur) / ev.burstDur);
          const fade = Math.max(0, 1.0 - Math.pow(t, ev.target.kind === "star" ? 1.8 : 1.35));

          ev.flash.scale.setScalar(ev.R * (2.6 + Math.pow(t, 0.4) * 5.2));
          ev.flashMat.opacity = Math.max(0, 1.0 - t * 2.2);

          ev.ring.scale.setScalar(ev.R * (0.6 + Math.pow(t, 0.5) * (ev.target.kind === "star" ? 11.0 : 7.5)));
          ev.ringMat.opacity = Math.max(0, 0.9 * (1.0 - t * 1.15));

          for (const c of ev.chunks) {
            c.mesh.position.copy(c.dir).multiplyScalar(c.speed * (ev.age - ev.shudderDur));
            c.mesh.rotation.x += c.spin.x * dt;
            c.mesh.rotation.y += c.spin.y * dt;
            c.mesh.rotation.z += c.spin.z * dt;
            c.mesh.material.opacity = fade;
            c.mesh.material.transparent = true;
          }
          for (const cl of ev.clouds) {
            cl.sprite.position.copy(cl.dir).multiplyScalar(cl.speed * Math.pow(ev.age - ev.shudderDur, 0.78));
            const s = cl.maxSize * (0.35 + Math.pow(t, 0.55) * 1.35);
            cl.sprite.scale.setScalar(s);
            cl.mat.opacity = (ev.target.kind === "star" ? 0.82 : 0.65) * fade;
          }

          if (t >= 1.0) {
            this.scene.remove(ev.group);
            this.activeEvents.splice(i, 1);
          }
        }
      }
    }
  }
}
