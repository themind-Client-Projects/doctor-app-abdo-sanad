import { describe, expect, it } from "vitest";
import { ladderOf, statusAtStep, type LadderOrder } from "@/lib/order-ladder";
import { visitState } from "@/server/services/order-board";

const order = (over: Partial<Omit<LadderOrder, "timeline">> & { steps?: number[] } = {}): LadderOrder => {
  const { steps = [1, 2, 3], ...rest } = over;
  return {
    serviceType: "NURSING",
    status: "ASSIGNED",
    assignedDoctorId: null,
    assignedLabId: null,
    assignedPharmacyId: null,
    assignedRadiologyId: null,
    assignedNurseId: null,
    assignedDriverId: null,
    timeline: steps.map((step) => ({ step })),
    ...rest,
  };
};

/** Every step an employee would press, in order, from this state. */
function walk(o: LadderOrder): string[] {
  const out: string[] = [];
  const steps = new Set(o.timeline.map((t) => t.step));
  for (;;) {
    const l = ladderOf({ ...o, timeline: [...steps].map((step) => ({ step })) });
    if (!l.next) return out;
    out.push(l.next);
    if (l.next === "COMPLETED") return out;
    steps.add(["CREATED", "ACCEPTED", "ASSIGNED", "CONTACTED", "IN_TRANSIT", "ARRIVED", "STARTED", "SERVICE_DONE", "RESULTS_UPLOADED", "PATIENT_NOTIFIED"].indexOf(l.next) + 1);
  }
}

describe("which steps an order takes", () => {
  it("a nurse alone takes the owner's five stages and can then be completed", () => {
    expect(walk(order({ assignedNurseId: "n" }))).toEqual(["IN_TRANSIT", "ARRIVED", "STARTED", "COMPLETED"]);
    const working = ladderOf(order({ assignedNurseId: "n", status: "IN_PROGRESS", steps: [1, 2, 3, 5, 6, 7] }));
    expect(working.readyToComplete).toBe(true);
  });

  it("an online consultation never tells the patient a doctor is at the door", () => {
    const steps = walk(order({ serviceType: "ONLINE_CONSULT", assignedDoctorId: "d" }));
    expect(steps).not.toContain("IN_TRANSIT");
    expect(steps).not.toContain("ARRIVED");
    expect(steps).not.toContain("RESULTS_UPLOADED");
    expect(steps.at(-1)).toBe("COMPLETED");
  });

  it("a visit the doctor closed has nothing left but completion", () => {
    const l = ladderOf(order({ serviceType: "IN_PERSON_CONSULT", assignedDoctorId: "d", visitCompleted: true }));
    expect(l.next).toBe("COMPLETED");
  });

  it("a delivery with a pharmacy and a driver keeps the travel steps and has no result", () => {
    const steps = walk(order({ serviceType: "MEDICINE_DELIVERY", assignedPharmacyId: "p", assignedDriverId: "v" }));
    expect(steps).toEqual(["CONTACTED", "IN_TRANSIT", "ARRIVED", "STARTED", "SERVICE_DONE", "PATIENT_NOTIFIED", "COMPLETED"]);
  });

  it("a lab order without a result says so instead of stamping one", () => {
    const o = order({ serviceType: "LAB_TEST", assignedLabId: "l", status: "IN_PROGRESS", steps: [1, 2, 3, 4, 7, 8], hasResult: false });
    expect(ladderOf(o)).toMatchObject({ resultMissing: true, next: "PATIENT_NOTIFIED" });
    expect(ladderOf({ ...o, hasResult: true })).toMatchObject({ resultMissing: false, next: "RESULTS_UPLOADED" });
  });

  it("forgets the assignment of a provider who refused", () => {
    const l = ladderOf(order({ status: "ACCEPTED", steps: [1, 2, 3] }));
    expect(l.done.has(3)).toBe(false);
    expect(l.next).toBe("ASSIGNED");
  });

  it("offers nothing on a held, completed or cancelled order", () => {
    for (const status of ["DELAYED", "COMPLETED", "CANCELLED"]) {
      expect(ladderOf(order({ assignedNurseId: "n", status })).next).toBeNull();
    }
  });

  it("knows where a held order stood", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(statusAtStep)).toEqual([
      "NEW", "ACCEPTED", "ASSIGNED", "ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS", "IN_PROGRESS",
    ]);
  });
});

describe("«انتهت الزيارة — جاهز للإكمال»", () => {
  const appointment = { id: "a", date: new Date("2026-12-20T09:00:00Z"), time: "12:00", status: "completed", type: "ONLINE" as const };
  const now = new Date("2026-12-21T09:00:00Z").getTime();
  it("shows on an open order whose visit the doctor closed, and only there", () => {
    expect(visitState({ status: "ASSIGNED", appointment }, now)).toBe("closed");
    expect(visitState({ status: "COMPLETED", appointment }, now)).toBeNull();
    expect(visitState({ status: "ASSIGNED", appointment: null }, now)).toBeNull();
  });
  it("tells the call centre the patient did not come", () => {
    expect(visitState({ status: "ASSIGNED", appointment: { ...appointment, status: "no_show" } }, now)).toBe("missed");
  });
  it("does not claim a visit happened because its time passed", () => {
    expect(visitState({ status: "ASSIGNED", appointment: { ...appointment, status: "scheduled" } }, now)).toBe("passed");
  });
});
