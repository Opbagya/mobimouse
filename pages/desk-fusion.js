// Responsive 60Hz Table-Mouse Sensor Fusion
// Uses OS gyro-compensated linear acceleration (with calibrated DC bias & idle ZUPT)
// or calibrated 3D gravity subtraction, velocity preservation while gliding,
// zero-crossing anti-rebound braking, lift-off detection, and a precision pointer curve.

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

export class DeskSensorFusion {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 18000;
    this.accThreshold = opts.accThreshold ?? 0.14;
    this.rotThreshold = opts.rotThreshold ?? 0.06;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;

    this.gravityCurrent = null;
    this.linBias = { x: 0, y: 0 };
    this.useHardwareLinear = false;
    this.gyroBiasZ = 0;

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;

    this.active = false;
    this.quietFrames = 0;
    this.quietStopFrames = 3;
    this.brakeLockX = 0;
    this.brakeLockY = 0;

    this.calibrating = false;
    this.calibStartTs = 0;
    this.calibGravSamples = [];
    this.calibLinSamples = [];
    this.calibRotSamples = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.10), 0.45);
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.04), 0.25);
    }
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibStartTs = performance.now();
    this.calibGravSamples = [];
    this.calibLinSamples = [];
    this.calibRotSamples = [];
    this.gravityCurrent = null;
    this.linBias = { x: 0, y: 0 };
    this.gyroBiasZ = 0;
    this.resetMotion();

    return new Promise((resolve) => {
      setTimeout(() => {
        this.calibrating = false;
        const n = this.calibGravSamples.length;
        if (n >= 6) {
          let sx = 0, sy = 0, sz = 0, sr = 0;
          for (const g of this.calibGravSamples) {
            sx += g.x;
            sy += g.y;
            sz += g.z;
          }
          for (const r of this.calibRotSamples) sr += r;
          const meanG = { x: sx / n, y: sy / n, z: sz / n };
          const meanR = sr / this.calibRotSamples.length;
          this.gravityCurrent = meanG;
          this.gyroBiasZ = meanR;

          let accNoise;
          if (this.calibLinSamples.length >= 6) {
            let lx = 0, ly = 0;
            for (const l of this.calibLinSamples) {
              lx += l.x;
              ly += l.y;
            }
            const meanL = { x: lx / this.calibLinSamples.length, y: ly / this.calibLinSamples.length };
            this.linBias = meanL;
            this.useHardwareLinear = true;
            accNoise = this.calibLinSamples.map((l) => Math.hypot(l.x - meanL.x, l.y - meanL.y));
          } else {
            this.useHardwareLinear = false;
            accNoise = this.calibGravSamples.map((g) => Math.hypot(g.x - meanG.x, g.y - meanG.y));
          }

          const rotNoise = this.calibRotSamples.map((r) => Math.abs(r - meanR));
          accNoise.sort((a, b) => a - b);
          rotNoise.sort((a, b) => a - b);
          const idx = Math.min(accNoise.length - 1, Math.floor(accNoise.length * 0.94));

          this.accThreshold = Math.max(0.11, Math.min(0.42, accNoise[idx] * 1.65 + 0.03));
          this.rotThreshold = Math.max(0.04, Math.min(0.24, rotNoise[idx] * 1.65 + 0.015));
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
    this.active = false;
    this.quietFrames = 0;
    this.brakeLockX = 0;
    this.brakeLockY = 0;
  }

  process(dt, accWithGravity, rotZ, linearAcc = null) {
    if (dt <= 0 || dt > 0.08) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Auto-detect iOS Safari (negative Z when flat screen-up) vs Android Chrome (positive Z)
    const iosSign = accWithGravity.z < -4.0 ? -1 : 1;
    const axG = accWithGravity.x * iosSign;
    const ayG = accWithGravity.y * iosSign;
    const azG = accWithGravity.z * iosSign;

    const hasLin =
      linearAcc &&
      linearAcc.x != null &&
      linearAcc.y != null &&
      Number.isFinite(linearAcc.x) &&
      Number.isFinite(linearAcc.y);
    const lxRaw = hasLin ? linearAcc.x * iosSign : 0;
    const lyRaw = hasLin ? linearAcc.y * iosSign : 0;

    if (this.calibrating) {
      // Wait 350ms for tap vibration to settle before capturing noise & bias baseline
      if (performance.now() - this.calibStartTs > 350) {
        this.calibGravSamples.push({ x: axG, y: ayG, z: azG });
        if (hasLin) this.calibLinSamples.push({ x: lxRaw, y: lyRaw });
        this.calibRotSamples.push(rotZ);
      }
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    if (!this.gravityCurrent) {
      this.gravityCurrent = { x: axG, y: ayG, z: azG };
      if (hasLin) {
        this.linBias = { x: lxRaw, y: lyRaw };
        this.useHardwareLinear = true;
      }
      this.gyroBiasZ = rotZ;
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Lift-off guard: pause instantly if the user picks the phone up off the desk
    if (Math.abs(azG - this.gravityCurrent.z) > 1.8) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Prefer calibrated hardware gyro+accel linear acceleration so slight table rocking doesn't leak gravity
    const useLinNow = hasLin && this.useHardwareLinear;
    const linearX = useLinNow ? lxRaw - this.linBias.x : axG - this.gravityCurrent.x;
    const linearY = useLinNow ? lyRaw - this.linBias.y : ayG - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);
    const cleanRotZ = rotZ - this.gyroBiasZ;
    const absRotZ = Math.abs(cleanRotZ);

    const movedNow = dynamicAcc > this.accThreshold || absRotZ > this.rotThreshold;
    if (movedNow) {
      this.active = true;
      this.quietFrames = 0;
    } else if (this.active) {
      this.quietFrames++;
      const velMag = Math.hypot(this.velocity.x, this.velocity.y);
      if (this.quietFrames >= this.quietStopFrames || velMag < 0.015) {
        this.resetMotion();
      }
    }

    if (!this.active) {
      // Continuously refine idle biases via ZUPT so zero drift accumulates over minutes
      if (dynamicAcc < this.accThreshold * 0.85 && absRotZ < this.rotThreshold * 0.85) {
        this.gravityCurrent.x += (axG - this.gravityCurrent.x) * 0.08;
        this.gravityCurrent.y += (ayG - this.gravityCurrent.y) * 0.08;
        this.gravityCurrent.z += (azG - this.gravityCurrent.z) * 0.08;
        if (hasLin) {
          this.linBias.x += (lxRaw - this.linBias.x) * 0.08;
          this.linBias.y += (lyRaw - this.linBias.y) * 0.08;
        }
        this.gyroBiasZ += (rotZ - this.gyroBiasZ) * 0.08;
      }
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc };
    }

    // Subtract tiny floor without starving slow micro-adjustments
    const floor = this.accThreshold * 0.30;
    const effX = Math.abs(linearX) > floor ? Math.sign(linearX) * (Math.abs(linearX) - floor) : 0;
    const effY = Math.abs(linearY) > floor ? Math.sign(linearY) * (Math.abs(linearY) - floor) : 0;

    // Counter-rotate velocity by yaw delta so cursor matches desk space as wrist arcs slightly
    const angle = -cleanRotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    // Preserve velocity cleanly while gliding across desk; zero-crossing clamp + brief
    // braking lock stops deceleration overshoot from bouncing the cursor backward.
    const damp = movedNow ? 0.95 : 0.52;
    const dampedVx = rotVx * damp;
    const dampedVy = rotVy * damp;

    const dv = this.velTrap.step(dt, { x: effX, y: effY });
    let nextVx = dampedVx + dv.x;
    let nextVy = dampedVy + dv.y;

    if (dampedVx !== 0 && nextVx !== 0 && Math.sign(nextVx) !== Math.sign(dampedVx)) {
      nextVx = 0;
      this.brakeLockX = 6;
      this.velTrap.last.x = 0;
    } else if (this.brakeLockX > 0) {
      this.brakeLockX--;
      if (Math.abs(effX) < 3.5) nextVx = 0;
    }

    if (dampedVy !== 0 && nextVy !== 0 && Math.sign(nextVy) !== Math.sign(dampedVy)) {
      nextVy = 0;
      this.brakeLockY = 6;
      this.velTrap.last.y = 0;
    } else if (this.brakeLockY > 0) {
      this.brakeLockY--;
      if (Math.abs(effY) < 3.5) nextVy = 0;
    }

    this.velocity.x = Math.max(-2.8, Math.min(2.8, nextVx));
    this.velocity.y = Math.max(-2.8, Math.min(2.8, nextVy));

    const dist = this.distTrap.step(dt, this.velocity);
    let rawDx = dist.x * this.sensitivity * (this.invertX ? -1 : 1);
    let rawDy = -dist.y * this.sensitivity * (this.invertY ? -1 : 1);

    // Optical-mouse precision curve: fine pixel control at slow speeds, agile reach on fast flicks
    const pxSpeed = Math.hypot(rawDx, rawDy);
    if (pxSpeed > 0.01) {
      const gain = pxSpeed < 2.0 ? 0.78 : pxSpeed > 9.0 ? 1.32 : 0.78 + ((pxSpeed - 2.0) / 7.0) * 0.54;
      rawDx *= gain;
      rawDy *= gain;
    }

    // Crisp low-latency EMA preserves sub-pixel smoothness without trailing
    const alpha = 0.82;
    this.smoothDx = Math.max(-90, Math.min(90, alpha * rawDx + (1 - alpha) * this.smoothDx));
    this.smoothDy = Math.max(-90, Math.min(90, alpha * rawDy + (1 - alpha) * this.smoothDy));
    if (this.velocity.x === 0 && Math.abs(this.smoothDx) < 0.8) this.smoothDx = 0;
    if (this.velocity.y === 0 && Math.abs(this.smoothDy) < 0.8) this.smoothDy = 0;

    return { dx: this.smoothDx, dy: this.smoothDy, active: true, dyn: dynamicAcc };
  }
}
