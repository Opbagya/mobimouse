// Desk-mouse calibration & motion fusion — rewritten from first principles.
//
// References:
//  • Freescale/NXP AN3397 ("Implementing Positioning Algorithms Using Accelerometers"):
//    zero-g offset calibration, mechanical discrimination window, trapezoidal integration,
//    and movement-end check.
//  • W3C Device Orientation & Motion spec (Z-X'-Y'' Tait-Bryan angles):
//    uses the phone's built-in 9-axis/6-axis orientation (`deviceorientation` beta/gamma/alpha,
//    the same fusion powering the phone's compass/level) to compute the exact live 3D gravity
//    vector — NOT to move the cursor by tilting, but to subtract gravity cleanly even on a
//    sloped desk, camera bump, or soft surface (bed/fabric) that tilts as you press it.
//  • Casiez et al., CHI 2012 ("1€ Filter"): speed-adaptive velocity smoothing.

class OneEuroFilter {
  constructor(minCutoff = 3.4, beta = 9.0, derivateCutoff = 1.2) {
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

// Conservative fusion between two linear-acceleration estimates (OS linear accel and
// orientation-compensated raw accel). If one lags behind a surface tilt and leaks
// gravity while the other stays quiet, pick the cleaner/smaller-bias component.
function fuseAxis(a, b) {
  if (a * b <= 0) {
    // Disagreeing signs: one is likely a gravity-filter lag artifact.
    return Math.abs(a) < Math.abs(b) ? a * 0.5 : b * 0.5;
  }
  const absA = Math.abs(a);
  const absB = Math.abs(b);
  if (absA > absB * 2.2) return b;
  if (absB > absA * 2.2) return a;
  return 0.5 * (a + b);
}

// Wrap angle delta into (-PI, PI]
function wrapRad(a) {
  let d = a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 16500;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    this.accSign = opts.accSign ?? defaultPlatformSign();
    this.seenNonZeroLin = false;
    this.usingOsLinear = false;
    this.usingOrientation = false;

    // Live orientation from DeviceOrientationEvent (compass/level sensor fusion)
    this.oriUp = null;        // unit Earth-up vector in device frame
    this.oriAlpha = null;     // compass/yaw angle in radians
    this.prevOriAlpha = null;
    this.oriTs = 0;
    this.oriVerified = false;

    // Per-axis calibrated offsets & noise thresholds (no cramped ±0.25 cap!)
    this.gMag = 9.80665;
    this.gravityEst = null;
    this.accOffset = { x: 0, y: 0, z: 0 };
    this.linBias = { x: 0, y: 0, z: 0 };
    this.gyroBias = { x: 0, y: 0, z: 0 };

    this.accThresholdX = 0.12;
    this.accThresholdY = 0.12;
    this.accThreshold = 0.12;
    this.spreadQuiet = 0.14;
    this.rotThreshold = 0.08;
    this.noise = 0.03;

    // Motion integrator state
    this.velocity = { x: 0, y: 0 };
    this.prevAcc = { x: 0, y: 0 };
    this.peakSpeed = 0;
    this.movingLatch = false;
    this.brakeHoldTime = 0;
    this.brakeDir = { x: 0, y: 0 };

    // Time-based sliding window (~90 ms) for offset-immune stillness detection
    this.win = [];
    this.winDuration = 0.09;

    this.quietTime = 0;
    this.flatBiasTime = 0;
    this.stopTime = 0;
    this.flatSettleTime = 0;
    this.wasTilted = false;
    this.wakeSettleTime = 0;

    this.needsAutoCalib = true;
    this.hasAutoCalibratedOnce = false;
    this.autoCalibAcc = [];
    this.autoCalibLin = [];
    this.autoCalibOri = [];
    this.autoCalibRot = [];

    this.calibrating = false;
    this.lastCalibOk = true;
    this.lastCalibReason = '';
    this.calibDuration = 0;
    this.calibElapsed = 0;
    this.calibAccSamples = [];
    this.calibLinSamples = [];
    this.calibOriSamples = [];
    this.calibRotSamples = [];

    this.suppressUntil = 0;
    this.time = 0;
    this.lastSource = 'init';

    this.filterX = new OneEuroFilter();
    this.filterY = new OneEuroFilter();
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.onAutoCalibrated !== undefined) this.onAutoCalibrated = opts.onAutoCalibrated;
  }

