import { describe, expect, it } from "vitest";
import {
  UNDO_WINDOW_MS,
  canReject,
  combinedStage,
  nextAction,
  stageFromSource,
  stageFromStamps,
  undoVerdict,
  type Stamps,
} from "@/server/services/incoming-rules";

/**
 * The ladder behind جدول العمل الوارد — owner's answers #10, #11, #13, #15.
 * The route test drives these through real rows; this file covers the corners
 * a fixture cannot reach cheaply, such as the exact edge of the undo window.
 */

const t0 = new Date("2026-12-17T10:00:00Z");
const none: Stamps = { receivedAt: null, preparedAt: null, sentAt: null, rejectedAt: null };
const received: Stamps = { ...none, receivedAt: t0 };
const prepared: Stamps = { ...received, preparedAt: t0 };
const sent: Stamps = { ...prepared, sentAt: t0 };
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("the order is forced (#11)", () => {
  it("offers exactly one next press per rung", () => {
    expect(nextAction("new")).toBe("receive");
    expect(nextAction("received")).toBe("prepare");
    expect(nextAction("prepared")).toBe("send");
    expect(nextAction("sent")).toBeNull();
    expect(nextAction("rejected")).toBeNull();
  });

  it("reads the rung from the presses", () => {
    expect(stageFromStamps(null)).toBe("new");
    expect(stageFromStamps(received)).toBe("received");
    expect(stageFromStamps(prepared)).toBe("prepared");
    expect(stageFromStamps(sent)).toBe("sent");
    expect(stageFromStamps({ ...none, rejectedAt: t0 })).toBe("rejected");
  });
});

describe("the table never shows less progress than the record (#13)", () => {
  it("a prescription dispensed on الوصفات is not «جديد» here", () => {
    const source = stageFromSource("prescription", "delivered");
    expect(combinedStage(null, source)).toBe("sent");
  });

  it("a referral the lab moved on its own screen keeps that rung", () => {
    expect(combinedStage(received, stageFromSource("referral", "in_progress"))).toBe("prepared");
  });

  it("an order's mid-ladder status does not pretend the lab prepared anything", () => {
    // IN_PROGRESS is the nurse's ladder, not the lab's.
    expect(combinedStage(null, stageFromSource("order", "IN_PROGRESS"))).toBe("new");
    expect(combinedStage(null, stageFromSource("order", "COMPLETED"))).toBe("sent");
  });

  it("cancelled and withdrawn work is not open work", () => {
    expect(stageFromSource("order", "CANCELLED")).toBeNull();
    expect(stageFromSource("referral", "cancelled")).toBeNull();
  });
});

describe("reject is for new work only (#15)", () => {
  it("is offered before «استلمت» and never after", () => {
    expect(canReject("new")).toBe(true);
    expect(canReject("received")).toBe(false);
    expect(canReject("prepared")).toBe(false);
  });

  it("stays open until «أرسلت» once the paper lapsed", () => {
    expect((["new", "received", "prepared", "sent", "rejected"] as const).map((s) => canReject(s, true))).toEqual([true, true, true, false, false]);
  });
});

describe("one step back, within five minutes, before the final notice (#11)", () => {
  const base = { source: "order" as const, sourceStage: "new" as const, isAdmin: false };

  it("lets the section take back its last press inside the window", () => {
    const v = undoVerdict({ ...base, stamps: prepared, now: at(UNDO_WINDOW_MS - 1) });
    expect(v.allowed).toBe(true);
    if (v.allowed) {
      expect(v.stage).toBe("prepared");
      expect(v.until?.getTime()).toBe(t0.getTime() + UNDO_WINDOW_MS);
    }
  });

  it("refuses the section one millisecond after the window", () => {
    expect(undoVerdict({ ...base, stamps: prepared, now: at(UNDO_WINDOW_MS + 1) }).allowed).toBe(false);
  });

  it("never lets the section take back «أرسلت», even at once", () => {
    expect(undoVerdict({ ...base, stamps: sent, now: t0 }).allowed).toBe(false);
  });

  it("lets the admin take back any step at any time", () => {
    const v = undoVerdict({ ...base, isAdmin: true, stamps: sent, now: at(30 * UNDO_WINDOW_MS) });
    expect(v.allowed).toBe(true);
  });

  it("does not reopen a completed referral, even for the admin", () => {
    const v = undoVerdict({
      source: "referral",
      sourceStage: "sent",
      isAdmin: true,
      stamps: sent,
      now: t0,
    });
    expect(v.allowed).toBe(false);
  });

  it("does not take back «أرسلت» once the order is completed, even for the admin", () => {
    const v = undoVerdict({
      source: "order",
      sourceStage: stageFromSource("order", "COMPLETED"),
      isAdmin: true,
      stamps: sent,
      now: t0,
    });
    expect(v.allowed).toBe(false);
  });

  it("does not undo progress made on another screen", () => {
    // Pressed استلمت here; the pharmacy then marked it ready on الوصفات. The
    // rung the work sits on is not this table's press, so there is nothing
    // here to take back.
    const v = undoVerdict({
      source: "prescription",
      sourceStage: stageFromSource("prescription", "ready"),
      isAdmin: false,
      stamps: received,
      now: t0,
    });
    expect(v.allowed).toBe(false);
  });

  it("has nothing to undo on untouched work", () => {
    expect(undoVerdict({ ...base, stamps: null, now: t0 }).allowed).toBe(false);
  });
});
