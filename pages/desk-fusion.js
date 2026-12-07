// Sensor-fusion pipeline for sliding phone flat on a table/desk
// Ported & tuned for 60Hz browser DeviceMotionEvent from VirtCode/SmartMouse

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
    this.last = null;
  }
  step(dt, v) {
    if (!this.last) {
      this.last = { x: v.x, y: v.y };
      return { x: 0, y: 0 };
    }
    const out = {
      x: 0.5 * (this.last.x + v.x) * dt,
      y: 0.5 * (this.last.y + v.y) * dt,
    };
    this.last.x = v.x;
    this.last.y = v.y;
    return out;
  }
  reset() {
    this.last = null;
  }
}

class OrThreshold {
  constructor(holdSamples, accThresh, rotThresh) {
    this.holdSamples = Math.max(1, holdSamples);
    this.accThresh = accThresh;
    this.rotThresh = rotThresh;
    this.counter = 0;
  }
  active(acc, rot) {
    if (acc > this.accThresh || rot > this.rotThresh) {
      this.counter = this.holdSamples;
      return true;
    }
    if (this.counter > 0) {
      this.counter--;
      return true;
    }
    return false;
  }
}

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 26000;
    this.accThreshold = opts.accThreshold ?? 0.05;
    this.rotThreshold = opts.rotThreshold ?? 0.04;

    this.activeGravityAvg = new WindowAverage(12);
    this.activeNoiseAvg = new WindowAverage(2);
    this.activeThreshold = new OrThreshold(8, this.accThreshold, this.rotThreshold);

    this.gravityInactiveAvg = new WindowAverage3(45);
    this.gravityCurrent = { x: 0, y: 0, z: 9.81 };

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
      this.accThreshold = opts.accThreshold;
      this.activeThreshold.accThresh = opts.accThreshold;
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = opts.rotThreshold;
      this.activeThreshold.rotThresh = opts.rotThreshold;
    }
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibAccSamples = [];
    this.calibRotSamples = [];
    this.gravityInactiveAvg.reset();
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        if (this.calibAccSamples.length > 5) {
          this.calibAccSamples.sort((a, b) => a - b);
          this.calibRotSamples.sort((a, b) => a - b);
          const idx = Math.floor(this.calibAccSamples.length * 0.9);
          const accNoise = Math.max(0.06, Math.min(0.35, this.calibAccSamples[idx] * 1.2));
          const rotNoise = Math.max(0.03, Math.min(0.2, this.calibRotSamples[idx] * 1.2));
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

  // Use accelerationIncludingGravity (like VirtCode/SmartMouse TYPE_ACCELEROMETER)
  // and only trust linearAcc if it actually has non-zero readings.
  process(dt, accWithGravity, rotZ, linearAcc = null) {
    if (dt <= 0 || dt > 0.12) return { dx: 0, dy: 0, active: false };

    let linearX, linearY, dynamicAcc;
    const useLinear =
      linearAcc &&
      linearAcc.x != null &&
      linearAcc.y != null &&
      (Math.abs(linearAcc.x) > 0.02 || Math.abs(linearAcc.y) > 0.02);

    if (useLinear) {
      linearX = linearAcc.x;
      linearY = linearAcc.y;
      dynamicAcc = this.activeNoiseAvg.avg(Math.hypot(linearX, linearY));
    } else {
      const accMag = Math.hypot(accWithGravity.x, accWithGravity.y);
      const gravMag = this.activeGravityAvg.avg(accMag);
      dynamicAcc = this.activeNoiseAvg.avg(Math.abs(accMag - gravMag));
      if (!this.lastActive) {
        this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
      }
      linearX = accWithGravity.x - this.gravityCurrent.x;
      linearY = accWithGravity.y - this.gravityCurrent.y;
    }

    const absRotZ = Math.abs(rotZ);

    if (this.calibrating) {
      this.calibAccSamples.push(dynamicAcc);
      this.calibRotSamples.push(absRotZ);
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
      return { dx: 0, dy: 0, active: false };
    }

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (active) {
      if (!this.lastActive && !useLinear) this.gravityInactiveAvg.reset();
    } else if (!useLinear) {
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
    }

    let dx = 0;
    let dy = 0;

    if (active) {
      // Counter-rotate velocity by yaw delta
      const angle = -rotZ * dt;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const vx = this.velocity.x * cos - this.velocity.y * sin;
      const vy = this.velocity.x * sin + this.velocity.y * cos;
      // Slight damping prevents runaway drift on long slides
      this.velocity.x = vx * 0.92;
      this.velocity.y = vy * 0.92;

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
    return { dx, dy, active };
  }
}
