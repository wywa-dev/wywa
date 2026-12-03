import { expect, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { makeBuf, type Shape } from "../src/beats";
import { playStory } from "../src/scenes";
import { commandAt } from "../src/scenes/card";
import { contextOf } from "../src/story";

test("with reduced motion, once the share actions show, no star but the drifting sky is over them", () => {
  for (const { name, recap } of [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps()])
    for (const shape of ["portrait", "wide"] as Shape[]) {
      const c = contextOf(recap as never);
      const s9 = playStory(c, shape).played.card as any;
      for (const t of [commandAt(true), commandAt(true) + 100]) {
        const f = makeBuf(c.d.n);
        s9.plan[0].beat.fill(t, f, true);
        let over = 0;
        for (let i = 0; i < c.d.n; i++) if (f.a[i] >= 0.01 && !s9.probe.sky(i) && (shape === "portrait" ? f.y[i] >= 1520 : f.x[i] >= 980 && f.y[i] > 815)) over++;
        expect([name, shape, t, over]).toEqual([name, shape, t, 0]);
      }
    }
  // Plays the whole story for every edge recap in both shapes; 5 s is too tight on a loaded runner.
}, 30_000);
