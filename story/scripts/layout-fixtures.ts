import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import type { Recap } from "../../schema/recap";
import { newTools, scriptedFleet } from "./engine-fields";
import { ownerShape } from "./owner-shape";
import { yearRecaps } from "./year-fixtures";

export function layoutFixtures(): { name: string; recap: Recap }[] {
  const edges = edgeRecaps();
  const f500 = edges.find(({ name }) => name === "fleet-500")!.recap;
  /** The scripted fleet with every new tool's late records: the fleet's longest coverage note beside its widest key. */
  function scriptedAllTools() {
    const r = scriptedFleet(f500);
    r.sources = newTools({ ...sampleRecap(), sources: r.sources }).sources;
    r.coverage = { ...r.coverage, partial: true };
    return r;
  }
  return [
    { name: "sample", recap: sampleRecap() },
    ...edges,
    ...yearRecaps(),
    { name: "owner-shape", recap: ownerShape(f500) },
    { name: "scripted-fleet", recap: scriptedFleet(f500) },
    { name: "new-tools", recap: newTools(sampleRecap()) },
    { name: "scripted-all-tools", recap: scriptedAllTools() },
  ];
}
