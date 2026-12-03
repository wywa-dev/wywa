import type { Recap } from "../../schema/recap";
import type { Cue } from "./story";
import ScoreWorker from "./score-worker?worker&inline";

/**
 * The score, rendered once in an inline worker and played in step with the story. Browsers block
 * audio until a gesture, so nothing plays before `unlock()`.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private buffer: AudioBuffer | null = null;
  private pcm: { left: Float32Array; right: Float32Array; sampleRate: number } | null = null;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private offsetMs = 0;
  private worker: Worker | null = null;
  muted = false;
  unlocked = false;
  state: "idle" | "rendering" | "ready" | "failed" = "idle";
  renderMs = 0;
  error = "";

  render(recap: Recap, cues: Cue[], sampleRate = 48000): void {
    this.stop();
    this.buffer = null;
    this.pcm = null;
    this.worker?.terminate();
    this.state = "rendering";
    const t0 = performance.now();
    const w = new ScoreWorker();
    this.worker = w;
    w.onmessage = (e: MessageEvent) => {
      w.terminate();
      if (this.worker !== w) return;
      this.worker = null;
      if (e.data.error) {
        this.state = "failed";
        this.error = String(e.data.error);
        return;
      }
      this.pcm = e.data;
      this.renderMs = performance.now() - t0;
      this.state = "ready";
      this.toBuffer();
      this.onReady?.();
    };
    w.onerror = (ev) => {
      this.state = "failed";
      this.error = ev.message || "worker error";
      w.terminate();
    };
    w.postMessage({ recap: JSON.parse(JSON.stringify(recap)), cues, sampleRate });
  }

  onReady?: () => void;

  private toBuffer() {
    if (!this.ctx || !this.pcm || this.buffer) return;
    const { left, right, sampleRate } = this.pcm;
    const buf = this.ctx.createBuffer(2, left.length, sampleRate);
    buf.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buf.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
    this.buffer = buf;
  }

  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.muted ? 0 : 1;
    this.gain.connect(this.ctx.destination);
    this.toBuffer();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.03);
  }

  /** Bring the sound in line with the story: playing from `ms`, or stopped. */
  sync(ms: number, playing: boolean): void {
    if (!this.ctx || !this.buffer || !this.gain) return;
    if (!playing) {
      this.stop();
      return;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    if (this.source) {
      const at = this.offsetMs + (this.ctx.currentTime - this.startedAt) * 1000;
      if (Math.abs(at - ms) < 120) return;
      this.stop();
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.gain);
    const off = Math.max(0, ms / 1000);
    if (off >= this.buffer.duration) return;
    src.start(0, off);
    this.source = src;
    this.startedAt = this.ctx.currentTime;
    this.offsetMs = ms;
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        /* already stopped */
      }
      this.source.disconnect();
      this.source = null;
    }
  }
}
