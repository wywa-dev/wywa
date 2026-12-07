import { expect, setDefaultTimeout, test } from "bun:test";
import { validate } from "../../fixtures/check";
import { PERSONAS, personaRecaps } from "../../fixtures/personas";
import { score, smarter } from "../scripts/persona-match";

/**
 * Made-up people who work in ways a reader could tell apart (fixtures/personas.ts), read back blind from the film's
 * words (scripts/persona-match.ts): the thread is what tells them apart, and a stand-in provider's line reaches the film
 * only on the facts it cites.
 */
setDefaultTimeout(300000);
const people = personaRecaps(2).map((p) => ({ name: `${p.name} #${p.seed}`, persona: p.name, recap: p.recap }));

test("every persona is a valid recap", () => {
  for (const p of people) expect([p.name, validate(p.recap).filter((why) => !why.startsWith("note:"))]).toEqual([p.name, []]);
  expect(PERSONAS.length).toBe(8);
});

test("a blind reader names more people from the film told along the thread than from the film without it", () => {
  const rows = Object.fromEntries(score(people).map((row) => [row.telling, row]));
  console.log(Object.values(rows).map((r) => `${r.telling}: film ${r.film}/${r.films}, with Detail View ${r.detail}/${r.films}`).join("\n"));
  expect(rows.rules.film).toBeGreaterThan(rows.bare.film);
  expect(rows.faithful.film).toBeGreaterThanOrEqual(rows.rules.film);
  // Every planted-wrong line falls back to the rules' own, so the wrong stand-in's film is the rules' film.
  expect(rows.wrong.film).toBe(rows.rules.film);
});

test("a stand-in's lines on cited facts reach the film, and every line it plants wrong is dropped, so the rules' line stays", () => {
  for (const { recap } of people) {
    expect(smarter(recap, "faithful").scenes.clock).not.toBeNull();
    const wrong = smarter(recap, "wrong");
    expect([...Object.values(wrong.scenes), wrong.portrait, wrong.tagline].filter(Boolean)).toEqual([]);
  }
});