  // Feed live 3D orientation (alpha, beta, gamma in degrees) from DeviceOrientationEvent.
  // Used strictly to know Earth's vertical gravity vector and flat yaw rotation —
  // never to move the cursor by tilting.
  updateOrientation(alphaDeg, betaDeg, gammaDeg) {
    if (betaDeg == null || gammaDeg == null) return;
    const toRad = Math.PI / 180;
    const b = betaDeg * toRad;
    const g = gammaDeg * toRad;
    const cb = Math.cos(b);
    const sb = Math.sin(b);
    const cg = Math.cos(g);
    const sg = Math.sin(g);

    // 3rd row of W3C Z-X'-Y'' rotation matrix = Earth-up unit vector in device frame
    this.oriUp = {
      x: -cb * sg,
      y: sb,
      z: cb * cg,
    };
    if (alphaDeg != null && Number.isFinite(alphaDeg)) {
      this.oriAlpha = alphaDeg * toRad;
    }
    this.oriTs = this.time;
  }

  // Call when screen wakes up / app returns to foreground so Android's sensor
  // startup transient never flings the cursor into a corner.
  onWake(settleSec = 0.35) {
    this.wakeSettleTime = Math.max(this.wakeSettleTime, settleSec);
    this.win.length = 0;
    this.prevOriAlpha = this.oriAlpha;
    this.resetMotion();
  }

  suppressMotion(durationMs = 80, reanchor = false) {
    this.suppressUntil = Math.max(this.suppressUntil, this.time + durationMs);
    this.resetMotion();
    if (reanchor) {
      this.needsAutoCalib = true;
      this.autoCalibAcc.length = 0;
      this.autoCalibLin.length = 0;
      this.autoCalibOri.length = 0;
      this.autoCalibRot.length = 0;
    }
  }

  _thresholds() {
    return { accThreshold: this.accThreshold, rotThreshold: this.rotThreshold };
  }

  _applyCalibration(accSamples, linSamples, oriSamples, rotSamples) {
    const n = accSamples.length;
    if (n < 8) {
      this.lastCalibReason = 'no-data';
      return false;
    }

    let sx = 0, sy = 0, sz = 0;
    for (const g of accSamples) { sx += g.x; sy += g.y; sz += g.z; }
    const meanAcc = { x: sx / n, y: sy / n, z: sz / n };

    const gMag = Math.hypot(meanAcc.x, meanAcc.y, meanAcc.z);
    if (gMag > 4 && meanAcc.z / gMag < 0.82) {
      this.lastCalibReason = 'tilted';
      return false;
    }

    let varX = 0, varY = 0, varZ = 0;
    for (const g of accSamples) {
      varX += (g.x - meanAcc.x) ** 2;
      varY += (g.y - meanAcc.y) ** 2;
      varZ += (g.z - meanAcc.z) ** 2;
    }
    const stdAcc = Math.sqrt((varX + varY + varZ) / n);
    if (stdAcc > 0.45) {
      this.lastCalibReason = 'moving';
      return false;
    }

    this.gravityEst = meanAcc;
    if (gMag > 7.5 && gMag < 12.0) this.gMag = gMag;

    // Verify orientation sensor agreement with resting gravity & learn MEMS factory offset.
    if (oriSamples.length >= 8 && gMag > 4) {
      let ox = 0, oy = 0, oz = 0;
      for (const u of oriSamples) { ox += u.x; oy += u.y; oz += u.z; }
      const on = oriSamples.length;
      const uLen = Math.hypot(ox / on, oy / on, oz / on) || 1;
      const meanOri = { x: (ox / on) / uLen, y: (oy / on) / uLen, z: (oz / on) / uLen };
      const dot = (meanAcc.x * meanOri.x + meanAcc.y * meanOri.y + meanAcc.z * meanOri.z) / gMag;
      if (dot > 0.97) {
        this.oriVerified = true;
        this.accOffset = {
          x: meanAcc.x - meanOri.x * this.gMag,
          y: meanAcc.y - meanOri.y * this.gMag,
          z: meanAcc.z - meanOri.z * this.gMag,
        };
      } else {
        this.oriVerified = false;
      }
    }

    // Learn full resting linear-acceleration bias (wide ±2.5 m/s^2 bound so factory
    // MEMS offsets on Android are 100% removed instead of leaking past ±0.25).
    let stdX = Math.sqrt(varX / n);
    let stdY = Math.sqrt(varY / n);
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
      let lvX = 0, lvY = 0;
      for (const l of linSamples) {
        lvX += (l.x - meanLin.x) ** 2;
        lvY += (l.y - meanLin.y) ** 2;
      }
      stdX = Math.sqrt(lvX / ln);
      stdY = Math.sqrt(lvY / ln);
    }

