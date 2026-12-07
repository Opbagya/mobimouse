// 1:1 JavaScript port of VirtCode/SmartMouse Processing.java + Parameters.java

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
    // Exact VirtCode/SmartMouse defaults adapted for 60Hz browser events
    this.sensitivity = opts.sensitivity ?? 26000;
    this.accThreshold = opts.accThreshold ?? 0.03;
    this.rotThreshold = opts.rotThreshold ?? 0.01;

    this.activeGravityAvg = new WindowAverage(2);
    this.activeNoiseAvg = new WindowAverage(1);
    this.activeThreshold = new OrThreshold(6, this.accThreshold, this.rotThreshold);

    this.gravityInactiveAvg = new WindowAverage3(60);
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
      this.accThreshold = Math.min(opts.accThreshold, 0.05);
      this.activeThreshold.accThresh = this.accThreshold;
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(opts.rotThreshold, 0.02);
      this.activeThreshold.rotThresh = this.rotThreshold;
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
          const idx = Math.floor(this.calibAccSamples.length * 0.92);
          const accNoise = Math.max(0.025, Math.min(0.15, this.calibAccSamples[idx] * 1.2));
          const rotNoise = Math.max(0.01, Math.min(0.08, this.calibRotSamples[idx] * 1.2));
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
    if (dt <= 0 || dt > 0.15) return { dx: 0, dy: 0, active: false };

    if (!this.gravityCurrent) {
      this.gravityCurrent = { ...accWithGravity };
    }

    const accMag = Math.hypot(accWithGravity.x, accWithGravity.y);
    const gravMag = this.activeGravityAvg.avg(accMag);
    const dynamicAcc = this.activeNoiseAvg.avg(Math.abs(accMag - gravMag));
    const absRotZ = Math.abs(rotZ);

    if (this.calibrating) {
      this.calibAccSamples.push(dynamicAcc);
      this.calibRotSamples.push(absRotZ);
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
      return { dx: 0, dy: 0, active: false };
    }

    const active = this.activeThreshold.active(dynamicAcc, absRotZ);

    if (active) {
      if (!this.lastActive) this.gravityInactiveAvg.reset();
    } else {
      this.gravityCurrent = this.gravityInactiveAvg.avg(accWithGravity);
    }

    const useLinear =
      linearAcc &&
      linearAcc.x != null &&
      linearAcc.y != null &&
      (Math.abs(linearAcc.x) > 0.02 || Math.abs(linearAcc.y) > 0.02);

    const linearX = useLinear ? linearAcc.x : accWithGravity.x - this.gravityCurrent.x;
    const linearY = useLinear ? linearAcc.y : accWithGravity.y - this.gravityCurrent.y;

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
