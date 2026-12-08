// Desk-mouse sensor fusion — calibrated directly against real phone motion captures.
//
// Key insights from real Android/iOS DeviceMotion captures:
//  1. Primary signal is `e.acceleration` (OS gravity-free linear acceleration), aligned
//     to W3C coordinates (+X right, +Y up/forward, +Z up; negated on iOS per WebKit's
//     WebCoreMotionManager.mm). `deviceorientation` beta/gamma are NOT subtracted from
//     acceleration because mobile browsers derive them from the accelerometer itself,
//     causing tilt readings to swing opposite to real linear pushes.
//  2. Mobile OS linear-acceleration filters produce a clean initial push pulse followed
//     by an oversized opposite-sign braking/high-pass undershoot tail (often 1.2x-1.5x
//     larger than the push). Tracking X and Y independently with a strict zero-crossing
//     brake clamp + continuous opposing-tail absorption keeps every straight slide true
//     to its direction with zero backward snap-back.
//  3. Chrome quantizes `e.acceleration` to 0.1 m/s^2 steps, so resting readings are
//     exact 0.0 with occasional ±0.1 ticks. Requiring 2 consecutive same-sign frames
//     (>= 0.14 m/s^2) or a strong push (>= 0.60 m/s^2) gives 0.0 px drift at rest while
//     starting real slides within 1 frame.

class AxisTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.v = 0;
    this.prevA = 0;
    this.moveSign = 0;
    this.peakV = 0;
    this.peakA = 0;
    this.brakeDir = 0;
    this.brakePeakA = 0;
    this.brakeTime = 0;
    this.zeroTime = 0;
    this.streak = 0;
    this.streakSign = 0;
    this.pendingA = 0;
    this.smoothV = 0;
    this.brakeFrames = 0;
  }

  step(a, dt, startThr, quietFloor, allowStart = true) {
    // Post-brake undershoot absorber: while acceleration remains in the opposing
    // braking direction (-brakeDir), absorb it as the tail of the stop/OS filter
    // instead of letting it reverse the cursor backward.
    // If an opposing push is significantly stronger than the move we just braked
    // from (e.g. a real slide right after a tiny wiggle), break out immediately.
    if (this.brakeTime > 0) {
      this.brakeTime -= dt;
      if (a * this.brakeDir < -quietFloor) {
        if (Math.abs(a) > Math.max(0.65, this.brakePeakA * 1.35)) {
          this.brakeTime = 0;
          this.brakeDir = 0;
          this.brakePeakA = 0;
        } else {
          this.zeroTime = 0;
          return 0;
        }
      } else if (Math.abs(a) <= quietFloor) {
        this.zeroTime += dt;
        if (this.zeroTime >= 0.032) {
          this.brakeTime = 0;
          this.brakeDir = 0;
          this.brakePeakA = 0;
        }
        return 0;
      } else {
        // Acceleration returned to the original push direction: exit brake immediately.
        this.brakeTime = 0;
        this.brakeDir = 0;
        this.brakePeakA = 0;
      }
    }

    if (this.moveSign === 0) {
      // Cross-axis guard: a slide along one axis often leaks a little
      // acceleration into the other. Do not let that minor component START a
      // move of its own, otherwise a straight up/down slide drags the pointer
      // sideways ("attracted to the side"). Genuine diagonals are near 45 deg
      // and pass both dominance tests.
      if (!allowStart) return 0;
      const absA = Math.abs(a);
      const sgn = Math.sign(a);
      if (absA >= Math.max(0.55, startThr * 3.5)) {
        // Strong intentional push starts immediately on frame 1.
        this.moveSign = sgn;
        this.prevA = a * 0.85;
        this.zeroTime = 0;
        this.streak = 0;
        this.pendingA = 0;
      } else if (absA >= startThr) {
        // 2 consecutive same-sign frames (~16 ms) reject single-frame desk knocks;
        // preserve the first frame's impulse so gentle slides keep full reach.
        if (sgn === this.streakSign) {
          this.streak++;
        } else {
          this.streakSign = sgn;
          this.streak = 1;
          this.pendingA = a;
        }
        if (this.streak >= 2) {
          this.moveSign = sgn;
          this.v = 0.5 * this.pendingA * dt;
          this.prevA = this.pendingA;
          this.peakA = Math.abs(this.pendingA);
          this.zeroTime = 0;
          this.streak = 0;
          this.pendingA = 0;
        } else {
          return 0;
        }
      } else {
        this.streak = 0;
        this.pendingA = 0;
        return 0;
      }
    }

    // Fast rest cutoff: quantized 0.0 or single-quantum ±0.1 noise for ~36 ms
    // means the phone stopped — snap immediately so the cursor doesn't glide.
    const restFloor = Math.max(quietFloor, 0.11);
    if (Math.abs(a) <= restFloor) {
      this.zeroTime += dt;
      if (this.zeroTime >= 0.036) {
        this.reset();
        return 0;
      }
    } else {
      this.zeroTime = 0;
    }

    // Brake onset: once the push is over, the OS reports the deceleration as an
    // opposite-sign pulse. Chop most of the built-up speed on the first clear
    // counter-push so the pointer settles with the phone instead of gliding on.
    //
    // The counter-push must be sizable compared with the push we are braking
    // from: a desk slide shakes the sensor by ±0.2 m/s^2 constantly, and treating
    // those single-frame wobbles as brakes chopped every vertical gesture to a
    // few pixels. Requiring ~half the peak keeps real stops crisp while leaving
    // gentle up/down slides intact.
    if (this.moveSign !== 0 && a * this.moveSign < -quietFloor) {
      this.brakeFrames++;
      if (this.brakeFrames === 1 && Math.abs(a) >= Math.max(0.30, this.peakA * 0.55)) {
        this.v *= 0.30;
      }
    } else {
      this.brakeFrames = 0;
    }

    // Trapezoidal velocity integration with crisp braking & short coast decay
    // so stopping the phone stops the cursor right away instead of sliding on ice.
    const braking = a * this.moveSign < -quietFloor;
    const coasting = Math.abs(a) <= restFloor;
    const effA = braking ? a * 1.15 : a;
    const dv = 0.5 * (this.prevA + effA) * dt;
    this.prevA = effA;
    const dampTau = coasting ? 0.055 : braking ? 0.16 : 0.55;
    const damp = Math.exp(-dt / dampTau);
    const nextV = this.v * damp + dv;

    // Track peak push acceleration along moveSign so brake-tail absorber knows
    // the scale of the move it is braking from.
    if (a * this.moveSign > 0 && Math.abs(a) > this.peakA) {
      this.peakA = Math.abs(a);
    }

    // Zero-crossing brake clamp: the instant braking drives velocity to or past 0,
    // lock cleanly to rest and absorb any trailing opposite-sign undershoot tail.
    if (this.peakV > 0.008 && nextV * this.moveSign <= 0) {
      this.brakeDir = this.moveSign;
      this.brakePeakA = this.peakA;
      this.brakeTime = 0.25;
      this.v = 0;
      this.prevA = 0;
      this.moveSign = 0;
      this.peakV = 0;
      this.peakA = 0;
      this.zeroTime = 0;
      this.smoothV = 0;
      return 0;
    }

    this.v = Math.max(-2.5, Math.min(2.5, nextV));
    if (Math.abs(this.v) > this.peakV) this.peakV = Math.abs(this.v);

    // Snappy low-lag velocity smoothing (~16 ms time constant) removes quantization
    // steps while letting stops feel immediate.
    const alpha = 1 - Math.exp(-dt / 0.016);
    this.smoothV += (this.v - this.smoothV) * alpha;
    return this.smoothV;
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
    this.sensitivity = opts.sensitivity ?? 32000;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    this.accSign = opts.accSign ?? defaultPlatformSign();
    this.seenNonZeroLin = false;
    this.usingOsLinear = false;

    this.accThreshold = 0.14;
    this.rotThreshold = 0.08;
    this.quietFloor = 0.05;
    this.spreadQuiet = 0.14;

    this.gravityEst = null;
    this.linBias = { x: 0, y: 0, z: 0 };
    this.gyroBias = { x: 0, y: 0, z: 0 };

    this.axisX = new AxisTracker();
    this.axisY = new AxisTracker();

    // Time-based sliding window (~90 ms) for fallback stillness & lift checks
    this.win = [];
    this.winDuration = 0.09;

    this.calmTime = 0;
    this.flatSettleTime = 0;
    this.wasTilted = false;
    this.wakeSettleTime = 0;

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
    this.lastSource = 'init';
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.onAutoCalibrated !== undefined) this.onAutoCalibrated = opts.onAutoCalibrated;
  }

  // Kept as a no-op hook for backwards compatibility with callers.
  updateOrientation() {}

  onWake(settleSec = 0.35) {
    this.wakeSettleTime = Math.max(this.wakeSettleTime, settleSec);
    this.win.length = 0;
    this.resetMotion();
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

    const gMag = Math.hypot(meanAcc.x, meanAcc.y, meanAcc.z);
    if (gMag > 4 && meanAcc.z / gMag < 0.80) {
      this.lastCalibReason = 'tilted';
      return false;
    }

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

    let stdLin = stdAcc;
    if (linSamples.length >= 8) {
      let lx = 0, ly = 0, lz = 0;
      for (const l of linSamples) { lx += l.x; ly += l.y; lz += l.z; }
      const ln = linSamples.length;
      const meanLin = { x: lx / ln, y: ly / ln, z: lz / ln };
      const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
      this.linBias = {
        x: clampBias(meanLin.x),
        y: clampBias(meanLin.y),
        z: clampBias(meanLin.z),
      };
      let vLin = 0;
      for (const l of linSamples) {
        vLin += (l.x - meanLin.x) ** 2 + (l.y - meanLin.y) ** 2;
      }
      stdLin = Math.sqrt(vLin / ln);
    }

    if (rotSamples.length > 0) {
      let rx = 0, ry = 0, rz = 0;
      for (const r of rotSamples) { rx += r.x; ry += r.y; rz += r.z; }
      const rn = rotSamples.length;
      this.gyroBias = { x: rx / rn, y: ry / rn, z: rz / rn };
    }

    this.accThreshold = Math.max(0.13, Math.min(0.28, stdLin * 3.0 + 0.12));
    this.quietFloor = Math.max(0.05, Math.min(0.12, stdLin * 1.5 + 0.04));
    this.spreadQuiet = Math.max(0.12, Math.min(0.36, stdAcc * 4.0 + 0.08));
    this.rotThreshold = Math.max(0.05, Math.min(0.18, stdLin * 0.9 + 0.05));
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
    this.axisX.reset();
    this.axisY.reset();
    this.calmTime = 0;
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
      this.onWake(0.35);
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0, source: 'wake' };
    }
    this.time += dt * 1000;

    const rot = typeof rotInput === 'number'
      ? { x: 0, y: 0, z: rotInput }
      : { x: rotInput?.x || 0, y: rotInput?.y || 0, z: rotInput?.z || 0 };

    const hasRawGrav = accWithGravity && accWithGravity.z != null;
    const rawZ = hasRawGrav ? accWithGravity.z : 9.81;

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

    // Detect live OS linear acceleration (even if quantized to 0.0 at rest on Chrome).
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
        if (this.seenNonZeroLin && gDiffMag > 6.5 && gDiffMag < 13.5) {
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
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0, source: 'calib' };
    }

    const win = this._pushWindow(dt, acc.x, acc.y, acc.z);

    if (!this.gravityEst) {
      this.gravityEst = { ...acc };
      this.gyroBias = { ...rot };
      if (osLin) {
        const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
        this.linBias = { x: clampBias(osLin.x), y: clampBias(osLin.y), z: clampBias(osLin.z) };
      }
      this.needsAutoCalib = true;
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY, source: 'init' };
    }

    if (this.wakeSettleTime > 0) {
      this.wakeSettleTime -= dt;
      this.resetMotion();
      if (win.len >= 4 && win.spreadXY < 0.35) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        if (osLin) {
          const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
          this.linBias.x = clampBias(osLin.x);
          this.linBias.y = clampBias(osLin.y);
          this.linBias.z = clampBias(osLin.z);
        }
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY, source: 'wake' };
    }

    // Posture guard: pause automatically if the phone is lifted or held tilted (> ~36 deg).
    const gVec = osLin
      ? { x: acc.x - osLin.x, y: acc.y - osLin.y, z: acc.z - osLin.z }
      : acc;
    const gMag = Math.hypot(gVec.x, gVec.y, gVec.z) || 1;
    if (gVec.z / gMag < 0.80) {
      this.wasTilted = true;
      this.flatSettleTime = 0;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY, source: 'tilt' };
    }

    if (this.wasTilted) {
      this.flatSettleTime += dt;
      this.resetMotion();
      if (this.flatSettleTime >= 0.18 && win.spreadXY < 0.35 && win.spreadZ < 0.5) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        if (osLin) {
          const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
          this.linBias = { x: clampBias(osLin.x), y: clampBias(osLin.y), z: clampBias(osLin.z) };
        }
        this.wasTilted = false;
        this.needsAutoCalib = true;
        this.autoCalibAcc.length = 0;
        this.autoCalibLin.length = 0;
        this.autoCalibRot.length = 0;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY, source: 'settle' };
    }

    if (this.time < this.suppressUntil) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY, source: 'hold' };
    }

    const cleanRot = {
      x: rot.x - this.gyroBias.x,
      y: rot.y - this.gyroBias.y,
      z: rot.z - this.gyroBias.z,
    };
    const rotXY = Math.hypot(cleanRot.x, cleanRot.y);
    const rotMag = Math.hypot(rotXY, cleanRot.z);

    let lin;
    if (osLin) {
      this.lastSource = 'lin';
      lin = {
        x: osLin.x - this.linBias.x,
        y: osLin.y - this.linBias.y,
        z: osLin.z - this.linBias.z,
      };
    } else {
      this.lastSource = 'grav';
      lin = {
        x: acc.x - this.gravityEst.x,
        y: acc.y - this.gravityEst.y,
        z: acc.z - this.gravityEst.z,
      };
    }
    const dyn = Math.hypot(lin.x, lin.y);

    // Lift-off / pick-up / hard table slam guard (Z spike or rapid tip).
    if (Math.abs(lin.z) > 1.8 || win.spreadZ > 2.2 || rotXY > 0.90) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 160);
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY, source: 'lift' };
    }

    // Offset-immune stillness tracking to silently update bias & gravity at rest.
    const rawCalm = win.len >= 4 && win.spreadXY < this.spreadQuiet && rotMag < 0.16;
    if (rawCalm) {
      this.calmTime += dt;
      if (this.calmTime > 0.18) {
        this.axisX.reset();
        this.axisY.reset();

        const gErr = Math.hypot(win.meanX - this.gravityEst.x, win.meanY - this.gravityEst.y, win.meanZ - this.gravityEst.z);
        const gRate = gErr > 0.20 ? 0.35 : Math.min(1, dt * 3.0);
        this.gravityEst.x += (win.meanX - this.gravityEst.x) * gRate;
        this.gravityEst.y += (win.meanY - this.gravityEst.y) * gRate;
        this.gravityEst.z += (win.meanZ - this.gravityEst.z) * gRate;

        if (osLin) {
          const bRate = Math.min(1, dt * 3.0);
          const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
          this.linBias.x = clampBias(this.linBias.x + (osLin.x - this.linBias.x) * bRate);
          this.linBias.y = clampBias(this.linBias.y + (osLin.y - this.linBias.y) * bRate);
          this.linBias.z = clampBias(this.linBias.z + (osLin.z - this.linBias.z) * bRate);
        }

        const rRate = Math.min(1, dt * 2.0);
        this.gyroBias.x += cleanRot.x * rRate;
        this.gyroBias.y += cleanRot.y * rRate;
        this.gyroBias.z += cleanRot.z * rRate;

        if (this.needsAutoCalib) {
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
        return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY, source: this.lastSource };
      }
    } else {
      this.calmTime = 0;
    }

    // Independent X & Y tracking with strict zero-crossing + brake-tail absorption.
    // Only let the stronger axis begin a new move so cross-axis leakage cannot
    // pull a straight slide sideways.
    const aMag = Math.hypot(lin.x, lin.y);
    const domX = Math.abs(lin.x) >= 0.55 * aMag;
    const domY = Math.abs(lin.y) >= 0.55 * aMag;
    const vx = this.axisX.step(lin.x, dt, this.accThreshold, this.quietFloor, domX);
    const vy = this.axisY.step(lin.y, dt, this.accThreshold, this.quietFloor, domY);

    const speed = Math.hypot(vx, vy);
    if (speed < 1e-4) {
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY, source: this.lastSource };
    }

    // Calibrated speed curve: steady control on small nudges, brisk reach on slides.
    const gain = 1.0 + 1.35 * Math.min(1, speed / 0.14);
    let dx = vx * dt * this.sensitivity * gain * (this.invertX ? -1 : 1);
    let dy = -vy * dt * this.sensitivity * gain * (this.invertY ? -1 : 1);

    const maxFramePx = Math.max(60, Math.min(260, 4.8 * dt * 1000));
    dx = Math.max(-maxFramePx, Math.min(maxFramePx, dx));
    dy = Math.max(-maxFramePx, Math.min(maxFramePx, dy));

    const active = Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02;
    return { dx, dy, active, dyn, spread: win.spreadXY, source: this.lastSource };
  }
}
