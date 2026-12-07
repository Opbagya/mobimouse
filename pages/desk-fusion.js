// 60Hz Browser Sensor-Fusion adapted from VirtCode/SmartMouse
// Uses stationary 3D gravity baseline (handles camera-bump tilt) + ZUPT + Trapezoid integration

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
    this.sensitivity = opts.sensitivity ?? 18000;
    this.accThreshold = opts.accThreshold ?? 0.14;
    this.rotThreshold = opts.rotThreshold ?? 0.06;

    this.activeThreshold = new OrThreshold(6, this.accThreshold, this.rotThreshold);
    this.gravityInactiveAvg = new WindowAverage3(90);
    this.gravityCurrent = null;

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.lastActive = false;

    this.calibrating = false;
    this.calibAccSamples = [];
    this.calibRotSamples = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.08), 0.3);
      this.activeThreshold.accThresh = this.accThreshold;
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.03), 0.2);
      this.activeThreshold.rotThresh = this.rotThreshold;
    }
  }

  startCalibration(durationMs = 1400) {
    this.calibrating = true;
    this.calibAccSamples = [];
    this.calibRotSamples = [];
    this.gravityInactiveAvg.reset();
    this.gravityCurrent = null;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        if (this.calibAccSamples.length > 5) {
          this.calibAccSamples.sort((a, b) => a - b);
          this.calibRotSamples.sort((a, b) => a - b);
          const idx = Math.floor(this.calibAccSamples.length * 0.92);
          const accNoise = Math.max(0.10, Math.min(0.45, this.calibAccSamples[idx] * 1.35));
          const rotNoise = Math.max(0.04, Math.min(0.25, this.calibRotSamples[idx] * 1.35));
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
    this.velTrap.reset();
    this.distTrap.reset();
    this.lastActive = false;
  }

  process(dt, accWithGravity, rotZ, linearAcc = null) {
    if (dt <= 0 || dt > 0.15) return { dx: 0, dy: 0, active: false, dyn: 0 };

    if (!this.gravityCurrent) {
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const useLinear =
      linearAcc &&
      linearAcc.x != null &&
      linearAcc.y != null &&
      (Math.abs(linearAcc.x) > 0.03 || Math.abs(linearAcc.y) > 0.03);

    const linearX = useLinear ? linearAcc.x : accWithGravity.x - this.gravityCurrent.x;
    const linearY = useLinear ? linearAcc.y : accWithGravity.y - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);
    const absRotZ = Math.abs(rotZ);

    if (this.calibrating) {
      this.calibAccSamples.push(dynamicAcc);
      this.calibRotSamples.push(absRotZ);
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc };
    }

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (active) {
      if (!this.lastActive) {
        this.gravityInactiveAvg.reset();
      }
    } else {
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
    }

    let dx = 0;
    let dy = 0;

    if (active) {
      const angle = -rotZ * dt;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const vx = this.velocity.x * cos - this.velocity.y * sin;
      const vy = this.velocity.x * sin + this.velocity.y * cos;
      this.velocity.x = vx;
      this.velocity.y = vy;

      const dv = this.velTrap.step(dt, { x: linearX, y: linearY });
      this.velocity.x += dv.x;
      this.velocity.y += dv.y;

      const dist = this.distTrap.step(dt, this.velocity);
      dx = dist.x * this.sensitivity;
      dy = -dist.y * this.sensitivity;
    } else if (this.lastActive) {
      this.velocity = { x: 0, y: 0 };
      this.velTrap.reset();
      this.distTrap.reset();
    }

    this.lastActive = active;
    return { dx, dy, active, dyn: dynamicAcc };
  }
}
