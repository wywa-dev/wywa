import { fresh, phrases, spoken } from "./words";

/** What the story gives its readers: its beats and scenes in order, and each beat's settled words. */
export interface Told {
  readonly beats: { scene: string; start: number; end: number }[];
  readonly scenes: { id: string; title: string; startMs: number }[];
  /** The beat playing at `ms`, as an index into `beats`. */
  beatAt(ms: number): number;
  /** Beat `bi`'s settled words in reading order, as drawn with the options and notes it has now. */
  words(bi: number): string[];
  /** What beat `bi` says only in the text version, after its words: the lines that left its frame, and its scene's note. */
  more(bi: number): string[];
  /** How far into beat `bi` its settled words are all drawn, in ms. */
  settleMs(bi: number): number;
}

type Order = Pick<Told, "beats" | "scenes">;

const sceneOf = (s: Order, bi: number) => s.scenes.findIndex((sc) => sc.id === s.beats[bi].scene);

/** The beats before `bi` in its scene. */
const earlier = (s: Order, bi: number) => {
  const out: number[] = [];
  for (let k = bi - 1; k >= 0 && s.beats[k].scene === s.beats[bi].scene; k--) out.unshift(k);
  return out;
};

/** A beat's words as the scene so far has not said them: the scene's title first on its first beat. */
export function newWords(s: Told, bi: number): string[] {
  const before = earlier(s, bi);
  const items = fresh(s.words(bi), before.map((k) => s.words(k)));
  return before.length ? items : [s.scenes[sceneOf(s, bi)].title, ...items];
}

/** What the live region says for beat `bi`: its new words, then what it says only in the text version. */
export const sayOf = (s: Told, bi: number) => [...newWords(s, bi), ...s.more(bi)];

/** The canvas's name for the scene at `ms`: which scene, and where it falls in the story. */
export function canvasName(s: Told, ms: number): string {
  const k = sceneOf(s, s.beatAt(ms));
  return `${s.scenes[k].title}, scene ${k + 1} of ${s.scenes.length}`;
}

/**
 * Says each beat once, as it settles, while the story plays: its final words, never a count on its way up. A beat
 * passed by a skip is not said; after a step back or a replay, the beats from there on are said again.
 */
export class Narrator {
  private said = new Set<number>();
  private last = 0;
  /** The beat last said and what was said for it, so a change of words can take it back. */
  private spoke: { bi: number; text: string } | null = null;

  constructor(private s: Told) {}

  /**
   * The same story built again, at another shape, going on from `ms`: what was said stays said, and so does every beat
   * before the one at `ms`, so nothing is said twice.
   */
  rebind(s: Told, ms: number) {
    const bi = s.beatAt(ms);
    const had = this.said.has(this.s.beatAt(ms));
    this.s = s;
    this.said = new Set(Array.from({ length: bi }, (_, k) => k));
    if (had) this.said.add(bi);
    this.last = ms;
  }

  /** What to announce at `ms`, or null. Cheap when nothing is due: no beat's words are looked at. */
  tick(ms: number, playing: boolean): string | null {
    if (ms < this.last) {
      const from = this.s.beatAt(ms);
      for (const k of this.said) if (k >= from) this.said.delete(k);
    }
    this.last = ms;
    if (!playing) return null;
    const bi = this.s.beatAt(ms);
    if (this.said.has(bi) || ms < this.s.beats[bi].start + this.s.settleMs(bi)) return null;
    this.said.add(bi);
    const words = sayOf(this.s, bi);
    if (!words.length) return null;
    this.spoke = { bi, text: spoken(words) };
    return this.spoke.text;
  }

  /**
   * Whether the last thing said is no longer what its beat says, as when personal text is hidden or notes are turned
   * off after it was said: then it must be taken back, never said again. It is forgotten either way once it is stale.
   */
  stale(): boolean {
    if (!this.spoke) return false;
    const now = this.s.beats[this.spoke.bi] ? spoken(sayOf(this.s, this.spoke.bi)) : "";
    if (now === this.spoke.text) return false;
    this.spoke = null;
    return true;
  }
}

type Scene = { title: string; beats: string[][] };

/**
 * The story's text scene by scene, from beat `from` to `upTo`: each scene's title and the words its beats draw once
 * settled, each said once, as phrases, then what each beat says only here (`Told.more`).
 */
export function textOf(s: Pick<Told, "beats" | "scenes" | "words" | "more">, upTo = s.beats.length - 1, from = 0): Scene[] {
  const out: Scene[] = [];
  for (let bi = from; bi <= upTo; bi++) {
    const before = earlier(s, bi);
    if (!before.length || !out.length) out.push({ title: before.length ? "" : s.scenes[sceneOf(s, bi)].title, beats: [] });
    out[out.length - 1].beats.push([...phrases(fresh(s.words(bi), before.map((k) => s.words(k)))), ...s.more(bi)]);
  }
  return out;
}

const para = (l: string) => {
  const p = document.createElement("p");
  p.textContent = l;
  return p;
};

/** Writes the story's text into `into`: a section per scene with its title as a heading, then a paragraph per line. */
export function writeText(into: HTMLElement, scenes: Scene[], level: 2 | 3) {
  into.replaceChildren(
    ...scenes.map((sc) => {
      const section = document.createElement("section");
      const h = document.createElement(`h${level}`);
      h.textContent = sc.title;
      section.append(h, ...sc.beats.flat().map(para));
      return section;
    }),
  );
}

/**
 * The story so far, as text, in a region a screen reader reads at its own pace. Moving on adds the new beats' words
 * at the end and touches nothing already there, so a reader's place holds; a step back, other options or notes, or a
 * new story write it again.
 */
export class Transcript {
  private shown = -1;
  private version = -1;
  private told: Told | null = null;

  constructor(private into: HTMLElement) {}

  show(s: Told, bi: number, version: number) {
    if (s === this.told && version === this.version && bi === this.shown) return;
    if (s !== this.told || version !== this.version || bi < this.shown) {
      writeText(this.into, textOf(s, bi), 2);
    } else {
      for (const sc of textOf(s, bi, this.shown + 1)) {
        const last = this.into.lastElementChild;
        const section = sc.title || !last ? document.createElement("section") : last;
        if (sc.title) {
          const h = document.createElement("h2");
          h.textContent = sc.title;
          section.append(h);
        }
        section.append(...sc.beats.flat().map(para));
        if (section !== last) this.into.append(section);
      }
    }
    this.told = s;
    this.version = version;
    this.shown = bi;
  }
}
