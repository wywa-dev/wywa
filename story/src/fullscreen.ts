import { FULLSCREEN_LABELS } from "./labels";

export interface FullscreenTarget {
  dataset: DOMStringMap;
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenDoc {
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  addEventListener: Document["addEventListener"];
  removeEventListener: Document["removeEventListener"];
}

export interface FullscreenButton {
  hidden: boolean;
  disabled: boolean;
  title: string;
  lastChild: { textContent: string | null } | null;
  setAttribute(name: string, value: string): void;
}

export function fullscreenSupported(el: FullscreenTarget, doc: Pick<FullscreenDoc, "fullscreenEnabled" | "webkitFullscreenEnabled"> = document): boolean {
  if (typeof el.requestFullscreen === "function") return doc.fullscreenEnabled !== false;
  if (typeof el.webkitRequestFullscreen === "function") return doc.webkitFullscreenEnabled !== false;
  return false;
}

export function fullscreenElementOf(doc: Pick<FullscreenDoc, "fullscreenElement" | "webkitFullscreenElement"> = document): Element | null {
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

/**
 * Manages stage fullscreen, its toggle button and browser fallbacks. Never requests fullscreen on its own:
 * `enter()` and `toggle()` run only from a user gesture. The toggle hides itself when the API is missing or
 * disallowed; after a transient refusal it stays visible so the person can try again.
 */
export class Fullscreen {
  private onDocChange: () => void;
  private onDocError: () => void;

  constructor(
    private target: FullscreenTarget,
    private button: FullscreenButton,
    private onChange?: (active: boolean) => void,
    private doc: FullscreenDoc = document as unknown as FullscreenDoc,
  ) {
    this.onDocChange = () => {
      this.sync();
      this.onChange?.(this.active);
    };
    this.onDocError = () => this.sync();
    doc.addEventListener("fullscreenchange", this.onDocChange);
    doc.addEventListener("webkitfullscreenchange", this.onDocChange);
    doc.addEventListener("fullscreenerror", this.onDocError);
    doc.addEventListener("webkitfullscreenerror", this.onDocError);
    this.sync();
  }

  get active(): boolean {
    return fullscreenElementOf(this.doc) !== null;
  }

  get available(): boolean {
    return fullscreenSupported(this.target, this.doc);
  }

  state(): { supported: boolean; active: boolean } {
    return { supported: this.available, active: this.active };
  }

  sync(): void {
    const active = this.active;
    const supported = this.available;
    this.target.dataset.fullscreen = String(active);
    if (!supported) {
      this.button.hidden = true;
      this.button.disabled = true;
      this.button.setAttribute("aria-pressed", "false");
      return;
    }
    this.button.hidden = false;
    this.button.disabled = false;
    this.button.setAttribute("aria-pressed", String(active));
    this.button.title = active ? "Exit fullscreen (F or Esc)" : "Fullscreen (F)";
    if (this.button.lastChild) this.button.lastChild.textContent = active ? FULLSCREEN_LABELS.on : FULLSCREEN_LABELS.off;
  }

  async enter(): Promise<boolean> {
    if (!this.available) {
      this.sync();
      return false;
    }
    if (this.active) return true;
    try {
      const request = this.target.requestFullscreen
        ? this.target.requestFullscreen.call(this.target)
        : this.target.webkitRequestFullscreen?.call(this.target);
      if (request && typeof (request as Promise<void>).then === "function") await request;
      this.sync();
      return this.active;
    } catch {
      this.sync();
      return false;
    }
  }

  async exit(): Promise<boolean> {
    if (!this.active) return false;
    try {
      const exit = this.doc.exitFullscreen
        ? this.doc.exitFullscreen.call(this.doc)
        : this.doc.webkitExitFullscreen?.call(this.doc);
      if (exit && typeof (exit as Promise<void>).then === "function") await exit;
    } catch {
      /* browser already left fullscreen */
    }
    this.sync();
    return !this.active;
  }

  toggle(): Promise<boolean> {
    return this.active ? this.exit() : this.enter();
  }

  dispose(): void {
    this.doc.removeEventListener("fullscreenchange", this.onDocChange);
    this.doc.removeEventListener("webkitfullscreenchange", this.onDocChange);
    this.doc.removeEventListener("fullscreenerror", this.onDocError);
    this.doc.removeEventListener("webkitfullscreenerror", this.onDocError);
  }
}
