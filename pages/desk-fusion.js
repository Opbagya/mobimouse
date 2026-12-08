// Tilt-Invariant 60Hz Table-Mouse Sensor Fusion with Auto-Calibration
// 1. Automatic idle calibration on startup and after any lift-off or palm touch
// 2. Sliding-window acceleration spread ZUPT (immune to steady camera-bump tilt)
// 3. Pitch/roll gyro guard (rotX/rotY) rejecting camera-bump rocking
// 4. Radial deadzone, coherent coasting bridge, and symmetric vector anti-rebound

class Trapezoid2 {
  constructor() {
    this.last = { x: 0, y: 0 };
  }
  step(dt, v) {
    const out = {
      x: 0.5 * (this.last.x + v.x) * dt,
      y: 0.5 * (this.last.y + v.y) * dt,
    };
    this.last = { x: v.x, y: v.y };
    return out;
  }
  reset() {
    this.last = { x: 0, y: 0 };
  }
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 12500;
    this.accThreshold = opts.accThreshold ?? 0.16;
    this.rotThreshold = opts.rotThreshold ?? 0.08;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    this.gravityCurrent = null;
    this.gyroBias = { x: 0, y: 0, z: 0 };

    this.winSize = 6;
    this.winAx = [];
    this.winAy = [];
    this.winAz = [];

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;

    this.active = false;
    this.quietFrames = 0;
    this.quietStopFrames = 6;
    this.justBrakedFrames = 0;
    this.revHold = 0;
    this.tiltLockFrames = 0;
    this.liftCalmFrames = 0;
    this.suppressUntilTs = 0;

    // Silent background auto-calibration buffer (runs on startup + after lift/palm recovery)
    this.needsAutoCalib = true;
    this.hasAutoCalibratedOnce = false;
    this.autoCalibGrav = [];
    this.autoCalibRot = [];