    if (rotSamples.length > 0) {
      let rx = 0, ry = 0, rz = 0;
      for (const r of rotSamples) { rx += r.x; ry += r.y; rz += r.z; }
      const rn = rotSamples.length;
      this.gyroBias = { x: rx / rn, y: ry / rn, z: rz / rn };
    }

    const stdNoise = Math.hypot(stdX, stdY);
    this.noise = Math.max(0.02, stdNoise);
    this.accThresholdX = Math.max(0.095, Math.min(0.28, stdX * 3.2 + 0.055));
    this.accThresholdY = Math.max(0.095, Math.min(0.28, stdY * 3.2 + 0.055));
    this.accThreshold = Math.max(this.accThresholdX, this.accThresholdY);
    this.spreadQuiet = Math.max(0.12, Math.min(0.36, stdAcc * 4.0 + 0.075));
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
    this.calibOriSamples = [];
    this.calibRotSamples = [];
    this.needsAutoCalib = false;
    this.autoCalibAcc.length = 0;
    this.autoCalibLin.length = 0;
    this.autoCalibOri.length = 0;
    this.autoCalibRot.length = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        if (!this.calibrating) {
          return resolve({ ok: this.lastCalibOk, reason: this.lastCalibReason, ...this._thresholds() });
        }
        this.calibrating = false;
        const ok = this._applyCalibration(
          this.calibAccSamples,
          this.calibLinSamples,
          this.calibOriSamples,
          this.calibRotSamples
        );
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
    // Pause/sleep gap: settle cleanly so Android sensor wake-up transient never
    // flings the cursor into a corner.
    if (!(dt > 0) || dt > 0.12) {
      this.onWake(0.35);
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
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

    // Detect live OS 6-axis linear acceleration.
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

    // Orientation sensor is fresh if updated within the last 250 ms.
    const oriFresh = this.oriUp !== null && (this.time - this.oriTs) < 250;
    this.usingOrientation = oriFresh && this.oriVerified;

    if (this.calibrating) {
      if (this.calibElapsed >= 250) {
        this.calibAccSamples.push(acc);
        if (osLin) this.calibLinSamples.push(osLin);
        if (oriFresh) this.calibOriSamples.push({ ...this.oriUp });
        this.calibRotSamples.push(rot);
      }
      this.calibElapsed += dt * 1000;
      if (this.calibElapsed >= this.calibDuration) {
        this.calibrating = false;
        this.lastCalibOk = this._applyCalibration(
          this.calibAccSamples,
          this.calibLinSamples,
          this.calibOriSamples,
          this.calibRotSamples
        );
        if (this.lastCalibOk) this.hasAutoCalibratedOnce = true;
        else this.needsAutoCalib = true;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }

    const win = this._pushWindow(dt, acc.x, acc.y, acc.z);

    // First sample or post-wake settle: re-anchor offsets cleanly without moving cursor.
    if (!this.gravityEst) {
      this.gravityEst = { ...acc };
      this.gyroBias = { ...rot };
      if (osLin) {
        const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
        this.linBias = { x: clampBias(osLin.x), y: clampBias(osLin.y), z: clampBias(osLin.z) };
      }
      this.prevOriAlpha = this.oriAlpha;
      this.needsAutoCalib = true;
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.wakeSettleTime > 0) {
      this.wakeSettleTime -= dt;
      this.resetMotion();
      this.prevOriAlpha = this.oriAlpha;
      if (win.len >= 4 && win.spreadXY < 0.35) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        if (osLin) {
          const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
          this.linBias.x = clampBias(osLin.x);
          this.linBias.y = clampBias(osLin.y);
          this.linBias.z = clampBias(osLin.z);
        }
        if (oriFresh) {
          this.accOffset = {
            x: win.meanX - this.oriUp.x * this.gMag,
            y: win.meanY - this.oriUp.y * this.gMag,
            z: win.meanZ - this.oriUp.z * this.gMag,
          };
        }
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    // Live 3D Earth-up unit vector for posture guard & vertical bounce projection.
    let upVec;
    if (this.usingOrientation) {
      upVec = this.oriUp;
    } else if (osLin) {
      const gx = acc.x - osLin.x, gy = acc.y - osLin.y, gz = acc.z - osLin.z;
      const gm = Math.hypot(gx, gy, gz) || 1;
      upVec = { x: gx / gm, y: gy / gm, z: gz / gm };
    } else {
      const am = Math.hypot(acc.x, acc.y, acc.z) || 1;
      upVec = { x: acc.x / am, y: acc.y / am, z: acc.z / am };
    }

    // Posture guard: pause when picked up / tilted in hand (> ~35 deg).
    // Allows up to ~35 deg so sloped desks and soft beds still work smoothly.
    if (upVec.z < 0.82) {
      this.wasTilted = true;
      this.flatSettleTime = 0;
      this.prevOriAlpha = this.oriAlpha;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.wasTilted) {
      this.flatSettleTime += dt;
      this.resetMotion();
      this.prevOriAlpha = this.oriAlpha;
      if (this.flatSettleTime >= 0.16 && win.spreadXY < 0.35 && win.spreadZ < 0.5) {
        this.gravityEst = { x: win.meanX, y: win.meanY, z: win.meanZ };
        if (osLin) {
          const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
          this.linBias = { x: clampBias(osLin.x), y: clampBias(osLin.y), z: clampBias(osLin.z) };
        }
        if (oriFresh) {
          this.accOffset = {
            x: win.meanX - this.oriUp.x * this.gMag,
            y: win.meanY - this.oriUp.y * this.gMag,
            z: win.meanZ - this.oriUp.z * this.gMag,
          };
        }
        this.wasTilted = false;
        this.needsAutoCalib = true;
        this.autoCalibAcc.length = 0;
        this.autoCalibLin.length = 0;
        this.autoCalibOri.length = 0;
        this.autoCalibRot.length = 0;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: win.spreadXY };
    }

    if (this.time < this.suppressUntil) {
      this.prevOriAlpha = this.oriAlpha;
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

    // Compute gravity-free 3D linear acceleration:
    //  • linOs:  from OS linear acceleration minus calibrated resting bias.
    //  • linOri: from raw acceleration minus compass/orientation 3D gravity minus factory offset.
    //  • If both are available, fuse conservatively so a tilt-lag leak in either sensor
    //    cannot pull the cursor toward a corner.
    let lin3;
    const linOs = osLin
      ? {
          x: osLin.x - this.linBias.x,
          y: osLin.y - this.linBias.y,
          z: osLin.z - this.linBias.z,
        }
      : null;

    const linOri = this.usingOrientation
      ? {
          x: acc.x - this.oriUp.x * this.gMag - this.accOffset.x,
          y: acc.y - this.oriUp.y * this.gMag - this.accOffset.y,
          z: acc.z - this.oriUp.z * this.gMag - this.accOffset.z,
        }
      : null;

    if (linOs && linOri) {
      this.lastSource = 'ori+lin';
      lin3 = {
        x: fuseAxis(linOs.x, linOri.x),
        y: fuseAxis(linOs.y, linOri.y),
        z: 0.5 * (linOs.z + linOri.z),
      };
    } else if (linOri) {
      this.lastSource = 'ori';
      lin3 = linOri;
    } else if (linOs) {
      this.lastSource = 'lin';
      lin3 = linOs;
    } else {
      this.lastSource = 'grav';
      lin3 = {
        x: acc.x - this.gravityEst.x,
        y: acc.y - this.gravityEst.y,
        z: acc.z - this.gravityEst.z,
      };
    }

    // Project linear acceleration onto the horizontal Earth plane:
    // Removes vertical bed/mattress bounce when pressing down on a sloped surface
    // so vertical pressure never projects into horizontal X/Y corner drift.
    const linVert = lin3.x * upVec.x + lin3.y * upVec.y + lin3.z * upVec.z;
    const lin = {
      x: lin3.x - linVert * upVec.x,
      y: lin3.y - linVert * upVec.y,
      z: linVert,
    };
    const dyn = Math.hypot(lin.x, lin.y);

    // Vertical lift / slam guard.
    if (Math.abs(lin.z) > 2.3 || win.spreadZ > 2.5) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 130);
      this.prevOriAlpha = this.oriAlpha;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Strong edge-tip guard (only rejects real tipping, never normal sliding).
    if (rotXY > 0.95) {
      this.suppressUntil = Math.max(this.suppressUntil, this.time + 80);
      this.prevOriAlpha = this.oriAlpha;
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speedNow = Math.hypot(this.velocity.x, this.velocity.y);

    // Offset-immune SHOE-style stillness detector (AN3397 movement-end check):
    // Checks acceleration variation + gyro rate, completely immune to steady tilt.
    const rawCalm = win.len >= 4 && win.spreadXY < this.spreadQuiet && rotXY < 0.15 && Math.abs(rotZ) < Math.max(0.10, this.rotThreshold * 1.4);
    const linCalm = Math.abs(lin.x) < this.accThresholdX * 1.25 && Math.abs(lin.y) < this.accThresholdY * 1.25;
    const hardStop = rawCalm && linCalm && speedNow < 0.04;

    this.stopTime = hardStop ? this.stopTime + dt : 0;
    this.quietTime = (rawCalm && linCalm) ? this.quietTime + dt : 0;
    this.flatBiasTime = rawCalm ? this.flatBiasTime + dt : 0;

    // Zero-Velocity Update:
    //  • 50 ms clean stop / 110 ms quiet → zero velocity & re-center resting offsets.
    //  • 220 ms flat variation failsafe → catches any sudden surface slope or sensor
    //    bias shift immediately so the cursor can never drift into a corner.
    if (this.stopTime > 0.05 || this.quietTime > 0.11 || this.flatBiasTime > 0.22) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.prevAcc.x = 0;
      this.prevAcc.y = 0;
      this.peakSpeed = 0;
      this.movingLatch = false;
      this.brakeHoldTime = 0;
      this.brakeDir.x = 0;
      this.brakeDir.y = 0;
      this.prevOriAlpha = this.oriAlpha;

      const gErr = Math.hypot(win.meanX - this.gravityEst.x, win.meanY - this.gravityEst.y, win.meanZ - this.gravityEst.z);
      const gRate = gErr > 0.20 ? 0.35 : Math.min(1, dt * 3.0);
      this.gravityEst.x += (win.meanX - this.gravityEst.x) * gRate;
      this.gravityEst.y += (win.meanY - this.gravityEst.y) * gRate;
      this.gravityEst.z += (win.meanZ - this.gravityEst.z) * gRate;

      if (osLin) {
        const bErr = Math.hypot(osLin.x - this.linBias.x, osLin.y - this.linBias.y);
        const bRate = bErr > 0.18 ? 0.35 : Math.min(1, dt * 3.0);
        const clampBias = (v) => Math.max(-2.5, Math.min(2.5, v));
        this.linBias.x = clampBias(this.linBias.x + (osLin.x - this.linBias.x) * bRate);
        this.linBias.y = clampBias(this.linBias.y + (osLin.y - this.linBias.y) * bRate);
        this.linBias.z = clampBias(this.linBias.z + (osLin.z - this.linBias.z) * bRate);
      }

      if (oriFresh) {
        const meanMag = Math.hypot(win.meanX, win.meanY, win.meanZ);
        if (meanMag > 7.5 && meanMag < 12.0) {
          this.gMag += (meanMag - this.gMag) * Math.min(1, dt * 1.5);
          const dot = (win.meanX * this.oriUp.x + win.meanY * this.oriUp.y + win.meanZ * this.oriUp.z) / meanMag;
          if (dot > 0.97) {
            this.oriVerified = true;
            const targetOx = win.meanX - this.oriUp.x * this.gMag;
            const targetOy = win.meanY - this.oriUp.y * this.gMag;
            const targetOz = win.meanZ - this.oriUp.z * this.gMag;
            const oRate = Math.min(1, dt * 3.0);
            this.accOffset.x += (targetOx - this.accOffset.x) * oRate;
            this.accOffset.y += (targetOy - this.accOffset.y) * oRate;
            this.accOffset.z += (targetOz - this.accOffset.z) * oRate;
          }
        }
      }

      const rRate = Math.min(1, dt * 2.0);
      this.gyroBias.x += cleanRot.x * rRate;
      this.gyroBias.y += cleanRot.y * rRate;
      this.gyroBias.z += cleanRot.z * rRate;

      if (this.needsAutoCalib && rotMag < 0.12) {
        this.autoCalibAcc.push(acc);
        if (osLin) this.autoCalibLin.push(osLin);
        if (oriFresh) this.autoCalibOri.push({ ...this.oriUp });
        this.autoCalibRot.push(rot);
        if (this.autoCalibAcc.length >= 20) {
          if (this._applyCalibration(this.autoCalibAcc, this.autoCalibLin, this.autoCalibOri, this.autoCalibRot)) {
            this.hasAutoCalibratedOnce = true;
            this.needsAutoCalib = false;
            if (this.onAutoCalibrated) this.onAutoCalibrated(this._thresholds());
          }
          this.autoCalibAcc.length = 0;
          this.autoCalibLin.length = 0;
          this.autoCalibOri.length = 0;
          this.autoCalibRot.length = 0;
        }
      }

      this.filterX.reset();
      this.filterY.reset();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Directional post-brake hold: absorbs the tail of asymmetric stopping friction
    // along the opposite of our previous travel direction so hard stops stay put
    // instead of rebounding backward, while allowing immediate L-turns.
    if (this.brakeHoldTime > 0) {
      this.brakeHoldTime -= dt;
      const oppose = lin.x * this.brakeDir.x + lin.y * this.brakeDir.y;
      if (dyn < this.accThreshold * 1.15) {
        this.brakeHoldTime = 0;
        this.movingLatch = false;
        this.prevOriAlpha = this.oriAlpha;
        return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
      }
      if (oppose < -this.accThreshold * 0.45) {
        this.prevOriAlpha = this.oriAlpha;
        return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
      }
      this.brakeHoldTime = 0;
    }

    // Room-frame yaw compensation using compass/orientation heading delta when
    // available (drift-free), falling back to gyroscope Z rate.
    let yawDelta = rotZ * dt;
    if (oriFresh && this.oriAlpha !== null && this.prevOriAlpha !== null) {
      const dAlpha = wrapRad(this.oriAlpha - this.prevOriAlpha);
      if (Math.abs(dAlpha) < 0.35) yawDelta = dAlpha;
    }
    this.prevOriAlpha = this.oriAlpha;

    const angle = -yawDelta;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    // AN3397 mechanical discrimination window + hysteresis:
    //  • Idle: require clear motion above noise floor + changing window so resting
    //    surfaces never creep.
    //  • Moving: subtract only the tiny noise floor so braking reaches true zero.
    let ax = 0, ay = 0;
    if (this.movingLatch) {
      const floor = Math.min(0.035, this.noise * 1.1);
      if (dyn > floor) {
        const scale = (dyn - floor) / dyn;
        ax = lin.x * scale;
        ay = lin.y * scale;
      }
    } else if (
      (Math.abs(lin.x) > this.accThresholdX || Math.abs(lin.y) > this.accThresholdY) &&
      rotXY < 0.45 &&
      win.spreadXY > this.spreadQuiet * 0.55
    ) {
      this.movingLatch = true;
      const soft = this.accThreshold * 0.50;
      const scale = Math.max(0, (dyn - soft) / Math.max(dyn, 1e-6));
      ax = lin.x * scale;
      ay = lin.y * scale;
    } else {
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    // Trapezoidal velocity integration.
    const dvx = 0.5 * (this.prevAcc.x + ax) * dt;
    const dvy = 0.5 * (this.prevAcc.y + ay) * dt;
    this.prevAcc.x = ax;
    this.prevAcc.y = ay;

    // Damped velocity decay: preserves real slides while killing slow drift.
    const coasting = dyn < this.accThreshold * 0.7;
    const decay = Math.exp(-dt / (coasting ? 0.32 : 1.1));
    const dampedVx = rotVx * decay;
    const dampedVy = rotVy * decay;
    let nextVx = dampedVx + dvx;
    let nextVy = dampedVy + dvy;

    // 2D zero-crossing anti-rebound: snaps cleanly to rest when braking reaches zero.
    const vOldMag = Math.hypot(dampedVx, dampedVy);
    if (this.peakSpeed > 0.045 && vOldMag > 0.001 && dampedVx * nextVx + dampedVy * nextVy <= 0) {
      this.brakeDir.x = dampedVx / vOldMag;
      this.brakeDir.y = dampedVy / vOldMag;
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.prevAcc.x = 0;
      this.prevAcc.y = 0;
      this.peakSpeed = 0;
      this.movingLatch = false;
      this.brakeHoldTime = 0.095;
      this.filterX.reset();
      this.filterY.reset();
      return { dx: 0, dy: 0, active: false, dyn, spread: win.spreadXY };
    }

    const speed = Math.hypot(nextVx, nextVy);
    if (speed > 2.6) {
      nextVx *= 2.6 / speed;
      nextVy *= 2.6 / speed;
    }
    this.velocity.x = nextVx;
    this.velocity.y = nextVy;
    if (speed > this.peakSpeed) this.peakSpeed = speed;

    // Smooth, responsive 1€ velocity filter + gentle pointer acceleration curve.
    const sx = this.filterX.filter(this.velocity.x, dt);
    const sy = this.filterY.filter(this.velocity.y, dt);
    const sMag = Math.hypot(sx, sy);
    const gain = 0.85 + 0.75 * Math.min(1, sMag / 0.60);

    let dx = sx * dt * this.sensitivity * gain * (this.invertX ? -1 : 1);
    let dy = -sy * dt * this.sensitivity * gain * (this.invertY ? -1 : 1);

    const maxFramePx = Math.max(55, Math.min(240, 4.4 * dt * 1000));
    dx = Math.max(-maxFramePx, Math.min(maxFramePx, dx));
    dy = Math.max(-maxFramePx, Math.min(maxFramePx, dy));

    const active = Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02;
    return { dx, dy, active, dyn, spread: win.spreadXY, source: this.lastSource };
  }
}
