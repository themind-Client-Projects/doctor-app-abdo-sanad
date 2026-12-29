import { describe, expect, it } from "vitest";
import {
  LAB_STAGES,
  RADIOLOGY_STAGES,
  callNext,
  hasResults,
  labNext,
  paperLapsed,
  prescriptionNext,
  radiologyNext,
  radiologyStagesFor,
  sendReportText,
  stageVerdict,
} from "@/lib/clinical-stages";
import { repeatedName, resultsComplete, toResultsObject } from "@/components/features/clinical/result-rows";

/** One rung forward, and only when what the rung claims is true. */
describe("clinical ladders", () => {
  const all = { result: true, doctor: true, patient: true };

  it("a sample goes one rung at a time, never back and never past an empty result", () => {
    expect(stageVerdict("in_lab", "received", labNext("received", all), LAB_STAGES)).toEqual({ ok: true });
    expect(stageVerdict("ready", "received", labNext("received", all), LAB_STAGES)).toMatchObject({ ok: false, status: 409 });
    expect(stageVerdict("received", "sent_to_patient", labNext("sent_to_patient", all), LAB_STAGES)).toMatchObject({ ok: false, status: 409 });
    expect(stageVerdict("ready", "testing", labNext("testing", { ...all, result: false }), LAB_STAGES)).toMatchObject({ ok: false, status: 422 });
  });

  it("skips «أُرسلت للطبيب» when no doctor is waiting, and stops with no patient", () => {
    expect(labNext("ready", all)?.key).toBe("sent_to_doctor");
    expect(labNext("ready", { ...all, doctor: false })?.key).toBe("sent_to_patient");
    expect(labNext("ready", { result: true, doctor: false, patient: false })?.blocked).toBeTruthy();
  });

  it("a study reaches its last rung with or without images or a doctor, never without a report", () => {
    const has = { report: true, images: true, doctor: true, patient: true };
    expect(radiologyNext("imaged", { ...has, report: false })?.blocked).toBeTruthy();
    expect(radiologyNext("report_ready", has)?.key).toBe("images_attached");
    expect(radiologyNext("report_ready", { ...has, images: false })).toMatchObject({ key: "sent_to_doctor", blocked: null });
    // Booked by the patient themselves: the same rung, named for who gets it.
    expect(radiologyNext("images_attached", { ...has, doctor: false })).toMatchObject({ key: "sent_to_doctor", label: "أُرسلت للمريض", blocked: null });
    expect(radiologyNext("images_attached", { ...has, patient: false })?.blocked).toBeTruthy();
    expect(radiologyStagesFor({ doctorName: "د. علي" })).toBe(RADIOLOGY_STAGES);
    expect(sendReportText({ doctorName: null, patient: { name: "سارة" } })).toContain("سارة");
  });

  it("dispensing needs a pharmacy, and returns only what was delivered", () => {
    expect(prescriptionNext("new", { pharmacy: false, expired: false })?.blocked).toBeTruthy();
    // An expired one is stopped before it is prepared, not when it is handed over.
    for (const at of ["new", "preparing", "ready"]) {
      expect(prescriptionNext(at, { pharmacy: true, expired: true })?.blocked).toBeTruthy();
    }
    expect(prescriptionNext("delivered", { pharmacy: true, expired: false })?.key).toBe("returned");
    expect(prescriptionNext("returned", { pharmacy: true, expired: false })).toBeNull();
    expect(prescriptionNext("cancelled", { pharmacy: true, expired: false })).toBeNull();
  });

  it("a paper's date stops who has not started, and a pharmacy at any stage", () => {
    const expiresAt = new Date(Date.now() - 1000);
    expect(paperLapsed({ expiresAt, pharmacy: false, received: false })).toBe(true);
    expect(paperLapsed({ expiresAt, pharmacy: false, received: true })).toBe(false);
    expect(paperLapsed({ expiresAt: expiresAt.toISOString(), pharmacy: true, received: true })).toBe(true);
    expect(paperLapsed({ expiresAt: new Date(Date.now() + 60_000), pharmacy: true, received: false })).toBe(false);
    expect(paperLapsed({ expiresAt: null, pharmacy: true, received: false })).toBe(false);
  });

  it("a call moves forward to its end", () => {
    expect(["waiting", "calling", "in_session", "ended"].map((s) => callNext(s)?.key ?? null)).toEqual(["calling", "in_session", "ended", null]);
  });

  it("does not save two measurements under one name, which kept only the second", () => {
    const rows = [{ name: "Hb", value: "13" }, { name: "Hb ", value: "9" }];
    expect(repeatedName(rows)).toBe("Hb");
    expect(resultsComplete(rows)).toBe(false);
    const apart = [{ name: "Hb", value: "13" }, { name: "Hb 2", value: "9" }];
    expect(resultsComplete(apart)).toBe(true);
    expect(toResultsObject(apart)).toEqual({ Hb: "13", "Hb 2": "9" });
  });

  it("reads an empty result as no result", () => {
    for (const empty of [null, {}, [], { Hb: "" }, { Hb: { value: " " } }]) expect(hasResults(empty)).toBe(false);
    for (const full of [{ Hb: "13" }, { Hb: { value: 0 } }]) expect(hasResults(full)).toBe(true);
  });
});
