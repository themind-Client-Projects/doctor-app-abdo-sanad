import { describe, expect, it } from "vitest";
import type { UserRole } from "@prisma/client";
import { needsOnboarding } from "@/lib/patient-onboarding";
import { localPhone, normalizePhone } from "@/lib/phone";

const known = { role: "PATIENT" as UserRole, name: "أحمد كاظم", phone: "9647701234567", governorateId: "g1" };

describe("who is asked «أكمل بياناتك» after signing in", () => {
  it("nobody we already know", () => {
    expect(needsOnboarding(known)).toBe(false);
  });

  it("a patient with anything missing — Google brings no phone, a phone brings no name", () => {
    expect(needsOnboarding({ ...known, phone: null })).toBe(true);
    expect(needsOnboarding({ ...known, name: null })).toBe(true);
    expect(needsOnboarding({ ...known, name: "  " })).toBe(true);
    expect(needsOnboarding({ ...known, governorateId: null })).toBe(true);
  });

  it("never staff or providers, whatever they left blank", () => {
    for (const role of ["SUPER_ADMIN", "OPERATIONS", "DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY"] as UserRole[]) {
      expect(needsOnboarding({ role, name: null, phone: null, governorateId: null })).toBe(false);
    }
  });
});

describe("one's own number", () => {
  it("is shown as an Iraqi writes it and still saves as the same number", () => {
    expect(localPhone("9647701234567")).toBe("07701234567");
    expect(normalizePhone(localPhone("9647701234567"))).toBe("9647701234567");
  });
  it("is empty when missing and untouched when unrecognised", () => {
    expect(localPhone(null)).toBe("");
    expect(localPhone("5551234")).toBe("5551234");
  });
});
