import { describe, expect, it } from "vitest";
import { freeSlots, slotInstant } from "@/lib/doctor-slots";

/** 2026-12-22 is a Tuesday (2). Baghdad is UTC+3. */
const TUESDAY = [{ dayOfWeek: 2, startTime: "09:00", endTime: "11:00" }];
const before = new Date("2026-12-20T10:00:00Z");

describe("freeSlots — one rule for the drawer, the reschedule screen and the server", () => {
  it("cuts the doctor's hours into half-hours, and nothing outside them", () => {
    expect(freeSlots(TUESDAY, [], "2026-12-22", before)).toEqual(["09:00", "09:30", "10:00", "10:30"]);
    expect(freeSlots(TUESDAY, [], "2026-12-23", before)).toEqual([]);
  });

  it("leaves out what is taken, by overlap", () => {
    expect(freeSlots(TUESDAY, [{ day: "2026-12-22", time: "09:30" }], "2026-12-22", before)).toEqual(["09:00", "10:00", "10:30"]);
    // Staff wrote 10:15: it sits on both half-hours.
    expect(freeSlots(TUESDAY, [{ day: "2026-12-22", time: "10:15" }], "2026-12-22", before)).toEqual(["09:00", "09:30"]);
    // Another day's booking is another day's.
    expect(freeSlots(TUESDAY, [{ day: "2026-12-29", time: "09:30" }], "2026-12-22", before)).toHaveLength(4);
  });

  it("leaves out hours already gone, in Baghdad's day", () => {
    // 07:10Z is 10:10 in Baghdad.
    expect(freeSlots(TUESDAY, [], "2026-12-22", new Date("2026-12-22T07:10:00Z"))).toEqual(["10:30"]);
    expect(freeSlots(TUESDAY, [], "2026-12-22", new Date("2026-12-23T07:10:00Z"))).toEqual([]);
    // 22:30Z on the 21st is already the 22nd there, before opening.
    expect(freeSlots(TUESDAY, [], "2026-12-22", new Date("2026-12-21T22:30:00Z"))).toHaveLength(4);
  });

  it("gives a visit its real instant", () => {
    expect(slotInstant(new Date("2026-12-22T12:00:00+03:00"), "09:30")?.toISOString()).toBe("2026-12-22T06:30:00.000Z");
    expect(slotInstant(new Date(), "9 صباحاً")).toBeNull();
  });
});
