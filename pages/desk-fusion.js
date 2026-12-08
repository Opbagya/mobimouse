// Desk-mouse sensor fusion: turns small table slides into smooth cursor motion.
//
// Why this is built the way it is:
//  • Double-integrating acceleration is the only way to recover *distance*
//    from an accelerometer, and it always drifts. Research on air mice is
//    blunt about it: tiny bias/noise explodes after two integrations
//    (Yun et al., MobiSys 2015; IEEE sensors 2023 on phone MEMS errors).
//  • The practical fix used by hand-tracking systems is a Zero-Velocity
//    Update (ZUPT): whenever the sensor is still, force velocity to exactly
//    zero and re-learn gravity/bias. Short slides then keep their distance
//    without accumulating drift while the phone rests.
//  • The old version also cancelled velocity as soon as acceleration
//    reversed ("anti-rebound"). That makes a slide right followed by a stop
//    produce the same amount of left movement, so the cursor ends where it
//    started. Here negative acceleration is allowed to brake naturally.
//  • The deadzone only gates the start of a slide. Once moving, the full
//    acceleration is integrated so braking reaches zero; otherwise the
//    ignored tail of the deceleration left residual speed and the cursor
//    glided (or reversed) after the phone stopped. No artificial velocity
//    leak for the same reason — the ZUPT handles drift instead.
//  • Velocity goes through a 1€ filter (Casiez et al., CHI 2012), the
//    same adaptive smoothing used by MouseRing (CHI 2024): heavy smoothing
//    for slow, precise motion, low lag for fast flicks. Filtering velocity
//    rather than per-frame pixel deltas prevents event-interval jitter (dt
//    wobble) from distorting the speed estimate, and a gentle pointer
//    acceleration curve (Casiez & Roussel, UIST 2011) keeps small adjustments
//    steady while letting quick slides cross wide screens.

