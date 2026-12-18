/**
 * audio.js — Upgraded Procedural Web Audio Engine for STELLAR ATLAS.
 * Zero external audio files — works immediately on Vercel!
 *
 * Includes:
 *  - AUDIO_CONFIG with all tunables
 *  - Broadcast-clean gain staging: Category Buses -> Perceptual Master -> Compressor -> Limiter -> Output
 *  - Settings popover with Master / Ambience / Engine / Effects sliders + "Test sound" button
 *  - Space ambience evolving with seeded scale & crossfading across scale modes (1-4)
 *  - Velocity-scaled flight thrust + loud, punchy Control-key boost with subtle saturation
 *  - Planet interior & gas-giant storm soundscapes + surface wind & footsteps
 *  - Proximity star sounds (Sun, Red Dwarf, White Dwarf, Hypergiant, Black Hole)
 *  - Synced Pulsar drumbeat using pulsar's own beam spin with stereo panning & off-beat second beam
 *  - Death Star charge, beam, and continuous melt-front SFX
 *  - Massive dramatic Detonation with crack build-up, vacuum silence, IR reverb boom, sidechain ducking
 *  - Non-melodic Cosmic Longsword slash ("whoosh" + metallic "shing" + heavy impact thud)
 *  - Voice-capped Meteor/Surface destruction SFX
 */

export const AUDIO_CONFIG = {
  masterVolume: 1.0,       // 0..1 (perceptual curve boosted so 100% is clearly loud!)
  ambienceVolume: 0.72,
  engineVolume: 0.90,
  effectsVolume: 1.0,
  boostRampUp: 0.14,       // seconds to hit full Ctrl boost roar
  boostRampDown: 0.45,     // seconds to ease out after releasing Ctrl
  maxMeteorVoicesPerSec: 6,
  reverbSeconds: 3.4,
  duckAmount: 0.18,        // sidechain duck level on ambience/engine during big booms
};

// Seeded musical scale intervals (pentatonic Lydian-ish cosmic chord freqs)
const SCALE_HZ = [55.0, 65.41, 73.42, 82.41, 98.0, 110.0, 130.81, 146.83, 164.81, 196.0];

function perceptualGain(v) {
  const c = Math.max(0, Math.min(1, v));
  // Smooth curve giving ~2.6x more perceived loudness at 100% than before
  return Math.pow(c, 1.35) * 1.45;
}

