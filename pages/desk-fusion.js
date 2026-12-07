// Stable 60Hz Table-Mouse Sensor Fusion
// Modeled after VirtCode/SmartMouse (raw accelerometer minus stationary 3D gravity)
// enhanced for 60Hz mobile browsers with:
// - Radial deadzone (smooth diagonals & curves with zero axis snapping)
// - Coherent coasting bridge (prevents stopping deceleration from firing backward)
// - Brief vector zero-cross braking clamp (0 rebound, no sticky per-axis lock)
// - Lift-off & tap-impact suppression, plus stationary idle ZUPT bias tracking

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
    this.sensitivity = opts.sensitivity ?? 12500;
    this.accThreshold = opts.accThreshold ?? 0.16;
    this.rotThreshold = opts.rotThreshold ?? 0.08;
    this.invertX = opts.invertX ?? false;
    this.invertY = opts.invertY ?? false;

    this.gravityCurrent = null;
    this.gyroBiasZ = 0;

    this.velTrap = new Trapezoid2();
    this.distTrap = new Trapezoid2();
    this.velocity = { x: 0, y: 0 };
    this.smoothDx = 0;
    this.smoothDy = 0;

    this.active = false;
    this.quietFrames = 0;
    this.quietStopFrames = 7; // ~115ms coasting window so deceleration cancels forward speed
    this.justBrakedFrames = 0;
    this.revHold = 0;
    this.suppressUntilTs = 0;

    this.calibrating = false;
    this.calibStartTs = 0;
    this.calibGravSamples = [];
    this.calibRotSamples = [];
  }

  configure(opts) {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertX !== undefined) this.invertX = opts.invertX;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.accThreshold !== undefined) {
      this.accThreshold = Math.min(Math.max(opts.accThreshold, 0.12), 0.45);
    }
    if (opts.rotThreshold !== undefined) {
      this.rotThreshold = Math.min(Math.max(opts.rotThreshold, 0.05), 0.25);
    }
  }

  suppressMotion(durationMs = 80) {
    this.suppressUntilTs = Math.max(this.suppressUntilTs, performance.now() + durationMs);
  }

  startCalibration(durationMs = 1500) {
    this.calibrating = true;
    this.calibStartTs = performance.now();
    this.calibGravSamples = [];
    this.calibRotSamples = [];
    this.gravityCurrent = null;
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

          const accNoise = this.calibGravSamples.map((g) => Math.hypot(g.x - meanG.x, g.y - meanG.y));
          const rotNoise = this.calibRotSamples.map((r) => Math.abs(r - meanR));
          accNoise.sort((a, b) => a - b);
          rotNoise.sort((a, b) => a - b);
          const idx = Math.min(accNoise.length - 1, Math.floor(accNoise.length * 0.94));

          this.accThreshold = Math.max(0.14, Math.min(0.42, accNoise[idx] * 1.7 + 0.04));
          this.rotThreshold = Math.max(0.06, Math.min(0.24, rotNoise[idx] * 1.7 + 0.02));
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
    this.justBrakedFrames = 0;
    this.revHold = 0;
  }

  process(dt, accWithGravity, rotZ, linearAcc = null) {
    if (dt <= 0 || dt > 0.08) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Prefer direct hardware accelerationIncludingGravity (zero OS gravity-filter lag/overshoot).
    // Auto-detect iOS Safari (negative Z when flat screen-up) vs Android Chrome (positive Z).
    const useRawGrav = accWithGravity && accWithGravity.z != null;
    const rawZ = useRawGrav ? accWithGravity.z : 9.81;
    const iosSign = rawZ < -4.0 ? -1 : 1;
    const axG = (useRawGrav ? accWithGravity.x : (linearAcc?.x || 0)) * iosSign;
    const ayG = (useRawGrav ? accWithGravity.y : (linearAcc?.y || 0)) * iosSign;
    const azG = rawZ * iosSign;

    if (this.calibrating) {
      if (performance.now() - this.calibStartTs > 350) {
        this.calibGravSamples.push({ x: axG, y: ayG, z: azG });
        this.calibRotSamples.push(rotZ);
      }
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    if (!this.gravityCurrent) {
      this.gravityCurrent = { x: axG, y: ayG, z: azG };
      this.gyroBiasZ = rotZ;
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Click / haptic vibration shield: freeze cursor on initial finger impact so taps stay dead-on
    if (performance.now() < this.suppressUntilTs) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    // Lift-off / tilt guard: pause instantly when the phone is lifted off the table
    if (Math.abs(azG - this.gravityCurrent.z) > 1.35) {
      this.resetMotion();
      return { dx: 0, dy: 0, active: false, dyn: 0 };
    }

    const linearX = axG - this.gravityCurrent.x;
    const linearY = ayG - this.gravityCurrent.y;
    const dynamicAcc = Math.hypot(linearX, linearY);
    const cleanRotZ = rotZ - this.gyroBiasZ;
    const absRotZ = Math.abs(cleanRotZ);

    // Require genuine translational acceleration to wake, or combined rotation + translation
    const movedNow =
      dynamicAcc > this.accThreshold ||
      (absRotZ > this.rotThreshold && dynamicAcc > this.accThreshold * 0.45);

    if (movedNow) {
      this.active = true;
      this.quietFrames = 0;
    } else if (this.active) {
      this.quietFrames++;
      const velMag = Math.hypot(this.velocity.x, this.velocity.y);
      if (this.quietFrames >= this.quietStopFrames || (this.quietFrames >= 3 && velMag < 0.025)) {
        this.resetMotion();
      }
    }

    if (!this.active) {
      // Continuously refine idle gravity & gyro biases while stationary (ZUPT)
      if (dynamicAcc < this.accThreshold * 0.75 && absRotZ < this.rotThreshold * 0.85) {
        this.gravityCurrent.x += (axG - this.gravityCurrent.x) * 0.08;
        this.gravityCurrent.y += (ayG - this.gravityCurrent.y) * 0.08;
        this.gravityCurrent.z += (azG - this.gravityCurrent.z) * 0.08;
        this.gyroBiasZ += (rotZ - this.gyroBiasZ) * 0.08;
      }
      return { dx: 0, dy: 0, active: false, dyn: dynamicAcc };
    }

    // Radial deadzone keeps diagonals and curved strokes smooth without axis snapping
    const floor = this.accThreshold * 0.35;
    let effX = 0;
    let effY = 0;
    if (dynamicAcc > floor && dynamicAcc > 0) {
      const radialScale = (dynamicAcc - floor) / dynamicAcc;
      effX = linearX * radialScale;
      effY = linearY * radialScale;
    }

    // Counter-rotate velocity by yaw delta so wrist arc maps cleanly to desk coordinates
    const angle = -cleanRotZ * dt;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotVx = this.velocity.x * cos - this.velocity.y * sin;
    const rotVy = this.velocity.x * sin + this.velocity.y * cos;

    const dv = this.velTrap.step(dt, { x: effX, y: effY });

    // Adaptive damping: light drag when actively pushing/coasting, firmer decay once quiet
    const vOldMag = Math.hypot(rotVx, rotVy);
    const isBraking = vOldMag > 0.015 && effX * rotVx + effY * rotVy < 0;
    const damp = !movedNow ? 0.85 : isBraking ? 0.92 : 0.97;

    const dampedVx = rotVx * damp;
    const dampedVy = rotVy * damp;
    let nextVx = dampedVx + dv.x;
    let nextVy = dampedVy + dv.y;

    // Vector anti-rebound: if stopping deceleration crosses through zero velocity,
    // snap cleanly to rest while the braking tail settles (up to 6 frames / ~100ms),
    // unlocking early only for a deliberate sustained reverse stroke.
    if (vOldMag > 0.015 && dampedVx * nextVx + dampedVy * nextVy < 0) {
      nextVx = 0;
      nextVy = 0;
      this.velTrap.reset();
      this.justBrakedFrames = 6;
      this.revHold = 0;
    } else if (this.justBrakedFrames > 0) {
      this.justBrakedFrames--;
      const effMag = Math.hypot(effX, effY);
      if (effMag > 2.25) this.revHold++;
      else this.revHold = 0;
      if (this.revHold < 2) {
        nextVx = 0;
        nextVy = 0;
        this.velTrap.reset();
      } else {
        this.justBrakedFrames = 0;
      }
    }

    this.velocity.x = Math.max(-2.5, Math.min(2.5, nextVx));
    this.velocity.y = Math.max(-2.5, Math.min(2.5, nextVy));

    const dist = this.distTrap.step(dt, this.velocity);
    const rawDx = dist.x * this.sensitivity * (this.invertX ? -1 : 1);
    const rawDy = -dist.y * this.sensitivity * (this.invertY ? -1 : 1);

    // Balanced EMA removes 60Hz MEMS sample steppiness without sluggish lag
    const alpha = 0.58;
    this.smoothDx = Math.max(-65, Math.min(65, alpha * rawDx + (1 - alpha) * this.smoothDx));
    this.smoothDy = Math.max(-65, Math.min(65, alpha * rawDy + (1 - alpha) * this.smoothDy));
    if (this.velocity.x === 0 && Math.abs(this.smoothDx) < 0.35) this.smoothDx = 0;
    if (this.velocity.y === 0 && Math.abs(this.smoothDy) < 0.35) this.smoothDy = 0;

    return { dx: this.smoothDx, dy: this.smoothDy, active: true, dyn: dynamicAcc };
  }
}
