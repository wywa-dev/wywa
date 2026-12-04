/** Frame time shown as the still behind the Play screen: full title, lit dial and warm center spark. */
export const PLAY_STILL_MS = 800;

/** Non-spoiling duration line for the Play screen, rounded from the story's length. */
export function playLine(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "";
  const sec = Math.max(1, Math.round(durationMs / 1000));
  return `Your year, in ${sec} ${sec === 1 ? "second" : "seconds"}`;
}

/**
 * The opening Play screen over the film's opening still. Keeps playback still until one gesture starts
 * playback from 0 s, unlocks sound according to the Sound toggle, and requests fullscreen.
 */
export class PlayScreen {
  active = false;
  private fadeTimer = 0;

  constructor(
    private root: HTMLElement,
    private lineEl: HTMLElement,
    private buttonEl: HTMLButtonElement,
  ) {}

  show(durationMs: number): void {
    window.clearTimeout(this.fadeTimer);
    this.fadeTimer = 0;
    this.active = true;
    const line = playLine(durationMs);
    this.lineEl.textContent = line;
    this.lineEl.hidden = !line;
    this.buttonEl.setAttribute("aria-label", "Play story");
    this.root.classList.remove("leaving");
    this.root.hidden = false;
  }

  dismiss(reducedMotion: boolean, keepFocus = false): void {
    if (!this.active) return;
    this.active = false;
    if (!keepFocus && document.activeElement === this.buttonEl) this.buttonEl.blur();
    this.root.classList.add("leaving");
    window.clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(() => {
      this.root.hidden = true;
      this.root.classList.remove("leaving");
      this.fadeTimer = 0;
    }, reducedMotion ? 140 : 400);
  }

  hide(): void {
    window.clearTimeout(this.fadeTimer);
    this.fadeTimer = 0;
    this.active = false;
    this.root.classList.remove("leaving");
    this.root.hidden = true;
  }
}
