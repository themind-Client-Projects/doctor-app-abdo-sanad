import { describe, expect, it } from "vitest";
import { moveSlotNote, slotNote } from "@/server/services/appointments";
import { walletMayPay } from "@/server/services/patient-wallet";

describe("moving a visit keeps what was written on its order", () => {
  const from = { date: new Date("2027-01-05T21:00:00Z"), time: "10:00" };
  const to = { date: new Date("2027-01-06T21:00:00Z"), time: "12:30" };

  it("puts the new time in place of the old one", () => {
    const notes = `${slotNote(from.date, from.time)} — ضعيفة السمع، اتصل بابنها`;
    expect(moveSlotNote(notes, from, to)).toBe(`${slotNote(to.date, to.time)} — ضعيفة السمع، اتصل بابنها`);
  });

  it("adds it to notes that named no time, and to none at all", () => {
    expect(moveSlotNote("يحتاج كرسياً متحركاً", from, to)).toBe(`${slotNote(to.date, to.time)} — يحتاج كرسياً متحركاً`);
    expect(moveSlotNote(null, from, to)).toBe(slotNote(to.date, to.time));
    expect(moveSlotNote(slotNote(from.date, from.time), from, to)).toBe(slotNote(to.date, to.time));
  });
});

describe("what the wallet pays for (#43)", () => {
  it("is never the visit to the clinic", () => {
    expect(walletMayPay("IN_PERSON_CONSULT")).toBe(false);
    expect(walletMayPay("ONLINE_CONSULT")).toBe(true);
  });
});