    this.calibrating = false;
    this.calibStartTs = 0;
    this.calibGravSamples = [];
    this.calibRotSamples = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.onAutoCalibrated !== undefined) this.onAutoCalibrated = opts.onAutoCalibrated;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.12), 0.45);
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.05), 0.25);
    }
  }

  suppressMotion(durationMs = 80, reanchor = false) {
    this.suppressUntilTs = Math.max(this.suppressUntilTs, performance.now() + durationMs);
    this.resetMotion();
    if (reanchor) {
      this.needsAutoCalib = true;
      this.autoCalibGrav.length = 0;
      this.autoCalibRot.length = 0;
    }
  }

  _applySampleBatch(gravSamples, rotSamples, tuneThresholds = true) {
    const n = gravSamples.length;
    if (n < 6) return;
    let sx = 0, sy = 0, sz = 0, rx = 0, ry = 0, rz = 0;
    for (const g of gravSamples) {
      sx += g.x;
      sy += g.y;
      sz += g.z;
    }
    for (const r of rotSamples) {
      rx += r.x;
      ry += r.y;
      rz += r.z;
    }
    const meanG = { x: sx / n, y: sy / n, z: sz / n };
    const rn = rotSamples.length || 1;
    this.gravityCurrent = meanG;
    this.gyroBias = { x: rx / rn, y: ry / rn, z: rz / rn };

    if (tuneThresholds) {
      const accNoise = gravSamples.map((g) => Math.hypot(g.x - meanG.x, g.y - meanG.y));
      const rotNoise = rotSamples.map((r) => Math.abs(r.z - this.gyroBias.z));
      accNoise.sort((a, b) => a - b);
      rotNoise.sort((a, b) => a - b);
      const idx = Math.min(accNoise.length - 1, Math.floor(accNoise.length * 0.94));
      this.accThreshold = Math.max(0.14, Math.min(0.42, accNoise[idx] * 1.7 + 0.04));
      this.rotThreshold = Math.max(0.06, Math.min(0.24, rotNoise[idx] * 1.7 + 0.02));
    }
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibStartTs = performance.now();
    this.calibGravSamples = [];
    this.calibRotSamples = [];
    this.gravityCurrent = null;
    this.gyroBias = { x: 0, y: 0, z: 0 };
    this.needsAutoCalib = false;
    this.autoCalibGrav.length = 0;
    this.autoCalibRot.length = 0;
    this.winAx.length = 0;
    this.winAy.length = 0;
    this.winAz.length = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        this._applySampleBatch(this.calibGravSamples, this.calibRotSamples, true);
        this.hasAutoCalibratedOnce = true;
        resolve({ accThreshold: this.accThreshold, rotThreshold: this.rotThreshold });
      }, durationMs);
    });
  }

  resetMotion() {
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;
    this.velTrap.reset();
    this.distTrap.reset();
    this.active = false;
    this.quietFrames = 0;
    this.justBrakedFrames = 0;
    this.revHold = 0;
  }

  _pushWindow(ax, ay, az) {
    this.winAx.push(ax);
    this.winAy.push(ay);
    this.winAz.push(az);
    if (this.winAx.length > this.winSize) this.winAx.shift();
    if (this.winAy.length > this.winSize) this.winAy.shift();
    if (this.winAz.length > this.winSize) this.winAz.shift();

    let minX = Infinity, maxX = -Infinity, sumX = 0;
    let minY = Infinity, maxY = -Infinity, sumY = 0;
    let minZ = Infinity, maxZ = -Infinity, sumZ = 0;
    const len = this.winAx.length;
    for (let i = 0; i < len; i++) {
      const x = this.winAx[i], y = this.winAy[i], z = this.winAz[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      sumX += x;
      sumY += y;
      sumZ += z;
    }
    return {
      len,
      spreadXY: Math.hypot(maxX - minX, maxY - minY),
      spreadZ: maxZ - minZ,
      meanX: sumX / len,
      meanY: sumY / len,
      meanZ: sumZ / len,
    };
  }

  process(dt, accWithGravity, rotInput, linearAcc = null) {
    if (dt <= 0 || dt > 0.08) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const rotObj = typeof rotInput === 'number'
      ? { x: 0, y: 0, z: rotInput }
      : { x: rotInput?.x || 0, y: rotInput?.y || 0, z: rotInput?.z || 0 };

    const useRawGrav = accWithGravity && accWithGravity.z != null;
    const rawZ = useRawGrav ? accWithGravity.z : 9.81;
    const iosSign = rawZ < -4.0 ? -1 : 1;
    const axG = (useRawGrav ? accWithGravity.x : (linearAcc?.x || 0)) * iosSign;
    const ayG = (useRawGrav ? accWithGravity.y : (linearAcc?.y || 0)) * iosSign;
    const azG = rawZ * iosSign;

    if (this.calibrating) {
      if (performance.now() - this.calibStartTs > 350) {
        this.calibGravSamples.push({ x: axG, y: ayG, z: azG });
        this.calibRotSamples.push(rotObj);
      }
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const win = this._pushWindow(axG, ayG, azG);

    if (!this.gravityCurrent) {
      this.gravityCurrent = { x: axG, y: ayG, z: azG };
      this.gyroBias = { ...rotObj };
      this.needsAutoCalib = true;
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    if (performance.now() < this.suppressUntilTs) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Lift-off guard: self-heals cleanly if phone starts tilted or moves to a new flat height
    if (Math.abs(azG - this.gravityCurrent.z) > 1.35 || win.spreadZ > 1.6) {
      const cleanRotX = rotObj.x - this.gyroBias.x;
      const cleanRotY = rotObj.y - this.gyroBias.y;
      if (
        win.len >= 5 &&
        win.spreadZ < 0.25 &&
        win.spreadXY < 0.14 &&
        Math.hypot(cleanRotX, cleanRotY) < 0.16
      ) {
        this.liftCalmFrames++;
        if (this.liftCalmFrames >= 8) {
          this.gravityCurrent = { x: win.meanX, y: win.meanY, z: win.meanZ };
          this.liftCalmFrames = 0;
          this.tiltLockFrames = 0;
          this.needsAutoCalib = true;
          this.autoCalibGrav.length = 0;
          this.autoCalibRot.length = 0;
        }
      } else {
        this.liftCalmFrames = 0;
      }
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }
    this.liftCalmFrames = 0;

    const cleanRotX = rotObj.x - this.gyroBias.x;
    const cleanRotY = rotObj.y - this.gyroBias.y;
    const cleanRotZ = rotObj.z - this.gyroBias.z;
    const absRotXY = Math.hypot(cleanRotX, cleanRotY);
    const absRotZ = Math.abs(cleanRotZ);

    // Camera-bump rocking guard
    if (absRotXY > 0.22) {
      this.resetMotion();
      this.tiltLockFrames = 5;
      this.needsAutoCalib = true;
      this.autoCalibGrav.length = 0;
      this.autoCalibRot.length = 0;
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }
    if (this.tiltLockFrames > 0) {
      this.tiltLockFrames--;
      if (win.len >= 4 && win.spreadXY < Math.max(0.22, this.accThreshold * 1.4)) {
        this.gravityCurrent.x = win.meanX;
        this.gravityCurrent.y = win.meanY;
        this.gravityCurrent.z = win.meanZ;
      }
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const linearX = axG - this.gravityCurrent.x;
    const linearY = ayG - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);

    const spreadQuietFloor = Math.max(0.11, this.accThreshold * 0.72);
    const hasChangingSignal = win.len < 4 || dynamicAcc > 1.2 || win.spreadXY > spreadQuietFloor;

    const movedNow =
      hasChangingSignal &&
      (dynamicAcc > this.accThreshold || (absRotZ > this.rotThreshold && dynamicAcc > this.accThreshold * 0.45));

    if (movedNow) {
      this.active = true;
      this.quietFrames = 0;
    } else if (this.active) {
      this.quietFrames++;
      const velMag = Math.hypot(this.velocity.x, this.velocity.y);
      const flatTooLong = !hasChangingSignal && this.quietFrames >= 2;
      if (flatTooLong || this.quietFrames >= this.quietStopFrames || (this.quietFrames >= 3 && velMag < 0.025)) {
        this.resetMotion();
      }
    }

    if (!this.active) {
      const calm = win.len >= 5 && win.spreadXY < Math.min(0.085, spreadQuietFloor) && absRotXY < 0.14 && absRotZ < this.rotThreshold * 0.9;
      if (calm) {
        if (this.needsAutoCalib) {
          this.autoCalibGrav.push({ x: axG, y: ayG, z: azG });
          this.autoCalibRot.push(rotObj);
          if (this.autoCalibGrav.length >= 18) {
            this._applySampleBatch(this.autoCalibGrav, this.autoCalibRot, !this.hasAutoCalibratedOnce);
            this.hasAutoCalibratedOnce = true;
            this.needsAutoCalib = false;
            this.autoCalibGrav.length = 0;
            this.autoCalibRot.length = 0;
            if (this.onAutoCalibrated) {
              this.onAutoCalibrated({ accThreshold: this.accThreshold, rotThreshold: this.rotThreshold });
            }
          }
        } else {
          const gRate = dynamicAcc > this.accThreshold * 0.9 ? 0.35 : 0.14;
          this.gravityCurrent.x += (win.meanX - this.gravityCurrent.x) * gRate;
          this.gravityCurrent.y += (win.meanY - this.gravityCurrent.y) * gRate;
          this.gravityCurrent.z += (win.meanZ - this.gravityCurrent.z) * gRate;
          this.gyroBias.x += (rotObj.x - this.gyroBias.x) * 0.06;
          this.gyroBias.y += (rotObj.y - this.gyroBias.y) * 0.06;
          this.gyroBias.z += (rotObj.z - this.gyroBias.z) * 0.08;
        }
      }
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc, spread: win.spreadXY };
    }

    const floor = this.accThreshold * 0.35;
    let effX = 0;
    let effY = 0;
    if (dynamicAcc > floor && dynamicAcc > 0) {
      const radialScale = (dynamicAcc - floor) / dynamicAcc;
      effX = linearX * radialScale;
      effY = linearY * radialScale;
    }

    const angle = -cleanRotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    const dv = this.velTrap.step(dt, { x: effX, y: effY });

    const vOldMag = Math.hypot(rotVx, rotVy);
    const isBraking = vOldMag > 0.015 && effX * rotVx + effY * rotVy < 0;
    const damp = !movedNow ? 0.85 : isBraking ? 0.92 : 0.97;

    const dampedVx = rotVx * damp;
    const dampedVy = rotVy * damp;
    let nextVx = dampedVx + dv.x;
    let nextVy = dampedVy + dv.y;

    if (vOldMag > 0.015 && dampedVx * nextVx + dampedVy * nextVy < 0) {
      nextVx = 0;
      nextVy = 0;
      this.velTrap.reset();
      this.justBrakedFrames = 6;
      this.revHold = 0;
    } else if (this.justBrakedFrames > 0) {
      this.justBrakedFrames--;
      const effMag = Math.hypot(effX, effY);
      if (effMag > 2.25) this.revHold++;
      else this.revHold = 0;
      if (this.revHold < 2) {
        nextVx = 0;
        nextVy = 0;
        this.velTrap.reset();
      } else {
        this.justBrakedFrames = 0;
      }
    }

    this.velocity.x = Math.max(-2.5, Math.min(2.5, nextVx));
    this.velocity.y = Math.max(-2.5, Math.min(2.5, nextVy));

    const dist = this.distTrap.step(dt, this.velocity);
    const rawDx = dist.x * this.sensitivity * (this.invertX ? -1 : 1);
    const rawDy = -dist.y * this.sensitivity * (this.invertY ? -1 : 1);

    const alpha = 0.58;
    this.smoothDx = Math.max(-65, Math.min(65, alpha * rawDx + (1 - alpha) * this.smoothDx));
    this.smoothDy = Math.max(-65, Math.min(65, alpha * rawDy + (1 - alpha) * this.smoothDy));
    if (this.velocity.x === 0 && Math.abs(this.smoothDx) < 0.35) this.smoothDx = 0;
    if (this.velocity.y === 0 && Math.abs(this.smoothDy) < 0.35) this.smoothDy = 0;

    return { dx: this.smoothDx, dy: this.smoothDy, active: true, dyn: dynamicAcc, spread: win.spreadXY };
  }
}
