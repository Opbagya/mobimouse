// Desk-mouse sensor fusion: responsive, zero-drift flat-table cursor tracking.
//
// Design grounded in open-source IMU mouse implementations & HCI research:
//  1. OS 6-axis linear acceleration (`e.acceleration`: CoreMotion userAcceleration /
//     Android TYPE_LINEAR_ACCELERATION) as primary signal, with automatic fallback
//     to `accelerationIncludingGravity - gravityEst` when absent.
//  2. Stable platform sign alignment (WebKit WebCoreMotionManager.mm & W3C spec):
//     iOS reports acceleration negated relative to Android/W3C.
//  3. Real-time 3D posture guard (`g = accWithGravity - linearAcc`): pauses motion
//     automatically when phone is lifted/tilted in hand (> ~32 deg) and settles
//     cleanly when placed back on the desk.
//  4. Offset-immune SHOE-style Zero-Velocity Update (ZUPT) + wider resting bias
//     cancellation + slow DC-blocker so steady camera-bump tilt or sensor offset
//     can never pull the cursor toward the bottom edge or corners.
//  5. Per-axis zero-crossing anti-rebound (inspired by VirtCode/SmartMouse &
//     GouMinghao/mobile-mouse): prevents asymmetric stopping friction from
//     snapping the cursor backward or diagonally into corners, while keeping
//     quick reversals and L-turns crisp.
//  6. Low-lag 1€ velocity filter (Casiez et al., CHI 2012) + OS-style pointer
//     acceleration curve (Casiez & Roussel, UIST 2011) for instant responsiveness.

