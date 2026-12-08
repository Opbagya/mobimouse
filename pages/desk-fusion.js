// Desk-mouse sensor fusion: turns flat table slides into smooth, zero-drift cursor motion.
//
// Design grounded in inertial pointing research & browser sensor specs:
//  1. Primary signal: OS 6-axis hardware-fused linear acceleration (`e.acceleration`,
//     i.e. Apple CoreMotion userAcceleration / Android TYPE_LINEAR_ACCELERATION),
//     which already subtracts 3D gravity at 100-200 Hz via the gyroscope so camera-bump
//     tilts and picking up the phone cannot leak gravity into cursor motion.
//     Automatic fallback to `accelerationIncludingGravity - gravityEst` if `e.acceleration`
//     is absent on a device.
//  2. Platform coordinate alignment (WebKit WebCoreMotionManager.mm & W3C spec):
//     iOS reports both `acceleration` and `accelerationIncludingGravity` negated
//     relative to Android/W3C. Sign is locked stably so mid-tilt spikes never flip it.
//  3. Real-time 3D posture guard (`g = accWithGravity - linearAcc`): pauses cursor
//     motion automatically whenever the phone is picked up / tilted in hand (> ~32 deg)
//     and settles cleanly when set back flat on the desk.
//  4. Offset-immune SHOE-style Zero-Velocity Update (ZUPT): checks sliding-window
//     acceleration spread + gyroscope rate over ~90 ms rather than offset from a frozen
//     gravity snapshot, so ZUPT can never lock out after an angle change.
//  5. Smart zero-crossing brake clamp: stops asymmetric desk-friction braking from
//     yanking the cursor backward, while breaking out cleanly on intentional reversals.
//  6. 1€ velocity filter (Casiez et al., CHI 2012) + gentle speed-adaptive gain curve.

class OneEuroFilter {
  constructor(minCutoff = 2.4, beta = 6.0, derivateCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.derivateCutoff = derivateCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.lastRaw = null;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.lastRaw = null;
  }

  filter(x, dt) {
    if (!Number.isFinite(x)) return 0;
    if (this.xPrev === null) {
      this.xPrev = x;
      this.lastRaw = x;
      return x;
    }
    const rawDx = (x - this.lastRaw) / Math.max(dt, 1e-3);
    this.lastRaw = x;
    const aD = OneEuroFilter.alpha(this.derivateCutoff, dt);
    this.dxPrev = aD * rawDx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dxPrev);
    const a = OneEuroFilter.alpha(cutoff, dt);
    this.xPrev = a * x + (1 - a) * this.xPrev;
    return this.xPrev;
  }
}

