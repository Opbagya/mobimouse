export class MouseSound {
  constructor() {
    this.ctx = null;
    this.noiseBuf = null;
    this.enabled = true;
    this.volume = 0.7;
    this.lastScrollTick = 0;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this._buildNoiseBuffer();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _buildNoiseBuffer() {
    if (!this.ctx) return;
    const sampleRate = this.ctx.sampleRate;
    const len = Math.floor(sampleRate * 0.03);
    const buf = this.ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleRate * 0.004));
    }
    this.noiseBuf = buf;
  }

  playClick(isDown = true) {
    if (!this.enabled || this.volume <= 0.01) return;
    this.unlock();
    if (!this.ctx || !this.noiseBuf) return;

    const now = this.ctx.currentTime;
    const gainVal = this.volume * (isDown ? 0.55 : 0.3);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = isDown ? 2400 : 3200;
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);

    if (isDown) {
      const osc = this.ctx.createOscillator();
      const oscGain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(65, now + 0.016);
      oscGain.gain.setValueAtTime(this.volume * 0.25, now);
      oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
      osc.connect(oscGain);
      oscGain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.02);
    }
  }

  playScrollTick() {
    if (!this.enabled || this.volume <= 0.01) return;
    const nowMs = performance.now();
    if (nowMs - this.lastScrollTick < 28) return;
    this.lastScrollTick = nowMs;

    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.012);

    gain.gain.setValueAtTime(this.volume * 0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.014);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.015);
  }

  playVolumeDetent(up = true) {
    if (!this.enabled || this.volume <= 0.01) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(up ? 680 : 520, now);
    osc.frequency.exponentialRampToValueAtTime(up ? 260 : 190, now + 0.016);

    gain.gain.setValueAtTime(this.volume * 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.02);
  }
}