class OneEuroFilter {
  constructor(minCutoff = 5.5, beta = 14.0, derivateCutoff = 1.5) {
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
    this.sensitivity = opts.sensitivity ?? 21000;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    this.accSign = opts.accSign ?? defaultPlatformSign();
    this.seenNonZeroLin = false;
    this.usingOsLinear = false;

    // Noise-dependent thresholds refined during calibration.
    this.accThreshold = 0.095;  // m/s^2 (responsive start on gentle pushes)
    this.spreadQuiet = 0.13;    // m/s^2 peak-to-peak over 80 ms window
    this.rotThreshold = 0.08;   // rad/s
    this.noise = 0.03;

    this.gravityEst = null;
    this.linBias = { x: 0, y: 0, z: 0 };
    this.gyroBias = { x: 0, y: 0, z: 0 };

    this.velocity = { x: 0, y: 0 };
    this.prevAcc = { x: 0, y: 0 };
    this.peakVx = 0;
    this.peakVy = 0;
    this.moveSignX = 0;
    this.moveSignY = 0;
    this.movingLatch = false;

    // Per-axis post-brake hold prevents both straight and diagonal corner rebound.
    this.brakeHoldX = 0;
    this.brakeDirX = 0;
    this.brakeHoldY = 0;
    this.brakeDirY = 0;

    // Time-based sliding window (~80 ms) for spread-based stillness detection
    this.win = [];
    this.winDuration = 0.08;

    this.quietTime = 0;
    this.flatBiasTime = 0;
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

    // Verify phone is resting reasonably flat (< ~32 deg from horizontal).
    const gMag = Math.hypot(meanAcc.x, meanAcc.y, meanAcc.z);
    if (gMag > 4 && meanAcc.z / gMag < 0.85) {
      this.lastCalibReason = 'tilted';
      return false;
    }

    // Measure resting noise; reject if the phone was being moved.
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

    let stdNoise = stdAcc;
    if (linSamples.length >= 8) {
      let lx = 0, ly = 0, lz = 0;
      for (const l of linSamples) { lx += l.x; ly += l.y; lz += l.z; }
      const ln = linSamples.length;
      const meanLin = { x: lx / ln, y: ly / ln, z: lz / ln };
      const clampBias = (v) => Math.max(-0.8, Math.min(0.8, v));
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

    this.noise = Math.max(0.018, stdNoise);
    this.accThreshold = Math.max(0.08, Math.min(0.24, stdNoise * 2.8 + 0.045));
    this.spreadQuiet = Math.max(0.11, Math.min(0.32, stdAcc * 3.8 + 0.07));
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
    this.peakVx = 0;
    this.peakVy = 0;
    this.moveSignX = 0;
    this.moveSignY = 0;
    this.movingLatch = false;
    this.brakeHoldX = 0;
    this.brakeDirX = 0;
    this.brakeHoldY = 0;
    this.brakeDirY = 0;
    this.quietTime = 0;
    this.flatBiasTime = 0;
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
    if (this.win.length > 14) this.win.splice(0, this.win.length - 14);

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

    // Confirm platform acceleration sign whenever the phone is flat face-up.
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

    // Detect live OS 6-axis linear acceleration (gravity already removed by sensor hub).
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

    // Live 3D gravity vector for exact hand-held / tilted posture detection.
    const gVec = osLin
      ? { x: acc.x - osLin.x, y: acc.y - osLin.y, z: acc.z - osLin.z }
      : acc;
    const gMag = Math.hypot(gVec.x, gVec.y, gVec.z);
    const cosTilt = gMag > 4 ? gVec.z / gMag : 1;

    // Pause automatically while picked up or tilted in hand (> ~32 deg).
    if (cosTilt < 0.85) {
      this.wasTilted = true;
      this.flatSettleTime = 0;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.wasTilted) {
      this.flatSettleTime += dt;
      this.resetMotion();
      if (this.flatSettleTime >= 0.14 && win.spreadXY < 0.35 && win.spreadZ < 0.5) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        if (osLin) {
          const clampBias = (v) => Math.max(-0.8, Math.min(0.8, v));
          this.linBias.x = clampBias(osLin.x);
          this.linBias.y = clampBias(osLin.y);
          this.linBias.z = clampBias(osLin.z);
        }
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

    // Vertical lift / slam guard.
    if (Math.abs(lin.z) > 2.4 || win.spreadZ > 2.6) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 120);
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Strong edge-tip guard (only when visibly tipping, never blocks normal push).
    if (rotXY > 1.15) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 70);
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speedNow = Math.hypot(this.velocity.x, this.velocity.y);

    // Offset-immune SHOE-style stillness detector:
    //  • rawCalm checks variation + gyro rate (immune to any constant gravity/bias offset).
    //  • Fast ZUPT (45 ms clean stop / 105 ms quiet) runs when linear accel is near zero.
    //  • Failsafe ZUPT (240 ms flat variation) catches any sudden constant sensor/tilt bias
    //    so the cursor can NEVER get stuck pulling toward the bottom or corners.
    const rawCalm = win.len >= 4 && win.spreadXY < this.spreadQuiet && rotXY < 0.16 && Math.abs(rotZ) < Math.max(0.10, this.rotThreshold * 1.4);
    const linCalm = dyn < this.accThreshold * 1.35;
    const hardStop = rawCalm && linCalm && speedNow < 0.045;

    this.stopTime = hardStop ? this.stopTime + dt : 0;
    this.quietTime = (rawCalm && linCalm) ? this.quietTime + dt : 0;
    this.flatBiasTime = rawCalm ? this.flatBiasTime + dt : 0;

    // Zero-Velocity Update: snaps still cleanly and re-learns bias/gravity.
    if (this.stopTime > 0.045 || this.quietTime > 0.105 || this.flatBiasTime > 0.24) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.prevAcc.x = 0;
      this.prevAcc.y = 0;
      this.peakVx = 0;
      this.peakVy = 0;
      this.moveSignX = 0;
      this.moveSignY = 0;
      this.movingLatch = false;
      this.brakeHoldX = 0;
      this.brakeDirX = 0;
      this.brakeHoldY = 0;
      this.brakeDirY = 0;

      const gErr = Math.hypot(win.meanX - this.gravityEst.x, win.meanY - this.gravityEst.y, win.meanZ - this.gravityEst.z);
      const gRate = gErr > 0.20 ? 0.40 : Math.min(1, dt * 3.5);
      this.gravityEst.x += (win.meanX - this.gravityEst.x) * gRate;
      this.gravityEst.y += (win.meanY - this.gravityEst.y) * gRate;
      this.gravityEst.z += (win.meanZ - this.gravityEst.z) * gRate;

      if (osLin) {
        const bErr = Math.hypot(osLin.x - this.linBias.x, osLin.y - this.linBias.y);
        const bRate = bErr > 0.18 ? 0.35 : Math.min(1, dt * 3.5);
        const clampBias = (v) => Math.max(-0.8, Math.min(0.8, v));
        this.linBias.x = clampBias(this.linBias.x + (osLin.x - this.linBias.x) * bRate);
        this.linBias.y = clampBias(this.linBias.y + (osLin.y - this.linBias.y) * bRate);
        this.linBias.z = clampBias(this.linBias.z + (osLin.z - this.linBias.z) * bRate);
      }

      const rRate = Math.min(1, dt * 2.5);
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

    // Room-frame yaw compensation so twisting the wrist slightly keeps axes true.
    const angle = -rotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    // Instant-start hysteresis gate:
    //  • Relaxed pitch/roll gate (rotXY < 0.65) so pushing forward on a camera bump
    //    never blocks upward slides while still rejecting hard tap rocking.
    //  • When OS linear acceleration is active, start on frame 1 without waiting
    //    for window spread buildup.
    let ax = 0, ay = 0;
    const spreadOk = osLin ? true : win.spreadXY > this.spreadQuiet * 0.55;
    if (this.movingLatch) {
      const floor = Math.min(0.03, this.noise * 1.0);
      if (dyn > floor) {
        const scale = (dyn - floor) / dyn;
        ax = lin.x * scale;
        ay = lin.y * scale;
      }
    } else if (dyn > this.accThreshold && rotXY < 0.65 && spreadOk) {
      this.movingLatch = true;
      const soft = this.accThreshold * 0.45;
      const scale = (dyn - soft) / dyn;
      ax = lin.x * scale;
      ay = lin.y * scale;
    } else {
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Per-axis post-brake hold absorbs asymmetric stopping friction independently
    // on X and Y so diagonal stops cannot snap into corners.
    if (this.brakeHoldX > 0) {
      this.brakeHoldX -= dt;
      if (Math.abs(ax) < this.accThreshold * 1.1) {
        this.brakeHoldX = 0;
        ax = 0;
      } else if (ax * this.brakeDirX < -this.accThreshold * 0.4) {
        ax = 0;
      } else {
        this.brakeHoldX = 0;
      }
    }
    if (this.brakeHoldY > 0) {
      this.brakeHoldY -= dt;
      if (Math.abs(ay) < this.accThreshold * 1.1) {
        this.brakeHoldY = 0;
        ay = 0;
      } else if (ay * this.brakeDirY < -this.accThreshold * 0.4) {
        ay = 0;
      } else {
        this.brakeHoldY = 0;
      }
    }

    // Trapezoidal velocity integration.
    const dvx = 0.5 * (this.prevAcc.x + ax) * dt;
    const dvy = 0.5 * (this.prevAcc.y + ay) * dt;
    this.prevAcc.x = ax;
    this.prevAcc.y = ay;

    // Gentle friction keeps stops crisp without eating real slide distance.
    const coasting = dyn < this.accThreshold * 0.7;
    const decay = Math.exp(-dt / (coasting ? 0.36 : 1.5));
    const dampedVx = rotVx * decay;
    const dampedVy = rotVy * decay;
    let nextVx = dampedVx + dvx;
    let nextVy = dampedVy + dvy;

    // Per-axis zero-crossing anti-rebound: if braking pushes X or Y to or past
    // zero after a real slide along that axis, stop that axis cleanly on target.
    if (this.peakVx > 0.04 && this.moveSignX !== 0 && nextVx * this.moveSignX <= 0) {
      this.brakeDirX = this.moveSignX;
      this.brakeHoldX = 0.095;
      nextVx = 0;
      this.prevAcc.x = 0;
      this.peakVx = 0;
      this.moveSignX = 0;
      this.filterX.reset();
    }
    if (this.peakVy > 0.04 && this.moveSignY !== 0 && nextVy * this.moveSignY <= 0) {
      this.brakeDirY = this.moveSignY;
      this.brakeHoldY = 0.095;
      nextVy = 0;
      this.prevAcc.y = 0;
      this.peakVy = 0;
      this.moveSignY = 0;
      this.filterY.reset();
    }

    if (nextVx === 0 && nextVy === 0) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      if (this.brakeHoldX <= 0 && this.brakeHoldY <= 0) this.movingLatch = false;
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speed = Math.hypot(nextVx, nextVy);
    if (speed > 2.8) {
      nextVx *= 2.8 / speed;
      nextVy *= 2.8 / speed;
    }
    this.velocity.x = nextVx;
    this.velocity.y = nextVy;
    if (Math.abs(nextVx) > this.peakVx) {
      this.peakVx = Math.abs(nextVx);
      if (Math.abs(nextVx) > 0.02) this.moveSignX = Math.sign(nextVx);
    }
    if (Math.abs(nextVy) > this.peakVy) {
      this.peakVy = Math.abs(nextVy);
      if (Math.abs(nextVy) > 0.02) this.moveSignY = Math.sign(nextVy);
    }

    // Low-lag 1€ velocity filter + OS-style pointer acceleration curve:
    // ~0.9x for fine small moves, ramping smoothly to ~2.2x for quick screen flicks.
    const sx = this.filterX.filter(this.velocity.x, dt);
    const sy = this.filterY.filter(this.velocity.y, dt);
    const sMag = Math.hypot(sx, sy);
    const gain = 0.85 + 1.35 * Math.pow(Math.min(1, sMag / 0.55), 1.15);

    let dx = sx * dt * this.sensitivity * gain * (this.invertX ? -1 : 1);
    let dy = -sy * dt * this.sensitivity * gain * (this.invertY ? -1 : 1);

    const maxFramePx = Math.max(80, Math.min(320, 6.5 * dt * 1000));
    dx = Math.max(-maxFramePx, Math.min(maxFramePx, dx));
    dy = Math.max(-maxFramePx, Math.min(maxFramePx, dy));

    const active = Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02;
    return { dx, dy, active, dyn, spread: win.spreadXY };
  }
}
