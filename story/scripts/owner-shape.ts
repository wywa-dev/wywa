/**
 * The owner-shaped fleet, made from the synthetic fleet-500 recap (fixtures/edge): a peak day of 975 sessions, every one a whole
 * session started by an agent and none with a parent on record, 30 at once at the peak, and Two voices at 44–49%. It reproduces
 * the shape a heavy, scripted year gives the fleet, from synthetic data only. The peak lists 30 sessions, as it counts.
 */
export function ownerShape(fleet500: any): any {
  const r = structuredClone(fleet500);
  r.fleet.peakParallel.sessions = 30;
  // The peak's own sessions, as many as it counts.
  r.fleet.peakParallel.sessionIds = r.fleet.peakParallel.sessionIds.slice(0, 30);
  r.fleet.peakDay.total = 975;
  r.fleet.peakDay.startedByPerson = 0;
  r.fleet.peakDay.startedByAgents = 975;
  r.fleet.peakDay.sessions = r.fleet.peakDay.sessions.map((s: any) => {
    const { parent: _parent, ...rest } = s;
    return { ...rest, kind: "session", startedBy: "agent" };
  });
  r.voices = { ...r.voices, person: 1740, agent: 1499, uncertain: 170 };
  return r;
}
