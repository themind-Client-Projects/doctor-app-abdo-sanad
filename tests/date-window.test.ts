import { describe, expect, it } from "vitest";
import { dayInputFromNow, dayInputOf, windowEndIso, windowStartIso } from "@/lib/date-window";

describe("an offer's window", () => {
  it("covers the whole of its first and last Baghdad day", () => {
    expect(windowStartIso("2026-12-31")).toBe("2026-12-30T21:00:00.000Z");
    expect(windowEndIso("2026-12-31")).toBe("2026-12-31T20:59:59.000Z");
  });

  it("round-trips through the form, and reads the old midnight-UTC rows", () => {
    expect(dayInputOf(windowStartIso("2026-12-31"))).toBe("2026-12-31");
    expect(dayInputOf(windowEndIso("2026-12-31"))).toBe("2026-12-31");
    expect(dayInputOf("2026-08-31T00:00:00.000Z")).toBe("2026-08-31");
    expect(dayInputOf(null)).toBe("");
  });

  it("counts today on the Baghdad clock", () => {
    const lateNight = new Date("2026-12-30T21:30:00Z"); // 00:30 on the 31st
    expect(dayInputFromNow(0, lateNight)).toBe("2026-12-31");
    expect(dayInputFromNow(30, lateNight)).toBe("2027-01-30");
  });
});