function defaultPlatformSign() {
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    return -1;
  }
  if (typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
    return -1;
  }
  return 1;
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 12500;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    this.accSign = opts.accSign ?? defaultPlatformSign();
    this.seenNonZeroLin = false;
    this.usingOsLinear = false;

    // Noise-dependent thresholds refined during calibration.
    this.accThreshold = 0.14;   // m/s^2
    this.spreadQuiet = 0.14;    // m/s^2 peak-to-peak over 90 ms window
    this.rotThreshold = 0.08;   // rad/s
    this.noise = 0.035;

    this.gravityEst = null;
    this.linBias = { x: 0, y: 0, z: 0 };
    this.gyroBias = { x: 0, y: 0, z: 0 };

    this.velocity = { x: 0, y: 0 };
    this.prevAcc = { x: 0, y: 0 };
    this.peakSpeed = 0;
    this.movingLatch = false;
    this.brakeHoldTime = 0;
    this.brakeDir = { x: 0, y: 0 };

    // Time-based sliding window (~90 ms) for spread-based stillness detection
    this.win = [];
    this.winDuration = 0.09;

    this.quietTime = 0;
    this.stopTime = 0;
    this.flatSettleTime = 0;
    this.wasTilted = false;

    this.needsAutoCalib = true;
    this.hasAutoCalibratedOnce = false;
    this.autoCalibAcc = [];
    this.autoCalibLin = [];
    this.autoCalibRot = [];

    this.calibrating = false;
    this.lastCalibOk = true;
    this.lastCalibReason = '';
    this.calibDuration = 0;
    this.calibElapsed = 0;
    this.calibAccSamples = [];
    this.calibLinSamples = [];
    this.calibRotSamples = [];

    this.suppressUntil = 0;
    this.time = 0;

    this.filterX = new OneEuroFilter();
    this.filterY = new OneEuroFilter();
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.onAutoCalibrated !== undefined) this.onAutoCalibrated = opts.onAutoCalibrated;
  }

  suppressMotion(durationMs = 80, reanchor = false) {
    this.suppressUntil = Math.max(this.suppressUntil, this.time + durationMs);
    this.resetMotion();
    if (reanchor) {
      this.needsAutoCalib = true;
      this.autoCalibAcc.length = 0;
      this.autoCalibLin.length = 0;
      this.autoCalibRot.length = 0;
    }
  }

  _thresholds() {
    return { accThreshold: this.accThreshold, rotThreshold: this.rotThreshold };
  }

  _applyCalibration(accSamples, linSamples, rotSamples) {
    const n = accSamples.length;
    if (n < 8) {
      this.lastCalibReason = 'no-data';
      return false;
    }

    let sx = 0, sy = 0, sz = 0;
    for (const g of accSamples) { sx += g.x; sy += g.y; sz += g.z; }
    const meanAcc = { x: sx / n, y: sy / n, z: sz / n };

    // Verify the phone is actually resting reasonably flat on the desk (< ~32 deg).
    const gMag = Math.hypot(meanAcc.x, meanAcc.y, meanAcc.z);
    if (gMag > 4 && meanAcc.z / gMag < 0.85) {
      this.lastCalibReason = 'tilted';
      return false;
    }

    // Measure resting noise; reject calibration if the phone was being moved.
    let varAcc = 0;
    for (const g of accSamples) {
      varAcc += (g.x - meanAcc.x) ** 2 + (g.y - meanAcc.y) ** 2 + (g.z - meanAcc.z) ** 2;
    }
    const stdAcc = Math.sqrt(varAcc / n);
    if (stdAcc > 0.45) {
      this.lastCalibReason = 'moving';
      return false;
    }

    this.gravityEst = meanAcc;

    // Learn resting linear-acceleration bias if OS linear acceleration is active.
    let stdNoise = stdAcc;
    if (linSamples.length >= 8) {
      let lx = 0, ly = 0, lz = 0;
      for (const l of linSamples) { lx += l.x; ly += l.y; lz += l.z; }
      const ln = linSamples.length;
      const meanLin = { x: lx / ln, y: ly / ln, z: lz / ln };
      const clampBias = (v) => Math.max(-0.25, Math.min(0.25, v));
      this.linBias = {
        x: clampBias(meanLin.x),
        y: clampBias(meanLin.y),
        z: clampBias(meanLin.z),
      };
      let varLin = 0;
      for (const l of linSamples) {
        varLin += (l.x - meanLin.x) ** 2 + (l.y - meanLin.y) ** 2;
      }
      stdNoise = Math.sqrt(varLin / ln);
    }

    if (rotSamples.length > 0) {
      let rx = 0, ry = 0, rz = 0;
      for (const r of rotSamples) { rx += r.x; ry += r.y; rz += r.z; }
      const rn = rotSamples.length;
      this.gyroBias = { x: rx / rn, y: ry / rn, z: rz / rn };
    }

    this.noise = Math.max(0.02, stdNoise);
    this.accThreshold = Math.max(0.11, Math.min(0.30, stdNoise * 3.2 + 0.06));
    this.spreadQuiet = Math.max(0.12, Math.min(0.36, stdAcc * 4.2 + 0.08));
    this.rotThreshold = Math.max(0.05, Math.min(0.18, stdNoise * 0.9 + 0.05));
    this.lastCalibReason = '';
    return true;
  }

  startCalibration(durationMs = 1200) {
    this.calibrating = true;
    this.lastCalibOk = false;
    this.lastCalibReason = '';
    this.calibDuration = durationMs;
    this.calibElapsed = 0;
    this.calibAccSamples = [];
    this.calibLinSamples = [];
    this.calibRotSamples = [];
    this.needsAutoCalib = false;
    this.autoCalibAcc.length = 0;
    this.autoCalibLin.length = 0;
    this.autoCalibRot.length = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        if (!this.calibrating) {
          return resolve({ ok: this.lastCalibOk, reason: this.lastCalibReason, ...this._thresholds() });
        }
        this.calibrating = false;
        const ok = this._applyCalibration(this.calibAccSamples, this.calibLinSamples, this.calibRotSamples);
        this.lastCalibOk = ok;
        if (ok) this.hasAutoCalibratedOnce = true;
        else this.needsAutoCalib = true;
        resolve({ ok, reason: this.lastCalibReason, ...this._thresholds() });
      }, durationMs);
    });
  }

  resetMotion() {
    this.velocity = { x: 0, y: 0 };
    this.prevAcc = { x: 0, y: 0 };
    this.peakSpeed = 0;
    this.movingLatch = false;
    this.brakeHoldTime = 0;
    this.brakeDir = { x: 0, y: 0 };
    this.quietTime = 0;
    this.stopTime = 0;
    this.filterX.reset();
    this.filterY.reset();
  }

  _pushWindow(dt, ax, ay, az) {
    this.win.push({ dt, x: ax, y: ay, z: az });
    let totalDt = 0;
    for (let i = this.win.length - 1; i >= 0; i--) {
      totalDt += this.win[i].dt;
      if (totalDt > this.winDuration && this.win.length - i >= 4) {
        this.win.splice(0, i);
        break;
      }
    }
    if (this.win.length > 16) this.win.splice(0, this.win.length - 16);

    let minX = Infinity, maxX = -Infinity, sumX = 0;
    let minY = Infinity, maxY = -Infinity, sumY = 0;
    let minZ = Infinity, maxZ = -Infinity, sumZ = 0;
    const len = this.win.length;
    for (let i = 0; i < len; i++) {
      const p = this.win[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      sumX += p.x;
      sumY += p.y;
      sumZ += p.z;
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
    if (!(dt > 0) || dt > 0.12) {
      this.win.length = 0;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }
    this.time += dt * 1000;

    const rot = typeof rotInput === 'number'
      ? { x: 0, y: 0, z: rotInput }
      : { x: rotInput?.x || 0, y: rotInput?.y || 0, z: rotInput?.z || 0 };

    const hasRawGrav = accWithGravity && accWithGravity.z != null;
    const rawZ = hasRawGrav ? accWithGravity.z : 9.81;

    // Confirm platform acceleration sign whenever the phone is unmistakably flat face-up.
    // On iOS Safari, both acceleration and accelerationIncludingGravity are negated (-9.81 Z).
    if (hasRawGrav) {
      const rawHoriz = Math.hypot(accWithGravity.x || 0, accWithGravity.y || 0);
      if (rawHoriz < 3.5) {
        if (rawZ < -7.0) this.accSign = -1;
        else if (rawZ > 7.0) this.accSign = 1;
      }
    }

    const sign = this.accSign;
    const acc = {
      x: (hasRawGrav ? (accWithGravity.x ?? 0) : (linearAcc?.x ?? 0)) * sign,
      y: (hasRawGrav ? (accWithGravity.y ?? 0) : (linearAcc?.y ?? 0)) * sign,
      z: (hasRawGrav ? rawZ : 9.81) * sign,
    };

    // Determine whether OS 6-axis gravity-free linear acceleration is present and live.
    let osLin = null;
    if (linearAcc && linearAcc.x != null && linearAcc.y != null) {
      const lx = linearAcc.x * sign;
      const ly = linearAcc.y * sign;
      const lz = (linearAcc.z ?? 0) * sign;
      if (Math.abs(lx) > 1e-4 || Math.abs(ly) > 1e-4 || Math.abs(lz) > 1e-4) {
        this.seenNonZeroLin = true;
      }
      if (hasRawGrav) {
        const gDiffMag = Math.hypot(acc.x - lx, acc.y - ly, acc.z - lz);
        if (this.seenNonZeroLin && gDiffMag > 7.0 && gDiffMag < 12.8) {
          osLin = { x: lx, y: ly, z: lz };
        }
      } else if (this.seenNonZeroLin) {
        osLin = { x: lx, y: ly, z: lz };
      }
    }
    this.usingOsLinear = osLin !== null;

    if (this.calibrating) {
      // Ignore the first 250 ms after the tap so finger lift doesn't pollute calibration.
      if (this.calibElapsed >= 250) {
        this.calibAccSamples.push(acc);
        if (osLin) this.calibLinSamples.push(osLin);
        this.calibRotSamples.push(rot);
      }
      this.calibElapsed += dt * 1000;
      if (this.calibElapsed >= this.calibDuration) {
        this.calibrating = false;
        this.lastCalibOk = this._applyCalibration(
          this.calibAccSamples,
          this.calibLinSamples,
          this.calibRotSamples
        );
        if (this.lastCalibOk) this.hasAutoCalibratedOnce = true;
        else this.needsAutoCalib = true;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }

    const win = this._pushWindow(dt, acc.x, acc.y, acc.z);

    if (!this.gravityEst) {
      this.gravityEst = { ...acc };
      this.gyroBias = { ...rot };
      this.needsAutoCalib = true;
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    // Live 3D gravity vector: exact from OS sensor hub when osLin is available,
    // otherwise current raw acceleration.
    const gVec = osLin
      ? { x: acc.x - osLin.x, y: acc.y - osLin.y, z: acc.z - osLin.z }
      : acc;
    const gMag = Math.hypot(gVec.x, gVec.y, gVec.z);
    const cosTilt = gMag > 4 ? gVec.z / gMag : 1;

    // Posture guard: pause automatically if the phone is lifted or tilted in hand
    // (> ~32 deg from flat, e.g. while scanning QR or typing passcode).
    if (cosTilt < 0.85) {
      this.wasTilted = true;
      this.flatSettleTime = 0;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.wasTilted) {
      this.flatSettleTime += dt;
      this.resetMotion();
      // Once set back flat on the desk, wait ~160 ms for landing thud to die down
      // and snap gravityEst to the new resting posture.
      if (this.flatSettleTime >= 0.16 && win.spreadXY < 0.35 && win.spreadZ < 0.5) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        this.wasTilted = false;
        this.needsAutoCalib = true;
        this.autoCalibAcc.length = 0;
        this.autoCalibLin.length = 0;
        this.autoCalibRot.length = 0;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.time < this.suppressUntil) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    const cleanRot = {
      x: rot.x - this.gyroBias.x,
      y: rot.y - this.gyroBias.y,
      z: rot.z - this.gyroBias.z,
    };
    const rotXY = Math.hypot(cleanRot.x, cleanRot.y);
    const rotZ = cleanRot.z;
    const rotMag = Math.hypot(rotXY, rotZ);

    // Linear acceleration in the phone's flat plane.
    const lin = osLin
      ? {
          x: osLin.x - this.linBias.x,
          y: osLin.y - this.linBias.y,
          z: osLin.z - this.linBias.z,
        }
      : {
          x: acc.x - this.gravityEst.x,
          y: acc.y - this.gravityEst.y,
          z: acc.z - this.gravityEst.z,
        };
    const dyn = Math.hypot(lin.x, lin.y);

    // Vertical lift / table-slam guard (picking phone up or setting it down hard).
    if (Math.abs(lin.z) > 2.2 || win.spreadZ > 2.4) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 140);
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Strong tipping/rocking guard (phone visibly tilting on edge / camera bump).
    if (rotXY > 0.85) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 80);
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speedNow = Math.hypot(this.velocity.x, this.velocity.y);

    // Offset-immune SHOE-style stillness detector:
    // Checks acceleration *variation* (spreadXY) + gyro rate, NOT distance from a
    // possibly stale gravity snapshot. This guarantees ZUPT ALWAYS fires when the
    // phone rests on the desk at any angle and can never lock into constant drift.
    const rawCalm = win.len >= 4 && win.spreadXY < this.spreadQuiet && rotXY < 0.14 && Math.abs(rotZ) < Math.max(0.10, this.rotThreshold * 1.4);
    const linCalm = dyn < this.accThreshold;
    const hardStop = rawCalm && linCalm && speedNow < 0.04;

    this.stopTime = hardStop ? this.stopTime + dt : 0;
    this.quietTime = rawCalm ? this.quietTime + dt : 0;

    // Zero-Velocity Update:
    //  • 55 ms of calm + near-zero speed → clean hand stop.
    //  • 130 ms of calm variation regardless of residual offset/speed → kills any
    //    leftover glide and re-anchors gravity/linear bias immediately.
    if (this.stopTime > 0.055 || this.quietTime > 0.13) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.prevAcc.x = 0;
      this.prevAcc.y = 0;
      this.peakSpeed = 0;
      this.movingLatch = false;
      this.brakeHoldTime = 0;
      this.brakeDir.x = 0;
      this.brakeDir.y = 0;

      // Re-anchor gravity quickly if resting posture changed, smoothly otherwise.
      const gErr = Math.hypot(win.meanX - this.gravityEst.x, win.meanY - this.gravityEst.y, win.meanZ - this.gravityEst.z);
      const gRate = gErr > 0.25 ? 0.35 : Math.min(1, dt * 3.0);
      this.gravityEst.x += (win.meanX - this.gravityEst.x) * gRate;
      this.gravityEst.y += (win.meanY - this.gravityEst.y) * gRate;
      this.gravityEst.z += (win.meanZ - this.gravityEst.z) * gRate;

      if (osLin) {
        const bRate = Math.min(1, dt * 2.5);
        const clampBias = (v) => Math.max(-0.25, Math.min(0.25, v));
        this.linBias.x = clampBias(this.linBias.x + (osLin.x - this.linBias.x) * bRate);
        this.linBias.y = clampBias(this.linBias.y + (osLin.y - this.linBias.y) * bRate);
        this.linBias.z = clampBias(this.linBias.z + (osLin.z - this.linBias.z) * bRate);
      }

      const rRate = Math.min(1, dt * 2.0);
      this.gyroBias.x += cleanRot.x * rRate;
      this.gyroBias.y += cleanRot.y * rRate;
      this.gyroBias.z += cleanRot.z * rRate;

      if (this.needsAutoCalib && rotMag < 0.12) {
        this.autoCalibAcc.push(acc);
        if (osLin) this.autoCalibLin.push(osLin);
        this.autoCalibRot.push(rot);
        if (this.autoCalibAcc.length >= 20) {
          if (this._applyCalibration(this.autoCalibAcc, this.autoCalibLin, this.autoCalibRot)) {
            this.hasAutoCalibratedOnce = true;
            this.needsAutoCalib = false;
            if (this.onAutoCalibrated) this.onAutoCalibrated(this._thresholds());
          }
          this.autoCalibAcc.length = 0;
          this.autoCalibLin.length = 0;
          this.autoCalibRot.length = 0;
        }
      }

      this.filterX.reset();
      this.filterY.reset();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Directional post-brake hold: absorbs the tail of asymmetric stopping friction
    // along the opposite of our previous travel direction so the cursor stops dead
    // on target instead of snapping backward. Clears immediately once the braking
    // pulse subsides OR if the user accelerates in a non-opposing direction (L-turn).
    if (this.brakeHoldTime > 0) {
      this.brakeHoldTime -= dt;
      const oppose = lin.x * this.brakeDir.x + lin.y * this.brakeDir.y;
      if (dyn < this.accThreshold * 1.2) {
        this.brakeHoldTime = 0;
        this.movingLatch = false;
        return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
      }
      if (oppose < -this.accThreshold * 0.5) {
        return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
      }
      this.brakeHoldTime = 0;
    }

    // Keep cursor direction tied to the desk even if the user twists the phone slightly.
    const angle = -rotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    // Hysteresis deadzone:
    //  • While idle, require a clear push (> accThreshold) with no camera-bump rock.
    //  • Once moving, strip only the tiny noise floor so braking reaches true zero.
    let ax = 0, ay = 0;
    if (this.movingLatch) {
      const floor = Math.min(0.04, this.noise * 1.1);
      if (dyn > floor) {
        const scale = (dyn - floor) / dyn;
        ax = lin.x * scale;
        ay = lin.y * scale;
      }
    } else if (dyn > this.accThreshold && rotXY < 0.28 && win.spreadXY > this.spreadQuiet * 0.65) {
      this.movingLatch = true;
      const soft = this.accThreshold * 0.55;
      const scale = (dyn - soft) / dyn;
      ax = lin.x * scale;
      ay = lin.y * scale;
    } else {
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Trapezoidal velocity integration (more accurate than Euler across 30-120 Hz).
    const dvx = 0.5 * (this.prevAcc.x + ax) * dt;
    const dvy = 0.5 * (this.prevAcc.y + ay) * dt;
    this.prevAcc.x = ax;
    this.prevAcc.y = ay;

    // Gentle friction: light while accelerating/braking, slightly firmer while
    // coasting so minor sensor mismatch settles smoothly instead of ice-skating.
    const coasting = dyn < this.accThreshold * 0.7;
    const decay = Math.exp(-dt / (coasting ? 0.42 : 1.4));
    const dampedVx = rotVx * decay;
    const dampedVy = rotVy * decay;
    let nextVx = dampedVx + dvx;
    let nextVy = dampedVy + dvy;

    // Zero-crossing anti-rebound: if braking just pushed velocity past zero into
    // the opposite direction after a real slide, snap cleanly to rest and absorb
    // any trailing brake tail along the opposing axis.
    const vOldMag = Math.hypot(dampedVx, dampedVy);
    if (this.peakSpeed > 0.045 && vOldMag > 0.002 && dampedVx * nextVx + dampedVy * nextVy < 0) {
      this.brakeDir.x = dampedVx / vOldMag;
      this.brakeDir.y = dampedVy / vOldMag;
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.prevAcc.x = 0;
      this.prevAcc.y = 0;
      this.peakSpeed = 0;
      this.movingLatch = false;
      this.brakeHoldTime = 0.13;
      this.filterX.reset();
      this.filterY.reset();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speed = Math.hypot(nextVx, nextVy);
    if (speed > this.peakSpeed) this.peakSpeed = speed;
    if (speed > 2.6) {
      nextVx *= 2.6 / speed;
      nextVy *= 2.6 / speed;
    }
    this.velocity.x = nextVx;
    this.velocity.y = nextVy;

    // 1€ velocity filter + gentle speed-adaptive pointer curve.
    const sx = this.filterX.filter(this.velocity.x, dt);
    const sy = this.filterY.filter(this.velocity.y, dt);
    const sMag = Math.hypot(sx, sy);
    const gain = 0.70 + 0.80 * Math.min(1, sMag / 0.65);

    let dx = sx * dt * this.sensitivity * gain * (this.invertX ? -1 : 1);
    let dy = -sy * dt * this.sensitivity * gain * (this.invertY ? -1 : 1);

    const maxFramePx = Math.max(40, Math.min(220, 3.6 * dt * 1000));
    dx = Math.max(-maxFramePx, Math.min(maxFramePx, dx));
    dy = Math.max(-maxFramePx, Math.min(maxFramePx, dy));

    const active = Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02;
    return { dx, dy, active, dyn, spread: win.spreadXY };
  }
}
