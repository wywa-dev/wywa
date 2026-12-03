import { expect, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import { makeBuf } from "../src/beats";
import { playStory } from "../src/scenes";
import { weekdayOf } from "../src/data";
import { dayNumber } from "../src/format";
import { contextOf } from "../src/story";

/** A year whose only overnight minute ran at 03:00 on one weekday: too few for the allocator to give it a star. */
function sparseNight(weekday: number) {
  const r = structuredClone(sampleRecap()) as any;
  const grid: number[][] = r.agentWork.aloneByWeekdayHour;
  for (const row of grid) row.fill(0, 0, 6);
  grid[weekday][3] = 1;
  r.agentWork.minutesAloneOvernight = 1;
  return r;
}

test("your clock: the star that stands in for a sparse night sits on the weekday thread that recorded it", () => {
  for (const weekday of [0, 1, 5])
    for (const shape of ["portrait", "wide"] as const) {
      const c = contextOf(sparseNight(weekday));
      const { played, plan } = playStory(c, shape);
      const probe = (played.clock as any).probe;
      const reserve = probe.reserve;
      expect([weekday, shape, reserve?.hour]).toEqual([weekday, shape, 3]);
      const beats = plan.filter((b) => b.scene === "clock");
      const f = makeBuf(c.d.n);
      beats.at(-1)!.beat.fill(beats.at(-1)!.ms - 1, f, true);
      const at = beats.reduce((a, b) => a + b.ms, 0) - 1;
      const away = (lane: number) => {
        const [x, y] = probe.star(reserve.hour + 0.5, 1, at, true, lane);
        return Math.hypot(f.x[reserve.index] - x, f.y[reserve.index] - y);
      };
      const nearest = [0, 1, 2, 3, 4, 5, 6].reduce((a, w) => (away(w) < away(a) ? w : a), 0);
      expect([weekday, shape, f.a[reserve.index] > 0.5, nearest]).toEqual([weekday, shape, true, weekday]);
    }
});

test("your clock: when no lone point falls on the weekday that ran overnight, the stand-in still takes that weekday's thread", () => {
  for (const weekday of [0, 5]) {
    const r = sparseNight(weekday);
    r.rhythm.promptsByDay.forEach((day: { date: string }, k: number) => {
      if (weekdayOf(dayNumber(day.date)) === weekday) r.agentWork.byDay[k].minutesAlone = 0;
    });
    const c = contextOf(r);
    const reserve = (playStory(c, "portrait").played.clock as any).probe.reserve;
    expect([weekday, reserve.hour, c.d.weekday[reserve.index] !== weekday, reserve.lane]).toEqual([weekday, 3, true, weekday]);
  }
});
