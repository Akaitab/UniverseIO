/**
 * audio.js — Single Unified Procedural Web Audio Engine for STELLAR ATLAS.
 * Zero external audio files. ALL game sounds (space, ambience, movement,
 * stars, pulsars, planets, surface, AND all space/surface destructions)
 * route through ONE AudioContext -> Category Buses -> Master -> Compressor -> Limiter.
 */

export const AUDIO_CONFIG = {
  masterVolume: 1.0,
  ambienceVolume: 0.78,
  engineVolume: 0.58,      // dialed down so movement never drowns out effects
  effectsVolume: 1.0,
  boostRampUp: 0.14,
  boostRampDown: 0.45,
  maxMeteorVoicesPerSec: 6,
  reverbSeconds: 3.6,
  duckAmount: 0.14,
};

// Warm calm Lydian/pentatonic pad frequencies
const CALM_CHORDS = [
  [55.00, 82.41, 110.00, 164.81],
  [49.00, 73.42, 98.00, 146.83],
  [65.41, 98.00, 130.81, 196.00],
  [43.65, 65.41, 87.31, 130.81],
];

function perceptualGain(v) {
  const c = Math.max(0, Math.min(1, v));
  return Math.pow(c, 1.35) * 1.45;
}

export class StellarAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.unlocked = false;

    this.master = null;
    this.ambBus = null;
    this.engBus = null;
    this.sfxBus = null;
    this.envFilter = null;
    this.duckGain = null;
    this.reverbNode = null;
    this.reverbSend = null;

    this._droneOscs = [];
    this._droneGain = null;
    this._airGain = null;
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

    this._lastStep = 0;
    this._lastCamAbs = null;
    this._lastChordT = 0;
    this._chordIdx = 0;
    this._lastChirpT = 0;
    this._lastInteriorCreak = 0;
    this._lastPulsarPhase = 0;
    this._lastPulsarMs = 0;
    this._lastFlareT = 0;
    this._boostAmount = 0;
    this._ctrlHeld = false;
    this._meteorVoiceTimestamps = [];

    this._buildUI();
    this._attachListeners();
  }

  _buildUI() {
    if (this._wrap) return;
    const wrap = document.createElement("div");
    wrap.id = "stellar-audio-wrap";
    wrap.className = "hud-interactive";
    wrap.style.cssText =
      "position:fixed;bottom:58px;left:16px;z-index:48;display:flex;flex-direction:column;gap:6px;align-items:flex-start;pointer-events:auto;font:600 10px/1.2 'Inter',system-ui,sans-serif;color:#dbe9f5;";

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
      this.playSwordSlash();
      setTimeout(() => this.playPulsarTick(1.0, 0), 340);
      setTimeout(() => this.playPulsarTick(0.65, 0.35), 480);
    });
    panel.appendChild(testBtn);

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
      this.envFilter = this.ctx.createBiquadFilter();
      this.envFilter.type = "lowpass";
      this.envFilter.frequency.value = 18000;

      this.duckGain = this.ctx.createGain();
      this.duckGain.gain.value = 1.0;

      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0.0 : perceptualGain(AUDIO_CONFIG.masterVolume);

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 4.5;
      comp.attack.value = 0.008; comp.release.value = 0.16;

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -2.0; limiter.knee.value = 0; limiter.ratio.value = 20;
      limiter.attack.value = 0.002; limiter.release.value = 0.06;

      this.ambBus = this.ctx.createGain();
      this.engBus = this.ctx.createGain();
      this.sfxBus = this.ctx.createGain();
      this.ambBus.gain.value = AUDIO_CONFIG.ambienceVolume;
      this.engBus.gain.value = AUDIO_CONFIG.engineVolume;
      this.sfxBus.gain.value = AUDIO_CONFIG.effectsVolume;

      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this._makeImpulseResponse(AUDIO_CONFIG.reverbSeconds);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.45;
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
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.3);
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
    src.buffer = buf; src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = filterType; flt.frequency.value = freq; flt.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0.0;
    src.connect(flt); flt.connect(g); g.connect(bus);
    src.start();
    return { gain: g, filter: flt };
  }

  _initContinuous() {
    const ctx = this.ctx;
    const brown = this._makeNoiseBuffer(4.0, true);
    const white = this._makeNoiseBuffer(3.0, false);

    // 1. Calm warm evolving space pad (4 smooth sine voices)
    const dGain = ctx.createGain();
    dGain.gain.value = 0.14;
    const dLp = ctx.createBiquadFilter();
    dLp.type = "lowpass"; dLp.frequency.value = 340;
    this._droneOscs = CALM_CHORDS[0].map((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? "sine" : "triangle";
      osc.frequency.value = f;
      osc.detune.value = (i - 1.5) * 4.5; // warm lush chorus
      osc.connect(dLp);
      osc.start();
      return osc;
    });
    dLp.connect(dGain);
    dGain.connect(this.ambBus);
    dGain.connect(this.reverbSend);
    this._droneGain = dGain;

    // Gentle airy shimmer
    const air = this._loopNoise(white, this.ambBus, "bandpass", 640, 0.5);
    this._airGain = air.gain;

    // 2. Movement thrust (dialed down so it feels smooth, not overpowering!)
    const th = this._loopNoise(brown, this.engBus, "bandpass", 210, 0.65);
    this._thrustGain = th.gain; this._thrustFilter = th.filter;

    const bOsc = ctx.createOscillator();
    bOsc.type = "sawtooth"; bOsc.frequency.value = 46;
    const bDist = ctx.createWaveShaper(); bDist.curve = this._makeDistortionCurve(18);
    const bLp = ctx.createBiquadFilter(); bLp.type = "lowpass"; bLp.frequency.value = 175;
    const bGain = ctx.createGain(); bGain.gain.value = 0.0;
    bOsc.connect(bDist); bDist.connect(bLp); bLp.connect(bGain); bGain.connect(this.engBus);
    bOsc.start();
    this._boostOsc = bOsc; this._boostSubGain = bGain;

    // 3. Star & planet proximity beds
    const st = this._loopNoise(brown, this.ambBus, "lowpass", 220, 0.6);
    this._starGain = st.gain; this._starFilter = st.filter;

    const pl = this._loopNoise(white, this.ambBus, "bandpass", 320, 1.8);
    this._planetGain = pl.gain; this._planetFilter = pl.filter;

    // 4. Surface wind, interior rumble, & bore drill
    const wn = this._loopNoise(white, this.ambBus, "bandpass", 420, 1.2);
    this._windGain = wn.gain; this._windFilter = wn.filter;

    const intr = this._loopNoise(brown, this.ambBus, "lowpass", 115, 0.9);
    this._interiorGain = intr.gain;

    const brGain = ctx.createGain(); brGain.gain.value = 0.0;
    const brOsc = ctx.createOscillator(); brOsc.type = "sawtooth"; brOsc.frequency.value = 68;
    const brLp = ctx.createBiquadFilter(); brLp.type = "lowpass"; brLp.frequency.value = 260;
    brOsc.connect(brLp); brLp.connect(brGain);
    // Gritty rock-excavation crumbling noise bed!
    const brNoise = ctx.createBufferSource(); brNoise.buffer = brown; brNoise.loop = true;
    const brBp = ctx.createBiquadFilter(); brBp.type = "bandpass"; brBp.frequency.value = 420; brBp.Q.value = 0.9;
    const brNG = ctx.createGain(); brNG.gain.value = 1.65;
    brNoise.connect(brBp); brBp.connect(brNG); brNG.connect(brGain);
    brGain.connect(this.engBus);
    brOsc.start(); brNoise.start();
    this._boreGain = brGain;
  }

  duck(duration = 2.6) {
    if (!this.ctx || !this.duckGain) return;
    const now = this.ctx.currentTime;
    this.duckGain.gain.cancelScheduledValues(now);
    this.duckGain.gain.setTargetAtTime(AUDIO_CONFIG.duckAmount, now, 0.02);
    this.duckGain.gain.setTargetAtTime(1.0, now + 0.45, duration * 0.45);
  }

  update(app, dt) {
    if (!this.ctx || !this.unlocked || this.muted || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const inSurface = Boolean(app.surface);

    const boostTarget = this._ctrlHeld && !inSurface ? 1.0 : 0.0;
    const rate = boostTarget > this._boostAmount ? (1 / AUDIO_CONFIG.boostRampUp) : (1 / AUDIO_CONFIG.boostRampDown);
    this._boostAmount += (boostTarget - this._boostAmount) * Math.min(1, dt * rate);

    // Calm slow evolving pad chord progression every ~10s
    if (now - this._lastChordT > 10.0) {
      this._lastChordT = now;
      this._chordIdx = (this._chordIdx + 1) % CALM_CHORDS.length;
      const chord = CALM_CHORDS[this._chordIdx];
      this._droneOscs.forEach((o, i) => o.frequency.setTargetAtTime(chord[i], now, 3.8));
    }

    if (inSurface) {
      const s = app.surface;
      const posLen = s.pos ? s.pos.length() : 0;
      const groundR = (s.up && s._groundRadiusAtDir) ? s._groundRadiusAtDir(s.up.x, s.up.y, s.up.z) : posLen;
      const depth = Math.max(0, groundR - posLen);
      const isUnderground = depth > 1.8 && !(s.terrainCfg && s.terrainCfg.isGas);
      const isGas = Boolean(s.terrainCfg && s.terrainCfg.isGas);

      this.envFilter.frequency.setTargetAtTime(isUnderground ? 380 : (isGas ? 950 : 18000), now, 0.25);
      this._droneGain.gain.setTargetAtTime(isUnderground ? 0.04 : 0.025, now, 0.3);
      this._airGain.gain.setTargetAtTime(0.0, now, 0.2);
      this._thrustGain.gain.setTargetAtTime(0.0, now, 0.15);
      this._boostSubGain.gain.setTargetAtTime(0.0, now, 0.15);
      this._starGain.gain.setTargetAtTime(0.0, now, 0.25);
      this._planetGain.gain.setTargetAtTime(0.0, now, 0.25);

      const atmo = s.profile && s.profile.atmosphere ? (s.profile.atmosphere.intensity || 0.4) : 0.3;
      this._windGain.gain.setTargetAtTime(isGas ? 0.28 : (isUnderground ? 0.02 : (0.04 + atmo * 0.16)), now, 0.25);
      this._windFilter.frequency.setTargetAtTime(isGas ? (260 + Math.sin(now * 0.9) * 150) : (360 + Math.sin(now * 0.6) * 130), now, 0.3);

      const depthNorm = Math.min(1.0, depth / 180);
      this._interiorGain.gain.setTargetAtTime(isUnderground ? (0.18 + depthNorm * 0.32) : (isGas ? 0.22 : 0.0), now, 0.25);
      if (isUnderground && now - this._lastInteriorCreak > 2.8 + Math.random() * 4.0) {
        this._lastInteriorCreak = now;
        this._playRockCreak(0.45 + depthNorm * 0.55);
      }

      const boring = s.destruction && s.destruction.boreActive;
      this._boreGain.gain.setTargetAtTime(boring ? 0.52 : 0.0, now, 0.06);

      // SurfaceWorld uses this.pos (no this.velocity!) — track real position delta ALWAYS!
      let movedDist = 0;
      if (s.pos && s._prevAudioPos) {
        movedDist = s.pos.distanceTo(s._prevAudioPos);
      }
      if (s.pos) {
        if (!s._prevAudioPos) s._prevAudioPos = s.pos.clone();
        else s._prevAudioPos.copy(s.pos);
      }
      const isMoving = movedDist > 0.04;
      const speed = Math.max(1, s.walkSpeed || 14);
      const stepInterval = Math.max(0.18, Math.min(0.46, 0.42 - (speed / 100) * 0.22));
      if (isMoving && (s.grounded || isUnderground) && now - this._lastStep >= stepInterval) {
        this._lastStep = now;
        this._playFootstep(isUnderground ? 0.42 : 0.36);
      }
      this._lastCamAbs = null;
      return;
    }

    // === SPACE MODE ===
    this.envFilter.frequency.setTargetAtTime(18000, now, 0.22);
    this._windGain.gain.setTargetAtTime(0.0, now, 0.2);
    this._interiorGain.gain.setTargetAtTime(0.0, now, 0.2);
    this._boreGain.gain.setTargetAtTime(0.0, now, 0.1);

    const mode = app.scaleMode || 1;
    this._droneGain.gain.setTargetAtTime(mode >= 3 ? 0.11 : 0.15, now, 0.5);
    this._airGain.gain.setTargetAtTime(mode >= 3 ? 0.028 : 0.018, now, 0.5);

    // Decreased movement thrust so it sounds awesome without drowning effects!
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
    const moveNorm = Math.min(1.0, Math.log10(1 + speed / 260) / 4.4);
    const boost = this._boostAmount;
    this._thrustGain.gain.setTargetAtTime(moveNorm * 0.095 + boost * 0.24, now, 0.09);
    this._thrustFilter.frequency.setTargetAtTime(180 + moveNorm * 420 + boost * 680, now, 0.09);
    this._boostSubGain.gain.setTargetAtTime(boost * 0.18, now, 0.08);
    this._boostOsc.frequency.setTargetAtTime(44 + moveNorm * 20 + boost * 38, now, 0.09);

    // Proximity to Sun, Planets, AND Procedural Stars/Pulsars (FIXED: uses positionKm!)
    let starProx = 0;
    let starFilterHz = 210;
    let planetProx = 0;
    let isGasGiant = false;
    let pulsarProx = 0;
    let pulsarSpinRate = 10.0;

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
        const sp = v.system.positionKm; // <-- FIXED! Was absPos/positionAbs which was undefined!
        if (!sp) continue;
        const d = Math.hypot(sp[0] - camAbs[0], sp[1] - camAbs[1], sp[2] - camAbs[2]);
        const sc = v.system.starClass || "main";
        const isPulsar = sc === "pulsar" || (v.local && v.local.starViews && v.local.starViews.some((sv) => sv.spec && sv.spec.starClass === "pulsar"));
        if (isPulsar) {
          const pProx = Math.max(0, 1.0 - d / 1.5e15);
          if (pProx > pulsarProx) {
            pulsarProx = pProx;
            const psv = v.local && v.local.starViews && v.local.starViews.find((sv) => sv.spec && sv.spec.starClass === "pulsar");
            pulsarSpinRate = (psv && psv.spec && psv.spec.pulsarSpinRadSec) ? psv.spec.pulsarSpinRadSec : 10.0;
          }
        } else {
          const sProx = Math.max(0, 1.0 - d / 3e14);
          if (sProx > starProx) {
            starProx = sProx;
            starFilterHz = sc === "white_dwarf" ? 1500 : (sc === "red_hypergiant" ? 130 : 300);
          }
        }
      }
    }
    if (app.trackedTarget && (app.trackedTarget.starClass === "pulsar" || /pulsar/i.test(app.trackedTarget.name || ""))) {
      pulsarProx = Math.max(pulsarProx, 0.95);
    }

    this._starGain.gain.setTargetAtTime(starProx * 0.44, now, 0.18);
    this._starFilter.frequency.setTargetAtTime(starFilterHz, now, 0.25);
    if (starProx > 0.12 && now - this._lastFlareT > 1.8 + Math.random() * 1.8) {
      this._lastFlareT = now;
      this._playSolarFlare(starProx);
    }
    this._planetGain.gain.setTargetAtTime(planetProx * (isGasGiant ? 0.22 : 0.11), now, 0.22);
    this._planetFilter.frequency.setTargetAtTime(isGasGiant ? (200 + Math.sin(now * 1.1) * 75) : (460 + Math.sin(now * 0.6) * 85), now, 0.22);

    // Rapid-fire millisecond Pulsar drumroll (~20-24 pulses/sec!) with stereo pan
    if (pulsarProx > 0.04) {
      const nowMs = performance.now();
      const rateHz = Math.max(18, Math.min(26, pulsarSpinRate * 2.2));
      const intervalMs = 1000 / rateHz;
      if (nowMs - this._lastPulsarMs >= intervalMs) {
        this._lastPulsarMs = nowMs;
        const pan = Math.sin(now * 8.0) * 0.72;
        this.playPulsarTick(pulsarProx, pan);
      }
    }
  }

  _playSolarFlare(intensity = 0.8) {
    const ctx = this.ctx; if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(1.9, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(140, now);
    bp.frequency.exponentialRampToValueAtTime(680, now + 0.55);
    bp.frequency.exponentialRampToValueAtTime(160, now + 1.85);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.42 * intensity, now + 0.42);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.9);
    src.connect(bp); bp.connect(g); g.connect(this.ambBus);
    src.start(now); src.stop(now + 1.95);
  }

  _playRockCreak(intensity = 0.6) {
    const ctx = this.ctx; const now = ctx.currentTime;
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(52 + Math.random() * 24, now);
    osc.frequency.linearRampToValueAtTime(34, now + 0.65);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 180;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22 * intensity, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    osc.connect(lp); lp.connect(g); g.connect(this.ambBus);
    osc.start(now); osc.stop(now + 0.9);
  }

  playPulsarTick(intensity = 0.95, pan = 0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (panner) { panner.pan.value = Math.max(-1, Math.min(1, pan)); panner.connect(this.sfxBus); }
    const dest = panner || this.sfxBus;

    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.055);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.55 * intensity, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(g); g.connect(dest);
    osc.start(now); osc.stop(now + 0.08);

    const clk = ctx.createOscillator(); const cg = ctx.createGain();
    clk.type = "square"; clk.frequency.setValueAtTime(1750, now);
    cg.gain.setValueAtTime(0.22 * intensity, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    clk.connect(cg); cg.connect(dest);
    clk.start(now); clk.stop(now + 0.02);
  }

  _playFootstep(vol = 0.36) {
    const ctx = this.ctx; const now = ctx.currentTime;
    // Soft boot thump
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(88 + Math.random() * 20, now);
    osc.frequency.exponentialRampToValueAtTime(30, now + 0.09);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
    osc.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 0.11);

    // Subtle dirt / gravel crunch
    const buf = this._makeNoiseBuffer(0.09, true);
    const nSrc = ctx.createBufferSource(); nSrc.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 340 + Math.random() * 140; bp.Q.value = 1.1;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.72, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    nSrc.connect(bp); bp.connect(ng); ng.connect(this.sfxBus);
    nSrc.start(now); nSrc.stop(now + 0.095);
  }

  /* -----------------------------------------------------------------------
   * Surface Destruction SFX
   * --------------------------------------------------------------------- */
  playMeteorImpact(scale = 1.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const nowMs = performance.now();
    this._meteorVoiceTimestamps = this._meteorVoiceTimestamps.filter((t) => nowMs - t < 1000);
    if (this._meteorVoiceTimestamps.length >= AUDIO_CONFIG.maxMeteorVoicesPerSec) return;
    this._meteorVoiceTimestamps.push(nowMs);
    const now = ctx.currentTime;
    const v = Math.min(0.62, 0.42 * scale);

    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.42);
    g.gain.setValueAtTime(v, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    osc.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 0.48);

    const buf = this._makeNoiseBuffer(0.45, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(1100, now);
    lp.frequency.exponentialRampToValueAtTime(140, now + 0.42);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(v * 0.85, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(lp); lp.connect(ng); ng.connect(this.sfxBus);
    src.start(now); src.stop(now + 0.47);
  }

  playNukeBlast() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    this.duck(3.4);
    const now = ctx.currentTime;
    // Deep sub-bass atomic drop
    const sub = ctx.createOscillator(); const sg = ctx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(86, now);
    sub.frequency.exponentialRampToValueAtTime(16, now + 3.0);
    sg.gain.setValueAtTime(0.98, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 3.4);
    sub.connect(sg); sg.connect(this.sfxBus);
    sub.start(now); sub.stop(now + 3.5);

    // Massive low-passed shockwave boom
    const buf = this._makeNoiseBuffer(3.8, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(1400, now);
    lp.frequency.exponentialRampToValueAtTime(65, now + 3.4);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.95, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 3.7);
    src.connect(lp); lp.connect(ng); ng.connect(this.sfxBus);
    src.start(now); src.stop(now + 3.8);
  }

  playMolten() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(2.0, false);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass";
    bp.frequency.setValueAtTime(1050, now);
    bp.frequency.exponentialRampToValueAtTime(240, now + 1.9);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
    src.connect(bp); bp.connect(g); g.connect(this.sfxBus);
    src.start(now); src.stop(now + 2.05);
  }

  // Ground-cracking earthquake: sharp tectonic snaps + heavy low shake rumble!
  _playDeepCrunch(startTime, dur, peakGain = 0.72) {
    const ctx = this.ctx; if (!ctx) return;
    const nBuf = this._makeNoiseBuffer(dur, true);
    const nSrc = ctx.createBufferSource(); nSrc.buffer = nBuf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 320;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(peakGain, startTime);
    ng.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
    nSrc.connect(lp); lp.connect(ng); ng.connect(this.sfxBus);
    nSrc.start(startTime); nSrc.stop(startTime + dur + 0.02);

    const o = ctx.createOscillator(); const og = ctx.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(92 + Math.random() * 26, startTime);
    o.frequency.exponentialRampToValueAtTime(28, startTime + dur);
    og.gain.setValueAtTime(peakGain * 0.8, startTime);
    og.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
    o.connect(og); og.connect(this.sfxBus);
    o.start(startTime); o.stop(startTime + dur + 0.02);
  }

  playEarthquake() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const buf = this._makeNoiseBuffer(3.2, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 160;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.82, now + 0.2);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.2);
    src.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    src.start(now); src.stop(now + 3.25);

    // Same deep crunching cracks as Detonate build-up!
    for (let i = 0; i < 7; i++) {
      this._playDeepCrunch(now + i * 0.34 + Math.random() * 0.14, 0.22 + Math.random() * 0.10, 0.72);
    }
  }

  /* -----------------------------------------------------------------------
   * ALL SPACE DESTRUCTION SFX (Single AudioContext, Loud & Punchy!)
   * --------------------------------------------------------------------- */
  playDeathStarCharge(dur = 4.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(1480, now + dur);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2400;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.42, now + dur * 0.88);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.1);
    osc.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + dur + 0.15);
  }

  playDeathStarBeamAndMelt(dur = 10.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;

    // 1. Massive roaring beam hum
    const osc = ctx.createOscillator(); const og = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(98, now);
    osc.frequency.linearRampToValueAtTime(64, now + dur);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 420;
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.55, now + 0.18);
    og.gain.linearRampToValueAtTime(0.48, now + dur * 0.85);
    og.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(lp); lp.connect(og); og.connect(this.sfxBus);
    osc.start(now); osc.stop(now + dur + 0.1);

    // 2. Sizzling plasma + vaporizing rock melting hiss!
    const nBuf = this._makeNoiseBuffer(Math.min(dur, 10.5), false);
    const nSrc = ctx.createBufferSource(); nSrc.buffer = nBuf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass";
    bp.frequency.setValueAtTime(900, now);
    bp.frequency.linearRampToValueAtTime(2200, now + dur * 0.7);
    bp.Q.value = 0.7;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.58, now + 0.3);
    ng.gain.linearRampToValueAtTime(0.65, now + dur * 0.8);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    nSrc.connect(bp); bp.connect(ng); ng.connect(this.sfxBus);
    nSrc.start(now); nSrc.stop(now + dur + 0.1);
  }

  // Exact requested DETONATE build-up: cracks + accelerating tension -> vacuum SUCK silence!
  playCrackBuildUp(dur = 3.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const tensionEnd = Math.max(0.8, dur - 0.5); // EXACT 0.5s vacuum suck silence right before boom!

    const buf = this._makeNoiseBuffer(tensionEnd, true);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(85, now);
    lp.frequency.exponentialRampToValueAtTime(340, now + tensionEnd);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.04, now);
    g.gain.exponentialRampToValueAtTime(0.82, now + tensionEnd - 0.04);
    g.gain.linearRampToValueAtTime(0.001, now + tensionEnd); // crisp 0.5s silence cutoff!
    src.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    src.start(now); src.stop(now + tensionEnd + 0.02);

    const groan = ctx.createOscillator(); const gg = ctx.createGain();
    groan.type = "sawtooth";
    groan.frequency.setValueAtTime(38, now);
    groan.frequency.exponentialRampToValueAtTime(145, now + tensionEnd);
    const glp = ctx.createBiquadFilter(); glp.type = "lowpass"; glp.frequency.value = 280;
    gg.gain.setValueAtTime(0.02, now);
    gg.gain.exponentialRampToValueAtTime(0.46, now + tensionEnd - 0.03);
    gg.gain.linearRampToValueAtTime(0.001, now + tensionEnd);
    groan.connect(glp); glp.connect(gg); gg.connect(this.sfxBus);
    groan.start(now); groan.stop(now + tensionEnd + 0.02);

    // Accelerating DEEP rock crunching bursts!
    let t = 0.05;
    let gap = 0.44;
    while (t < tensionEnd - 0.14) {
      this._playDeepCrunch(now + t, 0.24, 0.78);
      t += gap;
      gap = Math.max(0.14, gap * 0.80);
    }
  }

  playMassiveDetonation(sizeMul = 1.0) {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    this.duck(5.5 * Math.min(1.5, sizeMul));

    // Shared warm air-clipping saturation bus so the explosion TEARS like a real shockwave!
    const sat = ctx.createWaveShaper();
    sat.curve = this._makeDistortionCurve(34);
    const satOut = ctx.createGain();
    satOut.gain.value = 0.92;
    sat.connect(satOut);
    satOut.connect(this.sfxBus);

    // 1. INSTANT EXPLOSIVE CONCUSSION CRACK (4ms snap -> 160ms punch! What makes it sound like a REAL explosion!)
    const snapBuf = this._makeNoiseBuffer(0.28, false);
    const snapSrc = ctx.createBufferSource(); snapSrc.buffer = snapBuf;
    const snapLp = ctx.createBiquadFilter(); snapLp.type = "lowpass";
    snapLp.frequency.setValueAtTime(1650, now);
    snapLp.frequency.exponentialRampToValueAtTime(190, now + 0.22);
    const snapG = ctx.createGain();
    snapG.gain.setValueAtTime(0.001, now);
    snapG.gain.linearRampToValueAtTime(1.0, now + 0.004);
    snapG.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    snapSrc.connect(snapLp); snapLp.connect(snapG); snapG.connect(sat);
    snapSrc.start(now); snapSrc.stop(now + 0.28);

    // 2. MASSIVE CHEST-PUNCH SUB-BASS DROP (64 -> 18 Hz)
    const sub = ctx.createOscillator(); const sg = ctx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(64, now);
    sub.frequency.exponentialRampToValueAtTime(18, now + 2.8);
    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(1.0, now + 0.012);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 3.8);
    sub.connect(sg); sg.connect(this.sfxBus);
    sub.start(now); sub.stop(now + 4.0);

    // 3. SATURATED TEARING SHOCKWAVE ROAR (white+brown noise swept 720 -> 58 Hz over 8.5s)
    const roarBuf = this._makeNoiseBuffer(9.0, false);
    const roarSrc = ctx.createBufferSource(); roarSrc.buffer = roarBuf;
    const roarLp = ctx.createBiquadFilter(); roarLp.type = "lowpass";
    roarLp.frequency.setValueAtTime(720, now);
    roarLp.frequency.exponentialRampToValueAtTime(220, now + 1.2);
    roarLp.frequency.exponentialRampToValueAtTime(58, now + 8.5);
    const roarG = ctx.createGain();
    roarG.gain.setValueAtTime(0.001, now);
    roarG.gain.linearRampToValueAtTime(0.95, now + 0.02);
    roarG.gain.exponentialRampToValueAtTime(0.32, now + 2.2);
    roarG.gain.exponentialRampToValueAtTime(0.001, now + 8.8);
    roarSrc.connect(roarLp); roarLp.connect(roarG); roarG.connect(sat);
    roarSrc.start(now); roarSrc.stop(now + 9.0);

    // 4. ROLLING DEEP AFTERSHOCK RUMBLE TAIL (10s)
    const tailBuf = this._makeNoiseBuffer(10.0, true);
    const tailSrc = ctx.createBufferSource(); tailSrc.buffer = tailBuf;
    const tailLp = ctx.createBiquadFilter(); tailLp.type = "lowpass"; tailLp.frequency.value = 115;
    const tailG = ctx.createGain();
    tailG.gain.setValueAtTime(0.001, now + 0.2);
    tailG.gain.linearRampToValueAtTime(0.75, now + 1.1);
    tailG.gain.exponentialRampToValueAtTime(0.001, now + 10.0);
    tailSrc.connect(tailLp); tailLp.connect(tailG); tailG.connect(this.sfxBus);
    tailSrc.start(now + 0.2); tailSrc.stop(now + 10.2);

    // 5. Distant crackling debris pops in the blast aftermath
    for (let i = 0; i < 6; i++) {
      const t0 = now + 0.55 + i * 0.42 + Math.random() * 0.35;
      const dB = this._makeNoiseBuffer(0.09, false);
      const dS = ctx.createBufferSource(); dS.buffer = dB;
      const dBp = ctx.createBiquadFilter(); dBp.type = "bandpass"; dBp.frequency.value = 520 + Math.random() * 480;
      const dG = ctx.createGain();
      dG.gain.setValueAtTime(0.28 - i * 0.03, t0);
      dG.gain.exponentialRampToValueAtTime(0.001, t0 + 0.085);
      dS.connect(dBp); dBp.connect(dG); dG.connect(this.sfxBus);
      dS.start(t0); dS.stop(t0 + 0.095);
    }
  }

  // Sharp, visceral, non-melodic RAZOR SLASH (fast whip air-cut + brief bright steel ring + cleave thud)
  playSwordSlash() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;

    // 1. Razor air-cut whip (tight high-Q bandpass shooting up & snapping down!)
    const buf = this._makeNoiseBuffer(0.38, false);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 2.8;
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(5200, now + 0.08);
    bp.frequency.exponentialRampToValueAtTime(650, now + 0.30);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.001, now);
    wg.gain.linearRampToValueAtTime(0.95, now + 0.06);
    wg.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    src.connect(bp); bp.connect(wg); wg.connect(this.sfxBus);
    src.start(now); src.stop(now + 0.36);

    // 2. Crisp short steel "SHING" noise burst
    const shBuf = this._makeNoiseBuffer(0.22, false);
    const shSrc = ctx.createBufferSource(); shSrc.buffer = shBuf;
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4400;
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, now + 0.05);
    sg.gain.linearRampToValueAtTime(0.45, now + 0.07);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    shSrc.connect(hp); hp.connect(sg); sg.connect(this.sfxBus);
    shSrc.start(now + 0.05); shSrc.stop(now + 0.26);

    // 3. Heavy physical cleave impact thud
    const th = ctx.createOscillator(); const tg = ctx.createGain();
    th.type = "sine";
    th.frequency.setValueAtTime(115, now + 0.12);
    th.frequency.exponentialRampToValueAtTime(32, now + 0.32);
    tg.gain.setValueAtTime(0.75, now + 0.12);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    th.connect(tg); tg.connect(this.sfxBus);
    th.start(now + 0.12); th.stop(now + 0.38);
  }

  playBlackHoleSwallow() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    // Deep warping gravitational vortex drone
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(62, now);
    osc.frequency.linearRampToValueAtTime(98, now + 3.2);
    osc.frequency.exponentialRampToValueAtTime(22, now + 6.4);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(180, now);
    lp.frequency.linearRampToValueAtTime(640, now + 4.4);
    lp.frequency.exponentialRampToValueAtTime(75, now + 6.5);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.62, now + 1.4);
    g.gain.linearRampToValueAtTime(0.72, now + 4.8);
    g.gain.exponentialRampToValueAtTime(0.001, now + 6.6);
    osc.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 6.7);

    // Swirling suction wind
    const wBuf = this._makeNoiseBuffer(6.0, false);
    const wSrc = ctx.createBufferSource(); wSrc.buffer = wBuf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass";
    bp.frequency.setValueAtTime(220, now);
    bp.frequency.exponentialRampToValueAtTime(1800, now + 5.2);
    bp.Q.value = 1.4;
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.001, now);
    wg.gain.linearRampToValueAtTime(0.45, now + 2.5);
    wg.gain.exponentialRampToValueAtTime(0.001, now + 6.0);
    wSrc.connect(bp); bp.connect(wg); wg.connect(this.sfxBus);
    wSrc.start(now); wSrc.stop(now + 6.1);
  }

  playWormEat() {
    const ctx = this.ensure(); if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    // Colossal leviathan growl
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(56, now);
    osc.frequency.linearRampToValueAtTime(34, now + 2.4);
    osc.frequency.exponentialRampToValueAtTime(18, now + 5.2);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass";
    lp.frequency.setValueAtTime(150, now);
    lp.frequency.linearRampToValueAtTime(420, now + 2.3);
    lp.frequency.exponentialRampToValueAtTime(75, now + 5.0);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.65, now + 1.8);
    g.gain.exponentialRampToValueAtTime(0.001, now + 5.2);
    osc.connect(lp); lp.connect(g); g.connect(this.sfxBus);
    osc.start(now); osc.stop(now + 5.3);

    // Massive jaw CHOMP + wet resonant GOBBLE / GULP swallow!
    const chomp = ctx.createOscillator(); const cg = ctx.createGain();
    chomp.type = "sine";
    chomp.frequency.setValueAtTime(160, now + 2.30);
    chomp.frequency.exponentialRampToValueAtTime(26, now + 2.75);
    cg.gain.setValueAtTime(0.001, now);
    cg.gain.setValueAtTime(0.95, now + 2.30);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 2.82);
    chomp.connect(cg); cg.connect(this.sfxBus);
    chomp.start(now + 2.30); chomp.stop(now + 2.85);

    // Loud deep resonant GOBBLE / GULP noise + throat drops!
    for (const [offset, fStart, fEnd] of [[2.35, 320, 72], [2.72, 260, 56], [3.10, 200, 44]]) {
      const gl = ctx.createOscillator(); const gg = ctx.createGain();
      gl.type = "sawtooth";
      gl.frequency.setValueAtTime(fStart, now + offset);
      gl.frequency.exponentialRampToValueAtTime(fEnd, now + offset + 0.28);
      const glp = ctx.createBiquadFilter(); glp.type = "lowpass"; glp.frequency.value = 520;
      gg.gain.setValueAtTime(0.001, now);
      gg.gain.linearRampToValueAtTime(0.95, now + offset + 0.04);
      gg.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.34);
      gl.connect(glp); glp.connect(gg); gg.connect(this.sfxBus);
      gl.start(now + offset); gl.stop(now + offset + 0.36);

      const nB = this._makeNoiseBuffer(0.28, true);
      const nS = ctx.createBufferSource(); nS.buffer = nB;
      const nBp = ctx.createBiquadFilter(); nBp.type = "bandpass";
      nBp.frequency.setValueAtTime(620, now + offset);
      nBp.frequency.exponentialRampToValueAtTime(160, now + offset + 0.26);
      const nG = ctx.createGain();
      nG.gain.setValueAtTime(0.85, now + offset);
      nG.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.28);
      nS.connect(nBp); nBp.connect(nG); nG.connect(this.sfxBus);
      nS.start(now + offset); nS.stop(now + offset + 0.30);
    }
  }
}
