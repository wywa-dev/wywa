import look from "../../look/constellation.json";

export type RGB = [number, number, number];

export function hex(h: string): RGB {
  const v = parseInt(h.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function css(c: RGB): string {
  return `${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}`;
}

export const LOOK = look;
export const BG = hex(look.color.bg);
export const WARM_A = hex(look.points.warm.from);
export const WARM_B = hex(look.points.warm.to);
export const COOL_A = hex(look.points.cool.from);
export const COOL_B = hex(look.points.cool.to);
export const RED_A = hex(look.points.red.from);
export const RED_B = hex(look.points.red.to);
export const DUST = mix(COOL_A, hex(look.color.dim), 0.6);

/** CSS triplets for type. */
export const C_INK = css(hex(look.color.ink));
export const C_DIM = css(hex(look.color.dim));
export const C_WARM = css(hex(look.color.warm));
export const C_COOL = css(hex(look.color.cool));
export const C_RED = css(hex(look.color.red));

type Tone = keyof typeof look.color;
const toneOf = (t: string): string => css(hex(look.color[t as Tone] ?? look.color.ink));
const youPoints = look.points[look.roles.you as "warm" | "cool" | "red"];

/** The colour-role rule in look/constellation.json (`roles`), which every surface reads. */
export const ROLE = {
  name: toneOf(look.roles.name),
  /** The person's star in the mark, as render-native draws it: the role's points, from toward to by 0.3. */
  you: mix(hex(youPoints.from), hex(youPoints.to), 0.3),
  /** Its halo: the deep end of the same points, because this renderer's tone curve pales a lighter warm to white. */
  youHalo: hex(youPoints.to),
  /** A number takes the colour of what it counts, by its share key; agent time and agents at once are cool. */
  number: (key: string): string => toneOf((look.roles.numbers as Record<string, string>)[key] ?? look.roles.otherNumbers),
};

/**
 * Tool kinds of the longest run: the agents' work, so lightness steps of the cool range plus ink, never warm.
 * Read, search and shell are steps from cool.from to cool.to; edits are ink; web and delegation keep cool hues.
 */
export const KIND_COLOR: Record<string, RGB> = {
  shell: COOL_A,
  read: mix(COOL_A, COOL_B, 0.5),
  search: COOL_B,
  edit: hex(look.color.ink),
  web: hex("#a6f0d8"),
  agent: hex("#d6c4ff"),
  other: mix(COOL_A, hex(look.color.dim), 0.5),
};
