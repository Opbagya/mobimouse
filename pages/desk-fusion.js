// Smooth 60Hz Browser Table-Mouse Sensor Fusion
// Combines stationary 3D gravity calibration, automatic iOS/Android sign normalization,
// anti-rebound velocity braking, ZUPT, and EMA output smoothing.

class WindowAverage {
  constructor(maxLen) {
    this.maxLen = Math.max(1, maxLen);
    this.buf = [];
    this.sum = 0;
  }
  avg(v) {
    this.buf.push(v);
    this.sum += v;
    if (this.buf.length > this.maxLen) this.sum -= this.buf.shift();
    return this.sum / this.buf.length;
  }
  reset() {
    this.buf.length = 0;
    this.sum = 0;
  }
}

class WindowAverage3 {
  constructor(maxLen) {
    this.x = new WindowAverage(maxLen);
    this.y = new WindowAverage(maxLen);
    this.z = new WindowAverage(maxLen);
  }
  avg(v) {
    return { x: this.x.avg(v.x), y: this.y.avg(v.y), z: this.z.avg(v.z) };
  }
  reset() {
    this.x.reset();
    this.y.reset();
    this.z.reset();
  }
}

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
    this.lastActive = this.dropoff;
  }
  active(acc, rot) {
    if (acc > this.accThresh || rot > this.rotThresh) this.lastActive = 0;
    else this.lastActive++;
    return this.lastActive <= this.dropoff;
  }
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 16000;
    this.accThreshold = opts.accThreshold ?? 0.14;
    this.rotThreshold = opts.rotThreshold ?? 0.06;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;

    this.activeThreshold = new OrThreshold(5, this.accThreshold, this.rotThreshold);
    this.gravityInactiveAvg = new WindowAverage3(90);
    this.gravityCurrent = null;
    this.gyroBiasZ = 0;
    this.gyroBiasAvg = new WindowAverage(90);

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;
    this.lastActive = false;

    this.calibrating = false;
    this.calibStartTs = 0;
    this.calibAccSamples = [];
    this.calibRotSamples = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.10), 0.35);
      this.activeThreshold.accThresh = this.accThreshold;
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.04), 0.25);
      this.activeThreshold.rotThresh = this.rotThreshold;
    }
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibStartTs = performance.now();
    this.calibAccSamples = [];
    this.calibRotSamples = [];
    this.gravityInactiveAvg.reset();
    this.gyroBiasAvg.reset();
    this.gravityCurrent = null;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        if (this.calibAccSamples.length > 5) {
          this.calibAccSamples.sort((a, b) => a - b);
          this.calibRotSamples.sort((a, b) => a - b);
          const idx = Math.floor(this.calibAccSamples.length * 0.94);
          const accNoise = Math.max(0.11, Math.min(0.45, this.calibAccSamples[idx] * 1.4));
          const rotNoise = Math.max(0.04, Math.min(0.25, this.calibRotSamples[idx] * 1.4));
          this.accThreshold = accNoise;
          this.rotThreshold = rotNoise;
          this.activeThreshold.accThresh = accNoise;
          this.activeThreshold.rotThresh = rotNoise;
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
    this.lastActive = false;
  }

  process(dt, accWithGravity, rotZ, linearAcc = null) {
    if (dt <= 0 || dt > 0.15) return { dx: 0, dy: 0, active: false, dyn: 0 };

    // Auto-detect iOS Safari (negative Z when flat screen-up) vs Android Chrome (positive Z)
    const iosSign = accWithGravity.z < -4.0 ? -1 : 1;
    const axG = accWithGravity.x * iosSign;
    const ayG = accWithGravity.y * iosSign;
    const azG = accWithGravity.z * iosSign;
    const normAcc = { x: axG, y: ayG, z: azG };

    if (!this.gravityCurrent) {
      this.gravityCurrent = this.gravityInactiveAvg.avg(normAcc);
      this.gyroBiasZ = this.gyroBiasAvg.avg(rotZ);
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const useLinear =
      linearAcc &&
      linearAcc.x != null &&
      linearAcc.y != null &&
      (Math.abs(linearAcc.x) > 0.03 || Math.abs(linearAcc.y) > 0.03);

    const linearX = useLinear ? linearAcc.x * iosSign : axG - this.gravityCurrent.x;
    const linearY = useLinear ? linearAcc.y * iosSign : ayG - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);
    const cleanRotZ = rotZ - this.gyroBiasZ;
    const absRotZ = Math.abs(cleanRotZ);

    if (this.calibrating) {
      this.gravityCurrent = this.gravityInactiveAvg.avg(normAcc);
      this.gyroBiasZ = this.gyroBiasAvg.avg(rotZ);
      // Phase 1 (first 500ms): settle gravity; Phase 2: record clean noise floor
      if (performance.now() - this.calibStartTs > 500) {
        this.calibAccSamples.push(Math.hypot(axG - this.gravityCurrent.x, ayG - this.gravityCurrent.y));
        this.calibRotSamples.push(Math.abs(rotZ - this.gyroBiasZ));
      }
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc };
    }

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (active) {
      if (!this.lastActive) {
        this.gravityInactiveAvg.reset();
        this.gyroBiasAvg.reset();
      }
    } else {
      this.gravityCurrent = this.gravityInactiveAvg.avg(normAcc);
      this.gyroBiasZ = this.gyroBiasAvg.avg(rotZ);
    }

    let dx = 0;
    let dy = 0;

    if (active) {
      // Counter-rotate velocity by yaw delta
      const angle = -cleanRotZ * dt;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const vx = this.velocity.x * cos - this.velocity.y * sin;
      const vy = this.velocity.x * sin + this.velocity.y * cos;

      // Gentle damping prevents drift runaway while braking cleanly
      const damp = dynamicAcc < this.accThreshold ? 0.72 : 0.93;
      this.velocity.x = vx * damp;
      this.velocity.y = vy * damp;

      const dv = this.velTrap.step(dt, { x: linearX, y: linearY });
      this.velocity.x += dv.x;
      this.velocity.y += dv.y;

      const dist = this.distTrap.step(dt, this.velocity);
      const rawDx = dist.x * this.sensitivity * (this.invertX ? -1 : 1);
      const rawDy = -dist.y * this.sensitivity * (this.invertY ? -1 : 1);

      // EMA low-pass filter smooths 60Hz MEMS tremor without sluggishness
      const alpha = 0.52;
      this.smoothDx = alpha * rawDx + (1 - alpha) * this.smoothDx;
      this.smoothDy = alpha * rawDy + (1 - alpha) * this.smoothDy;
      dx = this.smoothDx;
      dy = this.smoothDy;
    } else if (this.lastActive) {
      this.resetMotion();
    }

    this.lastActive = active;
    return { dx, dy, active, dyn: dynamicAcc };
  }
}
