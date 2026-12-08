// Bellfall — WebAudio sound engine (all synthesized, no audio files).
// iOS-safe: the AudioContext is created/resumed inside the first tap gesture
// and navigator.audioSession is switched to 'playback' synchronously in that
// same gesture so the iPhone silent switch does not mute the game. A silent
// buffer unlock covers older iOS. The game is fully playable sound-off.

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

const hasAudioSession = (nav: Navigator): nav is AudioSessionNavigator => 'audioSession' in nav;

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;

  /** Must be called synchronously inside a user gesture (tap/click). */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (hasAudioSession(navigator)) {
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
      } catch {
        // Feature-detected best effort; the silent-buffer unlock below is the fallback.
      }
    }
    if (!this.ctx) {
      const Ctor = window.AudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.9;
      this.master.connect(this.ctx.destination);
      // Legacy iOS unlock: play a one-frame silent buffer inside the gesture.
      const buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.ctx.destination);
      source.start(0);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setValueAtTime(muted ? 0 : 0.9, this.ctx.currentTime);
    }
  }

  private noiseBurst(duration: number, filterFreq: number, gainValue: number, when = 0): void {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + when;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    filter.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start(t);
  }

  private knock(freq: number, duration: number, gainValue: number, when = 0): void {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.55), t + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  /** Soft tap when a domino is placed. */
  place(): void {
    this.knock(340, 0.07, 0.25);
    this.noiseBurst(0.03, 2400, 0.12);
  }

  /** Flip direction tick. */
  flip(): void {
    this.knock(520, 0.05, 0.18);
  }

  /** Domino clack: pitch rises slightly along the chain for a musical cascade. */
  clack(chainIndex: number): void {
    const base = 900 + chainIndex * 90;
    this.noiseBurst(0.045, base, 0.5);
    this.knock(210 + chainIndex * 18, 0.06, 0.3);
  }

  /** Domino lands flat. */
  land(): void {
    this.noiseBurst(0.06, 700, 0.35);
    this.knock(140, 0.09, 0.35);
  }

  /** Ball struck / ball lands. */
  thock(): void {
    this.knock(180, 0.1, 0.5);
    this.noiseBurst(0.04, 1100, 0.25);
  }

  /** The bell: bright partials with a long shimmer decay. */
  bell(): void {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const partials: [number, number, number][] = [
      [1568, 0.5, 1.6],
      [2093, 0.32, 1.2],
      [2637, 0.22, 0.9],
      [3520, 0.12, 0.6],
      [784, 0.28, 1.9],
    ];
    for (const [freq, gainValue, duration] of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gainValue, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(t);
      osc.stop(t + duration + 0.05);
    }
    this.noiseBurst(0.05, 4200, 0.2);
  }
}

export const audioEngine = new AudioEngine();
