// Smooth 60Hz Browser Table-Mouse Sensor Fusion
// Combines stationary 3D gravity calibration (cancels camera-bump tilt),
// automatic iOS/Android axis sign normalization, lift-off detection,
// zero-crossing anti-rebound braking, ZUPT, and EMA output smoothing.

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

class OrThreshold {
  constructor(dropoff, accThresh, rotThresh) {
    this.dropoff = Math.max(1, dropoff);
    this.accThresh = accThresh;
    this.rotThresh = rotThresh;
    this.lastActive = this.dropoff + 1;
  }
  active(acc, rot) {
    if (acc > this.accThresh || rot > this.rotThresh) this.lastActive = 0;
    else this.lastActive++;
    return this.lastActive <= this.dropoff;
  }
  reset() {
    this.lastActive = this.dropoff + 1;
  }
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 16000;
    this.accThreshold = opts.accThreshold ?? 0.18;
    this.rotThreshold = opts.rotThreshold ?? 0.07;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;

    this.activeThreshold = new OrThreshold(3, this.accThreshold, this.rotThreshold);
    this.gravityCurrent = null;
    this.gyroBiasZ = 0;

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;
    this.lastActive = false;

    this.calibrating = false;
    this.calibStartTs = 0;
    this.calibRawGrav = [];
    this.calibRawRot = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.14), 0.55);
      this.activeThreshold.accThresh = this.accThreshold;
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.05), 0.30);
      this.activeThreshold.rotThresh = this.rotThreshold;
    }
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibStartTs = performance.now();
    this.calibRawGrav = [];
    this.calibRawRot = [];
    this.gravityCurrent = null;
    this.gyroBiasZ = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        if (this.calibRawGrav.length >= 6) {
          let sx = 0, sy = 0, sz = 0, sr = 0;
          for (const g of this.calibRawGrav) {
            sx += g.x;
            sy += g.y;
            sz += g.z;
          }
          for (const r of this.calibRawRot) sr += r;
          const n = this.calibRawGrav.length;
          const meanG = { x: sx / n, y: sy / n, z: sz / n };
          const meanR = sr / this.calibRawRot.length;
          this.gravityCurrent = meanG;
          this.gyroBiasZ = meanR;

          const accNoise = this.calibRawGrav.map((g) => Math.hypot(g.x - meanG.x, g.y - meanG.y));
          const rotNoise = this.calibRawRot.map((r) => Math.abs(r - meanR));
          accNoise.sort((a, b) => a - b);
          rotNoise.sort((a, b) => a - b);
          const idx = Math.min(accNoise.length - 1, Math.floor(accNoise.length * 0.95));

          this.accThreshold = Math.max(0.18, Math.min(0.55, accNoise[idx] * 1.8 + 0.04));
          this.rotThreshold = Math.max(0.06, Math.min(0.30, rotNoise[idx] * 1.8 + 0.02));
          this.activeThreshold.accThresh = this.accThreshold;
          this.activeThreshold.rotThresh = this.rotThreshold;
        }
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
    this.activeThreshold.reset();
    this.lastActive = false;
  }

  process(dt, accWithGravity, rotZ, _linearAcc = null) {
    if (dt <= 0 || dt > 0.08) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Auto-detect iOS Safari (negative Z when flat screen-up) vs Android Chrome (positive Z)
    const iosSign = accWithGravity.z < -4.0 ? -1 : 1;
    const axG = accWithGravity.x * iosSign;
    const ayG = accWithGravity.y * iosSign;
    const azG = accWithGravity.z * iosSign;

    if (this.calibrating) {
      // Wait 450ms for tap vibration to settle, then record stationary samples
      if (performance.now() - this.calibStartTs > 450) {
        this.calibRawGrav.push({ x: axG, y: ayG, z: azG });
        this.calibRawRot.push(rotZ);
      }
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    if (!this.gravityCurrent) {
      this.gravityCurrent = { x: axG, y: ayG, z: azG };
      this.gyroBiasZ = rotZ;
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Lift-off guard: if the phone is lifted/tilted sharply off the desk, pause tracking
    if (Math.abs(azG - this.gravityCurrent.z) > 2.0) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const linearX = axG - this.gravityCurrent.x;
    const linearY = ayG - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);
    const cleanRotZ = rotZ - this.gyroBiasZ;
    const absRotZ = Math.abs(cleanRotZ);

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (!active) {
      if (this.lastActive) this.resetMotion();
      // Gently adapt gravity & gyro bias while resting calmly on the desk
      if (dynamicAcc < this.accThreshold * 0.75 && absRotZ < this.rotThreshold * 0.75) {
        this.gravityCurrent.x += (axG - this.gravityCurrent.x) * 0.05;
        this.gravityCurrent.y += (ayG - this.gravityCurrent.y) * 0.05;
        this.gravityCurrent.z += (azG - this.gravityCurrent.z) * 0.05;
        this.gyroBiasZ += (rotZ - this.gyroBiasZ) * 0.05;
      }
      this.lastActive = false;
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc };
    }

    // Remove quiet floor from active acceleration so micro-tremor never integrates into drift
    const floor = this.accThreshold * 0.45;
    const effX = Math.abs(linearX) > floor ? Math.sign(linearX) * (Math.abs(linearX) - floor) : 0;
    const effY = Math.abs(linearY) > floor ? Math.sign(linearY) * (Math.abs(linearY) - floor) : 0;

    // Counter-rotate velocity by yaw delta
    const angle = -cleanRotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    // Gentle damping + anti-rebound zero-crossing clamp
    const damp = dynamicAcc < this.accThreshold ? 0.65 : 0.90;
    const dampedVx = rotVx * damp;
    const dampedVy = rotVy * damp;

    const dv = this.velTrap.step(dt, { x: effX, y: effY });
    let nextVx = dampedVx + dv.x;
    let nextVy = dampedVy + dv.y;

    if (dampedVx !== 0 && nextVx !== 0 && Math.sign(nextVx) !== Math.sign(dampedVx) && dynamicAcc < this.accThreshold * 1.5) {
      nextVx = 0;
    }
    if (dampedVy !== 0 && nextVy !== 0 && Math.sign(nextVy) !== Math.sign(dampedVy) && dynamicAcc < this.accThreshold * 1.5) {
      nextVy = 0;
    }

    this.velocity.x = Math.max(-2.5, Math.min(2.5, nextVx));
    this.velocity.y = Math.max(-2.5, Math.min(2.5, nextVy));

    const dist = this.distTrap.step(dt, this.velocity);
    const rawDx = dist.x * this.sensitivity * (this.invertX ? -1 : 1);
    const rawDy = -dist.y * this.sensitivity * (this.invertY ? -1 : 1);

    // EMA low-pass filter smooths 60Hz MEMS tremor without sluggishness
    const alpha = 0.52;
    this.smoothDx = Math.max(-90, Math.min(90, alpha * rawDx + (1 - alpha) * this.smoothDx));
    this.smoothDy = Math.max(-90, Math.min(90, alpha * rawDy + (1 - alpha) * this.smoothDy));

    this.lastActive = true;
    return { dx: this.smoothDx, dy: this.smoothDy, active: true, dyn: dynamicAcc };
  }
}