class OneEuroFilter {
  constructor(minCutoff = 2.2, beta = 6.0, derivateCutoff = 1.0) {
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

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 12500;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;
    this.onAutoCalibrated = opts.onAutoCalibrated || null;

    // Noise-dependent thresholds are learned during calibration.
    this.accThreshold = 0.13;   // m/s^2
    this.rotThreshold = 0.07;   // rad/s
    this.noise = 0.04;

    this.gravity = null;
    this.gyroBias = { x: 0, y: 0, z: 0 };
    this.velocity = { x: 0, y: 0 };
    this.movingLatch = false;

    this.quietTime = 0;
    this.stopTime = 0;
    this.needsAutoCalib = true;
    this.hasAutoCalibratedOnce = false;
    this.autoCalibGrav = [];
    this.autoCalibRot = [];

    this.calibrating = false;
    this.lastCalibOk = true;
    this.calibDuration = 0;
    this.calibElapsed = 0;
    this.calibGravSamples = [];
    this.calibRotSamples = [];

    this.suppressUntil = 0;
    this.time = 0;
    this.liftHold = 0;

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
      this.autoCalibGrav.length = 0;
      this.autoCalibRot.length = 0;
    }
  }

  _applyCalibration(gravSamples, rotSamples) {
    const n = gravSamples.length;
    if (n < 8) return false;
    let sx = 0, sy = 0, sz = 0, rx = 0, ry = 0, rz = 0;
    for (const g of gravSamples) { sx += g.x; sy += g.y; sz += g.z; }
    for (const r of rotSamples) { rx += r.x; ry += r.y; rz += r.z; }
    const mean = { x: sx / n, y: sy / n, z: sz / n };
    const rn = rotSamples.length || 1;
    this.gyroBias = { x: rx / rn, y: ry / rn, z: rz / rn };

    // Guard against calibrating while the phone is being carried: a moving
    // calibration would bake acceleration into "gravity" and tilt the cursor.
    let variance = 0;
    for (const g of gravSamples) {
      variance += (g.x - mean.x) ** 2 + (g.y - mean.y) ** 2 + (g.z - mean.z) ** 2;
    }
    const std = Math.sqrt(variance / n);
    if (std > 0.55) return false;

    this.gravity = mean;
    this.noise = Math.max(0.02, std);

    // Thresholds scale with the measured noise: quiet phones get a tighter
    // deadzone (precise control), noisy ones a wider one (no jitter).
    this.accThreshold = Math.max(0.09, Math.min(0.30, std * 3.2 + 0.055));
    this.rotThreshold = Math.max(0.05, Math.min(0.18, std * 0.9 + 0.04));
    return true;
  }

  startCalibration(durationMs = 1200) {
    this.calibrating = true;
    this.lastCalibOk = false;
    this.calibDuration = durationMs;
    this.calibElapsed = 0;
    this.calibGravSamples = [];
    this.calibRotSamples = [];
    this.needsAutoCalib = false;
    this.autoCalibGrav.length = 0;
    this.autoCalibRot.length = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        if (!this.calibrating) {
          return resolve({ ok: this.lastCalibOk, ...this._thresholds() });
        }
        this.calibrating = false;
        const ok = this._applyCalibration(this.calibGravSamples, this.calibRotSamples);
        this.lastCalibOk = ok;
        if (ok) this.hasAutoCalibratedOnce = true;
        else this.needsAutoCalib = true;
        resolve({ ok, ...this._thresholds() });
      }, durationMs);
    });
  }

  _thresholds() {
    return { accThreshold: this.accThreshold, rotThreshold: this.rotThreshold };
  }

  resetMotion() {
    this.velocity = { x: 0, y: 0 };
    this.movingLatch = false;
    this.quietTime = 0;
    this.stopTime = 0;
    this.filterX.reset();
    this.filterY.reset();
  }

  process(dt, accWithGravity, rotInput, linearAcc = null) {
    if (!(dt > 0) || dt > 0.12) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }
    this.time += dt * 1000;

    const rot = typeof rotInput === 'number'
      ? { x: 0, y: 0, z: rotInput }
      : { x: rotInput?.x || 0, y: rotInput?.y || 0, z: rotInput?.z || 0 };

    // iOS reports accelerationIncludingGravity with the opposite sign to
    // Android for the same physical orientation. Normalise both to +1 g up.
    const useRaw = accWithGravity && accWithGravity.z != null;
    const sign = useRaw && accWithGravity.z < -4 ? -1 : 1;
    const acc = {
      x: (useRaw ? (accWithGravity.x ?? 0) : (linearAcc?.x ?? 0)) * sign,
      y: (useRaw ? (accWithGravity.y ?? 0) : (linearAcc?.y ?? 0)) * sign,
      z: (useRaw ? (accWithGravity.z ?? 9.81) : 9.81) * sign,
    };

    if (this.calibrating) {
      // Ignore the first 250 ms after the tap: the finger is still moving.
      if (this.calibDuration - this.calibElapsed < this.calibDuration - 250) {
        this.calibGravSamples.push(acc);
        this.calibRotSamples.push(rot);
      }
      this.calibElapsed += dt * 1000;
      if (this.calibElapsed >= this.calibDuration) {
        this.calibrating = false;
        this.lastCalibOk = this._applyCalibration(this.calibGravSamples, this.calibRotSamples);
        if (this.lastCalibOk) this.hasAutoCalibratedOnce = true;
        else this.needsAutoCalib = true;
      }
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }

    if (!this.gravity) {
      this.gravity = { ...acc };
      this.gyroBias = { ...rot };
      this.needsAutoCalib = true;
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }

    if (this.time < this.suppressUntil) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0, spread: 0 };
    }

    const lin = {
      x: acc.x - this.gravity.x,
      y: acc.y - this.gravity.y,
      z: acc.z - this.gravity.z,
    };
    const dyn = Math.hypot(lin.x, lin.y);
    const cleanRot = {
      x: rot.x - this.gyroBias.x,
      y: rot.y - this.gyroBias.y,
      z: rot.z - this.gyroBias.z,
    };
    const rotXY = Math.hypot(cleanRot.x, cleanRot.y);
    const rotZ = cleanRot.z;

    // The phone was lifted or strongly tilted: the old gravity vector is no
    // longer valid. Stop, then re-learn it once the phone is still again.
    if (Math.abs(acc.z - this.gravity.z) > 1.15 && dyn < 3.5) {
      this.liftHold += dt;
      this.resetMotion();
      if (this.liftHold > 0.35 && rotXY < 0.18) {
        this.gravity = { ...acc };
        this.gyroBias = { ...this.gyroBias, ...rot };
        this.needsAutoCalib = true;
        this.liftHold = 0;
      }
      return { dx: 0, dy: 0, active: false, dyn, spread: 0 };
    }
    this.liftHold = 0;

    const speedNow = Math.hypot(this.velocity.x, this.velocity.y);

    // Two stop detectors feed the Zero-Velocity Update:
    //  • fast — hardly any acceleration AND almost no carried speed: a clean
    //    hand stop, so the cursor snaps still instead of gliding.
    //  • slow — no acceleration at all for ~0.28 s: catches any leftover
    //    estimate from a rough stop, and reconstructs gravity for the next
    //    slide. Constant-velocity coasting cannot be told apart from rest by
    //    an accelerometer, so after this long it is treated as rest.
    const stillEnough = dyn < this.accThreshold && rotXY < 0.14 && Math.abs(rotZ) < this.rotThreshold;
    const hardStop = stillEnough && speedNow < 0.03;
    this.stopTime = hardStop ? this.stopTime + dt : 0;
    this.quietTime = stillEnough ? this.quietTime + dt : 0;

    // Zero-Velocity Update. This is what keeps the cursor from creeping while
    // the phone sits on the desk, and re-learns gravity/bias for the next slide.
    if (this.stopTime > 0.09 || this.quietTime > 0.28) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.movingLatch = false;
      const rate = Math.min(1, dt * 2.0);
      this.gravity.x += (acc.x - this.gravity.x) * rate;
      this.gravity.y += (acc.y - this.gravity.y) * rate;
      this.gravity.z += (acc.z - this.gravity.z) * rate;
      this.gyroBias.x += (cleanRot.x) * rate;
      this.gyroBias.y += (cleanRot.y) * rate;
      this.gyroBias.z += (cleanRot.z) * rate;

      if (this.needsAutoCalib) {
        this.autoCalibGrav.push(acc);
        this.autoCalibRot.push(rot);
        if (this.autoCalibGrav.length >= 20) {
          if (this._applyCalibration(this.autoCalibGrav, this.autoCalibRot)) {
            this.hasAutoCalibratedOnce = true;
            this.needsAutoCalib = false;
            if (this.onAutoCalibrated) this.onAutoCalibrated(this._thresholds());
          }
          this.autoCalibGrav.length = 0;
          this.autoCalibRot.length = 0;
        }
      }
      this.filterX.reset();
      this.filterY.reset();
      return { dx: 0, dy: 0, active: false, dyn, spread: 0 };
    }

    // Keep the cursor direction tied to the room, not the phone: if the user
    // turns the phone mid-slide, rotate the carried velocity the other way.
    const angle = -rotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const vx = this.velocity.x * cos - this.velocity.y * sin;
    const vy = this.velocity.x * sin + this.velocity.y * cos;
    this.velocity.x = vx;
    this.velocity.y = vy;

    // A deadzone stops sensor noise from producing a constant crawl, and the
    // pitch/roll guard stops camera-bump rocking (like tapping a button) from
    // firing a false slide. Once moving, full acceleration is integrated so
    // braking reaches a true zero instead of leaving a residual glide.
    const soft = this.accThreshold * 0.55;
    let ax = 0, ay = 0;
    if (this.movingLatch) {
      ax = lin.x;
      ay = lin.y;
    } else if (dyn > soft && rotXY < 0.28) {
      this.movingLatch = true;
      const scale = (dyn - soft) / dyn;
      ax = lin.x * scale;
      ay = lin.y * scale;
    }

    this.velocity.x += ax * dt;
    this.velocity.y += ay * dt;

    const speed = Math.hypot(this.velocity.x, this.velocity.y);
    if (speed > 2.6) {
      this.velocity.x *= 2.6 / speed;
      this.velocity.y *= 2.6 / speed;
    }

    // Smooth velocity in physical units (m/s) so sensor-interval jitter does
    // not distort the 1€ filter, then apply a gentle speed-adaptive curve
    // (0.72x for fine slow targeting up to ~1.47x for fast cross-screen flicks).
    const sx = this.filterX.filter(this.velocity.x, dt);
    const sy = this.filterY.filter(this.velocity.y, dt);
    const sMag = Math.hypot(sx, sy);
    const gain = 0.72 + 0.75 * Math.min(1, sMag / 0.65);

    let dx = sx * dt * this.sensitivity * gain * (this.invertX ? -1 : 1);
    let dy = -sy * dt * this.sensitivity * gain * (this.invertY ? -1 : 1);

    // Clamp a single bad frame so one spike cannot throw the pointer across the
    // screen. Scaled by dt so slower-reporting phones do not lose distance.
    const maxFramePx = Math.max(40, Math.min(220, 3.6 * dt * 1000));
    dx = Math.max(-maxFramePx, Math.min(maxFramePx, dx));
    dy = Math.max(-maxFramePx, Math.min(maxFramePx, dy));

    const active = Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02;
    return { dx, dy, active, dyn, spread: 0 };
  }
}
