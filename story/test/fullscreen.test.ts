import { expect, test } from "bun:test";
import { Fullscreen, fullscreenSupported, type FullscreenButton, type FullscreenDoc, type FullscreenTarget } from "../src/fullscreen";

function makeHarness(opts: {
  supported?: "standard" | "webkit" | "none";
  enabled?: boolean;
  rejectEnter?: boolean;
  throwEnter?: boolean;
} = {}) {
  const mode = opts.supported ?? "standard";
  const listeners = new Map<string, Set<() => void>>();
  const emit = (type: string) => {
    for (const fn of listeners.get(type) ?? []) fn();
  };
  let fsEl: Element | null = null;
  let rejectNext = Boolean(opts.rejectEnter);
  const target: FullscreenTarget = {
    dataset: {} as DOMStringMap,
  };
  const doc: FullscreenDoc = {
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn as () => void);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(fn as () => void);
    },
  };
  if (mode === "standard") {
    doc.fullscreenEnabled = opts.enabled ?? true;
    Object.defineProperty(doc, "fullscreenElement", { get: () => fsEl });
    target.requestFullscreen = () => {
      if (opts.throwEnter) throw new Error("not allowed");
      if (rejectNext) {
        rejectNext = false;
        return Promise.reject(new Error("denied"));
      }
      fsEl = target as unknown as Element;
      emit("fullscreenchange");
      return Promise.resolve();
    };
    doc.exitFullscreen = () => {
      fsEl = null;
      emit("fullscreenchange");
      return Promise.resolve();
    };
  } else if (mode === "webkit") {
    doc.webkitFullscreenEnabled = opts.enabled ?? true;
    Object.defineProperty(doc, "webkitFullscreenElement", { get: () => fsEl });
    target.webkitRequestFullscreen = () => {
      if (opts.throwEnter) throw new Error("not allowed");
      fsEl = target as unknown as Element;
      emit("webkitfullscreenchange");
    };
    doc.webkitExitFullscreen = () => {
      fsEl = null;
      emit("webkitfullscreenchange");
    };
  }
  const attrs: Record<string, string> = {};
  const button: FullscreenButton & { attrs: Record<string, string> } = {
    hidden: false,
    disabled: false,
    title: "",
    lastChild: { textContent: "Fullscreen" },
    attrs,
    setAttribute(name: string, value: string) {
      attrs[name] = value;
    },
  };
  return { target, doc, button, emit, setEl: (el: Element | null) => { fsEl = el; } };
}

test("fullscreenSupported checks both standard and webkit APIs and respects iframe policy", () => {
  const std = makeHarness({ supported: "standard", enabled: true });
  expect(fullscreenSupported(std.target, std.doc)).toBe(true);
  const blocked = makeHarness({ supported: "standard", enabled: false });
  expect(fullscreenSupported(blocked.target, blocked.doc)).toBe(false);
  const wk = makeHarness({ supported: "webkit", enabled: true });
  expect(fullscreenSupported(wk.target, wk.doc)).toBe(true);
  const ios = makeHarness({ supported: "none" });
  expect(fullscreenSupported(ios.target, ios.doc)).toBe(false);
});

test("Fullscreen toggles cleanly and keeps its button label and aria-pressed truthful", async () => {
  const h = makeHarness();
  const changes: boolean[] = [];
  const fs = new Fullscreen(h.target, h.button, (a) => changes.push(a), h.doc);
  expect(fs.available).toBe(true);
  expect(fs.active).toBe(false);
  expect(h.button.hidden).toBe(false);
  expect(h.button.lastChild!.textContent).toBe("Fullscreen");
  expect(h.button.attrs["aria-pressed"]).toBe("false");
  expect(h.target.dataset.fullscreen).toBe("false");

  expect(await fs.enter()).toBe(true);
  expect(fs.active).toBe(true);
  expect(h.button.lastChild!.textContent).toBe("Exit fullscreen");
  expect(h.button.attrs["aria-pressed"]).toBe("true");
  expect(h.target.dataset.fullscreen).toBe("true");

  expect(await fs.toggle()).toBe(true);
  expect(fs.active).toBe(false);
  expect(h.button.lastChild!.textContent).toBe("Fullscreen");
  expect(h.button.attrs["aria-pressed"]).toBe("false");
  expect(changes).toEqual([true, false]);
  fs.dispose();
});

test("Fullscreen supports prefixed WebKit fullscreen", async () => {
  const h = makeHarness({ supported: "webkit" });
  const fs = new Fullscreen(h.target, h.button, undefined, h.doc);
  expect(fs.available).toBe(true);
  expect(await fs.enter()).toBe(true);
  expect(fs.active).toBe(true);
  expect(h.button.lastChild!.textContent).toBe("Exit fullscreen");
  await fs.exit();
  expect(fs.active).toBe(false);
  fs.dispose();
});

test("when the Fullscreen API is missing or disallowed, the toggle hides and disables itself", async () => {
  for (const opts of [{ supported: "none" as const }, { supported: "standard" as const, enabled: false }]) {
    const h = makeHarness(opts);
    const fs = new Fullscreen(h.target, h.button, undefined, h.doc);
    expect(fs.available).toBe(false);
    expect(h.button.hidden).toBe(true);
    expect(h.button.disabled).toBe(true);
    expect(await fs.enter()).toBe(false);
    fs.dispose();
  }
});

test("after a transient refusal or fullscreenerror, the toggle stays visible and can retry", async () => {
  const h = makeHarness({ rejectEnter: true });
  const fs = new Fullscreen(h.target, h.button, undefined, h.doc);
  expect(await fs.enter()).toBe(false);
  expect(fs.available).toBe(true);
  expect(h.button.hidden).toBe(false);
  expect(h.button.disabled).toBe(false);
  expect(h.button.attrs["aria-pressed"]).toBe("false");

  expect(await fs.enter()).toBe(true);
  expect(fs.active).toBe(true);
  expect(h.button.lastChild!.textContent).toBe("Exit fullscreen");

  h.emit("fullscreenerror");
  expect(fs.available).toBe(true);
  expect(h.button.hidden).toBe(false);
  fs.dispose();
});
