import { describe, expect, it } from "vitest";
import { weeklyHoursSchema } from "@/lib/doctor-hours";
import { freeSlots } from "@/lib/doctor-slots";

const day = (dayOfWeek: number, startTime: string, endTime: string) => ({ dayOfWeek, startTime, endTime });
const accepts = (schedules: unknown) => weeklyHoursSchema.safeParse({ schedules }).success;

describe("أوقات الدوام", () => {
  it("accepts a real week, and no hours at all", () => {
    expect(accepts([day(0, "09:00", "17:00"), day(4, "18:00", "23:30")])).toBe(true);
    expect(accepts([])).toBe(true);
  });

  it("refuses a bad clock, an end before its start, under half an hour, and one day twice", () => {
    expect(accepts([day(0, "9:00", "17:00")])).toBe(false);
    expect(accepts([day(0, "25:00", "26:00")])).toBe(false);
    expect(accepts([day(0, "17:00", "09:00")])).toBe(false);
    expect(accepts([day(0, "09:00", "09:15")])).toBe(false);
    expect(accepts([day(0, "09:00", "12:00"), day(0, "14:00", "17:00")])).toBe(false);
    expect(accepts([day(7, "09:00", "17:00")])).toBe(false);
  });

  it("never lets the body name a doctor", () => {
    expect(accepts([{ ...day(0, "09:00", "17:00"), doctorId: "x" }])).toBe(false);
  });

  // Hours the schema accepts but the booking screens cannot read would be a
  // working day with no appointment in it — «24:00» was exactly that.
  it("accepts only hours that yield at least one bookable slot", () => {
    for (const [from, to] of [["09:00", "17:00"], ["23:00", "24:00"], ["00:00", "00:30"], ["9:00", "10:00"]]) {
      const row = day(0, from, to);
      const slots = freeSlots([row], [], "2099-01-04", new Date("2026-01-01T00:00:00Z"));
      expect(accepts([row])).toBe(slots.length > 0);
    }
  });
});
