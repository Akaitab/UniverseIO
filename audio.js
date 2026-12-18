/**
 * audio.js — Procedural Web Audio engine for STELLAR ATLAS.
 * Zero external audio files — works immediately on Vercel!
 *
 * Covers:
 *  - Space ambience & thruster whoosh scaled with movement speed
 *  - Star / Sun plasma rumble (proximity)
 *  - Iconic Pulsar rhythmic radio pulse ("tick-tick-tick-tick" / NASA Vela/Crab sound)
 *  - Planet / gas giant magnetic storm chorus (proximity)
 *  - Surface atmosphere wind, walking footsteps, & tunnel bore drill
 *  - All surface destruction SFX (Meteor, Nuke, Molten Zone, Earthquake)
 *  - Compact bottom-left AUDIO toggle button
 */

export class StellarAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.unlocked = false;

    // Continuous ambient nodes
    this._spaceDroneGain = null;
    this._thrustGain = null;
    this._thrustFilter = null;
    this._starGain = null;
    this._planetGain = null;
    this._planetFilter = null;
    this._windGain = null;
    this._windFilter = null;
    this._boreGain = null;

    // Step / pulse timers
    this._lastStep = 0;
    this._lastPulse = 0;
    this._lastCamAbs = null;

    this._buildToggle();
    this._attachUnlock();
  }

  _buildToggle() {
    if (this._btn) return;
    const btn = document.createElement("button");
    btn.className = "hud-interactive";
    btn.textContent = "AUDIO: ON";
    btn.style.cssText =
      "position:fixed;bottom:16px;left:16px;z-index:46;background:rgba(7,12,22,0.86);border:1px solid rgba(110,200,255,0.45);color:#cfe8ff;padding:6px 11px;border-radius:8px;cursor:pointer;font:700 10px/1 'Inter',system-ui,sans-serif;letter-spacing:0.06em;backdrop-filter:blur(8px);pointer-events:auto;";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.ensure();
      this.muted = !this.muted;
      window.__STELLAR_AUDIO_MUTED = this.muted;
      btn.textContent = this.muted ? "AUDIO: MUTED" : "AUDIO: ON";
      btn.style.borderColor = this.muted ? "rgba(255,110,110,0.45)" : "rgba(110,200,255,0.45)";
      btn.style.color = this.muted ? "#ffb8b8" : "#cfe8ff";
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.muted ? 0.0 : 0.78, this.ctx.currentTime, 0.08);
      }
    });
    document.body.appendChild(btn);
    this._btn = btn;
    window.__STELLAR_AUDIO_MUTED = false;
  }

  _attachUnlock() {
    const unlock = () => {
      this.ensure();
      if (this.unlocked) {
        window.removeEventListener("pointerdown", unlock);
        window.removeEventListener("keydown", unlock);
      }
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0.0 : 0.78;
      this.master.connect(this.ctx.destination);
      this._initContinuous();
      this.unlocked = true;
      return this.ctx;
    } catch {
      return null;
    }
  }

  _makeNoiseBuffer(seconds = 3.0, brown = false) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.025 * white) / 1.025;
        data[i] = Math.max(-1, Math.min(1, last * 3.4));
      } else {
        data[i] = white * 0.5;
      }
    }
    return buf;
  }

  _loopNoise(buf, filterType, freq, q = 0.8) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.value = freq;
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = 0.0;
    src.connect(flt);
    flt.connect(g);
    g.connect(this.master);
    src.start();
    return { gain: g, filter: flt };
  }

  _initContinuous() {
    const ctx = this.ctx;
    const brown = this._makeNoiseBuffer(4.0, true);
    const white = this._makeNoiseBuffer(3.0, false);

    // 1. Subtle deep-space ambient drone (warm fifth)
    const dGain = ctx.createGain();
    dGain.gain.value = 0.028;
    const dLp = ctx.createBiquadFilter();
    dLp.type = "lowpass";
    dLp.frequency.value = 180;
    for (const freq of [43.65, 65.41, 87.31]) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.connect(dLp);
      osc.start();
    }
    dLp.connect(dGain);
    dGain.connect(this.master);
    this._spaceDroneGain = dGain;

    // 2. Space movement thruster whoosh
    const th = this._loopNoise(brown, "bandpass", 220, 0.7);
    this._thrustGain = th.gain;
    this._thrustFilter = th.filter;

    // 3. Star / Sun plasma rumble
    const st = this._loopNoise(brown, "lowpass", 150, 0.6);
    this._starGain = st.gain;

    // 4. Planet / gas giant magnetic storm chorus
    const pl = this._loopNoise(white, "bandpass", 310, 2.2);
    this._planetGain = pl.gain;
    this._planetFilter = pl.filter;

    // 5. Surface atmospheric wind
    const wn = this._loopNoise(white, "bandpass", 420, 1.4);
    this._windGain = wn.gain;
    this._windFilter = wn.filter;

    // 6. Tunnel bore rock-drilling buzz
    const brGain = ctx.createGain();
    brGain.gain.value = 0.0;
    const brOsc = ctx.createOscillator();
    brOsc.type = "sawtooth";
    brOsc.frequency.value = 78;
    const brLp = ctx.createBiquadFilter();
    brLp.type = "lowpass";
    brLp.frequency.value = 320;
    brOsc.connect(brLp);
    brLp.connect(brGain);
    brGain.connect(this.master);
    brOsc.start();
    this._boreGain = brGain;
  }

  /* -----------------------------------------------------------------------
   * Per-frame continuous audio update called from main.js
   * --------------------------------------------------------------------- */
  update(app, dt) {
    if (!this.ctx || !this.unlocked || this.muted || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const inSurface = Boolean(app.surface);

    if (inSurface) {
      // Silence space layers while on planet surface
      this._spaceDroneGain.gain.setTargetAtTime(0.004, now, 0.25);
      this._thrustGain.gain.setTargetAtTime(0.0, now, 0.15);
      this._starGain.gain.setTargetAtTime(0.0, now, 0.25);
      this._planetGain.gain.setTargetAtTime(0.0, now, 0.25);

      const s = app.surface;
      const atmo = s.profile && s.profile.atmosphere ? (s.profile.atmosphere.intensity || 0.35) : 0.25;
      const windLevel = Math.min(0.09, 0.014 + atmo * 0.065);
      this._windGain.gain.setTargetAtTime(windLevel, now, 0.25);
      this._windFilter.frequency.setTargetAtTime(340 + Math.sin(now * 0.7) * 140 + atmo * 180, now, 0.3);

      // Tunnel bore continuous rock-drilling sound
      const boring = s.destruction && s.destruction.boreActive;
      this._boreGain.gain.setTargetAtTime(boring ? 0.09 : 0.0, now, 0.08);

      // Walking footsteps synced to actual surface movement speed
      const moving = s.velocity && s.grounded && (Math.hypot(s.velocity.x || 0, s.velocity.z || 0) > 1.2 || (s._lastMoveSpeed || 0) > 1.2);
      const speed = Math.max(1, s.walkSpeed || 14);
      const stepInterval = Math.max(0.18, Math.min(0.55, 0.48 - (speed / 100) * 0.28));
      if (moving && now - this._lastStep >= stepInterval) {
        this._lastStep = now;
        this._playFootstep(s.profile && s.profile.kind === "oceanic" ? 0.08 : 0.065);
      }
      this._lastCamAbs = null;
      return;
    }

    // In SPACE:
    this._windGain.gain.setTargetAtTime(0.0, now, 0.2);
    this._boreGain.gain.setTargetAtTime(0.0, now, 0.1);
    this._spaceDroneGain.gain.setTargetAtTime(0.028, now, 0.3);

    // 1. Space thruster speed whoosh
    const camAbs = app.rig.positionAbs;
    let speed = 0;
    if (this._lastCamAbs && dt > 0.0001) {
      speed = Math.hypot(
        camAbs[0] - this._lastCamAbs[0],
        camAbs[1] - this._lastCamAbs[1],
        camAbs[2] - this._lastCamAbs[2]
      ) / dt;
    }
    this._lastCamAbs = [camAbs[0], camAbs[1], camAbs[2]];
    const thrustNorm = Math.min(1.0, Math.log10(1 + speed / 1000) / 5.2);
    this._thrustGain.gain.setTargetAtTime(thrustNorm * 0.085, now, 0.12);
    this._thrustFilter.frequency.setTargetAtTime(160 + thrustNorm * 680, now, 0.12);

    // 2. Proximity to Sun, Planets, and Pulsars
    let starProx = 0;
    let planetProx = 0;
    let isGasGiant = false;
    let pulsarProx = 0;
    let pulsarRate = 11.0; // iconic rapid-fire neutron star tick rate (Hz)

    if (app.solar && app.solar.visible) {
      const [sunP, sunR] = app._solarBodyAbsRadius("sun");
      const sd = Math.hypot(sunP[0] - camAbs[0], sunP[1] - camAbs[1], sunP[2] - camAbs[2]);
      starProx = Math.max(starProx, Math.max(0, 1.0 - sd / Math.max(1, sunR * 18)));

      for (const k of app.solar.bodyKeys) {
        if (app.spaceDestruction && app.spaceDestruction.destroyedKeys.has("body:" + k)) continue;
        const [p, r] = app._solarBodyAbsRadius(k);
        const d = Math.hypot(p[0] - camAbs[0], p[1] - camAbs[1], p[2] - camAbs[2]);
        const prox = Math.max(0, 1.0 - d / Math.max(1, r * 14));
        if (prox > planetProx) {
          planetProx = prox;
          isGasGiant = ["jupiter", "saturn", "uranus", "neptune"].includes(k);
        }
      }
    }

    // Procedural stars & pulsars in nearby/pinned systems!
    if (app.systemViews) {
      for (const v of app.systemViews.values()) {
        if (!v.system || v.system.isSol) continue;
        const sp = v.system.absPos || v.system.positionAbs;
        if (!sp) continue;
        const d = Math.hypot(sp[0] - camAbs[0], sp[1] - camAbs[1], sp[2] - camAbs[2]);
        const prox = Math.max(0, 1.0 - d / 1e14);
        if (v.system.starClass === "pulsar" || (v.system.stars && v.system.stars.some((s) => s.starClass === "pulsar"))) {
          pulsarProx = Math.max(pulsarProx, Math.max(0, 1.0 - d / 5e14));
          if (app.trackedTarget && app.trackedTarget.key && app.trackedTarget.key.includes("pulsar")) {
            pulsarProx = Math.max(pulsarProx, 0.85);
          }
        } else {
          starProx = Math.max(starProx, prox * 0.85);
        }
      }
    }
    // Also trigger crisp pulsar audio whenever tracking a pulsar directly!
    if (app.trackedTarget && (app.trackedTarget.starClass === "pulsar" || (app.trackedTarget.name && /pulsar/i.test(app.trackedTarget.name)))) {
      pulsarProx = Math.max(pulsarProx, 0.92);
    }

    this._starGain.gain.setTargetAtTime(starProx * 0.14, now, 0.2);
    this._planetGain.gain.setTargetAtTime(planetProx * (isGasGiant ? 0.085 : 0.045), now, 0.25);
    this._planetFilter.frequency.setTargetAtTime(isGasGiant ? (180 + Math.sin(now * 1.1) * 70) : (420 + Math.sin(now * 0.6) * 90), now, 0.25);

    // 3. Iconic Pulsar rhythmic radio tick-tick-tick!
    if (pulsarProx > 0.05) {
      const interval = 1.0 / pulsarRate;
      if (now - this._lastPulse >= interval) {
        this._lastPulse = now;
        this._playPulsarTick(pulsarProx);
      }
    }
  }

  _playPulsarTick(intensity = 0.8) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.048);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14 * intensity, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.065);

    // Crisp radio click transient
    const clk = ctx.createOscillator();
    const cg = ctx.createGain();
    clk.type = "square";
    clk.frequency.setValueAtTime(1480, now);
    cg.gain.setValueAtTime(0.035 * intensity, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.014);
    clk.connect(cg);
    cg.connect(this.master);
    clk.start(now);
    clk.stop(now + 0.018);
  }

  _playFootstep(vol = 0.06) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(92 + Math.random() * 26, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.075);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  /* -----------------------------------------------------------------------
   * Surface Destruction One-Shot SFX
   * --------------------------------------------------------------------- */
  playMeteorImpact(scale = 1.0) {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.42);
    g.gain.setValueAtTime(Math.min(0.24, 0.14 * scale), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.48);
  }

  playNukeBlast() {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(18, now + 2.2);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(460, now);
    lp.frequency.exponentialRampToValueAtTime(75, now + 2.2);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.4);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 2.5);
  }

  playMolten() {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * 1.6);
    const buf = this._makeNoiseBuffer(1.6, false);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(850, now);
    bp.frequency.exponentialRampToValueAtTime(220, now + 1.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.6);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(now);
    src.stop(now + 1.65);
  }

  playEarthquake() {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(2.6, true);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 140;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.26, now + 0.25);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start(now);
    src.stop(now + 2.65);
  }
}
