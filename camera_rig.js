/**
 * camera_rig.js — 1-to-1 ES6 port of camera_rig.py
 *
 * 6-DOF camera rig with an exponential speed slider and floating origin.
 */

import * as THREE from "three";
import * as gen from "./generator.js";

// Speed slider: 1 m/s (10^-3 km/s) up to 100,000 ly/s for cosmic scales.
export const LOG_SPEED_MIN = -3.0;
export const LOG_SPEED_MAX = Math.log10(100_000.0 * gen.KM_PER_LY);
export const DEFAULT_LOG_SPEED = 4.1;

export const SHIFT_THRESHOLD_KM = 5_000.0;
export const LOOK_DEG_PER_UNIT = 125.0;
export const SENSITIVITY_MIN = 0.10;
export const SENSITIVITY_MAX = 2.50;
export const DEFAULT_SENSITIVITY = 0.65;
export const ROLL_DEG_PER_SECOND = 72.0;
export const VELOCITY_SMOOTHING = 6.5;
export const CANCEL_KEYS = ["w", "a", "s", "d", " ", "shift", "c", "q", "e", "control"];

const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;

export function quatSlerp(q1, q2, t) {
  const a = [q1.w, q1.x, q1.y, q1.z];
  let b = [q2.w, q2.x, q2.y, q2.z];
  const na = Math.max(1e-12, Math.hypot(a[0], a[1], a[2], a[3]));
  const nb = Math.max(1e-12, Math.hypot(b[0], b[1], b[2], b[3]));
  for (let i = 0; i < 4; i++) { a[i] /= na; b[i] /= nb; }
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (dot < 0.0) {
    b = b.map((v) => -v);
    dot = -dot;
  }
  dot = Math.min(1.0, Math.max(-1.0, dot));
  let out;
  if (dot > 0.9995) {
    out = a.map((v, i) => v + (b[i] - v) * t);
  } else {
    const theta = Math.acos(dot);
    const sinTheta = Math.sin(theta);
    const w1 = Math.sin((1.0 - t) * theta) / sinTheta;
    const w2 = Math.sin(t * theta) / sinTheta;
    out = a.map((v, i) => w1 * v + w2 * b[i]);
  }
  const no = Math.max(1e-12, Math.hypot(out[0], out[1], out[2], out[3]));
  return new THREE.Quaternion(out[1] / no, out[2] / no, out[3] / no, out[0] / no);
}

