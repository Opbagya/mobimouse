class WindowAverage {
  constructor(maxLen) {
    this.maxLen = Math.max(1, maxLen);
    this.buf = [];
    this.sum = 0;
  }
  avg(v) {
    this.buf.push(v);
    this.sum += v;
    if (this.buf.length > this.maxLen) {
      this.sum -= this.buf.shift();
    }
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
    this.sensitivity = opts.sensitivity ?? 15000;
    this.accThreshold = opts.accThreshold ?? 0.22;
    this.rotThreshold = opts.rotThreshold ?? 0.08;

    this.activeGravityAvg = new WindowAverage(3);
    this.activeNoiseAvg = new WindowAverage(2);
    this.activeThreshold = new OrThreshold(6, this.accThreshold, this.rotThreshold);

    this.gravityInactiveAvg = new WindowAverage3(80);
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

  startCalibration(durationMs = 1800) {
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
          const idx = Math.floor(this.calibAccSamples.length * 0.92);
          const accNoise = Math.max(0.12, this.calibAccSamples[idx] * 1.25);
          const rotNoise = Math.max(0.05, this.calibRotSamples[idx] * 1.25);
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

  process(dt, acc, rotZ) {
    if (dt <= 0 || dt > 0.1) return { dx: 0, dy: 0, active: false };

    const accMag = Math.hypot(acc.x, acc.y);
    const gravMag = this.activeGravityAvg.avg(accMag);
    const dynamicAcc = this.activeNoiseAvg.avg(Math.abs(accMag - gravMag));
    const absRotZ = Math.abs(rotZ);

    if (this.calibrating) {
      this.calibAccSamples.push(dynamicAcc);
      this.calibRotSamples.push(absRotZ);
      this.gravityCurrent = this.gravityInactiveAvg.avg(acc);
      return { dx: 0, dy: 0, active: false };
    }

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (active) {
      if (!this.lastActive) this.gravityInactiveAvg.reset();
    } else {
      this.gravityCurrent = this.gravityInactiveAvg.avg(acc);
    }

    const linearX = acc.x - this.gravityCurrent.x;
    const linearY = acc.y - this.gravityCurrent.y;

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
    return { dx, dy, active };
  }
}