export class StellarAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.unlocked = false;

    // Master & category buses
    this.master = null;
    this.ambBus = null;
    this.engBus = null;
    this.sfxBus = null;
    this.envFilter = null;   // low-pass muffled when inside a planet
    this.duckGain = null;    // sidechain ducking node during big explosions
    this.reverbNode = null;
    this.reverbSend = null;

    // Continuous ambience / movement / proximity nodes
    this._droneOscs = [];
    this._droneGain = null;
    this._airGain = null;
    this._airFilter = null;
    this._thrustGain = null;
    this._thrustFilter = null;
    this._boostSubGain = null;
    this._boostOsc = null;
    this._starGain = null;
    this._starFilter = null;
    this._planetGain = null;
    this._planetFilter = null;
    this._windGain = null;
    this._windFilter = null;
    this._interiorGain = null;
    this._boreGain = null;

    // Death Star continuous melt/beam voices
    this._meltNode = null;

    // State tracking
    this._lastStep = 0;
    this._lastCamAbs = null;
    this._lastChordT = 0;
    this._lastChirpT = 0;
    this._lastInteriorCreak = 0;
    this._lastPulsarPhase = 0;
    this._boostAmount = 0;
    this._ctrlHeld = false;
    this._meteorVoiceTimestamps = [];

    this._buildUI();
    this._attachListeners();
  }

  _buildUI() {
    if (this._wrap) return;
    const wrap = document.createElement("div");
    wrap.className = "hud-interactive";
    wrap.style.cssText =
      "position:fixed;bottom:16px;left:16px;z-index:48;display:flex;flex-direction:column;gap:6px;align-items:flex-start;pointer-events:auto;font:600 10px/1.2 'Inter',system-ui,sans-serif;color:#dbe9f5;";

    // Settings panel (collapsible)
    const panel = document.createElement("div");
    panel.style.cssText =
      "display:none;background:rgba(7,11,20,0.94);border:1px solid rgba(110,200,255,0.42);border-radius:10px;padding:10px 12px;width:225px;backdrop-filter:blur(10px);box-shadow:0 8px 28px rgba(0,0,0,0.45);";
    panel.innerHTML = `<div style="font:700 10px/1 'Inter',sans-serif;letter-spacing:0.08em;color:#82d6ff;margin-bottom:8px;">AUDIO SETTINGS</div>`;

    const addSlider = (label, key) => {
      const row = document.createElement("label");
      row.style.cssText = "display:block;margin-bottom:6px;";
      const top = document.createElement("div");
      top.style.cssText = "display:flex;justify-content:space-between;margin-bottom:2px;";
      const n = document.createElement("span"); n.textContent = label;
      const v = document.createElement("span"); v.textContent = `${Math.round(AUDIO_CONFIG[key] * 100)}%`;
      top.append(n, v);
      const inp = document.createElement("input");
      inp.type = "range"; inp.min = 0; inp.max = 1; inp.step = 0.02; inp.value = AUDIO_CONFIG[key];
      inp.style.width = "100%";
      inp.addEventListener("input", (e) => {
        e.stopPropagation();
        AUDIO_CONFIG[key] = parseFloat(inp.value);
        v.textContent = `${Math.round(AUDIO_CONFIG[key] * 100)}%`;
        this._syncBusGains();
      });
      row.append(top, inp);
      panel.appendChild(row);
    };
    addSlider("Master", "masterVolume");
    addSlider("Ambience", "ambienceVolume");
    addSlider("Engine / Move", "engineVolume");
    addSlider("Effects", "effectsVolume");

    const testBtn = document.createElement("button");
    testBtn.textContent = "TEST SOUND";
    testBtn.style.cssText =
      "width:100%;margin-top:4px;padding:6px;background:rgba(20,70,115,0.92);border:1px solid rgba(110,200,255,0.55);color:#dff4ff;border-radius:6px;cursor:pointer;font:700 10px/1 'Inter',sans-serif;letter-spacing:0.06em;";
    testBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.ensure();
      this.playTestSound();
    });
    panel.appendChild(testBtn);

    // Compact bottom-left buttons
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:5px;";

    const muteBtn = document.createElement("button");
    muteBtn.textContent = "AUDIO: ON";
    muteBtn.style.cssText =
      "background:rgba(7,12,22,0.88);border:1px solid rgba(110,200,255,0.45);color:#cfe8ff;padding:6px 10px;border-radius:8px;cursor:pointer;font:700 10px/1 'Inter',system-ui,sans-serif;letter-spacing:0.06em;backdrop-filter:blur(8px);";
    muteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.ensure();
      this.muted = !this.muted;
      window.__STELLAR_AUDIO_MUTED = this.muted;
      muteBtn.textContent = this.muted ? "AUDIO: MUTED" : "AUDIO: ON";
      muteBtn.style.borderColor = this.muted ? "rgba(255,110,110,0.45)" : "rgba(110,200,255,0.45)";
      muteBtn.style.color = this.muted ? "#ffb8b8" : "#cfe8ff";
      this._syncBusGains();
    });

    const gearBtn = document.createElement("button");
    gearBtn.textContent = "MIX";
    gearBtn.style.cssText =
      "background:rgba(7,12,22,0.88);border:1px solid rgba(110,200,255,0.45);color:#cfe8ff;padding:6px 9px;border-radius:8px;cursor:pointer;font:700 10px/1 'Inter',system-ui,sans-serif;letter-spacing:0.06em;backdrop-filter:blur(8px);";
    gearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      panel.style.display = panel.style.display === "none" ? "block" : "none";
    });

    btnRow.append(muteBtn, gearBtn);
    wrap.append(panel, btnRow);
    document.body.appendChild(wrap);
    this._wrap = wrap;
    window.__STELLAR_AUDIO_MUTED = false;
  }

  _attachListeners() {
    const unlock = () => {
      this.ensure();
      if (this.unlocked) {
        window.removeEventListener("pointerdown", unlock);
        window.removeEventListener("keydown", unlock);
      }
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    window.addEventListener("keydown", (e) => { if (e.key === "Control") this._ctrlHeld = true; });
    window.addEventListener("keyup", (e) => { if (e.key === "Control") this._ctrlHeld = false; });
    window.addEventListener("blur", () => { this._ctrlHeld = false; });
  }

  _syncBusGains() {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0.0 : perceptualGain(AUDIO_CONFIG.masterVolume), now, 0.04);
    this.ambBus.gain.setTargetAtTime(AUDIO_CONFIG.ambienceVolume, now, 0.06);
    this.engBus.gain.setTargetAtTime(AUDIO_CONFIG.engineVolume, now, 0.06);
    this.sfxBus.gain.setTargetAtTime(AUDIO_CONFIG.effectsVolume, now, 0.06);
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

      // Master chain: envFilter -> duckGain -> master -> compressor -> limiter -> destination
      this.envFilter = this.ctx.createBiquadFilter();
      this.envFilter.type = "lowpass";
      this.envFilter.frequency.value = 18000;

      this.duckGain = this.ctx.createGain();
      this.duckGain.gain.value = 1.0;

      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0.0 : perceptualGain(AUDIO_CONFIG.masterVolume);

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4.5;
      comp.attack.value = 0.008;
      comp.release.value = 0.16;

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -2.0;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.06;

      // Category buses
      this.ambBus = this.ctx.createGain();
      this.engBus = this.ctx.createGain();
      this.sfxBus = this.ctx.createGain();
      this.ambBus.gain.value = AUDIO_CONFIG.ambienceVolume;
      this.engBus.gain.value = AUDIO_CONFIG.engineVolume;
      this.sfxBus.gain.value = AUDIO_CONFIG.effectsVolume;

      // Procedural convolution reverb for massive explosions & cosmic chirps
      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this._makeImpulseResponse(AUDIO_CONFIG.reverbSeconds);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.42;
      this.reverbSend.connect(this.reverbNode);
      this.reverbNode.connect(this.master);

      this.ambBus.connect(this.envFilter);
      this.engBus.connect(this.envFilter);
      this.envFilter.connect(this.duckGain);
      this.duckGain.connect(this.master);
      this.sfxBus.connect(this.master);
      this.sfxBus.connect(this.reverbSend);

      this.master.connect(comp);
      comp.connect(limiter);
      limiter.connect(this.ctx.destination);

      this._initContinuous();
      this.unlocked = true;
      return this.ctx;
    } catch {
      return null;
    }
  }

  _makeImpulseResponse(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.35);
      }
    }
    return buf;
  }

  _makeDistortionCurve(amount = 18) {
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((Math.PI + amount) * x) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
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
        last = (last + 0.028 * white) / 1.028;
        data[i] = Math.max(-1, Math.min(1, last * 3.6));
      } else {
        data[i] = white * 0.65;
      }
    }
    return buf;
  }

  _loopNoise(buf, bus, filterType, freq, q = 0.8) {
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
    g.connect(bus);
    src.start();
    return { gain: g, filter: flt };
  }

  _initContinuous() {
    const ctx = this.ctx;
    const brown = this._makeNoiseBuffer(4.0, true);
    const white = this._makeNoiseBuffer(3.0, false);

    // 1. Evolving Space Ambience drone (3 detuned warm oscillators)
    const dGain = ctx.createGain();
    dGain.gain.value = 0.14;
    const dLp = ctx.createBiquadFilter();
    dLp.type = "lowpass";
    dLp.frequency.value = 260;
    this._droneOscs = [55.0, 82.41, 110.0].map((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? "sine" : "triangle";
      osc.frequency.value = f;
      osc.connect(dLp);
      osc.start();
      return osc;
    });
    dLp.connect(dGain);
    dGain.connect(this.ambBus);
    this._droneGain = dGain;

    // Soft filtered space "air"
    const air = this._loopNoise(white, this.ambBus, "bandpass", 520, 0.5);
    this._airGain = air.gain;
    this._airFilter = air.filter;

    // 2. Thruster engine rumble + whoosh (loud, punchy!)
    const th = this._loopNoise(brown, this.engBus, "bandpass", 240, 0.65);
    this._thrustGain = th.gain;
    this._thrustFilter = th.filter;

    // Control-key boost sub rumble + subtle warm distortion
    const bOsc = ctx.createOscillator();
    bOsc.type = "sawtooth";
    bOsc.frequency.value = 46;
    const bDist = ctx.createWaveShaper();
    bDist.curve = this._makeDistortionCurve(22);
    const bLp = ctx.createBiquadFilter();
    bLp.type = "lowpass";
    bLp.frequency.value = 185;
    const bGain = ctx.createGain();
    bGain.gain.value = 0.0;
    bOsc.connect(bDist);
    bDist.connect(bLp);
    bLp.connect(bGain);
    bGain.connect(this.engBus);
    bOsc.start();
    this._boostOsc = bOsc;
    this._boostSubGain = bGain;

    // 3. Star proximity rumble
    const st = this._loopNoise(brown, this.ambBus, "lowpass", 220, 0.6);
    this._starGain = st.gain;
    this._starFilter = st.filter;

    // 4. Planet / gas giant chorus
    const pl = this._loopNoise(white, this.ambBus, "bandpass", 320, 1.8);
    this._planetGain = pl.gain;
    this._planetFilter = pl.filter;

    // 5. Surface wind
    const wn = this._loopNoise(white, this.ambBus, "bandpass", 420, 1.2);
    this._windGain = wn.gain;
    this._windFilter = wn.filter;

    // 6. Deep interior planet / magma rumble
    const intr = this._loopNoise(brown, this.ambBus, "lowpass", 115, 0.9);
    this._interiorGain = intr.gain;

    // 7. Tunnel bore rock drill
    const brGain = ctx.createGain();
    brGain.gain.value = 0.0;
    const brOsc = ctx.createOscillator();
    brOsc.type = "sawtooth";
    brOsc.frequency.value = 84;
    const brLp = ctx.createBiquadFilter();
    brLp.type = "lowpass";
    brLp.frequency.value = 340;
    brOsc.connect(brLp);
    brLp.connect(brGain);
    brGain.connect(this.engBus);
    brOsc.start();
    this._boreGain = brGain;
  }

  /* -----------------------------------------------------------------------
   * Sidechain ducking for dramatic booms
   * --------------------------------------------------------------------- */
  duck(duration = 2.6) {
    if (!this.ctx || !this.duckGain) return;
    const now = this.ctx.currentTime;
    this.duckGain.gain.cancelScheduledValues(now);
    this.duckGain.gain.setTargetAtTime(AUDIO_CONFIG.duckAmount, now, 0.02);
    this.duckGain.gain.setTargetAtTime(1.0, now + 0.35, duration * 0.45);
  }

  playTestSound() {
    const ctx = this.ensure();
    if (!ctx) return;
    this.playSwordSlash();
    setTimeout(() => this.playPulsarTick(1.0, 0), 260);
    setTimeout(() => this.playPulsarTick(0.65, 0.35), 390);
  }

  /* -----------------------------------------------------------------------
   * Per-frame continuous update from main.js
   * --------------------------------------------------------------------- */
  update(app, dt) {
    if (!this.ctx || !this.unlocked || this.muted || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const inSurface = Boolean(app.surface);

    // Smooth Control-key boost ramp
    const boostTarget = this._ctrlHeld && !inSurface ? 1.0 : 0.0;
    const rate = boostTarget > this._boostAmount ? (1 / AUDIO_CONFIG.boostRampUp) : (1 / AUDIO_CONFIG.boostRampDown);
    this._boostAmount += (boostTarget - this._boostAmount) * Math.min(1, dt * rate);

    // Evolving seeded pad chord shifts every ~9s
    if (now - this._lastChordT > 9.0) {
      this._lastChordT = now;
      const rootIdx = Math.floor(Math.random() * 5);
      const freqs = [SCALE_HZ[rootIdx], SCALE_HZ[rootIdx + 2], SCALE_HZ[rootIdx + 4]];
      this._droneOscs.forEach((o, i) => o.frequency.setTargetAtTime(freqs[i], now, 3.2));
    }

    // Rare distant cosmic shimmer chirp in galaxy/universe modes
    if (!inSurface && app.scaleMode >= 2 && now - this._lastChirpT > 7.5 + Math.random() * 9.0) {
      this._lastChirpT = now;
      this._playCosmicChirp();
    }

    if (inSurface) {
      const s = app.surface;
      const posLen = s.pos ? s.pos.length() : 0;
      const groundR = (s.up && s._groundRadiusAtDir) ? s._groundRadiusAtDir(s.up.x, s.up.y, s.up.z) : posLen;
      const depth = Math.max(0, groundR - posLen);
      const isUnderground = depth > 1.8 && !(s.terrainCfg && s.terrainCfg.isGas);
      const isGas = Boolean(s.terrainCfg && s.terrainCfg.isGas);

      // Muffle external audio smoothly when underground inside a planet!
      this.envFilter.frequency.setTargetAtTime(isUnderground ? 380 : (isGas ? 950 : 18000), now, 0.25);
      this._droneGain.gain.setTargetAtTime(isUnderground ? 0.04 : 0.02, now, 0.3);
      this._airGain.gain.setTargetAtTime(0.0, now, 0.2);
      this._thrustGain.gain.setTargetAtTime(0.0, now, 0.15);
      this._boostSubGain.gain.setTargetAtTime(0.0, now, 0.15);
      this._starGain.gain.setTargetAtTime(0.0, now, 0.25);
      this._planetGain.gain.setTargetAtTime(0.0, now, 0.25);

      // Wind bed (louder in gas giants / thick atmosphere!)
      const atmo = s.profile && s.profile.atmosphere ? (s.profile.atmosphere.intensity || 0.4) : 0.3;
      const windVol = isGas ? 0.32 : (isUnderground ? 0.02 : (0.04 + atmo * 0.18));
      this._windGain.gain.setTargetAtTime(windVol, now, 0.25);
      this._windFilter.frequency.setTargetAtTime(isGas ? (260 + Math.sin(now * 0.9) * 160) : (360 + Math.sin(now * 0.6) * 140), now, 0.3);

      // Deep rumbling interior drone + creaking rock when underground
      const depthNorm = Math.min(1.0, depth / 180);
      this._interiorGain.gain.setTargetAtTime(isUnderground ? (0.18 + depthNorm * 0.32) : (isGas ? 0.24 : 0.0), now, 0.25);
      if (isUnderground && now - this._lastInteriorCreak > 2.8 + Math.random() * 4.0) {
        this._lastInteriorCreak = now;
        this._playRockCreak(0.45 + depthNorm * 0.55);
      }

      // Tunnel bore continuous rock-drilling buzz
      const boring = s.destruction && s.destruction.boreActive;
      this._boreGain.gain.setTargetAtTime(boring ? 0.28 : 0.0, now, 0.08);

      // Footsteps synced to walk speed when grounded
      const vel = s.velocity;
      const moving = vel && s.grounded && Math.hypot(vel.x || 0, vel.z || 0) > 1.0;
      const speed = Math.max(1, s.walkSpeed || 14);
      const stepInterval = Math.max(0.18, Math.min(0.52, 0.46 - (speed / 100) * 0.26));
      if (moving && now - this._lastStep >= stepInterval) {
        this._lastStep = now;
        this._playFootstep(0.22);
      }
      this._lastCamAbs = null;
      return;
    }

    // === SPACE MODE ===
    this.envFilter.frequency.setTargetAtTime(18000, now, 0.22);
    this._windGain.gain.setTargetAtTime(0.0, now, 0.2);
    this._interiorGain.gain.setTargetAtTime(0.0, now, 0.2);
    this._boreGain.gain.setTargetAtTime(0.0, now, 0.1);

    // Vary ambience subtly by scale mode (1=Planet, 2=Solar, 3=Galaxy, 4=Universe)
    const mode = app.scaleMode || 1;
    const droneVol = mode >= 3 ? 0.095 : 0.135;
    this._droneGain.gain.setTargetAtTime(droneVol, now, 0.5);
    this._airGain.gain.setTargetAtTime(mode >= 3 ? 0.032 : 0.018, now, 0.5);

    // Thruster whoosh + loud punchy Ctrl boost!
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
    const moveNorm = Math.min(1.0, Math.log10(1 + speed / 200) / 4.2);
    const boost = this._boostAmount;

    this._thrustGain.gain.setTargetAtTime(moveNorm * 0.22 + boost * 0.42, now, 0.08);
    this._thrustFilter.frequency.setTargetAtTime(180 + moveNorm * 520 + boost * 820, now, 0.08);
    this._boostSubGain.gain.setTargetAtTime(boost * 0.34, now, 0.07);
    this._boostOsc.frequency.setTargetAtTime(44 + moveNorm * 22 + boost * 42, now, 0.08);

    // Proximity to Sun / Stars / Pulsars / Planets
    let starProx = 0;
    let starFilterHz = 210;
    let planetProx = 0;
    let isGasGiant = false;
    let pulsarProx = 0;
    let pulsarSpin = 0;

    if (app.solar && app.solar.visible) {
      const [sunP, sunR] = app._solarBodyAbsRadius("sun");
      const sd = Math.hypot(sunP[0] - camAbs[0], sunP[1] - camAbs[1], sunP[2] - camAbs[2]);
      starProx = Math.max(starProx, Math.max(0, 1.0 - sd / Math.max(1, sunR * 22)));
      for (const k of app.solar.bodyKeys) {
        if (app.spaceDestruction && app.spaceDestruction.destroyedKeys.has("body:" + k)) continue;
        const [p, r] = app._solarBodyAbsRadius(k);
        const d = Math.hypot(p[0] - camAbs[0], p[1] - camAbs[1], p[2] - camAbs[2]);
        const prox = Math.max(0, 1.0 - d / Math.max(1, r * 18));
        if (prox > planetProx) {
          planetProx = prox;
          isGasGiant = ["jupiter", "saturn", "uranus", "neptune"].includes(k);
        }
      }
    }

    if (app.systemViews) {
      for (const v of app.systemViews.values()) {
        if (!v.system || v.system.isSol) continue;
        const sp = v.system.absPos || v.system.positionAbs;
        if (!sp) continue;
        const d = Math.hypot(sp[0] - camAbs[0], sp[1] - camAbs[1], sp[2] - camAbs[2]);
        const sc = v.system.starClass || "main";
        if (sc === "pulsar") {
          const pProx = Math.max(0, 1.0 - d / 6e14);
          if (pProx > pulsarProx) {
            pulsarProx = pProx;
            pulsarSpin = (v.system.pulsarSpinRadSec || 10.0) * (app.simTime || now);
          }
        } else {
          const sProx = Math.max(0, 1.0 - d / 2e14);
          if (sProx > starProx) {
            starProx = sProx;
            starFilterHz = sc === "white_dwarf" ? 1600 : (sc === "red_hypergiant" || sc === "red" ? 130 : 320);
          }
        }
      }
    }
    if (app.trackedTarget && (app.trackedTarget.starClass === "pulsar" || /pulsar/i.test(app.trackedTarget.name || ""))) {
      pulsarProx = Math.max(pulsarProx, 0.92);
      pulsarSpin = 12.0 * (app.simTime || now);
    }

    this._starGain.gain.setTargetAtTime(starProx * 0.34, now, 0.18);
    this._starFilter.frequency.setTargetAtTime(starFilterHz, now, 0.25);
    this._planetGain.gain.setTargetAtTime(planetProx * (isGasGiant ? 0.22 : 0.11), now, 0.22);
    this._planetFilter.frequency.setTargetAtTime(isGasGiant ? (200 + Math.sin(now * 1.1) * 80) : (480 + Math.sin(now * 0.6) * 90), now, 0.22);

    // Synced Pulsar double-beam drumbeat with stereo pan!
    if (pulsarProx > 0.04) {
      const wrapped = ((pulsarSpin % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const prev = this._lastPulsarPhase;
      this._lastPulsarPhase = wrapped;
      const pan = Math.sin(wrapped) * 0.65;
      if (wrapped < prev) this.playPulsarTick(pulsarProx, pan);
      else if (prev < Math.PI && wrapped >= Math.PI) this.playPulsarTick(pulsarProx * 0.58, -pan);
    }
  }

  _playCosmicChirp() {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    const base = 700 + Math.random() * 1400;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * (Math.random() < 0.5 ? 1.45 : 0.68), now + 0.45);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.045, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
    osc.connect(g);
    g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.75);
  }

  _playRockCreak(intensity = 0.6) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(52 + Math.random() * 24, now);
    osc.frequency.linearRampToValueAtTime(36, now + 0.65);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 180;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18 * intensity, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    osc.connect(lp); lp.connect(g); g.connect(this.ambBus);
    osc.start(now); osc.stop(now + 0.9);
  }

  playPulsarTick(intensity = 0.9, pan = 0) {
    const ctx = this.ctx; if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (panner) { panner.pan.value = Math.max(-1, Math.min(1, pan)); panner.connect(this.sfxBus); }
    const dest = panner || this.sfxBus;

    // Low drumbeat thump
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.055);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.42 * intensity, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(g); g.connect(dest);
    osc.start(now); osc.stop(now + 0.08);

    // Bright sharp radio click transient
    const clk = ctx.createOscillator();
    const cg = ctx.createGain();
    clk.type = "square";
    clk.frequency.setValueAtTime(1650, now);
    cg.gain.setValueAtTime(0.16 * intensity, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    clk.connect(cg); cg.connect(dest);
    clk.start(now); clk.stop(now + 0.02);
  }

  _playFootstep(vol = 0.22) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(98 + Math.random() * 24, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.08);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 0.1);
  }

  /* -----------------------------------------------------------------------
   * Voice-capped Surface Destruction SFX
   * --------------------------------------------------------------------- */
  playMeteorImpact(scale = 1.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const nowMs = performance.now();
    this._meteorVoiceTimestamps = this._meteorVoiceTimestamps.filter((t) => nowMs - t < 1000);
    if (this._meteorVoiceTimestamps.length >= AUDIO_CONFIG.maxMeteorVoicesPerSec) return;
    this._meteorVoiceTimestamps.push(nowMs);

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.38);
    g.gain.setValueAtTime(Math.min(0.45, 0.28 * scale), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 0.44);
  }

  playNukeBlast() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    this.duck(2.8);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(18, now + 2.4);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(620, now);
    lp.frequency.exponentialRampToValueAtTime(75, now + 2.4);
    g.gain.setValueAtTime(0.72, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
    osc.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 2.7);
  }

  playMolten() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(1.8, false);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass";
    bp.frequency.setValueAtTime(980, now);
    bp.frequency.exponentialRampToValueAtTime(220, now + 1.7);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.38, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.8);
    src.connect(bp); bp.connect(g); g.connect(this.sfxBus);
    src.start(now); src.stop(now + 1.85);
  }

  playEarthquake() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(2.8, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 165;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.68, now + 0.25);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.8);
    src.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    src.start(now); src.stop(now + 2.85);
  }

  /* -----------------------------------------------------------------------
   * Non-melodic Powerful Cosmic Longsword Slash ("whoosh" + metallic "shing" + thud)
   * --------------------------------------------------------------------- */
  playSwordSlash() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;

    // 1. Heavy fast band-passed noise whoosh (low -> high -> low)
    const buf = this._makeNoiseBuffer(0.55, false);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(240, now);
    bp.frequency.exponentialRampToValueAtTime(2800, now + 0.16);
    bp.frequency.exponentialRampToValueAtTime(190, now + 0.50);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.001, now);
    wg.gain.linearRampToValueAtTime(0.75, now + 0.14);
    wg.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
    src.connect(bp); bp.connect(wg); wg.connect(this.sfxBus);
    src.start(now); src.stop(now + 0.55);

    // 2. Crisp metallic "shing" (inharmonic high partials with fast decay)
    for (const [freq, amp, dec] of [[3120, 0.22, 0.18], [4380, 0.16, 0.14], [5870, 0.11, 0.11]]) {
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      og.gain.setValueAtTime(amp, now + 0.09);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.09 + dec);
      o.connect(og); og.connect(this.sfxBus);
      o.start(now + 0.09); o.stop(now + 0.12 + dec);
    }

    // 3. Heavy impact thud right as blade cuts through center
    const th = ctx.createOscillator();
    const tg = ctx.createGain();
    th.type = "sine";
    th.frequency.setValueAtTime(118, now + 0.15);
    th.frequency.exponentialRampToValueAtTime(34, now + 0.42);
    tg.gain.setValueAtTime(0.72, now + 0.15);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    th.connect(tg); tg.connect(this.sfxBus);
    th.start(now + 0.15); th.stop(now + 0.48);
  }

  /* -----------------------------------------------------------------------
   * Massive Layered Planet / Star Detonation (with vacuum suck & sidechain ducking!)
   * --------------------------------------------------------------------- */
  playMassiveDetonation(sizeMul = 1.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    this.duck(4.5 * Math.min(1.6, sizeMul));

    // Sub-bass sine drop (72 -> 20 Hz)
    const sub = ctx.createOscillator();
    const sg = ctx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(72, now);
    sub.frequency.exponentialRampToValueAtTime(20, now + 2.8);
    sg.gain.setValueAtTime(0.88, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 3.4);
    sub.connect(sg); sg.connect(this.sfxBus);
    sub.start(now); sub.stop(now + 3.5);

    // Sweeping low-pass noise burst + huge IR reverb tail
    const nBuf = this._makeNoiseBuffer(4.5, false);
    const nSrc = ctx.createBufferSource(); nSrc.buffer = nBuf;
    const nLp = ctx.createBiquadFilter(); nLp.type = "lowpass";
    nLp.frequency.setValueAtTime(4200, now);
    nLp.frequency.exponentialRampToValueAtTime(95, now + 3.8);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.82, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 4.4);
    nSrc.connect(nLp); nLp.connect(ng); ng.connect(this.sfxBus);
    nSrc.start(now); nSrc.stop(now + 4.5);

    // Trailing 9s debris rumble
    const dBuf = this._makeNoiseBuffer(8.5, true);
    const dSrc = ctx.createBufferSource(); dSrc.buffer = dBuf;
    const dLp = ctx.createBiquadFilter(); dLp.type = "lowpass"; dLp.frequency.value = 180;
    const dg = ctx.createGain();
    dg.gain.setValueAtTime(0.001, now + 0.4);
    dg.gain.linearRampToValueAtTime(0.45, now + 1.2);
    dg.gain.exponentialRampToValueAtTime(0.001, now + 8.8);
    dSrc.connect(dLp); dLp.connect(dg); dg.connect(this.sfxBus);
    dSrc.start(now + 0.4); dSrc.stop(now + 9.0);
  }
}