export function smootherstep(t) {
  t = Math.min(1.0, Math.max(0.0, t));
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

export function easeOut(t) {
  t = Math.min(1.0, Math.max(0.0, t));
  return 1.0 - (1.0 - t) ** 3;
}

export function formatSpeed(kmPerSecond) {
  const value = Math.max(0.0, Number(kmPerSecond) || 0.0);
  const c = 299_792.458;
  if (value < 1.0) {
    const ms = value * 1000.0;
    if (ms < 10.0) return `${ms.toFixed(2)} m/s`;
    if (ms < 100.0) return `${ms.toFixed(1)} m/s`;
    return `${Math.round(ms).toLocaleString()} m/s`;
  }
  if (value < 0.01 * c) {
    if (value < 100.0) return `${value.toFixed(2)} km/s`;
    return `${value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km/s`;
  }
  if (value < 0.02 * gen.KM_PER_LY) {
    return `${(value / c).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} c`;
  }
  if (value < gen.KM_PER_LY) {
    return `${(value / gen.KM_PER_LY).toFixed(3)} ly/s`;
  }
  if (value < 1000.0 * gen.KM_PER_LY) {
    return `${(value / gen.KM_PER_LY).toFixed(2)} ly/s`;
  }
  return `${(value / gen.KM_PER_LY / 1000.0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kly/s`;
}

export function formatDistance(km) {
  const d = Math.abs(Number(km) || 0.0);
  const ly = gen.KM_PER_LY;
  const au = gen.KM_PER_AU;
  if (d < 1.0e6) return `${Math.round(d).toLocaleString()} km`;
  if (d < 0.01 * au) return `${(d / 1e6).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} million km`;
  if (d < 0.08 * ly) return `${(d / au).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} AU`;
  if (d < 0.5 * ly) return `${(d / ly).toFixed(4)} ly`;
  if (d < 1000.0 * ly) return `${(d / ly).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ly`;
  return `${(d / ly / 1000.0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kly`;
}

function vNorm(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

function vAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vScale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export class CameraRig {
  constructor(camera, { onOriginShift = null, onArrive = null, heldKeys = {}, mouse = null, domElement = null } = {}) {
    this.camera = camera;
    this.camera.rotation.order = "YXZ";
    this.heldKeys = heldKeys;
    this.mouse = mouse || { vx: 0, vy: 0, right: false, locked: false };
    this.domElement = domElement;

    this.origin = [0.0, 0.0, 0.0];
    this.logSpeed = DEFAULT_LOG_SPEED;
    this.controlsEnabled = true;
    this.lookEnabled = true;
    this.cursorLocked = true;
    this.lookSensitivity = DEFAULT_SENSITIVITY;
    this.dynamicSpeedEnabled = true;
    this.dynamicSpeedCapKmS = null;
    this.dynamicSpeedActive = false;
    this.onOriginShift = onOriginShift;
    this.onArrive = onArrive;
    this.originShifts = 0;
    this.lastShiftKm = [0.0, 0.0, 0.0];
    this.travel = null;
    this._velocity = [0.0, 0.0, 0.0];
    this._lookSkip = 0;
    this._pitch = 0.0;
    this._yaw = 0.0;
    this._roll = 0.0;
    this.setClipPlanes(2.0, 2.0e12);
  }

  get speedKmS() {
    return 10.0 ** this.logSpeed;
  }

  get speedFraction() {
    return (this.logSpeed - LOG_SPEED_MIN) / (LOG_SPEED_MAX - LOG_SPEED_MIN);
  }

  get speedLabel() {
    return formatSpeed(this.speedKmS);
  }

  setLogSpeed(logSpeed) {
    this.logSpeed = Math.min(LOG_SPEED_MAX, Math.max(LOG_SPEED_MIN, Number(logSpeed)));
  }

  setSpeedFraction(fraction) {
    const f = Math.min(1.0, Math.max(0.0, Number(fraction)));
    this.logSpeed = LOG_SPEED_MIN + f * (LOG_SPEED_MAX - LOG_SPEED_MIN);
  }

  nudgeSpeed(steps, stepSize = 0.28) {
    this.setLogSpeed(this.logSpeed + steps * stepSize);
  }

  get sensitivityFraction() {
    return (this.lookSensitivity - SENSITIVITY_MIN) / (SENSITIVITY_MAX - SENSITIVITY_MIN);
  }

  setLookSensitivity(value) {
    this.lookSensitivity = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, Number(value)));
  }

  setSensitivityFraction(fraction) {
    const f = Math.min(1.0, Math.max(0.0, Number(fraction)));
    this.lookSensitivity = SENSITIVITY_MIN + f * (SENSITIVITY_MAX - SENSITIVITY_MIN);
  }

  get effectiveSpeedKmS() {
    const desired = this.speedKmS;
    if (this.dynamicSpeedEnabled && this.dynamicSpeedCapKmS !== null) {
      return Math.min(desired, this.dynamicSpeedCapKmS);
    }
    return desired;
  }

  get effectiveSpeedLabel() {
    return formatSpeed(this.effectiveSpeedKmS);
  }

  get positionLocal() {
    const p = this.camera.position;
    return [p.x, p.y, p.z];
  }

  get positionAbs() {
    const p = this.camera.position;
    return [this.origin[0] + p.x, this.origin[1] + p.y, this.origin[2] + p.z];
  }

  get forward() {
    const v = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return [v.x, v.y, v.z];
  }

  get right() {
    const v = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    return [v.x, v.y, v.z];
  }

  get up() {
    const v = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    return [v.x, v.y, v.z];
  }

  get isTravelling() {
    return this.travel !== null;
  }

  get travelProgress() {
    if (!this.travel || this.travel.duration <= 0.0) return 0.0;
    return Math.min(1.0, this.travel.elapsed / this.travel.duration);
  }

  get travelLabel() {
    return this.travel ? this.travel.label : "";
  }

  _setCameraLocal(local) {
    this.camera.position.set(local[0], local[1], local[2]);
  }

  _syncEulerFromCamera() {
    const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, "YXZ");
    this._pitch = e.x * RAD2DEG;
    this._yaw = e.y * RAD2DEG;
    this._roll = e.z * RAD2DEG;
  }

  _applyEulerToCamera() {
    this.camera.rotation.order = "YXZ";
    this.camera.rotation.set(this._pitch * DEG2RAD, this._yaw * DEG2RAD, this._roll * DEG2RAD);
  }

  static eulerForDirection(direction) {
    const len = vNorm(direction);
    if (len <= 1e-12) return [0.0, 0.0, 0.0];
    const d = [direction[0] / len, direction[1] / len, direction[2] / len];
    // Three.js camera looks along -Z in local space
    const yaw = Math.atan2(-d[0], -d[2]) * RAD2DEG;
    const pitch = Math.asin(Math.max(-1.0, Math.min(1.0, d[1]))) * RAD2DEG;
    return [pitch, yaw, 0.0];
  }

  _lookAtAbs(lookAtAbs) {
    const dir = vSub(lookAtAbs, this.positionAbs);
    if (vNorm(dir) <= 1e-9) return;
    [this._pitch, this._yaw, this._roll] = CameraRig.eulerForDirection(dir);
    this._applyEulerToCamera();
  }

  teleportImmediate(positionAbs, lookAtAbs = null) {
    this.travel = null;
    this._velocity = [0.0, 0.0, 0.0];
    this.origin = [...positionAbs];
    this._setCameraLocal([0.0, 0.0, 0.0]);
    if (lookAtAbs !== null) this._lookAtAbs(lookAtAbs);
  }

  translateAbs(delta) {
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;
    if (this.travel !== null) {
      this.travel.startAbs = vAdd(this.travel.startAbs, delta);
      this.travel.endAbs = vAdd(this.travel.endAbs, delta);
      if (this.travel.targetAbs) this.travel.targetAbs = vAdd(this.travel.targetAbs, delta);
    }
    this._moveAbsolute(vAdd(this.positionAbs, delta));
  }

  _moveAbsolute(newAbs) {
    let local = vSub(newAbs, this.origin);
    if (vNorm(local) > SHIFT_THRESHOLD_KM) {
      const shift = [...local];
      this.origin = vAdd(this.origin, shift);
      this.originShifts++;
      this.lastShiftKm = shift;
      local = [0.0, 0.0, 0.0];
      if (this.onOriginShift) this.onOriginShift(shift);
    }
    this._setCameraLocal(local);
  }

  setClipPlanes(nearKm, farKm) {
    const n = Math.min(1.0e9, Math.max(0.01, Number(nearKm)));
    const f = Math.max(Number(farKm), n * 100.0);
    this.camera.near = n;
    this.camera.far = f;
    this.camera.updateProjectionMatrix();
  }

  flyTo(endAbs, lookAtAbs, duration = null, label = "") {
    const startAbs = this.positionAbs;
    const end = [...endAbs];
    const look = [...lookAtAbs];
    const distance = vNorm(vSub(end, startAbs));
    if (duration === null) {
      duration = Math.min(5.0, Math.max(1.5, 1.3 + 0.33 * Math.log10(distance / 1000.0 + 1.0)));
    }
    duration = Math.max(0.35, Number(duration));

    const startQuat = this.camera.quaternion.clone();
    const [endPitch, endYaw, endRoll] = CameraRig.eulerForDirection(vSub(look, end));
    const endEuler = new THREE.Euler(endPitch * DEG2RAD, endYaw * DEG2RAD, endRoll * DEG2RAD, "YXZ");
    const endQuat = new THREE.Quaternion().setFromEuler(endEuler);

    this.travel = {
      startAbs,
      endAbs: end,
      startQuat,
      endQuat,
      duration,
      elapsed: 0.0,
      label,
      targetAbs: look,
    };
    this._velocity = [0.0, 0.0, 0.0];
  }

  cancelTravel() {
    if (this.travel !== null) {
      this.travel = null;
      this._velocity = [0.0, 0.0, 0.0];
      this._syncEulerFromCamera();
    }
  }

  _updateTravel(dt) {
    const travel = this.travel;
    if (!travel) return;
    travel.elapsed += dt;
    const t = Math.min(1.0, travel.elapsed / travel.duration);
    const eased = smootherstep(t);
    const pos = vAdd(travel.startAbs, vScale(vSub(travel.endAbs, travel.startAbs), eased));
    this._moveAbsolute(pos);
    const lookT = easeOut(Math.min(1.0, t * 1.25));
    this.camera.quaternion.copy(quatSlerp(travel.startQuat, travel.endQuat, lookT));
    if (t >= 1.0) {
      if (this.origin[0] !== travel.endAbs[0] || this.origin[1] !== travel.endAbs[1] || this.origin[2] !== travel.endAbs[2]) {
        this.originShifts++;
      }
      this.origin = [...travel.endAbs];
      this._setCameraLocal([0.0, 0.0, 0.0]);
      this.camera.quaternion.copy(travel.endQuat);
      this._syncEulerFromCamera();
      const label = travel.label;
      this.travel = null;
      if (this.onArrive) this.onArrive(label);
    }
  }

  _applyRotation(yawDeg = 0.0, pitchDeg = 0.0, rollDeg = 0.0) {
    this._yaw = (((this._yaw + yawDeg + 180.0) % 360.0) + 360.0) % 360.0 - 180.0;
    this._pitch = Math.min(89.0, Math.max(-89.0, this._pitch + pitchDeg));
    this._roll = (((this._roll + rollDeg + 180.0) % 360.0) + 360.0) % 360.0 - 180.0;
    this._applyEulerToCamera();
  }

  _setCursorLock(locked) {
    if (locked) {
      if (this.domElement && document.pointerLockElement !== this.domElement) {
        this.domElement.requestPointerLock?.();
      }
      this._lookSkip = 2;
    } else {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
      this._lookSkip = 0;
      this._syncEulerFromCamera();
    }
  }

  _applyMouseLook() {
    const vx = this.mouse.vx;
    const vy = this.mouse.vy;
    this.mouse.vx = 0;
    this.mouse.vy = 0;
    const maxStep = 12.0;
    const scale = LOOK_DEG_PER_UNIT * this.lookSensitivity;
    const yawDeg = Math.max(-maxStep, Math.min(maxStep, -vx * scale));
    const pitchDeg = Math.max(-maxStep, Math.min(maxStep, -vy * scale));
    if (yawDeg || pitchDeg) this._applyRotation(yawDeg, pitchDeg, 0.0);
  }

  _updateLookInput() {
    const canControl = this.lookEnabled && this.controlsEnabled;
    if (canControl && this.cursorLocked) {
      if (!this.mouse.locked) this._lookSkip = 2;
      if (this._lookSkip > 0) {
        this._lookSkip--;
        this.mouse.vx = 0;
        this.mouse.vy = 0;
      } else if (this.travel === null) {
        this._applyMouseLook();
      }
      return;
    }
    if (canControl && this.travel === null && (this.mouse.right || this.mouse.touchLook)) {
      this._applyMouseLook();
    } else {
      this.mouse.vx = 0;
      this.mouse.vy = 0;
    }
  }

  _updateThrust(dt) {
    let target = [0.0, 0.0, 0.0];
    if (!this.controlsEnabled) {
      this.dynamicSpeedActive = false;
    } else {
      const k = this.heldKeys;
      const tm = this.touchMove || { fwd: 0, strafe: 0, lift: 0 };
      const fwdIn = (k["w"] ? 1 : 0) - (k["s"] ? 1 : 0) + (tm.fwd || 0);
      const strIn = (k["d"] ? 1 : 0) - (k["a"] ? 1 : 0) + (tm.strafe || 0);
      const lftIn = (k[" "] ? 1 : 0) - (k["shift"] ? 1 : 0) - (k["c"] ? 1 : 0) + (tm.lift || 0);
      const fwd = this.forward, right = this.right, up = this.up;
      let dir = [
        fwd[0] * fwdIn + right[0] * strIn + up[0] * lftIn,
        fwd[1] * fwdIn + right[1] * strIn + up[1] * lftIn,
        fwd[2] * fwdIn + right[2] * strIn + up[2] * lftIn,
      ];
      const length = vNorm(dir);
      if (length > 1e-9) dir = vScale(dir, 1.0 / length);
      let mult = 1.0;
      if (k["control"]) mult = 4.0;
      else if (k["alt"]) mult = 0.12;
      const desired = this.speedKmS * mult;
      if (this.dynamicSpeedEnabled && this.dynamicSpeedCapKmS !== null && length > 1e-9) {
        const capped = Math.min(desired, this.dynamicSpeedCapKmS);
        this.dynamicSpeedActive = capped < desired * 0.98;
        target = vScale(dir, capped);
      } else {
        this.dynamicSpeedActive = false;
        target = vScale(dir, desired);
      }
      let rollDeg = 0.0;
      if (k["q"]) rollDeg += ROLL_DEG_PER_SECOND * dt;
      if (k["e"]) rollDeg -= ROLL_DEG_PER_SECOND * dt;
      if (rollDeg) this._applyRotation(0.0, 0.0, rollDeg);
    }

    const blend = 1.0 - Math.exp(-VELOCITY_SMOOTHING * dt);
    this._velocity[0] += (target[0] - this._velocity[0]) * blend;
    this._velocity[1] += (target[1] - this._velocity[1]) * blend;
    this._velocity[2] += (target[2] - this._velocity[2]) * blend;

    if (vNorm(target) === 0.0 && (this._velocity[0] ** 2 + this._velocity[1] ** 2 + this._velocity[2] ** 2) < 1e-6) {
      this._velocity = [0.0, 0.0, 0.0];
      return;
    }
    if (vNorm(this._velocity) < 1e-12) return;
    this._moveAbsolute(vAdd(this.positionAbs, vScale(this._velocity, dt)));
  }

  manualInputDown() {
    const tm = this.touchMove;
    const touchActive = tm && (Math.abs(tm.fwd) > 0.05 || Math.abs(tm.strafe) > 0.05 || Math.abs(tm.lift) > 0.05);
    return touchActive || CANCEL_KEYS.some((key) => Boolean(this.heldKeys[key]));
  }

  update(dt) {
    dt = Math.min(Math.max(dt, 0.0), 0.1);
    this._updateLookInput(dt);
    if (this.travel !== null) {
      if (this.manualInputDown()) {
        this.cancelTravel();
      } else {
        this._updateTravel(dt);
        return;
      }
    }
    this._updateThrust(dt);
  }
}
